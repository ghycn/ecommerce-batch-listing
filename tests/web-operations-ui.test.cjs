const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setup, capture } = require('./fixtures/web-workspace.cjs');

test(
  '正在保存的进度弹窗断线后提示并自动回到已核验记录，不重复触发建稿',
  { timeout: 45000 },
  async (t) => {
    const delay = Promise.withResolvers();
    const f = await setup(t, false, { beforeReadback: () => delay.promise });
    if (!f) return;
    const { page, store, temp, fixtures, button, nav, hits, errors, actions } = f;
    const link = 'https://item.taobao.com/item.htm?id=625819315';
    const image = await require('../dist-electron/electron/importer').saveImageBytes(
      fs.readFileSync('resources/icon.png'),
      '1.png',
      path.join(temp, 'assets'),
    );
    store.saveAssets([image]);
    fixtures.set(link, {
      platform: 'taobao',
      goodsId: '625819315',
      title: '帆布拉链收纳包',
      sourceCategory: '办公文具 > 收纳包',
      brand: '',
      price: '28.90',
      main: [image],
      detail: [image],
      variants: [],
      warnings: [],
    });
    const dialog = page.getByRole('dialog');
    const polls = [];
    await nav('店铺商品采集');
    await page.locator('#link-text').fill(link);
    await button('开始采集').click();
    await page.getByText(/采集结果 1 \/ 1/).waitFor();
    await page.getByPlaceholder('省或直辖市').fill('天津');
    await page.getByPlaceholder('市', { exact: true }).fill('天津');
    await button('核对商品并选店').click();
    await button('保存商品资料').click();
    await dialog.locator('input[name=target-shop]').first().check();
    await dialog.getByText(/1 项中可执行 1 项/).waitFor();
    await page.route('**/__goods/draft-status', async (route) => {
      polls.push(route.request().postDataJSON());
      if (polls.length === 1) return route.abort('failed');
      return route.continue();
    });
    try {
      await button('保存到 1 家店铺草稿箱').click();
      await dialog
        .getByRole('alert')
        .filter({ hasText: '正在重新连接' })
        .waitFor({ timeout: 4800 });
      assert.equal(hits.length, 1);
      await capture(page, '08-offline-progress');
    } finally {
      delay.resolve();
    }
    await dialog.getByText(/66001/).first().waitFor();
    assert.equal(await dialog.getByText(/正在重新连接/).count(), 0);
    assert(polls.length >= 2);
    assert(polls.every((v) => v.cursor && typeof v.cursor === 'string'));
    assert.equal(actions.filter((v) => v === 'draft-start-ready').length, 1);
    assert.equal(hits.length, 1);
    assert.deepEqual(errors, []);
  },
);

async function seedShopPicker(f, prices) {
  const { page, store, temp, button, nav } = f;
  const { sanitizeProducts } = require('../dist-electron/electron/product-service');
  const { toTargetProduct } = require('../dist-electron/src/product-links');
  const image = await require('../dist-electron/electron/importer').saveImageBytes(
    fs.readFileSync('resources/icon.png'),
    '1.png',
    path.join(temp, 'assets'),
  );
  store.saveAssets([image]);
  const items = sanitizeProducts(
    store,
    prices.map((price, i) =>
      toTargetProduct(
        {
          goodsId: String(520010101 + i),
          platform: 'taobao',
          title: '管乐配件收纳袋' + i,
          brand: '示例',
          price,
          main: [image],
          detail: [image],
          variants: [],
          warnings: [],
        },
        'taobao',
        { category: '乐器配件 > 收纳袋', originProvince: '天津', originCity: '天津', stock: '0' },
      ),
    ),
  );
  store.saveProducts(items);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await nav('商品资料');
  await page.getByLabel('选择本页本机检查通过的商品').check();
  await button('选择店铺').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('选择目标店铺', { exact: true }).waitFor();
  return { dialog, shops: dialog.locator('input[name=target-shop]') };
}
test(
  '多店预检修复商品后保留全部勾选、分店调价与前缀，重新预检后再由用户启动',
  { timeout: 45000 },
  async (t) => {
    const f = await setup(t);
    if (!f) return;
    const { page, button, errors, hits, store, actions } = f;
    const { dialog, shops } = await seedShopPicker(f, ['20', '68']);
    await shops.first().check();
    await shops.nth(1).check();
    await button('一键防重').click();
    await dialog.getByLabel('价格调整').selectOption('fixed');
    await dialog.getByRole('spinbutton', { name: /加减金额/ }).fill('-25');
    await dialog.getByText(/4 项中可执行 3 项/).waitFor();
    // 第一件调价后为负，预览必须跳过它，展示同店实际可执行的商品。
    assert.equal(await dialog.getByText(/一口价 ¥68 → ¥43/).count(), 1);
    await dialog.getByRole('button', { name: '编辑资料', exact: true }).click();
    await dialog.getByRole('tab', { name: /规格与价格/ }).click();
    await dialog.getByLabel(/组合 1 一口价/).fill('39');
    await button('保存商品资料').click();
    await dialog.getByText('选择目标店铺', { exact: true }).waitFor();
    assert.equal(await shops.evaluateAll((rows) => rows.filter((r) => r.checked).length), 2);
    await dialog.getByText(/4 项中可执行 4 项/).waitFor();
    assert.equal(await dialog.getByLabel('价格调整').inputValue(), 'fixed');
    assert.equal(await dialog.getByRole('spinbutton', { name: /加减金额/ }).inputValue(), '-25');
    assert.equal(await dialog.getByLabel('SKU 编码前缀').inputValue(), 'S2-');
    assert.equal(await page.locator('dialog[open]').count(), 1);
    assert.equal(hits.length, 0);
    assert.equal(store.all('tasks').length, 0);
    assert.equal(actions.filter((op) => op.startsWith('draft-start')).length, 0);
    assert.deepEqual(errors, []);
    await capture(page, '09-repaired-batch');
  },
);

test('规格表只补空白库存，保留明确的零库存和单独设置的库存', { timeout: 35000 }, async (t) => {
  const f = await setup(t);
  if (!f) return;
  const { page, button, store, hits } = f;
  const { dialog } = await seedShopPicker(f, ['39']);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '编辑资料', exact: true }).click();
  await dialog.getByRole('tab', { name: /规格与价格/ }).click();
  const stock = (i) => dialog.getByLabel('组合 ' + i + ' 库存（件）');
  assert.equal(await stock(1).inputValue(), '0');
  assert.equal(await dialog.locator('.sku-bulk').count(), 0);
  await button('添加规格组合').click();
  await stock(2).fill('7');
  await button('添加规格组合').click();
  const bulk = dialog.getByRole('button', { name: '只填空白库存' });
  const amount = dialog.getByLabel('补齐空白库存的件数');
  await amount.fill('-2');
  assert(await bulk.isDisabled());
  await amount.fill('18');
  await bulk.click();
  assert.deepEqual(await Promise.all([1, 2, 3].map((i) => stock(i).inputValue())), [
    '0',
    '7',
    '18',
  ]);
  await button('添加规格组合').click();
  await amount.fill('0');
  await bulk.click();
  assert.equal(await stock(4).inputValue(), '0');
  assert.equal(await dialog.locator('.sku-bulk').count(), 0);
  assert.equal(store.all('products')[0].skus[0].stock, '0');
  assert.equal(hits.length, 0);
});

test(
  '解析导入包时停止采集，文件返回后也不发起采集或取消其他窗口的任务',
  { timeout: 35000 },
  async (t) => {
    const f = await setup(t);
    if (!f) return;
    const { page, nav, button, actions } = f;
    await nav('店铺商品采集');
    await page.evaluate(() => {
      const original = File.prototype.text;
      File.prototype.text = async function () {
        if (this.name === 'delayed.json') {
          await new Promise((resolve) => {
            window.finishLocalRead = resolve;
          });
        }
        return original.call(this);
      };
    });
    const buffer = Buffer.from(
      JSON.stringify({
        format: 'goods-links-v1',
        items: [
          {
            platform: 'taobao',
            goodsId: '208857613',
            title: '临时测试商品',
            variants: [],
            main: [],
            detail: [],
          },
        ],
      }),
    );
    await page
      .locator('#link-request input[type=file]')
      .setInputFiles({ name: 'delayed.json', mimeType: 'application/json', buffer });
    await page.waitForFunction(() => !!window.finishLocalRead);
    await button('停止').click();
    await page.evaluate(() => window.finishLocalRead());
    await button('开始采集').waitFor();
    assert.equal(actions.filter((a) => a === 'collect').length, 0);
    assert.equal(actions.filter((a) => a === 'cancel').length, 0);
    await page
      .getByText(/已停止/)
      .first()
      .waitFor();
  },
);

test(
  '启动回包丢失后选店弹窗锁定重复提交，恢复后按原选择重做只读预检',
  { timeout: 35000 },
  async (t) => {
    const f = await setup(t);
    if (!f) return;
    const { page, button, actions, store, hits } = f;
    const { dialog, shops } = await seedShopPicker(f, ['29']);
    await shops.first().check();
    await dialog.getByText(/1 项中可执行 1 项/).waitFor();
    await page.evaluate(() => {
      const post = window.fetch;
      window.fetch = async (...args) => {
        const response = await post(...args);
        if (response.url.endsWith('/__goods/draft-start-ready') && response.ok) {
          await response.text();
          throw new TypeError('模拟启动回包丢失');
        }
        return response;
      };
    });
    const start = button('保存到 1 家店铺草稿箱');
    await start.click();
    await dialog.getByText(/重新连接/).waitFor();
    assert(await start.isDisabled());
    await dialog.getByText(/1 项中可执行 0 项/).waitFor({ timeout: 6200 });
    assert.equal(await dialog.getByText(/无法连接|重新连接/).count(), 0);
    assert.equal(await button('暂无可保存项').isDisabled(), true);
    assert.equal(actions.filter((op) => op === 'draft-start-ready').length, 1);
    assert.equal(hits.length, 1);
    assert.equal(store.all('tasks').length, 1);
  },
);

test(
  '真实草稿模式仅展示本机浏览器会话和脚本设置，生图预览不能进入商品库',
  { timeout: 45000 },
  async (t) => {
    const f = await setup(t);
    if (!f) return;
    const { page, button, nav, actions, hits, errors, store } = f;
    const initial = page.getByRole('heading', { name: 'AI 生图工作台', includeHidden: true });
    assert.equal(await initial.count(), 0, '首次访问生图页才加载该工作台');
    await nav('浏览器管理');
    await page.getByText('测试商家1', { exact: true }).first().waitFor();
    assert.equal(await page.getByText(/星选家居旗舰店|演示门店|54345|比特浏览器直连/).count(), 0);
    await capture(page, '10-browser-sessions');
    await nav('设置');
    await page.getByText('网页扩展脚本', { exact: true }).first().waitFor();
    assert.equal(await page.getByText(/比特浏览器直连|MCP 通道|演示门店/).count(), 0);
    await page
      .getByText(/脚本复用 0 次/)
      .first()
      .waitFor();
    await capture(page, '11-web-settings');
    await button('模型与脚本库').click();
    await page.getByRole('dialog').getByText('扩展脚本', { exact: true }).waitFor();
    await button('完成').click();
    await nav('AI 生图');
    await page
      .getByText(/网页仅供预览/)
      .first()
      .waitFor();
    assert.equal(await page.getByText('确认图片并选择店铺上架').count(), 0);
    await capture(page, '12-studio-preview');
    const rejected = await page.evaluate(async () => {
      try {
        await window.desktop.aiImageCommitProduct({
          platform: 'taobao',
          slots: [],
          productInfo: { title: '演示图' },
        });
        return '';
      } catch (e) {
        return e.message;
      }
    });
    assert.match(rejected, /预览/);
    const safe = await page.evaluate(async () => {
      const desktop = window.desktop;
      const browser = await desktop.browserConnection();
      const bit = await desktop.bitbrowserList();
      const actions = await Promise.allSettled([
        desktop.bitbrowserOpen('demo'),
        desktop.copilotCreateAndStartTask({ productId: 'demo', shopId: 'demo' }),
        desktop.prepareTasks({ productIds: [], shopId: 'demo' }),
      ]);
      return {
        state: browser.state,
        hasBit: bit.available,
        profiles: bit.profiles.length,
        rejected: actions.map((item) => item.status),
      };
    });
    assert.deepEqual(safe, {
      state: 'unsupported',
      hasBit: false,
      profiles: 0,
      rejected: ['rejected', 'rejected', 'rejected'],
    });
    await nav('商品资料');
    assert.equal(store.all('products').length, 0);
    assert.equal(hits.length, 0);
    assert(
      !actions.some((op) =>
        /^(?:draft-start|save|check-order-session|pdd-login|web-agent-select)/.test(op),
      ),
    );
    assert.deepEqual(errors, []);
  },
);
test(
  '网页任务助手显示本批实际进度与回执，从空闲状态查看记录不会再次执行',
  { timeout: 45000 },
  async (t) => {
    const f = await setup(t);
    if (!f) return;
    const { page, button, actions, hits, errors } = f;
    const { dialog, shops } = await seedShopPicker(f, ['39']);
    await shops.first().check();
    await dialog.getByText(/1 项中可执行 1 项/).waitFor();
    await button('保存到 1 家店铺草稿箱').click();
    await dialog.getByText(/66001/).first().waitFor();
    await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
    await button('任务助手').click();
    const panel = page.getByRole('complementary', { name: '任务助手' });
    await panel.getByText('当前没有正在执行的商品任务', { exact: true }).waitFor();
    await panel
      .getByText(/已保存 1 件/)
      .first()
      .waitFor();
    await capture(page, '13-activity');
    await panel.getByRole('button', { name: '查看本批进度' }).click();
    await dialog.getByText(/66001/).first().waitFor();
    await button('关闭').click();
    await page.getByRole('button', { name: /查看最近任务.*测试商家1/ }).click({ timeout: 2400 });
    await dialog.getByText(/66001/).first().waitFor();
    assert.equal(hits.length, 1);
    assert.equal(actions.filter((op) => op.startsWith('draft-start')).length, 1);
    assert.deepEqual(errors, []);
  },
);

test(
  '用草稿编号定位已清理的原任务，只恢复指定记录并查看回执，不会再次保存',
  { timeout: 45000 },
  async (t) => {
    const f = await setup(t);
    if (!f) return;
    const { page, button, actions, hits, nav, store, errors } = f;
    const { dialog, shops } = await seedShopPicker(f, ['39', '60']);
    await shops.first().check();
    await dialog.getByText(/2 项中可执行 2 项/).waitFor();
    await button('保存到 1 家店铺草稿箱').click();
    await dialog
      .getByText(/已保存 2 .*2 件草稿/)
      .first()
      .waitFor();
    await button('关闭').click();
    await nav('执行记录');
    await page.getByLabel('搜索执行记录').fill('66001');
    const records = page.getByRole('region', { name: '执行记录列表' });
    await records.getByRole('article').nth(1).waitFor({ state: 'hidden' });
    assert.equal(await records.getByRole('article').count(), 1);
    await records.getByRole('button', { name: '清理', exact: true }).click();
    await records
      .getByRole('button', { name: /已清理.*1/ })
      .first()
      .waitFor();
    assert(store.all('tasks').find((row) => row.goodsId === '66001').clearedAt);
    await nav('商品资料');
    await page.getByLabel('选择本页本机检查通过的商品').check();
    await button('选择店铺').click();
    await shops.first().check();
    await dialog.getByText(/2 项中可执行 0 项/).waitFor();
    await dialog
      .getByRole('listitem')
      .filter({ hasText: '66001' })
      .getByRole('button', { name: '查看记录' })
      .click();
    await dialog.getByRole('heading', { name: '已清理的原任务' }).waitFor();
    await dialog.getByText(/66001/).first().waitFor();
    assert(store.all('tasks').find((row) => row.goodsId === '66001').clearedAt);
    await button('恢复这条记录并查看').click();
    await dialog.getByRole('heading', { name: '商品执行进度' }).waitFor();
    await dialog.getByText(/66001/).first().waitFor();
    assert(!store.all('tasks').some((row) => row.clearedAt));
    assert.equal(hits.length, 2);
    assert.equal(actions.filter((op) => op.startsWith('draft-start')).length, 1);
    assert.equal(actions.filter((op) => op === 'draft-restore').length, 1);
    assert.deepEqual(errors, []);
  },
);

test(
  '搜索和任务助手的快捷键互不抢焦点，编辑或选店弹窗打开时不触发后台快捷键',
  { timeout: 35000 },
  async (t) => {
    const f = await setup(t);
    if (!f) return;
    const { page, errors } = f;
    const { dialog } = await seedShopPicker(f, ['20']);
    const assistant = page.getByRole('complementary', { name: '任务助手' });
    await page.keyboard.press('Control+Shift+k');
    assert.equal(await assistant.count(), 0);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.keyboard.press('Control+k');
    assert(
      await page
        .getByLabel('搜索商品', { exact: true })
        .evaluate((input) => input === document.activeElement),
    );
    assert.equal(await assistant.count(), 0);
    await page.keyboard.press('Control+Shift+k');
    await assistant.waitFor();
    await page.keyboard.press('Escape');
    await assistant.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  },
);

test(
  '核对店铺时刷新，或浏览器遗失进度编号后重开，会自动找回同一任务且不再提交',
  { timeout: 50000 },
  async (t) => {
    const checking = Promise.withResolvers(),
      reading = Promise.withResolvers();
    const verified = Promise.withResolvers(),
      received = Promise.withResolvers();
    const f = await setup(t, false, {
      beforeVerify: () => {
        checking.resolve();
        return verified.promise;
      },
      beforeReadback: () => {
        reading.resolve();
        return received.promise;
      },
    });
    if (!f) return;
    const { page, button, actions, hits, store, errors } = f;
    const { dialog, shops } = await seedShopPicker(f, ['32']);
    await shops.first().check();
    await dialog.getByText(/1 项中可执行 1 项/).waitFor();
    try {
      await button('保存到 1 家店铺草稿箱').click();
      await checking.promise;
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByText('正在准备或核对商品任务', { exact: true }).waitFor({ timeout: 4200 });
      verified.resolve();
      await reading.promise;
      await dialog.getByRole('heading', { name: '商品执行进度' }).waitFor();
      await page.evaluate(() => localStorage.removeItem('goods-execution-progress-v1'));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await dialog.getByRole('heading', { name: '商品执行进度' }).waitFor();
      await dialog
        .getByText(/管乐配件收纳袋0/)
        .first()
        .waitFor();
      assert.equal(hits.length, 1);
    } finally {
      verified.resolve();
      received.resolve();
    }
    await dialog.getByText(/66001/).first().waitFor();
    assert.equal(actions.filter((op) => op === 'draft-start-ready').length, 1);
    assert.equal(hits.length, 1);
    assert.equal(store.all('tasks').length, 1);
    await button('关闭').click();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: '任务助手' }).waitFor();
    assert.equal(await page.locator('dialog[open]').count(), 0);
    assert.deepEqual(errors, []);
  },
);

test(
  '多店缩减为单店仍保留该店的调价和前缀，会话失效时先提示再允许仅处理有效店铺',
  { timeout: 45000 },
  async (t) => {
    const f = await setup(t);
    if (!f) return;
    const { page, button, actions, hits, store, errors, directoryRows } = f;
    const { dialog, shops } = await seedShopPicker(f, ['39']);
    await shops.nth(1).check();
    await shops.first().check();
    await button('一键防重').click();
    await dialog.getByLabel('价格调整').selectOption('fixed');
    await dialog.getByRole('spinbutton', { name: /加减金额/ }).fill('9');
    await dialog.getByText(/2 项中可执行 2 项/).waitFor();
    await shops.nth(1).uncheck();
    await dialog.getByText(/1 项中可执行 1 项/).waitFor();
    assert.equal(await dialog.getByRole('spinbutton', { name: /加减金额/ }).count(), 1);
    assert.equal(await dialog.getByRole('spinbutton', { name: /加减金额/ }).inputValue(), '9');
    await shops.nth(1).check();
    await dialog.getByText(/2 项中可执行 2 项/).waitFor();
    directoryRows[1].session = 'missing';
    await dialog.getByRole('button', { name: '刷新店铺' }).click();
    await dialog.getByText(/已选店铺中有 1 家暂不可用/).waitFor();
    const start = button('保存到 1 家店铺草稿箱');
    assert(await start.isDisabled());
    await button('移除不可用店铺').click();
    await dialog.getByText(/1 项中可执行 1 项/).waitFor();
    assert.equal(await dialog.getByText(/一口价 ¥39 → ¥48/).count(), 1);
    assert.equal(await dialog.getByText(/¥199/).count(), 0);
    await capture(page, '14-one-shop-rules');
    await start.click();
    await dialog.getByText(/66001/).first().waitFor();
    const [task] = store.all('tasks');
    assert.equal(task.shopId, directoryRows[0].id);
    assert.equal(task.listingRule.skuCodePrefix, 'S2-');
    assert.equal(Number(task.productSnapshot.skus[0].single), 48);
    assert.equal(Number(store.all('products')[0].skus[0].single), 39);
    assert.equal(hits.length, 1);
    assert.equal(actions.filter((op) => op.startsWith('draft-start')).length, 1);
    assert.deepEqual(errors, []);
  },
);

test('目录刷新时同一标识的店名变化，旧选择不会转投到新店名', { timeout: 30000 }, async (t) => {
  const f = await setup(t);
  if (!f) return;
  const { actions, hits, directoryRows } = f;
  const { dialog, shops } = await seedShopPicker(f, ['39']);
  await shops.first().check();
  await dialog.getByText(/1 项中可执行 1 项/).waitFor();
  directoryRows[0].name = '变更后的店铺';
  await dialog.getByRole('button', { name: '刷新店铺' }).click();
  await dialog.getByText(/店铺身份发生变化/).waitFor();
  assert(await shops.first().isDisabled());
  assert(!(await shops.first().isChecked()));
  assert.equal(hits.length, 0);
  assert(!actions.includes('draft-start-ready'));
});

test('首次加载失败显示重连入口，重连仅读取本机资料和状态', { timeout: 35000 }, async (t) => {
  const f = await setup(t);
  if (!f) return;
  const { page, button, hits, errors, actions } = f;
  await button('开始采集').waitFor();
  await page.route(
    '**/__goods/load',
    (route) => route.fulfill({ status: 502, body: '<html>临时服务错误</html>' }),
    { times: 1 },
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('alert').filter({ hasText: /502/ }).waitFor();
  assert.equal(await page.getByText('临时服务错误').count(), 0);
  await button('重新连接').click();
  await button('开始采集').waitFor();
  assert.equal(await button('重新连接').count(), 0);
  assert.equal(hits.length, 0);
  assert(!actions.some((op) => op === 'save' || op.startsWith('draft-start')));
  assert.deepEqual(errors, []);
});

test('生图模块加载中断只影响该页面，仍可查看原商品和执行记录', { timeout: 30000 }, async (t) => {
  const f = await setup(t);
  if (!f) return;
  const { page, button, nav, errors, actions } = f;
  await seedShopPicker(f, ['39']);
  await page.keyboard.press('Escape');
  await page.route('**/src/images/AiImageStudio.tsx*', (route) => route.abort('failed'), {
    times: 1,
  });
  await nav('AI 生图');
  await page
    .getByRole('alert')
    .filter({ hasText: '生图工作台暂时无法加载' })
    .waitFor({ timeout: 2800 });
  await nav('商品资料');
  await button('选择店铺').waitFor();
  await nav('执行记录');
  await page.getByRole('heading', { name: '执行记录', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  assert(!actions.includes('draft-start-ready'));
});
