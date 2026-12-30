const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Store } = require('../dist-electron/electron/store');
const { AgentService } = require('../dist-electron/electron/agent-service');
const { ModelClient } = require('../dist-electron/electron/model-client');
const { BrowserBridge } = require('../dist-electron/electron/browser-bridge');
const { LinkCollector } = require('../dist-electron/electron/link-collector');
const { DouyinCollector } = require('../dist-electron/electron/douyin-collector');
const { JdCollector } = require('../dist-electron/electron/platforms/jd-collector');
const { JdLogin } = require('../dist-electron/electron/platforms/jd-login');

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collect-agent-'));
  const store = await Store.open(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const noSecret = async () => {
    throw Error('本地测试接口不应解密密钥');
  };
  const service = new AgentService(
    store,
    noSecret,
    noSecret,
    () => false,
    async () => ({ available: false }),
  );
  const config = {
    model: 'test',
    baseUrl: 'http://127.0.0.1:8081',
    apiKey: '',
    autoCollect: true,
    autoLocate: false,
  };
  await service.save(config);
  const requests = [];
  t.mock.method(ModelClient.prototype, 'complete', async (messages, tools, signal) => {
    assert.equal(tools, undefined);
    assert.ok(signal instanceof AbortSignal);
    const request = JSON.parse(messages[1].content);
    requests.push(request);
    const result = Object.fromEntries(request.candidates.map((c) => [c.field, c.id]));
    return { message: { role: 'assistant', content: JSON.stringify(result) } };
  });
  return { service, store, requests, dir, config };
}

test('连接浏览器采集先走内置解析，缺项时改扩展脚本，下一件不调用模型且不沿用旧数据', async (t) => {
  const { service, store, requests, dir } = await setup(t);
  const fixture = fs.readFileSync('resources/icon.png');
  const collector = new LinkCollector();
  let closed = 0,
    seq = 10001,
    current;
  t.mock.method(BrowserBridge.prototype, 'openProductTab', async () => {
    current = 'https://item.jd.com/' + seq + '.html';
  });
  t.mock.method(BrowserBridge.prototype, 'closeTab', async () => {
    closed++;
  });
  const seen = [];
  t.mock.method(BrowserBridge.prototype, 'eval', async (code) => {
    seen.push(code);
    const img = 'https://img10.360buyimg.com/source/' + seq + '.png';
    if (code === 'location.href') return current;
    if (code.includes('readProductPage'))
      return {
        url: current,
        data: {
          title: seq === 10001 ? '常规商品' : '',
          price: '58.20',
          brand: '品牌',
          main: [img],
          detail: [img],
          variants: [],
          warnings: [],
        },
      };
    return {
      url: current,
      blocked: false,
      nodes: [{ field: 'title', shape: 'MAIN>H2.goods-headline', values: ['新标题' + seq] }],
    };
  });
  t.mock.method(global, 'fetch', async (url) => {
    assert.match(url, /^https:\/\/img10\.360buyimg\.com\//);
    return new Response(fixture);
  });
  const collect = () =>
    collector.collect(
      { input: 'https://item.jd.com/' + seq + '.html', useBrowser: true, matchDownloads: false },
      store,
      path.join(dir, 'assets'),
      dir,
      {},
      service.pages,
    );
  assert.equal((await collect()).title, '常规商品');
  assert.equal(requests.length, 0);
  assert.equal(
    seen.some((s) => !s.includes('readProductPage')),
    false,
  );
  seq++;
  const first = await collect();
  assert.equal(first.title, '新标题10002');
  assert.equal(first.price, '58.20');
  assert.equal(first.main.length, 1);
  assert.equal(requests.length, 1);
  seq++;
  const second = await collect();
  assert.equal(second.title, '新标题10003');
  assert.equal(requests.length, 1);
  assert.equal(closed, 3);
  assert.equal(service.pages.rules()[0].hits, 1);
  assert.doesNotMatch(JSON.stringify(requests), /10002|品牌|58.20|新标题/);
});

test('抖店详情层级变动时只认同编号的唯一记录，扩展脚本第二次不调用模型', async (t) => {
  const { service, dir, requests } = await setup(t);
  const collector = new DouyinCollector(
    dir,
    '',
    async () => '',
    () => {},
    () => true,
    service.pages,
  );
  let seq = '123456789';
  const source = () => ({
    item: {
      product_detail: {
        product_id: seq,
        name: '商品' + seq,
        discount_price: 900,
        total_buy_num: 3,
      },
    },
  });
  let data = source();
  const shop = { id: 'dy', platform: 'douyin', name: '店铺', douyinShopId: '42' };
  collector.bridge = { connect: async () => {}, eval: async () => JSON.stringify(data) };
  collector.ensureShop = async () => {};
  collector.toProduct = async (g, d) => ({ title: d.name, skuPrice: d.discount_price });
  const first = await collector.readDetail(shop, seq);
  assert.equal(first.product.title, '商品123456789');
  assert.equal(first.product.skuPrice, 900);
  assert.equal(requests.length, 1);
  seq = '123456790';
  data = source();
  assert.equal((await collector.readDetail(shop, seq)).product.title, '商品123456790');
  assert.equal(requests.length, 1);
  assert.doesNotMatch(JSON.stringify(requests), /123456789|商品|900/);
  data = { product_id: '987654321', name: '同名的其他商品' };
  await assert.rejects(collector.readDetail(shop, seq), /编号|不一致|对应/);
  assert.equal(requests.length, 1);
});

test('京麦采集商品身份冲突时不调用模型、不创建虚假库存；标题补读不改价格', async (t) => {
  const { service, dir, requests } = await setup(t);
  const collector = new JdCollector(
    dir,
    '',
    async () => '',
    () => {},
    () => true,
    service.pages,
  );
  const shop = { id: 'jd', name: '示例店', platform: 'jd' };
  collector.state.shopId = shop.id;
  collector.state.goods = [{ goodsId: '12345678', title: '商品A', price: '26.90' }];
  let id = '12345678';
  const url = () => 'https://ware.shop.jd.com/ware/publish/edit?wareId=' + id;
  t.mock.method(JdLogin.prototype, 'run', async () => ({}));
  collector.bridge = {
    connect: async () => {},
    navigate: async () => {},
    eval: async (code) => {
      if (code === 'location.href') return url();
      if (code.includes('byLabel'))
        return {
          url: url(),
          title: '',
          price: '26.90',
          main: [],
          brand: '',
          stock: '',
          code: '',
          packListing: '',
        };
      return {
        url: url(),
        blocked: false,
        nodes: [{ field: 'title', shape: 'FORM>INPUT:产品名称', values: ['商品A'] }],
      };
    },
  };
  const { product, warnings } = await collector.readDetail(shop, '12345678', dir);
  assert.equal(product.title, '商品A');
  assert.equal(product.skus[0].stock, '');
  assert.equal(product.skus[0].single, '26.90');
  assert.ok(warnings.some((s) => s.includes('库存')));
  assert.equal(requests.length, 1);
  id = '87654321';
  await assert.rejects(collector.readDetail(shop, '12345678', dir), /编号|不一致/);
  assert.equal(requests.length, 1);
});

test('京麦导出失败后释放该店，按原清单重试；写文件前取消不覆盖已有表格', async (t) => {
  const { dir } = await setup(t);
  const collector = new JdCollector(dir, '', async () => '');
  collector.shop = { id: 'jd', name: '测试店', platform: 'jd' };
  collector.state.shopId = 'jd';
  collector.state.goods = [{ goodsId: '12345678', title: '原商品', price: '10.00', thumbnail: '' }];
  const target = path.join(dir, 'export.xlsx');
  fs.writeFileSync(target, 'previous');
  collector.readDetail = async () => {
    throw Error('连接失败');
  };
  await assert.rejects(collector.export(['12345678'], target), /连接失败/);
  assert.equal(collector.busy, false);
  assert.equal(collector.state.status, 'error');
  await assert.rejects(collector.export(['87654321'], target), /列表/);
  const workbook = require('../dist-electron/electron/workbook-export');
  collector.readDetail = async () => ({ product: { code: 'good' }, warnings: [] });
  let cancel = true;
  t.mock.method(workbook, 'exportProductWorkbook', async () => {
    if (cancel) collector.cancel();
    return Buffer.from('new');
  });
  await assert.rejects(collector.export(['12345678'], target), /取消|已停止/);
  assert.equal(collector.state.status, 'cancelled');
  assert.equal(fs.readFileSync(target, 'utf8'), 'previous');
  cancel = false;
  await collector.export(['12345678'], target);
  assert.equal(fs.readFileSync(target, 'utf8'), 'new');
  assert.equal(collector.state.status, 'done');
  assert.equal(collector.busy, false);
});

test('京东只补回来源类目时继续等原页价格，不丢类目、不重复调用模型', async (t) => {
  const { dir, service, store, requests } = await setup(t);
  const raw = 'https://item.jd.com/12345678.html';
  const imageUrl = 'https://img10.360buyimg.com/goods/main.png';
  let polls = 0;
  t.mock.method(BrowserBridge.prototype, 'openProductTab', async () => {});
  t.mock.method(BrowserBridge.prototype, 'closeTab', async () => {});
  t.mock.method(BrowserBridge.prototype, 'eval', async (code) => {
    if (code === 'location.href') return raw;
    if (code.includes('readProductPage')) {
      polls++;
      return {
        url: raw,
        data: {
          title: '公开测试商品',
          brand: '示例',
          price: polls >= 4 ? '42.90' : '',
          main: [imageUrl],
          detail: [],
          variants: [],
          warnings: polls >= 4 ? [] : ['请补齐售价'],
        },
      };
    }
    return {
      url: raw,
      blocked: false,
      nodes: [
        {
          field: 'sourceCategory',
          shape: 'DIV>DIV.crumb.clearfix',
          values: ['家庭清洁 > 衣物护理', '23456'],
        },
      ],
    };
  });
  t.mock.method(global, 'fetch', async () => new Response(fs.readFileSync('resources/icon.png')));
  const result = await new LinkCollector().collect(
    { input: raw, useBrowser: true, matchDownloads: false },
    store,
    path.join(dir, 'assets'),
    dir,
    {},
    service.pages,
  );
  assert.equal(result.price, '42.90');
  assert.equal(result.sourceCategory, '家庭清洁 > 衣物护理');
  assert.equal(result.sourceCategoryId, '23456');
  assert.ok(result.warnings.some((w) => w.includes('来源类目')));
  assert.ok(!result.warnings.includes('请补齐售价'));
  assert.equal(requests.length, 1);
  assert.equal(polls, 4);
});

test('网页版两种公开来源最多同时读取两件，同平台排队，取消同时停止；默认桌面模式仍单路', async (t) => {
  const { store, dir } = await setup(t);
  const server = new LinkCollector(true);
  let download = 0;
  t.mock.method(global, 'fetch', async (_url, options) => {
    download++;
    return new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(Error('停止')), { once: true });
    });
  });
  const urls = {
    taobao: 'https://img.alicdn.com/1.jpg',
    tmall: 'https://img.alicdn.com/2.jpg',
    pdd: 'https://img.pddpic.com/3.jpg',
    jd: 'https://img11.360buyimg.com/1.jpg',
  };
  const run = (collector, platform) =>
    collector.collect(
      {
        input: {
          platform,
          goodsId: '1234567',
          title: '已授权商品',
          price: '10',
          brand: '',
          main: [urls[platform]],
          detail: [],
          variants: [],
          warnings: [],
        },
        useBrowser: false,
        matchDownloads: false,
      },
      store,
      path.join(dir, 'assets'),
      dir,
    );
  const pending = Promise.allSettled([run(server, 'tmall'), run(server, 'pdd')]);
  try {
    assert(server.busy);
    await assert.rejects(run(server, 'taobao'), /正在读取/);
    await assert.rejects(run(server, 'jd'), /正在读取/);
    assert.equal(download, 2);
  } finally {
    server.cancel();
  }
  const finished = await pending;
  assert(finished.every((a) => a.status === 'rejected' && a.reason.message.includes('已停止')));
  assert(!server.busy);
  const single = new LinkCollector();
  const one = assert.rejects(run(single, 'tmall'), /停止/);
  try {
    await assert.rejects(run(single, 'pdd'), /正在读取/);
  } finally {
    single.cancel();
  }
  await one;
});
