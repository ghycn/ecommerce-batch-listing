const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchBrowser } = require('./page-agent-browser.cjs');
const { Store } = require('../dist-electron/electron/store');
const { AgentService } = require('../dist-electron/electron/agent-service');
const { ModelClient } = require('../dist-electron/electron/model-client');

// 仅在本地内存构建测试入口，用真实组件、临时 SQLite 库和测试响应回放脚本管理。
async function setupUi(t, web = false) {
  const browser = await launchBrowser(t);
  if (!browser) return;
  const { build } = await import('vite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ui-'));
  const store = await Store.open(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { force: true, recursive: true });
  });
  const service = new AgentService(
    store,
    async (s) => s,
    async (s) => s,
    () => false,
    async () => ({ available: false }),
  );
  await service.save({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'test', apiKey: '' });
  const { WebAgentSettings } = require('../dist-electron/electron/web-agent');
  const webSettings = new WebAgentSettings(store, {
    GOODS_WEB_CLI: '1',
    GOODS_WEB_COLLECT_AGENT: '1',
  });
  const active = web ? AgentService.forWeb(store, webSettings.runtime) : service;
  const library = () => ({
    ...active.pages.library(),
    webBackend: web ? webSettings.selection() : undefined,
  });
  const app = await build({
    configFile: false,
    logLevel: 'error',
    esbuild: { jsx: 'automatic' },
    plugins: [
      {
        name: 'component-test',
        resolveId(id) {
          if (id === 'page-test') return path.resolve('page-test.tsx');
        },
        load(id) {
          if (id === path.resolve('src/dev-mode.ts'))
            return 'export const webDebug=' + web + ',webSimulation=' + web + ',webDrafts=false';
          if (id !== path.resolve('page-test.tsx')) return;
          return `import {createRoot} from 'react-dom/client';
        import {useState} from 'react';
        import {AgentSettings} from './src/agent/AgentSettings';
        import {ShopCollection} from './src/collection/ShopCollection';
        import './src/styles.css';
        const stores=['A','B'].map(id=>({id,name:'店铺'+id,platform:id==='A'?'jd':'taobao',credentialsSaved:true,browserProfile:{provider:'bitbrowser',profileId:'win'+id}}));
        let batch={batchId:'',revision:0,active:false,hasFolder:false,limit:2,shops:[]};
        let onBatch=()=>{};
        window.desktop={collectionBatchState:async()=>batch,
          onCollectionBatchChanged:listener=>{onBatch=listener;return ()=>{};},
          listCollectionBatch:async ids=>{
            batch={...batch,batchId:'test',revision:1,shops:stores.filter(s=>ids.includes(s.id)).map(s=>({
              shopId:s.id,shopName:s.name,platform:s.platform,status:'ready',count:2,completed:0,total:2,completeList:true,message:'已读取',
              goods:['1','2'].map(id=>({goodsId:id,title:s.name+'商品'+id,price:'12'}))
            }))};
            onBatch(batch);
          },
          exportCollectionBatch:async input=>{window.exportedBatch=input;batch={...batch,hasFolder:true,revision:2};onBatch(batch);},
          agentConfig:window.readConfig,saveAgentConfig:window.saveConfig,
          agentClis:async()=>['codex','claude','agy'].map(provider=>({provider,installed:true,version:'1.2.3'})),
          pageScripts:window.library,updatePageScript:window.manage,selectWebAgent:window.selectBackend,
          categoryRecipesList:async()=>[],onCollectionChanged:()=>()=>{},
          collectionState:async()=>({status:'idle',goods:[],completed:0,total:0,shopId:'',shopName:''})};
        function App(){
          const [open,set]=useState(true);
          return <><button onClick={()=>set(true)}>打开设置</button>
            {open&&<AgentSettings onClose={()=>set(false)}/>}
            <ShopCollection shops={stores} products={[]} disabled={false} onAgentSettings={()=>set(true)}/></>
        }
        createRoot(document.querySelector('#root')).render(<App/>);`;
        },
      },
    ],
    build: {
      write: false,
      rollupOptions: { input: 'page-test', output: { format: 'iife', inlineDynamicImports: true } },
      minify: false,
    },
  });
  const page = await browser.newPage({ viewport: { width: 1220, height: 780 } });
  page.setDefaultTimeout(3500);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (route) => route.abort());
  await page.exposeFunction('readConfig', () => service.config());
  await page.exposeFunction('saveConfig', (input) => service.save(input));
  await page.exposeFunction('library', library);
  await page.exposeFunction('selectBackend', (data) => {
    webSettings.select(data);
    return library();
  });
  await page.exposeFunction('manage', (input) => service.pages.manage(input));
  await page.setContent('<!doctype html><main id="root"></main>');
  for (const entry of app.output)
    if (entry.type === 'asset' && entry.fileName.endsWith('.css'))
      await page.addStyleTag({ content: String(entry.source) });
  await page.addScriptTag({
    content: app.output.find((f) => f.type === 'chunk' && f.isEntry).code,
  });
  return { page, service: active, errors };
}

test('界面能启用采集脚本，查看版本与步骤，停用并回滚，重新打开仍保持设置', async (t) => {
  const ui = await setupUi(t);
  if (!ui) return;
  const { page, service, errors } = ui;
  const collect = page.getByRole('checkbox', { name: /采集.*扩展脚本/ });
  await collect.check();
  await page.getByRole('checkbox', { name: /京麦.*自动定位/ }).check();
  await page.getByRole('button', { name: '保存设置' }).click();
  await page.getByText('设置已保存', { exact: false }).first().waitFor();
  assert.equal(service.config().autoCollect, true);
  assert.equal(service.config().autoLocate, true);
  await page.getByRole('button', { name: '关闭Agent 模型与自动处理' }).click();
  t.mock.method(ModelClient.prototype, 'complete', async () => ({
    message: { content: '{"title":0}' },
  }));
  for (const value of ['first', 'changed']) {
    const raw = 'https://item.jd.com/10002.html';
    const scene = {
      url: raw,
      blocked: false,
      nodes: [{ field: 'title', shape: 'MAIN>DIV.' + value, values: ['公开标题'] }],
    };
    await service.pages.recoverLink(
      raw,
      { title: '', main: [], detail: [], warnings: [] },
      async (code) => (code === 'location.href' ? raw : scene),
      new AbortController().signal,
    );
  }
  await page.getByRole('button', { name: '扩展脚本', exact: true }).click();
  const panel = page.getByRole('dialog', { name: '扩展脚本' });
  await panel.getByText('item.jd.com', { exact: false }).first().waitFor();
  await panel.getByText('查看脚本').first().click();
  await panel
    .getByText(/MAIN>DIV.changed/)
    .first()
    .waitFor();
  await panel.getByRole('button', { name: '停用', exact: true }).click();
  await panel.getByRole('button', { name: '启用', exact: true }).waitFor();
  assert.equal(service.pages.rules()[0].disabled, true);
  await panel.getByRole('button', { name: '启用', exact: true }).click();
  await panel.getByRole('button', { name: /回滚至/ }).click();
  await panel.getByRole('button', { name: '取消固定' }).waitFor();
  assert.equal(service.pages.rules()[0].version, 1);
  assert.equal(service.pages.rules()[0].pinned, true);
  assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '打开设置' }).click();
  await page.waitForFunction(
    () => document.querySelectorAll('dialog[open] input:checked').length >= 3,
  );
  assert.equal(await collect.isChecked(), true);
  for (const name of ['Codex', 'Claude Code', 'Antigravity']) {
    const radio = page.getByRole('radio', { name, exact: true });
    await radio.check();
    await page.getByText('已检测到', { exact: false }).first().waitFor();
    assert.equal(await page.getByLabel('接口地址', { exact: true }).count(), 0);
    await page.getByLabel('CLI 模型', { exact: true }).fill(name + ' test');
    await page.getByLabel('推理强度', { exact: true }).selectOption('max');
  }
  await page.getByRole('button', { name: '保存设置' }).click();
  await page.getByText('设置已保存', { exact: false }).first().waitFor();
  const feedback = page.getByText('设置已保存', { exact: false }).first();
  assert.equal(
    await feedback.evaluate((el) => el.closest('.modal-foot') !== null),
    true,
    '保存后反馈立即可见',
  );
  assert.equal(service.config().provider, 'agy');
  assert.equal(service.config().cli.claude.effort, 'max');
  assert.equal(service.config().cli.codex.model, 'Codex test');
  await page.getByRole('radio', { name: '兼容 API', exact: true }).check();
  assert.equal(
    await page.locator('input[placeholder*="模型接口"]').inputValue(),
    'http://127.0.0.1:11434/v1',
  );
  assert.deepEqual(errors, []);
});

test('网页扩展脚本界面可切换授权的本地 CLI，保存后即生效且不触碰 API 密钥', async (t) => {
  const ui = await setupUi(t, true);
  if (!ui) return;
  const { page, service, errors } = ui;
  const dialog = page.getByRole('dialog', { name: '扩展脚本' });
  await dialog.getByRole('radio', { name: 'Claude Code' }).check();
  await dialog.getByText('已检测到', { exact: false }).first().waitFor();
  await dialog.getByLabel('CLI 模型').fill('sonnet');
  await dialog.getByLabel('推理强度').selectOption('max');
  await dialog.getByRole('button', { name: '保存调用方式' }).click();
  await dialog.getByText(/已切换至 Claude Code/).waitFor();
  assert.equal(service.config().provider, 'claude');
  assert.equal(service.config().cli.claude.effort, 'max');
  assert.equal(await dialog.locator('input[type=password]').count(), 0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '打开设置' }).click();
  await dialog.getByLabel('CLI 模型').waitFor();
  assert.equal(await dialog.getByLabel('CLI 模型').inputValue(), 'sonnet');
  assert.deepEqual(errors, []);
});

test('桌面多店采集可以切换窗口、搜索和分别勾选相同商品编号，导出清单按店铺分开', async (t) => {
  const ui = await setupUi(t);
  if (!ui) return;
  const { page, errors } = ui;
  await page.getByRole('button', { name: '关闭Agent 模型与自动处理' }).click();
  await page.getByRole('button', { name: '多店采集', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '多店采集', exact: true });
  await dialog.getByRole('checkbox', { name: '选择店铺A' }).check();
  await dialog.getByRole('checkbox', { name: '选择店铺B' }).check();
  await dialog.getByRole('button', { name: /读取在售列表/ }).click();
  await dialog.getByRole('checkbox', { name: '选择店铺A商品1' }).check();
  await dialog.getByRole('button', { name: '查看店铺B' }).click();
  await dialog.getByRole('searchbox').fill('商品1');
  assert.ok(
    await dialog
      .getByRole('searchbox')
      .evaluate((input) => parseFloat(getComputedStyle(input).paddingLeft) >= 30),
    '搜索文字应避开搜索图标',
  );
  assert.equal(await dialog.getByText('店铺B商品2').count(), 0);
  await dialog.getByRole('checkbox', { name: '选择店铺B商品1' }).check();
  await dialog.getByRole('button', { name: /按店导出/ }).click();
  await dialog.getByRole('button', { name: '打开目录' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.exportedBatch), {
    batchId: 'test',
    selections: [
      { shopId: 'A', ids: ['1'] },
      { shopId: 'B', ids: ['1'] },
    ],
  });
  assert.equal(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  await dialog.getByRole('button', { name: '查看店铺A' }).click();
  assert.equal(await dialog.getByRole('checkbox', { name: '选择店铺A商品1' }).isChecked(), true);
  assert.deepEqual(errors, []);
});

test('链接采集可以核对原 SKU、各自售价和详情长图，预览不影响商品勾选', async (t) => {
  const ui = await setupUi(t);
  if (!ui) return;
  const { page, errors } = ui;
  await page.getByRole('button', { name: '关闭Agent 模型与自动处理' }).click();
  await page.getByRole('button', { name: '粘贴商品链接' }).click();
  const icon = 'data:image/png;base64,' + fs.readFileSync('resources/icon.png').toString('base64');
  const img = { url: icon, name: '图片', width: 800, height: 800 };
  const incoming = {
    title: '样品清洁剂',
    platform: 'jd',
    goodsId: 'TestOpaqueJD_0001',
    sourceSku: '12000001',
    main: [img],
    detail: [{ ...img, width: 750, height: 1900 }],
    price: '49.80',
    brand: '样品',
    attributes: [],
    warnings: ['价格需要核对'],
    variants: [
      {
        options: [{ name: '香型', value: '柠檬香' }],
        price: '49.80',
        sourceId: '12000001',
        image: img,
      },
      { options: [{ name: '香型', value: '清香' }], price: '', sourceId: '12000002' },
    ],
  };
  await page.evaluate((item) => {
    window.desktop.collectProductLink = async () => item;
  }, incoming);
  await page.locator('#link-text').fill('https://item.jd.com/product/TestOpaqueJD_0001.html');
  await page.getByRole('button', { name: '开始采集' }).click();
  const trigger = page.getByRole('button', { name: '核对明细' });
  await trigger.click();
  const panel = page.getByRole('dialog', { name: '采集明细' });
  await panel.getByText('12000002', { exact: true }).waitFor();
  await panel.getByText('待补售价', { exact: true }).waitFor();
  await panel.getByText('¥49.80', { exact: true }).first().waitFor();
  await panel.getByRole('button', { name: '查看详情图 1', exact: true }).click();
  await panel.getByText(/750 × 1900/).waitFor();
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.link-row input[type=checkbox]').isChecked(), true);
  assert.deepEqual(errors, []);
});
