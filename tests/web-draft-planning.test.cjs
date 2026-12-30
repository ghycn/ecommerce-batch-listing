const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../dist-electron/electron/store');
const { WebDrafts } = require('../dist-electron/electron/web-drafts');
const { toTargetProduct } = require('../dist-electron/src/product-links');
const { sanitizeProducts } = require('../dist-electron/electron/product-service');
const { ExecutionError } = require('../dist-electron/electron/execution');

async function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'web-plan-'));
  const store = await Store.open(root);
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const image = await require('../dist-electron/electron/importer').saveImageBytes(
    fs.readFileSync('resources/icon.png'),
    'b.png',
    path.join(root, 'assets'),
  );
  store.saveAssets([image]);
  const products = sanitizeProducts(
    store,
    ['10018', '10029'].map((goodsId, i) =>
      toTargetProduct(
        {
          goodsId,
          title: '管乐器' + i,
          platform: 'taobao',
          brand: '示例',
          price: '9999',
          main: [image],
          detail: [],
          variants: [],
          warnings: [],
        },
        'taobao',
        { category: '西洋吹奏乐器 > 小号', originProvince: '天津', originCity: '天津' },
      ),
    ),
  );
  store.saveProducts(products);
  const shops = Array.from({ length: 5 }, (_, i) => ({
    id: 'order:' + String(i + 1).repeat(64),
    name: '乐器店' + (i + 1),
    platform: 'taobao',
    session: 'saved',
    channel: '千牛',
  }));
  const verifications = [],
    executions = [],
    checks = [];
  const collector = {
    async directory() {
      return { status: 'ready', shops };
    },
    async verifySession(id, verify) {
      const entry = shops.find((s) => s.id === id);
      verifications.push(entry.name);
      const candidate = {
        id: 'candidate',
        name: entry.name,
        platform: entry.platform,
        account: '',
        credentialsSaved: false,
        loginMode: 'browser',
        updatedAt: '2026-12-01T09:10:00Z',
        browserProfile: { provider: 'order-collector', profileId: id },
      };
      await verify(candidate);
      return candidate;
    },
    async check(shop) {
      checks.push(shop.id);
    },
  };
  const registry = {
    forShop: () => ({ verifyLogin: async () => undefined }),
    adapterFor: (shop) => ({
      execute: async (task, target, ctx) => {
        assert.equal(target.id, shop.id);
        assert(task.webDraftOnly && !task.webWarehouseOnly);
        executions.push([target.name, task.code]);
        ctx.patch({
          status: 'succeeded',
          goodsId: '1234',
          saveAttemptedAt: new Date().toISOString(),
        });
      },
    }),
  };
  const drafts = new WebDrafts(
    store,
    root,
    collector,
    registry,
    options.config,
    undefined,
    options.draftOnly,
  );
  const data = (items = products, targets = shops.slice(0, 2)) => ({
    products: items.map(({ id, savedAt }) => ({ id, savedAt })),
    selections: targets.map((s) => ({ shopId: s.id })),
  });
  const wait = async () => {
    for (let i = 0; i < 200 && drafts.busy; i++) await new Promise((r) => setTimeout(r, 5));
    assert(!drafts.busy);
  };
  return {
    root,
    store,
    products,
    shops,
    collector,
    registry,
    drafts,
    verifications,
    checks,
    executions,
    data,
    wait,
  };
}
test('重新保存同一资料只改变时间，不能重复建稿，归档后仍然防重', async (t) => {
  const { drafts, store, products, shops, data, executions, wait } = await fixture(t);
  const one = () => data([products[0]], [shops[0]]);
  const run = await drafts.request('draft-start', one());
  await wait();
  await drafts.request('draft-clear', run.taskIds);
  products[0].savedAt = '2027-01-01T01:01:01.000Z';
  store.saveProducts([products[0]]);
  await assert.rejects(drafts.request('draft-start', one()), /重复/);
  assert.equal(executions.length, 1);
});
test('预检完全只读，按店铺、商品版本及有效价格拦截，批准处理可用项后跳过重复和错店', async (t) => {
  const { drafts, store, products, shops, data, verifications, executions, wait } =
    await fixture(t);
  const one = data([products[0]], [shops[0]]);
  await drafts.request('draft-start', one);
  await wait();
  const next = products[1];
  next.shopId = shops[0].id;
  store.saveProducts([next]);
  const before = verifications.length;
  const plan = await drafts.request('draft-plan', data());
  assert.equal(plan.total, 4);
  assert.equal(plan.ready, 2);
  assert.deepEqual(plan.issues.map((i) => i.kind).sort(), ['blocked', 'duplicate']);
  assert.equal(verifications.length, before);
  assert.equal(store.all('tasks').length, 1);
  const run = await drafts.request('draft-start-ready', data());
  await wait();
  assert.equal(run.taskIds.length, 2);
  assert.equal(run.report.total, 4);
  assert.equal(run.report.issues.length, 2);
  assert.equal(executions.length, 3);
  assert.equal(new Set(executions.map((x) => x.join('|'))).size, 3);
  const retry = await drafts.request('draft-start-ready', data());
  assert.equal(retry.taskIds.length, 0);
  assert.equal(retry.report.issues.length, 4);
  assert.equal(executions.length, 3);
});
test('多店核验同时进行且有上限，一店登录失效其余店不受影响，失败原因可见', async (t) => {
  const { registry, drafts, store, data, products, shops, executions, wait } = await fixture(t);
  let concurrent = 0,
    max = 0;
  registry.forShop = () => ({
    verifyLogin: async (shop) => {
      concurrent++;
      max = Math.max(concurrent, max);
      await new Promise((r) => setTimeout(r, 12));
      concurrent--;
      if (shop.name === shops[0].name) throw new Error('请先完成店铺登录');
    },
  });
  const run = await drafts.request('draft-start-ready', data(products, shops));
  await wait();
  assert.equal(run.taskIds.length, 8);
  assert.equal(run.report.issues.length, 2);
  assert.equal(store.all('shops').length, 4);
  assert.equal(executions.length, 8);
  assert(max > 1 && max <= 3);
  assert(executions.every((x) => x[0] !== shops[0].name));
  assert(
    run.report.issues.every(
      (i) => i.shopId === shops[0].id && i.kind === 'session' && i.reason.includes('登录'),
    ),
  );
  assert.deepEqual((await drafts.request('draft-status', null)).report, run.report);
});
test('准备中更改资料或暂停单店，不能把旧版本或迟到的核验转成写入', async (t) => {
  const { drafts, registry, store, products, shops, data, executions, wait } = await fixture(t);
  const entered = Promise.withResolvers(),
    gate = Promise.withResolvers();
  registry.forShop = () => ({
    verifyLogin: async () => {
      entered.resolve();
      await gate.promise;
    },
  });
  const pending = drafts.request('draft-start-ready', data());
  await entered.promise;
  const stopped = await drafts.request('draft-stop', shops[0].id);
  // 剩余店铺仍在核对。暂停一店不能让前端提前停止查询进度。
  assert.equal(stopped.active, true);
  store.saveProducts([{ ...products[1], savedAt: 'changed' }]);
  gate.resolve();
  const run = await pending;
  await wait();
  assert.equal(run.taskIds.length, 1);
  assert.deepEqual(executions, [[shops[1].name, products[0].code]]);
  assert.equal(run.report.issues.length, 3);
});
test('草稿专用配置从后端拒绝入仓、恢复入仓和伪造批次参数', async (t) => {
  const { drafts, store, data, verifications, executions, products, shops } = await fixture(t, {
    draftOnly: true,
  });
  await assert.rejects(drafts.request('draft-warehouse', data()), /仅.*草稿/);
  await assert.rejects(
    drafts.request('draft-start-ready', { ...data(), publish: true }),
    /有效商品/,
  );
  assert.equal(executions.length, 0);
  assert.equal(verifications.length, 0);
  const shop = {
    ...shops[0],
    browserProfile: { provider: 'order-collector', profileId: shops[0].id },
    loginMode: 'browser',
    account: '',
  };
  store.saveShop(shop, '');
  store.saveTasks([
    {
      id: 'legacy',
      webWarehouseOnly: true,
      shopId: shop.id,
      platform: 'taobao',
      productSnapshot: products[0],
      code: products[0].code,
      status: 'prepared',
      time: new Date().toISOString(),
    },
  ]);
  await assert.rejects(drafts.request('draft-resume', ['legacy']), /仅.*草稿/);
});
test('已经尝试过保存的商品即便价格变更也先核对，不能混入重新建稿', async (t) => {
  const { drafts, store, products, shops, data, verifications } = await fixture(t);
  store.saveTasks([
    {
      id: 'previous',
      webDraftOnly: true,
      shopId: shops[0].id,
      platform: 'taobao',
      productSnapshot: products[0],
      code: products[0].code,
      status: 'uncertain',
      saveAttemptedAt: new Date().toISOString(),
      time: new Date().toISOString(),
    },
  ]);
  products[0].skus[0].single = '200';
  products[0].savedAt = 'new-version';
  store.saveProducts([products[0]]);
  const report = await drafts.request('draft-start-ready', data([products[0]], [shops[0]]));
  assert.equal(report.taskIds.length, 0);
  assert.equal(report.report.issues[0].kind, 'verify');
  assert.equal(report.report.issues[0].taskId, 'previous');
  assert.deepEqual(verifications, []);
});
test('自动腾位是本机显式设置，网页只能改开关，任务不能传入删除目标或直接调用删除', async (t) => {
  const { drafts, data, executions } = await fixture(t);
  assert.equal((await drafts.request('draft-status', null)).autoMakeRoom, false);
  await assert.rejects(drafts.request('draft-make-room', { id: '1' }));
  await assert.rejects(drafts.request('draft-set-auto-room', { enabled: true, id: '1' }));
  await assert.rejects(drafts.request('draft-start-ready', { ...data(), autoMakeRoom: true }));
  assert.equal((await drafts.request('draft-set-auto-room', true)).autoMakeRoom, true);
  assert.equal((await drafts.request('draft-status', null)).autoMakeRoom, true);
  assert.equal((await drafts.request('draft-set-auto-room', false)).autoMakeRoom, false);
  assert.deepEqual(executions, []);
});

test('拼多多网页任务固定核验双编号并走草稿 API，不接收网页入仓或抖店参数', async (t) => {
  const { products, shops, store, drafts, collector, registry, executions, data, wait } =
    await fixture(t);
  const entry = shops[0];
  entry.platform = 'pdd';
  entry.channel = '拼多多';
  const p = products[0];
  p.templateFormat = '运营模板 v3';
  delete p.taobao;
  p.reference = '11000';
  p.shipping = '48小时';
  p.freight = '店铺模板';
  p.skus[0].group = '9998';
  store.saveProducts([p]);
  const input = () => data([p], [entry]);
  const verify = collector.verifySession;
  let identity = { mallId: 22001, userId: 3001 };
  registry.forShop = () => ({ verifyLogin: async () => identity });
  collector.verifySession = (id, cb) =>
    verify(id, async (candidate) => Object.assign(candidate, await cb(candidate)));
  await assert.rejects(drafts.request('draft-warehouse', input()), /仅支持/);
  p.fields = { status: 'publish' };
  store.saveProducts([p]);
  assert.equal((await drafts.request('draft-plan', input())).ready, 0);
  delete p.fields;
  store.saveProducts([p]);
  assert.equal((await drafts.request('draft-plan', input())).ready, 1);
  const s = await drafts.request('draft-start-ready', input());
  await wait();
  assert.equal(s.report.ready, 1, JSON.stringify(s.report.issues));
  assert.equal(executions.length, 1);
  assert.equal(store.all('tasks')[0].executionMode, 'pdd_api');
  assert.equal(store.all('shops')[0].mallId, 22001);
  identity = { mallId: 22002, userId: 3001 };
  p.title = '不同商品';
  p.savedAt = 'new';
  store.saveProducts([p]);
  const next = await drafts.request('draft-start-ready', input());
  assert.equal(next.report.issues[0].kind, 'session');
  assert.equal(executions.length, 1);
});

test('网页单独回查千牛迟到的回执，原页不存在不重开、不建任务，匹配后只更新原记录', async (t) => {
  const { drafts, store, products, shops, data, executions, registry, wait } = await fixture(t, {
    draftOnly: true,
  });
  const input = data([products[0]], [shops[0]]);
  const start = await drafts.request('draft-start-ready', input);
  await wait();
  const id = start.taskIds[0];
  const task = store.all('tasks')[0];
  task.status = 'uncertain';
  task.error = { code: 'save_uncertain', recovery: 'readback', message: '未返回' };
  delete task.goodsId;
  store.updateTask(task);
  let returned = null,
    reads = 0;
  registry.forShop = () => ({
    readDraftReceipt: async (t, shop) => {
      reads++;
      assert.equal(shop.name, t.shopName);
      return returned;
    },
  });
  await assert.rejects(drafts.request('draft-recheck', { id }), /原任务/);
  await assert.rejects(drafts.request('draft-recheck', id), /原|读|工作页|核对/);
  assert.equal(store.all('tasks')[0].status, 'uncertain');
  returned = {
    goodsId: '670090',
    title: '错标题',
    shopName: task.shopName,
    status: '未发布',
    verifiedAt: new Date().toISOString(),
  };
  await assert.rejects(drafts.request('draft-recheck', id), /原|核对|不符/);
  returned.title = task.title;
  const ok = await drafts.request('draft-recheck', id);
  assert.equal(ok.tasks[0].goodsId, '670090');
  assert.equal(ok.tasks[0].status, 'succeeded');
  assert.equal(ok.tasks[0].error, undefined);
  assert.equal(ok.tasks.length, 1);
  assert.equal(executions.length, 1);
  assert.equal(ok.tasks[0].timings.at(-1).step, 'draft_list');
  await assert.rejects(drafts.request('draft-recheck', id), /原|核对/);
  assert.equal(reads, 3);
});
test('已保存未读到编号的旧记录只可回查，归档也不可创建同款', async (t) => {
  const { drafts, store, products, shops, data, registry, wait } = await fixture(t, {
    draftOnly: true,
  });
  const input = data([products[0]], [shops[0]]);
  const original = await drafts.request('draft-start-ready', input);
  await wait();
  const task = store.all('tasks')[0];
  delete task.goodsId;
  store.updateTask(task);
  products[0].title += '换标题';
  products[0].savedAt = 'changed';
  store.saveProducts([products[0]]);
  const plan = await drafts.request('draft-plan', data([products[0]], [shops[0]]));
  assert.equal(plan.issues[0].kind, 'verify');
  registry.forShop = () => ({
    readDraftReceipt: async () => ({
      goodsId: '6789',
      title: task.title,
      shopName: task.shopName,
      status: '草稿',
      verifiedAt: new Date().toISOString(),
    }),
  });
  assert.equal(
    (await drafts.request('draft-recheck', original.taskIds[0])).tasks[0].goodsId,
    '6789',
  );
});

test('没有可操作目标的页面异常、身份验证和平台容量问题不应等待 CLI，也不自动再跑', async (t) => {
  const { ModelClient } = require('../dist-electron/electron/model-client');
  let calls = 0;
  t.mock.method(ModelClient.prototype, 'complete', async () => {
    calls++;
    throw Error('unexpected call');
  });
  for (const message of [
    '离开本页会丢弃未保存的修改',
    '商品必填项未填，请完善资料',
    '页面需要身份验证',
    '此类目草稿已达上限',
    '店铺未开通权限',
    '没有定位到主图上传控件',
  ]) {
    const { drafts, registry, products, shops, data, wait, store } = await fixture(t, {
      draftOnly: true,
      config: {
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'test',
        apiKey: '',
        autoReadPage: true,
        autoDiagnose: true,
        autoRecover: true,
      },
    });
    let attempts = 0;
    registry.forShop = () => ({
      verifyLogin: async () => {},
      inspectDiagnosis: async () => ({ available: false }),
    });
    registry.adapterFor = () => ({
      async execute() {
        attempts++;
        throw new ExecutionError('form_changed', message, 'inspect_form');
      },
    });
    await drafts.request('draft-start-ready', data([products[0]], [shops[0]]));
    await wait();
    assert.equal(attempts, 1);
    assert.equal(calls, 0, message);
    assert(
      store.all('tasks')[0].agentDiagnosis?.summary ||
        store.all('tasks')[0].logs.some((l) => l.message.includes('本机')),
    );
  }
});

test('规格矩阵残缺、原图被改、店铺名称冲突均在登录前按件拦截', async (t) => {
  const { products, store, shops, root, data, drafts, verifications } = await fixture(t);
  const [a, b] = products;
  a.skus = ['红-S', '蓝-M'].map((value) => {
    const [color, size] = value.split('-');
    return {
      ...a.skus[0],
      spec: value,
      options: [
        { name: '颜色', value: color },
        { name: '尺码', value: size },
      ],
    };
  });
  b.expectedShop = '与实际不同的专属店铺';
  store.saveProducts([a, b]);
  const first = await drafts.request('draft-plan', data([a, b], [shops[0]]));
  assert.equal(first.ready, 0);
  assert.match(first.issues[0].reason, /组合/);
  assert.match(first.issues[1].reason, /店铺/);
  b.expectedShop = '';
  store.saveProducts([b]);
  const id = b.images[b.main[0]].id;
  fs.writeFileSync(path.join(root, 'assets', id), Buffer.from('bad'));
  const res = await drafts.request('draft-start-ready', data([b], [shops[0]]));
  assert.equal(res.report.ready, 0);
  assert.match(res.report.issues[0].reason, /图片/);
  assert(!res.report.issues[0].reason.includes(root));
  assert.deepEqual(verifications, []);
});
test('两个来源资料指向同一淘宝或天猫商品，批内及改码再导入同店只建一份', async (t) => {
  const { products, store, shops, data, drafts, wait, executions } = await fixture(t);
  const [a, b] = products;
  a.transfer = {
    source: 'taobao',
    sourceId: '50999999',
    category: '乐器 > 小号',
    automatic: false,
  };
  b.transfer = { ...a.transfer, source: 'tmall' };
  store.saveProducts([a, b]);
  const first = await drafts.request('draft-start-ready', data([a, b], [shops[0]]));
  await wait();
  assert.equal(first.report.ready, 1);
  assert.equal(first.report.issues[0].kind, 'duplicate');
  assert.equal(executions.length, 1);
  const second = await drafts.request('draft-plan', data([b], [shops[0], shops[1]]));
  assert.equal(second.ready, 1);
  assert.equal(second.issues[0].shopId, shops[0].id);
});
test('已确认腾位会解除被移除的旧编号防重，待核对状态仍然拦截', async (t) => {
  const { products, store, shops, data, drafts, wait } = await fixture(t);
  const input = data([products[0]], [shops[0]]);
  await drafts.request('draft-start-ready', input);
  await wait();
  const orig = store.all('tasks')[0];
  const x = {
    ...orig,
    id: 'cleanup',
    code: 'CLEAN',
    productSnapshot: { ...products[1], id: 'other' },
    goodsId: '861',
    draftCleanup: { state: 'pending', id: orig.goodsId },
  };
  store.saveTasks([x]);
  assert.equal((await drafts.request('draft-plan', input)).ready, 0);
  x.draftCleanup.state = 'removed';
  store.updateTask(x);
  assert.equal((await drafts.request('draft-plan', input)).ready, 1);
});

test('四平台混合商品只送到相应后台，不生成交叉错配的任务，少选一平台有明确提示', async (t) => {
  const { products, store, shops, data, drafts, wait, executions, registry, collector } =
    await fixture(t, { draftOnly: true });
  const image = products[0].images[products[0].main[0]];
  const targets = ['taobao', 'pdd', 'jd', 'douyin'];
  const batch = sanitizeProducts(
    store,
    targets.map((target, i) => {
      shops[i].platform = target;
      const main =
        target === 'douyin'
          ? [image, { ...image, name: 'd1.png' }, { ...image, name: 'd2.png' }]
          : [image];
      return toTargetProduct(
        {
          platform: 'tmall',
          goodsId: '886603399',
          sourceCategory: '办公用品 > 收纳包',
          title: '纯棉帆布便携式文具笔袋学生用品收纳包',
          brand: '示例',
          price: '99',
          variants: [],
          warnings: [],
          main,
          detail: [{ ...image, name: 'd.png' }],
        },
        target,
        {
          autoCategory: true,
          stock: '0',
          reference: '119',
          shipping: '48小时',
          freight: '目标模板',
          originProvince: '天津',
          originCity: '天津',
        },
      );
    }),
  );
  store.saveProducts(batch);
  const verify = collector.verifySession;
  collector.verifySession = (id, cb) =>
    verify(id, async (candidate) => Object.assign(candidate, await cb(candidate)));
  registry.forShop = () => ({
    verifyLogin: async (s) =>
      s.platform === 'douyin'
        ? { douyinShopId: '323' }
        : s.platform === 'pdd'
          ? { userId: 3, mallId: 93 }
          : {},
  });
  const partial = await drafts.request('draft-plan', data(batch, shops.slice(0, 3)));
  assert.equal(partial.ready, 3, JSON.stringify(partial.issues));
  assert.equal(partial.total, 4);
  assert.equal(partial.issues[0].kind, 'unselected');
  const started = await drafts.request('draft-start-ready', data(batch, shops.slice(0, 4)));
  await wait();
  assert.equal(started.report.total, 4);
  assert.equal(started.report.issues.length, 0);
  assert.equal(executions.length, 4);
  for (const [i, p] of batch.entries())
    assert(executions.some(([name, code]) => name === shops[i].name && code === p.code));
});

test('同店批量建任务复用最终核对时的资料快照，逐件沿用独立的任务且不重复读整个商品库', async (t) => {
  const { store, products, drafts, shops, data } = await fixture(t, { draftOnly: true });
  const rows = Array.from({ length: 30 }, (_, i) => ({
    ...products[0],
    id: require('node:crypto').randomUUID(),
    code: 'BATCH-' + i,
    title: '乐器商品' + i,
  }));
  store.saveProducts(rows);
  const all = store.all.bind(store);
  let reads = 0;
  store.all = (kind, ...args) => {
    if (kind === 'products') reads++;
    return all(kind, ...args);
  };
  const start = drafts.runner.start.bind(drafts.runner);
  drafts.runner.start = () => {};
  const result = await drafts.request('draft-start-ready', data(rows, [shops[0]]));
  drafts.runner.start = start;
  assert.equal(result.taskIds.length, 30);
  assert.equal(new Set(result.taskIds).size, 30);
  assert(reads <= 3, '建任务读商品库次数 ' + reads);
});

test('选店时仅使用有真实回执且一致的本店物流信息，空省市沿用天津，同批另一店不套用，不改商品库', async (t) => {
  const { store, products, shops, drafts, data, wait } = await fixture(t, { draftOnly: true });
  const p = structuredClone(products[0]);
  Object.assign(p.taobao, { originProvince: '', originCity: '' });
  p.transfer = { source: 'tmall', sourceId: '77522', category: '乐器 > 小号', automatic: false };
  p.freight = '';
  store.saveProducts([p]);
  const past = structuredClone(products[1]);
  past.freight = '系统模板-商家默认模板';
  const good = {
    id: require('node:crypto').randomUUID(),
    shopName: shops[0].name,
    shopId: shops[0].id,
    platform: 'taobao',
    webDraftOnly: true,
    goodsId: '871',
    code: past.code,
    title: past.title,
    status: 'succeeded',
    time: '2026-12-20T08:00:00.000Z',
    productSnapshot: past,
    backendChecks: ['identity', 'freight', 'shipping'].map((key) => ({ key, status: 'passed' })),
    result: {
      goodsId: '871',
      shopName: shops[0].name,
      title: past.title,
      verifiedAt: '2026-12-20T08:01:00.000Z',
    },
  };
  store.saveTasks([good]);
  for (const patch of [
    { status: 'uncertain' },
    { webDraftOnly: false },
    { clearedAt: '2026-12-22T11:00:00Z' },
    { result: null },
    { backendChecks: [] },
    { result: { ...good.result, shopName: '他店' } },
    { result: { ...good.result, goodsId: '992' } },
  ]) {
    store.updateTask({ ...good, ...patch });
    assert.equal(
      (await drafts.request('draft-plan', data([p], [shops[0]]))).ready,
      0,
      JSON.stringify(patch),
    );
  }
  store.updateTask(good);
  const batch = data([p], shops.slice(0, 2));
  const plan = await drafts.request('draft-plan', batch);
  assert.equal(plan.ready, 1, JSON.stringify(plan));
  assert.equal(plan.issues.length, 1);
  assert.equal(plan.issues[0].shopId, shops[1].id);
  assert.deepEqual(plan.defaults?.[0], {
    shopId: shops[0].id,
    shopName: shops[0].name,
    productId: p.id,
    code: p.code,
    origin: '天津 / 天津',
    freight: past.freight,
  });
  const changed = {
    ...good,
    id: require('node:crypto').randomUUID(),
    goodsId: '872',
    result: { ...good.result, goodsId: '872' },
    productSnapshot: {
      ...past,
      taobao: { ...past.taobao, originCity: '北京', originProvince: '北京' },
    },
  };
  store.saveTasks([changed]);
  assert.equal((await drafts.request('draft-plan', batch)).ready, 0);
  changed.clearedAt = '2026-12-22T11:15:00Z';
  store.updateTask(changed);
  const result = await drafts.request('draft-start-ready', batch);
  await wait();
  assert.equal(result.taskIds.length, 1);
  const saved = store.all('tasks').find((t) => t.id === result.taskIds[0]);
  assert.equal(saved.productSnapshot.taobao.originCity, '天津');
  assert.equal(saved.productSnapshot.freight, past.freight);
  assert.deepEqual(saved.draftDefaults, plan.defaults[0]);
  const original = store.all('products').find((x) => x.id === p.id);
  assert.equal(original.freight, '');
  assert.equal(original.taobao.originCity, '');
});

test('物流复用不覆盖手填值或半份地址，拼多多与抖店运费只能复用同类目，不能复制其他商品的销售事实', () => {
  const { resolveDraftDelivery } = require('../dist-electron/electron/draft-planning');
  const shop = { id: 'order:X', name: '示例店', platform: 'douyin' };
  const p = {
    transfer: { source: 'jd', sourceId: '777', category: '女装 > 衬衫', automatic: true },
    category: '',
    freight: '',
    brand: '',
    skus: [{ stock: '0', single: '18' }],
  };
  const task = {
    id: '001',
    shopId: shop.id,
    shopName: shop.name,
    platform: shop.platform,
    webDraftOnly: true,
    goodsId: '9132',
    status: 'succeeded',
    result: {
      goodsId: '9132',
      shopName: '示例店',
      title: '棉衬衫',
      verifiedAt: '2026-10-01T08:30:00Z',
    },
    productSnapshot: {
      title: '棉衬衫',
      transfer: { source: 'jd', category: '女装 > 衬衫' },
      brand: '别的',
      freight: '本店包邮',
      skus: [{ stock: '6', single: '100' }],
    },
    backendChecks: [{ key: 'freight_id', status: 'passed' }],
  };
  assert.equal(resolveDraftDelivery(p, shop, [task]).product.freight, '本店包邮');
  assert.deepEqual(resolveDraftDelivery(p, shop, [task]).product.skus, p.skus);
  assert.equal(resolveDraftDelivery(p, shop, [task]).product.brand, '');
  assert.equal(
    resolveDraftDelivery({ ...p, freight: '用户手填' }, shop, [task]).product.freight,
    '用户手填',
  );
  assert.equal(
    resolveDraftDelivery({ ...p, transfer: { ...p.transfer, category: '食品' } }, shop, [task])
      .product.freight,
    '',
  );
  const half = {
    ...p,
    taobao: {
      originProvince: '福建省',
      originCity: '',
      extractWay: '邮寄',
      freightBearer: '卖家承担',
    },
  };
  const tb = {
    ...task,
    platform: 'taobao',
    backendChecks: [{ key: 'shipping', status: 'passed' }],
    productSnapshot: {
      ...task.productSnapshot,
      taobao: { ...half.taobao, originProvince: '浙江省', originCity: '杭州' },
    },
  };
  assert.equal(
    resolveDraftDelivery(half, { ...shop, platform: 'taobao' }, [tb]).product.taobao.originCity,
    '',
  );
});

test('扩展页只汇总本店候选、启用类目和本地等待策略，不泄露商品属性、店铺编号或路径', async (t) => {
  const { root, store, drafts, shops } = await fixture(t, {
    draftOnly: true,
    config: { autoLocate: true, autoAdaptNewCategory: true, autoActivateVerified: true },
  });
  const { CategoryRecipeStore } = require('../dist-electron/electron/category-attribute-agent');
  const shop = shops[0];
  store.saveShop(
    {
      ...shop,
      account: 'SECRET_NAME',
      updatedAt: 'test',
      loginMode: 'browser',
      browserProfile: { provider: 'order-collector', profileId: shop.id },
    },
    '',
  );
  const recipes = new CategoryRecipeStore(path.join(root, 'draft-learning', shop.id.slice(6)));
  for (const state of ['candidate', 'active'])
    recipes.save({
      platform: 'taobao',
      version: 1,
      categoryKey: state,
      categoryPath: '实物私有名称',
      status: state,
      fieldAliases: { 面料: '材质' },
      optionAliases: {},
      extractors: [],
      safeDefaults: {},
      manualRequired: [],
      updatedAt: new Date().toISOString(),
    });
  const info = drafts.learningSummary();
  assert.equal(info.waitLimitMs, 10000);
  assert.equal(info.categoryMapping, true);
  assert.equal(info.categoryMatch, true);
  assert.deepEqual(info.shops, [
    { name: shop.name, platform: 'taobao', candidate: 1, active: 1, verified: 0 },
  ]);
  assert(!JSON.stringify(info).includes(root));
  assert(!JSON.stringify(info).includes(shop.id));
  assert.doesNotMatch(JSON.stringify(info), /SECRET_NAME|私有名称|面料|材质/);
});

test('四种来源 × 四个后台完整批次经过本机素材校验、分店预检、类目、规格、任务和回执，重跑零次执行', async (t) => {
  const { root, store, shops, data, drafts, wait, registry, collector } = await fixture(t, {
    draftOnly: true,
  });
  const { makeTransferBatch } = require('../dist-electron/src/product-links');
  const { linkTarget } = require('../dist-electron/src/domain');
  const { saveImageBytes } = require('../dist-electron/electron/importer');
  const { deflateSync, crc32 } = require('node:zlib');
  function image(color) {
    const chunk = (tag, raw) => {
      const n = Buffer.alloc(4),
        name = Buffer.from(tag),
        crc = Buffer.alloc(4);
      n.writeUInt32BE(raw.length);
      crc.writeUInt32BE(crc32(Buffer.concat([name, raw])));
      return Buffer.concat([n, name, raw, crc]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(800, 0);
    header.writeUInt32BE(800, 4);
    header[8] = 8;
    const pixels = Buffer.alloc(801 * 800, color);
    for (let i = 0; i < 800; i++) pixels[801 * i] = 0;
    return Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(pixels)),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  }
  const assets = await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      saveImageBytes(image(i + 1), '1.png', path.join(root, 'assets')),
    ),
  );
  store.saveAssets(assets);
  const sources = ['pdd', 'taobao', 'tmall', 'jd'];
  const targets = ['taobao', 'jd', 'pdd', 'douyin'];
  const deliveries = {};
  targets.forEach((target, i) => {
    shops[i].platform = target;
    deliveries[target] = {
      originProvince: '天津',
      originCity: '天津',
      reference: '159.00',
      shipping: '48小时',
      freight: target + '-本店模板',
    };
  });
  const batch = makeTransferBatch(
    sources.map((platform, i) => ({
      goodsId: '7906200' + i,
      platform,
      sourceCategory: '办公用品 > 学生用品 > 收纳包',
      title: '纯棉帆布双层大容量文具笔袋学生收纳包',
      brand: '示例',
      price: '',
      main: assets.slice(0, 3),
      detail: assets.slice(3, 28),
      warnings: [],
      variants: ['墨绿', '砖红'].map((color, j) => ({
        sourceId: i + '0' + j,
        options: [{ name: '颜色分类', value: color }],
        price: j ? '129.90' : '99.10',
        image: assets[28 + j],
      })),
    })),
    deliveries,
    '0',
  );
  const products = sanitizeProducts(store, batch);
  store.saveProducts(products);
  const verified = collector.verifySession;
  collector.verifySession = (id, cb) =>
    verified(id, async (candidate) => Object.assign(candidate, await cb(candidate)));
  registry.forShop = () => ({
    verifyLogin: async (s) =>
      s.platform === 'douyin'
        ? { douyinShopId: '333' }
        : s.platform === 'pdd'
          ? { userId: 8, mallId: 88 }
          : {},
  });
  const called = new Set();
  registry.adapterFor = (shop) => ({
    async execute(t, row, c) {
      const p = t.productSnapshot;
      assert.equal(linkTarget(p), shop.platform);
      assert.equal(t.shopId, row.id);
      const pair = p.transfer.source + '-' + shop.platform;
      assert(!called.has(pair));
      called.add(pair);
      assert(c.categoryRoute.automatic);
      const result = await c.categoryRoute.choose(['其他 > 手机壳', '文具 > 收纳包']);
      c.categoryRoute.confirm(result.path);
      assert.equal(t.categoryMatch.path, '文具 > 收纳包');
      assert.deepEqual(
        p.main.map((name) => p.images[name].id),
        assets.slice(0, 3).map((a) => a.id),
      );
      assert.deepEqual(
        p.detail.map((name) => p.images[name].id),
        assets.slice(3, 28).map((a) => a.id),
      );
      assert.deepEqual(
        p.skus.map((s) => [s.options[0].value, s.single, s.stock, p.images[s.image].id]),
        [
          ['墨绿', '99.10', '0', assets[28].id],
          ['砖红', '129.90', '0', assets[29].id],
        ],
      );
      assert.equal(p.freight, shop.platform + '-本店模板');
      const goodsId = String(2300 + called.size);
      c.patch({
        saveAttemptedAt: new Date().toISOString(),
        goodsId,
        status: 'succeeded',
        result: {
          shopName: t.shopName,
          goodsId,
          title: t.title,
          status: '已核对',
          verifiedAt: new Date().toISOString(),
        },
      });
    },
  });
  const input = data(products, shops.slice(0, 4));
  const plan = await drafts.request('draft-plan', input);
  assert.equal(plan.ready, 16, JSON.stringify(plan.issues.slice(0, 4)));
  const result = await drafts.request('draft-start-ready', input);
  await wait();
  assert.equal(result.taskIds.length, 16);
  const tasks = store.all('tasks');
  assert.equal(tasks.length, 16);
  for (const tsk of tasks) assert.equal(tsk.status, 'succeeded', tsk.error?.message);
  assert.deepEqual(
    [...called].sort(),
    sources.flatMap((source) => targets.map((target) => source + '-' + target)).sort(),
  );
  assert(
    tasks.every((t) => t.webDraftOnly && !t.webWarehouseOnly && t.draftAssistance.requests === 0),
  );
  const retry = await drafts.request('draft-start-ready', input);
  assert.equal(retry.report.ready, 0);
  assert.equal(retry.report.issues.length, 16);
  assert(retry.report.issues.every((i) => i.kind === 'duplicate'));
  assert.equal(store.all('tasks').length, 16);
});

test('拼多多分配编号后即使归档也只能找回原任务，不能重复申请编号', () => {
  const { draftConflict } = require('../dist-electron/electron/draft-planning');
  const product = {
    id: 'local',
    code: 'X',
    savedAt: 'new',
    transfer: { source: 'taobao', sourceId: '87651' },
  };
  const original = {
    shopId: 's',
    id: 'first',
    status: 'awaiting_user',
    webDraftOnly: true,
    platform: 'pdd',
    executionMode: 'pdd_api',
    productSnapshot: product,
    code: 'X',
    clearedAt: 'date',
    apiDraft: { createAttemptedAt: 'date' },
  };
  const reimport = { ...product, id: 'clone', code: 'Y' };
  const conflict = (task) => draftConflict([task], 's', reimport);
  assert.equal(conflict(original)?.kind, 'verify');
  assert.equal(conflict(original)?.taskId, original.id);
  const allocated = {
    ...original,
    goodsId: '54921',
    apiDraft: { ...original.apiDraft, commitId: '65523' },
  };
  assert.equal(conflict(allocated)?.kind, 'resume');
  assert.equal(draftConflict([allocated], 's', reimport, false, original.id), undefined);
  assert.equal(draftConflict([allocated], 'other', product), undefined);
  assert.equal(conflict({ ...original, apiDraft: undefined }), undefined);
  assert.equal(conflict({ ...allocated, status: 'succeeded' })?.kind, 'duplicate');
});
test('千牛腾位已发出但任务尚未完成，清理记录后仍从原任务核对，不重建任务', async (t) => {
  const { drafts, store, products, shops, data, executions, verifications } = await fixture(t);
  const p = products[0];
  const row = {
    id: 'prior',
    shopId: shops[0].id,
    platform: 'taobao',
    webDraftOnly: true,
    productSnapshot: p,
    code: p.code,
    status: 'awaiting_user',
    time: new Date().toISOString(),
    draftCleanup: { state: 'pending', id: '8251', category: '500' },
  };
  store.saveTasks([row]);
  await drafts.request('draft-clear', [row.id]);
  const input = data([p], [shops[0], shops[1]]);
  for (const state of ['pending', 'uncertain', 'removed', 'backed_up']) {
    const current = store.all('tasks')[0];
    current.draftCleanup.state = state;
    store.updateTask(current);
    const plan = await drafts.request('draft-plan', input);
    assert.equal(plan.ready, state === 'backed_up' ? 2 : 1, state);
    if (state === 'backed_up') continue;
    assert.equal(plan.issues[0].taskId, row.id);
    assert.equal(plan.issues[0].kind, state === 'removed' ? 'resume' : 'verify');
    assert.equal(plan.issues[0].shopId, shops[0].id);
  }
  assert.deepEqual(executions, []);
  assert.deepEqual(verifications, []);
});

test('已重复、店铺失效和资料过期的项跳过图片读盘，合格商品多店只检查一次', async (t) => {
  const { products, shops, drafts, data, wait } = await fixture(t);
  const [a, b] = products;
  const importer = require('../dist-electron/electron/importer');
  await drafts.request('draft-start-ready', data([a], [shops[0]]));
  await wait();
  const check = t.mock.method(importer, 'validateLocalImageFiles');
  const repeat = await drafts.request('draft-plan', data([a], [shops[0]]));
  assert.equal(repeat.issues[0].kind, 'duplicate');
  assert.equal(check.mock.callCount(), 0);
  const changed = data([b], [shops[0]]);
  changed.products[0].savedAt = 'old-version';
  assert.equal((await drafts.request('draft-plan', changed)).ready, 0);
  shops[1].session = 'missing';
  assert.equal((await drafts.request('draft-plan', data([b], [shops[1]]))).ready, 0);
  assert.equal(check.mock.callCount(), 0);
  assert.equal((await drafts.request('draft-plan', data([b], [shops[0], shops[2]]))).ready, 2);
  assert.equal(check.mock.callCount(), 1);
});

test('同批相同来源的第一份图片失效，不能占用第二份完整资料的可执行名额', async (t) => {
  const { products, shops, store, drafts, data, wait, executions } = await fixture(t);
  const [a, b] = products;
  b.transfer = { ...a.transfer };
  a.images[a.main[0]] = { ...a.images[a.main[0]], id: 'f'.repeat(64) };
  store.saveProducts([a, b]);
  const plan = await drafts.request('draft-start-ready', data([a, b], [shops[0]]));
  await wait();
  assert.equal(plan.report.ready, 1);
  assert.equal(plan.report.issues[0].productId, a.id);
  assert.match(plan.report.issues[0].reason, /图片/);
  assert.equal(executions.length, 1);
  assert.equal(store.all('tasks')[0].productSnapshot.id, b.id);
});
