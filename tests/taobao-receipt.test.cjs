const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readTaobaoReceipt } = require('../dist-electron/electron/platforms/taobao-receipt');

function sample({ emptyReads = 0, single = false, onWait } = {}) {
  const base = 'https://item.upload.taobao.com';
  const clock = '2026-12-30 00:38:59';
  const input = {
    shop: '测试店',
    title: '测试小号',
    code: 'sample-02',
    brand: '巴哈',
    freight: '默认模板',
    price: 9999,
    stock: 0,
    main: 1,
    detail: [[750, 990, 1100]],
    skus: [{ name: '黄铜', price: 9999, stock: 0, image: true }],
    savedAt: Date.parse('2026-12-29T16:38:59.101Z'),
  };
  const pic = (id) => '//img.alicdn.com/' + id + '.jpg';
  const images = (id) => [{ src: 'https:' + pic(id) + '_200x200.jpg' }];
  const group = {
    components: [
      {
        picMeta: { width: 750, height: 990, size: 1100 },
        boxStyle: { 'background-image': pic('detail') },
      },
    ],
  };
  const values = {
    title: input.title,
    outerId: input.code,
    catProp: { 'p-20000': { text: '巴哈' } },
    startTime: { type: 2 },
    price: '9999.00',
    quantity: 0,
    tbExtractWay: { template: '333' },
    mainImagesGroup: { images: [{ url: pic('cover') }] },
    descRepublicOfSell: {
      descPageRenderParam: { catId: 123 },
      descPageCommitParam: { newItem: true, templateContent: JSON.stringify({ groups: [group] }) },
    },
    sku: [
      {
        props: [{ text: '黄铜' }],
        skuPrice: '9999.00',
        skuStock: 0,
        skuPicture: [{ url: pic('sku') }],
      },
    ],
  };
  const response = {
    components: {
      tbExtractWay: { props: { subItems: [{ dataSource: [{ value: '333', text: '默认模板' }] }] } },
    },
    models: { formValues: values },
  };
  const item = {
    id: 123456,
    name: input.title,
    lastModify: clock,
    loadUrl: '/sell/v2/draft.htm?dbDraftId=123456',
  };
  const calls = [];
  if (single) {
    input.skus = [];
    values.sku = [];
  }
  const context = {
    setTimeout: (fn) => {
      onWait?.(context);
      fn();
    },
    URL,
    AbortSignal,
    location: new URL(base + '/sell/v2/publish.htm?catId=123'),
    performance: { getEntriesByType: () => [{ name: base + '/sell/draftList.json?catId=123' }] },
    document: {
      body: { innerText: '商品发布\n测试店\n' },
      querySelectorAll: (s) =>
        s.includes('sku')
          ? single
            ? []
            : [{ querySelectorAll: () => images('sku') }]
          : images(s.includes('mainImages') ? 'cover' : 'detail'),
    },
    DOMParser: class {
      parseFromString() {
        return {
          scripts: [
            { textContent: 'window.Json = ' + JSON.stringify(response) + '; unexpectedCode()' },
          ],
        };
      }
    },
    fetch: async (url, opts) => {
      assert.equal(opts.method, 'GET');
      assert.equal(opts.redirect, 'error');
      assert.equal(url.origin, base);
      calls.push(url.pathname);
      return url.pathname.endsWith('draftList.json')
        ? Response.json({ success: true, list: emptyReads-- > 0 ? [] : [item] })
        : new Response('data');
    },
  };
  return {
    input,
    item,
    calls,
    values,
    run: () =>
      vm.runInNewContext('(' + readTaobaoReceipt + ')(' + JSON.stringify(input) + ')', context),
  };
}

test('千牛单款首次未出现在列表时只补读列表，出现后立即核对，不重复保存', async () => {
  const { run, calls } = sample({ emptyReads: 1, single: true });
  const receipt = await run();
  assert.equal(receipt?.id, '123456');
  assert.deepEqual(calls, ['/sell/draftList.json', '/sell/draftList.json', '/sell/v2/draft.htm']);
});

test('千牛草稿补读有次数上限，切店后不再读取', async () => {
  const never = sample({ emptyReads: 100 });
  assert.equal(await never.run(), null);
  assert.equal(never.calls.length, 4);
  assert.ok(never.calls.every((p) => p === '/sell/draftList.json'));
  const changed = sample({
    emptyReads: 1,
    onWait: (context) => {
      context.document.body.innerText = '商品发布\n另一家店';
    },
  });
  assert.equal(await changed.run(), null);
  assert.deepEqual(changed.calls, ['/sell/draftList.json']);
});

test('仅从当前店铺和类目的草稿列表读回同一次保存，核对编码、SKU 和图片，不执行页面代码', async () => {
  const { run, calls } = sample();
  const receipt = await run();
  assert.equal(receipt.id, '123456');
  assert.deepEqual(calls, ['/sell/draftList.json', '/sell/v2/draft.htm']);
});
test('同名旧草稿、跨站链接、编号不一致不能触发详情请求', async () => {
  for (const patch of [
    { lastModify: '2026-12-29 20:36:10' },
    { loadUrl: 'https://elsewhere.invalid/sell/v2/draft.htm?dbDraftId=123456' },
    { loadUrl: '/sell/v2/draft.htm?dbDraftId=333333' },
    { loadUrl: '/sell/draftOp/delete.json?dbDraftId=123456' },
  ]) {
    const { item, run, calls } = sample();
    Object.assign(item, patch);
    assert.equal(await run(), null);
    assert.deepEqual(calls, ['/sell/draftList.json']);
  }
});
test('错店、错码、库存缺失、错误上架选项、缺规格图或详情图不一致都不产生核验成功记录', async () => {
  for (const mutate of [
    (x) => (x.input.shop = '其他店'),
    (x) => (x.values.outerId = 'old'),
    (x) => (x.values.sku[0].skuStock = null),
    (x) => (x.values.startTime.type = 0),
    (x) => (x.values.sku[0].skuPicture = []),
    (x) => x.input.detail[0][2]++,
    (x) => (x.values.tbExtractWay.template = 'other'),
  ]) {
    const x = sample();
    mutate(x);
    assert.equal(await x.run(), null);
  }
});

test('原稿编号或类目与已记录的锚点不符、不唯一或只出现同名旧稿，都拒绝当作新回执', async () => {
  for (const patch of [{ goodsId: '654321' }, { category: '10011' }]) {
    const item = sample();
    Object.assign(item.input, patch);
    assert.equal(await item.run(), null);
  }
  const older = sample({
    onWait: () => {
      older.item.lastModify = '2026-12-30 00:38:59';
    },
  });
  older.input.retryOlder = true;
  older.item.lastModify = '2026-12-20 00:00:00';
  assert.equal((await older.run())?.id, '123456');
  assert.equal(older.calls.length, 3);
});
test('允许留空的品牌必须实际为空，品牌库没命中时不能接受后台随机值', async () => {
  const item = sample();
  Object.assign(item.input, { brand: '', emptyBrand: true });
  assert.equal(await item.run(), null);
  item.values.catProp = {};
  assert.equal((await item.run()).id, '123456');
});

test('草稿的普通属性也要读回匹配，不能用保存提示替代新规则的验证', async () => {
  const x = sample();
  x.input.attributes = [{ id: 'p-123', value: '棉' }];
  assert.equal(await x.run(), null);
  x.values.catProp['p-123'] = { text: '真丝' };
  assert.equal(await x.run(), null);
  x.values.catProp['p-123'] = { text: '棉' };
  assert.equal((await x.run()).id, '123456');
});
