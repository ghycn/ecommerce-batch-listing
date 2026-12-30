const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Store } = require('../dist-electron/electron/store');
const { WebDrafts } = require('../dist-electron/electron/web-drafts');
const draft = (i, extra = {}) => ({
  id: 't-' + i,
  shopId: 's',
  platform: 'taobao',
  status: 'succeeded',
  code: 'code-' + i,
  time: new Date(1800000000000 + i).toISOString(),
  revision: 1,
  webDraftOnly: true,
  productSnapshot: {
    id: 'p-' + i,
    code: 'code-' + i,
    title: '服装测试' + i,
    detail: Array.from({ length: 25 }, (_, n) => n + '.jpg'),
    images: {},
    skus: [],
  },
  shopSnapshot: { account: 'PRIVATE' },
  formUrl: 'PRIVATE',
  apiDraft: { login: 'PRIVATE' },
  uploadSubmission: 'PRIVATE',
  evidence: 'PRIVATE',
  ...extra,
});
async function setup(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'web-progress-'));
  const store = await Store.open(dir);
  const server = new WebDrafts(store, dir, {}, {}, undefined, undefined, true);
  t.after(async () => {
    store.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });
  const status = (previous) =>
    server.request('draft-status', previous ? { cursor: previous.cursor } : null);
  return { store, server, status };
}
test('刷新进度只传发生变化的任务，空闲查询不扫描全部历史，保留全量兼容与字段脱敏', async (t) => {
  const { store, status } = await setup(t);
  const rows = Array.from({ length: 200 }, (_, i) => draft(i));
  store.saveTasks(rows);
  const first = await status();
  assert.equal(first.tasks.length, 200);
  assert.equal(typeof first.cursor, 'string');
  assert.equal(first.tasks[0].id, 't-199');
  assert(!JSON.stringify(first).includes('PRIVATE'));
  const read = store.all.bind(store);
  let scans = 0;
  store.all = (name) => {
    if (name === 'tasks') scans++;
    return read(name);
  };
  const idle = await status(first);
  assert.equal(idle.incremental, true);
  assert.equal(idle.cursor, first.cursor);
  assert.deepEqual(idle.tasks, []);
  assert(JSON.stringify(idle).length < 256);
  const one = rows[7];
  one.message = '第一次';
  store.updateTask(one);
  one.message = '第二次';
  store.updateTask(one);
  const next = await status(idle);
  assert.equal(next.incremental, true);
  assert.equal(next.tasks.length, 1);
  assert.equal(next.tasks[0].message, '第二次');
  assert(!JSON.stringify(next).includes('PRIVATE'));
  assert.notEqual(next.cursor, first.cursor);
  assert.equal(scans, 0);
  t.diagnostic(
    '200 条历史 · 首屏 ' +
      Buffer.byteLength(JSON.stringify(first)) +
      ' 字节 · 无变化 ' +
      Buffer.byteLength(JSON.stringify(idle)) +
      ' 字节 · 一条变化 ' +
      Buffer.byteLength(JSON.stringify(next)) +
      ' 字节',
  );
  const otherWindow = await status(first);
  assert.deepEqual(otherWindow.tasks, next.tasks);
  const all = await status();
  assert(!all.incremental);
  assert.equal(all.tasks.length, 200);
});
test('新增、归档、还原和服务重启都能同步，数据库写入失败不推进进度标识', async (t) => {
  const { store, server, status } = await setup(t);
  const first = await status();
  store.saveTasks([draft(0), draft(1), draft(2, { webDraftOnly: undefined })]);
  const next = await status(first);
  assert.deepEqual(
    next.tasks.map((row) => row.id),
    ['t-1', 't-0'],
  );
  store.setTasksCleared(['t-1'], true);
  const cleared = await status(next);
  assert.equal(cleared.tasks.length, 1);
  assert(cleared.tasks[0].clearedAt);
  store.setTasksCleared(['t-1'], false);
  const restored = await status(cleared);
  assert.equal(restored.tasks[0].clearedAt, null);
  assert.throws(() => store.saveTasks([draft(4), draft(0)]));
  const unchanged = await status(restored);
  assert.equal(unchanged.cursor, restored.cursor);
  assert.equal(unchanged.tasks.length, 0);
  for (const input of [
    { cursor: 3 },
    { cursor: '../api', url: 'x' },
    { cursor: 'x'.repeat(257) },
    'any',
  ])
    await assert.rejects(server.request('draft-status', input), /进度|状态|无效/);
  const second = (await setup(t)).status;
  const fresh = await second(restored);
  assert(!fresh.incremental);
  assert.notEqual(fresh.cursor, restored.cursor);
});
test('落后太久自动切回完整加载，不会悄悄漏掉任务', async (t) => {
  const { store, status } = await setup(t);
  const old = await status();
  store.saveTasks(Array.from({ length: 650 }, (_, i) => draft(i)));
  const res = await status(old);
  assert(!res.incremental);
  assert.equal(res.tasks.length, 650);
  const last = await status(res);
  assert(last.incremental);
  assert.equal(last.tasks.length, 0);
});

const client = () => require('../dist-electron/src/web/draft-client');
const snapshot = (tasks, extra = {}) => ({
  cursor: 'first',
  active: true,
  fatal: false,
  draftOnly: true,
  autoMakeRoom: true,
  tasks,
  taskIds: [],
  ...extra,
});
test('增量进度原位替换已知任务、插入新任务，保留原商品和回执，不重复刷新空结果', () => {
  const { mergeDraftStatus } = client();
  const initial = { products: [{ id: 'live-item' }], tasks: [], shops: [], version: 'dev' };
  const a = draft(1),
    b = draft(2),
    c = draft(3);
  const report = { startedAt: '2026-12-30T01:23:00Z' };
  const first = mergeDraftStatus(initial, snapshot([b, a], { report }));
  const second = mergeDraftStatus(
    first,
    snapshot([{ ...b, revision: 2, message: '已核对' }, c], {
      cursor: 'second',
      incremental: true,
      keepReport: true,
    }),
  );
  assert.deepEqual(
    second.tasks.map((t) => t.id),
    [c.id, b.id, a.id],
  );
  assert.equal(second.tasks[1].message, '已核对');
  assert.equal(second.tasks[2], a);
  assert.equal(second.products, initial.products);
  assert.equal(second.webDraftReport, report);
  assert.equal(
    mergeDraftStatus(second, snapshot([], { incremental: true, keepReport: true })),
    second,
  );
  const fresh = mergeDraftStatus(second, snapshot([c], { active: false }));
  assert.deepEqual(fresh.tasks, [c]);
  assert.equal(fresh.webDraftReport, undefined);
  assert.equal(fresh.webDraftActive, false);
});

test('网页刷新断线只能续查状态，不重发启动操作或丢掉回执，卸载后停止轮询', async (t) => {
  const { DraftClient } = client();
  const row = draft(1);
  let state = { products: [], tasks: [], version: 'dev', shops: [] };
  const calls = [],
    observed = [];
  let n = 0;
  const bridge = new DraftClient(
    async (op, payload) => {
      calls.push([op, payload]);
      switch (++n) {
        case 1:
          return snapshot([{ ...row, status: 'prepared' }], { taskIds: [row.id] });
        case 2:
          throw Error('网络中断');
        case 3:
          return snapshot([{ ...row, revision: 3 }], {
            cursor: 'after',
            incremental: true,
            active: false,
          });
        default:
          throw Error('unexpected');
      }
    },
    () => state,
    (s) => {
      state = s;
    },
    10,
  );
  const dispose = bridge.subscribe((s) => observed.push(s));
  t.after(dispose);
  await bridge.request('start-ready', { items: [1] });
  for (let i = 0; i < 100 && n < 3; i++) await new Promise((r) => setTimeout(r, 8));
  assert.equal(n, 3);
  assert(observed.some((s) => s.webDraftSyncError));
  assert(!state.webDraftSyncError);
  assert.equal(state.tasks[0].status, 'succeeded');
  assert.deepEqual(
    calls.map((x) => x[0]),
    ['draft-start-ready', 'draft-status', 'draft-status'],
  );
  assert.equal(calls[1][1].cursor, 'first');
  dispose();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(n, 3);
});

test('服务已收到启动请求但回包丢失，客户端只读找回已保存的记录', async (t) => {
  const { DraftClient } = client();
  let state = { tasks: [] };
  let count = 0;
  const bridge = new DraftClient(
    async (op) => {
      count++;
      if (op === 'draft-start-ready') throw Error('无法获取响应');
      assert.equal(op, 'draft-status');
      return snapshot([draft(7)], { active: false });
    },
    () => state,
    (s) => {
      state = s;
    },
    10,
  );
  t.after(bridge.subscribe(() => {}));
  await assert.rejects(bridge.request('start-ready', {}), /无法获取响应/);
  for (let i = 0; i < 100 && count < 2; i++) await new Promise((r) => setTimeout(r, 8));
  assert.equal(count, 2);
  assert.equal(state.tasks[0].id, 't-7');
});

test('首次启动后若连续断线，已有结果恢复前只补查进度，并保留同步提示', async (t) => {
  const { DraftClient } = client();
  let state = { tasks: [] };
  const calls = [];
  const bridge = new DraftClient(
    async (operation) => {
      calls.push(operation);
      if (calls.length <= 2) throw Error('网络中断');
      return snapshot([draft(5)], { active: false });
    },
    () => state,
    (s) => {
      state = s;
    },
    5,
  );
  t.after(bridge.subscribe(() => {}));
  await assert.rejects(bridge.request('start-ready'), /网络中断/);
  assert.match(state.webDraftSyncError || '', /重新连接/);
  for (let i = 0; i < 100 && calls.length < 3; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(calls, ['draft-start-ready', 'draft-status', 'draft-status']);
  assert.equal(state.tasks[0].id, 't-5');
  assert(!state.webDraftSyncError);
});
test('晚到的旧查询不会清空新的草稿、还原旧开关或重启计时器', async (t) => {
  const { DraftClient } = client();
  let state = { tasks: [] };
  const first = Promise.withResolvers();
  const calls = [];
  const bridge = new DraftClient(
    async (op) => {
      calls.push(op);
      if (calls.length === 1) return first.promise;
      return snapshot([draft(6)], { active: false });
    },
    () => state,
    (s) => {
      state = s;
    },
    5,
  );
  t.after(bridge.subscribe(() => {}));
  const old = bridge.request('status');
  await bridge.request('start-ready');
  first.resolve(snapshot([], { cursor: 'outdated', active: true, autoMakeRoom: false }));
  await old;
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(calls, ['draft-status', 'draft-start-ready']);
  assert.equal(state.tasks[0].id, 't-6');
  assert.equal(state.autoMakeRoom, true);
});
test('接口中断时显示可理解的提示，不向用户暴露响应正文，素材地址统一转换', async () => {
  const { readWebResponse } = require('../dist-electron/src/web/requests');
  const id = '8'.repeat(64);
  const asset = 'media://asset/' + id;
  const ok = await readWebResponse(Response.json({ item: [{ url: asset, description: asset }] }));
  assert.deepEqual(ok.item, [{ url: '/__goods/asset/' + id, description: asset }]);
  await assert.rejects(
    readWebResponse(new Response('<h1>secret error</h1>', { status: 502 })),
    (e) => /502/.test(e.message) && !/secret/.test(e.message),
  );
  await assert.rejects(
    readWebResponse(Response.json({ error: '请刷新商品资料' }, { status: 400 })),
    /请刷新商品资料/,
  );
  await assert.rejects(readWebResponse(new Response('bad')), /响应|连接/);
});
