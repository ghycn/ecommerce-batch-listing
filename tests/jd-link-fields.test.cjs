const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { launchBrowser } = require('./page-agent-browser.cjs');
const { Store } = require('../dist-electron/electron/store');
const { BrowserBridge } = require('../dist-electron/electron/browser-bridge');
const { LinkCollector } = require('../dist-electron/electron/link-collector');
const { productPageScript } = require('../dist-electron/src/link-page');
const { cleanItem, mergeSourceItems } = require('../dist-electron/src/link-data');
const { toTargetProduct } = require('../dist-electron/src/product-links');
const slug = 'AcB-jdPublicItem_foo99';
const url = 'https://item.jd.com/product/' + slug + '.html';
const sku = '12345678912345';
const gallery = 'https://sku-market-gw.jd.com/css/pc/23456789012345.css?t=12345';
const hero = 'https://img10.360buyimg.com/n0/jfs/t1/sample.jpg';
const pic = (n) => 'https://img14.360buyimg.com/sku/jfs/test/' + n + '.jpg';
const template = ({
  id = sku,
  other = id,
  options = '',
  price = '49.80',
  title = '彩色衣物用洗涤液 柠檬香1.2kg*2',
  details = '',
  extra = '',
  head = '',
} = {}) => `<!doctype html><title>${title} - 京东</title>
  <meta name="mobile-agent" content="format=html5; url=//item.m.jd.com/product/${id}.html?sourceType=pc-detail">${head}
  <body class="item-seo">
   <section class="recommend"><a href="#">另一个商品</a><div class="price"><span class="takePrice">¥49.79</span></div>
    <div class="summary-price"><span class="price">12.25</span></div>
    <div class="ssd-module" data-id="M333333"><img src="${pic('wrong')}"></div>
   </section>
   <div class="product-intro">
   <div id="main-img-${id}"><img id="spec-img" src="${hero}"></div>
   <div class="goods-base"><div class="item"><div>商品编号</div><div>${other}</div></div></div>
   <div class="preview-wrap"><div id="J-detail-content">${details}</div></div>
   <div class="itemInfo-wrap"><div class="infomation">
     <div class="sku-name"><span class="sku-name-title">${title}</span><span class="collect J-follow" data-id="${id}">收藏</span></div>
     <div class="price-seo"><div class="price-box"><div class="symbol">¥</div><div class="value"><span>${price}</span></div></div><span>登录查看到手价</span></div>
     ${options}${extra}</div></div></div></body>`;
const details = `<div id="quality-life" style="display:none"><img src="${pic('logo')}"></div>
  <div cssurl="${gallery}&amp;other=secret"></div><div class="ssd-module-wrap">
  <div class="ssd-module M222222" data-id="M222222"></div>
  <div class="ssd-module M111111" data-id="M111111"></div>
  <div class="ssd-good-item"><div class="ssd-module M444444" data-id="M444444"><img src="${pic('ad')}"></div></div>
  </div>`;
const sheet = `.ssd-module-wrap .M111111{background-image:url("${pic('second')}")}
 .M222222{background:url(//img14.360buyimg.com/sku/jfs/test/first.jpg) no-repeat}
 .M333333{background-image:url(${pic('recommend')})}
 .M444444{background-image:url(${pic('other')})}`;

async function setup(t) {
  const browser = await launchBrowser(t);
  if (!browser) return;
  const page = await browser.newPage();
  let source = '';
  await page.route('**/*', (r) =>
    r.request().resourceType() === 'document'
      ? r.fulfill({ body: source, contentType: 'text/html; charset=utf-8' })
      : r.abort(),
  );
  const load = async (html, target = url) => {
    source = html;
    await page.goto(target);
  };
  const parse = async (html, target = url) => {
    await load(html, target);
    return page.evaluate(productPageScript());
  };
  return { page, load, parse };
}

test('京东主商品公开标价、当前 SKU 与独立的商品介绍区域', async (t) => {
  const fx = await setup(t);
  if (!fx) return;
  const { parse } = fx;
  await t.test('不会用推荐位、活动提示或隐藏的企业图标充当商品信息', async () => {
    const result = await parse(template({ details }));
    assert.equal(result.price, '49.80');
    assert.equal(result.sourceSku, sku);
    assert.equal(result.variants.length, 1);
    assert.equal(result.variants[0].sourceId, sku);
    assert.equal(result.variants[0].price, '49.80');
    assert.deepEqual(result.variants[0].options, [{ name: '规格', value: '柠檬香1.2kg*2' }]);
    assert.equal(result.variants[0].image, hero);
    assert.equal(result.variants[0].imageSource, '当前 SKU 对应主图');
    assert.equal(result.variants[0].priceSource, '详情页展示价');
    assert.deepEqual(result.detail, []);
    assert.deepEqual(result.jdGallery.modules, ['M222222', 'M111111']);
    assert.ok(result.warnings.some((w) => w.includes('当前 SKU') && w.includes('标题')));
    assert.ok(!result.warnings.some((w) => /请补齐售价|默认规格/.test(w)));
  });
  await t.test('只用当前 SKU 绑定的主图，前置分享图不能顶替规格图', async () => {
    const head = '<meta property="og:image" content="' + pic('share') + '">';
    const result = await parse(template({ head }).replace('/n0/', '/n4/s114x114_'));
    assert.equal(result.variants[0].image, hero);
  });
  await t.test('不同位置同价可合并，当前 SKU 的不同标价需要核对', async () => {
    const extra = '<div id="jd-price">49.8</div>';
    assert.equal((await parse(template({ extra }))).price, '49.80');
    const options =
      '<div id="choose-color"><div class="item selected" data-sku="' +
      sku +
      '" data-value="蓝" data-price="51.00">蓝</div></div>';
    const result = await parse(template({ options }));
    assert.equal(result.price, '');
    assert.equal(result.variants[0].price, '');
    assert.ok(result.warnings.some((w) => w.includes('不一致')));
  });
  await t.test('主商品未明示有效价格时保留空值，不能使用其他商品或优惠券的价格', async () => {
    for (const price of ['', '¥10～50', '9.90 起', '0', '登录后查看', '49.80 39.80']) {
      const row = await parse(template({ price }));
      assert.equal(row.price, '');
      assert.equal(row.variants[0].price, '');
    }
    const hidden = await parse(template().replace('class="price-seo"', 'class="price-seo" hidden'));
    assert.equal(hidden.price, '');
    const duplicate = await parse(
      template({
        extra:
          '<div class="price-seo"><div class="price-box"><div class="value">79.80</div></div></div>',
      }),
    );
    assert.equal(duplicate.price, '');
  });
  await t.test('编号冲突、验证页、缺少可信编号都不能构造 SKU', async () => {
    for (const [html, link] of [
      [template({ other: '8888888' }), url],
      [template(), 'https://item.jd.com/678901.html'],
    ]) {
      const result = await parse(html, link);
      assert.match(result.blocked, /编号|不一致/);
      assert.equal(result.variants.length, 0);
    }
    assert.equal((await parse(template({ extra: '请完成安全验证' }))).variants.length, 0);
    const ambiguous = await parse(
      '<title>普通商品</title><h1>测试商品 蓝色50g</h1><div class="recommend" data-sku="123456">¥10.50</div>',
    );
    assert.equal(ambiguous.variants.length, 0);
    assert.equal(ambiguous.price, '');
  });
  await t.test('页面只展示单个编号但标题没有明确规格时不虚构规格名', async () => {
    const result = await parse(template({ title: '标准包装清洁用品' }));
    assert.equal(result.sourceSku, sku);
    assert.equal(result.variants.length, 0);
    assert.equal(result.price, '49.80');
  });
  await t.test('按 SKU 标识取多选项，当前价格不复制到缺价款，不生成无依据的规格组合', async () => {
    const options = `<div id="choose-attrs"><div class="li" id="choose-attr-1"><div class="dt">选择 香型：</div>
     <div class="item selected" data-sku="${sku}" data-value="柠檬香"><img src="${pic('lemon')}">柠檬香</div>
     <div class="item" data-sku="12345001" data-value="清香" data-price="33.80"></div>
     <div class="item" data-sku="12345002" data-value="原味"></div>
    </div></div>`;
    const data = await parse(template({ options }));
    assert.deepEqual(
      data.variants.map((v) => [v.sourceId, v.options[0].name, v.options[0].value, v.price]),
      [
        [sku, '香型', '柠檬香', '49.80'],
        ['12345001', '香型', '清香', '33.80'],
        ['12345002', '香型', '原味', ''],
      ],
    );
    assert.equal(data.variants[0].image, pic('lemon'));
    assert.ok(data.warnings.some((w) => w.includes('售价')));
    const more = options.replace(
      /<\/div>$/,
      '<div class="li"><div class="dt">容量</div><div class="item selected" data-sku="' +
        sku +
        '" data-value="1.2kg">1.2kg</div></div></div>',
    );
    const matrix = await parse(template({ options: more }));
    assert.equal(matrix.variants.length, 1);
    assert.deepEqual(matrix.variants[0].options, [
      { name: '香型', value: '柠檬香' },
      { name: '容量', value: '1.2kg' },
    ]);
    assert.ok(matrix.warnings.some((w) => w.includes('当前 SKU')));
  });
  await t.test(
    '商品页明确列出的二维 SKU 按编号读取，忽略未绑定的规格表与其他商品价格',
    async () => {
      const labels = [
        { skuId: sku, Color: '蓝', Size: '500g', imgPath: 'jfs/blue.jpg' },
        {
          skuId: '10000000000002',
          Color: '红',
          Size: '1kg',
          price: '59.00',
          imgPath: 'jfs/red.jpg',
        },
        { skuId: '10000000000003', Color: '蓝', Size: '1kg' },
      ];
      const store = (key, items) =>
        '<script type="application/json" id="pageConfig">' +
        JSON.stringify({ product: { skuid: key, colorSize: items } }) +
        '</script>';
      const result = await parse(template({ head: store(sku, labels) }));
      assert.deepEqual(
        result.variants.map((v) => [v.sourceId, v.options.map((o) => o.value).join(','), v.price]),
        [
          [sku, '蓝,500g', '49.80'],
          ['10000000000002', '红,1kg', '59.00'],
          ['10000000000003', '蓝,1kg', ''],
        ],
      );
      assert.equal(result.variants[1].image, 'https://img10.360buyimg.com/n0/jfs/red.jpg');
      assert.equal(
        (await parse(template({ head: store('523456789', labels) }))).variants.length,
        1,
      );
      assert.equal(
        (await parse(template({ head: store(sku, [labels[0], labels[0]]) }))).variants.length,
        1,
      );
      assert.equal(
        (
          await parse(
            template({
              head:
                '<script>var pageConfig = {product: {skuid: ' +
                sku +
                ',colorSize: ' +
                JSON.stringify(labels) +
                '}};</script>',
            }),
          )
        ).variants.length,
        3,
      );
    },
  );
  await t.test('保留京东原有图文区域和有编号的结构化变体，不误抓评论', async () => {
    const head =
      '<script type="application/ld+json">' +
      JSON.stringify({
        '@type': 'ProductGroup',
        name: '洗涤液',
        hasVariant: [
          { sku, color: '蓝', offers: { price: '49.80' } },
          { sku: '111222333', color: '粉', offers: { price: '40' } },
        ],
      }) +
      '</script>';
    const result = await parse(
      template({ head }).replace(
        '<div id="J-detail-content"></div>',
        '<div class="detailContent"><img src="' +
          pic('direct') +
          '"></div><div class="comment"><div class="detailContent"><img src="' +
          pic('ad') +
          '"></div></div>',
      ),
    );
    assert.deepEqual(result.detail, [pic('direct')]);
    assert.deepEqual(
      result.variants.map((v) => v.sourceId),
      [sku, '111222333'],
    );
  });
  await t.test('只读取商品介绍内的正文图、懒加载图和背景图，忽略关联商品和买家图', async () => {
    const html = template({
      details: `<img data-lazyload="${pic('a')}" src="${pic('placeholder')}">
       <div class="ssd-module" style="background-image:url('${pic('b')}')"></div>
       <div class="ssd-good-item"><img src="${pic('ad')}"></div><div class="reviews"><img src="${pic('review')}"></div>`,
    });
    assert.deepEqual((await parse(html)).detail, [pic('a'), pic('b')]);
  });
});

test('京东样式只按详情模块提取授权 CDN 图，拒绝不匹配和相互冲突的样式', async () => {
  const { galleryUrls, jdGallerySheet } = require('../dist-electron/src/jd-gallery');
  assert.deepEqual(galleryUrls(sheet, ['M222222', 'M111111']), [pic('first'), pic('second')]);
  const mixed =
    sheet +
    `.M222222{background:url(${pic('other')})}.M555555{background:url(https://other.invalid/out.jpg)} .M666666{background:url(http://127.0.0.1/a)}`;
  assert.deepEqual(galleryUrls(mixed, ['M222222', 'M111111', 'M555555', 'M666666']), [
    pic('second'),
  ]);
  assert.equal(jdGallerySheet(gallery + '&other=private#frag'), gallery);
  assert.equal(jdGallerySheet(gallery.replace('https:', '')), gallery);
  for (const v of [
    'http://127.0.0.1/foo.css',
    gallery.replace('https:', 'http:'),
    gallery.replace('sku-market-gw', 'img'),
    gallery.replace('https://', 'https://user@'),
    gallery.replace('.css', '/evil.css'),
  ]) {
    assert.equal(jdGallerySheet(v), undefined);
  }
});
test('非 CSS、超限和取消响应不会污染已读图片，取消向调用方传播', async (t) => {
  const { completeJdGallery } = require('../dist-electron/src/jd-gallery');
  const info = { sku, url: gallery, modules: ['M222222', 'M111111'] };
  const current = { sourceSku: sku, detail: [pic('old')], warnings: [] };
  let response;
  const req = t.mock.method(global, 'fetch', async () => response);
  const run = (item = current, signal = new AbortController().signal) =>
    completeJdGallery(item, info, signal);
  await run({ ...current, sourceSku: '123456' });
  assert.equal(req.mock.callCount(), 0);
  for (const [type, payload] of [
    ['text/html', sheet],
    ['text/css', ' '.repeat(2_000_005) + sheet],
  ]) {
    response = new Response(payload, { headers: { 'Content-Type': type } });
    await run();
    assert.deepEqual(current.detail, [pic('old')]);
  }
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(run(current, controller.signal), { name: 'AbortError' });
  response = new Response(sheet, { headers: { 'Content-Type': 'text/css; charset=utf-8' } });
  await run();
  assert.deepEqual(current.detail, [pic('first'), pic('second'), pic('old')]);
});
test('连接浏览器走实际页面脚本，商品标价、当前 SKU 和详情图一并落入临时资料库', async (t) => {
  const fx = await setup(t);
  if (!fx) return;
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'jd-link-test-'));
  const store = await Store.open(cache);
  t.after(() => {
    store.close();
    fs.rmSync(cache, { recursive: true, force: true });
  });
  await fx.load(template({ details }));
  t.mock.method(BrowserBridge.prototype, 'openProductTab', async () => {});
  t.mock.method(BrowserBridge.prototype, 'closeTab', async () => {});
  t.mock.method(BrowserBridge.prototype, 'eval', async (code) => fx.page.evaluate(code));
  const seen = [];
  t.mock.method(global, 'fetch', async (u, init) => {
    seen.push(u);
    if (u === gallery) {
      assert.equal(init.redirect, 'error');
      assert.equal(init.credentials, 'omit');
      return new Response(sheet, { headers: { 'Content-Type': 'text/css;charset=utf-8' } });
    }
    const pos = [hero, pic('first'), pic('second')].indexOf(u);
    assert.ok(pos >= 0, 'unexpected media ' + u);
    return new Response(Buffer.concat([fs.readFileSync('resources/icon.png'), Buffer.from([pos])]));
  });
  const result = await new LinkCollector().collect(
    { input: url, matchDownloads: false, useBrowser: true },
    store,
    path.join(cache, 'assets'),
    cache,
    {},
  );
  assert.equal(result.goodsId, slug);
  assert.equal(result.sourceSku, sku);
  assert.equal(result.price, '49.80');
  assert.equal(result.via, 'extension');
  assert.equal(result.main.length, 1);
  assert.equal(result.detail.length, 2);
  assert.equal(result.variants.length, 1);
  assert.equal(result.variants[0].sourceId, sku);
  assert.equal(result.variants[0].image.id, result.main[0].id);
  assert.deepEqual(seen, [gallery, hero, pic('first'), pic('second')]);
  assert.equal(result.jdGallery, undefined);
  assert.equal(store.all('assets').length, 3);
  const product = toTargetProduct(result, 'jd');
  assert.equal(product.skus[0].single, '49.80');
  assert.equal(product.skus[0].stock, '50');
  assert.equal(product.detail.length, 2);
  assert.ok(product.source.includes(sku));
});
test('资料清洗和合并保留实际 SKU，不允许数字商品编号冲突或同规格错配价格', () => {
  const raw = {
    title: '原商品',
    platform: 'jd',
    goodsId: slug,
    sourceSku: sku,
    price: '',
    main: [],
    detail: [],
    variants: [{ sourceId: sku, price: '', options: [{ name: '规格', value: '1.2kg*2' }] }],
  };
  const good = cleanItem(raw);
  assert.equal(good.sourceSku, sku);
  assert.throws(() => cleanItem({ ...raw, goodsId: '11122233' }), /编号/);
  assert.throws(() => mergeSourceItems(good, { ...good, sourceSku: '12233334' }), /编号/);
  assert.throws(
    () =>
      mergeSourceItems(good, {
        ...good,
        variants: [{ ...good.variants[0], sourceId: '4455667', price: '999' }],
      }),
    /编号|错配/,
  );
});

test('先出现 SKU 再出现标价时仍等待已选款售价，未取得其他款价格不重复请求', async (t) => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'jd-wait-'));
  const store = await Store.open(cache);
  t.after(() => {
    store.close();
    fs.rmSync(cache, { recursive: true, force: true });
  });
  let calls = 0;
  t.mock.method(BrowserBridge.prototype, 'openProductTab', async () => {});
  t.mock.method(BrowserBridge.prototype, 'closeTab', async () => {});
  t.mock.method(BrowserBridge.prototype, 'eval', async () => {
    const price = ++calls >= 4 ? '49.80' : '';
    return {
      url,
      data: {
        title: '商品原名',
        brand: '品牌',
        price,
        sourceSku: sku,
        main: [hero],
        detail: [pic('a')],
        warnings: [],
        variants: [
          { sourceId: sku, price, options: [{ name: '规格', value: '一件' }] },
          { sourceId: '99999999', price: '', options: [{ name: '规格', value: '两件' }] },
        ],
      },
    };
  });
  t.mock.method(global, 'fetch', async () => new Response(fs.readFileSync('resources/icon.png')));
  const result = await new LinkCollector().collect(
    { input: url, matchDownloads: false, useBrowser: true },
    store,
    path.join(cache, 'assets'),
    cache,
    {},
  );
  assert.equal(result.price, '49.80');
  assert.deepEqual(
    result.variants.map((v) => v.price),
    ['49.80', ''],
  );
  assert.ok(calls >= 4 && calls <= 5);
});

test('五平台导出扩展与桌面采集共用京东正文图口径和 SKU 编号', async (t) => {
  const fx = await setup(t);
  if (!fx) return;
  const { build } = await import('vite');
  const bundle = await build({
    configFile: false,
    logLevel: 'error',
    plugins: [
      {
        name: 'public-jd-collection-regression',
        resolveId(id) {
          if (id === 'jd-collect-entry') return path.resolve('jd-collect-entry.js');
        },
        load(id) {
          if (id === path.resolve('jd-collect-entry.js'))
            return `
    import {otherDetail} from './extensions/taobao-export/platforms';
    import {completeJdGallery} from './extensions/taobao-export/jd-gallery.mjs';
    window.collectForExport = async target=>{
      const item=otherDetail(document,target);
      if(item?.title)await completeJdGallery(document,item);
      return item;
    }`;
        },
      },
    ],
    build: {
      write: false,
      rollupOptions: {
        input: 'jd-collect-entry',
        output: { format: 'iife', inlineDynamicImports: true },
      },
    },
  });
  await fx.page.route(gallery, (r) =>
    r.fulfill({
      contentType: 'text/css',
      headers: { 'access-control-allow-origin': '*' },
      body: sheet,
    }),
  );
  await fx.load(template({ details }));
  await fx.page.addScriptTag({
    content: bundle.output.find((it) => it.type === 'chunk' && it.isEntry).code,
  });
  const result = await fx.page.evaluate(
    (key) => window.collectForExport({ id: key, platform: 'jd' }),
    slug,
  );
  assert.equal(result.sourceSku, sku);
  assert.equal(result.price, '49.80');
  assert.equal(result.variants[0].sourceId, sku);
  assert.deepEqual(result.detail, [pic('first'), pic('second')]);
  assert.equal(result.jdGallery, undefined);
});
