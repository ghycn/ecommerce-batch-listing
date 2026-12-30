const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const { Store } = require('../dist-electron/electron/store');
const {
  TaskRunner,
  prepareTasks,
  channelKeyForShop,
} = require('../dist-electron/electron/task-runner');
const { PlatformRegistry } = require('../dist-electron/electron/platforms/registry');
const { ExecutionError } = require('../dist-electron/electron/execution');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function createFixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'multi-shop-concurrency-'));
  const store = await Store.open(dir);
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
  const imgId = 'img-demo-1.jpg';
  await fs.writeFile(path.join(dir, 'assets', imgId), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  const makeProduct = (id, code, title) => ({
    id,
    code,
    title,
    category: '家居 > 泡澡桶',
    brand: 'Mandla',
    material: 'PP',
    audience: '儿童',
    foldable: '是',
    reference: '299',
    skuCode: code,
    discount: '',
    shipping: '48小时',
    freight: '默认模板',
    expectedShop: '',
    demo: false,
    source: 'manual',
    templateFormat: 'v2',
    skus: [{ spec: '标准款', group: '199', single: '239', stock: '100', code, image: '' }],
    main: ['main-1.jpg'],
    detail: ['detail-1.jpg'],
    images: {
      'main-1.jpg': {
        id: imgId,
        name: 'main-1.jpg',
        width: 800,
        height: 800,
        bytes: 1024,
        hash: 'h1',
      },
      'detail-1.jpg': {
        id: imgId,
        name: 'detail-1.jpg',
        width: 800,
        height: 800,
        bytes: 1024,
        hash: 'h1',
      },
    },
  });

  const makeShop = (id, name, account, profileId) => ({
    id,
    name,
    account,
    credentialsSaved: true,
    platform: 'pdd',
    updatedAt: new Date().toISOString(),
    ...(profileId
      ? {
          browserProfile: {
            provider: 'bitbrowser',
            profileId,
            profileSeq: Number(id.replace(/\D/g, '') || 1),
            profileName: name,
          },
        }
      : {}),
  });

  return {
    dir,
    store,
    makeProduct,
    makeShop,
    async cleanup() {
      store.close();
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

async function waitUntil(check, timeoutMs = 4000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (check()) return;
    await delay(15);
  }
  throw new Error('waitUntil timed out');
}

test('channelKeyForShop 正确区分比特浏览器隔离通道与系统浏览器单通道', () => {
  assert.equal(channelKeyForShop(undefined), 'extension');
  assert.equal(channelKeyForShop({ id: 's1', name: 'A', account: 'a' }), 'extension');
  assert.equal(
    channelKeyForShop({
      id: 's2',
      name: 'B',
      account: 'b',
      browserProfile: { provider: 'bitbrowser', profileId: 'prof-003' },
    }),
    'bitbrowser:prof-003',
  );
});

test('PlatformRegistry 为不同比特窗口创建独立适配器实例，系统浏览器仍复用单例', () => {
  const registry = new PlatformRegistry(os.tmpdir(), async () => 'pw');
  const extA = {
    id: 'e1',
    name: '扩展店1',
    account: 'a1',
    platform: 'pdd',
    credentialsSaved: true,
  };
  const extB = {
    id: 'e2',
    name: '扩展店2',
    account: 'a2',
    platform: 'pdd',
    credentialsSaved: true,
  };
  const bitA = {
    id: 'b1',
    name: '比特店1',
    account: 'b1',
    platform: 'pdd',
    credentialsSaved: true,
    browserProfile: { provider: 'bitbrowser', profileId: 'p-1' },
  };
  const bitB = {
    id: 'b2',
    name: '比特店2',
    account: 'b2',
    platform: 'pdd',
    credentialsSaved: true,
    browserProfile: { provider: 'bitbrowser', profileId: 'p-2' },
  };

  assert.equal(registry.adapterFor(extA), registry.adapterFor(extB));
  assert.notEqual(registry.adapterFor(bitA), registry.adapterFor(bitB));
  assert.notEqual(registry.adapterFor(bitA), registry.adapterFor(extA));
  assert.equal(registry.adapterFor(bitA), registry.adapterFor({ ...bitA }));
});

test('TaskRunner 支持多比特店铺真正并发执行、同店严格串行且失败互不干扰', async () => {
  const fx = await createFixture();
  try {
    const p1 = fx.makeProduct('p-1', 'C001', '商品1');
    const p2 = fx.makeProduct('p-2', 'C002', '商品2');
    const shopA = fx.makeShop('shop-1', '比特A店', 'a:1', 'bit-prof-a');
    const shopB = fx.makeShop('shop-2', '比特B店', 'b:1', 'bit-prof-b');
    fx.store.saveProducts([p1, p2]);
    fx.store.saveShop(shopA, 'sec');
    fx.store.saveShop(shopB, 'sec');

    const idsA = prepareTasks(fx.store, { shopId: shopA.id, productIds: [p1.id, p2.id] });
    const idsB = prepareTasks(fx.store, { shopId: shopB.id, productIds: [p1.id, p2.id] });

    let currentParallel = 0;
    let maxParallel = 0;
    const perShopActive = new Map();
    let perShopOverlap = false;

    const adapter = {
      async execute(task, shop, ctx) {
        const shopCount = (perShopActive.get(shop.id) || 0) + 1;
        perShopActive.set(shop.id, shopCount);
        if (shopCount > 1) perShopOverlap = true;

        currentParallel += 1;
        maxParallel = Math.max(maxParallel, currentParallel);
        try {
          await delay(60);
          if (shop.id === shopA.id && task.code === 'C001') {
            throw new ExecutionError('login_required', 'A店需验证', 'retry', true);
          }
          ctx.patch({ status: 'succeeded', goodsId: `g-${shop.id}-${task.code}` }, '已保存草稿');
        } finally {
          currentParallel -= 1;
          perShopActive.set(shop.id, (perShopActive.get(shop.id) || 1) - 1);
        }
      },
    };

    const runner = new TaskRunner(
      fx.store,
      fx.dir,
      () => adapter,
      (err) => {
        throw err;
      },
      async () => {},
      () => 3,
    );

    runner.start(idsA);
    runner.start(idsB);
    assert.equal(runner.isActive, true);
    assert.equal(runner.isShopBusy(shopA.id, shopA), true);
    assert.equal(runner.isShopBusy(shopB.id, shopB), true);

    await waitUntil(() => !runner.isActive);

    assert.equal(maxParallel, 2, '两家比特店铺应并行执行');
    assert.equal(perShopOverlap, false, '同一店铺内部任务必须严格串行');

    const allTasks = fx.store.all('tasks');
    const tasksA = idsA.map((id) => allTasks.find((t) => t.id === id));
    const tasksB = idsB.map((id) => allTasks.find((t) => t.id === id));
    // A 店首件停批后，第二件停在 prepared；B 店不受影响全部成功
    assert.equal(tasksA[0].status, 'awaiting_user');
    assert.equal(tasksA[1].status, 'prepared');
    assert.equal(tasksB[0].status, 'succeeded');
    assert.equal(tasksB[1].status, 'succeeded');
  } finally {
    await fx.cleanup();
  }
});

test('TaskRunner 受最大并发店铺数限制并自动排队拉起后续店铺，且系统扩展通道仍保持单批串行', async () => {
  const fx = await createFixture();
  try {
    const p1 = fx.makeProduct('p-1', 'C001', '商品1');
    const s1 = fx.makeShop('shop-1', '比特1', 'b1:1', 'prof-1');
    const s2 = fx.makeShop('shop-2', '比特2', 'b2:1', 'prof-2');
    const s3 = fx.makeShop('shop-3', '比特3', 'b3:1', 'prof-3');
    const ext1 = fx.makeShop('shop-4', '扩展1', 'e1:1');
    const ext2 = fx.makeShop('shop-5', '扩展2', 'e2:1');
    fx.store.saveProducts([p1]);
    for (const s of [s1, s2, s3, ext1, ext2]) fx.store.saveShop(s, 'sec');

    const ids1 = prepareTasks(fx.store, { shopId: s1.id, productIds: [p1.id] });
    const ids2 = prepareTasks(fx.store, { shopId: s2.id, productIds: [p1.id] });
    const ids3 = prepareTasks(fx.store, { shopId: s3.id, productIds: [p1.id] });
    const idsExt1 = prepareTasks(fx.store, { shopId: ext1.id, productIds: [p1.id] });
    const idsExt2 = prepareTasks(fx.store, { shopId: ext2.id, productIds: [p1.id] });

    let active = 0;
    let maxObserved = 0;
    const adapter = {
      async execute(task, shop, ctx) {
        active += 1;
        maxObserved = Math.max(maxObserved, active);
        try {
          await delay(55);
          ctx.patch({ status: 'succeeded', goodsId: `ok-${shop.id}` }, 'ok');
        } finally {
          active -= 1;
        }
      },
    };

    const runner = new TaskRunner(
      fx.store,
      fx.dir,
      () => adapter,
      (err) => {
        throw err;
      },
      async () => {},
      () => 2,
    );

    runner.start(ids1);
    runner.start(ids2);
    runner.start(ids3);

    // 同一家比特店铺正在执行时不允许重复启动
    assert.throws(() => runner.start(ids1), /正在执行/);

    await waitUntil(() => !runner.isActive);
    assert.equal(maxObserved, 2, '最大并发店铺数为 2 时不得超限');
    for (const id of [...ids1, ...ids2, ...ids3]) {
      assert.equal(fx.store.all('tasks').find((t) => t.id === id).status, 'succeeded');
    }

    // 两个普通扩展店铺共用默认浏览器，不能并发
    runner.start(idsExt1);
    assert.throws(() => runner.start(idsExt2), /默认浏览器正在执行/);
    await waitUntil(() => !runner.isActive);
  } finally {
    await fx.cleanup();
  }
});

const { AgentService } = require('../dist-electron/electron/agent-service');
const { ModelClient } = require('../dist-electron/electron/model-client');

async function recoveryFixture(
  t,
  { saved = false, failAgain = false, consent = true, failureCode = 'form_changed' } = {},
) {
  const fx = await createFixture();
  const { store, dir } = fx;
  const products = ['1', '2'].map((id) => fx.makeProduct(id, id, '商品' + id));
  store.saveProducts(products);
  const ids = {};
  for (const id of ['A', 'B', 'C']) {
    store.saveShop(fx.makeShop(id, '店' + id, id + ':1', 'window-' + id), '');
    ids[id] = prepareTasks(store, { shopId: id, productIds: ['1', '2'] });
    // 模拟已经切换到页面模式的任务。
    for (const task of store.all('tasks').filter((v) => v.shopId === id)) {
      task.executionMode = undefined;
      store.updateTask(task);
    }
  }
  const events = [],
    errors = [],
    pending = [];
  const agent = new AgentService(
    store,
    async (v) => v,
    async (v) => v,
    () => runner.isActive,
    async (task, shop) => ({ available: true, fields: [{ name: '店铺', value: shop.id }] }),
    async (task, shop, action) => {
      events.push([shop.id, task.goodsId, action]);
      return { ok: true, message: '已核对' };
    },
  );
  await agent.save({
    baseUrl: 'http://localhost:9000/v1',
    apiKey: '',
    model: 'test',
    autoDiagnose: consent,
    autoReadPage: true,
    autoRecover: true,
  });
  const runner = new TaskRunner(
    store,
    dir,
    () => ({
      async execute(task, shop, ctx, reuse, restart) {
        events.push([shop.id, task.code, task.attempt, restart]);
        if (shop.id !== 'C' && task.code === '1' && (task.attempt === 1 || failAgain)) {
          ctx.patch({ goodsId: 'g-' + shop.id, ...(saved ? { saveAttemptedAt: 'saved' } : {}) });
          throw new ExecutionError(failureCode, '页面变化', 'inspect_form');
        }
        ctx.patch({ status: 'succeeded' });
      },
    }),
    (err) => errors.push(err),
    (...args) => agent.recoverInLane(...args),
    () => 2,
    agent.pages,
  );
  t.mock.method(ModelClient.prototype, 'complete', async (messages, tools, signal) => {
    const id = JSON.parse(messages[1].content).observedPage.fields[0].value;
    if (messages.length === 2) {
      const gate = Promise.withResolvers();
      pending.push({ id, gate, signal, names: tools.map((t) => t.function.name) });
      await gate.promise;
      if (!saved)
        return {
          message: {
            role: 'assistant',
            tool_calls: [
              {
                id: 'wait',
                type: 'function',
                function: { name: 'wait_form_ready', arguments: '{}' },
              },
            ],
          },
        };
    }
    return {
      message: {
        role: 'assistant',
        content: JSON.stringify({
          summary: '已核对' + id,
          proposals: [
            { action: saved ? 'readback' : 'resume', reason: '核对', evidence: ['原编号'] },
          ],
        }),
      },
    };
  });
  t.after(async () => {
    runner.stop();
    for (const entry of pending) entry.gate.resolve();
    await waitUntil(() => !runner.isActive);
    await fx.cleanup();
  });
  const task = (id, index = 0) => store.all('tasks').find((v) => v.id === ids[id][index]);
  return { runner, ids, task, events, pending, errors, store, agent };
}

test('两店并发纠错占用各自窗口，先恢复的店继续余单并释放名额，另一店暂停不重跑', async (t) => {
  const { runner, ids, task, events, pending, errors } = await recoveryFixture(t);
  for (const id of ['A', 'B', 'C']) runner.start(ids[id]);
  await waitUntil(() => pending.length === 2 || !runner.isActive);
  assert.deepEqual(errors, []);
  assert.deepEqual(pending.map((p) => p.id).sort(), ['A', 'B']);
  assert.equal(task('C').status, 'prepared');
  assert.throws(() => runner.start(ids.A), /正在执行/);
  pending.find((p) => p.id === 'B').gate.resolve();
  await waitUntil(() => task('C', 1).status === 'succeeded');
  assert.equal(runner.isShopBusy('A'), true);
  assert.equal(task('B').autoRecoveryCount, 1);
  assert.equal(task('B').agentDiagnosis.summary, '已核对B');
  assert.deepEqual(
    events.filter((e) => e[0] === 'B'),
    [
      ['B', '1', 1, false],
      ['B', 'g-B', 'wait_form_ready'],
      ['B', '1', 2, false],
      ['B', '2', 1, false],
    ],
  );
  runner.stop('A');
  const a = pending.find((p) => p.id === 'A');
  assert.equal(a.signal.aborted, true);
  a.gate.resolve();
  await waitUntil(() => !runner.isActive);
  assert.equal(task('A').attempt, 1);
  assert.equal(task('A', 1).status, 'prepared');
  assert.equal(events.filter((e) => e[0] === 'A').length, 1);
  assert.deepEqual(errors, []);
});

test('已提交的任务只给读回工具，再失败不二次恢复也不执行余单', async (t) => {
  const { runner, ids, task, pending, errors } = await recoveryFixture(t, {
    saved: true,
    failAgain: true,
  });
  runner.start(ids.A);
  await waitUntil(() => pending.length || !runner.isActive);
  assert.deepEqual(errors, []);
  assert.deepEqual(pending[0].names, ['read_task_facts', 'read_form_fields']);
  pending[0].gate.resolve();
  await waitUntil(() => !runner.isActive);
  assert.equal(task('A').agentDiagnosis.automaticAction, 'readback');
  assert.equal(task('A').saveAttemptedAt, 'saved');
  assert.equal(task('A').status, 'uncertain');
  assert.equal(task('A').attempt, 2);
  assert.equal(task('A', 1).status, 'prepared');
  assert.equal(pending.length, 1);
  assert.deepEqual(errors, []);
});

test('自动诊断关闭后保留原现场且不调用模型', async (t) => {
  const { runner, ids, task, pending, errors } = await recoveryFixture(t, { consent: false });
  runner.start(ids.A);
  await waitUntil(() => !runner.isActive);
  assert.deepEqual(errors, []);
  assert.equal(pending.length, 0);
  assert.equal(task('A').status, 'awaiting_user');
  assert.equal(task('A', 1).status, 'prepared');
});

test('诊断中店铺换绑窗口时丢弃旧回复，不操作新窗口', async (t) => {
  const { runner, ids, task, pending, events, store, errors } = await recoveryFixture(t);
  runner.start(ids.A);
  await waitUntil(() => pending.length === 1);
  const shop = store.all('shops').find((s) => s.id === 'A');
  shop.browserProfile.profileId = 'new-window';
  store.saveShop(shop, '');
  pending[0].gate.resolve();
  await waitUntil(() => !runner.isActive);
  assert.equal(events.length, 1);
  assert.equal(task('A').attempt, 1);
  assert.equal(task('A', 1).status, 'prepared');
  assert.deepEqual(errors, []);
});

for (const saved of [true, false]) {
  test(
    (saved ? '保存待核对' : '原表单超时') + '仅在恢复成功后复用处理步骤，第二店不再调用模型',
    async (t) => {
      const { runner, ids, pending, task, events, errors, agent } = await recoveryFixture(t, {
        saved,
        failureCode: 'page_timeout',
      });
      runner.start(ids.A);
      await waitUntil(() => pending.length === 1);
      assert.equal(agent.pages.rules().length, 0);
      pending[0].gate.resolve();
      await waitUntil(() => !runner.isActive);
      assert.equal(task('A').status, 'succeeded');
      assert.equal(agent.pages.rules().length, 1);
      assert.equal(agent.pages.rules()[0].scope, 'recovery');
      runner.start(ids.B);
      await waitUntil(() => !runner.isActive || pending.length > 1);
      assert.equal(pending.length, 1);
      assert.equal(task('B').status, 'succeeded');
      assert.equal(task('B', 1).status, 'succeeded');
      assert.equal(task('B').attempt, 2);
      assert.equal(task('B').agentDiagnosis.automaticAction, saved ? 'readback' : 'resume');
      assert.equal(task('B').agentDiagnosis.script?.replayed, true);
      assert.equal(agent.pages.rules()[0].hits, 1);
      if (!saved)
        assert.ok(events.some((e) => e[0] === 'B' && e[1] === 'g-B' && e[2] === 'wait_form_ready'));
      assert.deepEqual(errors, []);
    },
  );
}
test('恢复失败的步骤不能进入可复用脚本库', async (t) => {
  const { runner, ids, pending, agent, task } = await recoveryFixture(t, {
    saved: true,
    failAgain: true,
  });
  runner.start(ids.A);
  await waitUntil(() => pending.length === 1);
  pending[0].gate.resolve();
  await waitUntil(() => !runner.isActive);
  assert.equal(task('A').status, 'uncertain');
  assert.equal(agent.pages.rules().length, 0);
});
