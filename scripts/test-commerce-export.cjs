const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { readDtsRows, readDtsWorkbook } = require('../dist-electron/src/link-data');
const cat = JSON.parse(fs.readFileSync('outputs/taobao-export/categories.json', 'utf8'));
const manifest = JSON.parse(fs.readFileSync('outputs/taobao-export/manifest.json', 'utf8'));
const sampleDir = process.env.TEST_EXPORT_DIR;
if (sampleDir) fs.mkdirSync(sampleDir, { recursive: true });
// 所有页面和图片均由 Playwright 在本机返回，不向平台发送样例编号。
const platforms = [
  [
    'taobao',
    'https://s.taobao.com/search?q=flute',
    'https://item.taobao.com/item.htm?id=1077793180045',
    'img.alicdn.com',
    '1077793180045',
  ],
  [
    'tmall',
    'https://list.tmall.com/search_product.htm?q=flute',
    'https://detail.tmall.com/item.htm?id=1077793180045',
    'img.alicdn.com',
    '1077793180045',
  ],
  [
    'jd',
    'https://search.jd.com/Search?keyword=flute',
    'https://item.jd.com/100123456789.html',
    'img12.360buyimg.com',
    '100123456789',
  ],
  [
    'pdd',
    'https://mobile.yangkeduo.com/search_result.html?search_key=flute',
    'https://mobile.yangkeduo.com/goods.html?goods_id=820806307474',
    'img.pddpic.com',
    '820806307474',
  ],
  [
    'douyin',
    'https://www.douyin.com/mall/search/abc',
    'https://haohuo.jinritemai.com/ecommerce/trade/detail/index.html?id=9876543210987654321',
    'p3-aio.ecombdimg.com',
    '9876543210987654321',
  ],
];
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.SHELL_BIN, headless: true });
  try {
    for (const [platform, list, url, host, id] of platforms) {
      const p = await browser.newPage();
      const err = [];
      p.on('pageerror', (e) => err.push(e.message));
      p.setDefaultTimeout(4000);
      await p.route('**/*', (route) =>
        route.request().resourceType() === 'document'
          ? route.fulfill({
              contentType: 'text/html;charset=utf-8',
              body: '<html><title>测试长笛</title><body></body></html>',
            })
          : route.fulfill({
              contentType: 'image/svg+xml',
              body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
            }),
      );
      const setup = async (detail) => {
        const visit = detail ? url : list;
        const files = manifest.content_scripts
          .filter((entry) =>
            entry.matches.some((pattern) => visit.startsWith(pattern.slice(0, -1))),
          )
          .flatMap((entry) => entry.js);
        assert.ok(files.includes(detail ? 'detail.js' : 'search.js'), visit);
        await p.goto(visit);
        await p.evaluate(
          ({ platform, id, host, url, detail, cat }) => {
            const picture = 'https://' + host + '/';
            const variants = ['01', '02'].map((n, i) => ({
              skuId: '110' + n,
              sku_id: '110' + n,
              priceText: i ? '299.50' : '199.25',
              stock_num: i,
              quantity: i,
              thumbUrl: picture + 'sku-' + n + '.jpg',
              image: picture + 'sku-' + n + '.jpg',
              Color: i ? '金' : '银',
              specs: [{ specKey: '颜色', specValue: i ? '金' : '银' }],
            }));
            const item = {
              goodsId: id,
              product_id: id,
              skuid: id,
              title: '【模拟数据】测试长笛',
              goodsName: '【模拟数据】测试长笛',
              images: [picture + 'main.jpg'],
              detail_images: [picture + 'detail.jpg'],
              categoryId: '50017445',
              categoryName: '测试类目',
              sku_list: variants,
              priceText: '199',
            };
            if (detail) {
              document.body.innerHTML =
                '<h1>测试长笛</h1><div class="gallery"><img src="' +
                picture +
                'main.jpg"></div><div class="detailContent"><img src="' +
                picture +
                'detail.jpg"></div>';
              if (platform === 'pdd') {
                const skus = variants.map((v) => ({
                  skuId: v.skuId,
                  specs: v.specs,
                  groupPrice: Number(v.priceText) * 100,
                  thumbUrl: v.thumbUrl,
                  quantity: v.quantity,
                }));
                window.rawData = {
                  store: { initDataObj: { goods: { ...item, sku_list: undefined, skus } } },
                };
              }
              if (platform === 'douyin') {
                const values = variants
                  .map((v) => ({ id: v.skuId, name: v.Color, image: { url_list: [v.image] } }))
                  .reverse();
                const sku_list = variants.map((v) => ({
                  sku_id: v.skuId,
                  spec_ids: [v.skuId],
                  discount_price: Number(v.priceText) * 100,
                  stock_num: v.stock_num,
                }));
                window._ROUTER_DATA = {
                  loaderData: {
                    p: { product_info: { ...item, specs: [{ name: '颜色', values }], sku_list } },
                  },
                };
              }
              if (platform === 'jd')
                window.pageConfig = { product: { ...item, colorSize: variants } };
              if (['taobao', 'tmall'].includes(platform)) {
                const raw = {
                  item: { ...item, itemId: id, images: [picture + 'vertical.jpg'] },
                  componentsVO: { headImageVO: { images: [{ url: picture + 'main.jpg' }] } },
                  skuBase: {
                    props: [
                      {
                        name: '颜色',
                        pid: '1',
                        values: variants
                          .map((v, i) => ({
                            vid: String(i + 1),
                            name: v.Color,
                            image: v.image,
                          }))
                          .reverse(),
                      },
                    ],
                    skus: variants.map((v, i) => ({ skuId: v.skuId, propPath: '1:' + (i + 1) })),
                  },
                  skuCore: {
                    sku2info: Object.fromEntries(
                      [...variants]
                        .reverse()
                        .map((v) => [
                          v.skuId,
                          { price: { priceText: v.priceText }, quantity: v.quantity },
                        ]),
                    ),
                  },
                };
                window.__ICE_APP_CONTEXT__ = { loaderData: { home: { data: { res: raw } } } };
                const script = document.createElement('script');
                script.type = 'application/json';
                script.textContent = JSON.stringify(raw);
                document.head.append(script);
              }
            } else {
              document.body.innerHTML =
                '<a href="' +
                url +
                '" data-category-id="50017445" data-category-name="测试类目"><img src="' +
                picture +
                'main.jpg" alt="测试长笛"><b class="title">测试长笛</b><span class="price">¥199</span></a>';
              document.querySelector('a').__reactFiber$test = {
                memoizedProps: {
                  data: {
                    item_id: id,
                    categoryp: '50017300 50530002 50538001 50017445',
                    leafCategory: '50017445',
                  },
                },
              };
            }
            window.chrome = {
              runtime: {
                onMessage: {
                  addListener(fn) {
                    window.onExport = fn;
                  },
                },
                sendMessage: async ({ type }) => (type === 'category-catalog' ? cat : {}),
              },
            };
          },
          {
            platform,
            id,
            host,
            url,
            detail,
            cat: ['taobao', 'tmall'].includes(platform) ? cat : {},
          },
        );
        for (const f of files) await p.addScriptTag({ path: 'outputs/taobao-export/' + f });
        assert.deepEqual(err, []);
        const dp = p.waitForEvent('download');
        const status = await p.evaluate(
          () =>
            new Promise((resolve) => {
              if (!window.onExport({ type: 'export-current' }, {}, resolve))
                resolve({ missing: true });
            }),
        );
        if (!status?.count) console.log(platform, detail, status);
        const file = await dp;
        const bytes = fs.readFileSync(await file.path());
        const rows = await readDtsRows(bytes),
          records = await readDtsWorkbook(bytes);
        assert.equal(records.length, 1);
        assert.equal(records[0].goodsId, id);
        assert.equal(records[0].platform, platform);
        assert.equal(rows[0]['商品链接'], url);
        assert.equal(rows[0]['类目ID'], '50017445');
        assert.equal(rows[0]['主图位置1'], 'https://' + host + '/main.jpg');
        if (detail) {
          assert.equal(rows[0]['商品详情图'], 'https://' + host + '/detail.jpg');
          assert.equal(rows.length, 2);
          if (['taobao', 'tmall'].includes(platform))
            assert.equal(rows[0].主图来源, '详情页主轮播');
          for (const [i, row] of rows.entries()) {
            assert.equal(row['SKU规格图'], 'https://' + host + '/sku-0' + (i + 1) + '.jpg');
            assert.equal(row['SKU价格'], i ? '299.50' : '199.25');
            assert.equal(row['SKU库存'], String(i));
            assert.equal(row['规格1'], i ? '金' : '银');
            assert.equal(row['SKU编码'], '1100' + (i + 1));
          }
          if (sampleDir && ['pdd', 'douyin'].includes(platform))
            fs.writeFileSync(
              path.join(
                sampleDir,
                (platform === 'pdd' ? '拼多多' : '抖音') + '_本地模拟_非真实商品.xlsx',
              ),
              bytes,
            );
        } else {
          assert.equal(rows[0]['SKU规格图'], '');
          assert.match(rows[0]['核对提示'], /未读取详情/);
        }
        assert.deepEqual(err, []);
        console.log('PASS', platform, detail ? 'detail' : 'list', status, rows.length);
      };
      try {
        await setup(false);
        await setup(true);
      } catch (e) {
        console.error(platform, e);
        process.exitCode = 1;
      } finally {
        await p.close();
      }
    }
  } finally {
    await browser.close();
  }
})();
