const test = require('node:test');
const assert = require('node:assert/strict');
const { launchBrowser } = require('./page-agent-browser.cjs');
const { PageAgent } = require('../dist-electron/electron/page-agent');
const { Store } = require('../dist-electron/electron/store');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const empty = () => ({
  title: '',
  brand: '',
  price: '',
  variants: [],
  main: [],
  detail: [],
  warnings: [],
});
const publicUrl = (id) => 'https://item.jd.com/' + id + '.html';
test('页面 Agent 实际浏览器回归', async (t) => {
  const browser = await launchBrowser(t);
  if (!browser) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-agent-'));
  const store = await Store.open(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const page = await browser.newPage();
  let html = '';
  await page.route('**/*', (route) =>
    route.request().resourceType() === 'document'
      ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
      : route.abort(),
  );
  const load = async (url, body) => {
    html = body;
    await page.goto(url);
  };
  const calls = [];
  const always = () => true;
  const answer = async (request) => {
    calls.push(request);
    return Object.fromEntries(
      request.fields.map((field) => [field, request.candidates.find((c) => c.field === field)?.id]),
    );
  };
  const agent = new PageAgent(store, always, answer);
  const bridge = {
    eval: (code) => page.evaluate(code),
    fill: (selector, value) => page.fill(selector, value, { timeout: 1000 }),
  };
  const signal = new AbortController().signal;
  const layout = (id) => `<main><h2 class="goods-headline">测试商品${id}</h2>
 <div class="hero-photos"><img width="400" height="400" src="https://img10.360buyimg.com/goods/${id}.jpg"></div>
 <aside><h2 class="goods-headline">推荐商品</h2></aside></main>`;
  const read = (id, a = agent) => a.recoverLink(publicUrl(id), empty(), bridge.eval, signal);
  await t.test('首次验证后直接复用脚本，不复用旧商品值，停用立即生效', async () => {
    for (const id of ['10001', '10001', '10002', '10003']) {
      await load(publicUrl(id), layout(id));
      const result = await read(id);
      assert.equal(result.title, '测试商品' + id);
      assert.deepEqual(result.main, ['https://img10.360buyimg.com/goods/' + id + '.jpg']);
      assert.equal(result.price, '');
      assert.ok(result.warnings.some((w) => w.includes('Agent')));
    }
    assert.equal(calls.length, 1);
    assert.doesNotMatch(JSON.stringify(calls), /测试商品|10001|https:|360buyimg/);
    const rules = agent.rules();
    assert.equal(rules.length, 1);
    assert.equal(rules[0].status, 'active');
    assert.equal(rules[0].hits, 3);
    assert.doesNotMatch(JSON.stringify(rules), /测试商品|10001|https:/);
    agent.setEnabled(rules[0].id, false);
    assert.equal((await read('10003')).title, '');
    assert.equal(calls.length, 1);
    agent.setEnabled(rules[0].id, true);
    assert.equal((await read('10003')).title, '测试商品10003');
    assert.equal(calls.length, 1);
  });
  await t.test('布局变化后更新脚本，回滚固定旧版本，不再触发模型', async () => {
    const count = calls.length;
    await load(publicUrl('10004'), layout(10004).replace('goods-headline', 'product-headline'));
    assert.equal((await read('10004')).title, '测试商品10004');
    assert.equal(calls.length, count + 1);
    const rule = agent.rules()[0];
    assert.equal(rule.version, 2);
    assert.equal(rule.steps.length, 2);
    assert.equal(rule.history.length, 1);
    agent.rollback(rule.id);
    assert.equal(agent.rules()[0].pinned, true);
    assert.equal((await read('10004')).title, '');
    assert.equal(calls.length, count + 1);
    await load(publicUrl('10005'), layout(10005));
    assert.equal((await read('10005')).title, '测试商品10005');
    assert.equal(calls.length, count + 1);
    agent.unpin(rule.id);
  });
  await t.test('验证页、跨商品、停用、取消和模型伪造字段都不能补数据', async () => {
    const initial = calls.length;
    await load(publicUrl('10003'), layout(10003) + '请完成安全验证');
    assert.equal((await read('10003')).title, '');
    await load(publicUrl('10004'), layout(10004));
    assert.equal((await read('10003')).title, '');
    assert.equal((await read('10004', new PageAgent(store, () => false, answer))).title, '');
    assert.equal(calls.length, initial);
    await load(publicUrl('10004'), '<main><h2 class="product-headline">本次标题</h2></main>');
    const bad = new PageAgent(store, always, async () => ({
      title: 0,
      price: '1',
      script: 'alert(1)',
    }));
    assert.equal((await read('10004', bad)).title, '');
    const late = new PageAgent(store, always, async (req) => {
      await load(publicUrl('10005'), layout(10005));
      return answer(req);
    });
    assert.equal((await read('10004', late)).title, '');
    const cancel = new AbortController();
    cancel.abort();
    await assert.rejects(
      agent.recoverLink(publicUrl('10005'), empty(), bridge.eval, cancel.signal),
      { name: 'AbortError' },
    );
  });
  await t.test('店铺读取必须与原商品编号和列表标题一致，价格与库存不交给模型', async () => {
    await load(
      'https://ware.shop.jd.com/ware/publish/edit?wareId=778899',
      '<label>商品名称<input value="水杯一号"></label><label>库存<input value="12345"></label>',
    );
    const get = (id, title) => agent.readShop('jd', id, title, bridge, signal, () => {});
    assert.equal(await get('778898', '水杯一号'), undefined);
    assert.equal(await get('778899', '不一致'), undefined);
    assert.equal(await get('778899', '水杯一号'), '水杯一号');
    assert.doesNotMatch(JSON.stringify(calls), /水杯一号|12345/);
  });
  await t.test('发品仅可在京麦新建页填写唯一空白标题，禁止覆盖、跨页及误填价格', async () => {
    const form = '<label>商品名称<input></label><label>价格<input></label>';
    const task = {
      id: 'test',
      platform: 'jd',
      productSnapshot: { title: '纯棉毛巾', code: 'ABC' },
    };
    const fill = () => agent.fillJd(task, 'title', bridge, signal, () => {});
    await load('https://wares-jdm.jd.com/popPublish/?wareId=1234', form);
    assert.equal(await fill(), false);
    await load('https://wares-jdm.jd.com/popPublish/', form + form);
    assert.equal(await fill(), false);
    await load('https://wares-jdm.jd.com/popPublish/', form);
    assert.equal(await fill(), true);
    assert.deepEqual(
      await page.locator('input').evaluateAll((nodes) => nodes.map((n) => n.value)),
      ['纯棉毛巾', ''],
    );
    await page.locator('input').first().fill('人工输入');
    assert.equal(await fill(), false);
    assert.equal(await page.locator('input').first().inputValue(), '人工输入');
    task.saveAttemptedAt = 'now';
    await page.locator('input').first().fill('');
    assert.equal(await fill(), false);
  });
  await t.test(
    '千牛改版时只在同店新品的唯一空白标题或商家编码中补入原值，读回成功才复用',
    async () => {
      const task = {
        platform: 'taobao',
        webDraftOnly: true,
        shopName: '本店',
        productSnapshot: { title: '新款小号', code: 'B-01' },
      };
      const before = calls.length;
      const form =
        '<p>本店</p><label>商品主标题<input></label><label>商家编码<input></label><label>售价<input></label>';
      const url = 'https://item.upload.taobao.com/sell/v2/publish.htm?catId=200';
      const run = (field) => agent.fillTaobao(task, field, bridge, signal, () => {});
      await load(url + '&dbDraftId=123', form);
      assert.equal(await run('title'), false);
      await load(url, form.replace('本店', '其他店'));
      assert.equal(await run('title'), false);
      await load(url, form + '<label>商品标题<input></label>');
      assert.equal(await run('title'), false);
      assert.equal(calls.length, before);
      await load(url, form);
      assert.equal(await run('title'), true);
      assert.equal(await run('outerId'), true);
      assert.deepEqual(
        await page.locator('input').evaluateAll((nodes) => nodes.map((n) => n.value)),
        ['新款小号', 'B-01', ''],
      );
      assert.equal(calls.length, before + 2);
      task.productSnapshot.title = '第二个商品';
      await load(url, form);
      assert.equal(await run('title'), true);
      assert.equal(await page.locator('input').first().inputValue(), '第二个商品');
      assert.equal(calls.length, before + 2);
      assert.doesNotMatch(JSON.stringify(calls.slice(before)), /新款小号|第二个商品|本店|B-01/);
      task.saveAttemptedAt = 'submitted';
      assert.equal(await run('outerId'), false);
    },
  );
  await t.test(
    '京东公开页的顶部登录入口不影响缺项补读，只允许原页、同一类目路径和唯一候选',
    async () => {
      const count = calls.length;
      const id = '790411';
      const nav =
        '<div id="shortcut-2024"><li class="login"><a class="link-login" href="#login">你好，请登录</a> 免费注册</li></div>';
      const head = '<div class="sku-name"><span class="sku-name-title">公开商品标题</span></div>';
      const crumb = (leaf = '5678', name = '测试类目') =>
        '<div id="crumb-wrap"><div class="w"><div class="crumb clearfix"><div class="item first"><a href="https://list.jd.com/list.html?cat=1234">家庭清洁</a></div><div class="item"><a href="https://list.jd.com/list.html?cat=1234,' +
        leaf +
        '">' +
        name +
        '</a></div><div class="item ellipsis">勿带上品牌</div></div></div></div>';
      const base = {
        ...empty(),
        title: '公开商品标题',
        main: ['https://img10.360buyimg.com/goods/photo.jpg'],
      };
      const run = (original = base) =>
        agent.recoverLink(publicUrl(id), original, bridge.eval, signal);
      for (const wrong of [
        crumb() + '请登录后查看商品详情',
        crumb() + '请完成安全验证',
        crumb() + '<input type="password">',
        crumb().replace('1234,5678', '9911,5678'),
        crumb().replace('list.jd.com', 'example.invalid'),
        crumb() + crumb(),
      ]) {
        await load(publicUrl(id), nav + head + wrong);
        assert.equal((await run()).sourceCategory, undefined);
      }
      assert.equal(calls.length, count);
      await load(publicUrl(id), nav + head + crumb());
      const first = await run();
      assert.equal(first.sourceCategory, '家庭清洁 > 测试类目');
      assert.equal(first.sourceCategoryId, '5678');
      assert.equal(first.title, base.title);
      assert.equal(first.price, '');
      assert.equal(calls.length, count + 1);
      assert.deepEqual(calls.at(-1).fields, ['sourceCategory']);
      assert.doesNotMatch(
        JSON.stringify(calls.at(-1)) + JSON.stringify(agent.rules()),
        /公开商品|家庭清洁|测试类目|1234|5678|https:/,
      );
      await load(publicUrl(id), nav + head + crumb('8765', '另一类目'));
      const second = await run();
      assert.equal(second.sourceCategory, '家庭清洁 > 另一类目');
      assert.equal(second.sourceCategoryId, '8765');
      assert.equal(calls.length, count + 1);
      const original = { ...base, sourceCategory: '已有来源类目', sourceCategoryId: '1111' };
      assert.deepEqual(await run(original), original);
    },
  );
});
