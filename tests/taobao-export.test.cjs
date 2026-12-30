const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const {
  readDtsRows,
  readDtsWorkbook,
  workbookCategory,
  mergeSourceItems,
} = require('../dist-electron/src/link-data');
const { singleSheetXlsx, columnName, escapeXml } = require('../dist-electron/src/simple-xlsx');
const { toTargetProduct } = require('../dist-electron/src/product-links');

const product = import('../extensions/taobao-export/product.mjs');
const merge = import('../extensions/taobao-export/merge.mjs');
const names = {
  11: [0, '乐器'],
  22: [11, '西洋乐器'],
  33: [22, '长笛'],
  44: [0, '图书'],
  55: [44, '器乐教材'],
};

function card(id, data, href = 'https://detail.tmall.com/item.htm?id=' + id) {
  let request;
  const document = {
    addEventListener: (type, fn) => {
      if (type === 'goods-export-category') request = fn;
    },
  };
  vm.runInNewContext(
    fs.readFileSync(path.resolve(__dirname, '../extensions/taobao-export/page.js'), 'utf8'),
    { document, location: { hostname: 's.taobao.com' }, CustomEvent, URL },
  );
  const a = new EventTarget();
  Object.assign(a, {
    tagName: 'A',
    href,
    innerText: '长笛\n¥ 12 .50',
    id: 'item_id_' + id,
    dataset: {},
    getAttribute: () => null,
    querySelector: (s) =>
      s.includes('img[src')
        ? { dataset: {}, src: 'https://img.alicdn.com/a.jpg' }
        : s.includes('title')
          ? { innerText: '长笛' }
          : null,
    __reactFiber$test: { return: { return: { return: { memoizedProps: { data } } } } },
  });
  a.addEventListener('goods-export-category', (e) => request(e));
  return a;
}

test('淘宝列表按同编号卡片读取真实 categoryp 和 leafCategory，标题相同也能区分乐器与教材', async () => {
  const { cardData, resolveCategory } = await product;
  const flute = cardData(
    card('123456', { item_id: '123456', categoryp: '11 22 33', leafCategory: '33' }),
  );
  const book = cardData(
    card('123457', { item_id: '123457', categoryp: '44 55', leafCategory: '55' }),
  );
  assert.equal(flute.title, book.title);
  assert.equal(flute.price, '12.50');
  assert.deepEqual(flute.categoryIds, ['11', '22', '33']);
  assert.equal(flute.categoryId, '33');
  assert.equal(resolveCategory(flute, names)[0], '乐器 > 西洋乐器 > 长笛');
  assert.equal(resolveCategory(book, names)[0], '图书 > 器乐教材');
  assert.equal(book.categoryId, '55');
  assert.equal(book.tmall, true);
});

test('错号、未知类目或缺失末级名称时不套用相似标题，不用上级名称冒充末级', async () => {
  const { cardData, resolveCategory } = await product;
  const wrong = cardData(
    card('123456', { item_id: '123455', categoryp: '11 22 33', leafCategory: '33' }),
  );
  assert.equal(wrong.categoryId, '');
  assert.equal(resolveCategory(wrong, names)[0], '');
  const missing = cardData(
    card('123456', { item_id: '123456', categoryp: '11 22 99', leafCategory: '99' }),
  );
  assert.equal(missing.categoryId, '99');
  assert.equal(resolveCategory(missing, names)[0], '');
  const changed = cardData(
    card('123456', { item_id: '123456', categoryp: '11 22 33', leafCategory: '55' }),
  );
  assert.deepEqual(changed.categoryIds, []);
  assert.equal(resolveCategory(changed, names)[0], '图书 > 器乐教材');
  const manual = { ...missing, manual: '  手填分类  ' };
  assert.deepEqual(resolveCategory(manual, names), ['手填分类', '手工填写']);
});

test('详情补图或价格时不覆盖列表类目，空类目不会跨行读到旺旺号', async () => {
  const { categoryOf, resolveCategory } = await product;
  const { addDetails } = await merge;
  const doc = {
    nodeType: 9,
    documentElement: new EventTarget(),
    querySelector: () => null,
    querySelectorAll: () => [],
    body: { innerText: '商品\n类目: \n旺旺号:\n商家\n' },
  };
  const data = categoryOf(doc, '123456');
  assert.equal(data.category, '');
  const item = {
    id: '123456',
    categoryId: '33',
    categoryIds: ['11', '22', '33'],
    price: '350',
    main: ['cover'],
  };
  addDetails(item, { ...data, main: [], detail: ['detail'], price: '' });
  assert.equal(resolveCategory(item, names)[0], '乐器 > 西洋乐器 > 长笛');
  assert.equal(item.price, '350');
  assert.deepEqual(item.main, ['cover']);
  addDetails(item, {
    categoryId: '55',
    category: '器乐教材',
    main: ['detail-cover'],
    price: '399',
  });
  assert.match(item.error, /类目不同/);
  assert.equal(item.categoryId, '33');
  assert.equal(resolveCategory(item, names)[0], '乐器 > 西洋乐器 > 长笛');
});

async function xlsx(rows) {
  const body = rows
    .map(
      (row, i) =>
        '<row r="' +
        (i + 1) +
        '">' +
        row
          .map(
            (value, j) =>
              '<c r="' +
              columnName(j) +
              (i + 1) +
              '" t="inlineStr"><is><t>' +
              escapeXml(value) +
              '</t></is></c>',
          )
          .join('') +
        '</row>',
    )
    .join('');
  return singleSheetXlsx(
    '商品数据',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      body +
      '</sheetData></worksheet>',
  );
}
const dts = [
  ['模板说明'],
  [
    '商品ID',
    '商品标题',
    '规格1类型',
    '规格1',
    'SKU价格',
    'SKU库存',
    '主图位置1',
    '商品属性',
    '白底图',
  ],
  [
    '123456',
    '长笛 A & B',
    '颜色',
    '银色',
    '320',
    '200',
    'https://img.alicdn.com/main.jpg',
    '品牌：示例',
    'https://img.alicdn.com/white.jpg',
  ],
  ['123456', '长笛 A & B', '颜色', '金色', '460', '1', '', '', ''],
];
const listRows = [
  ['主图', '标题', '商品ID', '类目', '价格', '是否天猫', '商品链接'],
  [
    'https://img.alicdn.com/s.jpg',
    '长笛 A & B',
    '123456',
    '乐器 > 西洋乐器 > 长笛',
    '98',
    '是',
    'https://detail.tmall.com/item.htm?id=123456',
  ],
];
test('两种列表与多规格数据包无论导入顺序均保留真实价格、图片、天猫来源与类目', async () => {
  const [packet] = await readDtsWorkbook(await xlsx(dts));
  const summaries = [
    listRows,
    [
      [
        '商品ID',
        '商品标题',
        '商品类目',
        '类目ID',
        '商品链接',
        'SKU价格',
        '主图位置1',
        '价格来源',
        '资料来源',
      ],
      [
        '123456',
        '长笛',
        '乐器 > 西洋乐器 > 长笛',
        '33',
        'https://detail.tmall.com/item.htm?id=123456',
        '98',
        'https://img.alicdn.com/thumb.jpg',
        '列表展示价',
        '搜索列表',
      ],
    ],
  ];
  for (const summary of summaries) {
    const [list] = await readDtsWorkbook(await xlsx(summary));
    assert.equal(list.price, '98');
    assert.equal(list.variants.length, 0);
    const item = mergeSourceItems(packet, list);
    assert.deepEqual(mergeSourceItems(list, packet), item);
    assert.equal(item.platform, 'tmall');
    assert.equal(item.title, '长笛 A & B');
    assert.deepEqual(item.main, ['https://img.alicdn.com/main.jpg']);
    assert.equal(item.sourceCategory, '乐器 > 西洋乐器 > 长笛');
    assert.deepEqual(
      item.variants.map((v) => v.price),
      ['320', '460'],
    );
    assert.equal(item.variants[0].sourceStock, '200');
    const converted = { ...item, main: [], detail: [] };
    const target = toTargetProduct(converted, 'taobao');
    assert.equal(target.category, item.sourceCategory);
    assert.equal(target.skus[0].stock, '50');
    assert.equal(
      toTargetProduct(converted, 'taobao', { category: '改填类目' }).category,
      '改填类目',
    );
    for (const destination of ['jd', 'pdd', 'douyin'])
      assert.equal(toTargetProduct(converted, destination).category, '');
  }
});

test('浏览器仅合并匹配的行，保留源编码、库存和白底图，多文件冲突不部分写入', async () => {
  const { matchPackages } = await merge;
  const items = new Map([
    ['123456', { id: '123456', categoryId: '33' }],
    ['456789', { id: '456789', categoryId: '55' }],
  ]);
  const original = await readDtsRows(await xlsx(dts));
  const list = await readDtsRows(await xlsx(listRows));
  const wrong = { 商品ID: '456789', 类目ID: '33', 商品类目: '长笛' };
  assert.throws(
    () => matchPackages(items, [...original, ...list, wrong], workbookCategory),
    /不一致/,
  );
  assert.equal(items.get('123456').packageRows, undefined);
  assert.equal(
    matchPackages(
      items,
      [...original, ...list, { 商品ID: '654321', 类目: '教材' }],
      workbookCategory,
    ),
    1,
  );
  assert.equal(items.get('123456').listCategory, '乐器 > 西洋乐器 > 长笛');
  assert.equal(items.get('123456').packageRows.length, 2);
  assert.equal(items.get('123456').packageRows[0]['白底图'], 'https://img.alicdn.com/white.jpg');
  assert.equal(items.get('123456').packageRows[0]['SKU库存'], '200');
  assert.equal(items.get('456789').listCategory, undefined);
  assert.throws(
    () =>
      matchPackages(
        items,
        [{ ...list[0], 商品链接: 'https://item.taobao.com/item.htm?id=999999' }],
        workbookCategory,
      ),
    /链接编号/,
  );
});

test('京东表格回读按货号匹配当前款，保留公开价格与来源提示，其他款价格不串用', async () => {
  const fields = [
    '商品ID',
    '商品标题',
    '来源平台',
    '商品链接',
    'SKU编码',
    'SKU规格名称',
    'SKU价格',
    '核对提示',
  ];
  const item = ['123456', '洗涤液', '京东', 'https://item.jd.com/product/Az9_test.html'];
  const note =
    '仅核对到当前 SKU，规格文字摘自商品标题，未确认其他组合；售价为页面公开标价，请核对实际成交价';
  const [current, other] = await readDtsWorkbook(
    await xlsx([
      fields,
      [...item, '123457', '原味', '12.50', ''],
      [...item, '123456', '清香1.2kg', '49.80', note],
      ['223456', '清洁用品', '京东', '', '223459', '1kg', '39.80', ''],
    ]),
  );
  assert.equal(current.sourceSku, '123456');
  assert.equal(current.price, '49.80');
  assert.deepEqual(current.warnings.slice(0, 2), note.split('；'));
  assert.equal(other.price, '');
  assert.equal(other.sourceSku, undefined);
});

test('跨平台表格按来源和同一编号分开读取，空平台的续行沿用已确定的来源', async () => {
  const fields = [
    '商品ID',
    '商品标题',
    '来源平台',
    '商品链接',
    '规格1',
    'SKU编码',
    'SKU价格',
    'SKU库存',
    'SKU规格图',
  ];
  const rows = [
    fields,
    [
      '123456',
      '银笛',
      '京东',
      'https://item.jd.com/123456.html',
      '银',
      '000004',
      '99',
      '0',
      'https://img10.360buyimg.com/a.jpg',
    ],
    ['123456', '', '', '', '金', '000005', '199', '1', 'https://img10.360buyimg.com/b.jpg'],
    ['123456', '彩笛', '拼多多', '', '粉', '000006', '299', '4', 'https://img.pddpic.com/c.jpg'],
  ];
  const [jd, pdd] = await readDtsWorkbook(await xlsx(rows));
  assert.equal(jd.platform, 'jd');
  assert.deepEqual(
    jd.variants.map((v) => v.sourceStock),
    ['0', '1'],
  );
  assert.equal(jd.variants[1].image, 'https://img10.360buyimg.com/b.jpg');
  assert.equal(pdd.platform, 'pdd');
  assert.equal(pdd.variants[0].sourceId, '000006');
  await assert.rejects(readDtsWorkbook(await xlsx([...rows, rows[2]])), /多个平台/);
  await assert.rejects(
    readDtsWorkbook(
      await xlsx([fields, ['123456', '笛子', '京东', 'https://item.jd.com/665544.html']]),
    ),
    /编号不一致/,
  );
  await assert.rejects(
    readDtsWorkbook(
      await xlsx([fields, ['123456', '笛子', '抖音', 'https://item.jd.com/123456.html']]),
    ),
    /平台不一致/,
  );
});
function boundDetail(script, href, globals, data = '') {
  let handler;
  const el = new EventTarget();
  const document = {
    documentElement: el,
    querySelectorAll: () => (data ? [{ textContent: data }] : []),
    addEventListener: (type, fn) => {
      if (type === 'goods-export-category') handler = fn;
    },
  };
  vm.runInNewContext(
    fs.readFileSync(
      path.resolve(__dirname, '../extensions/taobao-export/' + script + '.js'),
      'utf8',
    ),
    { document, location: new URL(href), window: globals, CustomEvent, URL },
  );
  let result;
  el.addEventListener('goods-export-found', (e) => {
    result = JSON.parse(e.detail);
  });
  handler({ detail: new URL(href).searchParams.get('id'), target: el });
  return result;
}
test('天猫轮播与规格按明确编号连接，乱序、共用图、缺图、零库存和旧商品切换都可区分', () => {
  const href = 'https://detail.tmall.com/item.htm?id=123456';
  const img = 'https://img.alicdn.com/silver.jpg';
  const res = {
    item: { itemId: '123456', images: ['vertical'] },
    componentsVO: { headImageVO: { images: [{ url: 'square1' }, 'square2'] } },
    skuBase: {
      props: [
        {
          name: '颜色',
          pid: 8,
          values: [
            { vid: 4, name: '金' },
            { vid: 3, name: '银', image: img },
          ],
        },
        {
          name: '尺寸',
          pid: 9,
          values: [
            { vid: 1, name: '大' },
            { vid: 2, name: '小' },
          ],
        },
      ],
      skus: [
        { skuId: '102', propPath: '8:3;9:2' },
        { skuId: '101', propPath: '8:4;9:1' },
        { skuId: '103', propPath: '8:3;9:1' },
        { skuId: '104', propPath: '8:7;9:1' },
      ],
    },
    skuCore: {
      sku2info: {
        101: { price: { priceText: '25.50' }, quantity: 3 },
        102: { price: { priceText: '12' }, quantity: 0 },
      },
    },
  };
  const globals = { __ICE_APP_CONTEXT__: { loaderData: { home: { data: { res } } } } };
  const bound = boundDetail('page', href, globals);
  assert.deepEqual(bound.main, ['square1', 'square2']);
  assert.deepEqual(
    bound.variants.map((v) => [v.sourceId, v.options.map((o) => o.value), v.image]),
    [
      ['102', ['银', '小'], img],
      ['101', ['金', '大'], ''],
      ['103', ['银', '大'], img],
    ],
  );
  assert.equal(bound.skus.find((v) => v.sku === '102').stock, '0');
  assert.match(bound.variantNote, /核对/);
  res.item.itemId = '654321';
  assert.deepEqual(boundDetail('page', href, globals), { itemId: '123456', mismatch: true });
});
test('抖音长编号不会被浮点数截断，规格按属性值编号匹配并避开推荐商品', () => {
  const href =
    'https://haohuo.jinritemai.com/ecommerce/trade/detail/index.html?id=9543210987654321123';
  const raw =
    '{"recommend":[{"product_id":9543210987654321123,"title":"其他商品"}],"product_info":{"product_id":9543210987654321123,"title":"测试商品","specs":[{"name":"颜色","values":[{"id":"91","name":"金","image":{"url_list":["https://p3.ecombdimg.com/g.jpg"]}}]}],"sku_list":[{"sku_id":9543210987654321124,"stock_num":0,"discount_price":2599,"spec_ids":["91"]},{"sku_id":9543210987654321125,"spec_ids":["92"]}]}}';
  const item = boundDetail('market-product', href, {}, encodeURIComponent(raw));
  assert.equal(item.title, '测试商品');
  assert.equal(item.variants.length, 1);
  const v = item.variants[0];
  assert.deepEqual(
    [v.sourceId, v.price, v.sourceStock, v.image],
    ['9543210987654321124', '25.99', '0', 'https://p3.ecombdimg.com/g.jpg'],
  );
  assert.equal(
    boundDetail(
      'market-product',
      href,
      {},
      '{"product_id":9543210987654321130,"title":"商品不同"}',
    ),
    undefined,
  );
});

test('详情仅采用当前商品相互一致的搜索列表路径，保留来源，遇到冲突不合并', async () => {
  const { matchingPath, resolveCategory } = await product;
  const card = { id: '123456', categoryId: '33', categoryIds: ['11', '22', '33'] };
  const other = { ...card, id: '654321', categoryId: '44', categoryIds: ['44'] };
  const expected = { categoryId: '33', categoryIds: ['11', '22', '33'] };
  assert.deepEqual(matchingPath(card.id, [card, other, card]), expected);
  assert.deepEqual(matchingPath(card.id, [card, other], '33'), expected);
  assert.equal(matchingPath(card.id, [other]), undefined);
  assert.equal(matchingPath(card.id, [card], '44'), undefined);
  assert.equal(matchingPath(card.id, [card, { ...other, id: card.id }]), undefined);
  assert.equal(matchingPath(card.id, [card, { ...card, categoryIds: ['22', '33'] }]), undefined);
  assert.equal(matchingPath(card.id, [{ ...card, categoryIds: ['22', '44'] }]), undefined);
  assert.deepEqual(resolveCategory({ ...expected, pathFromList: true }, names), [
    '乐器 > 西洋乐器 > 长笛',
    '同窗口搜索列表 · 本地名称',
  ]);
});
