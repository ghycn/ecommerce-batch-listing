const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildMaterialProps,
  verifyMaterialForm,
  materialAction,
} = require('../dist-electron/electron/platforms/douyin-material-draft');
const brand = { value_name: 'BACH/巴哈', value_id: '19' };
const schema = {
  model: {
    category_properties: {
      items: [
        { id: 'brand', label: '品牌', required: true, options: [{ value: '1', label: '其他' }] },
        {
          id: 'user',
          label: '适用人群',
          required: true,
          options: [{ value: '55', label: '学生' }],
        },
        { id: 'colour', label: '颜色', options: [{ label: '红色', value: '7' }] },
      ],
    },
  },
};
test('抖店新版表单只认可目标类目已选品牌和已核对资料，不接受错牌或缺失编号', () => {
  const args = [schema, 'BACH', { 适用人群: '学生' }];
  const props = buildMaterialProps(...args, {
    brand: [brand],
    colour: [{ value_id: '7', value_name: '红色' }],
  });
  assert.equal(props.brand[0].value_id, '19');
  assert.equal(props.user[0].value_id, '55');
  assert.equal(props.colour, undefined);
  assert.throws(
    () => buildMaterialProps(...args, { brand: [{ ...brand, value_name: 'BACHX' }] }),
    /品牌/,
  );
  assert.throws(
    () => buildMaterialProps(...args, { brand: [{ ...brand, value_id: '0' }] }),
    /品牌/,
  );
  assert.throws(() => buildMaterialProps(schema, 'BACH', {}, { brand: [brand] }), /适用人群/);
  assert.throws(
    () => buildMaterialProps(schema, 'BACH', { 适用人群: '其他人群' }, { brand: [brand] }),
    /适用人群/,
  );
});
const url = (n) =>
  'https://p3-aio.ecombdimg.com/obj/ecom-shop-material/jpeg_m_' +
  n.repeat(32) +
  '_sx_100_www800-800';
const expected = {
  title: '小号',
  shopId: '11',
  leaf: '22',
  freight: '0',
  dimension: '款式',
  props: { brand: [brand] },
  main: ['a'.repeat(32)],
  detail: ['b'.repeat(32), 'c'.repeat(32)],
  skus: [{ name: '黄铜', price: '9999', stock: 0, code: 'sku', image: 'd'.repeat(32) }],
};
const form = () => ({
  title: expected.title,
  goods_category: { category_leaf_id: 22 },
  category_properties: expected.props,
  start_sale_type: '1',
  freight_id: '0',
  pic: [{ url: url('a') }],
  description: '<img src="' + url('b') + '"><img src="' + url('c') + '">',
  spec_detail: [{ name: '款式', spec_values: [{ name: '黄铜', id: '1', img_url: url('d') }] }],
  sku_detail: [
    { spec_detail_ids: ['1'], price: '9999', stock_info: { stock_num: 0 }, code: 'sku' },
  ],
});
test('抖店校验价格、零库存、图片和顺序、品牌、类目及下架状态', () => {
  assert.equal(verifyMaterialForm(form(), expected), '');
  for (const change of [
    (x) => (x.start_sale_type = '0'),
    (x) => (x.freight_id = '1'),
    (x) => (x.sku_detail[0].stock_info.stock_num = 1),
    (x) => (x.sku_detail[0].price = '1'),
    (x) => (x.sku_detail[0].code = '其他'),
    (x) => (x.sku_detail[0].spec_detail_ids = ['2']),
    (x) => (x.spec_detail[0].spec_values[0].img_url = url('a')),
    (x) => (x.description = '<img src="' + url('c') + '"><img src="' + url('b') + '">'),
    (x) => (x.goods_category.category_leaf_id = 44),
    (x) => (x.category_properties = {}),
    (x) => (x.pic = []),
  ]) {
    const f = form();
    change(f);
    assert.ok(verifyMaterialForm(f, expected));
  }
});
test('新建页只点一次明确保存草稿，提交发布、错店和已有商品均禁止', () => {
  const vm = require('node:vm');
  const clicks = [];
  const button = (name) => ({
    type: 'button',
    innerText: name,
    closest: () => null,
    getClientRects: () => [{}],
    click: () => clicks.push(name),
  });
  const buttons = [button('发布商品')];
  const document = { querySelectorAll: () => buttons };
  const ps = { shopId: '11' };
  const values = form();
  const run = (click) =>
    vm.runInNewContext(
      '(' + materialAction.toString() + ')(ps,values,expected,click,verifyMaterialForm)',
      {
        ps,
        values,
        expected,
        click,
        verifyMaterialForm,
        document,
        location: { origin: 'https://fxg.jinritemai.com', pathname: '/ffa/g/create', search: '' },
        getComputedStyle: () => ({ visibility: 'visible' }),
      },
    );
  assert.ok(run(true));
  buttons.push(button('保存草稿'));
  ps.shopId = '22';
  assert.ok(run(true));
  ps.shopId = '11';
  values.product_id = '123';
  assert.ok(run(true));
  delete values.product_id;
  assert.equal(run(false), '');
  assert.deepEqual(clicks, []);
  assert.equal(run(true), '');
  assert.ok(run(true));
  assert.deepEqual(clicks, ['保存草稿']);
});

test('抖店网页按新版材料流程上传一次，写入三种图片并只点保存草稿', async (t) => {
  const { chromium } = require('playwright'),
    fs = require('node:fs'),
    path = require('node:path'),
    os = require('node:os'),
    crypto = require('node:crypto');
  const { runMaterialDraft } = require('../dist-electron/electron/platforms/douyin-material-draft');
  const { BrowserBridge } = require('../dist-electron/electron/browser-bridge');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-test-dy-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const browser = await chromium
    .launch()
    .catch(() => chromium.launch({ channel: 'chrome' }).catch(() => null));
  if (!browser) return t.skip('需要本地 Chromium');
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(2000);
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `
  <div id="root">
   <input placeholder="请输入15-60个字符" oninput="set('title',this.value)">
   <div class="styles_mainImg__xyz"><input type=file accept="image/*" multiple></div>
   <div class="styles_materialFormItem__x"><input type=file accept=".png,.jpg,.jpeg" multiple></div>
   <button data-e2e-dom-observer="next_step_button" onclick="document.querySelector('main').hidden=false;this.remove()">确认信息，继续生成</button>
   <main hidden>
     <label class="ecom-g-radio-wrapper"><input type=radio value="1" onchange="set('start_sale_type','1')">下架</label>
     <button onclick="window.counts.publish++">发布商品</button>
     <section id="spec"><button onclick="editDim()">添加规格类型（0/3）</button></section>
     <table><tbody><tr><td><input placeholder="请输入库存"></td></tr></tbody></table>
     <button type="button" onclick="window.counts.saved++;set('product_id','1234567890123456789');document.querySelector('aside').hidden=false">保存草稿</button>
     <aside hidden role="dialog">保存成功，请去草稿箱查看</aside>
   </main>
  </div>`,
    }),
  );
  const images = {};
  for (const ref of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
    const buf = Buffer.from(ref),
      id = crypto.createHash('sha256').update(buf).digest('hex');
    fs.writeFileSync(path.join(dir, 'assets', id), buf);
    images[ref] = { id, format: 'jpg', width: 800, height: 800 };
  }
  const product = {
    title: '测试乐器小号降B调专业初学者三款',
    brand: 'BACH',
    main: ['a', 'b', 'c'],
    detail: ['d', 'e'],
    images,
    skus: ['黄铜', '镀银'].map((value, i) => ({
      options: [{ name: '款式', value }],
      image: i ? 'g' : 'f',
      single: '9999',
      stock: '0',
      code: 'code' + i,
    })),
  };
  const task = { webDraftOnly: true, productSnapshot: product, shopId: 'shop', platform: 'douyin' };
  const bridge = {
    eval: (code) => page.evaluate(code),
    wait: (check, ms, msg) =>
      BrowserBridge.prototype.wait.call(bridge, check, Math.min(ms, 1700), msg),
    async navigate(url) {
      await page.goto(url);
      await page.evaluate(() => {
        window.counts = { saved: 0, publish: 0, uploads: [] };
        const ch = {};
        window.set = (key, value) =>
          (ch[key] = {
            value,
            setValue(v) {
              this.value = v;
            },
          });
        for (const [k, v] of Object.entries({
          title: '',
          pic: [],
          description: '',
          goods_category: { category_leaf_id: 22 },
          category_properties: { brand: [{ value_name: 'BACH/巴哈', value_id: '19' }] },
          start_sale_type: '0',
          freight_id: '0',
          spec_detail: [],
          sku_detail: [],
        }))
          set(k, v);
        document.getElementById('root').__reactFiber$test = {
          memoizedProps: { publishStore: { shopId: '11', schemaForm: { children: ch } } },
        };
        window.ch = ch;
        window.editDim = () => {
          const section = document.getElementById('spec');
          section.innerHTML =
            '<div attr-field-id="spec_detail_0_name"><div class="ecom-g-select-selector"><input role=combobox></div></div><div class="auto-dropdown-id-spec_detail_0_name"><a>创建类型</a><input placeholder="请输入规格类型"><span data-kora="确认">确认</span></div>';
          section.querySelector('span').onclick = () => {
            const dim = { name: section.querySelector('[placeholder]').value, spec_values: [] };
            ch.spec_detail.value = [dim];
            section.replaceChildren();
            document.querySelector('tbody').replaceChildren();
            const add = () => {
              const el = document.createElement('div');
              el.className = 'style_skuValue__x';
              el.innerHTML = '<input placeholder="请输入款式"><input type=file accept="image/*">';
              section.appendChild(el);
              el.querySelector('input').oninput = (event) => {
                const name = event.target.value,
                  id = String(dim.spec_values.length + 1);
                dim.spec_values.push({ id, name });
                const sku = { stock_info: {}, spec_detail_ids: [id] };
                ch.sku_detail.value.push(sku);
                const row = document.createElement('tr');
                row.innerHTML =
                  '<td>' +
                  name +
                  '</td><td><input placeholder="请输入"></td><td><input placeholder="请输入库存"></td><td><input placeholder="请输入erp编码"></td>';
                const [price, stock, code] = row.querySelectorAll('input');
                price.oninput = () => (sku.price = price.value);
                stock.oninput = () => (sku.stock_info.stock_num = Number(stock.value));
                code.oninput = () => (sku.code = code.value);
                document.querySelector('tbody').appendChild(row);
                add();
              };
            };
            add();
          };
        };
      });
    },
    async fill(sel, v) {
      await page.fill(sel, v);
      await page.locator(sel).blur();
    },
    async uploadMany(selector, files) {
      await page.evaluate(
        ({ selector, keys }) => {
          const input = document.querySelector(selector);
          if (!input) throw Error('缺少图片输入框');
          window.counts.uploads.push(keys.length);
          const urls = keys.map(
            (k) => 'https://p3-aio.ecombdimg.com/obj/ecom-shop-material/jpeg_m_' + k + '_sx_1024',
          );
          if (selector.includes('mainImg')) ch.pic.value = urls.map((url) => ({ url }));
          else if (selector.includes('materialFormItem')) {
            ch.description.value = urls.map((u) => '<img src="' + u + '">').join('');
            input.parentElement.insertAdjacentHTML(
              'beforeend',
              urls.map(() => '<i class="materialImagePreview"><img></i>').join(''),
            );
          } else
            ch.spec_detail.value[0].spec_values.find(
              (o) => o.name === input.parentElement.querySelector('input').value,
            ).img_url = urls[0];
        },
        {
          selector,
          keys: files.map((f) =>
            crypto.createHash('md5').update(fs.readFileSync(f.path)).digest('hex'),
          ),
        },
      );
    },
  };
  const context = {
    patch(o) {
      Object.assign(task, o);
    },
    step: async (_, fn) => fn(),
    guard() {},
  };
  const opts = {
    bridge,
    task,
    context,
    directory: dir,
    schema,
    attributes: { 适用人群: '学生' },
    shop: { platform: 'douyin', id: 'shop', douyinShopId: '11' },
    leaf: '22',
    checkIdentity: async () => {},
  };
  assert.equal(await runMaterialDraft(opts), '1234567890123456789');
  assert.deepEqual(await page.evaluate(() => window.counts), {
    saved: 1,
    publish: 0,
    uploads: [3, 2, 1, 1],
  });
  assert.ok(task.saveAttemptedAt);
  await assert.rejects(runMaterialDraft(opts), /禁止重复/);
  assert.equal(task.apiDraft.douyinMaterial.skus[0].stock, 0);
});
