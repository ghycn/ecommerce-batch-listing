const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { AgentService } = require('../dist-electron/electron/agent-service');
const { Store } = require('../dist-electron/electron/store');

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-cli-test-'));
  const store = await Store.open(dir);
  const saved = process.env.PATH;
  const old = process.env.GOODS_WEB_AGENT_KEY;
  process.env.PATH = dir + path.delimiter + saved;
  process.env.GOODS_WEB_AGENT_KEY = 'app-api-key-fixture';
  const logfile = path.join(dir, 'seen.jsonl');
  for (const name of ['codex', 'claude', 'agy']) {
    const file = path.join(dir, name);
    fs.writeFileSync(
      file,
      `#!/usr/bin/env node
const fs=require('node:fs');
const args=process.argv.slice(2);
const name=${JSON.stringify(name)};
if(args[0]==='--version'){console.log(name+' 1.2.3');process.exit(0);}
const raw=fs.readFileSync(0,'utf8').trim();
const text=name==='agy'?JSON.parse(raw).message.content:raw;
fs.appendFileSync(${JSON.stringify(logfile)},JSON.stringify({args,text,name,env:process.env.GOODS_WEB_AGENT_KEY,cwd:process.cwd()})+'\\n');
if(text.includes('TIMEOUT_TEST')){setTimeout(()=>{},100000);return;}
if(text.includes('AUTH_ERROR')||args.includes('AUTH_ERROR')){console.error('authentication required. DO_NOT_LEAK');process.exit(1);}
if(text.includes('BIG_OUTPUT')){process.stdout.write('x'.repeat(2*1024*1024));return;}
let answer='OK';
if(args.includes('NO_CONFIRM'))answer='Please sign in';
if(text.includes('SHOULD_SELECT'))answer=JSON.stringify({appToolCalls:[{name:'read_form_fields',arguments:{}}]});
if(text.includes('BAD_TOOL'))answer=JSON.stringify({appToolCalls:[{name:'bash',arguments:{}}]});
if(text.includes('BAD_ARG'))answer=JSON.stringify({appToolCalls:[{name:'read_form_fields',arguments:{command:'bad'}}]});
if(text.includes('脚本适配器'))answer='{"title":0}';
if(text.includes('异常处理助手'))answer=JSON.stringify({summary:'本地模型建议人工核对',proposals:[{action:'manual',reason:'需核对',evidence:['当前表单未就绪']}]});
if(name==='codex')console.log(answer);
if(name==='claude')console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:answer,usage:{input_tokens:2,output_tokens:3}}));
if(name==='agy'){
 console.log(JSON.stringify({event:'init',init:{}}));
 console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:answer,usage:{total_tokens:5}}}));
}
`,
      { mode: 0o700 },
    );
  }
  t.after(() => {
    process.env.PATH = saved;
    if (old === undefined) delete process.env.GOODS_WEB_AGENT_KEY;
    else process.env.GOODS_WEB_AGENT_KEY = old;
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let decrypts = 0;
  const service = new AgentService(
    store,
    async (v) => 'private-' + v,
    async (v) => {
      decrypts++;
      return v.slice(8);
    },
    () => false,
    async () => ({ available: true, fields: [{ name: '属性', value: '测试' }] }),
  );
  const seen = () =>
    fs.existsSync(logfile)
      ? fs.readFileSync(logfile, 'utf8').trim().split('\n').map(JSON.parse)
      : [];
  const config = (provider) => ({
    provider,
    baseUrl: '',
    model: '',
    apiKey: '',
    autoCollect: true,
    autoDiagnose: true,
    autoRecover: true,
    autoReadPage: true,
    cli: { [provider]: { model: 'Model Test', effort: 'max' } },
  });
  return { dir, store, service, config, seen, decrypts: () => decrypts };
}

const local = { skip: process.platform === 'win32' ? 'POSIX 可执行文件夹具' : false };
test(
  'API 与三种 CLI 切换各自保留模型，CLI 不读取旧密钥、固定参数及标准输入传输',
  local,
  async (t) => {
    const { service, config, seen, store, decrypts } = await setup(t);
    await service.save({
      baseUrl: 'https://example.invalid/v1',
      model: 'api-default',
      apiKey: 'test-saved',
    });
    for (const provider of ['codex', 'claude', 'agy']) {
      const c = await service.save(config(provider));
      assert.equal(c.provider, provider);
      assert.equal(c.model, 'api-default');
      assert.equal(c.keySaved, true);
      assert.equal(store.setting('agent').secret, 'private-test-saved');
      const client = await service.modelClient();
      const reply = await client.complete([
        { role: 'user', content: '用户原始数据 $(bad)\\n--help' },
      ]);
      assert.equal(reply.message.content, 'OK');
      const call = seen().at(-1);
      assert.equal(call.name, provider);
      assert.equal(call.args.includes('Model Test'), true);
      assert.equal(call.args.includes(provider === 'codex' ? 'xhigh' : 'max'), true);
      assert.doesNotMatch(
        JSON.stringify(call.args),
        /用户原始数据|app-api-key|test-saved|--dangerously/,
      );
      assert.match(call.text, /用户原始数据/);
      assert.equal(call.env, undefined);
      assert.notEqual(call.cwd, process.cwd());
      assert.equal(fs.existsSync(call.cwd), false, '临时目录应已清理');
    }
    assert.equal(decrypts(), 0);
    assert.deepEqual(Object.keys(service.config().cli).sort(), ['agy', 'claude', 'codex']);
    const back = await service.save({ ...service.config(), provider: 'api', apiKey: '' });
    assert.equal(back.model, 'api-default');
    assert.equal(back.keySaved, true);
    assert.equal(seen().length, 3);
  },
);
test('拒绝任何非白名单后端、模型参数、脚本和额外传给 CLI 的路径', async (t) => {
  const { service, config, seen } = await setup(t);
  for (const entry of [
    { provider: 'other' },
    { cli: { codex: { model: '--config', effort: 'high' } } },
    { cli: { codex: { model: 'x', effort: 'fastest' } } },
    { cli: { codex: { model: 'x', args: ['--help'] } } },
    { cli: { agy: { path: '/tmp/arbitrary' } } },
  ]) {
    await assert.rejects(service.save({ ...config('codex'), ...entry }), /CLI|模型|后端|参数/);
  }
  assert.deepEqual(seen(), []);
});
test('只检测 CLI 版本不发起模型请求，真实验证经单独入口', local, async (t) => {
  const { dir, service, seen, config } = await setup(t);
  const { detectAgentClis } = require('../dist-electron/electron/agent-cli');
  const list = await detectAgentClis();
  assert.deepEqual(list.map((c) => c.provider).sort(), ['agy', 'claude', 'codex']);
  for (const item of list) {
    assert.equal(item.installed, true);
    assert.equal(item.version, '1.2.3');
    assert.ok(item.path.startsWith(dir));
  }
  assert.equal(seen().length, 0);
  const testResult = await service.test(config('claude'));
  assert.match(testResult.model, /Claude/);
  assert.equal(seen().length, 1);
});
test('CLI 只提出应用白名单工具请求，拒绝其他工具或混入的命令参数', local, async (t) => {
  const { service, config } = await setup(t);
  await service.save(config('codex'));
  const client = await service.modelClient();
  const tools = [
    {
      type: 'function',
      function: {
        name: 'read_form_fields',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
      },
    },
  ];
  const run = (s, allowed = tools) => client.complete([{ role: 'user', content: s }], allowed);
  const result = await run('SHOULD_SELECT');
  assert.equal(result.message.tool_calls[0].function.name, 'read_form_fields');
  assert.equal(result.message.tool_calls[0].function.arguments, '{}');
  await assert.rejects(run('BAD_TOOL'), /工具/);
  await assert.rejects(run('BAD_ARG'), /工具|参数/);
  await assert.rejects(run('SHOULD_SELECT', []), /工具/);
});
test('采集脚本与任务诊断均走选定 CLI，命中本地脚本零进程启动', local, async (t) => {
  const { service, store, config, seen } = await setup(t);
  await service.save(config('agy'));
  const scene = (id) => ({
    url: 'https://item.jd.com/' + id + '.html',
    blocked: false,
    nodes: [{ field: 'title', shape: 'MAIN>H2.goods-headline', values: ['商品标题' + id] }],
  });
  for (const id of ['123456', '123457']) {
    const page = scene(id);
    const value = await service.pages.recoverLink(
      page.url,
      { title: '', price: '', main: [], detail: [], warnings: [] },
      async (code) => (code === 'location.href' ? page.url : page),
      new AbortController().signal,
    );
    assert.equal(value.title, '商品标题' + id);
  }
  assert.equal(seen().length, 1);
  const shop = {
    id: 'shop',
    name: '测试店',
    platform: 'jd',
    account: 'account-private',
    updatedAt: 'test',
  };
  const task = {
    id: 'task',
    shopId: 'shop',
    platform: 'jd',
    shopSnapshot: shop,
    status: 'awaiting_user',
    attempt: 1,
    goodsId: '123456',
    error: { code: 'form_changed', recovery: 'inspect_form', message: '商品页面未就绪' },
    productSnapshot: { title: '测试商品', skus: [], main: [], detail: [] },
  };
  store.saveShop(shop, '');
  store.saveTasks([task]);
  assert.equal(await service.recoverInLane(task, shop, new AbortController().signal), false);
  assert.equal(store.all('tasks')[0].agentDiagnosis.status, 'done');
  assert.equal(seen().length, 2);
  assert.ok(seen().every((c) => c.name === 'agy'));
  assert.doesNotMatch(JSON.stringify(seen()), /account-private|app-api-key-fixture/);
});
test('关闭、超出输出上限、登录失效时及时回收进程，错误不暴露原输出', local, async (t) => {
  const { service, config, seen } = await setup(t);
  await service.save(config('claude'));
  const client = await service.modelClient();
  const run = (msg, signal) => client.complete([{ role: 'user', content: msg }], undefined, signal);
  await assert.rejects(
    run('AUTH_ERROR'),
    (e) => /登录|认证/.test(e.message) && !e.message.includes('DO_NOT_LEAK'),
  );
  await assert.rejects(run('BIG_OUTPUT'), /过长|过大|超出/);
  const ctrl = new AbortController();
  const waiting = run('TIMEOUT_TEST', ctrl.signal);
  for (let i = 0; i < 60 && seen().length < 3; i++) await delay(20);
  ctrl.abort();
  await assert.rejects(waiting, /中止|暂停|取消|aborted/);
  assert.ok(seen().every((c) => !fs.existsSync(c.cwd)));
});

test('排队的 CLI 可独立取消，运行中的店铺保持隔离，停止全部后释放并发名额', local, async (t) => {
  const { service, config, seen } = await setup(t);
  const { stopAgentClis } = require('../dist-electron/electron/agent-cli');
  t.after(stopAgentClis);
  await service.save(config('codex'));
  const client = await service.modelClient();
  const controls = Array.from({ length: 6 }, () => new AbortController());
  const jobs = controls.map((c, i) =>
    client.complete([{ role: 'user', content: 'TIMEOUT_TEST_' + i }], undefined, c.signal),
  );
  const done = Promise.allSettled(jobs);
  async function launched(n) {
    for (let i = 0; i < 150 && seen().length < n; i++) await delay(20);
    assert.equal(seen().length, n);
  }
  try {
    await launched(3);
    controls[3].abort();
    controls[1].abort();
    await launched(4);
    assert.ok(seen().some((item) => item.text.includes('TIMEOUT_TEST_4')));
    assert.ok(!seen().some((item) => item.text.includes('TIMEOUT_TEST_3')));
  } finally {
    stopAgentClis();
    const stopped = await done;
    assert.equal(
      stopped.every((j) => j.status === 'rejected'),
      true,
    );
    assert.ok(seen().every((c) => !fs.existsSync(c.cwd)));
  }
  const reply = await client.complete([{ role: 'user', content: '试运行' }]);
  assert.equal(reply.message.content, 'OK');
});
test('CLI 验证要求真实的 OK 回答，登录提示和非空输出不能冒充连接通过', local, async (t) => {
  const { service, config } = await setup(t);
  const choice = config('codex');
  choice.cli.codex.model = 'NO_CONFIRM';
  await assert.rejects(service.test(choice), /验证|认证|登录/);
});

test(
  '从用户主目录启动也能找到常用安装路径，拒绝当前项目和依赖目录中的同名命令',
  local,
  async (t) => {
    const { dir } = await setup(t);
    const { detectAgentClis } = require('../dist-electron/electron/agent-cli');
    const installed = path.join(dir, '.local', 'bin');
    const project = path.join(dir, 'source', 'node_modules', '.bin');
    fs.mkdirSync(installed, { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    for (const name of ['codex', 'claude', 'agy']) {
      fs.writeFileSync(path.join(installed, name), '#!/bin/sh\necho 1.2.3\n', { mode: 0o700 });
      fs.writeFileSync(path.join(project, name), '#!/bin/sh\necho 9.9.9\n', { mode: 0o700 });
    }
    t.mock.method(os, 'homedir', () => dir);
    t.mock.method(process, 'cwd', () => dir);
    process.env.PATH = project + path.delimiter + dir;
    for (const item of await detectAgentClis()) {
      assert.equal(item.path, path.join(installed, item.provider));
      assert.equal(item.version, '1.2.3');
    }
  },
);
test(
  'CLI 登录失效抑制同一后端的连续重试，提示脱敏且仍可复用本地脚本，换后端立即恢复',
  local,
  async (t) => {
    const { service, config, seen } = await setup(t);
    const product = async (shape) => {
      const scene = {
        url: 'https://item.jd.com/123456.html',
        blocked: false,
        nodes: [{ field: 'title', shape: 'MAIN>H2.' + shape, values: ['原始标题'] }],
      };
      return service.pages.recoverLink(
        scene.url,
        { title: '', main: [], detail: [], warnings: [] },
        async (code) => (code === 'location.href' ? scene.url : scene),
        new AbortController().signal,
      );
    };
    await service.save(config('claude'));
    assert.equal((await product('old')).title, '原始标题');
    const bad = config('codex');
    bad.cli.codex.model = 'AUTH_ERROR';
    await service.save(bad);
    assert.equal((await product('new')).title, '');
    assert.equal((await product('another')).title, '');
    assert.equal((await product('old')).title, '原始标题');
    assert.equal(seen().length, 2);
    const library = service.pages.library();
    assert.match(library.lastIssue || '', /Codex.*登录/);
    assert.doesNotMatch(JSON.stringify(library), /DO_NOT_LEAK|原始标题|AUTH_ERROR/);
    assert.equal(library.stats.errors, 1);
    await service.save(config('agy'));
    assert.equal(service.pages.library().lastIssue, undefined);
    assert.equal((await product('another')).title, '原始标题');
    assert.equal(seen().length, 3);
  },
);

test(
  '两家店实际调度时共用一次模拟 CLI 判断，各自核验并导出本店原值，再次采集不启动进程',
  local,
  async (t) => {
    const { CollectionBatch } = require('../dist-electron/electron/collection-batch');
    const { dir, service, config, seen } = await setup(t);
    await service.save(config('codex'));
    const shops = ['A', 'B'].map((id) => ({
      id,
      name: '来源店' + id,
      platform: 'jd',
      credentialsSaved: true,
      updatedAt: 'saved',
      browserProfile: { provider: 'bitbrowser', profileId: id },
    }));
    const batch = new CollectionBatch(
      (id) => shops.find((s) => s.id === id),
      () => {
        let state;
        return {
          list: async (shop) =>
            (state = {
              shopId: shop.id,
              shopName: shop.name,
              status: 'ready',
              completeList: true,
              message: '',
              completed: 0,
              total: 1,
              goods: [
                { goodsId: '12345678', title: '原商品' + shop.id, price: '10.00', thumbnail: '' },
              ],
            }),
          export: async ([id], dest) => {
            const expected = state.goods[0].title;
            const page = {
              url: 'https://ware.shop.jd.com/ware/publish/edit?wareId=' + id,
              blocked: false,
              nodes: [{ field: 'title', shape: 'FORM>INPUT:商品名称', values: [expected] }],
            };
            const value = await service.pages.readShop(
              'jd',
              id,
              expected,
              { eval: async () => page },
              new AbortController().signal,
              () => {},
            );
            assert.equal(value, expected);
            fs.writeFileSync(dest, value);
            return { ...state, status: 'done', completed: 1 };
          },
          cancel() {},
          disconnect() {},
        };
      },
      () => 2,
      () => {},
    );
    await batch.list(['A', 'B']);
    for (let i = 0; i < 2; i++) {
      await batch.export(
        {
          batchId: batch.state().batchId,
          selections: shops.map(({ id }) => ({ shopId: id, ids: ['12345678'] })),
        },
        async () => dir,
      );
      assert.ok(
        batch.state().shops.every((r) => r.status === 'done'),
        JSON.stringify(batch.state()),
      );
      assert.deepEqual(
        fs
          .readdirSync(batch.directory)
          .sort()
          .map((f) => fs.readFileSync(path.join(batch.directory, f), 'utf8')),
        ['原商品A', '原商品B'],
      );
      assert.equal(seen().length, 1);
    }
    assert.doesNotMatch(seen()[0].text, /原商品|来源店|12345678/);
    assert.equal(service.pages.rules().length, 1);
    assert.equal(service.pages.library().stats.modelCalls, 1);
  },
);

test('Codex 无显式代理时只继承 macOS 对模型与登录服务一致选用的本机 HTTP 代理', async () => {
  const { codexSystemProxy } = require('../dist-electron/electron/cli-process');
  const env = { PATH: '/bin' };
  const resolve = async () => 'PROXY 127.0.0.1:7890; DIRECT';
  assert.equal(await codexSystemProxy(env, resolve), 'http://127.0.0.1:7890');
  assert.deepEqual(env, { PATH: '/bin' });
  for (const field of [
    'HTTPS_PROXY',
    'https_proxy',
    'HTTP_PROXY',
    'http_proxy',
    'ALL_PROXY',
    'all_proxy',
    'NO_PROXY',
    'no_proxy',
  ]) {
    assert.equal(
      await codexSystemProxy({ [field]: 'configured' }, async () =>
        assert.fail('已有代理策略不应做自动检测'),
      ),
      undefined,
    );
  }
  for (const value of [
    'DIRECT',
    'PROXY bad.example:7890',
    'PROXY user:pass@127.0.0.1:7890',
    'PROXY 127.0.0.1:0',
    'PROXY 127.0.0.1:88888',
    'DIRECT; PROXY 127.0.0.1:7890',
    'PROXY 127.0.0.1:3128/x',
    'SOCKS 127.0.0.1:1080',
  ]) {
    assert.equal(await codexSystemProxy(env, async () => value), undefined);
  }
  assert.equal(
    await codexSystemProxy(env, async (url) =>
      url.includes('auth.openai.com') ? 'DIRECT' : 'PROXY 127.0.0.1:7890',
    ),
    undefined,
  );
  assert.equal(
    await codexSystemProxy(env, async () => {
      throw Error('操作系统没有代理信息');
    }),
    undefined,
  );
});
