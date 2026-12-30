const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { launchBrowser } = require('../page-agent-browser.cjs');
const { Store } = require('../../dist-electron/electron/store');
const { WebDrafts } = require('../../dist-electron/electron/web-drafts');
const { AgentService } = require('../../dist-electron/electron/agent-service');
const { createDevApi } = require('../../scripts/dev-web-api.cjs');

// 运行真实 Vite 页面、文件解析、SQLite 和任务编排，商家适配器和登录目录全部使用进程内替身。
async function setup(t, localAccount = false, execution = {}) {
  const browser = await launchBrowser(t);
  if (!browser) return;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'web-drafts-ui-'));
  const store = await Store.open(temp);
  const shops = ['taobao', 'taobao', 'pdd', 'jd', 'douyin'].map((platform, i) => ({
    id: 'order:' + String(i + 1).repeat(64),
    channel: platform,
    platform,
    name: '测试商家' + (i + 1),
    session: 'saved',
  }));
  const readOrderShops = async () => ({ status: 'ready', shops });
  const collector = {
    directory: readOrderShops,
    async check() {},
    async verifySession(id, verify) {
      await execution.beforeVerify?.();
      const row = shops.find((r) => r.id === id);
      if (row === shops[1]) throw Error('此次模拟登录失效');
      const candidate = {
        ...row,
        account: '',
        credentialsSaved: false,
        updatedAt: new Date().toISOString(),
        loginMode: 'browser',
        browserProfile: { provider: 'order-collector', profileId: id },
      };
      Object.assign(candidate, await verify(candidate));
      return candidate;
    },
  };
  const hits = [];
  const fixtures = new Map();
  const registry = {
    forShop: (shop) => ({
      verifyLogin: async () =>
        shop.platform === 'douyin'
          ? { douyinShopId: '512' }
          : shop.platform === 'pdd'
            ? { mallId: 10, userId: 8 }
            : undefined,
    }),
    adapterFor: () => ({
      async execute(task, shop, ctx) {
        assert.equal(task.webDraftOnly, true);
        assert(!task.webWarehouseOnly);
        hits.push(task.code);
        const goodsId = String(66000 + hits.length);
        await ctx.step(
          '模拟保存',
          async () => ctx.patch({ saveAttemptedAt: new Date().toISOString() }),
          'save',
        );
        await execution.beforeReadback?.();
        await ctx.step(
          '模拟回查',
          async () =>
            ctx.patch({ goodsId, result: { goodsId, status: '模拟已核对' }, status: 'succeeded' }),
          'saved_fields',
        );
      },
    }),
  };
  const fakePdd = { signedIn: false, windows: 0 };
  const pdd = localAccount
    ? new (require('../../dist-electron/electron/web-pdd-local').LocalPddDirectory)(
        store,
        () => {
          fakePdd.windows++;
          return {
            url: () => 'https://mms.pinduoduo.com/home/',
            isDestroyed: () => false,
            show() {},
            close() {},
            ready: Promise.resolve(),
            async evaluate() {
              return {
                trusted: true,
                loginPage: !fakePdd.signedIn,
                names: ['管乐商城'],
                anchor: { mallId: 10, userId: 8, mallName: '管乐商城' },
                structure: { logoutTextPresent: true },
              };
            },
          };
        },
        collector,
        async () => ({ status: 'unavailable', collectorLocked: true, shops: [] }),
      )
    : undefined;
  const drafts = new WebDrafts(store, temp, pdd || collector, registry, undefined, undefined, true);
  const pages = AgentService.forWeb(store, { baseUrl: '', model: '', apiKey: '' }).pages;
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    mode: 'web',
    appType: 'spa',
    logLevel: 'error',
    define: { 'import.meta.env.GOODS_WEB_DRAFTS': 'true' },
    esbuild: { jsx: 'automatic' },
    cacheDir: path.join(temp, 'vite'),
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  let api;
  const errors = [],
    actions = [];
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/__goods/')) actions.push(req.url.slice(9));
    void api(req, res, () => vite.middlewares(req, res));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const origin = 'http://127.0.0.1:' + server.address().port;
  api = createDevApi({
    store,
    assets: path.join(temp, 'assets'),
    origin,
    localPdd: pdd,
    readOrderShops: pdd ? () => pdd.directory() : readOrderShops,
    checkOrderSession: pdd
      ? (id) => pdd.verifySession(id, (s) => registry.forShop(s).verifyLogin(s))
      : undefined,
    drafts,
    pages,
    collector: {
      async collect({ input }) {
        if (fixtures.has(input)) {
          const v = fixtures.get(input);
          return typeof v === 'function' ? v() : v;
        }
        throw Error('未配置本地商品来源');
      },
    },
  });
  t.after(async () => {
    drafts.stop();
    server.closeAllConnections();
    server.close();
    await vite.close();
    store.close();
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6500);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const nav = (name) => page.locator('button.nav-item').filter({ hasText: name }).click();
  return {
    page,
    temp,
    store,
    hits,
    errors,
    button,
    nav,
    actions,
    fixtures,
    fakePdd,
    directoryRows: shops,
  };
}

const capture = async (page, name) => {
  const dir = process.env.GOODS_DRAFT_UI_CAPTURE;
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ animations: 'disabled', path: path.join(dir, name + '.png') });
  }
};

module.exports = { setup, capture };
