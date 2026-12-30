// 本地验收。使用新的临时目录加载 ZIP 里的实际扩展，所有商城和图片请求均在本机响应。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const JSZip = require('jszip');
const { chromium } = require('playwright');
const { readDtsRows } = require('../dist-electron/src/link-data');
const markets = [
  [
    '天猫',
    'https://s.taobao.com/search?q=fixture',
    'https://detail.tmall.com/item.htm?id=1234567890',
    'img.alicdn.com',
  ],
  [
    '淘宝',
    'https://s.taobao.com/search?q=fixture',
    'https://item.taobao.com/item.htm?id=1234567890',
    'img.alicdn.com',
  ],
  [
    '京东',
    'https://search.jd.com/Search?keyword=fixture',
    'https://item.jd.com/1234567890.html',
    'img10.360buyimg.com',
  ],
  [
    '拼多多',
    'https://mobile.yangkeduo.com/search_result.html?search_key=fixture',
    'https://mobile.yangkeduo.com/goods.html?goods_id=1234567890',
    'img.pddpic.com',
  ],
  [
    '抖音',
    'https://www.douyin.com/mall/search/fixture',
    'https://haohuo.jinritemai.com/ecommerce/trade/detail/index.html?id=1234567890',
    'p3-aio.ecombdimg.com',
  ],
];
function fixture([label, list, item, host]) {
  const tao = label === '淘宝' || label === '天猫';
  const media = 'https://' + host + '/local-fixture/';
  const sample = {
    item: {
      itemId: '1234567890',
      title: '测试长笛',
      categoryId: label === '淘宝' ? undefined : '50017445',
      images: [media + 'vertical.jpg'],
    },
    componentsVO: { headImageVO: { images: [media + 'square.jpg'] } },
    skuBase: {
      props: [
        {
          pid: 101,
          name: '颜色',
          values: [
            { vid: 2, name: '金', image: media + 'gold.jpg' },
            { vid: 1, name: '银', image: media + 'silver.jpg' },
          ],
        },
      ],
      skus: [
        { skuId: '901', propPath: '101:1' },
        { skuId: '902', propPath: '101:2' },
      ],
    },
    skuCore: {
      sku2info: {
        902: { quantity: 5, price: { priceText: '259.90' } },
        901: { quantity: 0, price: { priceText: '125.25' } },
      },
    },
  };
  const card = (id, title) =>
    '<a id="item_id_' +
    id +
    '" href="' +
    item.replace('1234567890', id) +
    '"><img src="' +
    media +
    'cover.jpg"><span class="title">' +
    title +
    '</span><b>¥99</b></a>';
  const pageList =
    '<html lang="zh"><meta charset="utf-8"><title>列表验收</title><style>body{margin:60px;font-family:system-ui}a{display:inline-block;width:220px;margin-right:20px}img{width:220px;height:160px;display:block}b{display:block}</style><body>' +
    card('1234567890', '测试长笛') +
    card('1234567891', '未选中的商品') +
    '<script>for(const a of document.links){a.__reactFiber$sample={memoizedProps:{data:{item_id:a.id.slice(8),leafCategory:"50017445",categoryp:"50017300 50530002 50538001 50017445"}}}}</script></body></html>';
  const skuRows = ['银', '金'].map((value, index) => ({
    skuId: String(901 + index),
    quantity: index ? 5 : 0,
    priceText: index ? '259.90' : '125.25',
    Color: value,
    image: media + (index ? 'gold' : 'silver') + '.jpg',
    specs: [{ specKey: '颜色', specValue: value }],
  }));
  const record = {
    goodsId: '1234567890',
    product_id: '1234567890',
    skuid: '1234567890',
    title: '测试长笛',
    images: [media + 'square.jpg'],
    detail_images: [media + 'detail.jpg'],
    categoryName: '测试类目',
    categoryId: '1234',
    sku_list: skuRows,
  };
  const source = tao
    ? 'window.__ICE_APP_CONTEXT__=' +
      JSON.stringify({ loaderData: { home: { data: { res: sample } } } })
    : label === '京东'
      ? 'window.pageConfig=' + JSON.stringify({ product: record })
      : label === '拼多多'
        ? 'window.rawData=' + JSON.stringify({ store: { initDataObj: { goods: record } } })
        : 'window._ROUTER_DATA=' + JSON.stringify({ loaderData: { p: { product_info: record } } });
  const pageDetail =
    '<html lang="zh"><meta charset="utf-8"><title>测试长笛</title><body><h1>测试长笛</h1><div class="detailContent"><img src="' +
    media +
    'detail.jpg"><img src="' +
    media +
    'icon-tps-84-82.jpg"></div><script>' +
    source +
    '</script></body></html>';
  return { label, tao, media, pageList, pageDetail, list, item };
}
const baseDir = path.resolve('work/commerce-package-test');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'commerce-package-'));
const extension = path.join(scratch, 'extension');
async function test() {
  fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(extension);
  const archive = await JSZip.loadAsync(fs.readFileSync('outputs/taobao-export.zip'), {
    checkCRC32: true,
  });
  for (const [file, entry] of Object.entries(archive.files)) {
    assert.equal(file, path.basename(file));
    const contents = await entry.async('nodebuffer');
    assert.ok(
      fs.readFileSync(path.join('outputs/taobao-export', file)).equals(contents),
      file + ' 与 Chrome 目录不一致',
    );
    fs.writeFileSync(path.join(extension, file), contents);
  }
  const context = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
    ...(process.env.CFT_BIN ? { executablePath: process.env.CFT_BIN } : { channel: 'chromium' }),
    headless: true,
    acceptDownloads: true,
    viewport: { width: 1240, height: 850 },
    args: [
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension,
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  });
  try {
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent('serviceworker', { timeout: 10000 }));
    assert.ok(
      worker.url().startsWith('chrome-extension://') && worker.url().endsWith('/worker.js'),
    );
    for (const market of markets) await run(context, fixture(market));
  } finally {
    await context.close();
  }
}
async function run(context, { label, tao, media, pageList, pageDetail, list, item }) {
  const out = path.join(baseDir, label);
  fs.mkdirSync(out, { recursive: true });
  const shot = async (p, name) => p.screenshot({ path: path.join(out, name + '.png') });
  const p = context.pages()[0] || (await context.newPage());
  p.setDefaultTimeout(8500);
  const failures = [],
    visits = [],
    images = [];
  try {
    function onError(err) {
      failures.push(err.message);
    }
    p.on('pageerror', onError);
    await context.route('**/*', (route) => {
      const u = route.request().url();
      if (u === list || u === item) {
        visits.push(u);
        return route.fulfill({
          contentType: 'text/html;charset=utf-8',
          body: u === list ? pageList : pageDetail,
        });
      }
      if (u.startsWith(media)) {
        images.push(u);
        return route.fulfill({
          contentType: 'image/svg+xml',
          body:
            '<svg viewBox="0 0 140 140" xmlns="http://www.w3.org/2000/svg"><rect width="140" height="140" fill="' +
            (u.includes('gold') ? '#dbbc61' : u.includes('silver') ? '#c4ccdd' : '#eff7f2') +
            '"/></svg>',
        });
      }
      console.log('blocked', u.slice(0, 80));
      return route.abort();
    });

    await p.goto(list);
    const toolbar = p.locator('#goods-category-export');
    const pick = p.locator('.goods-category-pick');
    await toolbar.waitFor();
    assert.equal(await pick.count(), 2);
    await pick.first().click();
    assert.equal(p.url(), list);
    await shot(p, '01-selected');
    const clickAt = async (right, below) => {
      const box = await toolbar.boundingBox();
      assert.ok(box);
      await p.mouse.click(box.x + box.width - right, box.y + box.height - below);
    };
    await clickAt(102, 29);
    await shot(p, '02-review');
    const created = context.waitForEvent('page', { timeout: 6500 });
    await clickAt(169, 40);
    const detail = await created;
    // 由浏览器后台创建的新标签有时先于测试路由发起导航。网络已禁用，
    // 仅当首次导航落在本机错误页时重载相同链接，仍须由下方断言核对真实请求。
    if (!visits.includes(item) && detail.url().startsWith('chrome-error:'))
      await detail.reload({ waitUntil: 'domcontentloaded' });
    await detail.waitForEvent('close', { timeout: 22000 });
    await p.waitForFunction(
      () => document.querySelector('#goods-category-export').getBoundingClientRect().height > 330,
      null,
      { timeout: 4000 },
    );
    await shot(p, '03-enriched');
    assert.ok(!images.includes(media + 'gold.jpg'), '展开前不应请求规格图');
    const box = await toolbar.boundingBox();
    await p.mouse.click(box.x + 95, box.y + box.height - 132);
    await p.waitForFunction(
      (previous) =>
        document.querySelector('#goods-category-export').getBoundingClientRect().height >
        previous + 55,
      box.height,
      { timeout: 4000 },
    );
    await shot(p, '04-preview');
    const pending = p.waitForEvent('download');
    await clickAt(68, 40);
    const file = await pending;
    const data = fs.readFileSync(await file.path());
    fs.writeFileSync(path.join(out, 'local.xlsx'), data);
    const rows = await readDtsRows(data);
    assert.equal(rows.length, 2);
    assert.deepEqual(visits, [list, item]);
    assert.equal(context.pages().length, 1);
    for (const [index, r] of rows.entries()) {
      assert.equal(r['商品ID'], '1234567890');
      assert.equal(r['商品链接'], item);
      assert.equal(r['来源平台'], label);
      assert.equal(r['类目ID'], tao ? '50017445' : '1234');
      if (!tao) assert.equal(r['商品类目'], '测试类目');
      if (tao) assert.equal(r['类目路径ID'], '50017300 > 50530002 > 50538001 > 50017445');
      assert.equal(r['主图位置1'], media + 'square.jpg');
      assert.equal(r['商品详情图'], media + 'detail.jpg');
      assert.equal(r['规格1'], index ? '金' : '银');
      assert.equal(r['SKU价格'], index ? '259.90' : '125.25');
      assert.equal(r['SKU库存'], index ? '5' : '0');
      assert.equal(r['SKU规格图'], media + (index ? 'gold' : 'silver') + '.jpg');
    }
    assert.deepEqual(failures, []);
    assert.ok(
      images.includes(media + 'gold.jpg') && images.includes(media + 'silver.jpg'),
      '预览应加载两款规格图',
    );
    if (tao) {
      // 单品页没有完整路径时，从同窗口的真实扩展列表脚本读取相同商品 ID 的路径。
      const standalone = await context.newPage();
      try {
        await standalone.goto(item);
        const downloaded = standalone.waitForEvent('download', { timeout: 8000 });
        const confirmed = await context.serviceWorkers()[0].evaluate(async () => {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          return chrome.tabs.sendMessage(tab.id, { type: 'export-current' });
        });
        assert.deepEqual(confirmed, { count: 1, matched: 1 });
        const direct = await readDtsRows(fs.readFileSync(await (await downloaded).path()));
        assert.equal(direct[0].类目来源, '同窗口搜索列表 · 本地名称');
        assert.equal(direct[0].类目ID, '50017445');
        assert.equal(direct[0].资料来源, '商品详情');
        assert.deepEqual(
          direct.map((row) => row.SKU规格图),
          rows.map((row) => row.SKU规格图),
        );
      } finally {
        await standalone.close();
      }
    }
    console.log(
      label,
      'PASS 勾选商品 → 读取临时详情 → 关闭临时页 → 查看规格图 → 导出 Excel → 核对 2 行规格、价格及库存',
    );
  } catch (e) {
    await shot(p, 'error').catch(() => {});
    console.error(e, failures, visits, images);
    process.exitCode = 1;
  } finally {
    p.removeAllListeners('pageerror');
    await context.unrouteAll({ behavior: 'wait' });
  }
}
test().finally(() => fs.rmSync(scratch, { recursive: true, force: true }));
