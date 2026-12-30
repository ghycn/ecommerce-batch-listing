const test = require('node:test'),
  assert = require('node:assert/strict');
const { newProduct, problems } = require('../dist-electron/src/domain');
const { productList } = require('../dist-electron/src/product-list');
function product(id) {
  return {
    ...newProduct('CODE-' + id, 'Product ' + id),
    id,
    category: '卫浴>泡脚桶',
    reference: '69.9',
    shipping: '48小时发货及揽收',
    skus: [{ spec: '默认规格', group: '39.9', single: '49.9', stock: '10' }],
    main: ['main.png'],
    images: {
      'main.png': {
        id: 'a'.repeat(64),
        name: 'main.png',
        url: '',
        width: 800,
        height: 800,
        bytes: 1,
      },
    },
  };
}
test('pagination, filters and selection retain hidden ready products and exclude incomplete ones', () => {
  const products = Array.from({ length: 42 }, (_, i) => product(String(i)));
  const incomplete = { ...product('missing'), title: '' };
  products.push(incomplete);
  assert.deepEqual(problems(products[0]), []);
  const selected = new Set(['0', '41', 'missing', 'removed']);
  const second = productList(products, '', 'all', 1, selected);
  assert.equal(second.rows.length, 3);
  assert.equal(second.readyRows.length, 2);
  assert.equal(second.readyCount, 42);
  assert.deepEqual(
    second.chosen.map((p) => p.id),
    ['0', '41'],
  );
  assert.equal(productList(products, ' code-41 ', 'ready', 99, selected).currentPage, 0);
  assert.equal(productList(products, ' code-41 ', 'ready', 99, selected).rows[0].id, '41');
  assert.deepEqual(
    productList(products, '', 'incomplete', 0, selected).rows.map((p) => p.id),
    ['missing'],
  );
  const empty = productList(products, 'not found', 'all', 0, selected);
  assert.equal(empty.pageCount, 1);
  assert.equal(empty.rows.length, 0);
  assert.deepEqual([...selected], ['0', '41', 'missing', 'removed']);
});

test('淘宝资料与拼多多资料都可执行；本机完整性与平台开放分别判断', () => {
  const pdd = product('pdd'),
    taobao = { ...product('taobao'), templateFormat: '淘宝运营模板 v4' };
  assert.deepEqual(problems(taobao), []);
  const before = JSON.stringify(taobao);
  const view = productList([pdd, taobao], '', 'all', 0, new Set([pdd.id, taobao.id]));
  assert.equal(view.rows.length, 2);
  assert.equal(view.readyCount, 2, '本机资料完整与平台是否开放分别判断');
  // 淘宝已开放：两种资料都可勾选执行
  assert.deepEqual(
    view.readyRows.map((one) => one.id),
    [pdd.id, taobao.id],
  );
  assert.deepEqual(
    view.chosen.map((one) => one.id),
    [pdd.id, taobao.id],
  );
  assert.equal(JSON.stringify(taobao), before);
});

test('切分页、搜索、勾选商品共用一次规格校验，绑定店铺不同平台的商品不会被全选', (t) => {
  const { indexProducts, listProducts } = require('../dist-electron/src/product-list');
  const domain = require('../dist-electron/src/domain');
  const spy = t.mock.method(domain, 'problems');
  const wrong = { ...product('other'), source: '链接采集 · 淘宝', shopId: 'tb' };
  const valid = product('first');
  const prepared = indexProducts([valid, wrong], false, [
    { id: 'tb', name: '测试商家', platform: 'taobao' },
  ]);
  const selection = new Set(['other', 'first']);
  for (let n = 0; n < 20; n++) {
    const view = listProducts(prepared, n % 2 ? 'Product' : '', 'all', 0, selection);
    assert.deepEqual(
      view.chosen.map((p) => p.id),
      ['first'],
    );
    assert.deepEqual(
      view.readyRows.map((p) => p.id),
      ['first'],
    );
    assert.equal(view.readyCount, 1);
  }
  assert.equal(spy.mock.callCount(), 2);
  assert.match(prepared.details.get('other').issues.join(''), /平台不同/);
});
test('商品行读取最近任务不反复扫描历史，跳过已清理记录、异平台和无店名数据', () => {
  const { latestProductTasks } = require('../dist-electron/src/product-list');
  const a = product('X');
  const row = (date, patch = {}) => ({
    shopName: '商家' + date,
    time: '2026-12-' + date + 'T10:15:00Z',
    platform: 'pdd',
    productSnapshot: a,
    code: a.code,
    ...patch,
  });
  const tasks = [
    row('28', { platform: 'jd' }),
    row('18', { code: 'old-code' }),
    row('25', { clearedAt: 'old' }),
    row('19', { productSnapshot: { id: 'old-id' } }),
    row('26', { shopName: '' }),
    row('13'),
    row('14', { time: 'bad' }),
  ];
  const before = JSON.stringify(tasks);
  const find = latestProductTasks(tasks);
  assert.equal(find(a, 'pdd').shopName, '商家19');
  assert.equal(find({ ...a, code: 'edited' }, 'pdd').shopName, '商家18');
  assert.equal(find(a, 'jd').shopName, '商家28');
  assert.equal(find(a, 'taobao'), undefined);
  assert.equal(find(product('Y'), 'pdd'), undefined);
  assert.equal(JSON.stringify(tasks), before);
});
