const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { launchBrowser } = require('./page-agent-browser.cjs');
const room = () => require('../dist-electron/electron/platforms/taobao-room');
const rows = () =>
  Array.from({ length: 10 }, (_, i) => ({
    id: String(9201 + i),
    name: '原草稿' + i,
    lastModify: '2026-11-' + String(i + 1).padStart(2, '0') + ' 02:04:05',
  }));
const task = () => ({
  id: randomUUID(),
  shopId: 'order:' + '1'.repeat(64),
  shopName: '测试商家',
  platform: 'taobao',
  taobaoDraftCategory: '500',
  title: '新商品',
  code: 'NEW',
  status: 'running',
  time: '2026-12-30T00:00:00Z',
  startedAt: '2026-12-30T00:00:00Z',
  webDraftOnly: true,
  productSnapshot: { code: 'NEW', title: '新商品' },
});
test('千牛仅在 10/10 时选一条，同款旧测试优先，否则选择最早修改的旧草稿', () => {
  const { chooseOldDraft } = room();
  const all = rows(),
    t = task();
  assert.equal(chooseOldDraft(all.slice(1), t, []), undefined);
  assert.equal(chooseOldDraft([...all].reverse(), t, []).id, '9201');
  const prior = {
    ...t,
    id: randomUUID(),
    status: 'succeeded',
    goodsId: '9205',
    title: '原草稿4',
    result: { goodsId: '9205' },
    saveAttemptedAt: '2026-11-04T18:04:05Z',
    productSnapshot: { title: '原草稿4', code: 'NEW', skus: [{ stock: '0', single: '9999' }] },
  };
  assert.equal(chooseOldDraft(all, t, [prior]).id, '9205');
  for (const changed of [
    { shopId: 'other' },
    { goodsId: '3111' },
    { status: 'uncertain' },
    { saveAttemptedAt: '2026-10-10T00:00:00Z' },
  ])
    assert.equal(chooseOldDraft(all, t, [{ ...prior, ...changed }]).id, '9201');
  for (const patch of [
    { id: '9202' },
    { name: '原草稿1', lastModify: all[1].lastModify },
    { lastModify: '2026-02-31 15:04:55' },
    { id: 'one' },
  ])
    assert.throws(
      () => chooseOldDraft([{ ...all[0], ...patch }, ...all.slice(1)], t, []),
      /核对|唯一|变化/,
    );
});
test(
  '千牛满额清理只点草稿弹窗中的指定一行，备份落盘后才能删，网页变化、暂停和重试不多删',
  { timeout: 40000 },
  async (t) => {
    const browser = await launchBrowser(t);
    if (!browser) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-room-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const page = await browser.newPage();
    const origin = 'https://item.upload.taobao.com';
    let state;
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, origin);
      assert.equal(route.request().method(), 'GET');
      if (url.pathname === '/sell/draftList.json') {
        state.reads++;
        if (state.mutateAt === state.reads) state.data[0].lastModify = '2026-11-01 03:04:05';
        if (state.temporary && state.reads === 3)
          return route.fulfill({ json: { success: true, count: 0, list: [] } });
        return route.fulfill({
          json: {
            success: true,
            count: state.data.length,
            list: state.data.map((r) => ({
              ...r,
              loadUrl: '/sell/v2/draft.htm?dbDraftId=' + r.id,
            })),
          },
        });
      }
      if (url.pathname === '/sell/v2/draft.htm') {
        const row = state.data.find((r) => r.id === url.searchParams.get('dbDraftId'));
        const form = {
          title: row.name,
          outerId: 'OLD-1',
          catProp: { 'p-20000': { text: '原品牌' } },
          price: 10,
          quantity: 0,
          startTime: { type: 2 },
          mainImagesGroup: { images: [{ url: '//img.alicdn.com/shop/image.jpg?token=abcdef' }] },
          sku: [],
          descRepublicOfSell: {
            descPageRenderParam: { catId: state.badCat ? 501 : 500 },
            descPageCommitParam: { newItem: true, templateContent: JSON.stringify({ groups: [] }) },
          },
        };
        return route.fulfill({
          contentType: 'text/html',
          body:
            '<script>window.Json = ' +
            JSON.stringify({
              models: { formValues: { ...form, csrfToken: 'NEVER', sessionKey: 'PRIVATE' } },
              cookie: 'SECRET',
            }) +
            '; window.hacked=true</script>',
        });
      }
      if (url.pathname !== '/sell/v2/publish.htm') return route.abort();
      return route.fulfill({
        contentType: 'text/html;charset=utf-8',
        body: `
    <p>商品发布</p><p id="shop">测试商家</p><div id="sell-field-title"><input id="newtitle" value="新商品"></div><div id="sell-field-outerId"><input id="newcode" value="NEW"></div>
    <div class="next-btn-group"><button type="button" onclick="window.wrong++">保存草稿</button>
    <button id="open" type="button" onclick="document.getElementById('drafts').hidden=false"><i class="next-icon-email"></i>${state.data.length}</button></div>
    <div id="drafts" hidden>${state.data.map((r) => '<div class="draftListItem-test"><div class="draftItemName-test">' + r.name + '</div><span>' + r.lastModify + '</span><a class="draftItemDelete-test" data-id="' + r.id + '">删除</a></div>').join('')}</div>
    <button type="button" onclick="window.wrong++">删除</button><button type="button" onclick="window.wrong++">提交</button>
    <div id="prompt" role="alertdialog" hidden><div>${state.badModal ? '删除商品？' : '确定删除该草稿？删除草稿不影响您现在编辑的内容'}</div><button type="button" id="remove">删除</button><button type="button">取消</button></div>
    <script>window.wrong=0; window.clicked=[];
    document.querySelectorAll('a').forEach(a=>a.onclick=()=>{window.chosen=a.dataset.id;document.querySelector('#prompt').hidden=false; if(${!!state.changeProduct})document.querySelector('#newtitle').value='别的商品'});
    document.querySelector('#remove').onclick=async()=>{window.clicked.push(window.chosen);document.querySelector('#prompt').hidden=true;await window.removed(window.chosen)};
    </script>`,
      });
    });
    await page.exposeFunction('removed', (id) => {
      state.clicked.push(id);
      if (!state.unknown) state.data = state.data.filter((r) => r.id !== id);
    });
    const prepare = async (options = {}) => {
      state = { data: rows(), reads: 0, clicked: [], ...options };
      const t = task(),
        records = [];
      await page.goto(origin + '/sell/v2/publish.htm?catId=500');
      await page.evaluate(async () => {
        await (await fetch('/sell/draftList.json?catId=500')).json();
      });
      state.reads = 0;
      const bridge = {
        ownsCurrentTab: true,
        eval: (code) => page.evaluate(code),
        wait: async (fn, _n, message) => {
          for (let i = 0; i < 4; i++) {
            const v = await fn();
            if (v) return v;
            await new Promise((ok) => setTimeout(ok, 12));
          }
          throw Error(message);
        },
      };
      const context = {
        guard() {
          if (state.abort) throw Error('暂停');
        },
        patch(v) {
          Object.assign(t, v);
          records.push(v.draftCleanup?.state);
          if (v.draftCleanup?.state === 'backed_up' && state.cancel) state.abort = true;
        },
      };
      const run = () =>
        room().ensureTaobaoRoom({
          bridge,
          task: t,
          context,
          directory: dir,
          history: [],
          enabled: true,
        });
      return { run, t, records, bridge, context };
    };
    await t.test('不足十条不删除也不备份', async () => {
      const x = await prepare({ data: rows().slice(1) });
      await x.run();
      assert(!x.t.draftCleanup);
      assert.equal(state.clicked.length, 0);
    });
    await t.test('恰好删除一条，保留备份，记录里没有登录令牌，重试不再删除', async () => {
      const x = await prepare();
      await x.run();
      assert.equal(x.t.draftCleanup.state, 'removed');
      assert.deepEqual(state.clicked, ['9201']);
      const backup = await room().loadDraftBackup(dir, x.t);
      assert.equal(backup.draft.id, '9201');
      assert.equal(backup.product.title, '原草稿0');
      assert.doesNotMatch(JSON.stringify(backup), /NEVER|PRIVATE|SECRET|token=|csrfToken/);
      assert.deepEqual(x.records.filter(Boolean), ['backed_up', 'pending', 'removed']);
      assert.equal(await page.evaluate(() => window.wrong), 0);
      assert(!(await page.evaluate(() => window.hacked)));
      await x.run();
      assert.equal(state.clicked.length, 1);
      const old = { ...x.t, draftCleanup: { ...x.t.draftCleanup, id: '9999' } };
      await assert.rejects(room().loadDraftBackup(dir, old));
    });
    await t.test(
      '权限关闭、外来页、错店、错类目、列表变化、弹窗不符及暂停，均不触发确认',
      async () => {
        for (const option of [
          { badModal: true },
          { temporary: true },
          { cancel: true },
          { wrongCode: true },
          { changeProduct: true },
          { badCat: true },
          { mutateAt: 2 },
          { wrongShop: true },
          { external: true },
          { disabled: true },
        ]) {
          const x = await prepare(option);
          if (option.wrongCode) await page.locator('#newcode').fill('EDITED');
          if (option.wrongShop)
            await page.locator('#shop').evaluate((e) => (e.innerText = '别的店'));
          if (option.external) x.bridge.ownsCurrentTab = false;
          if (option.disabled)
            await room().ensureTaobaoRoom({
              bridge: x.bridge,
              task: x.t,
              context: x.context,
              directory: dir,
              history: [],
              enabled: false,
            });
          else await assert.rejects(x.run(), undefined, JSON.stringify(option));
          assert.equal(state.clicked.length, 0, JSON.stringify(option));
        }
      },
    );
    await t.test('备份后暂停，清单未变时只复核同一份备份，续办不换对象', async () => {
      const x = await prepare({ cancel: true });
      await assert.rejects(x.run(), /暂停/);
      assert.equal(x.t.draftCleanup.state, 'backed_up');
      assert.equal(state.clicked.length, 0);
      state.abort = false;
      state.cancel = false;
      await x.run();
      assert.deepEqual(state.clicked, ['9201']);
      assert.equal(x.records.filter((v) => v === 'backed_up').length, 1);
      assert.equal(x.t.draftCleanup.state, 'removed');
      const y = await prepare({ cancel: true });
      await assert.rejects(y.run(), /暂停/);
      state.abort = false;
      state.cancel = false;
      state.data[2].lastModify = '2026-11-03 10:10:10';
      await assert.rejects(y.run());
      assert.deepEqual(state.clicked, []);
    });
    await t.test('删除响应不明只读复查，不再次点击', async () => {
      const x = await prepare({ unknown: true });
      await assert.rejects(x.run(), /核对|结果/);
      assert.equal(x.t.draftCleanup.state, 'uncertain');
      await assert.rejects(x.run(), /核对|结果|满额/);
      assert.deepEqual(state.clicked, ['9201']);
    });
  },
);

test('同店同类目还有未核实的腾位操作时，不为其他商品再次选择旧稿', () => {
  const { chooseOldDraft } = room();
  const next = task();
  const prior = {
    ...task(),
    status: 'awaiting_user',
    clearedAt: 'date',
    draftCleanup: { state: 'pending', category: '500', id: '8321' },
  };
  const pick = (old) => chooseOldDraft(rows(), next, [old]);
  for (const state of ['pending', 'uncertain']) {
    assert.throws(
      () => pick({ ...prior, draftCleanup: { ...prior.draftCleanup, state } }),
      /原任务|待核对|待核实/,
    );
  }
  for (const change of [
    { shopId: 'other' },
    { draftCleanup: { ...prior.draftCleanup, category: '501' } },
    { draftCleanup: { ...prior.draftCleanup, state: 'removed' } },
  ]) {
    assert.equal(pick({ ...prior, ...change }).id, '9201');
  }
});
