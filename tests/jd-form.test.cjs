const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const {
  JdPublish,
  buildJdSkuPlan,
  resolveJdSaveActionLabel,
} = require('../dist-electron/electron/platforms/jd-publish.js');
const {
  jdSaveControl,
  jdSelectOption,
  jdDraftFacts,
  readJdList,
  jdSaveResponse,
  openJdDraftRow,
} = require('../dist-electron/electron/platforms/jd-form.js');
const { jdImageSlot, verifyJdImages } = require('../dist-electron/electron/platforms/jd-images.js');
const {
  JD_ENTRY_READY,
  selectJdCategory,
} = require('../dist-electron/electron/platforms/jd-category.js');
const { BrowserBridge } = require('../dist-electron/electron/browser-bridge.js');

// 仅使用本地、脱敏的京麦控件结构，不连接运营浏览器或真实店铺。
test('京麦普通发品 DOM 回归', async (t) => {
  let browser;
  try {
    browser = await chromium.launch();
  } catch (error) {
    if (!/Executable doesn't exist/.test(error.message)) throw error;
    try {
      browser = await chromium.launch({ channel: 'chrome' });
    } catch (error) {
      if (!/not found|doesn't exist/.test(error.message)) throw error;
      return t.skip('请运行 pnpm exec playwright install chromium');
    }
  }
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', (route) => route.abort());
  const bridge = {
    eval: (code) => page.evaluate(code),
    fill: (selector, value) => page.fill(selector, value, { timeout: 1000 }),
    wait: BrowserBridge.prototype.wait,
  };
  const pub = new JdPublish({ bridge, guard() {}, check() {}, patch() {} });
  await t.test('普通发品逐级匹配，进入表单后再次核对类目', async () => {
    await page.setContent(`<button id="tab-normal" onclick="this.classList.add('is-active')">普通发品</button>
      <div class="vc-category-column"><div class="vc-category-column__item"><div class="vc-category-column__name">乐器</div></div></div>
      <div class="vc-category-column"><div class="vc-category-column__name">大号</div>
      <div class="vc-category-column__name" onclick="document.querySelector('section').hidden=false">小号</div></div>
      <section hidden class="productlaunch-category-active"><span class="productlaunch-category-item">乐器</span><span class="productlaunch-category-item">小号</span></section>
      <button class="jd-button" onclick="document.querySelector('main').hidden=false">下一步，完善其他商品信息</button>
      <main hidden><p id="category-name">乐器 &gt; 小号</p><input placeholder="请输入商品标题"></main>`);
    assert.equal(await page.evaluate(JD_ENTRY_READY), false);
    assert.equal(await page.evaluate(JD_ENTRY_READY), true);
    assert.equal(await selectJdCategory(bridge, '乐器 > 小号', ''), '乐器 > 小号');
    await assert.rejects(selectJdCategory(bridge, '乐器 > 大号', ''), /不一致/);
  });
  await t.test('跨平台自动匹配商家类目，同义词命中后仍核对京麦表单路径', async () => {
    const { createCategoryRoute } = require('../dist-electron/electron/category-routing');
    const task = {
      webDraftOnly: true,
      platform: 'jd',
      productSnapshot: {
        title: '双肩背包',
        category: '',
        transfer: { source: 'tmall', category: '服饰 > 箱包 > 双肩背包', automatic: true },
      },
    };
    const route = createCategoryRoute(task, [], {
      guard() {},
      patch(v) {
        Object.assign(task, v);
      },
    });
    await page.setContent(`<div class="vc-category-column"><div class="vc-category-column__name">箱包</div></div>
    <div class="vc-category-column"><div class="vc-category-column__name" onclick="document.querySelector('section').hidden=false">双肩包</div></div>
    <section hidden class="productlaunch-category-active"><span class="productlaunch-category-item">箱包</span><span class="productlaunch-category-item">双肩包</span></section>
    <button class="jd-button" onclick="document.querySelector('main').hidden=false">下一步，完善其他商品信息</button>
    <main hidden><p id="category-name">箱包 &gt; 双肩包</p><input placeholder="请输入商品标题"></main>`);
    assert.equal(await selectJdCategory(bridge, '', '', route), '箱包 > 双肩包');
    assert.equal(task.categoryMatch.path, '箱包 > 双肩包');
    await page.locator('#category-name').evaluate((e) => (e.innerText = '箱包 > 收纳袋'));
    await assert.rejects(selectJdCategory(bridge, '', '', route), /类目/);
  });
  await t.test('品牌搜索使用精确品牌名，区分编号和公司名称', async () => {
    await page.setContent(`<div class="jd-form-item"><label>品牌</label><div class="jd-select">
      <input aria-controls="brands" aria-expanded="false" onclick="this.setAttribute('aria-expanded','true')" oninput="document.getElementById('brands').hidden=false">
      </div></div>
      <ul id="brands" hidden><li class="jd-select-dropdown__item">BACHX[111]-其他</li>
      <li class="jd-select-dropdown__item" onclick="const i=document.querySelector('input');i.value='BACH[123]';i.setAttribute('aria-expanded','false')">BACH[123]-乐器公司</li></ul>`);
    assert.equal(await pub.selectLabeledOption('品牌', 'BACH', true), true);
    assert.equal(await page.locator('input').inputValue(), 'BACH[123]');
  });
  await t.test(
    '品牌框只显示编号时，核对标题栏只读品牌，不能用标题文本或覆盖明确的品牌名',
    async () => {
      await page.setContent(`<div class="jd-form-item"><label>品牌</label><div class="jd-select"><input readonly value="1365950"></div></div>
      <div class="shop-title__fill"><input readonly value="BACH"><input placeholder="请输入商品标题" value="BACH"></div>`);
      const check = () =>
        page.evaluate(`(${jdSelectOption.toString()})('^(?:商品)?品牌$','BACH','check')`);
      assert.equal(await check(), 'selected');
      await page.locator('.jd-select input').evaluate((e) => (e.value = '其他[123]'));
      assert.notEqual(await check(), 'selected');
      await page.locator('.jd-select input').evaluate((e) => (e.value = '1365950'));
      await page.locator('.shop-title__fill input[readonly]').evaluate((e) => e.remove());
      assert.notEqual(await check(), 'selected');
    },
  );
  await t.test('过滤占位行，按合并单元格和实际规格定位，复核时识别错价', async () => {
    const cells = '<td><input></td><td><input></td><td><input></td>';
    await page.setContent(`<div class="sale-dimension-container"><span class="sale-dimension-header-name">规格</span><div class="sale-unstructured-template_item"><input value="黑"><input value="白"></div></div>
    <div class="sale-dimension-container"><span class="sale-dimension-header-name">自定义</span><div class="sale-unstructured-template_item"><input value="大"><input value="小"></div></div>
    <table><thead><tr><th>规格</th><th>自定义</th><th>* 库存</th><th>商家SKU</th><th>* 京东价(元)</th></tr></thead>
    <tbody><tr class="padding-start"></tr>
    <tr class="render-row"><td rowspan="2">白</td><td>小</td>${cells}</tr><tr class="render-row"><td>大</td>${cells}</tr>
    <tr class="render-row"><td rowspan="2">黑</td><td>小</td>${cells}</tr><tr class="render-row"><td>大</td>${cells}</tr>
    <tr class="padding-end"></tr></tbody></table>`);
    const product = {
      reference: '',
      skus: ['黑大', '黑小', '白大', '白小'].map((code, i) => ({
        code,
        stock: String(10 + i),
        single: String(50 + i),
        options: [
          { name: '规格', value: code[0] },
          { name: '自定义', value: code[1] },
        ],
      })),
    };
    const plan = buildJdSkuPlan(product);
    await pub.fillSkus(product, plan);
    const first = page.locator('.render-row').first().locator('input');
    assert.deepEqual(await first.evaluateAll((es) => es.map((e) => e.value)), ['13', '白小', '53']);
    await first.last().fill('51');
    await assert.rejects(pub.verifySkus(plan), /白.*小.*不一致/);
    await first.first().evaluate((e) => e.remove());
    await assert.rejects(pub.skuFields(plan), /价格和库存/);
  });
  await t.test('主图只使用对应浮层，不误传给智能识别或文件夹控件', async () => {
    await page.setContent(`<input type=file id="ai"><div class="shop-main-img"><input type=file webkitdirectory><div class="shop-img-uploader__slot"><li class="jd-tooltip__trigger" aria-describedby="main-popup">上传</li></div></div>
      <div id="main-popup"><input type=file multiple></div>`);
    const run = (action) =>
      page.evaluate(`(${jdImageSlot.toString()})({kind:'main'},'${action}',2)`);
    assert.equal(await run('open'), true);
    assert.equal(await run('input'), true);
    assert.equal(await page.locator('#main-popup [data-jd-upload=main]').count(), 1);
    assert.equal(await run('verify'), false);
    await page.locator('.shop-main-img').evaluate((e) => e.remove());
    assert.equal(await run('open'), false);
  });
  await t.test('上传中图标即使加载完成也不能当作商品图，确认成功后才返回原图路径', async () => {
    await page.setContent(
      `<div class="shop-main-img"><i class="jd-icon is-loading"><img width="16" height="16" src="https://storage.360buyimg.com/logo-pic/icons/local-upload-loading.svg"></i></div>`,
    );
    const verify = () => page.evaluate(`(${jdImageSlot.toString()})({kind:'main'},'verify',1)`);
    const loaded = (img) => {
      Object.defineProperties(img, {
        complete: { value: true },
        naturalWidth: { value: img.width },
      });
    };
    await page.locator('img').evaluate(loaded);
    assert.equal(await verify(), false);
    await page
      .locator('.shop-main-img')
      .evaluate((el) =>
        el.insertAdjacentHTML(
          'beforeend',
          '<span class="shop-img-upload__img"><img width="80" height="80" src="https://img10.360buyimg.com/imgzone/jfs/t1/main.png.webp"></span>',
        ),
      );
    await page.locator('span img').evaluate(loaded);
    assert.equal(await verify(), false);
    await page.locator('i').evaluate((e) => e.remove());
    assert.deepEqual(await verify(), ['t1/main.png']);
    await page
      .locator('img')
      .evaluate((e) => e.setAttribute('src', 'https://example.invalid/jfs/t1/main.png'));
    assert.equal(await verify(), false);
  });
  await t.test('京麦每张主图都携带整组下载地址，仍应按实际显示顺序逐张核对', async () => {
    const urls = ['one', 'two'].map(
      (name) => 'https://img10.360buyimg.com/imgzone/jfs/t1/' + name + '.jpg',
    );
    const images = urls
      .map(
        (url) =>
          `<span class="shop-img-upload__img"><img width="80" height="80" downloadurl="${urls.join(',')}" src="${url}.webp"></span>`,
      )
      .join('');
    await page.setContent(`<div class="shop-main-img">${images}</div>`);
    const manifest = [{ kind: 'main', keys: ['t1/one.jpg', 't1/two.jpg'] }];
    await verifyJdImages(bridge, manifest, []);
    await page.locator('.shop-main-img').evaluate((e) => e.append(e.firstElementChild));
    await assert.rejects(verifyJdImages(bridge, manifest, []), /主图.*顺序.*不一致/);
  });
  await t.test('按规格找图，识别同数量的错图和倒序详情图，回读不点击弹窗', async () => {
    const sku = (id) =>
      `<tr><td><input id="${id}"><div class="shop-sku-spec-image"><span class="shop-img-upload__img"><img width="20" height="20" src="https://img12.360buyimg.com/imgzone/s192x192_jfs/t1/${id}.jpg!q70!cc_192x192.webp"></span></div></td></tr>`;
    await page.setContent(`<table><tbody>${sku('silver')}${sku('gold')}</tbody></table>
      <div class="shop-editor_quick-edit">已添加 2 /50张<div class="shop-editor_quick-floor-img-content">
        <img width="20" height="20" src="https://img10.360buyimg.com/img/jfs/t1/a.png">
        <img width="20" height="20" src="https://img10.360buyimg.com/img/jfs/t1/b.png"></div></div>
      <div class="image-zone-dialog">已选 2 个<button onclick="document.title='不应点击'">确定</button></div>`);
    const rows = [
      { values: ['银色'], price: { selector: '#silver' } },
      { values: ['金色'], price: { selector: '#gold' } },
    ];
    const gold = { kind: 'spec', values: ['金色'], keys: ['t1/gold.jpg'] };
    const silver = { kind: 'spec', values: ['银色'], keys: ['t1/silver.jpg'] };
    const detail = { kind: 'detail', keys: ['t1/a.png', 't1/b.png'] };
    await verifyJdImages(bridge, [gold, silver, detail], rows);
    assert.notEqual(await page.title(), '不应点击');
    await assert.rejects(
      verifyJdImages(bridge, [{ ...gold, keys: silver.keys }], rows),
      /规格图.*金色.*不一致/,
    );
    await assert.rejects(
      verifyJdImages(bridge, [{ ...detail, keys: [...detail.keys].reverse() }], rows),
      /详情图.*顺序.*不一致/,
    );
    await assert.rejects(verifyJdImages(bridge, [gold], rows.slice(0, 1)), /找不到对应 SKU/);
  });
  await t.test('白底图按 SKU 独立上传和读回，不能用相邻规格图代替', async () => {
    await page.setContent(`<table><tbody><tr><td><input id="price"></td>
      <td class="shop-sku-spec-image"><div class="jd-image"><img width="64" height="64" src="https://img10.360buyimg.com/imgzone/jfs/t1/spec.jpg.webp"></div></td>
      <td><div class="shop-white-background"><div class="shop-img-uploader__slot">
        <div class="shop-sku-img-uploader jd-tooltip__trigger" aria-describedby="white-popup">白底图</div>
      </div></div></td></tr></tbody></table>
      <input type="file" id="other"><div id="white-popup"><input type="file"></div>`);
    const run = (action) =>
      page.evaluate(`(${jdImageSlot.toString()})({kind:'white',row:'#price'},'${action}',1)`);
    assert.equal(await run('open'), true);
    assert.equal(await run('input'), true);
    assert.equal(await page.locator('#white-popup [data-jd-upload=white]').count(), 1);
    assert.equal(await run('read'), false);
    await page.locator('.shop-white-background').evaluate((e) => {
      e.innerHTML =
        '<div class="jd-image"><img width="64" height="64" src="https://img10.360buyimg.com/imgzone/jfs/t1/converted.jpg.webp"></div>';
    });
    const white = { kind: 'white', values: ['中音'], keys: ['t1/converted.jpg'] };
    const rows = [{ values: ['中音'], price: { selector: '#price' } }];
    await verifyJdImages(bridge, [white], rows);
    await assert.rejects(
      verifyJdImages(bridge, [{ ...white, keys: ['t1/spec.jpg'] }], rows),
      /白底图.*中音.*不一致/,
    );
    await assert.rejects(verifyJdImages(bridge, [white], []), /白底图找不到对应 SKU 行/);
  });
  await t.test('相邻提交按钮按完整文字区分，表单报错、重复按钮禁止点击', async () => {
    await page.setContent(`<div class="ware-shop-new-publish-product"><div class="btn-box-content" onclick="document.title=event.target.innerText">
     <button>提交并上架</button><button>保存并发布</button><button>提交暂不上架</button><button>保存草稿</button></div></div>`);
    const run = (name) =>
      page.evaluate(
        `(${jdSaveControl.toString()})(${JSON.stringify(resolveJdSaveActionLabel(name).buttonPatterns)},true)`,
      );
    for (const name of ['放入待售', '保存草稿']) {
      const expected = name === '放入待售' ? '提交暂不上架' : name;
      assert.equal((await run(name)).label, expected);
      assert.equal(await page.title(), expected);
    }
    await page.evaluate(() =>
      document
        .querySelector('.btn-box-content')
        .insertAdjacentHTML('beforeend', '<button>提交暂不上架</button>'),
    );
    assert.match((await run('放入待售')).error, /唯一/);
    await page.evaluate(() =>
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div class="jd-form-item__error">请填写库存</div>',
      ),
    );
    assert.match((await run('保存草稿')).error, /请填写库存/);
    assert.equal(await page.title(), '保存草稿');
  });
  await t.test('读回区分当前页签和商品编码，SKU 编码和旧页正文不算保存凭据', async () => {
    await page.setContent(`<div id="tab-ForsaleWare" aria-selected="true">已下架</div>
      <table><tbody><tr class="render-row"><td><p class="ware-info__name">演示标题</p>SKU编码：1111111 商品编码：12345678 货号：ABC</td></tr></tbody></table>`);
    assert.deepEqual(await page.evaluate(readJdList, 'DraftWare'), []);
    const [row] = await page.evaluate(readJdList, 'ForsaleWare');
    assert.equal(row.id, '12345678');
    assert.equal(row.code, 'ABC');
    assert.equal(await page.evaluate(jdSaveResponse), false);
    await page.evaluate(() =>
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div class="jd-message">保存成功，商品编码：98888888</div>',
      ),
    );
    assert.deepEqual(await page.evaluate(jdSaveResponse), { goodsId: '98888888' });
  });
  await t.test('草稿箱只打开本次时间内唯一同名的编辑入口，歧义和旧记录不点击', async () => {
    const row = `<tr class="render-row"><td class="product-box"><span class="product-name">演示小号</span></td>
      <td class="base-time-content">2026-12-29 12:34:56</td><td><button onclick="document.title='edit'">编辑</button><button onclick="document.title='delete'">删除</button></td></tr>`;
    await page.setContent(
      `<title>未操作</title><span id="tab-DraftWare" aria-selected="true"></span><table><tbody>${row}</tbody></table>`,
    );
    const run = (at) => page.evaluate(`(${openJdDraftRow.toString()})('演示小号','${at}')`);
    assert.equal(await run('2026-12-29T04:50:00Z'), false);
    const now = '2026-12-29T04:34:56.123Z';
    await page.locator('tbody').evaluate((el, row) => el.insertAdjacentHTML('beforeend', row), row);
    assert.equal(await run(now), 'ambiguous');
    assert.equal(await page.title(), '未操作');
    await page
      .locator('tr')
      .first()
      .evaluate((e) => e.remove());
    await page.locator('.product-name').evaluate((el) => (el.innerText = 'BACH演示小号'));
    assert.equal(await run(now), false);
    assert.equal(
      await page.evaluate(`(${openJdDraftRow.toString()})('演示小号','${now}','柳泽')`),
      false,
    );
    assert.equal(
      await page.evaluate(`(${openJdDraftRow.toString()})('演示小号','${now}','BACH')`),
      'opened',
    );
    assert.equal(await page.title(), 'edit');
  });
  await t.test(
    '草稿箱编辑优先提取当前行的草稿地址，不新开窗口，离开处理函数后恢复原有行为',
    async () => {
      await page.setContent(`<span id="tab-DraftWare" aria-selected="true"></span><table><tbody>
      <tr class="render-row"><td class="product-box"><span class="product-name">小号</span></td>
      <td class="base-time-content">2026-12-29 12:34:56</td><td><button>编辑</button></td></tr>
      </tbody></table>`);
      const url = 'https://wares-jdm.jd.com/popPublish/?categoryId=36783&draftId=123456789';
      const run = async (dest) =>
        page.evaluate(
          ({ dest, script }) => {
            const original = window.open;
            let tabs = 0;
            const spy = () => {
              tabs++;
              return null;
            };
            window.open = spy;
            document.querySelector('button').onclick = () => window.open(dest, '_blank');
            try {
              const result = eval(script);
              return { result, tabs, restored: window.open === spy };
            } finally {
              window.open = original;
            }
          },
          { dest, script: `(${openJdDraftRow.toString()})('小号','2026-12-29T04:34:56Z')` },
        );
      assert.deepEqual(await run(url), { result: { draftUrl: url }, tabs: 0, restored: true });
      const entry = url.replace('popPublish', 'newPublish');
      assert.deepEqual(await run(entry), { result: { draftUrl: entry }, tabs: 0, restored: true });
      for (const dest of [
        'https://example.org/popPublish/?draftId=123',
        url + '&wareId=12',
        url + '&draftId=1',
        url.replace('123456789', 'abc'),
      ])
        assert.deepEqual(await run(dest), { result: 'invalid', tabs: 0, restored: true });
    },
  );
  await t.test(
    '京麦测试草稿读回校验编号、货号、主图数、SKU 价格与库存，编辑页不允许再次保存',
    async () => {
      const { JdAdapter } = require('../dist-electron/electron/platforms/jd-adapter.js');
      const { initialChecks } = require('../dist-electron/electron/execution.js');
      const url =
        'https://wares-jdm.jd.com/popPublish/?draftId=123456789&categoryId=100&logUuid=test';
      await page.route(url, (route) =>
        route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `
      <p id="category-name">玩具乐器 &gt; 乐器 &gt; 西洋管弦乐器 &gt; 小号</p>
      <div class="jd-form-item"><label>品牌</label><div class="jd-select"><input value="BACH[123]"></div></div>
      <div class="shop-title__fill"><input readonly value="BACH"><input placeholder="请输入商品标题" value="演示小号"></div>
      <div class="shop-itemnum"><input value="T-1"></div>
      <div class="shop-main-img"><i class="jd-icon"><img src="https://example.invalid/icon.svg"></i><span class="shop-img-upload__img"><img width="100" height="100" src="https://img10.360buyimg.com/imgzone/jfs/t1/demo.png.webp"></span></div>
      <table><thead><tr><th>商家SKU</th><th>京东价</th><th>库存</th><th>* SKU属性</th></tr></thead>
      <tbody><tr class="render-row"><td><input value="T-1"></td><td><input value="20.00"></td><td><input value="0"></td><td><div class="shop-sku-attribute"><input value="已设置1项"></div></td></tr></tbody></table>
      <button onclick="document.title='重复保存'">保存草稿</button>`,
        }),
      );
      await page.goto(url);
      const product = {
        title: '演示小号',
        brand: 'BACH',
        category: '乐器 > 西洋管弦乐器 > 小号',
        code: 'T-1',
        main: ['demo.png'],
        detail: [],
        jd: { shelfTime: '保存草稿' },
        skus: [{ single: '20', stock: '0' }],
      };
      const task = {
        productSnapshot: product,
        backendChecks: initialChecks(),
        title: product.title,
        formUrl: url,
      };
      const adapter = new JdAdapter('', async () => '');
      adapter.task = task;
      adapter.context = {
        patch(v) {
          Object.assign(task, v);
        },
      };
      adapter.bridge = { ...bridge, navigate: async () => {} };
      await adapter.readback(task, '123456789');
      assert.equal(task.status, 'succeeded');
      assert.equal(task.result.status, '草稿已核对');
      assert.ok(!task.formUrl.includes('logUuid'));
      await page
        .locator('#category-name')
        .evaluate((e) => (e.innerText = '玩具乐器 > 乐器 > 西洋管弦乐器 > 萨克斯'));
      await assert.rejects(adapter.readback(task, '123456789'), /类目.*萨克斯.*小号/);
      await page
        .locator('#category-name')
        .evaluate((e) => (e.innerText = '玩具乐器 > 乐器 > 西洋管弦乐器 > 小号'));
      await page.locator('.jd-select input').fill('其他[234]');
      await assert.rejects(adapter.readback(task, '123456789'), /品牌.*其他.*BACH/);
      await page.locator('.jd-select input').fill('123');
      await page.evaluate(() =>
        setTimeout(() => (document.querySelector('.jd-select input').value = 'BACH[123]'), 150),
      );
      await adapter.readback(task, '123456789');
      assert.equal(task.backendChecks.find((c) => c.key === 'brand').status, 'passed');
      task.jdImageManifest = [{ kind: 'main', keys: ['t1/other.png'] }];
      await assert.rejects(adapter.readback(task, '123456789'), /主图.*不一致/);
      assert.equal(task.backendChecks.find((c) => c.key === 'images').status, 'failed');
      task.jdImageManifest[0].keys = ['t1/demo.png'];
      await page
        .locator('tr.render-row')
        .evaluate((e) =>
          e.insertAdjacentHTML(
            'beforeend',
            '<td class="shop-white-background"><div class="jd-image"><img width="64" height="64" src="https://img10.360buyimg.com/imgzone/jfs/t1/white.jpg.webp"></div></td>',
          ),
        );
      task.jdImageManifest.push({ kind: 'white', values: [], keys: ['t1/white.jpg'] });
      await adapter.readback(task, '123456789');
      assert.equal(task.backendChecks.find((c) => c.key === 'images').status, 'passed');
      assert.match(
        task.backendChecks.find((c) => c.key === 'images').message,
        /白底图覆盖 1 个 SKU/,
      );
      await page.locator('.jd-select input').evaluate((e) => (e.value = '1365950'));
      assert.equal((await page.evaluate(`(${jdDraftFacts.toString()})()`)).brand, 'BACH');
      const check = await page.evaluate(
        `(${jdSaveControl.toString()})(['保存草稿'],true,{title:'演示小号',code:'T-1'})`,
      );
      assert.match(check.error, /新建商品页/);
      await page.locator('.shop-itemnum input').fill('T-2');
      await assert.rejects(adapter.readback(task, '123456789'), /货号/);
      await page.locator('.shop-itemnum input').fill('T-1');
      await page.locator('.shop-sku-attribute input').fill('SKU属性');
      await assert.rejects(adapter.readback(task, '123456789'), /属性/);
    },
  );
});
