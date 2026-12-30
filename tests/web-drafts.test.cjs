const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Store } = require('../dist-electron/electron/store');
const { WebDrafts } = require('../dist-electron/electron/web-drafts');
const { toTargetProduct } = require('../dist-electron/src/product-links');
const { sanitizeProducts } = require('../dist-electron/electron/product-service');
const { saveTaobaoWebDraft } = require('../dist-electron/electron/platforms/taobao-web-draft');

async function setup(t, platform = 'taobao', agentConfig) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drafts-web-'));
  const store = await Store.open(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const img = {
    id: 'a'.repeat(64),
    name: 'a.jpg',
    bytes: 2048,
    width: 800,
    height: 800,
    url: 'media://asset/' + 'a'.repeat(64),
  };
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets', img.id), 'test');
  store.saveAssets([img]);
  const item = {
    platform: 'pdd',
    goodsId: '12345679',
    title: '旅行收纳包',
    brand: '示例',
    price: '19.90',
    main: [img],
    detail: [],
    variants: [],
    warnings: [],
  };
  const p = toTargetProduct(item, platform, {
    originProvince: '山东',
    originCity: '青岛',
    category: '收纳包',
    freight: '包邮',
  });
  const [product] = sanitizeProducts(store, [p]);
  store.saveProducts([product]);
  const shopId = 'order:' + '1'.repeat(64);
  const data = {
    products: [{ id: product.id, savedAt: product.savedAt }],
    selections: [{ shopId }],
  };
  const events = [];
  const collector = {
    async verifySession(id, verify) {
      if (id !== shopId) throw Error('店铺停用');
      const shop = {
        name: '目标店',
        account: '',
        platform,
        loginMode: 'browser',
        updatedAt: product.savedAt,
        browserProfile: { provider: 'order-collector', profileId: id },
      };
      const identity = await verify(shop);
      return { ...shop, ...identity };
    },
    async check() {
      events.push('check');
    },
  };
  const registry = {
    forShop: () => ({
      verifyLogin: async (s, mode) => {
        events.push(mode);
        return platform === 'douyin' ? { douyinShopId: '12345' } : {};
      },
    }),
    adapterFor: () => ({
      execute: async (task, shop, ctx) => {
        events.push('execute');
        assert.equal(task.webDraftOnly, true);
        assert.equal(shop.id, shopId);
        assert.equal(task.executionMode, platform === 'douyin' ? 'douyin_api' : undefined);
        ctx.patch({
          saveAttemptedAt: new Date().toISOString(),
          status: 'succeeded',
          formUrl: 'private',
        });
      },
    }),
  };
  const drafts = new WebDrafts(store, dir, collector, registry, agentConfig);
  return { store, data, drafts, product, events, registry, collector };
}
for (const platform of ['taobao', 'douyin', 'jd']) {
  test(platform + ' 网页按已保存的版本建稿，保留执行结果，拒绝同一版本重复保存', async (t) => {
    const { drafts, data, store, events } = await setup(t, platform);
    const started = await drafts.request('draft-start', data);
    assert.equal(started.taskIds.length, 1);
    await new Promise((r) => setImmediate(r));
    const result = await drafts.request('draft-status', null);
    assert.equal(result.active, false);
    assert.deepEqual(events, ['check', 'check', 'execute']);
    assert.equal(result.tasks[0].status, 'succeeded', JSON.stringify(result.tasks[0].error));
    assert.equal(result.tasks[0].formUrl, undefined);
    assert.equal(result.tasks[0].shopSnapshot, undefined);
    assert.equal(store.secret(data.selections[0].shopId), '');
    await assert.rejects(drafts.request('draft-start', data), /重复/);
    await assert.rejects(drafts.request('draft-resume', started.taskIds));
    assert.equal(events.filter((x) => x === 'execute').length, 1);
  });
}
test('淘宝 25 张详情仅网页草稿接受，入仓仍按普通模板上限校验', async (t) => {
  const { drafts, data, product, store } = await setup(t);
  const image = Object.values(product.images)[0];
  product.detail = Array.from({ length: 25 }, (_, i) => 'd' + i + '.jpg');
  for (const name of product.detail) product.images[name] = { ...image, name };
  store.saveProducts([product]);
  await assert.rejects(drafts.request('draft-warehouse', data), /补充完整/);
  await drafts.request('draft-start', data);
  await new Promise((r) => setImmediate(r));
  const task = store.all('tasks')[0];
  assert.equal(task.status, 'succeeded', task.error?.message);
  assert.equal(task.webDraftOnly, true);
  assert.equal(task.webWarehouseOnly, undefined);
  assert.deepEqual(task.productSnapshot.detail, product.detail);
});
test('未通过所有店铺核验、商品版本过期、额外发布参数或定时上架均不创建任务', async (t) => {
  const { drafts, data, product, store, events } = await setup(t);
  await assert.rejects(drafts.request('draft-publish', data));
  await assert.rejects(drafts.request('draft-start', { ...data, publish: true }));
  await assert.rejects(
    drafts.request('draft-start', {
      ...data,
      selections: [...data.selections, { shopId: 'order:' + '2'.repeat(64) }],
    }),
    /停用/,
  );
  await assert.rejects(
    drafts.request('draft-start', { ...data, products: [{ id: product.id, savedAt: 'old' }] }),
    /变化/,
  );
  for (const shelfTime of ['立刻上架', '定时上架']) {
    product.taobao.shelfTime = shelfTime;
    store.saveProducts([product]);
    await assert.rejects(drafts.request('draft-start', data), /禁止/);
  }
  assert.equal(events.includes('execute'), false);
  assert.deepEqual(store.all('tasks'), []);
});
test('抖店拒绝自定义上架状态', async (t) => {
  const { drafts, data, product, store } = await setup(t, 'douyin');
  store.saveProducts([{ ...product, sale: { start_sale_type: 1 } }]);
  await assert.rejects(drafts.request('draft-start', data), /覆盖/);
  assert.deepEqual(store.all('tasks'), []);
});
test('千牛仅点击唯一草稿按钮，必须收到新成功提示，禁止提交、发布、重复点击和错选时间', async () => {
  const clicks = [];
  let labels,
    receipt = '',
    shelf = '放入仓库',
    showSuccess = true;
  const visible = { getClientRects: () => [{}], closest: () => null, matches: () => false };
  const ctx = {
    location: { origin: 'https://item.upload.taobao.com' },
    getComputedStyle: () => ({ visibility: 'visible' }),
    HTMLButtonElement: class {},
    document: {
      querySelector: () => ({ closest: () => ({ innerText: shelf }) }),
      querySelectorAll: (s) =>
        s.startsWith('button')
          ? labels.map((innerText) => ({
              ...visible,
              innerText,
              click() {
                clicks.push(innerText);
                if (showSuccess) receipt = '草稿保存成功';
              },
            }))
          : [{ ...visible, innerText: receipt }],
    },
  };
  const bridge = {
    eval: async (code) => vm.runInNewContext(code, ctx),
    wait: async (check) => {
      if (!(await check())) throw Error('未确认');
    },
  };
  const save = () =>
    saveTaobaoWebDraft(
      bridge,
      () => {},
      () => clicks.push('mark'),
    );
  for (labels of [['提交', '立即发布'], ['保存草稿', '存为草稿'], ['保存草稿并发布']])
    await assert.rejects(save());
  labels = ['提交', '保存草稿', '发布'];
  shelf = '立刻上架';
  await assert.rejects(save());
  assert.deepEqual(clicks, []);
  shelf = '放入仓库';
  await save();
  await assert.rejects(save());
  assert.deepEqual(clicks, ['mark', '保存草稿']);
  receipt = '';
  showSuccess = false;
  await assert.rejects(save(), /未确认/);
  assert.deepEqual(clicks, ['mark', '保存草稿', 'mark', '保存草稿']);
});

test('京麦网页任务只允许显式保存草稿，禁止待售和直接上架', async (t) => {
  const { drafts, data, product, store, events } = await setup(t, 'jd');
  for (const shelfTime of ['放入待售', '立即上架', '']) {
    store.saveProducts([{ ...product, jd: { ...product.jd, shelfTime } }]);
    await assert.rejects(drafts.request('draft-start', data), /保存草稿/);
  }
  assert.equal(events.includes('execute'), false);
  assert.deepEqual(store.all('tasks'), []);
});

for (const platform of ['taobao', 'jd']) {
  test(platform + ' 网页入仓需独立操作，只变更快照，保留原资料', async (t) => {
    const { drafts, data, registry, store, product } = await setup(t, platform);
    registry.adapterFor = () => ({
      execute: async (task, shop, ctx) => ctx.patch({ status: 'succeeded' }),
    });
    await assert.rejects(drafts.request('draft-start', { ...data, warehouse: true }), /有效商品/);
    await drafts.request('draft-warehouse', data);
    await new Promise((r) => setImmediate(r));
    const {
      tasks: [task],
    } = await drafts.request('draft-status', null);
    assert.equal(task.status, 'succeeded');
    assert.equal(task.webWarehouseOnly, true);
    assert.equal(task.webDraftOnly, undefined);
    assert.equal(
      task.productSnapshot[platform].shelfTime,
      platform === 'jd' ? '放入待售' : '放入仓库',
    );
    assert.deepEqual(store.all('products')[0][platform], product[platform]);
    await assert.rejects(drafts.request('draft-warehouse', data), /重复/);
  });
}
test('拒绝抖店入仓、京麦立即上架及未明确指定方式的任务', async (t) => {
  const dy = await setup(t, 'douyin');
  await assert.rejects(dy.drafts.request('draft-warehouse', dy.data), /入仓/);
  const { drafts, data, store, product } = await setup(t, 'jd');
  for (const shelfTime of ['立即上架', '']) {
    store.saveProducts([{ ...product, jd: { ...product.jd, shelfTime } }]);
    await assert.rejects(drafts.request('draft-warehouse', data), /待售/);
  }
  assert.deepEqual(store.all('tasks'), []);
});

test('千牛仅允许当前新品且明确放入仓库时点击唯一的提交按钮', () => {
  const { warehouseAction } = require('../dist-electron/electron/platforms/taobao-web-draft');
  let clicks = 0;
  const el = { getClientRects: () => [{}], matches: () => false, closest: () => null };
  const label = { ...el, innerText: '放入仓库' };
  const radio = { closest: () => label };
  const button = { ...el, innerText: '提交宝贝信息', click: () => clicks++ };
  const fields = {
    '#sell-field-title input': [{ ...el, value: '商品' }],
    '#sell-field-outerId input': [{ ...el, value: 'A01' }],
    '#sell-field-startTime input[type=radio]:checked, #sell-field-shelfTime input[type=radio]:checked':
      [radio],
    'button,[role=button]': [button],
  };
  let url = 'https://item.upload.taobao.com/sell/v2/publish.htm?catId=123';
  const run = () =>
    vm.runInNewContext('(' + warehouseAction.toString() + ')(true,"商品","A01")', {
      URL,
      location: new URL(url),
      getComputedStyle: () => ({ visibility: 'visible' }),
      document: { querySelectorAll: (k) => fields[k] || [] },
    });
  assert.equal(run(), true);
  label.innerText = '立刻上架';
  assert.equal(run(), false);
  label.innerText = '放入仓库';
  button.innerText = '提交并发布';
  assert.equal(run(), false);
  button.innerText = '提交宝贝信息';
  url += '&itemId=123';
  assert.equal(run(), false);
  url = 'https://item.upload.taobao.com/sell/v2/publish.htm';
  fields['#sell-field-title input'][0].value = '其他商品';
  assert.equal(run(), false);
  fields['#sell-field-title input'][0].value = '商品';
  fields['button,[role=button]'].push(button);
  assert.equal(run(), false);
  assert.equal(clicks, 1);
});

test('切换平台以当前模板为准，旧采集来源不能覆盖京东或淘宝的选择', () => {
  const {
    isJdProduct,
    isDouyinProduct,
    linkTarget,
    TAOBAO_TEMPLATE_FORMAT,
    JD_TEMPLATE_FORMAT,
  } = require('../dist-electron/src/domain');
  const jd = { templateFormat: JD_TEMPLATE_FORMAT, source: '抖店采集：A' };
  assert.equal(linkTarget(jd), 'jd');
  assert.ok(!isDouyinProduct(jd));
  const tb = { templateFormat: TAOBAO_TEMPLATE_FORMAT, source: '京东采集：B' };
  assert.ok(!isJdProduct(tb));
  assert.equal(linkTarget(tb), 'taobao');
});

test('京麦待售和淘宝入仓的执行结果与时间线不显示成草稿', () => {
  const { executionTimeline, taskStatusLabel } = require('../dist-electron/src/task-progress');
  for (const platform of ['jd', 'taobao']) {
    const task = {
      webWarehouseOnly: true,
      platform,
      status: 'succeeded',
      timings: [{ step: 'save' }, { step: 'draft_list' }],
    };
    assert.equal(taskStatusLabel(task), platform === 'jd' ? '已放入待售' : '已入仓');
    assert.ok(executionTimeline(task).every((x) => !x.label.includes('草稿')));
  }
});

test('网页真实任务可用进程内配置诊断，京麦已保存任务只读回原编号，密钥不落库不返回给网页', async (t) => {
  const { ModelClient } = require('../dist-electron/electron/model-client');
  const { drafts, registry, store, data, events } = await setup(t, 'jd', {
    baseUrl: 'https://example.invalid/v1',
    model: 'test',
    apiKey: 'fixture-private-web-key',
    autoDiagnose: true,
    autoReadPage: true,
    autoRecover: true,
  });
  const calls = [];
  t.mock.method(ModelClient.prototype, 'complete', async (messages, tools) => {
    calls.push(tools.map((tool) => tool.function.name));
    return {
      message: {
        role: 'assistant',
        content: JSON.stringify({
          summary: '核对原京麦草稿',
          proposals: [{ action: 'readback', reason: '只读回', evidence: ['已提交'] }],
        }),
      },
    };
  });
  registry.adapterFor = () => ({
    async execute(task, shop, ctx) {
      if (task.saveAttemptedAt) {
        events.push('read-' + task.goodsId);
        ctx.patch({ status: 'succeeded' });
        return;
      }
      events.push('save');
      ctx.patch({ goodsId: '5678', saveAttemptedAt: 'saved' });
      throw Error('读回超时');
    },
  });
  await drafts.request('draft-start', data);
  await new Promise((r) => setImmediate(r));
  const result = await drafts.request('draft-status', null);
  assert.deepEqual(calls, [['read_task_facts', 'read_form_fields']]);
  assert.equal(result.tasks[0].status, 'succeeded');
  assert.equal(events.filter((e) => e === 'save').length, 1);
  assert.equal(events.at(-1), 'read-5678');
  assert.equal(store.setting('agent'), undefined);
  assert(!JSON.stringify(result).includes('fixture-private-web-key'));
});

test('网页按店暂停只影响指定窗口，非法标识不能退化成全部暂停', async (t) => {
  const { drafts, registry, data } = await setup(t);
  const gate = Promise.withResolvers();
  registry.adapterFor = () => ({
    async execute(task, shop, ctx) {
      await gate.promise;
      ctx.guard();
      ctx.patch({ status: 'succeeded' });
    },
  });
  try {
    await drafts.request('draft-start', data);
    await assert.rejects(drafts.request('draft-stop', ''), /店铺/);
    await drafts.request('draft-stop', 'order:' + 'b'.repeat(64));
    await drafts.request('draft-stop', data.selections[0].shopId);
  } finally {
    gate.resolve();
    await new Promise((r) => setImmediate(r));
  }
  const { tasks } = await drafts.request('draft-status', null);
  assert.equal(tasks[0].error.code, 'paused');
});

test('本地 CLI 建议读回后，若网页店铺再次核对失败，不能标记已恢复、消耗重试或保存脚本', async (t) => {
  const { CliModelClient } = require('../dist-electron/electron/agent-cli');
  const { drafts, registry, store, data, events, collector } = await setup(t, 'jd', {
    provider: 'codex',
    model: '',
    apiKey: '',
    baseUrl: '',
    autoDiagnose: true,
    autoReadPage: true,
    autoRecover: true,
  });
  let calls = 0;
  t.mock.method(CliModelClient.prototype, 'complete', async () => {
    calls++;
    collector.check = async () => {
      throw Error('private-shop-info');
    };
    return {
      message: {
        role: 'assistant',
        content: JSON.stringify({
          summary: '核对原草稿',
          proposals: [{ action: 'readback', reason: '已尝试保存', evidence: ['有原商品编号'] }],
        }),
      },
    };
  });
  registry.adapterFor = () => ({
    execute: async (_task, _shop, ctx) => {
      events.push('save');
      ctx.patch({ goodsId: '5678', saveAttemptedAt: 'saved' });
      throw Error('读回超时');
    },
  });
  await drafts.request('draft-start', data);
  await new Promise((resolve) => setImmediate(resolve));
  const status = await drafts.request('draft-status', null);
  assert.equal(calls, 1);
  assert.equal(events.filter((e) => e === 'save').length, 1);
  assert.equal(status.active, false);
  assert.equal(status.tasks[0].status, 'uncertain');
  assert.equal(status.tasks[0].autoRecoveryCount || 0, 0);
  assert.equal(status.tasks[0].agentDiagnosis.automaticAction, undefined);
  assert.match(status.tasks[0].logs.at(-1).message, /店铺.*核对/);
  assert.doesNotMatch(JSON.stringify(status), /private-shop-info/);
  assert.equal(store.setting('page-agent-scripts-v1'), undefined);
});

test('正在核对店铺时暂停，不得在登录结果迟到后自动启动写入，停止其它店不影响本店', async (t) => {
  for (const target of ['other', 'this', 'all']) {
    const { drafts, collector, data, events, store } = await setup(t, 'jd');
    const gate = Promise.withResolvers(),
      entered = Promise.withResolvers();
    collector.check = async () => {
      entered.resolve();
      await gate.promise;
    };
    const request = drafts.request('draft-start', data);
    await entered.promise;
    await drafts.request(
      'draft-stop',
      target === 'other'
        ? 'order:' + 'b'.repeat(64)
        : target === 'this'
          ? data.selections[0].shopId
          : null,
    );
    gate.resolve();
    if (target === 'other') {
      await request;
      await new Promise((r) => setImmediate(r));
      assert.equal(events.filter((e) => e === 'execute').length, 1);
    } else {
      await assert.rejects(request, /暂停|停止/);
      assert.equal(events.includes('execute'), false);
      assert.deepEqual(store.all('tasks'), []);
      assert.deepEqual(store.all('shops'), []);
    }
    assert.equal(drafts.busy, false);
  }
});
