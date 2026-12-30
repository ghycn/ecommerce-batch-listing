const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../dist-electron/electron/store');
const { PageAgent } = require('../dist-electron/electron/page-agent');
const { AgentService } = require('../dist-electron/electron/agent-service');
const { ModelClient } = require('../dist-electron/electron/model-client');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const url = (id) => 'https://item.jd.com/' + id + '.html';
const data = () => ({
  title: '',
  price: '',
  brand: '',
  main: [],
  detail: [],
  variants: [],
  warnings: [],
});
async function setup(t, ask) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-library-'));
  const store = await Store.open(dir);
  const agent = new PageAgent(store, () => true, ask);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { force: true, recursive: true });
  });
  return { agent, store, dir };
}
function fixture(id = '100001', shape = 'MAIN>H2.goods-headline') {
  return {
    url: url(id),
    blocked: false,
    nodes: [{ field: 'title', shape, values: ['商品' + id] }],
  };
}
async function collect(agent, id, shape, signal = new AbortController().signal) {
  const scene = fixture(id, shape);
  return agent.recoverLink(
    scene.url,
    data(),
    async (code) => (code === 'location.href' ? scene.url : structuredClone(scene)),
    signal,
  );
}
test('十个窗口首次遇到相同结构共用一次模型解析，每个窗口单独核对自己的商品；取消其中一个不影响其他窗口', async (t) => {
  const deferred = Promise.withResolvers();
  let asks = 0;
  const { agent } = await setup(t, async (req, signal) => {
    asks++;
    await deferred.promise;
    signal.throwIfAborted();
    return { title: 0 };
  });
  const canceled = new AbortController();
  const batch = Promise.allSettled(
    Array.from({ length: 10 }, (_, i) =>
      collect(agent, String(100001 + i), undefined, i === 0 ? canceled.signal : undefined),
    ),
  );
  await delay(15);
  canceled.abort();
  deferred.resolve();
  const results = await batch;
  assert.equal(results[0].status, 'rejected');
  for (let i = 1; i < 10; i++) assert.equal(results[i].value?.title, '商品' + (100001 + i));
  assert.equal(asks, 1);
  assert.equal(agent.rules().length, 1);
  assert.equal(agent.rules()[0].version, 1);
});
test('已有脚本命中不发模型请求也不在热路径全量写数据库，保存后可重启复用', async (t) => {
  let count = 0;
  const { agent, store, dir } = await setup(t, async () => {
    count++;
    return { title: 0 };
  });
  await collect(agent, '100001');
  const io = t.mock.method(store, 'saveSetting');
  await collect(agent, '100002');
  assert.equal(io.mock.callCount(), 0);
  assert.equal(agent.rules()[0].hits, 1);
  agent.flush();
  store.close();
  const reopened = await Store.open(dir);
  try {
    const loaded = new PageAgent(
      reopened,
      () => true,
      async () => {
        count++;
        return {};
      },
    );
    assert.equal((await collect(loaded, '100003')).title, '商品100003');
    assert.equal(loaded.rules()[0].hits, 2);
    assert.equal(count, 1);
  } finally {
    reopened.close();
  }
});
test('同一站点交替出现的新版与旧版均可复用，不来回调用模型', async (t) => {
  let count = 0;
  const { agent } = await setup(t, async () => {
    count++;
    return { title: 0 };
  });
  const a = 'DIV>H2.product-headline',
    b = 'MAIN>H2.item-name';
  for (const [index, shape] of [a, b, a, b].entries()) {
    const result = await collect(agent, String(110001 + index), shape);
    assert.equal(result.title, '商品' + (110001 + index));
  }
  assert.equal(count, 2);
  assert.equal(agent.rules()[0].version, 2);
});
test('新增字段的模型请求失败只影响缺项，原脚本仍生效，同版暂缓再次请求', async (t) => {
  let count = 0;
  const { agent } = await setup(t, async () => {
    if (++count > 1) throw Error('模型暂时离线');
    return { title: 0 };
  });
  await collect(agent, '100001');
  const scene = fixture('100002');
  scene.nodes.push({
    field: 'main',
    shape: 'MAIN>DIV.hero-photos',
    values: ['https://img10.360buyimg.com/a.jpg'],
  });
  for (let i = 0; i < 2; i++) {
    const v = await agent.recoverLink(
      scene.url,
      data(),
      async (code) => (code === 'location.href' ? scene.url : scene),
      new AbortController().signal,
    );
    assert.equal(v.title, '商品100002');
    assert.deepEqual(v.main, []);
  }
  assert.equal(count, 2);
});
test('模型等待期间停用扩展时旧结果不得重新启用或改写版本', async (t) => {
  const deferred = Promise.withResolvers();
  const { agent } = await setup(t, async (req) => {
    if (req.candidates[0].shape.includes('new')) await deferred.promise;
    return { title: 0 };
  });
  await collect(agent, '100001');
  const first = agent.rules()[0];
  const waiting = collect(agent, '100002', 'MAIN>H2.new');
  await delay(15);
  agent.setEnabled(first.id, false);
  deferred.resolve();
  assert.equal((await waiting).title, '');
  assert.equal(agent.rules()[0].version, 1);
  assert.equal(agent.rules()[0].disabled, true);
});
test('版本不一致、额外脚本参数和未知动作均拒绝，不能从前端注入程序', async (t) => {
  const { agent } = await setup(t, async () => ({ title: 0 }));
  await collect(agent, '100001');
  const { id, version } = agent.rules()[0];
  for (const input of [
    { id, version, action: 'write', code: 'bad' },
    { id, version, action: 'disable', code: 'bad' },
    { id, version: 222, action: 'disable' },
    null,
  ]) {
    assert.throws(() => agent.manage(input));
  }
  assert.equal(agent.manage({ id, version, action: 'pin' }).rules[0].pinned, true);
  assert.equal((await collect(agent, '100002', 'MAIN>H2.new')).title, '');
  assert.equal(agent.manage({ id, version, action: 'unpin' }).rules[0].pinned, false);
});
test('仅本地模式使用已有脚本，不会读取密钥或尝试为新页面发起请求', async (t) => {
  const { store, agent } = await setup(t, async () => ({ title: 0 }));
  await collect(agent, '100001');
  let decrypts = 0;
  const service = new AgentService(
    store,
    async (v) => v,
    async (v) => {
      decrypts++;
      return v;
    },
    () => false,
    async () => ({ available: false }),
  );
  await service.save({
    baseUrl: 'https://example.invalid/v1',
    model: 'local',
    apiKey: 'fixture-test',
    autoCollect: true,
    pageScriptsOnly: true,
  });
  const model = t.mock.method(ModelClient.prototype, 'complete', async () => {
    throw Error('不应调用');
  });
  assert.equal((await collect(service.pages, '100002')).title, '商品100002');
  assert.equal((await collect(service.pages, '100003', 'MAIN>H2.missing')).title, '');
  assert.equal(decrypts, 0);
  assert.equal(model.mock.callCount(), 0);
});

test('发现重复定位、不可公开的候选或错误商品值时，不唤起模型也不污染脚本', async (t) => {
  const calls = [];
  const { agent } = await setup(t, async (req) => {
    calls.push(req);
    return { title: 0 };
  });
  const signal = new AbortController().signal;
  const read = (scene) =>
    agent.recoverLink(
      scene.url,
      data(),
      async (code) => (code === 'location.href' ? scene.url : scene),
      signal,
    );
  const first = fixture();
  first.nodes.push({ ...first.nodes[0], values: ['另一个标题'] });
  assert.equal((await read(first)).title, '');
  const forged = fixture('100002', 'https://example.invalid/secret?token=abc');
  assert.equal((await read(forged)).title, '');
  const badImg = fixture('100003');
  badImg.nodes = [{ field: 'main', shape: 'MAIN>DIV.hero', values: ['http://127.0.0.1/never'] }];
  assert.equal((await read(badImg)).main.length, 0);
  const form = {
    url: 'https://ware.shop.jd.com/ware/publish/edit?wareId=99112',
    blocked: false,
    nodes: [{ field: 'title', shape: 'FORM>INPUT:商品名称', values: ['不是原商品'] }],
  };
  assert.equal(
    await agent.readShop('jd', '99112', '原商品', { eval: async () => form }, signal, () => {}),
    undefined,
  );
  const entry = { ...form, url: 'https://wares-jdm.jd.com/popPublish/' };
  assert.equal(
    await agent.fillJd(
      { platform: 'jd', productSnapshot: { title: '原商品' } },
      'title',
      { eval: async () => entry, fill: async () => assert.fail() },
      signal,
      () => {},
    ),
    false,
  );
  assert.deepEqual(calls, []);
  assert.deepEqual(agent.rules(), []);
});
test('第二次检查出现同名控件即放弃，不能保存或复用有歧义的脚本', async (t) => {
  const { agent } = await setup(t, async () => ({ title: 0 }));
  const before = fixture();
  let reads = 0;
  const out = await agent.recoverLink(
    before.url,
    data(),
    async (code) =>
      code === 'location.href'
        ? before.url
        : reads++
          ? { ...before, nodes: [...before.nodes, ...before.nodes] }
          : before,
    new AbortController().signal,
  );
  assert.equal(out.title, '');
  assert.deepEqual(agent.rules(), []);
});
test('切换模型清空旧后端的短时失败记忆，旧响应不得在新配置中落盘', async (t) => {
  const { store } = await setup(t, async () => ({}));
  const service = new AgentService(
    store,
    async (x) => x,
    async (x) => x,
    () => false,
    async () => ({ available: false }),
  );
  const input = {
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'first',
    apiKey: '',
    autoCollect: true,
  };
  await service.save(input);
  const deferred = Promise.withResolvers(),
    started = Promise.withResolvers();
  let count = 0;
  t.mock.method(ModelClient.prototype, 'complete', async () => {
    count++;
    if (count === 1) throw Error('secret-provider-response');
    if (count === 2) {
      started.resolve();
      await deferred.promise;
    }
    return { message: { content: '{"title":0}' } };
  });
  assert.equal((await collect(service.pages, '100001')).title, '');
  assert.equal((await collect(service.pages, '100002')).title, '');
  assert.equal(count, 1);
  assert.doesNotMatch(JSON.stringify(service.pages.library()), /secret-provider-response/);
  await service.save({ ...input, model: 'second' });
  const inflight = collect(service.pages, '100003');
  await Promise.race([started.promise, delay(1000)]);
  assert.equal(count, 2);
  await service.save({ ...input, model: 'third' });
  deferred.resolve();
  assert.equal((await inflight).title, '');
  assert.equal(service.pages.rules().length, 0);
  assert.equal((await collect(service.pages, '100004')).title, '商品100004');
  assert.equal(count, 3);
});

test('不响应取消信号的模型也有本机超时，超时后返回的定位不保存为新规则', async (t) => {
  const { PageScriptEngine } = require('../dist-electron/electron/page-scripts');
  let called = 0;
  const store = { setting() {}, saveSetting() {} };
  const engine = new PageScriptEngine(
    store,
    () => true,
    async () => {
      called++;
      await new Promise((ok) => setTimeout(ok, 240));
      return { title: 0 };
    },
    () => false,
    () => 25,
  );
  const now = Date.now();
  const result = await engine.plan(
    'fill',
    'taobao',
    'item.upload.taobao.com',
    [{ id: 0, field: 'title', shape: 'DIV>INPUT:商品标题' }],
    new AbortController().signal,
  );
  assert.equal(result, undefined);
  assert.equal(called, 1);
  assert(Date.now() - now < 205);
  assert.equal(engine.library().stats.learned, 0);
});
