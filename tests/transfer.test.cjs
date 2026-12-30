const test = require('node:test');
const assert = require('node:assert/strict');
const { toTargetProduct } = require('../dist-electron/src/product-links');
const { problems } = require('../dist-electron/src/domain');
const img = (n, name = '1.jpg') => ({
  name,
  id: n.toString(16).padStart(64, '0'),
  width: 800,
  height: 800,
  format: 'jpg',
  bytes: 1234,
  url: 'media://asset/' + n.toString(16).padStart(64, '0'),
});
const item = {
  platform: 'tmall',
  goodsId: '678901234',
  brand: '示例',
  title: '旅行收纳包',
  price: '79.90',
  main: [img(1), img(2, '2.jpg')],
  detail: Array.from({ length: 25 }, (_, i) => img(i + 3, i + 1 + '.jpg')),
  variants: [
    { options: [{ name: '颜色', value: '橙' }], price: '89.90', image: img(31) },
    { options: [{ name: '颜色', value: '蓝' }], price: '79.90', image: img(32) },
  ],
  warnings: [],
};
const sources = ['pdd', 'taobao', 'tmall', 'jd'],
  targets = ['pdd', 'taobao', 'douyin', 'jd'];
test('4种来源 × 4种目标保留全部主图、25张详情图顺序、同名规格图与对应价格，保留显式零库存', () => {
  for (const platform of sources)
    for (const target of targets) {
      const p = toTargetProduct({ ...item, platform }, target, { category: '收纳包', stock: '0' });
      assert.deepEqual(
        p.main.map((k) => p.images[k].id),
        item.main.map((a) => a.id),
      );
      assert.deepEqual(
        p.detail.map((k) => p.images[k].id),
        item.detail.map((a) => a.id),
      );
      assert.deepEqual(
        p.skus.map((s) => [s.options[0].value, s.single, s.stock, p.images[s.image].id]),
        item.variants.map((v) => [v.options[0].value, v.price, '0', v.image.id]),
      );
      assert.equal(p.brand, item.brand);
      assert.equal(p.title, item.title);
      assert.equal(p.shopId, undefined);
      assert.equal(p.pddCategoryId, undefined);
      assert(!problems(p, target, true).some((msg) => msg.includes('图')));
    }
});
test('超限时保留来源数量并拦截，不能默默截掉主图或详情图', () => {
  const p = toTargetProduct(
    {
      ...item,
      main: Array.from({ length: 6 }, (_, i) => img(i + 1)),
      detail: Array.from({ length: 51 }, (_, i) => img(i + 7)),
    },
    'taobao',
  );
  assert.deepEqual([p.main.length, p.detail.length], [6, 51]);
  assert(problems(p, 'taobao', true).some((e) => e.includes('主图最多 5')));
  assert(problems(p, 'taobao', true).some((e) => e.includes('详情图最多 50')));
});
test('商品页按原始 DOM 顺序采集 25 张详情图并保留属性', () => {
  const { readProductPage } = require('../dist-electron/src/link-page');
  const links = item.detail.map((_, i) => 'https://img.alicdn.com/d-' + i + '.jpg');
  const doc = {
    title: '商品',
    querySelector: () => null,
    querySelectorAll: (s) =>
      s.includes('ld+json')
        ? [
            {
              textContent: JSON.stringify({
                '@type': 'Product',
                name: '帆布笔袋',
                brand: '测试',
                price: '6',
              }),
            },
          ]
        : s.includes('detail-content img')
          ? links.map((src) => ({ src, getAttribute: () => '' }))
          : [],
  };
  assert.deepEqual(readProductPage(doc).detail, links);
});
test('多维规格顺序不一时按列名对齐，每种规格对应的图片与价格不能换行，保留适用人群', () => {
  const variants = item.variants.map((v, i) => ({
    ...v,
    options: i
      ? [{ name: '尺码', value: 'L' }, ...v.options]
      : [...v.options, { name: '尺码', value: 'M' }],
  }));
  const p = toTargetProduct(
    {
      ...item,
      variants,
      attributes: [
        { name: '适用人群', value: '儿童' },
        { name: '材质', value: '帆布' },
      ],
    },
    'pdd',
    { autoCategory: true, stock: '0', reference: '99', shipping: '48小时' },
  );
  assert.deepEqual(
    p.skus.map((s) => s.options.map((o) => o.value)),
    [
      ['橙', 'M'],
      ['蓝', 'L'],
    ],
  );
  assert.equal(p.images[p.skus[1].image].id, item.variants[1].image.id);
  assert.equal(p.skus[1].single, '79.90');
  assert.deepEqual(
    [p.audience, p.material, p.reference, p.shipping],
    ['儿童', '帆布', '99', '48小时'],
  );
});
test('缺失的 SKU 图和不明规格要标记待核对，不允许降为默认商品悄悄跑', () => {
  const p = toTargetProduct(
    {
      ...item,
      variants: [],
      warnings: ['未识别完整规格，暂用默认规格', '2 张图片未能读取', 'Agent 找到标题'],
    },
    'jd',
    { autoCategory: true },
  );
  assert.equal(p.transfer.review.length, 2);
  assert(problems(p, 'jd', true).some((x) => x.includes('规格')));
  assert(problems(p, 'jd', true).some((x) => x.includes('图片未能读取')));
});
test('同一来源两份 SKU 资料存在冲突时拒绝拼接，不能静默套用错误图片和价格', () => {
  const { mergeSourceItems } = require('../dist-electron/src/link-data');
  const s = {
    ...item,
    main: [],
    detail: [],
    variants: [{ sourceId: '453', options: [{ name: '颜色', value: '红色' }], price: '15.00' }],
  };
  for (const v of [
    { sourceId: '454' },
    { options: [{ name: '颜色', value: '绿色' }] },
    { price: '17.00' },
  ])
    assert.throws(
      () => mergeSourceItems(s, { ...s, variants: [{ ...s.variants[0], ...v }] }),
      /不一致/,
    );
  assert.equal(
    mergeSourceItems(s, { ...s, variants: [{ ...s.variants[0], price: '15' }] }).variants.length,
    1,
  );
});
test('结构化来源类目和商品编号来自正在读取的同款商品，不把推荐商品和数字 ID 当目标类目', () => {
  const { readProductPage } = require('../dist-electron/src/link-page');
  const parse = (goods, product = {}) =>
    readProductPage({
      title: '商品页',
      body: { innerText: '' },
      location: {
        hostname: 'mobile.yangkeduo.com',
        href: 'https://mobile.yangkeduo.com/goods.html?goods_id=123456',
      },
      querySelector: () => null,
      querySelectorAll: (s) =>
        s === 'script:not([src])'
          ? [{ textContent: JSON.stringify({ goods }) }]
          : s.includes('ld+json')
            ? [{ textContent: JSON.stringify({ '@type': 'Product', name: '原商品', ...product }) }]
            : [],
    });
  const goods = {
    goods_id: 123456,
    goods_name: '帆布笔袋',
    cat_id: 14320,
    categoryPath: [{ name: '办公用品' }, { name: '文具' }, { name: '笔袋' }],
  };
  const a = parse(goods);
  assert.equal(a.title, '帆布笔袋');
  assert.equal(a.sourceCategory, '办公用品 > 文具 > 笔袋');
  assert.equal(a.sourceCategoryId, '14320');
  const b = parse({ ...goods, goods_id: 123457 });
  assert(!b.sourceCategory);
  assert.notEqual(b.title, '帆布笔袋');
  assert.equal(parse({}, { category: '运动 > 篮球' }).sourceCategory, '运动 > 篮球');
  assert(!parse({}, { category: '10400009' }).sourceCategory);
  assert(!parse({}, { category: 'https://some.invalid/12345' }).sourceCategory);
});
test('重新选择目标平台清除原店私有配置和销售状态，保留图组规格价格，禁止跨平台复用类目编号', () => {
  const { retargetProduct, makeTransferBatch } = require('../dist-electron/src/product-links');
  const initial = toTargetProduct(item, 'taobao', {
    category: '服饰 > 男包',
    stock: '0',
    originProvince: '天津',
    originCity: '天津',
  });
  Object.assign(initial, {
    shopId: 'shop-A',
    expectedShop: '私有店',
    pddCategoryId: 101,
    freight: '淘宝运费表',
    sale: { start_sale_type: '0' },
    fields: { execute: true },
  });
  const next = retargetProduct(initial, 'jd');
  assert.equal(next.id, initial.id);
  assert.equal(next.shopId, undefined);
  assert.equal(next.expectedShop, '');
  assert(!next.taobao && !next.fields && !next.sale && !next.pddCategoryId);
  assert.equal(next.category, '');
  assert.equal(next.transfer.category, '服饰 > 男包');
  assert.equal(next.jd.shelfTime, '保存草稿');
  assert.deepEqual(next.main, initial.main);
  assert.equal(next.freight, '');
  assert.equal(next.skus[1].single, '79.90');
  assert.equal(next.skus[1].stock, '0');
  assert.equal(initial.taobao.originCity, '天津');
  const batch = makeTransferBatch(
    [item],
    {
      jd: {},
      taobao: { originCity: '天津' },
      pdd: { freight: '拼多多运费' },
      douyin: { freight: '抖店运费' },
    },
    '0',
  );
  assert.equal(batch.length, 4);
  assert.equal(batch.find((p) => p.jd).freight, '');
  assert.equal(batch.find((p) => p.templateFormat === '运营模板 v3').freight, '拼多多运费');
  assert(batch.every((p) => p.skus.every((s) => s.stock === '0')));
  assert.equal(new Set(batch.map((p) => p.code)).size, 4);
});

function publicGoods({
  url = 'https://mobile.yangkeduo.com/goods.html?goods_id=123456',
  blocks = [],
  products = [],
  photos = [],
} = {}) {
  const { readProductPage } = require('../dist-electron/src/link-page');
  const script = (value) => ({ textContent: JSON.stringify(value) });
  return readProductPage({
    title: '商品页',
    body: { innerText: '' },
    location: new URL(url),
    querySelector: () => null,
    querySelectorAll: (s) =>
      s === 'script:not([src])'
        ? blocks.map(script)
        : s.includes('ld+json')
          ? products.map(script)
          : s.includes('detail-content')
            ? photos.map((src) => ({ src, getAttribute: () => null }))
            : [],
  });
}
test('拼多多结构化色款、详情图、规格原价和明确分单位字段按来源对齐，未注明单位的整数不推算', () => {
  const gallery = [
    'https://img.pddpic.com/5.jpg',
    'https://img.pddpic.com/2.jpg',
    'https://img.pddpic.com/3.jpg',
  ];
  const goods = {
    goodsId: '123456',
    goodsName: '纯棉笔袋',
    brandName: '原品牌',
    topGallery: [{ imageUrl: 'https://img.pddpic.com/cover.jpg' }],
    detailGallery: gallery.map((image_url) => ({ image_url })),
    goodsProperty: [{ key: '材质', values: ['纯棉'] }],
    skuList: [
      {
        skuId: '123412345678901234',
        specs: [{ specKey: '颜色', specValue: '红' }],
        groupPriceFen: 1234,
        thumbUrl: gallery[2],
      },
      {
        skuId: '555',
        specs: [{ specKey: '颜色', specValue: '黄' }],
        priceText: '￥18.90',
        thumbUrl: gallery[1],
      },
      {
        skuId: '666',
        specs: [{ specKey: '颜色', specValue: '蓝' }],
        price: 2750,
        thumbUrl: gallery[0],
      },
    ],
  };
  const parsed = publicGoods({ blocks: [{ goods }], photos: [gallery[2], gallery[0]] });
  assert.deepEqual(parsed.main, ['https://img.pddpic.com/cover.jpg']);
  assert.deepEqual(parsed.detail, gallery);
  assert.equal(parsed.brand, '原品牌');
  assert.equal(parsed.attributes.find((a) => a.name === '材质').value, '纯棉');
  assert.deepEqual(
    parsed.variants.map((v) => v.price),
    ['12.34', '18.90', ''],
  );
  assert.deepEqual(
    parsed.variants.map((v) => v.image),
    [gallery[2], gallery[1], gallery[0]],
  );
  assert.equal(parsed.variants[0].sourceId, '123412345678901234');
  assert(parsed.warnings.some((v) => v.includes('补齐售价')));
});
test('存在推荐卡和目标商品两个数据块时只读目标编号，不从其他商品拼接价格、类目和图片', () => {
  const url = 'https://detail.tmall.com/item.htm?id=123456';
  const block = (id, title, color, money) => ({
    item: { itemId: id, title, images: ['https://img.alicdn.com/' + id + '.jpg'] },
    skuBase: {
      props: [{ pid: 1, name: '颜色', values: [{ vid: 1, name: color }] }],
      skus: [{ skuId: 11, propPath: '1:1' }],
    },
    skuCore: { sku2info: { 11: { price: { priceText: money } } } },
    groupProps: [{ 参数: [{ 材质: id === '123456' ? '纯铜' : '玻璃' }] }],
  });
  const actual = block('123456', '铜管号', '金色', '9188'),
    other = block('567890', '玻璃杯', '蓝色', '9.99');
  for (const blocks of [
    [other, actual],
    [actual, other],
  ]) {
    const parsed = publicGoods({
      url,
      blocks,
      products: [
        {
          '@type': 'Product',
          name: '推荐品',
          brand: '推荐牌',
          url: 'https://detail.tmall.com/item.htm?id=567890',
          category: '玻璃杯',
        },
      ],
    });
    assert.equal(parsed.title, '铜管号');
    assert.equal(parsed.variants[0].price, '9188');
    assert.equal(parsed.variants[0].options[0].value, '金色');
    assert.equal(parsed.brand, '');
    assert.equal(parsed.sourceCategory, undefined);
    assert.deepEqual(parsed.attributes, [{ name: '材质', value: '纯铜' }]);
  }
  const without = structuredClone(actual);
  delete without.skuCore;
  assert.equal(publicGoods({ url, blocks: [other, without] }).variants[0].price, '');
});
test('详情图大于读取上限时标记人工核对，缺图与互相矛盾的价格都不能当作齐全', () => {
  const images = Array.from({ length: 64 }, (_, i) => 'https://img.pddpic.com/' + i + '.jpg');
  const goods = {
    goodsId: '123456',
    goodsName: '纯棉笔袋',
    topGallery: [images[0]],
    skuList: [
      {
        skuId: '555',
        specs: [{ specKey: '颜色', specValue: '黄' }],
        priceText: '￥18.90',
        groupPriceFen: 1980,
      },
    ],
  };
  const p = publicGoods({ blocks: [{ goods }], photos: images });
  assert.equal(p.detail.length, 60);
  assert(p.warnings.some((v) => v.includes('相册超过')));
  assert.equal(p.variants[0].price, '');
  assert(p.warnings.some((v) => v.includes('售价不一致')));
  const one = publicGoods({ blocks: [{ goods }] });
  assert(one.warnings.some((v) => v.includes('详情图')));
});

test('两套资料的相册按共同图锚点合并，只在顺序唯一时自动通过，顺序矛盾时保留首份顺序并提示', () => {
  const { mergeSourceItems } = require('../dist-electron/src/link-data');
  const photo = (i) => 'https://img.alicdn.com/' + i + '.jpg';
  const make = (order) => ({
    ...item,
    main: [photo('main')],
    variants: [{ sourceId: '1', options: [{ name: '尺寸', value: '大' }], price: '18' }],
    detail: order.map(photo),
  });
  for (const [a, b, all] of [
    [
      [1, 3, 4],
      [1, 2, 3],
      [1, 2, 3, 4],
    ],
    [
      [1, 3],
      [1, 2, 3, 4],
      [1, 2, 3, 4],
    ],
    [
      [3, 4],
      [1, 2, 3],
      [1, 2, 3, 4],
    ],
  ]) {
    const out = mergeSourceItems(make(a), make(b));
    assert.deepEqual(out.detail, all.map(photo));
    assert(!out.warnings.some((w) => w.includes('顺序')));
  }
  for (const b of [
    [2, 1, 3],
    [3, 4],
    [1, 4, 2],
  ]) {
    const a = b[0] === 1 ? [1, 3, 2] : [1, 2];
    const out = mergeSourceItems(make(a), make(b));
    assert.deepEqual(out.detail.slice(0, a.length), a.map(photo));
    assert(out.warnings.some((w) => w.includes('详情图顺序')));
    assert(
      toTargetProduct({ ...item, warnings: out.warnings }, 'taobao', {
        autoCategory: true,
      }).transfer.review.some((w) => w.includes('详情图顺序')),
    );
  }
});
test('原图与公开资料的品牌、属性或同款规格图片矛盾，分开提示，避免整批默认沿用', () => {
  const { mergeSourceItems, cleanItem } = require('../dist-electron/src/link-data');
  const row = {
    sourceId: '121',
    options: [{ name: '颜色', value: '金色' }],
    price: '88',
    image: 'https://img.alicdn.com/gold.jpg',
  };
  const a = {
    ...item,
    attributes: [{ name: '面料', value: '棉' }],
    main: [],
    detail: [],
    variants: [row],
  };
  const b = {
    ...a,
    brand: '另一品牌',
    attributes: [{ name: '面料', value: '麻' }],
    variants: [{ ...row, image: 'https://img.alicdn.com/blue.jpg' }],
  };
  const out = mergeSourceItems(a, b);
  const p = toTargetProduct({ ...item, warnings: out.warnings }, 'jd', { autoCategory: true });
  for (const label of ['品牌', '面料', '规格图'])
    assert(
      p.transfer.review?.some((w) => w.includes(label)),
      label,
    );
  assert.throws(
    () =>
      cleanItem({ ...a, variants: [row, { ...row, options: [{ name: '颜色', value: '水蓝' }] }] }),
    /相同 SKU 编号/,
  );
});

test('当前商品明确只有单个无属性 SKU 时带入其原价和图片，不把编号缺失或规格未披露当作单款', () => {
  const { cleanItem } = require('../dist-electron/src/link-data');
  const main = 'https://img.pddpic.com/cover.png',
    detail = 'https://img.pddpic.com/desc.png';
  const one = { skuId: '121223', specs: [], priceText: '23.99', thumbUrl: main };
  const goods = {
    goodsId: '123456',
    goodsName: '洗衣液',
    skuList: [one],
    topGallery: [main],
    detailGallery: [detail],
  };
  const first = publicGoods({ blocks: [{ goods }] });
  assert.equal(first.variants.length, 1);
  const item = cleanItem({ ...first, goodsId: '123456', platform: 'pdd' });
  assert.equal(item.variants[0].price, '23.99');
  assert.equal(item.variants[0].image, main);
  assert.deepEqual(item.variants[0].options, []);
  assert.deepEqual(item.warnings, []);
  for (const skuList of [
    [{ ...one, specs: undefined }],
    [{ ...one, skuId: '' }],
    [one, { ...one, skuId: '455' }],
  ]) {
    const unknown = publicGoods({ blocks: [{ goods: { ...goods, skuList } }] });
    assert(unknown.warnings.some((w) => w.includes('未识别完整规格')));
  }
  const url = 'https://item.taobao.com/item.htm?id=123456';
  const tb = publicGoods({
    url,
    blocks: [
      {
        item: { itemId: '123456', title: '乐器清洁布' },
        skuBase: { props: [], skus: [{ skuId: '4555', propPath: '' }] },
        skuCore: { sku2info: { 4555: { price: { priceText: '89.90' } } } },
      },
    ],
  });
  assert.equal(tb.variants[0].price, '89.90');
  assert.deepEqual(tb.variants[0].options, []);
});
test('多平台商品页从唯一指向本品的结构化面包屑读取类目，品牌、首页和推荐商品不混入', () => {
  const url = 'https://detail.tmall.com/item.htm?id=123456';
  const path = (href, other = '小号') => ({
    '@type': 'BreadcrumbList',
    itemListElement: [
      { position: 1, name: '首页' },
      { position: 2, name: '西洋乐器' },
      { position: 3, item: { name: '铜管乐器' } },
      { position: 4, name: other },
      { position: 5, item: href, name: '巴哈小号' },
    ],
  });
  const goods = { itemId: 123456, title: '巴哈小号', images: ['//img.alicdn.com/own.jpg'] };
  const product = {
    '@type': 'Product',
    url,
    brand: 'Bach',
    image: '//img.alicdn.com/ad.jpg',
    name: '巴哈小号',
  };
  const read = (...more) =>
    publicGoods({ url, blocks: [{ item: goods }], products: [product, ...more] });
  assert.equal(read(path(url)).sourceCategory, '西洋乐器 > 铜管乐器 > 小号');
  assert.deepEqual(read(path(url)).main, ['//img.alicdn.com/own.jpg']);
  assert(!read(path(url.replace('123456', '123453'))).sourceCategory);
  assert(!read(path(url.replace('detail.tmall.com', 'x.invalid'))).sourceCategory);
  assert(!read(path(url), path(url, '圆号')).sourceCategory);
  const duplicate = path(url);
  duplicate.itemListElement[2].position = 2;
  assert(!read(duplicate).sourceCategory);
});
test('京东不同形式的同商品链接以已核对数字 SKU 做来源去重', () => {
  const p = toTargetProduct(
    { ...item, platform: 'jd', goodsId: 'opaqueItemIdFromWeb', sourceSku: '123456789' },
    'taobao',
    { autoCategory: true },
  );
  assert.equal(p.transfer.sourceId, '123456789');
});
