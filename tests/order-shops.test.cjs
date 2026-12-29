const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { readOrderShops } = require('../dist-electron/electron/order-shops');
const { shopPickerOptions } = require('../dist-electron/src/order-shops');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-shops-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, '模拟店铺 #1.db');
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE stores(platform TEXT, shop_name TEXT, enabled INTEGER, account TEXT, seller_id TEXT);
    INSERT INTO stores VALUES
      ('千牛', '一号店', 1, 'secret', '123456'),
      ('抖店', '一号店', 1, 'secret', '123456'),
      ('京东', '二号店', 1, 'secret', '123456'),
      ('拼多多', '三号店', 0, 'secret', '123456'),
      ('天猫', '四号店', 1, 'secret', '123456'),
      ('未知', '五号店', 1, 'secret', '123456'),
      ('千牛', '  ', 1, 'secret', '123456');
  `);
  db.close();
  return file;
}

test('只读列出启用店铺，不带出账号、卖家 ID 或其他表，不生成任何辅助文件', (t) => {
  const file = fixture(t);
  const before = fs.readFileSync(file);
  const result = readOrderShops(file);
  assert.equal(result.status, 'ready');
  assert.equal(result.shops.length, 5);
  assert.equal(new Set(result.shops.map((s) => s.id)).size, 5);
  for (const shop of result.shops)
    assert.deepEqual(Object.keys(shop).sort(), ['channel', 'id', 'name', 'platform']);
  assert.doesNotMatch(JSON.stringify(result), /secret|123456|三号店/);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
  const db = new DatabaseSync(file);
  db.exec("UPDATE stores SET enabled=1 WHERE platform='拼多多'");
  db.close();
  assert.equal(readOrderShops(file).shops.find((s) => s.channel === '拼多多').platform, 'pdd');
});

test('缺失、写入中或损坏的来源不创建文件、不泄漏路径、不影响本地选店', (t) => {
  const file = fixture(t);
  assert.deepEqual(readOrderShops(file + '.missing'), { status: 'missing', shops: [] });
  assert.equal(fs.existsSync(file + '.missing'), false);
  for (const suffix of ['-wal', '-journal']) {
    fs.writeFileSync(file + suffix, 'pending');
    assert.deepEqual(readOrderShops(file), { status: 'busy', shops: [] });
    fs.unlinkSync(file + suffix);
  }
  fs.writeFileSync(file, 'invalid');
  assert.deepEqual(readOrderShops(file), { status: 'unavailable', shops: [] });
  const local = [{ id: 'existing', name: '本机店', platform: 'taobao' }];
  assert.deepEqual(shopPickerOptions(local, [], 'taobao', false).shops, local);
});

test('网页按目标平台显示真实店名，未开放平台不能误入拼多多或模拟任务', (t) => {
  const { shops } = readOrderShops(fixture(t));
  const preview = [{ id: 'preview-taobao', platform: 'taobao', name: '模拟店' }];
  const tb = shopPickerOptions(preview, shops, 'taobao', true);
  assert.deepEqual(
    tb.shops.map((s) => s.name),
    ['一号店', '四号店'],
  );
  assert.ok(tb.shops.every((s) => !s.credentialsSaved && !s.account && !s.browserProfile));
  assert.equal(tb.other.length, 3);
  assert.deepEqual(shopPickerOptions(preview, [], 'taobao', true).shops, preview);
  const jd = shopPickerOptions(preview, shops, 'jd', true);
  assert.deepEqual(
    jd.shops.map((s) => [s.name, s.platform]),
    [['二号店', 'jd']],
  );
  const all = shopPickerOptions([], shops, undefined, true);
  assert.deepEqual(all.shops.map((s) => s.platform).sort(), ['douyin', 'jd', 'taobao', 'taobao']);
  assert.ok(all.other.every((s) => s.platform === null));
});

test('桌面版保留本机店铺身份，外部店铺未配置前不能创建任务，跨平台同名不合并', (t) => {
  const { shops } = readOrderShops(fixture(t));
  const local = [{ id: 'local', name: '一号店', platform: 'taobao', account: 'local-only' }];
  const result = shopPickerOptions(local, shops, undefined, false);
  assert.deepEqual(result.shops, local);
  assert.deepEqual(result.pending.map((s) => s.channel).sort(), ['京东', '天猫', '抖店']);
  assert.equal(result.other.length, 1);
});
