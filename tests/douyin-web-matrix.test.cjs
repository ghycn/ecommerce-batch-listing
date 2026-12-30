const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const funcs = () => require('../dist-electron/electron/platforms/douyin-web-matrix');
const pic = (k) => 'https://p3-aio.ecombdimg.com/obj/ecom-shop-material/' + k + '.jpg';
const source = () =>
  ['红', '蓝'].flatMap((color, i) =>
    ['红', '大'].map((size, j) => ({
      spec: color + '/' + size,
      options: [
        { name: '颜色', value: color },
        { name: '款式', value: size },
      ],
      stock: String(i + j),
      single: String(39 + i + j),
      image: i ? 'blue' : 'red',
      code: color + size,
    })),
  );
function plan() {
  const skus = source();
  const r = funcs().douyinMatrix(skus, '款式', 2, { red: pic('red'), blue: pic('blue') });
  const rows = skus.map((s, i) => ({
    price: s.single,
    stock_info: { stock_num: +s.stock },
    code: s.code,
    spec_detail_ids: r.ids[i],
  }));
  return { spec: r.spec, rows };
}
test('支持双维矩阵和两个维度内同名选项，站点重排编号后仍按维度、值和图片挂到对应 SKU', () => {
  const { spec, rows } = plan();
  assert.deepEqual(
    spec.map((d) => d.spec_values.length),
    [2, 2],
  );
  const current = structuredClone(spec);
  for (const [i, d] of current.entries())
    for (const [j, v] of d.spec_values.entries()) v.id = 'v' + i + j;
  current.reverse();
  const after = funcs().remapDouyinMatrix(spec, rows, current);
  assert.deepEqual(
    after.map((r) => r.spec_detail_ids),
    [
      ['v10', 'v00'],
      ['v11', 'v00'],
      ['v10', 'v01'],
      ['v11', 'v01'],
    ],
  );
  assert.equal(after[0].stock_info.stock_num, 0);
  assert.equal(current[1].spec_values[1].img_url, pic('blue'));
  assert.equal(current[0].spec_values[0].img_url, undefined);
});
test('不存在的规格组合、维度被限、图片冲突和跨款错图均不建稿', () => {
  const { douyinMatrix, remapDouyinMatrix } = funcs();
  const run = (s, limit = 2) =>
    douyinMatrix(s, '款式', limit, { red: pic('red'), blue: pic('blue') });
  assert.throws(() => run(source().slice(1)), /组合/);
  assert.throws(() => run(source(), 1), /维度/);
  const bad = source();
  bad[1].image = 'blue';
  assert.throws(() => run(bad), /图/);
  const { spec, rows } = plan();
  const edited = structuredClone(spec);
  edited[0].spec_values[0].img_url = pic('blue');
  assert.throws(() => remapDouyinMatrix(spec, rows, edited), /图/);
  edited[0].spec_values[0].img_url = pic('red');
  edited[0].spec_values[0].name = '蓝';
  assert.throws(() => remapDouyinMatrix(spec, rows, edited), /规格/);
});
test('抖店网页只接受唯一草稿按钮，按维度逐款核对价格、0 库存、图片顺序、下架状态、编号与身份', () => {
  const { verifyDouyinClassic, classicDraftAction, remapDouyinMatrix } = funcs();
  const p = {
    ...plan(),
    title: '纯棉上衣',
    shopId: '231',
    leaf: '55',
    freight: '89',
    main: [pic(1), pic(2)],
    detail: [pic(3), pic(4)],
    props: { 333: [{ value_id: '1', value_name: '纯棉' }] },
  };
  const valid = {
    title: p.title,
    pic: p.main.map((url) => ({ url })),
    description: p.detail.map((s) => '<img src="' + s + '?sign=test">').join(''),
    start_sale_type: '1',
    goods_category: { category_leaf_id: '55' },
    freight_id: '89',
    category_properties: p.props,
    spec_detail: p.spec,
    sku_detail: p.rows,
  };
  const verify = (state) => verifyDouyinClassic(state, p, remapDouyinMatrix);
  assert.equal(verify(valid), '');
  const next = structuredClone(valid);
  next.sku_detail.reverse();
  assert.equal(verify(next), '');
  for (const mutate of [
    (v) => (v.sku_detail[0].price = '9'),
    (v) => (v.sku_detail[0].stock_info.stock_num = null),
    (v) => (v.sku_detail[0].stock_info.stock_num = 1),
    (v) => (v.sku_detail[0].spec_detail_ids = v.sku_detail[1].spec_detail_ids),
    (v) => v.pic.reverse(),
    (v) => (v.description = '<img src="' + pic(4) + '">'),
    (v) => (v.start_sale_type = '0'),
    (v) => (v.goods_category.category_leaf_id = 3),
    (v) => (v.freight_id = '4'),
    (v) => (v.title = '另一款'),
    (v) => (v.category_properties['333'][0].value_name = '假数据'),
    (v) => (v.spec_detail[0].spec_values[0].img_url = pic('other')),
  ]) {
    const changed = structuredClone(valid);
    mutate(changed);
    assert(verify(changed), String(mutate));
  }
  const clicks = [];
  const btn = (label) => ({
    innerText: label,
    type: 'button',
    getClientRects: () => [1],
    closest: () => null,
    click: () => clicks.push(label),
  });
  let nodes = ['发布商品', '保存草稿'].map(btn);
  const page = {
    location: new URL('https://fxg.jinritemai.com/ffa/g/create'),
    getComputedStyle: () => ({ visibility: 'visible' }),
    document: { querySelectorAll: () => nodes },
    URL,
    p,
    valid,
    ps: { shopId: '231' },
  };
  const run = (click) =>
    vm.runInNewContext(
      '(' +
        classicDraftAction +
        ')(ps,valid,p,' +
        click +
        ',(' +
        verifyDouyinClassic +
        '),(' +
        remapDouyinMatrix +
        '))',
      page,
    );
  assert.equal(run(false), '');
  nodes.push(btn('保存草稿'));
  assert(run(true));
  nodes.pop();
  page.ps.shopId = '9';
  assert(run(true));
  page.ps.shopId = '231';
  page.valid.is_edit = true;
  assert(run(true));
  delete page.valid.is_edit;
  assert.equal(run(true), '');
  assert(run(true));
  assert.deepEqual(clicks, ['保存草稿']);
});
