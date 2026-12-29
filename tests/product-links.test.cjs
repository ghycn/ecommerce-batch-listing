const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Store } = require('../dist-electron/electron/store');
const { sanitizeProducts } = require('../dist-electron/electron/product-service');
const { prepareTasks } = require('../dist-electron/electron/task-runner');
const { problems } = require('../dist-electron/src/domain');

const links = () => require('../dist-electron/src/product-links');
const page = () => require('../dist-electron/electron/public-product');
const taobao = 'https://item.taobao.com/item.htm?id=123456789';
const douyin = 'https://haohuo.jinritemai.com/views/product/item2?id=9876543210987654321';
const pdd = 'https://mobile.yangkeduo.com/goods.html?goods_id=123456789';

test('混合分享文案按平台和商品号去重，保留长编号、短链和单条错误', () => {
  const { splitProductLinks, parseProductLink } = links();
  const batch = splitProductLinks(
    '【淘宝】' +
      taobao +
      '&spm=abc，' +
      pdd +
      '\n' +
      douyin +
      '。\nhttps://detail.tmall.com/item.htm?id=123456789\nhttps://v.douyin.com/Ab_cd/\nhttps://example.org/x',
  );
  assert.equal(batch.duplicates, 1);
  assert.equal(batch.links.length, 5);
  assert.equal(parseProductLink(batch.links[1]).platform, 'pdd');
  assert.equal(parseProductLink(batch.links[2]).goodsId, '9876543210987654321');
  assert.equal(parseProductLink(batch.links[3]).platform, 'douyin');
  assert.throws(() => parseProductLink(batch.links[4]));
  assert.throws(
    () => splitProductLinks(Array.from({ length: 51 }, (_, i) => pdd + i).join('\n')),
    /50/,
  );
});

test('拒绝非商品来源、账号密码、仿冒域名和本地地址，短链不能变成另一件商品', () => {
  const { parseProductLink, resolveProductLink } = links();
  for (const bad of [
    'file:///test',
    'http://127.0.0.1/goods?goods_id=1',
    'https://u:p@item.taobao.com/item.htm?id=123',
    'https://item.taobao.com.invalid/item.htm?id=123',
    'https://item.taobao.com:444/item.htm?id=123',
    'https://myseller.taobao.com/home.htm',
    'https://www.douyin.com/video/1234567',
    'https://item.taobao.com/item.htm?id=bad',
  ])
    assert.throws(() => parseProductLink(bad));
  assert.throws(() => resolveProductLink(taobao, taobao + '9'));
  assert.throws(() => resolveProductLink('https://e.tb.cn/h.abc', pdd));
  assert.equal(resolveProductLink('https://e.tb.cn/h.abc', taobao).goodsId, '123456789');
  assert.throws(() => resolveProductLink('https://e.tb.cn/h.abc', 'https://e.tb.cn/h.abc'));
});

test('图片只接受来源平台的公开 CDN，不接受跨域跳转和本机资源', () => {
  const { publicImageUrl } = page();
  assert.equal(publicImageUrl('taobao', '//img.alicdn.com/a.jpg'), 'https://img.alicdn.com/a.jpg');
  for (const s of [
    'http://localhost/1.jpg',
    'file:///a.jpg',
    'https://img.alicdn.com.evil.org/a',
    'https://x.pddpic.com/a',
    'https://img.alicdn.com:9443/a',
  ])
    assert.equal(publicImageUrl('taobao', s), null);
});

test('网页结构化数据保留变体与各自价格，跳过无关的推荐商品，不猜库存', () => {
  const { readProductPage } = page();
  const data = {
    '@graph': [
      { '@type': 'BreadcrumbList' },
      {
        '@type': 'ProductGroup',
        name: '旅行收纳包',
        brand: { name: '示例' },
        image: ['https://img.alicdn.com/a.jpg'],
        hasVariant: [
          { '@type': 'Product', color: '红', offers: { price: '18.80' } },
          { '@type': 'Product', color: '蓝', offers: { price: '25.00' } },
        ],
      },
    ],
  };
  const doc = {
    title: '淘宝',
    body: { innerText: '' },
    querySelector: () => null,
    querySelectorAll: (s) => (s.includes('ld+json') ? [{ textContent: JSON.stringify(data) }] : []),
  };
  const result = readProductPage(doc);
  assert.equal(result.title, '旅行收纳包');
  assert.equal(result.brand, '示例');
  assert.deepEqual(
    result.variants.map((v) => [v.options[0].value, v.price]),
    [
      ['红', '18.80'],
      ['蓝', '25.00'],
    ],
  );
  assert.equal(result.main[0], 'https://img.alicdn.com/a.jpg');
  assert.equal(readProductPage({ ...doc, title: '请登录', querySelectorAll: () => [] }).title, '');
});

const img = {
  id: 'f'.repeat(64),
  name: 'main.jpg',
  width: 800,
  height: 800,
  bytes: 2048,
  url: 'media://asset/' + 'f'.repeat(64),
};
const item = {
  platform: 'pdd',
  goodsId: '123456789',
  title: '旅行收纳包',
  brand: '示例',
  price: '19.90',
  main: [img],
  detail: [],
  variants: [],
  warnings: [],
};
test('跨平台转换只带商品资料，价格库存需核对，淘宝明确放入仓库', () => {
  const { toTargetProduct } = links();
  const tb = toTargetProduct(item, 'taobao');
  assert.equal(tb.taobao.shelfTime, '放入仓库');
  assert.equal(tb.taobao.originProvince, '');
  assert.equal(tb.skus[0].single, '19.90');
  assert.equal(tb.skus[0].stock, '50');
  assert.equal(tb.shopId, undefined);
  assert.equal(tb.expectedShop, '');
  assert.equal(tb.category, '');
  assert.equal(tb.images[tb.main[0]].id, img.id);
  const dy = toTargetProduct(item, 'douyin');
  assert.equal(dy.templateFormat, '抖店运营模板 v3');
  assert.equal(dy.taobao, undefined);
  assert.notEqual(dy.code, tb.code);
  assert.equal(dy.code, toTargetProduct(item, 'douyin').code);
  assert.notEqual(dy.id, toTargetProduct(item, 'douyin').id);
  assert.equal(
    toTargetProduct({ ...item, platform: 'taobao' }, 'pdd').templateFormat,
    '运营模板 v3',
  );
});

test('采集转换默认每个 SKU 都是 50，原表库存、单款与跨平台不影响默认值', () => {
  const { toTargetProduct } = links();
  const raw = {
    ...item,
    variants: ['0', '200', ''].map((sourceStock, i) => ({
      sourceStock,
      options: [{ name: '款式', value: String(i) }],
      price: String(i + 10),
    })),
  };
  for (const target of ['pdd', 'taobao', 'douyin']) {
    const product = toTargetProduct(raw, target);
    assert.deepEqual(
      product.skus.map((s) => s.stock),
      ['50', '50', '50'],
    );
    assert.deepEqual(
      product.skus.map((s) => s.single),
      ['10', '11', '12'],
    );
    assert.equal(toTargetProduct(item, target).skus[0].stock, '50');
    assert.equal(toTargetProduct(item, target, { stock: '' }).skus[0].stock, '50');
    assert.equal(toTargetProduct(item, target, { stock: '0' }).skus[0].stock, '0');
    assert.deepEqual(
      toTargetProduct(raw, target, { stock: '7' }).skus.map((s) => s.stock),
      ['7', '7', '7'],
    );
  }
  assert.deepEqual(
    raw.variants.map((s) => s.sourceStock),
    ['0', '200', ''],
  );
});

test('采集批量填入商品类目和淘宝发货地，复用历史资料时不带出旧库存或店铺绑定', () => {
  const { toTargetProduct, recentLinkDefaults } = links();
  const old = toTargetProduct(item, 'taobao');
  old.category = '乐器配件';
  old.taobao.originProvince = '北京';
  old.taobao.originCity = '北京';
  old.skus[0].stock = '1';
  old.shopId = 'old-shop';
  const defaults = recentLinkDefaults([old], 'taobao');
  assert.equal(recentLinkDefaults([old], 'pdd'), undefined);
  const p = toTargetProduct(item, 'taobao', defaults);
  assert.equal(p.category, '乐器配件');
  assert.equal(p.taobao.originProvince, '北京');
  assert.equal(p.taobao.originCity, '北京');
  assert.equal(p.shopId, undefined);
  assert.equal(p.skus[0].stock, '50');
  assert.equal(old.skus[0].stock, '1');
  assert.deepEqual(problems(p, 'taobao'), []);
  const dy = toTargetProduct(item, 'douyin', { ...defaults, freight: ' 普通快递 ' });
  assert.equal(dy.taobao, undefined);
  assert.equal(dy.freight, '普通快递');
});

test('采集到编辑、保存和草稿任务使用目标店快照，SQLite 保留图片且无来源店铺', async (t) => {
  const { toTargetProduct } = links();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'public-links-'));
  const store = await Store.open(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  store.saveAssets([img]);
  const p = toTargetProduct(item, 'taobao');
  p.category = '收纳包';
  p.skus[0].stock = '5';
  p.taobao.originProvince = '山东';
  p.taobao.originCity = '青岛';
  const [saved] = sanitizeProducts(store, [p]);
  assert.deepEqual(problems(saved, 'taobao'), []);
  store.saveProducts([saved]);
  const target = {
    id: crypto.randomUUID(),
    platform: 'taobao',
    account: 'seller',
    name: '测试店',
    updatedAt: new Date().toISOString(),
    credentialsSaved: true,
  };
  store.saveShop(target, 'isolated');
  const [id] = prepareTasks(store, { shopId: target.id, productIds: [saved.id] });
  const db = new DatabaseSync(path.join(dir, 'workspace.sqlite'), { readOnly: true });
  try {
    const task = JSON.parse(db.prepare('SELECT json FROM tasks WHERE id=?').get(id).json);
    assert.equal(task.shopId, target.id);
    assert.equal(task.productSnapshot.taobao.shelfTime, '放入仓库');
    assert.equal(Object.values(task.productSnapshot.images)[0].id, img.id);
    assert.equal(task.productSnapshot.shopId, undefined);
    assert.equal(task.status, 'prepared');
  } finally {
    db.close();
  }
});

test('图片有失败时保留同批可用图片，校验真实格式、去重并落盘', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-assets-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { collectLinkImages } = page();
  const jpg = fs.readFileSync(path.resolve('docs/assets/alipay-coffee.jpg'));
  const base = 'https://img.alicdn.com/';
  const result = await collectLinkImages(
    'taobao',
    { main: [base + 'missing', base + '1', base + '2'], detail: [base + '3'] },
    dir,
    async (url) => {
      if (url.endsWith('missing')) throw Error('offline');
      return jpg;
    },
    new AbortController().signal,
  );
  assert.equal(result.main.length, 1);
  assert.equal(result.detail.length, 1);
  assert.ok(result.warnings.length > 0);
  assert.deepEqual(fs.readFileSync(path.join(dir, result.main[0].id)), jpg);
});

test('取消采集不把网络失败当成成功，图片下载中止后不再发起下一张', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-cancel-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { collectLinkImages } = page();
  const ctrl = new AbortController();
  await assert.rejects(
    () =>
      collectLinkImages(
        'pdd',
        { main: ['https://img.pddpic.com/1'], detail: [] },
        dir,
        async () => {
          ctrl.abort();
          throw Error('cancelled');
        },
        ctrl.signal,
      ),
    /abort/i,
  );
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('淘宝读回仓库商品才结束任务，找不到商品时保留待核对状态', async () => {
  const { TaobaoAdapter } = require('../dist-electron/electron/platforms/taobao-adapter');
  const adapter = new TaobaoAdapter('', async () => '');
  const task = { status: 'running', shopName: '目标店', title: '旅行收纳包', backendChecks: [] };
  adapter.task = task;
  adapter.context = { patch: (values) => Object.assign(task, values) };
  adapter.bridge = {
    navigate: async () => {},
    wait: async () => ({ found: false, empty: true, text: '' }),
  };
  await assert.rejects(() => adapter.readback(task, '123456789'), /找不到/);
  assert.equal(task.status, 'running');
  adapter.bridge.wait = async () => ({ found: true, text: '旅行收纳包 123456789' });
  await adapter.readback(task, '123456789');
  assert.equal(task.status, 'succeeded');
  assert.equal(task.result.goodsId, '123456789');
});

test('京东 PC 与手机链接指向同一商品，京东短链转为拼多多商品，天猫单独标注来源', () => {
  const { parseProductLink, splitProductLinks, resolveProductLink, toTargetProduct } = links();
  const desktop = 'https://item.jd.com/100012345678.html';
  const mobile = 'https://item.m.jd.com/product/100012345678.html';
  assert.equal(splitProductLinks(desktop + ' ' + mobile).duplicates, 1);
  const result = resolveProductLink('https://u.jd.com/abCdEF', mobile);
  assert.equal(result.platform, 'jd');
  assert.equal(result.goodsId, '100012345678');
  assert.equal(
    page().publicImageUrl('jd', '//img14.360buyimg.com/n1/abc.jpg'),
    'https://img14.360buyimg.com/n1/abc.jpg',
  );
  assert.match(toTargetProduct({ ...item, ...result }, 'pdd').source, /京东/);
  assert.equal(parseProductLink('https://detail.tmall.com/item.htm?id=12345678').platform, 'tmall');
});

test('店透视数据包按表头读取并按商品聚合，价格按规格保留，图片和属性分列', async () => {
  const { readDtsWorkbook } = require('../dist-electron/src/link-data');
  const zip = new (require('jszip'))();
  const rows = [
    ['模板说明'],
    [
      '商品ID',
      '商品标题',
      '规格1类型',
      '规格1',
      'SKU价格',
      'SKU规格图',
      '商品详情图',
      '商品属性',
      '主图位置1',
      'SKU编码',
    ],
    [
      '123456',
      '收纳包',
      '颜色',
      '红',
      '32',
      'https://img.alicdn.com/a.jpg',
      'https://img.alicdn.com/b.jpg；https://img.alicdn.com/c.jpg',
      '品牌：示例；款式：帆布',
      'https://img.alicdn.com/d.jpg',
      '321',
    ],
    ['123456', '收纳包', '颜色', '蓝', '', 'https://img.alicdn.com/a.jpg'],
  ];
  zip.file(
    'xl/worksheets/sheet1.xml',
    '<worksheet><sheetData>' +
      rows
        .map(
          (r) =>
            '<row>' +
            r
              .map(
                (v, i) =>
                  '<c r="' +
                  String.fromCharCode(i + 65) +
                  '1" t="inlineStr"><is><t>' +
                  v +
                  '</t></is></c>',
              )
              .join('') +
            '</row>',
        )
        .join('') +
      '</sheetData></worksheet>',
  );
  const [p] = await readDtsWorkbook(await zip.generateAsync({ type: 'uint8array' }));
  assert.equal(p.title, '收纳包');
  assert.equal(p.brand, '示例');
  assert.equal(p.variants.length, 2);
  assert.equal(p.variants[0].price, '32');
  assert.equal(p.variants[1].price, '');
  assert.equal(p.variants[0].sourceId, '321');
  assert.equal(p.main.length, 1);
  assert.equal(p.detail.length, 2);
  assert.equal(p.attributes.find((a) => a.name === '款式').value, '帆布');
});

test('网页和表格按 SKU 编号或规格合并，不能用最低价覆盖缺失价格或串商品', () => {
  const { mergeSourceItems } = require('../dist-electron/src/link-data');
  const sku = (value, price) => ({ options: [{ name: '颜色', value }], price });
  const a = { ...item, main: [], variants: [sku('蓝', ''), sku('红', '33')] };
  const b = { ...a, variants: [sku('红', '32'), sku('蓝', '34'), sku('黄', '')] };
  assert.deepEqual(
    mergeSourceItems(a, b).variants.map((v) => v.price),
    ['34', '33', ''],
  );
  assert.throws(() => mergeSourceItems(a, { ...b, goodsId: '987654' }));
});

test('页面同时解析淘宝规格树、每款价格、商品参数和规格图片，不执行页面脚本', () => {
  const raw = {
    skuBase: {
      props: [
        {
          name: '颜色分类',
          pid: '1',
          values: [
            { vid: '11', name: '绿色', image: '//img.alicdn.com/green.jpg' },
            { vid: '12', name: '白色' },
          ],
        },
      ],
      skus: [
        { skuId: '765', propPath: '1:11' },
        { skuId: '766', propPath: '1:12' },
      ],
    },
    skuCore: {
      sku2info: { 765: { price: { priceText: '25.50' } }, 766: { price: { priceText: '32' } } },
    },
    item: { title: '帆布袋', images: ['//img.alicdn.com/1.jpg'] },
    props: { groupProps: [{ 基本信息: [{ 品牌: '示例' }, { 材质: '帆布' }] }] },
  };
  const doc = {
    title: '帆布袋-淘宝网',
    body: { innerText: '' },
    querySelector: () => null,
    querySelectorAll: (s) =>
      s === 'script:not([src])'
        ? [{ textContent: 'window.data = ' + JSON.stringify(raw) + ';throw Error("untrusted")' }]
        : [],
  };
  const result = page().readProductPage(doc);
  assert.equal(result.title, '帆布袋');
  assert.equal(result.brand, '示例');
  assert.equal(result.variants[0].price, '25.50');
  assert.equal(result.variants[1].price, '32');
  assert.equal(result.variants[0].options[0].value, '绿色');
  assert.ok(result.variants[0].image.endsWith('/green.jpg'));
});

test('同一规格图只取一次并回填多行，主图与详情的同图可以同时落位', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-skus-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const jpg = fs.readFileSync(path.resolve('docs/assets/alipay-coffee.jpg'));
  const u = 'https://img.alicdn.com/item.jpg';
  const variants = ['红', '蓝'].map((value) => ({
    options: [{ name: '颜色', value }],
    image: u,
    price: '5',
  }));
  const result = await page().collectLinkImages(
    'taobao',
    { main: [u], detail: [u], variants },
    dir,
    async () => jpg,
    new AbortController().signal,
  );
  assert.equal(result.variants[0].image.id, result.main[0].id);
  assert.equal(result.variants[1].image.id, result.detail[0].id);
  const prod = links().toTargetProduct({ ...item, ...result }, 'pdd');
  assert.equal(prod.images[prod.skus[1].image].id, prod.images[prod.main[0]].id);
});

test('浏览器采集包按商品还原，拒绝无效结构和非平台图片，保留主图、详情图和 SKU 关联', () => {
  const { parseLinkPackage } = require('../dist-electron/src/link-data');
  const raw = {
    ...item,
    platform: 'jd',
    goodsId: '1234567890123456789',
    title: '红 & 蓝 <同款>',
    main: ['https://img12.360buyimg.com/1.jpg', 'file:///c:/bad'],
    detail: ['https://img12.360buyimg.com/3.jpg'],
    attributes: [{ name: '材质', value: '棉' }],
    variants: [
      {
        options: [{ name: '尺码', value: 'XL' }],
        image: 'https://img12.360buyimg.com/2.jpg',
        price: '35.88',
        sourceId: '00123',
      },
    ],
  };
  const [restored] = parseLinkPackage(JSON.stringify({ format: 'goods-links-v1', items: [raw] }));
  assert.equal(restored.platform, 'jd');
  assert.equal(restored.title, raw.title);
  assert.equal(restored.variants[0].price, '35.88');
  assert.equal(restored.variants[0].sourceId, '00123');
  assert.equal(restored.variants[0].image, raw.variants[0].image);
  assert.equal(restored.attributes.find((a) => a.name === '材质').value, '棉');
  assert.equal(restored.main.length, 1);
  assert.equal(restored.detail.length, 1);
  assert.throws(() => parseLinkPackage(JSON.stringify({ format: 'other', items: [raw] })));
});

test('只读取所贴淘宝商品 ID 对应的下载表格，不能误用另一商品或跨平台同号表格', async (t) => {
  const { findDtsProduct } = require('../dist-electron/electron/link-workbook');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dts-match-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const zip = new (require('jszip'))();
  function rows(id) {
    return (
      '<worksheet><sheetData><row><c r="A1"><v>商品ID</v></c><c r="B1"><v>商品标题</v></c></row><row><c r="A2"><v>' +
      id +
      '</v></c><c r="B2"><v>示例手机壳</v></c></row></sheetData></worksheet>'
    );
  }
  const file = path.join(dir, '店透视_商品数据包_ID123456789_20261229.xlsx');
  zip.file('xl/worksheets/sheet1.xml', rows('333333333'));
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  assert.equal(await findDtsProduct(dir, taobao), undefined);
  zip.file('xl/worksheets/sheet1.xml', rows('123456789'));
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  assert.equal((await findDtsProduct(dir, taobao)).title, '示例手机壳');
  assert.equal(await findDtsProduct(dir, pdd), undefined);
  assert.equal(
    await findDtsProduct(dir, 'https://item.taobao.com/item.htm?id=12345678'),
    undefined,
  );
});

test('链接商品不允许选错目的平台或漏填目标运费，已有普通商品仍遵循原规则', () => {
  const p = links().toTargetProduct({ ...item, platform: 'jd' }, 'pdd');
  p.category = '收纳包';
  p.shipping = '48小时';
  p.reference = '68';
  p.skus[0].stock = '10';
  assert.ok(problems(p).some((x) => x.includes('运费')));
  p.freight = '默认运费模板';
  assert.deepEqual(problems(p), []);
  assert.ok(problems(p, 'douyin').length > 0);
  assert.deepEqual(problems({ ...p, source: '原有资料', freight: '' }), []);
});

test('绑定独立比特窗口的免密店可用登录态建任务，解绑后不能继续免密', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-shop-'));
  const store = await Store.open(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const p = links().toTargetProduct({ ...item, platform: 'jd' }, 'pdd');
  p.category = '收纳包';
  p.shipping = '48小时';
  p.reference = '68';
  p.skus[0].stock = '10';
  p.freight = '默认运费模板';
  store.saveProducts([p], [img]);
  const shop = {
    id: crypto.randomUUID(),
    platform: 'pdd',
    account: 'demo',
    name: '测试店铺',
    credentialsSaved: false,
    loginMode: 'sms',
    browserProfile: { provider: 'bitbrowser', profileId: 'demo-1' },
  };
  store.saveShop(shop, '');
  const input = { shopId: shop.id, productIds: [p.id] };
  assert.equal(prepareTasks(store, input).length, 1);
  store.saveShop({ ...shop, browserProfile: undefined }, '');
  assert.throws(() => prepareTasks(store, input), /账号密码/);
});
test('京东新版商品路径保留非数字商品标识，拒绝无关路径', () => {
  const url = 'https://item.jd.com/product/BAHX2Ityxp_zYQTu28bsDw.html';
  const { parseProductLink } = links();
  const link = parseProductLink(url);
  assert.equal(link.platform, 'jd');
  assert.equal(link.goodsId, 'BAHX2Ityxp_zYQTu28bsDw');
  assert.equal(
    require('../dist-electron/src/link-data').cleanItem({ ...item, ...link, main: [] }).goodsId,
    link.goodsId,
  );
  assert.throws(() => parseProductLink('https://item.jd.com/settings/profile.html'));
});
test('淘宝商品不存在和登录提示不应当成实际商品标题入库', () => {
  const { readProductPage } = page();
  const doc = {
    title: '淘宝网',
    body: { innerText: '很抱歉，您查看的宝贝不存在，可能已下架或者被转移' },
    querySelector: (s) => (s === 'h1' ? { textContent: '很抱歉，您查看的宝贝不存在' } : null),
    querySelectorAll: () => [],
  };
  assert.equal(readProductPage(doc).title, '');
});

test('京东图库从缩略图定位大图，标题不带收藏按钮，识别品牌', () => {
  const el = {
    src: 'https://img12.360buyimg.com/n4/s114x114_jfs/t1/example.jpg',
    getAttribute: (k) => (k === 'data-url' ? 'jfs/t1/example.jpg' : null),
  };
  const doc = {
    title: '收纳包-京东',
    body: { innerText: '' },
    querySelector: (s) =>
      s === '.sku-name-title'
        ? { textContent: '收纳包' }
        : s === '.sku-name'
          ? { textContent: '收纳包 收藏' }
          : null,
    querySelectorAll: (s) =>
      s.includes('#spec-list')
        ? [el]
        : s.includes('.goods-base')
          ? [{ innerText: '品牌\n示例' }]
          : [],
  };
  const data = page().readProductPage(doc);
  assert.equal(data.title, '收纳包');
  assert.equal(data.main[0], 'https://img12.360buyimg.com/n0/jfs/t1/example.jpg');
  assert.equal(data.brand, '示例');
});

test('链接转淘宝提交前再次核对仓库状态，缺少选中证据时必须停下', () => {
  const {
    assertWarehouseSelection,
  } = require('../dist-electron/electron/platforms/taobao-publish');
  const p = links().toTargetProduct(item, 'taobao');
  assert.doesNotThrow(() => assertWarehouseSelection(p, '放入仓库'));
  assert.throws(() => assertWarehouseSelection(p, ''), /仓库/);
  assert.throws(() => assertWarehouseSelection(p, '立刻上架'), /仓库/);
  assert.throws(() => assertWarehouseSelection(p, '定时上架'), /仓库/);
});
test('商城入口、扫码提示、失效页不生成假商品，并区分处理建议', () => {
  const make = (title, body) =>
    page().readProductPage({
      title,
      body: { innerText: body },
      querySelector: (s) => (s.includes('og:title') ? { getAttribute: () => title } : null),
      querySelectorAll: () => [],
    });
  assert.equal(make('拼多多商城', '').title, '');
  assert.match(make('商品详情', '请使用抖音APP扫码或 点此进入抖音查看商品信息').blocked, /抖音/);
  assert.match(make('淘宝', '您查看的宝贝不存在，可能已下架或者被转移').blocked, /下架/);
});
test('支持拼多多公开 H5 商品链接，未给商品编号的页面不作为商品', () => {
  const url = 'https://mobile.yangkeduo.com/poros/h5?goods_id=820806307474';
  assert.equal(links().parseProductLink(url).goodsId, '820806307474');
  assert.throws(() => links().parseProductLink(url.split('?')[0]));
});

test('店透视同商品同日图片包按编号和 SKU 名称读取，不错用同目录其他商品', async (t) => {
  const { readDtsImages } = require('../dist-electron/electron/link-workbook');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-offline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const zip = new (require('jszip'))();
  zip.file('1比1主图/1比1主图_2.jpg', 'second');
  zip.file('1比1主图/1比1主图_1.jpg', 'first');
  zip.file('详情图/详情图_01.jpg', 'desc');
  zip.file('SKU图/SKU图_01_红.jpg', 'red');
  zip.file('SKU图/SKU图_02_绿.jpg', 'wrong');
  fs.writeFileSync(
    path.join(dir, '店透视_下载全部（多文件）_ID123456789_20261229.zip'),
    await zip.generateAsync({ type: 'nodebuffer' }),
  );
  const prefix = 'https://img.alicdn.com/';
  const raw = {
    ...item,
    platform: 'taobao',
    main: [prefix + '1', prefix + '2'],
    detail: [prefix + '3'],
    variants: ['红', '蓝'].map((value) => ({
      options: [{ name: '颜色', value }],
      image: prefix + value,
      price: '9',
    })),
  };
  const images = await readDtsImages(dir, raw, '20261229');
  assert.equal(images.get(raw.main[0]).toString(), 'first');
  assert.equal(images.get(raw.main[1]).toString(), 'second');
  assert.equal(images.get(raw.detail[0]).toString(), 'desc');
  assert.equal(images.get(raw.variants[0].image).toString(), 'red');
  assert.equal(images.has(raw.variants[1].image), false);
  assert.equal((await readDtsImages(dir, { ...raw, goodsId: '123456788' }, '20261229')).size, 0);
  assert.equal((await readDtsImages(dir, raw, '20261228')).size, 0);
});

test('价格概览按不同 SKU 的价格展示区间，不把缺失档位当作零元', () => {
  const { priceSummary } = links();
  assert.equal(
    priceSummary({ ...item, variants: [{ price: '168' }, { price: '188' }, { price: '158' }] }),
    '¥158–188',
  );
  assert.equal(priceSummary({ ...item, variants: [{ price: '428' }, { price: '428' }] }), '¥428');
  assert.equal(
    priceSummary({ ...item, variants: [{ price: '32' }, { price: '' }] }),
    '¥32 · 缺 1 项',
  );
  assert.equal(priceSummary({ ...item, price: '' }), '待补售价');
});
test('只在目标商品的店透视菜单中选择唯一下载 Excel 项，不误点其他下载', () => {
  const { requestDtsExport } = require('../dist-electron/electron/link-workbook');
  const clicks = [];
  const button = (name) => ({
    innerText: name,
    tagName: 'LI',
    getBoundingClientRect: () => ({ width: 60, height: 26 }),
    click() {
      clicks.push(name);
    },
  });
  const menu = [button('下载全部（多文件）'), button('下载excel')];
  const doc = {
    body: { innerText: '宝贝ID: 123456789012' },
    querySelector: () => ({}),
    querySelectorAll: (s) => (s.includes('li') ? menu : []),
  };
  assert.equal(requestDtsExport('987654321098', false, doc), 'unavailable');
  assert.deepEqual(clicks, []);
  assert.equal(requestDtsExport('123456789012', false, doc), 'requested');
  assert.deepEqual(clicks, ['下载excel']);
  menu.push(button('下载excel'));
  assert.equal(requestDtsExport('123456789012', false, doc), 'unavailable');
  assert.equal(clicks.length, 1);
});
