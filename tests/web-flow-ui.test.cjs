const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setup, capture } = require('./fixtures/web-workspace.cjs');

test(
  '网页版可读本地文件夹、保存资料、跳过掉线店、回看回执并拦截重复，按钮无入仓或发布',
  { timeout: 80000 },
  async (t) => {
    const f = await setup(t);
    if (!f) return;
    const { page, temp, store, nav, button, hits, errors, actions } = f;
    const dialog = page.getByRole('dialog');
    try {
      await nav('店铺管理');
      const policy = page.getByRole('checkbox', { name: /千牛同类目满额/ });
      await policy.check();
      await page.waitForFunction(() =>
        document.querySelector('.draft-room-policy input:checked:not(:disabled)'),
      );
      await nav('商品资料');
      const root = path.join(temp, '户外收纳包');
      const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 800;
        const ctx = canvas.getContext('2d');
        return ['#004e65', '#423010', '#997e1a', '#b02850'].map((c) => {
          ctx.fillStyle = c;
          ctx.fillRect(0, 0, 800, 800);
          return canvas.toDataURL('image/png').split(',')[1];
        });
      });
      for (const [i, name] of [
        '主图/1.png',
        '详情图片/10.png',
        '详情图片/2.png',
        'SKU图/红色.png',
      ].entries()) {
        const file = path.join(root, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(png[i], 'base64'));
      }
      const choose = async () => {
        const selected = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: /选择文件夹/ }).click();
        await (await selected).setFiles(root);
        await dialog.getByText('整理本地商品素材', { exact: true }).waitFor();
      };
      await choose();
      await dialog.getByLabel('每款售价（元）').fill('77.90');
      await dialog.getByLabel('每款库存（件）').fill('0');
      await dialog.getByLabel('发货省份').fill('天津');
      await dialog.getByLabel('发货城市').fill('天津');
      await capture(page, '01-materials');
      await button('核对商品资料').click();
      await button('保存商品资料').click();
      await dialog.getByText('选择目标店铺', { exact: true }).waitFor();
      const product = store.all('products')[0];
      assert.equal(product.images[product.detail[0]].name, '2.png');
      assert.equal(product.skus[0].stock, '0');
      assert.equal(product.transfer.automatic, true);
      assert.equal(await dialog.getByRole('radio').count(), 0);
      const pick = dialog.locator('input[name=target-shop]');
      await pick.nth(0).check();
      await pick.nth(1).check();
      await dialog.getByText(/2 项中可执行 2 项/).waitFor();
      await capture(page, '02-plan');
      await button('保存到 2 家店铺草稿箱').click();
      await dialog.getByText(/66001/).first().waitFor();
      await capture(page, '03-result');
      assert.equal(hits.length, 1);
      await button('关闭').click();
      await nav('执行记录');
      await page.getByText(/本批建任务 1 项/).waitFor();
      await page.getByText(/请核对店铺登录/).waitFor();
      await capture(page, '04-history');
      await nav('商品资料');
      await choose();
      await button('直接选择店铺').click();
      await pick.first().check();
      await dialog.getByText(/已拦截重复创建/).waitFor();
      assert(await button('暂无可保存项').isDisabled());
      assert.equal(actions.filter((a) => a === 'material-image').length, 4);
      assert.equal(actions.filter((a) => a === 'draft-start-ready').length, 1);
      assert(!actions.includes('draft-warehouse'));
      assert.deepEqual(errors, []);
    } catch (e) {
      await capture(page, 'failed');
      throw Error(
        e.message +
          ' ' +
          errors.join(' ') +
          '\n' +
          (await page.locator('body').innerText()).slice(-740) +
          '\n' +
          actions.slice(-16).join(' '),
      );
    }
  },
);

if (process.env.GOODS_OFFLINE_CASE_DIR)
  test(
    '本地实物资料在隔离网页按原图顺序整理，再次导入命中全部素材',
    { timeout: 80000 },
    async (t) => {
      const f = await setup(t);
      if (!f) return;
      const { nav, page, button, actions, hits, store } = f;
      await nav('商品资料');
      for (const [name, main, detail, sku] of [
        ['巴哈小号', 2, 25, 3],
        ['柳泽萨克斯', 5, 11, 0],
      ]) {
        const folder = path.join(process.env.GOODS_OFFLINE_CASE_DIR, name);
        const dialog = page.getByRole('dialog');
        for (let round = 1; round <= 2; round++) {
          const old = actions.filter((v) => v === 'material-image').length;
          const pending = page.waitForEvent('filechooser');
          await page.getByRole('button', { name: /选择文件夹/ }).click();
          const chooser = await pending;
          const start = performance.now();
          await chooser.setFiles(folder);
          await dialog.getByText('整理本地商品素材', { exact: true }).waitFor();
          const duration = Math.round(performance.now() - start);
          const read = actions.filter((v) => v === 'material-image').length - old;
          const displayed = await dialog.innerText();
          assert(
            displayed.includes(main + ' 张主图 · ' + detail + ' 张详情图 · ' + sku + ' 张规格图'),
            displayed,
          );
          if (name === '柳泽萨克斯') assert.match(displayed, /跳过 1 张备用长图/);
          if (round === 2) assert.equal(read, 0);
          t.diagnostic(
            name +
              ' 第 ' +
              round +
              ' 遍 · 选择目录到素材预览 ' +
              duration +
              ' ms · 新增到临时库 ' +
              read +
              ' 张',
          );
          await button('取消').click();
        }
      }
      assert.equal(store.all('products').length, 0);
      assert.equal(store.all('tasks').length, 0);
      assert.equal(hits.length, 0);
    },
  );

test(
  '一份天猫商品在网页分配到四个平台，跨平台分别选店并仅生成四份草稿任务',
  { timeout: 65000 },
  async (t) => {
    const f = await setup(t);
    if (!f) return;
    const { page, nav, button, temp, fixtures, store, hits, actions, errors } = f;
    try {
      const link = 'https://detail.tmall.com/item.htm?id=886603399';
      const contents = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 800;
        const ctx = canvas.getContext('2d');
        return ['teal', 'purple', 'orange', 'red', 'green', 'blue'].map((c) => {
          ctx.fillStyle = c;
          ctx.fillRect(0, 0, 800, 800);
          return canvas.toDataURL('image/png').split(',')[1];
        });
      });
      const pictures = await Promise.all(
        contents.map((bytes, i) =>
          require('../dist-electron/electron/importer').saveImageBytes(
            Buffer.from(bytes, 'base64'),
            i + '.png',
            path.join(temp, 'assets'),
          ),
        ),
      );
      store.saveAssets(pictures);
      fixtures.set(link, {
        platform: 'tmall',
        goodsId: '886603399',
        sourceCategory: '办公用品 > 收纳包',
        title: '纯棉帆布便携式文具笔袋学生用品收纳包',
        brand: '示例',
        price: '99',
        variants: [],
        warnings: [],
        main: pictures.slice(0, 3),
        detail: pictures.slice(3),
      });
      await nav('店铺商品采集');
      await button('扩展脚本').click();
      await page
        .getByRole('dialog')
        .getByText(/自动恢复共用 10 秒/)
        .first()
        .waitFor();
      await button('完成').click();
      await page.locator('#link-text').fill(link);
      await button('开始采集').click();
      await page.locator('.extra-markets summary').click();
      for (const target of ['京东', '抖店', '拼多多']) {
        await page.locator('.extra-markets').getByLabel(target, { exact: true }).check();
        await page.getByLabel(target + '运费模板').fill('目标模板' + target);
      }
      await page.getByLabel('拼多多参考价').fill('119');
      await page.getByLabel('拼多多发货承诺').selectOption('48小时');
      await page.getByPlaceholder('省或直辖市').fill('天津');
      await page.getByPlaceholder('市', { exact: true }).fill('天津');
      await page.getByLabel('每个 SKU 库存').fill('0');
      for (const [width, height] of [
        [1440, 900],
        [1280, 760],
        [1100, 710],
      ]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(
          () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))),
        );
        const next = button('核对 4 份资料并选店');
        const visible = await next.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return [box.left + 5, box.right - 5].every((x) =>
            [box.top + 4, box.bottom - 4].every((y) =>
              el.contains(document.elementFromPoint(x, y)),
            ),
          );
        });
        await capture(page, '05-' + width);
        assert(visible, '加选平台后选店按钮应完整可见 ' + width);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await capture(page, '05-targets');
      await button('核对 4 份资料并选店').click();
      await button('保存商品资料').click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText('选择目标店铺', { exact: true }).waitFor();
      const pick = dialog.locator('input[name=target-shop]');
      assert.equal(await pick.count(), 5);
      for (const n of [0, 2, 3]) await pick.nth(n).check();
      await button('选择此平台').click();
      assert.equal(await dialog.locator('input[name=target-shop]:checked').count(), 3);
      assert.equal(await dialog.locator('input[name=target-shop]:focus').count(), 1);
      assert.equal(
        await dialog.locator('input[name=target-shop]:focus').getAttribute('value'),
        await pick.nth(4).getAttribute('value'),
      );
      await pick.nth(4).check();
      await dialog.getByText(/4 项中可执行 4 项/).waitFor();
      await capture(page, '06-multi');
      await button('保存到 4 家店铺草稿箱').click();
      await dialog
        .getByText(/已保存 4 .*4 件草稿/)
        .first()
        .waitFor();
      for (let n = 0; n < 100 && hits.length < 4; n++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      const tasks = store.all('tasks');
      assert.equal(hits.length, 4);
      assert.equal(tasks.length, 4);
      const { linkTarget } = require('../dist-electron/src/domain');
      assert.deepEqual(tasks.map((t) => linkTarget(t.productSnapshot)).sort(), [
        'douyin',
        'jd',
        'pdd',
        'taobao',
      ]);
      for (const t of tasks) {
        const p = t.productSnapshot;
        assert.equal(p.transfer.sourceId, '886603399');
        assert.equal(p.transfer.automatic, true);
        assert.equal(p.skus[0].stock, '0');
        assert.equal(p.skus[0].single, '99');
        assert.deepEqual(
          [...p.main, ...p.detail].map((k) => p.images[k].id),
          pictures.map((a) => a.id),
        );
        assert.equal(t.webDraftOnly, true);
      }
      assert(!actions.some((a) => a === 'draft-warehouse'));
      assert.equal(actions.filter((a) => a === 'collect').length, 1);
      assert.deepEqual(errors, []);
    } catch (e) {
      await capture(page, 'failed-multi');
      throw Error(
        e.message +
          ' ' +
          errors.join(' ') +
          '\n' +
          (await page.locator('body').innerText()).slice(-800) +
          '\n' +
          actions.slice(-12).join(' '),
      );
    }
  },
);

test(
  '网页版混贴不同平台同时读取、同源排队、原序展示且只重试失败商品',
  { timeout: 45000 },
  async (t) => {
    const f = await setup(t);
    if (!f) return;
    const { page, nav, fixtures, button, errors } = f;
    const sources = [
      ['taobao', 'https://item.taobao.com/item.htm?id=123456'],
      ['tmall', 'https://detail.tmall.com/item.htm?id=123457'],
      ['jd', 'https://item.jd.com/123458.html'],
      ['pdd', 'https://mobile.yangkeduo.com/goods.html?goods_id=123459'],
    ];
    const order = [],
      peak = [];
    let retry = false;
    const active = new Set();
    let repeated = false;
    sources.forEach(([platform, url], i) =>
      fixtures.set(url, async () => {
        const group = platform === 'tmall' ? 'taobao' : platform;
        order.push(i);
        if (active.has(group)) repeated = true;
        active.add(group);
        peak.push(active.size);
        await new Promise((ok) => setTimeout(ok, i === 0 ? 280 : 45));
        active.delete(group);
        if (i === 2 && !retry) throw Error('模拟价格未就绪');
        return {
          platform,
          goodsId: String(123456 + i),
          title: '商品编号' + i,
          price: '11.50',
          brand: '',
          main: [],
          detail: [],
          variants: [],
          warnings: [],
        };
      }),
    );
    await nav('店铺商品采集');
    await page.locator('#link-text').fill(sources.map((s) => s[1]).join('\n'));
    await button('开始采集').click();
    await button('重试未完成').waitFor();
    assert.equal(Math.max(...peak), 2);
    assert(!repeated);
    assert.deepEqual(order.slice(0, 2), [0, 2]);
    retry = true;
    await button('重试未完成').click();
    await page.getByText(/采集结果 4 \/ 4/).waitFor();
    assert.deepEqual(order.slice(4), [2]);
    const rows = await page.locator('.link-row').allInnerTexts();
    rows.forEach((s, i) => {
      assert(s.includes('商品编号' + i));
      assert.match(s, /采集 [\d.]+ 秒/);
    });
    assert.deepEqual(errors, []);
  },
);

test('网页真实下载内置示例，拖入后原图可导出，不曾触发建稿', { timeout: 60000 }, async (t) => {
  const f = await setup(t);
  if (!f) return;
  const { page, nav, button, store, hits, errors, actions } = f;
  await nav('商品资料');
  const start = performance.now();
  const time = (label) => t.diagnostic(label + ' ' + Math.round(performance.now() - start) + 'ms');
  const platform = page.getByRole('group', { name: '模板平台' }).first();
  await platform.getByRole('button', { name: '淘宝' }).click();
  const pending = page.waitForEvent('download');
  await button('下载填写示例').first().click();
  const excel = await pending;
  time('收到示例');
  assert.equal(excel.suggestedFilename(), '淘宝商品资料示例.xlsx');
  const bytes = fs.readFileSync(await excel.path());
  assert(bytes.equals(fs.readFileSync('resources/templates/淘宝商品资料示例.xlsx')));
  const data = await page.evaluateHandle((data) => {
    const dt = new DataTransfer();
    dt.items.add(
      new File([Uint8Array.from(atob(data), (v) => v.charCodeAt(0))], '淘宝示例.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    );
    return dt;
  }, bytes.toString('base64'));
  for (const event of ['dragover', 'drop'])
    await page.locator('main').dispatchEvent(event, { dataTransfer: data });
  await button('保存商品资料').waitFor();
  time('拖入解析完成');
  const second = page.waitForEvent('download');
  await button('导出当前商品 Excel').click();
  const downloaded = await second;
  assert(downloaded.suggestedFilename().endsWith('.xlsx'));
  assert(!(await downloaded.failure()));
  time('导出完成');
  assert.equal(store.all('products').length, 0);
  assert.equal(store.all('tasks').length, 0);
  assert.equal(hits.length, 0);
  assert(!actions.includes('draft-start-ready'));
  assert.deepEqual(errors, []);
});

test(
  '本机拼多多登录由用户单独打开，刷新后能继续绑定，成功前不进入选店目录',
  { timeout: 35000 },
  async (t) => {
    const f = await setup(t, true);
    if (!f) return;
    const { page, button, nav, store, hits, errors, fakePdd, actions } = f;
    await nav('店铺管理');
    await button('连接拼多多店铺').click();
    assert.equal(fakePdd.windows, 0);
    await page.getByLabel('拼多多店铺全名').fill('管乐商城');
    await button('打开官方登录页').click();
    await button('已登录，核对并绑定').waitFor();
    assert.equal(fakePdd.windows, 1);
    await button('已登录，核对并绑定').click();
    await page
      .getByText(/未能核实店名/)
      .first()
      .waitFor();
    assert.equal(store.all('shops').length, 0);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await nav('店铺管理');
    await button('已登录，核对并绑定').waitFor();
    await capture(page, '07-local-pdd');
    fakePdd.signedIn = true;
    await button('已登录，核对并绑定').click();
    await page
      .getByRole('row')
      .filter({ hasText: '管乐商城' })
      .getByText('拼多多 · 本机独立登录')
      .waitFor();
    assert.equal(store.all('shops').length, 1);
    assert.equal(fakePdd.windows, 1);
    assert.equal(hits.length, 0);
    assert.equal(actions.filter((s) => s === 'pdd-login-open').length, 1);
    assert.deepEqual(errors, []);
  },
);
