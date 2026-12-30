const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Readable } = require('node:stream');
const { Store } = require('../dist-electron/electron/store');
const { BrowserBridge, withBridgeGate } = require('../dist-electron/electron/browser-bridge');
const { WebDrafts } = require('../dist-electron/electron/web-drafts');
const { PlatformRegistry } = require('../dist-electron/electron/platforms/registry');
const { createDevApi } = require('../scripts/dev-web-api.cjs');
const { toTargetProduct } = require('../dist-electron/src/product-links');
const { sanitizeProducts } = require('../dist-electron/electron/product-service');
const origin = 'https://mms.pinduoduo.com';
const local = 'http://127.0.0.1:5179';
const mod = () => require('../dist-electron/electron/web-pdd-local');
async function fixture(t) {
  const { LocalPddDirectory } = mod();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-pdd-'));
  const store = await Store.open(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const state = {
    userId: 511,
    mallId: 1008,
    challenge: false,
    name: '器乐旗舰店',
    url: origin + '/home/',
    active: true,
  };
  const windows = [],
    scripts = [],
    baseHits = [];
  const create = (id) => {
    const w = {
      id,
      closed: false,
      focused: 0,
      ready: Promise.resolve(),
      isDestroyed() {
        return this.closed;
      },
      url() {
        return state.url;
      },
      show() {
        this.focused++;
      },
      close() {
        this.closed = true;
      },
      async evaluate(code) {
        scripts.push(code);
        if (code.includes('location.origin') && code.includes('signedIn'))
          return {
            trusted: true,
            signedIn: state.active,
            names: [state.name],
            structure: { logoutTextPresent: state.active },
            challenge: state.challenge,
            loginPage: !state.active,
            anchor: {
              mallName: state.name,
              userId: state.userId,
              mallId: state.mallId,
              username: 'PRIVATE_USER',
            },
          };
        if (code === '1+1') return 2;
        throw Error('意外的页面操作');
      },
    };
    windows.push(w);
    return w;
  };
  const remote = {
    async verifySession(id, verify) {
      baseHits.push(id);
      throw Error('不可调用外部登录');
    },
    async check(s) {
      baseHits.push(s.id);
      throw Error('不可调用外部登录');
    },
  };
  const directory = async () => ({ status: 'unavailable', shops: [], collectorLocked: true });
  const account = new LocalPddDirectory(store, create, remote, directory);
  const platforms = new PlatformRegistry(
    dir,
    async () => {
      throw Error('不应读取密码');
    },
    undefined,
    undefined,
    (id) => account.port(id),
  );
  const drafts = new WebDrafts(store, dir, account, platforms, undefined, undefined, true);
  const api = createDevApi({
    origin: local,
    store,
    assets: path.join(dir, 'assets'),
    drafts,
    localPdd: account,
    readOrderShops: () => account.directory(),
    checkOrderSession: (id) =>
      account.verifySession(id, (s) => platforms.forShop(s).verifyLogin(s, 'check', () => {})),
  });
  const send = async (route, body = null, headers = {}) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    req.method = 'POST';
    req.url = '/__goods/' + route;
    req.headers = {
      host: '127.0.0.1:5179',
      origin: local,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      ...headers,
    };
    const res = {
      statusCode: 200,
      setHeader() {},
      end(b) {
        this.body = JSON.parse(b);
      },
    };
    await api(req, res, () => {
      throw Error('unexpected');
    });
    return res;
  };
  return {
    store,
    dir,
    account,
    windows,
    platforms,
    create,
    baseHits,
    remote,
    directory,
    state,
    scripts,
    send,
    drafts,
  };
}
test('绑定入口只响应同源明确点击，未确认前不列入选店，不接受网址、路径或浏览器指令', async (t) => {
  const { send, store, windows, baseHits, state, scripts } = await fixture(t);
  const before = await send('order-shops');
  assert.equal(before.body.canBindLocalPdd, true);
  assert.equal(before.body.shops.length, 0);
  assert.equal(windows.length, 0);
  for (const body of [
    '',
    '../web',
    'https://example.org',
    'a\n登录',
    { name: state.name, js: 'evil' },
    null,
  ])
    assert.equal((await send('pdd-login-open', body)).statusCode, 400);
  assert.equal(
    (await send('pdd-login-open', state.name, { origin: 'https://evil.invalid' })).statusCode,
    403,
  );
  assert.equal(windows.length, 0);
  const r = await send('pdd-login-open', state.name);
  const { id } = r.body;
  assert.match(id, /^localpdd:[a-f0-9]{64}$/);
  assert.equal((await send('pdd-login-open', state.name)).body.id, id);
  assert.equal(windows.length, 1);
  assert.equal(scripts.length, 0);
  assert.equal((await send('order-shops')).body.shops.length, 0);
  assert.equal(store.all('shops').length, 0);
  assert.equal((await send('pdd-login-confirm', 'localpdd:' + 'c'.repeat(64))).statusCode, 400);
  assert.equal((await send('pdd-login-cancel', id)).statusCode, 200);
  assert.equal(windows[0].closed, true);
  assert.equal((await send('pdd-login-confirm', id)).statusCode, 400);
  assert.deepEqual(baseHits, []);
});
test('独立拼多多店核对店名和两个编号，验证页、错店、重复店、错误账号不能用于任务，关闭重开仍只复用本店资料', async (t) => {
  const { account, store, windows, state, send, baseHits, platforms, create, remote, directory } =
    await fixture(t);
  const original = { ...state };
  const { id } = await account.open(state.name);
  for (const patch of [
    { name: '别的店' },
    { mallId: null },
    { userId: 0 },
    { mallId: '1008' },
    { active: false },
    { challenge: true },
    { url: 'https://mms.pinduoduo.com.example.org/' },
    { url: origin + '/login/' },
    { url: origin + '/goods/goods_add/index' },
  ]) {
    Object.assign(state, original, patch);
    await assert.rejects(account.confirm(id), undefined, JSON.stringify(patch));
    assert.equal(store.all('shops').length, 0);
  }
  Object.assign(state, original);
  const result = await send('pdd-login-confirm', id);
  assert.equal(result.statusCode, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body, { verified: true });
  const item = store.all('shops')[0];
  assert.equal(item.userId, 511);
  assert.equal(item.mallId, 1008);
  assert.equal(item.browserProfile.provider, 'pdd-local');
  assert.equal(item.id, id);
  assert.equal(item.account, '');
  assert(!item.credentialsSaved);
  const entries = (await send('order-shops')).body;
  assert.equal(entries.shops.length, 1);
  assert.equal(entries.shops[0].session, 'saved');
  assert(entries.collectorLocked);
  assert.doesNotMatch(
    JSON.stringify(entries),
    /userId|mallId|PRIVATE_USER|cookie|password|account|cdp_port/,
  );
  assert.equal((await send('check-order-session', id)).body.verified, true);
  assert.equal(windows.length, 1);
  assert.equal((await send('pdd-login-open', state.name)).body.id, id);
  assert.equal(windows.length, 1);
  state.userId = 505;
  await assert.rejects(account.confirm(id), /账号|身份|操作员/);
  await assert.rejects(
    account.verifySession(id, async () => ({ mallId: 1008, userId: 505 })),
    /身份|操作员|不一致/,
  );
  await account.cancel(id);
  assert(!windows[0].closed);
  windows[0].close();
  Object.assign(state, original);
  const again = new (mod().LocalPddDirectory)(store, create, remote, directory);
  assert.equal((await again.directory()).shops[0].id, id);
  const port = again.port(id);
  await port.connect();
  assert.equal(windows[1].id, id);
  state.name = '另一个名称';
  const next = await again.open(state.name);
  await assert.rejects(again.confirm(next.id), /已.*绑定|重复/);
  assert.equal(store.all('shops').length, 1);
  assert.equal(platforms.forShop(item).id, 'pdd');
  assert.deepEqual(baseHits, []);
});
test('独立窗口只能执行内置读取和填报，禁止未绑定、跨窗口、位于其他页面或暂停后继续', async (t) => {
  const { account, store, state, windows, scripts } = await fixture(t);
  const { id } = await account.open(state.name);
  const profile = { provider: 'pdd-local', profileId: id };
  await assert.rejects(async () => account.port(id).connect());
  await account.confirm(id);
  const b = new BrowserBridge(origin + '/home/', [], undefined, account.port(id));
  await assert.rejects(b.connect({ ...profile, profileId: 'localpdd:' + 'a'.repeat(64) }));
  await assert.rejects(new BrowserBridge(origin + '/home/').connect(profile));
  await b.connect(profile);
  assert.equal(await b.eval('1+1'), 2);
  const n = scripts.length;
  await assert.rejects(b.call('navigate', { url: 'https://example.com' }));
  await assert.rejects(b.call('cdp', {}));
  await assert.rejects(
    async () =>
      withBridgeGate(
        () => {
          throw Error('已暂停');
        },
        () => b.eval('1+1'),
      ),
    /暂停/,
  );
  assert.equal(scripts.length, n);
  state.url = origin + '/goods/goods_add/index';
  await assert.rejects(b.eval('1+1'));
  assert.equal(scripts.length, n);
  windows[0].close();
  await assert.rejects(b.eval('1+1'));
  assert.equal(windows.length, 1);
  assert.equal(store.all('tasks').length, 0);
});
test('已单独登录拼多多可预检，原指标看板锁定时无法借此选中其他店，启动只用原账号并只保存草稿', async (t) => {
  const { dir, state, account, store, drafts, baseHits, platforms } = await fixture(t);
  const { id } = await account.open(state.name);
  await account.confirm(id);
  const img = await require('../dist-electron/electron/importer').saveImageBytes(
    fs.readFileSync('resources/icon.png'),
    '1.png',
    path.join(dir, 'assets'),
  );
  store.saveAssets([img]);
  const p = toTargetProduct(
    {
      goodsId: '88899',
      platform: 'taobao',
      title: '棉质收纳包',
      brand: '',
      price: '69',
      sourceCategory: '箱包 > 收纳包',
      main: [img],
      detail: [{ ...img, name: 'd.png' }],
      variants: [],
      warnings: [],
    },
    'pdd',
    { autoCategory: true, stock: '0', reference: '79', shipping: '48小时', freight: '本店模板' },
  );
  const [saved] = sanitizeProducts(store, [p]);
  store.saveProducts([saved]);
  const input = {
    products: [{ id: saved.id, savedAt: saved.savedAt }],
    selections: [{ shopId: id }],
  };
  assert.equal((await drafts.request('draft-plan', input)).ready, 1);
  await assert.rejects(
    drafts.request('draft-plan', { ...input, selections: [{ shopId: 'order:' + '1'.repeat(64) }] }),
    /解锁/,
  );
  let steps = 0;
  platforms.adapterFor = () => ({
    execute: async (task, shop, context) => {
      assert.equal(shop.id, id);
      assert(task.webDraftOnly);
      assert.equal(task.executionMode, 'pdd_api');
      context.patch({
        status: 'succeeded',
        goodsId: '131',
        saveAttemptedAt: new Date().toISOString(),
      });
      steps++;
    },
  });
  const batch = await drafts.request('draft-start-ready', input);
  assert.equal(batch.taskIds.length, 1, JSON.stringify(batch.report.issues));
  for (let i = 0; i < 50 && drafts.busy; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(steps, 1);
  assert.deepEqual(baseHits, []);
});
