const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../dist-electron/electron/store');
const { newProduct } = require('../dist-electron/src/domain');

async function fixture(
  t,
  readOrderShops,
  checkOrderSession,
  drafts,
  pages,
  collector = {},
  webAgent,
  unlockOrderShops,
) {
  const { createDevApi } = require('../scripts/dev-web-api.cjs');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-web-test-'));
  const store = await Store.open(base);
  t.after(() => {
    store.close();
    fs.rmSync(base, { force: true, recursive: true });
  });
  const assets = path.join(base, 'assets');
  fs.mkdirSync(assets);
  const api = createDevApi({
    store,
    readOrderShops,
    unlockOrderShops,
    checkOrderSession,
    drafts,
    assets,
    downloads: base,
    collector,
    pages,
    webAgent,
    origin: 'http://127.0.0.1:5179',
  });
  const send = async (route, data, headers = {}, method = 'POST') => {
    const req = Readable.from([Buffer.from(JSON.stringify(data ?? null))]);
    req.url = '/__goods/' + route;
    req.method = method;
    req.headers = {
      host: '127.0.0.1:5179',
      origin: 'http://127.0.0.1:5179',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      ...headers,
    };
    const res = {
      statusCode: 200,
      setHeader() {},
      end(body) {
        this.body = body;
      },
    };
    await api(req, res, () => {
      res.statusCode = 404;
    });
    return res;
  };
  return { store, send, assets };
}
test('网页解锁仅允许无参数的同源显式请求，凭证和验证错误不传给网页', async (t) => {
  const route = 'unlock-order-shops';
  const off = await fixture(t);
  assert.equal((await off.send(route, null)).statusCode, 404);
  let n = 0;
  const { send } = await fixture(t, null, null, null, null, {}, null, async () => {
    if (++n === 2) throw Error('private');
    return { token: 'private' };
  });
  assert.equal((await send(route, { pin: 'x' })).statusCode, 400);
  assert.equal((await send(route, null, { origin: 'https://example.org' })).statusCode, 403);
  assert.equal(n, 0);
  assert.deepEqual(JSON.parse((await send(route, null)).body), { unlocked: true });
  const result = await send(route, null);
  assert.equal(result.statusCode, 423);
  assert.doesNotMatch(result.body, /private/);
});
test('网页只能同源只读获取订单店铺目录，不能指定库路径或调用店铺写入接口', async (t) => {
  const directory = {
    status: 'ready',
    shops: [{ id: 'order:1', name: '一号店', channel: '千牛', platform: 'taobao' }],
  };
  let calls = 0;
  const { send, store } = await fixture(t, (...args) => {
    assert.equal(args.length, 0);
    calls++;
    return directory;
  });
  assert.equal(
    (await send('order-shops', null, { origin: 'https://example.org' })).statusCode,
    403,
  );
  assert.equal((await send('order-shops', { path: 'other.db' })).statusCode, 400);
  assert.equal((await send('shops:save', {})).statusCode, 404);
  assert.deepEqual(JSON.parse((await send('order-shops')).body), directory);
  assert.equal(calls, 1);
  assert.deepEqual(store.all('shops'), []);
});
test('网页调试只接受本机同源请求，不允许操作店铺、任务或浏览器连接', async (t) => {
  const { send } = await fixture(t);
  assert.equal((await send('load', null, { origin: 'https://example.org' })).statusCode, 403);
  assert.equal((await send('save', [], { host: 'localhost:80' })).statusCode, 403);
  assert.equal((await send('load', null, {}, 'GET')).statusCode, 405);
  assert.equal((await send('tasks:run', [])).statusCode, 404);
  assert.equal((await send('shops:login', {})).statusCode, 404);
  assert.equal(
    (
      await send('collect', {
        input: 'https://item.taobao.com/item.htm?id=1234567',
        useBrowser: true,
      })
    ).statusCode,
    400,
  );
});
test('网页调试保存后重读保持 SKU 库存并可删除，不返回店铺密文或无关文件', async (t) => {
  const { send, store, assets } = await fixture(t);
  store.saveShop({ id: 'demo', account: 'not-in-web' }, 'not-in-web');
  const product = newProduct('TEST01', '示例');
  product.skus[0].stock = '50';
  const id = 'a'.repeat(64);
  const asset = {
    id,
    name: 'a.png',
    url: 'media://asset/' + id,
    bytes: 3,
    width: 800,
    height: 800,
    format: 'png',
  };
  store.saveAssets([asset]);
  fs.writeFileSync(path.join(assets, id), 'img');
  product.main = [asset.name];
  product.images[asset.name] = asset;
  assert.equal((await send('save', [product])).statusCode, 200);
  const result = await send('load');
  assert.equal(JSON.parse(result.body)[0].skus[0].stock, '50');
  assert.ok(!String(result.body).includes('not-in-web'));
  assert.equal((await send('asset/' + id, null, {}, 'GET')).body.toString(), 'img');
  assert.equal(
    (await send('asset/' + id, null, { 'sec-fetch-site': 'cross-site' }, 'GET')).statusCode,
    403,
  );
  assert.equal((await send('asset/../workspace.sqlite', null, {}, 'GET')).statusCode, 404);
  assert.equal((await send('remove', [product.id])).statusCode, 200);
  assert.deepEqual(JSON.parse((await send('load')).body), []);
});

test('网页默认禁用会话核对，显式启用后只接受同源目录标识，不返回后台身份或保存绑定', async (t) => {
  const route = 'check-order-session';
  const id = 'order:' + 'a'.repeat(64);
  const off = await fixture(t);
  assert.equal((await off.send(route, id)).statusCode, 404);
  const calls = [];
  const { send, store } = await fixture(
    t,
    async () => ({ status: 'ready', shops: [] }),
    async (shopId) => {
      calls.push(shopId);
      if (shopId !== id) throw Error('private');
      return { account: 'private', douyinShopId: 'private' };
    },
  );
  assert.equal(JSON.parse((await send('order-shops')).body).canCheckSession, true);
  assert.equal((await send(route, id, { origin: 'https://example.org' })).statusCode, 403);
  assert.equal((await send(route, { id, mode: 'relogin' })).statusCode, 400);
  assert.equal((await send(route, 'taobao-03')).statusCode, 400);
  assert.deepEqual(calls, []);
  const rejected = await send(route, 'order:' + 'b'.repeat(64));
  assert.equal(rejected.statusCode, 400);
  assert.doesNotMatch(rejected.body, /private/);
  assert.deepEqual(JSON.parse((await send(route, id)).body), { verified: true });
  assert.equal(calls.at(-1), id);
  assert.deepEqual(store.all('shops'), []);
});

test('真实草稿路由默认关闭，启用后仍要求同源和明确的 POST 请求', async (t) => {
  const off = await fixture(t);
  assert.equal((await off.send('draft-start', {})).statusCode, 404);
  const calls = [];
  const { send } = await fixture(t, undefined, undefined, {
    request: async (op, data) => {
      calls.push([op, data]);
      return { tasks: [] };
    },
  });
  assert.equal((await send('draft-start', {}, { origin: 'https://example.org' })).statusCode, 403);
  assert.equal((await send('draft-start', {}, {}, 'GET')).statusCode, 405);
  assert.equal((await send('publish', {})).statusCode, 404);
  assert.deepEqual(JSON.parse((await send('draft-status', null)).body), { tasks: [] });
  assert.deepEqual(calls, [['draft-status', null]]);
});

test('网页扩展脚本仅通过同源命令管理版本，不能从网页传入脚本或密钥', async (t) => {
  const { PageAgent } = require('../dist-electron/electron/page-agent');
  const { store } = await fixture(t);
  const pages = new PageAgent(
    store,
    () => true,
    async () => ({ title: 0 }),
  );
  const page = {
    url: 'https://item.jd.com/123456789.html',
    blocked: false,
    nodes: [{ field: 'title', shape: 'MAIN>H2.headline', values: ['测试用商品名称'] }],
  };
  await pages.recoverLink(
    page.url,
    { title: '', main: [], detail: [], warnings: [] },
    async (code) => (code === 'location.href' ? page.url : page),
    new AbortController().signal,
  );
  const seen = [];
  const { send } = await fixture(t, undefined, undefined, undefined, pages, {
    collect: async (...args) => {
      seen.push(args);
      return { title: '导入成功' };
    },
  });
  assert.equal(
    (await send('page-scripts', null, { origin: 'https://other.invalid' })).statusCode,
    403,
  );
  const list = await send('page-scripts');
  assert.equal(list.statusCode, 200);
  assert.doesNotMatch(list.body, /测试用商品名称|123456789|apiKey/);
  const { id, version } = JSON.parse(list.body).rules[0];
  assert.equal(
    (await send('page-script-update', { id, version, action: 'disable', code: 'write()' }))
      .statusCode,
    400,
  );
  assert.equal(
    (await send('page-script-update', { id, version, action: 'disable' })).statusCode,
    200,
  );
  assert.equal(pages.rules()[0].disabled, true);
  const collect = await send('collect', { input: page.url, pages: { key: 'from-client' } });
  assert.equal(collect.statusCode, 200);
  assert.equal(seen[0][5], pages);
  assert.equal(seen[0][0].pages, undefined);
});

test('网页 CLI 由启动进程授权，切换只保留模型和强度，不允许网页传入命令、密钥或启动诊断', async (t) => {
  const { WebAgentSettings } = require('../dist-electron/electron/web-agent');
  const { AgentService } = require('../dist-electron/electron/agent-service');
  const { store } = await fixture(t);
  const env = {
    GOODS_WEB_COLLECT_AGENT: '1',
    GOODS_WEB_AGENT_KEY: 'secret-fixture',
    GOODS_WEB_AGENT_URL: 'https://server-only.invalid/v1',
    GOODS_WEB_AGENT_MODEL: 'server-only-model',
  };
  const disabled = new WebAgentSettings(store, env);
  const no = await fixture(
    t,
    undefined,
    undefined,
    undefined,
    { library: () => ({}) },
    {},
    disabled,
  );
  assert.equal((await no.send('agent-clis')).statusCode, 404);
  assert.equal((await no.send('web-agent-select', { provider: 'claude' })).statusCode, 404);
  assert.equal(JSON.parse((await no.send('page-scripts')).body).webBackend, undefined);
  const web = new WebAgentSettings(store, { ...env, GOODS_WEB_CLI: '1' });
  const service = AgentService.forWeb(store, web.runtime);
  const collector = { busy: false };
  const { send } = await fixture(t, undefined, undefined, undefined, service.pages, collector, web);
  const selection = { provider: 'claude', cli: { claude: { model: 'sonnet', effort: 'high' } } };
  assert.equal(
    (await send('web-agent-select', selection, { origin: 'https://bad.invalid' })).statusCode,
    403,
  );
  for (const unsafe of [
    null,
    {},
    { ...selection, apiKey: 'other' },
    { ...selection, baseUrl: 'http://127.0.0.1' },
    { ...selection, command: 'echo hello' },
    { ...selection, autoDiagnose: true },
    { ...selection, provider: 'bash' },
    { ...selection, cli: { claude: { path: '/tmp/bad' } } },
  ]) {
    assert.equal((await send('web-agent-select', unsafe)).statusCode, 400);
  }
  assert.equal((await send('agent-clis', { path: '/tmp/anything' })).statusCode, 400);
  assert.equal((await send('agent-test', { prompt: 'test' })).statusCode, 404);
  assert.equal(service.config().provider, 'api');
  collector.busy = true;
  assert.equal((await send('web-agent-select', selection)).statusCode, 409);
  collector.busy = false;
  const result = await send('web-agent-select', selection);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(JSON.parse(result.body).webBackend, selection);
  assert.equal(service.config().provider, 'claude');
  assert.equal(service.config().autoDiagnose, false);
  assert.equal(service.config().autoCollect, true);
  assert.deepEqual(
    new WebAgentSettings(store, { ...env, GOODS_WEB_CLI: '1' }).selection(),
    selection,
  );
  assert.equal(new WebAgentSettings(store, env).runtime.provider, 'api');
  const state = await send('page-scripts');
  assert.deepEqual(JSON.parse(state.body).webBackend, selection);
  assert.doesNotMatch(
    result.body + state.body + JSON.stringify(store.setting('web-agent-backend')),
    /secret-fixture|server-only|apiKey|baseUrl/,
  );
  assert.equal(store.setting('agent'), undefined);
  assert.equal((await send('web-agent-select', { provider: 'api' })).statusCode, 200);
  assert.equal(service.config().provider, 'api');
  assert.equal(service.config().model, 'server-only-model');
});
test('网页版可在启动时预选任意受支持的 CLI，真实任务权限保持独立', async (t) => {
  const { WebAgentSettings } = require('../dist-electron/electron/web-agent');
  const { store } = await fixture(t);
  for (const provider of ['codex', 'claude', 'agy']) {
    const settings = new WebAgentSettings(store, {
      GOODS_WEB_AGENT_PROVIDER: provider,
      GOODS_WEB_AGENT_MODEL: 'my-model',
      GOODS_WEB_AGENT_EFFORT: 'max',
      GOODS_WEB_AGENT: '1',
      GOODS_WEB_LOCATE: '1',
    });
    assert.deepEqual(settings.selection(), {
      provider,
      cli: { [provider]: { model: 'my-model', effort: 'max' } },
    });
    assert.equal(settings.runtime.autoDiagnose, false);
    assert.equal(settings.runtime.autoLocate, false);
    assert.equal(settings.runtime.model, '');
  }
  assert.throws(() => new WebAgentSettings(store, { GOODS_WEB_AGENT_PROVIDER: 'unknown' }), /后端/);
  assert.throws(
    () =>
      new WebAgentSettings(store, {
        GOODS_WEB_AGENT_PROVIDER: 'agy',
        GOODS_WEB_AGENT_EFFORT: '--help',
      }),
    /强度/,
  );
});

test('网页草稿学习模式首次使用 Codex，重启尊重已选后端，普通启动仍为模拟模式', async (t) => {
  const { WebAgentSettings } = require('../dist-electron/electron/web-agent');
  const { AgentService } = require('../dist-electron/electron/agent-service');
  const { store } = await fixture(t);
  const env = {};
  const learning = new WebAgentSettings(store, env, 'drafts-with-ai');
  assert.equal(learning.realDrafts, true);
  assert.equal(learning.draftOnly, true);
  assert.equal(new WebAgentSettings(store, { GOODS_WEB_DRAFTS: '1' }).draftOnly, false);
  assert.equal(
    new WebAgentSettings(store, { GOODS_WEB_DRAFTS: '1', GOODS_WEB_DRAFT_ONLY: '1' }).draftOnly,
    true,
  );
  assert.equal(learning.selection().provider, 'codex');
  assert.deepEqual(env, {});
  const pages = AgentService.forWeb(store, learning.runtime).pages;
  const { collect, locate, recovery, localOnly } = pages.library();
  assert.deepEqual([collect, locate, recovery, localOnly], [true, true, true, false]);
  assert.equal(learning.runtime.autoReadPage, true);
  learning.select({ provider: 'claude', cli: { claude: { model: '', effort: 'high' } } });
  const next = new WebAgentSettings(store, env, 'drafts-with-ai');
  assert.deepEqual(next.selection(), learning.selection());
  const plain = new WebAgentSettings(store, env);
  assert.equal(plain.realDrafts, false);
  assert.equal(plain.selection(), undefined);
  assert.equal(plain.runtime.autoCollect, false);
  assert.equal(plain.runtime.autoLocate, false);
  assert.equal(plain.runtime.autoRecover, false);
});

test('草稿学习启动预设尊重显式关闭、仅本地脚本和已配置的 API', async (t) => {
  const { WebAgentSettings } = require('../dist-electron/electron/web-agent');
  const { store } = await fixture(t);
  const settings = new WebAgentSettings(
    store,
    {
      GOODS_WEB_DRAFTS: '0',
      GOODS_WEB_SCRIPTS_ONLY: '1',
      GOODS_WEB_COLLECT_AGENT: '0',
      GOODS_WEB_AGENT_URL: 'http://127.0.0.1:11434/v1',
      GOODS_WEB_AGENT_MODEL: 'test',
    },
    'drafts-with-ai',
  );
  assert.equal(settings.realDrafts, false);
  assert.equal(settings.runtime.provider, 'api');
  assert.equal(settings.runtime.pageScriptsOnly, true);
  assert.equal(settings.runtime.autoRecover, false);
  assert.equal(settings.runtime.autoLocate, false);
  assert.equal(settings.runtime.autoCollect, false);
  const noCli = new WebAgentSettings(store, { GOODS_WEB_CLI: '0' }, 'drafts-with-ai');
  assert.equal(noCli.selection(), undefined);
  assert.equal(noCli.runtime.provider, 'api');
});
