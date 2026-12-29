const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../dist-electron/electron/store');
const { newProduct } = require('../dist-electron/src/domain');

async function fixture(t, readOrderShops) {
  const { createDevApi } = require('../scripts/dev-web-api.cjs');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-web-test-'));
  const store = await Store.open(base);
  t.after(() => {
    store.close();
    fs.rmSync(base, { force: true, recursive: true });
  });
  const assets = path.join(base, 'assets');
  fs.mkdirSync(assets);
  const api = createDevApi({
    store,
    readOrderShops,
    assets,
    downloads: base,
    collector: {},
    origin: 'http://127.0.0.1:5179',
  });
  const send = async (route, data, headers = {}, method = 'POST') => {
    const req = Readable.from([Buffer.from(JSON.stringify(data ?? null))]);
    req.url = '/__goods/' + route;
    req.method = method;
    req.headers = {
      host: '127.0.0.1:5179',
      origin: 'http://127.0.0.1:5179',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      ...headers,
    };
    const res = {
      statusCode: 200,
      setHeader() {},
      end(body) {
        this.body = body;
      },
    };
    await api(req, res, () => {
      res.statusCode = 404;
    });
    return res;
  };
  return { store, send, assets };
}
test('网页只能同源只读获取订单店铺目录，不能指定库路径或调用店铺写入接口', async (t) => {
  const directory = {
    status: 'ready',
    shops: [{ id: 'order:1', name: '一号店', channel: '千牛', platform: 'taobao' }],
  };
  let calls = 0;
  const { send, store } = await fixture(t, (...args) => {
    assert.equal(args.length, 0);
    calls++;
    return directory;
  });
  assert.equal(
    (await send('order-shops', null, { origin: 'https://example.org' })).statusCode,
    403,
  );
  assert.equal((await send('order-shops', { path: 'other.db' })).statusCode, 400);
  assert.equal((await send('shops:save', {})).statusCode, 404);
  assert.deepEqual(JSON.parse((await send('order-shops')).body), directory);
  assert.equal(calls, 1);
  assert.deepEqual(store.all('shops'), []);
});
test('网页调试只接受本机同源请求，不允许操作店铺、任务或浏览器连接', async (t) => {
  const { send } = await fixture(t);
  assert.equal((await send('load', null, { origin: 'https://example.org' })).statusCode, 403);
  assert.equal((await send('save', [], { host: 'localhost:80' })).statusCode, 403);
  assert.equal((await send('load', null, {}, 'GET')).statusCode, 405);
  assert.equal((await send('tasks:run', [])).statusCode, 404);
  assert.equal((await send('shops:login', {})).statusCode, 404);
  assert.equal(
    (
      await send('collect', {
        input: 'https://item.taobao.com/item.htm?id=1234567',
        useBrowser: true,
      })
    ).statusCode,
    400,
  );
});
test('网页调试保存后重读保持 SKU 库存并可删除，不返回店铺密文或无关文件', async (t) => {
  const { send, store, assets } = await fixture(t);
  store.saveShop({ id: 'demo', account: 'not-in-web' }, 'not-in-web');
  const product = newProduct('TEST01', '示例');
  product.skus[0].stock = '50';
  const id = 'a'.repeat(64);
  const asset = {
    id,
    name: 'a.png',
    url: 'media://asset/' + id,
    bytes: 3,
    width: 800,
    height: 800,
    format: 'png',
  };
  store.saveAssets([asset]);
  fs.writeFileSync(path.join(assets, id), 'img');
  product.main = [asset.name];
  product.images[asset.name] = asset;
  assert.equal((await send('save', [product])).statusCode, 200);
  const result = await send('load');
  assert.equal(JSON.parse(result.body)[0].skus[0].stock, '50');
  assert.ok(!String(result.body).includes('not-in-web'));
  assert.equal((await send('asset/' + id, null, {}, 'GET')).body.toString(), 'img');
  assert.equal(
    (await send('asset/' + id, null, { 'sec-fetch-site': 'cross-site' }, 'GET')).statusCode,
    403,
  );
  assert.equal((await send('asset/../workspace.sqlite', null, {}, 'GET')).statusCode, 404);
  assert.equal((await send('remove', [product.id])).statusCode, 200);
  assert.deepEqual(JSON.parse((await send('load')).body), []);
});
