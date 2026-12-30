const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { BrowserBridge, withBridgeGate } = require('../dist-electron/electron/browser-bridge');
const { orderCollector } = require('../dist-electron/electron/order-collector');
const home = 'https://shop.jd.com/';
const draftList = 'https://wares-jdm.jd.com/ware/wareList?activeTab=DraftWare&businessModel=0';
const draft = 'https://wares-jdm.jd.com/popPublish/?draftId=12345678';
const profile = (n) => ({ provider: 'order-collector', profileId: 'order:' + n.repeat(64) });

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'listing-tabs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tabs = new Map([['user', home]]);
  const openers = new Map();
  const navigated = [],
    closed = [],
    dialogs = [],
    sockets = [];
  let created = 0;
  const state = { endpoint: 'ws://127.0.0.1:9999/devtools/browser/test', dialog: null };
  t.mock.method(orderCollector, 'open', async () => state.endpoint);
  class Socket {
    readyState = 1;
    listeners = {};
    constructor() {
      sockets.push(this);
    }
    addEventListener(event, cb) {
      this.listeners[event] = cb;
      if (event === 'open') queueMicrotask(cb);
    }
    close() {
      this.readyState = 3;
      this.listeners.close();
    }
    emit(msg) {
      queueMicrotask(() => this.listeners.message({ data: JSON.stringify(msg) }));
    }
    send(raw) {
      const { id, method, params, sessionId } = JSON.parse(raw);
      const result = () => {
        if (method === 'Target.getTargets')
          return {
            targetInfos: [...tabs].map(([targetId, url]) => ({
              type: 'page',
              targetId,
              url,
              openerId: openers.get(targetId),
            })),
          };
        if (method === 'Target.createTarget') {
          const targetId = 't' + ++created;
          tabs.set(targetId, params.url);
          return { targetId };
        }
        if (method === 'Target.attachToTarget') return { sessionId: params.targetId };
        if (method === 'Target.closeTarget') {
          closed.push(params.targetId);
          return { success: tabs.delete(params.targetId) };
        }
        if (method === 'Page.navigate') {
          assert.ok(tabs.has(sessionId));
          navigated.push(sessionId);
          if (state.dialog) {
            this.emit({
              method: 'Page.javascriptDialogOpening',
              sessionId: state.dialog.sessionId || sessionId,
              params: { type: state.dialog.type, url: tabs.get(sessionId) },
            });
          }
          if (state.dialog?.type !== 'beforeunload') tabs.set(sessionId, params.url);
          return {};
        }
        if (method === 'Page.handleJavaScriptDialog') {
          dialogs.push([sessionId, params.accept]);
          return {};
        }
        if (method === 'Runtime.evaluate') {
          const href = tabs.get(sessionId);
          const value = params.expression.startsWith('location.href===')
            ? href === JSON.parse(params.expression.slice('location.href==='.length))
            : { href, ready: 'complete' };
          return { result: { value } };
        }
        if (['Page.enable', 'Page.disable', 'Target.detachFromTarget'].includes(method)) return {};
        throw Error(method);
      };
      this.emit({ id, result: result() });
    }
  }
  const original = global.WebSocket;
  global.WebSocket = Socket;
  t.after(() => (global.WebSocket = original));
  const create = () => new BrowserBridge(home, [draftList], dir);
  return {
    create,
    dir,
    tabs,
    openers,
    sockets,
    navigated,
    closed,
    dialogs,
    state,
    created: () => created,
  };
}
test('同店只使用自建页，断线和重启后找回原页，跨店隔离，人工关页或转到其他网站后补建', async (t) => {
  const { create, dir, tabs, sockets, navigated, created, state } = fixture(t);
  const first = create();
  await first.connect(profile('a'));
  await first.connect(profile('a'));
  assert.equal(created(), 1);
  sockets.at(-1).close();
  await first.connect(profile('a'));
  assert.equal(created(), 1);
  const restored = create();
  await restored.connect(profile('a'));
  assert.equal(created(), 1);
  await create().connect(profile('b'));
  assert.equal(created(), 2);
  assert.ok(navigated.every((id) => id === 't1'));
  tabs.set('t1', 'https://example.org/');
  await restored.connect(profile('a'));
  assert.equal(created(), 3);
  tabs.delete('t3');
  await restored.connect(profile('a'));
  assert.equal(created(), 4);
  assert.equal(tabs.get('t1'), 'https://example.org/');
  assert.equal(tabs.get('user'), home);
  assert.ok(!navigated.includes('user'));
  const folder = path.join(dir, 'listing-tabs');
  for (const file of fs.readdirSync(folder)) {
    assert.match(file, /^[a-f0-9]{64}$/);
    assert.match(fs.readFileSync(path.join(folder, file), 'utf8'), /^t\d+$/);
  }
  state.endpoint += '2';
  await restored.connect(profile('a'));
  assert.equal(created(), 5);
});
test('同一店铺的并发连接只创建一个工作页，不同店铺可以并行', async (t) => {
  const { create, created, tabs } = fixture(t);
  const a = create(),
    b = create(),
    c = create();
  await Promise.all([
    a.connect(profile('a')),
    b.connect(profile('a')),
    a.connect(profile('a')),
    c.connect(profile('b')),
  ]);
  assert.equal(created(), 2);
  assert.equal(a.cdp.targetId, b.cdp.targetId);
  assert.notEqual(a.cdp.targetId, c.cdp.targetId);
  assert.equal(tabs.size, 3);
});
test('取消的任务不能打开商家页面或占住店铺的连接队列', async (t) => {
  const { create, created } = fixture(t);
  const bridge = create();
  await assert.rejects(
    withBridgeGate(
      () => {
        throw Error('已暂停');
      },
      () => bridge.connect(profile('a')),
    ),
    /已暂停/,
  );
  assert.equal(created(), 0);
  assert.equal(orderCollector.open.mock.callCount(), 0);
  await bridge.connect(profile('a'));
  assert.equal(created(), 1);
});
test('离开提示只在明确的当前工作页上处理，不能确认上架弹窗或丢弃其他页面', async (t) => {
  const { create, tabs, state, dialogs, created } = fixture(t);
  const b = create();
  await b.connect(profile('a'));
  tabs.set('t1', draft);
  state.dialog = { type: 'beforeunload' };
  await assert.rejects(b.connect(profile('a'), { retryUrl: draft + '9' }), /未保存/);
  assert.deepEqual(dialogs, [['t1', false]]);
  assert.equal(tabs.get('t1'), draft);
  await b.connect(profile('a'), { retryUrl: draft });
  assert.deepEqual(dialogs, [
    ['t1', false],
    ['t1', true],
  ]);
  state.dialog = { type: 'confirm' };
  await b.navigate(draftList, { leaveSaved: true });
  state.dialog = { type: 'beforeunload', sessionId: 'user' };
  await b.navigate(home, { leaveSaved: true });
  assert.equal(dialogs.length, 2);
  assert.equal(created(), 1);
});
test('京麦异步打开草稿时只接管来自工作页的确切子页，保留同址手工页面', async (t) => {
  const { create, tabs, openers, closed, created } = fixture(t);
  const b = create();
  await b.connect(profile('a'));
  await b.navigate(draftList);
  tabs.set('human', draft);
  openers.set('human', 'user');
  tabs.set('child', draft);
  openers.set('child', 't1');
  assert.equal(await b.adoptWorkPopup({ targetId: 'human', url: draft }, draftList), false);
  assert.equal(await b.adoptWorkPopup({ targetId: 'child', url: draft + '9' }, draftList), false);
  assert.equal(await b.adoptWorkPopup({ targetId: 'child', url: draft }, home), false);
  assert.equal(await b.adoptWorkPopup({ targetId: 'child', url: draft }, draftList), true);
  assert.deepEqual(closed, ['t1']);
  assert.equal(tabs.get('human'), draft);
  assert.equal(tabs.get('user'), home);
  assert.equal(b.cdp.targetId, 'child');
  assert.ok(b.ownsCurrentTab);
  const next = create();
  await next.connect(profile('a'));
  assert.equal(next.cdp.targetId, 'child');
  assert.equal(created(), 1);
});

test('工作页被关掉后中断当前导航，重新连接只补开一次', async (t) => {
  const { create, tabs, sockets, created } = fixture(t);
  const b = create();
  await b.connect(profile('d'));
  const id = b.cdp.targetId;
  tabs.delete(id);
  sockets.at(-1).emit({ method: 'Target.detachedFromTarget', params: { sessionId: id } });
  await Promise.resolve();
  await assert.rejects(b.navigate(draft), /工作页/);
  assert.equal(created(), 1);
  await b.connect(profile('d'));
  assert.equal(created(), 2);
  await b.connect(profile('d'));
  assert.equal(created(), 2);
});

test('京麦只沿用本次任务的草稿页，处理异步子页时忽略无关页面、旧页面及同址页面', async (t) => {
  const { JdAdapter } = require('../dist-electron/electron/platforms/jd-adapter');
  const parent = { targetId: 'parent', tabId: 10, url: draftList };
  const existing = { targetId: 'existing', tabId: 11, url: draft, openerId: parent.targetId };
  const child = { targetId: 'child', tabId: 12, url: draft, openerId: parent.targetId };
  const manual = { targetId: 'manual', tabId: 13, url: draft, openerId: 'user' };
  const task = {
    productSnapshot: { title: '小号', brand: 'BACH' },
    saveAttemptedAt: new Date().toISOString(),
  };
  const adapter = new JdAdapter('', async () => assert.fail());
  const actions = [];
  let opened,
    clicked = false,
    after = [];
  adapter.bridge = {
    workTargetId: 'parent',
    async navigate(url, options) {
      assert.ok(!options?.newTab);
      actions.push(['navigate', url]);
    },
    async call(method) {
      if (method === 'list_tabs') return { tabs: clicked ? after : [parent, existing] };
      assert.equal(method, 'cdp');
      assert.equal(clicked, false);
      clicked = true;
      return { result: { value: opened } };
    },
    async wait(fn) {
      const response = await fn();
      if (!response) throw Error('没有唯一匹配');
      return response;
    },
    async adoptWorkPopup(tab, listUrl) {
      actions.push(['adopt', tab.targetId, listUrl]);
      return true;
    },
    async focusTab() {
      assert.fail('不能按网址借用其他窗口');
    },
    async eval() {
      throw Error('已到表单核对');
    },
  };
  const attempt = async (response, tabs, expected) => {
    actions.length = 0;
    clicked = false;
    after = tabs;
    opened = response;
    await assert.rejects(adapter.readDraft(task, '12345678'), expected);
  };
  await attempt('opened', [existing, parent, manual, child], /已到表单核对/);
  assert.deepEqual(actions, [
    ['navigate', draftList],
    ['adopt', 'child', draftList],
  ]);
  await attempt('opened', [existing, parent, manual], /没有唯一匹配/);
  assert.deepEqual(actions, [['navigate', draftList]]);
  await attempt('opened', [parent, child, { ...child, targetId: 'other' }], /没有唯一匹配/);
  await attempt('opened', [{ ...parent, url: draft }], /已到表单核对/);
  assert.deepEqual(actions, [['navigate', draftList]]);
  await attempt({ draftUrl: draft }, [], /已到表单核对/);
  assert.deepEqual(actions, [
    ['navigate', draftList],
    ['navigate', draft],
  ]);
  await attempt({ draftUrl: draft + '0' }, [], /不一致/);
  assert.deepEqual(actions, [['navigate', draftList]]);
});

test('工作页被接管后检查到地址变化，停止回收并保留原页', async (t) => {
  const { create, tabs, openers, closed } = fixture(t);
  const b = create();
  await b.connect(profile('7'));
  await b.navigate(draftList);
  tabs.set('child', draft);
  openers.set('child', 't1');
  const attach = b.cdp.attachTarget.bind(b.cdp);
  b.cdp.attachTarget = async (id, timeout) => {
    const s = await attach(id, timeout);
    if (id === 'child') tabs.set('child', 'https://example.org/');
    return s;
  };
  assert.equal(await b.adoptWorkPopup({ targetId: 'child', url: draft }, draftList), false);
  assert.equal(b.cdp.targetId, 't1');
  assert.equal(b.ownsCurrentTab, true);
  assert.equal(tabs.get('t1'), draftList);
  assert.deepEqual(closed, []);
});

test('重启时按磁盘记录的店铺与浏览器进程找回专用页，其他同域页不受影响', async (t) => {
  const { create, tabs, state, dir, created } = fixture(t);
  state.endpoint += '-restart';
  const shop = profile('8');
  const key = require('node:crypto')
    .createHash('sha256')
    .update(JSON.stringify([shop.profileId, new URL(home).origin, state.endpoint]))
    .digest('hex');
  const folder = path.join(dir, 'listing-tabs');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, key), 'owned-1');
  tabs.set('owned-1', draft);
  const b = create();
  await b.connect(shop);
  assert.equal(b.cdp.targetId, 'owned-1');
  assert.equal(created(), 0);
  await b.navigate(draftList, { newTab: true });
  assert.equal(created(), 0);
  assert.equal(tabs.get('user'), home);
  assert.equal(tabs.get('owned-1'), draftList);
});

test('千牛、京麦、抖店的真实任务入口分别复用店铺工作页，不借用已在前台的页面', async (t) => {
  const { dir, tabs, created } = fixture(t);
  const { PlatformRegistry } = require('../dist-electron/electron/platforms/registry');
  const platformEntries = [
    ['jd', home],
    ['taobao', 'https://myseller.taobao.com/home.htm'],
    ['douyin', 'https://fxg.jinritemai.com/ffa/mshop/home'],
  ];
  for (let pass = 0; pass < 2; pass++) {
    const registry = new PlatformRegistry(dir, async () => assert.fail());
    for (const [i, [platform, url]] of platformEntries.entries()) {
      const shop = { platform, browserProfile: profile(String(i + 1)) };
      const app = registry.forShop(shop).adapter;
      const bridge = platform === 'douyin' ? await app.open(false, shop) : app.bridge;
      if (platform !== 'douyin') await bridge.connect(shop.browserProfile);
      assert.equal(bridge.ownsCurrentTab, true);
      assert.equal(tabs.get(bridge.workTargetId), url);
      await bridge.navigate(new URL('/example', url).href);
    }
  }
  assert.equal(created(), 3);
  assert.equal(tabs.get('user'), home);
});

test('同店工作页已经在首页时免二次跳转，只读重连精确恢复原标签，原标签消失时不新建', async (t) => {
  const { create, tabs, navigated, created, state } = fixture(t);
  t.mock.method(orderCollector, 'existingWindow', async () => state.endpoint);
  const a = create(),
    s = profile('f');
  await a.connect(s);
  await a.connect(s);
  assert.equal(navigated.length, 0);
  const target = a.workTargetId;
  tabs.set(target, draftList);
  const second = create();
  assert.equal(await second.restoreOrderWorkTab(s), true);
  assert.equal(second.workTargetId, target);
  tabs.delete(target);
  assert.equal(await create().restoreOrderWorkTab(s), false);
  assert.equal(created(), 1);
  assert.equal(navigated.length, 0);
});
test('只允许离开已经读回核验通过、期间无用户编辑且字段未变的千牛原工作页', async (t) => {
  const { launchBrowser } = require('./page-agent-browser.cjs');
  const { watchListingForm } = require('../dist-electron/electron/listing-tab');
  const browser = await launchBrowser(t);
  if (!browser) return;
  const page = await browser.newPage();
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html;charset=utf-8',
      body: '<div id="sell-field-title"><input value="本机资料"></div><input id="qty" value="0"><button>保存草稿</button>',
    }),
  );
  const watch = (mode, token = 'once') =>
    page.evaluate(
      '(' +
        watchListingForm.toString() +
        ')(' +
        JSON.stringify(mode) +
        ',' +
        JSON.stringify(token) +
        ')',
    );
  await page.goto('https://item.upload.taobao.com/sell/v2/publish.htm?catId=500');
  assert.equal(await watch('check'), false);
  assert.equal(await watch('watch'), true);
  assert.equal(await watch('check', 'other'), false);
  assert.equal(await watch('check'), true);
  await page.locator('#qty').evaluate((el) => (el.value = '1'));
  assert.equal(await watch('check'), false);
  await watch('watch');
  await page.locator('#qty').fill('200');
  await page.locator('#qty').fill('1');
  assert.equal(await watch('check'), false);
  await watch('watch');
  await page.evaluate(() => history.pushState({}, '', '?catId=4'));
  assert.equal(await watch('check'), false);
  await page.goto('https://item.upload.taobao.com/sell/v2/publish.htm?dbDraftId=345&catId=500');
  assert.equal(await watch('watch'), false);
});
