const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { setTimeout: delay } = require('node:timers/promises');
const { CollectionBatch } = require('../dist-electron/electron/collection-batch');

async function fixture(t, limit = 2) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-shop-batch-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const shops = new Map(
    ['A', 'B', 'C', 'D', 'E', 'F'].map((id, i) => [
      id,
      {
        id,
        platform: i % 2 ? 'jd' : 'taobao',
        name: '同名/店',
        account: 'hidden-account-' + id,
        updatedAt: 'v1',
        credentialsSaved: true,
        browserProfile:
          i < 4 ? { provider: 'bitbrowser', profileId: i === 2 ? 'A' : id } : undefined,
      },
    ]),
  );
  const events = [],
    files = [],
    updates = [];
  const waits = new Map(),
    fail = new Set();
  let dialogs = 0,
    active = 0,
    peak = 0;
  const make = (platform, emit) => {
    let shop, release;
    async function run(kind, ids, dest) {
      const id = shop.id;
      events.push(kind + id);
      peak = Math.max(peak, ++active);
      const info = {
        shopId: id,
        shopName: shop.name,
        completed: 0,
        total: 2,
        goods: [],
        completeList: false,
        message: '开始',
      };
      emit({ ...info, status: kind === 'list' ? 'listing' : 'exporting' });
      try {
        const wait = waits.get(id);
        if (wait) {
          release = wait.reject;
          await wait.promise;
        }
        if (fail.has(id)) throw Error('此店读取失败');
        if (dest) {
          files.push({ id, ids, dest });
          await fs.writeFile(dest, id);
        }
        const state = {
          ...info,
          status: kind === 'list' ? 'ready' : 'done',
          completed: 2,
          completeList: true,
          message: '完成',
          goods: ['same', id].map((goodsId) => ({
            goodsId,
            title: '店' + id + '的商品',
            price: '12',
            thumbnail: '',
            editUrl: 'hidden-private-url',
          })),
        };
        emit(state);
        return state;
      } finally {
        active--;
        events.push('end' + id);
      }
    }
    return {
      async list(target) {
        shop = target;
        return run('list');
      },
      async export(ids, destination) {
        return run('export', ids, destination);
      },
      cancel() {
        events.push('cancel' + shop.id);
        release?.(Error('已取消'));
      },
      disconnect() {
        events.push('disconnect' + shop.id);
      },
    };
  };
  const batch = new CollectionBatch(
    (id) => shops.get(id),
    make,
    () => limit,
    (state) => updates.push(state),
  );
  const choose = async () => {
    dialogs++;
    return tmp;
  };
  const request = (...ids) => ({
    batchId: batch.state().batchId,
    selections: ids.map((id) => ({ shopId: id, ids: ['same'] })),
  });
  return {
    tmp,
    batch,
    events,
    files,
    updates,
    shops,
    waits,
    fail,
    choose,
    request,
    dialogs: () => dialogs,
    peak: () => peak,
  };
}
test('多店采集受店铺并发数限制，隔离窗口并行，同窗口和系统扩展排队，单店取消不影响其它店', async (t) => {
  const f = await fixture(t);
  for (const id of ['A', 'B', 'E']) f.waits.set(id, Promise.withResolvers());
  const loading = f.batch.list(['A', 'C', 'B', 'D', 'E', 'F']);
  await delay(10);
  assert.deepEqual(f.events, ['listA', 'listB']);
  assert.equal(f.batch.busy, true);
  assert.throws(() => f.batch.cancel(''), /店铺/);
  await assert.rejects(f.batch.list(['C']), /等待|正在/);
  f.batch.cancel('D');
  f.waits.get('B').resolve();
  await delay(10);
  assert.ok(f.events.includes('listE'));
  assert.ok(!f.events.includes('listF'));
  assert.ok(!f.events.includes('listC'));
  f.batch.cancel('A');
  await delay(10);
  assert.ok(f.events.indexOf('listC') > f.events.indexOf('endA'));
  assert.ok(!f.events.includes('listF'));
  f.waits.get('E').resolve();
  await loading;
  assert.equal(f.peak(), 2);
  assert.equal(f.events.filter((e) => e.startsWith('disconnect')).length, 5);
  assert.equal(f.batch.busy, false);
  const state = f.batch.state();
  assert.equal(state.shops.find((s) => s.shopId === 'A').status, 'cancelled');
  assert.equal(state.shops.find((s) => s.shopId === 'D').status, 'cancelled');
  assert.equal(state.shops.find((s) => s.shopId === 'F').goods[0].title, '店F的商品');
  assert.ok(!f.events.includes('listD'));
  assert.ok(f.updates.some((v) => v.active && v.shops.some((s) => s.status === 'queued')));
  assert.doesNotMatch(JSON.stringify(f.updates), /hidden-|browserProfile|credentialsSaved/);
});
test('同编号商品按来源店独立导出，不覆盖同名文件，单店失败可选中原商品再试', async (t) => {
  const f = await fixture(t);
  await f.batch.list(['A', 'B', 'C']);
  f.fail.add('B');
  await f.batch.export(f.request('A', 'B', 'C'), f.choose);
  const result = f.batch.state();
  assert.equal(result.shops.find((s) => s.shopId === 'B').status, 'error');
  assert.equal(result.shops.find((s) => s.shopId === 'A').status, 'done');
  assert.equal(result.shops.find((s) => s.shopId === 'C').status, 'done');
  assert.equal(f.files.length, 2);
  assert.equal(new Set(f.files.map((f) => f.dest)).size, 2);
  const firstDir = f.batch.directory;
  assert.equal(path.dirname(firstDir), f.tmp);
  for (const { id, ids, dest } of f.files) {
    assert.deepEqual(ids, ['same']);
    assert.equal(path.dirname(dest), firstDir);
    assert.equal(path.extname(dest), '.xlsx');
    assert.equal(await fs.readFile(dest, 'utf8'), id);
  }
  f.fail.clear();
  const retry = f.request('B');
  retry.selections[0].ids.push('B');
  await f.batch.export(retry, f.choose);
  assert.equal(f.files.length, 3);
  assert.equal(path.extname(f.files.at(-1).dest), '.zip');
  assert.notEqual(f.batch.directory, firstDir);
  assert.equal(f.batch.state().shops.find((s) => s.shopId === 'B').status, 'done');
});
test('列表版本、店铺绑定和商品归属先整批校验，错误参数或取消目录选择均不导出', async (t) => {
  const f = await fixture(t);
  for (const ids of [['X'], ['A', 'A'], [], [{ shopId: 'A' }]])
    await assert.rejects(f.batch.list(ids));
  assert.deepEqual(f.events, []);
  await f.batch.list(['A', 'B']);
  const old = f.request('A');
  await f.batch.list(['A', 'B']);
  for (const req of [
    old,
    f.request('A', 'A'),
    f.request('C'),
    { ...f.request('A'), path: '/tmp/out' },
    { batchId: f.batch.state().batchId, selections: [{ shopId: 'A', ids: ['B'] }] },
    { batchId: f.batch.state().batchId, selections: [{ shopId: 'A', ids: ['A', 'A'] }] },
  ])
    await assert.rejects(f.batch.export(req, f.choose));
  assert.equal(f.dialogs(), 0);
  await f.batch.export(f.request('A'), async () => undefined);
  f.shops.get('B').browserProfile.profileId = 'CHANGED';
  await assert.rejects(f.batch.export(f.request('A', 'B'), f.choose), /变化|变更/);
  assert.equal(f.dialogs(), 0);
  assert.equal(f.files.length, 0);
  assert.equal(f.batch.busy, false);
});
test('停止全部会同时移除排队中的店铺，无密码的独立浏览器可通过已有会话采集', async (t) => {
  const f = await fixture(t, 1);
  Object.assign(f.shops.get('A'), { loginMode: 'sms', credentialsSaved: false });
  f.waits.set('A', Promise.withResolvers());
  const work = f.batch.list(['A', 'B']);
  await delay(5);
  f.batch.cancel();
  await work;
  assert.deepEqual(
    f.events.filter((e) => e.startsWith('list')),
    ['listA'],
  );
  assert.ok(f.batch.state().shops.every((s) => s.status === 'cancelled'));
});
