const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Readable } = require('node:stream');
const { Store } = require('../dist-electron/electron/store');
const { createDevApi } = require('../scripts/dev-web-api.cjs');
const mats = () => require('../dist-electron/src/materials');
const root = 'http://127.0.0.1:5179';
const fixture = async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-material-'));
  const store = await Store.open(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const handler = createDevApi({ store, origin: root, assets: path.join(dir, 'assets') });
  const send = async (url, body, name = '主图.jpg', headers = {}) => {
    const input = Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))]);
    input.method = 'POST';
    input.url = '/__goods/' + url;
    input.headers = {
      host: '127.0.0.1:5179',
      origin: root,
      'sec-fetch-site': 'same-origin',
      'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json',
      'x-file-name': encodeURIComponent(name),
      ...headers,
    };
    const response = {
      statusCode: 200,
      setHeader() {},
      end(b) {
        this.body = Buffer.isBuffer(b) ? b : JSON.parse(b);
      },
    };
    await handler(input, response, () => {
      throw Error('unhandled');
    });
    return response;
  };
  return { store, send, dir };
};
const asset = (i, filename = '1.jpg') => ({
  name: filename,
  id: i.toString(16).padStart(64, '0'),
  width: 800,
  height: 800,
  bytes: 4000,
  format: 'jpg',
  url: '',
});
const groupInput = () => {
  const list = [];
  const add = (title, role, count) => {
    for (let i = count; i; i--)
      list.push({
        relative: '商品/' + title + '/' + role + '/' + i + '.jpg',
        file: asset(list.length + 1, i + '.jpg'),
      });
  };
  add('巴哈小号', '主图', 2);
  add('巴哈小号', '详情图片', 25);
  for (const name of ['03-磷铜款(专业高定)', '01-黄铜款(初学推荐)', '02-镀银款(考级专用)'])
    list.push({
      relative: '商品/巴哈小号/SKU图/' + name + '.jpg',
      file: asset(list.length + 1, name + '.jpg'),
    });
  add('柳泽萨克斯', '详情图片(长图)', 1);
  add('柳泽萨克斯', '主图', 5);
  add('柳泽萨克斯', '详情图片', 11);
  return list;
};
test('多商品混放可分组，自然排序保留 1…25，分片存在时排除备用长图，SKU 不按平台顺序乱配', async () => {
  const { organizeMaterials, materialProduct } = mats();
  const result = organizeMaterials(groupInput().reverse());
  assert.equal(result.length, 2);
  const a = result.find((s) => s.title === '巴哈小号'),
    b = result.find((s) => s.title === '柳泽萨克斯');
  assert.deepEqual(
    [a.main.length, a.detail.length, a.sku.length, b.main.length, b.detail.length, b.sku.length],
    [2, 25, 3, 5, 11, 0],
  );
  assert.equal(a.detail[9].file.name, '10.jpg');
  assert.match(b.notes.join(''), /长图/);
  const p = materialProduct(
    a,
    'taobao',
    { price: '9999', stock: '0', originProvince: '天津', originCity: '天津', brand: '巴哈' },
    [],
  );
  assert.equal(p.main.length, 2);
  assert.equal(p.detail.length, 25);
  assert.deepEqual(
    p.skus.map((s) => s.options[0].value),
    ['黄铜款(初学推荐)', '镀银款(考级专用)', '磷铜款(专业高定)'],
  );
  assert.deepEqual(
    p.skus.map((s) => p.images[s.image].id),
    a.sku.map((s) => s.file.id),
  );
  assert(p.skus.every((s) => s.stock === '0' && s.single === '9999'));
  assert.equal(p.taobao.shelfTime, '放入仓库');
  assert.equal(p.transfer.source, 'local');
  const single = materialProduct(b, 'jd', {}, []);
  assert.equal(single.skus[0].stock, '');
  assert.equal(single.skus[0].single, '');
  assert.equal(single.brand, '');
  assert.equal(single.jd.shelfTime, '保存草稿');
});
test('仅在同平台、全套图组逐项一致且唯一时复用商品，不携带其他店铺的库存或模板', () => {
  const { organizeMaterials, materialProduct, knownMaterials } = mats();
  const group = organizeMaterials(groupInput()).find((g) => g.title === '巴哈小号');
  const p = materialProduct(group, 'taobao', { price: '99', stock: '3' }, []);
  const saved = { ...p, savedAt: 'v1', title: '已编辑商品' };
  assert.equal(knownMaterials(group, 'taobao', [saved]).id, saved.id);
  assert.equal(knownMaterials(group, 'jd', [saved]), undefined);
  assert.equal(knownMaterials(group, 'taobao', [saved, { ...saved, id: '2' }]), undefined);
  assert.equal(
    knownMaterials(group, 'taobao', [{ ...saved, detail: [...saved.detail].reverse() }]),
    undefined,
  );
  assert.equal(
    knownMaterials(group, 'taobao', [{ ...saved, skus: [...saved.skus].slice(1) }]),
    undefined,
  );
  assert.equal(materialProduct(group, 'taobao', {}, [saved]).title, '已编辑商品');
  assert.equal(
    materialProduct(group, 'taobao', { price: '129', stock: '0' }, [saved]).skus[0].stock,
    '0',
  );
  assert.equal(saved.skus[0].stock, '3');
});
test('相同文件名跨商品相互隔离，隐藏文件和非法相对路径不进入组', () => {
  const { organizeMaterials } = mats();
  const f = asset(1);
  assert.throws(() => organizeMaterials([{ relative: '../1.jpg', file: f }]), /路径/);
  const groups = organizeMaterials(
    ['a/主图/1.jpg', 'b/主图/1.jpg', 'b/.DS_Store', 'b/.隐藏图/1.jpg', 'a/详情长图/2.jpg'].map(
      (relative) => ({ relative, file: f }),
    ),
  );
  assert.equal(groups.length, 2);
  assert.equal(groups.find((g) => g.title === 'a').detail.length, 1);
});
test('网页素材接口只接收同源受限图片，校验内容，不接收文件路径或凭据，重复素材按内容查询', async (t) => {
  const { store, send, dir } = await fixture(t);
  const bytes = fs.readFileSync('docs/assets/alipay-coffee.jpg');
  const put = 'material-image';
  const image = await send(put, bytes);
  assert.equal(image.statusCode, 200, JSON.stringify(image.body));
  assert.equal(image.body.name, '主图.jpg');
  const id = image.body.id;
  assert.equal(store.all('assets').length, 1);
  assert.equal(store.all('products').length, 0);
  assert.equal((await send(put, bytes, '另一个名字.jpg')).body.id, id);
  assert.equal((await send('material-known', [id, 'b'.repeat(64)])).body.length, 1);
  assert.equal((await send(put, Buffer.from('hello'))).statusCode, 400);
  assert.equal((await send(put, bytes, '../../file.jpg')).statusCode, 400);
  assert.equal(
    (await send(put, bytes, 'a.jpg', { origin: 'http://evil.invalid' })).statusCode,
    403,
  );
  assert.equal(
    (await send(put, bytes, 'a.jpg', { 'sec-fetch-site': 'cross-site' })).statusCode,
    403,
  );
  assert.equal((await send('material-known', ['../secret'])).statusCode, 400);
  fs.writeFileSync(path.join(dir, 'assets', id), Buffer.alloc(bytes.length));
  assert.deepEqual((await send('material-known', [id])).body, []);
});

test('扩展名写成 JPG 的 PNG 按实际格式登记，不丢图也不重编码', async (t) => {
  const { send, dir } = await fixture(t);
  const data = fs.readFileSync('resources/icon.png');
  const added = await send('material-image', data, '11.jpg');
  assert.equal(added.statusCode, 200);
  assert.equal(added.body.format, 'png');
  assert.equal(added.body.name, '11.png');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'assets', added.body.id)), data);
});

test('相同首图不同图组分别建档，SKU 改名、换图不能照搬原资料，调换显示顺序仍逐项核对', () => {
  const { organizeMaterials, materialProduct, knownMaterials } = mats();
  const g = organizeMaterials(groupInput()).find((g) => g.title === '巴哈小号');
  const asProduct = (m) => materialProduct(m, 'taobao', { price: '33', stock: '0' }, []);
  const p = asProduct(g);
  const other = structuredClone(g);
  other.detail[10].file.id = 'e'.repeat(64);
  assert.notEqual(p.code, asProduct(other).code);
  assert.notEqual(p.transfer.sourceId, asProduct(other).transfer.sourceId);
  assert.equal(p.code, asProduct(g).code);
  const changed = structuredClone(g);
  changed.sku[0].file.name = '01-其他规格.jpg';
  assert.equal(knownMaterials(changed, 'taobao', [p]), undefined);
  assert.notEqual(p.transfer.sourceId, asProduct(changed).transfer.sourceId);
  const swapped = structuredClone(g);
  [swapped.sku[0].file.id, swapped.sku[1].file.id] = [
    swapped.sku[1].file.id,
    swapped.sku[0].file.id,
  ];
  assert.equal(knownMaterials(swapped, 'taobao', [p]), undefined);
  assert.equal(knownMaterials({ ...g, sku: [...g.sku].reverse() }, 'taobao', [p]).id, p.id);
  assert.equal(
    knownMaterials({ ...g, sku: [...g.sku].reverse() }, 'taobao', [
      { ...p, skus: p.skus.map((s) => ({ ...s, options: [] })) },
    ]),
    undefined,
  );
  const manual = materialProduct(g, 'taobao', { category: '乐器 > 小号' }, [p]);
  assert.equal(manual.transfer.automatic, false);
});

test('网页版模板与导出限定为本机商品，Excel 含图可以再次导入，跨平台 ZIP 只放勾选的两份', async (t) => {
  const { send, store } = await fixture(t);
  const jszip = require('jszip');
  for (const [platform, prefix] of [
    ['taobao', '淘宝'],
    ['jd', '京东'],
    ['pdd', ''],
    ['douyin', '抖店'],
  ]) {
    for (const kind of ['blank', 'example']) {
      const r = await send('export-template', { platform, kind });
      assert.equal(r.statusCode, 200, platform + ' ' + kind);
      assert(Buffer.isBuffer(r.body));
      assert(
        r.body.equals(
          fs.readFileSync(
            'resources/templates/' +
              prefix +
              '商品资料' +
              (kind === 'blank' ? '模板' : '示例') +
              '.xlsx',
          ),
        ),
      );
    }
  }
  const sample = await send('export-template', { platform: 'taobao', kind: 'example' });
  const products = (await send('material-workbook', sample.body, '淘宝商品资料示例.xlsx')).body;
  assert(products.length > 0, JSON.stringify(products).slice(0, 120));
  const one = products[0];
  const saved = (await send('save', [one])).body;
  assert.equal(saved.length, 1);
  const xlsx = await send('export-product', saved[0]);
  assert.equal(xlsx.statusCode, 200);
  const roundtrip = await send('material-workbook', xlsx.body, '再导入.xlsx');
  assert.equal(roundtrip.body[0].title, one.title);
  assert.deepEqual(
    roundtrip.body[0].main.map((k) => roundtrip.body[0].images[k].id),
    one.main.map((k) => one.images[k].id),
  );
  assert.deepEqual(
    roundtrip.body[0].detail.map((k) => roundtrip.body[0].images[k].id),
    one.detail.map((k) => one.images[k].id),
  );
  const other = (
    await send(
      'material-workbook',
      fs.readFileSync('resources/templates/京东商品资料示例.xlsx'),
      '京东示例.xlsx',
    )
  ).body[0];
  if (other.code === one.code) other.code += '-JD';
  const both = (await send('save', [other])).body;
  assert.equal(both.length, 2);
  const ids = both.map((p) => p.id);
  const zip = await send('export-selected', ids);
  assert.equal(zip.statusCode, 200);
  const archive = await jszip.loadAsync(zip.body);
  assert.equal(Object.keys(archive.files).filter((k) => /\.xlsx$/.test(k)).length, 2);
  assert.equal(
    (await send('export-template', { platform: '../', kind: 'example' })).statusCode,
    400,
  );
  assert.equal(
    (await send('export-template', { platform: 'constructor', kind: 'blank' })).statusCode,
    400,
  );
  assert.equal((await send('export-template', { platform: 'jd', kind: 'other' })).statusCode, 400);
  assert.equal((await send('export-selected', [ids[0], ids[0]])).statusCode, 400);
  assert.equal((await send('export-selected', [ids[0], 'bad'])).statusCode, 400);
  assert.equal(
    (await send('export-selected', ids, '', { origin: 'http://else.invalid' })).statusCode,
    403,
  );
  assert.equal(store.all('tasks').length, 0);
});

test('散放照片可在预览中指定用途，未分类时不能静默跳过或错误复用', () => {
  const { organizeMaterials, assignMaterialImages, materialProduct, knownMaterials } = mats();
  const group = organizeMaterials(
    ['主图/1.jpg', '详情/2.jpg', '黄铜.jpg', '备用.jpg'].map((name, i) => ({
      relative: '商品/' + name,
      file: asset(i + 1, name.split('/').at(-1)),
    })),
  )[0];
  const old = materialProduct(group, 'taobao', {}, []);
  assert(old.transfer.review.length);
  const g = assignMaterialImages(group, { '商品/黄铜.jpg': 'sku', '商品/备用.jpg': 'skip' });
  assert.equal(group.extra.length, 2);
  assert.equal(g.extra.length, 0);
  assert.equal(g.main.length, 1);
  assert.equal(g.sku.length, 1);
  const rest = materialProduct(g, 'taobao', {}, []);
  assert(!rest.transfer.review);
  assert.equal(rest.skus[0].options[0].value, '黄铜');
  assert.equal(rest.images[rest.skus[0].image].id, asset(3).id);
  assert.equal(knownMaterials(group, 'taobao', [old]), undefined);
  const loose = organizeMaterials(
    ['1.jpg', '10.jpg', '2.jpg'].map((name, i) => ({
      relative: '散图/' + name,
      file: asset(i + 1, name),
    })),
  )[0];
  const assigned = assignMaterialImages(loose, {
    '散图/1.jpg': 'main',
    '散图/2.jpg': 'detail',
    '散图/10.jpg': 'detail',
  });
  assert.equal(assigned.main.length, 1);
  assert.deepEqual(
    assigned.detail.map((v) => v.file.name),
    ['2.jpg', '10.jpg'],
  );
  assert.equal(assigned.extra.length, 0);
});
