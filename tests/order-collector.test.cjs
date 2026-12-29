const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../dist-electron/electron/store');
const { usesBrowserLogin } = require('../dist-electron/src/domain');
const { channelKeyForShop } = require('../dist-electron/electron/task-runner');
const { TaobaoLogin } = require('../dist-electron/electron/platforms/taobao-login');
const { DouyinAdapter } = require('../dist-electron/electron/platforms/douyin-adapter');
const { OrderCollector } = require('../dist-electron/electron/order-collector');

const profile = {
  id: 'taobao-03',
  platform: 'taobao',
  shop_name: '弦乐店',
  account: 'private-member',
  seller_id: 'private-id',
  enabled: true,
  has_session: true,
  cdp_port: 9343,
};

function fixture(t, rows = [profile], rpc = true) {
  const calls = [];
  const state = { rows, ws: 'ws://127.0.0.1:9343/devtools/browser/mock', opened: profile.id };
  const transport = async (url, opts) => {
    const u = new URL(url);
    assert.equal(u.hostname, '127.0.0.1');
    assert.equal(opts.redirect, 'error');
    const body = opts.body ? JSON.parse(opts.body) : {};
    if (u.port === '8766' && !rpc) throw Error('offline');
    const route = u.port === '8766' ? body.path : u.pathname;
    calls.push([u.port, body.method || opts.method || 'GET', route]);
    if (u.port === '8766') assert.equal(u.pathname, '/api/metrics-board.rpc');
    function success(data, status = 200) {
      return Response.json(u.port === '8766' ? { status, json: data } : data, {
        status: u.port === '8766' ? 200 : status,
      });
    }
    if (route === '/api/profiles') return success(state.rows);
    if (route === '/api/open/taobao-03')
      return success({ ok: true, profile_id: state.opened, shop: profile.shop_name }, 202);
    if (route === '/json/version') return success({ webSocketDebuggerUrl: state.ws });
    if (route === '/json/list')
      return success([{ type: 'page', url: state.page || 'https://myseller.taobao.com/home.htm' }]);
    throw Error('unexpected request');
  };
  const collector = new OrderCollector(transport);
  return { collector, calls, state };
}
async function temporaryStore(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-login-'));
  const store = await Store.open(root);
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return store;
}

test('指标看板只返回目录和会话是否存在，端口、账号、后台编号留在主进程', async (t) => {
  const { collector, calls } = fixture(t, [
    profile,
    { ...profile, id: 'jd-00', cdp_port: 9340, platform: 'jd' },
    { ...profile, enabled: false, id: 'taobao-04', cdp_port: 9344 },
  ]);
  const dir = await collector.directory();
  assert.equal(dir.shops.length, 2);
  assert.equal(dir.shops[0].session, 'saved');
  assert.equal(dir.shops[1].platform, 'jd');
  assert.equal(dir.shops[1].session, 'saved');
  assert.doesNotMatch(JSON.stringify(dir), /9343|taobao-03|private|account|seller_id/);
  assert.deepEqual(calls, [['8766', 'GET', '/api/profiles']]);
});
test('只调用用户选中的打开后台，不触发登录、退出、清理或采集，兼容两种本机服务', async (t) => {
  for (const rpc of [true, false]) {
    const { collector, calls, state } = fixture(t, [profile], rpc);
    const [shop] = (await collector.directory()).shops;
    assert.equal(await collector.open(shop.id), state.ws);
    assert.deepEqual(
      calls.filter((a) => a[1] === 'POST'),
      [[rpc ? '8766' : '8765', 'POST', '/api/open/taobao-03']],
    );
    assert.ok(calls.some((a) => a[0] === '9343' && a[2] === '/json/version'));
    state.rows = [{ ...profile, shop_name: '另一家' }];
    await assert.rejects(collector.open(shop.id));
    assert.equal(calls.filter((a) => a[1] === 'POST').length, 1);
  }
});
test('缺少会话、关闭店铺、重复端口和伪造标识不能打开窗口', async (t) => {
  const { collector, calls, state } = fixture(t);
  const [shop] = (await collector.directory()).shops;
  for (const rows of [
    [{ ...profile, has_session: false }],
    [{ ...profile, enabled: false }],
    [profile, { ...profile, id: 'taobao-09', shop_name: '另一家' }],
    [{ ...profile, id: '../login' }],
  ]) {
    state.rows = rows;
    await assert.rejects(collector.open(shop.id));
  }
  await assert.rejects(collector.open('http://example.org'));
  assert.ok(calls.every((a) => a[1] === 'GET'));
});
test('拒绝错店回执及非本机、错误端口、带凭据的调试连接', async (t) => {
  const { collector, state } = fixture(t);
  const [shop] = (await collector.directory()).shops;
  state.opened = 'taobao-04';
  await assert.rejects(collector.open(shop.id));
  state.opened = profile.id;
  for (const host of ['example.org:9343', '127.0.0.1:9344', 'u@127.0.0.1:9343']) {
    state.ws = 'ws://' + host + '/devtools/browser/mock';
    await assert.rejects(collector.open(shop.id));
  }
});
test('只在后台身份通过后保存本机免密绑定，拒绝错店，按采集窗口隔离并发', async (t) => {
  const store = await temporaryStore(t);
  const { collector } = fixture(t);
  const [entry] = (await collector.directory()).shops;
  await assert.rejects(
    collector.bind(store, entry.id, async () => {
      throw Error('错店');
    }),
    /错店/,
  );
  assert.equal(store.all('shops').length, 0);
  const shop = await collector.bind(store, entry.id, async (candidate) => {
    assert.equal(candidate.name, entry.name);
    assert.equal(candidate.platform, 'taobao');
  });
  assert.equal(store.secret(shop.id), '');
  assert.equal(usesBrowserLogin(shop), true);
  assert.equal(channelKeyForShop(shop), 'order-collector:' + entry.id);
  assert.equal(shop.credentialsSaved, false);
  assert.doesNotMatch(JSON.stringify(shop), /private|9343|taobao-03/);
  await assert.rejects(collector.bind(store, entry.id, async () => {}));
  assert.equal(store.all('shops').length, 1);
});
test('抖店必须核验店铺编号后才能绑定，采集库登记号和后台不一致时中止', async (t) => {
  const store = await temporaryStore(t);
  const { collector } = fixture(t, [
    { ...profile, platform: 'doudian', id: 'doudian-01', seller_id: '12345' },
  ]);
  const [entry] = (await collector.directory()).shops;
  for (const id of ['', '67890'])
    await assert.rejects(collector.bind(store, entry.id, async () => ({ douyinShopId: id })));
  assert.equal(store.all('shops').length, 0);
  const shop = await collector.bind(store, entry.id, async () => ({ douyinShopId: '12345' }));
  assert.equal(shop.douyinShopId, '12345');
});
test('订单采集窗口只核验身份，即使点重新登录也不自动退出、填密码或切店', async () => {
  const profile = { provider: 'order-collector', profileId: 'order:' + 'a'.repeat(64) };
  const shop = { name: '弦乐店', account: '', browserProfile: profile, loginMode: 'browser' };
  const calls = [];
  const tb = new TaobaoLogin(
    {},
    async () => {
      throw Error('不得读密码');
    },
    () => {},
  );
  tb.verify = async () => {
    calls.push('verify');
  };
  for (const mode of ['reuse', 'relogin', 'check']) await tb.run(shop, mode);
  assert.deepEqual(calls, ['verify', 'verify', 'verify']);
  const dy = new DouyinAdapter('', async () => {
    throw Error('不得读密码');
  });
  dy.open = async () => ({});
  dy.loginFacts = async () => ({
    origin: 'https://fxg.jinritemai.com',
    positive: true,
    shopName: shop.name,
  });
  dy.readDouyinShopId = async () => '12345';
  assert.equal((await dy.verifyLogin(shop, 'relogin', () => {})).douyinShopId, '12345');
  dy.switchShop = async () => {
    calls.push('switch');
  };
  await assert.rejects(dy.ensureTargetShop({}, { ...shop, douyinShopId: '67890' }), /店铺/);
  assert.equal(calls.length, 3);
});

test('京东采集店铺可选择和绑定，使用登记的京麦窗口并按店铺创建草稿任务', async (t) => {
  const { collector, state } = fixture(t, [{ ...profile, platform: 'jd' }]);
  state.page = 'https://shop.jd.com/home';
  const { shopPickerOptions } = require('../dist-electron/src/order-shops');
  const { toTargetProduct } = require('../dist-electron/src/product-links');
  const { linkTarget } = require('../dist-electron/src/domain');
  const { prepareTasks } = require('../dist-electron/electron/task-runner');
  const { parseWorkbook } = require('../dist-electron/electron/importer');
  const store = await temporaryStore(t);
  const [sample] = await parseWorkbook(path.resolve('resources/templates/京东商品资料示例.xlsx'));
  const product = toTargetProduct(
    {
      platform: 'taobao',
      goodsId: '1234',
      title: '测试小号',
      brand: '无品牌',
      price: '199',
      variants: [],
      main: [sample.images[sample.main[0]]],
      detail: [],
    },
    'jd',
    { category: '乐器 > 小号' },
  );
  assert.equal(linkTarget(product), 'jd');
  assert.equal(product.jd.shelfTime, '保存草稿');
  const directory = await collector.directory();
  const [entry] = shopPickerOptions([], directory.shops, linkTarget(product), false).pending;
  assert.equal(entry.channel, '京东');
  assert.equal(await collector.open(entry.id), state.ws);
  const shop = await collector.bind(store, entry.id, async (s) => assert.equal(s.platform, 'jd'));
  assert.equal(usesBrowserLogin(shop), true);
  store.saveProducts([product]);
  const [taskId] = prepareTasks(store, { shopId: shop.id, productIds: [product.id] });
  const task = store.all('tasks').find((t) => t.id === taskId);
  assert.equal(task.shopId, shop.id);
  assert.equal(task.platform, 'jd');
  assert.equal(task.productSnapshot.jd.shelfTime, '保存草稿');
});
