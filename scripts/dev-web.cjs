// Electron 仅在后台提供与桌面版一致的网页解析、图片解码与独立 SQLite 资料库。
const { app } = require('electron');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { Store } = require('../dist-electron/electron/store');
const { WebAgentSettings } = require('../dist-electron/electron/web-agent');
const { stopAgentClis } = require('../dist-electron/electron/agent-cli');
const { AgentService } = require('../dist-electron/electron/agent-service');
const { listOrderShops, orderCollector } = require('../dist-electron/electron/order-collector');
const { LinkCollector } = require('../dist-electron/electron/link-collector');
const { createDevApi } = require('./dev-web-api.cjs');
const host = '127.0.0.1',
  port = 5179;
const origin = 'http://' + host + ':' + port;
const directory = path.join(app.getPath('appData'), '商品运营台-网页调试');
app.setPath('userData', directory);
app.on('window-all-closed', () => {});
const collector = new LinkCollector(true);
let store, pages, drafts;
async function start() {
  const { createServer } = await import('vite');
  const nonce = randomBytes(18).toString('base64');
  store = await Store.open(directory);
  const mode = process.argv.slice(2).includes('--drafts-with-ai') ? 'drafts-with-ai' : 'default';
  const webAgent = new WebAgentSettings(store, process.env, mode);
  const { realDrafts } = webAgent;
  const agent = webAgent.runtime;
  const service = AgentService.forWeb(store, agent);
  pages = service.pages;
  let checkOrderSession, localPdd;
  if (realDrafts && webAgent.draftOnly) {
    const { LocalPddDirectory, openPddWindow } = require('../dist-electron/electron/web-pdd-local');
    localPdd = new LocalPddDirectory(store, openPddWindow, orderCollector, listOrderShops);
  }
  const sessions = localPdd || orderCollector;
  if (realDrafts || process.env.GOODS_WEB_CHECK_SESSIONS === '1') {
    const { PlatformRegistry } = require('../dist-electron/electron/platforms/registry');
    const { createWebCategoryAgent } = require('../dist-electron/electron/web-category-agent');
    const platforms = new PlatformRegistry(
      directory,
      async () => {
        throw Error('网页核对不读取登录密码');
      },
      undefined,
      (profile) =>
        agent.autoAdaptNewCategory
          ? createWebCategoryAgent(directory, profile, agent, () => service.modelClient())
          : undefined,
      localPdd ? (id) => localPdd.port(id) : undefined,
    );
    if (realDrafts) {
      const { WebDrafts } = require('../dist-electron/electron/web-drafts');
      drafts = new WebDrafts(
        store,
        directory,
        sessions,
        platforms,
        agent,
        pages,
        webAgent.draftOnly,
      );
    }
    checkOrderSession = (id) =>
      sessions.verifySession(id, (shop) =>
        platforms.forShop(shop).verifyLogin(shop, 'check', () => {}),
      );
  }
  const api = createDevApi({
    store,
    pages,
    webAgent,
    checkOrderSession,
    drafts,
    localPdd,
    readOrderShops: localPdd ? () => localPdd.directory() : listOrderShops,
    unlockOrderShops: checkOrderSession ? () => orderCollector.unlock() : undefined,
    collector,
    origin,
    assets: path.join(directory, 'assets'),
    downloads: app.getPath('downloads'),
  });
  const server = await createServer({
    root: path.resolve(__dirname, '..'),
    mode: 'web',
    define: { 'import.meta.env.GOODS_WEB_DRAFTS': JSON.stringify(realDrafts) },
    html: { cspNonce: nonce },
    server: { host, port, strictPort: true, cors: false, open: false },
    plugins: [
      {
        name: 'goods-web-dev',
        configureServer(server) {
          server.middlewares.use(api);
        },
        transformIndexHtml: {
          order: 'pre',
          handler: (html) =>
            html
              .replace("script-src 'self'", "script-src 'self' 'nonce-" + nonce + "'")
              .replace('ws://127.0.0.1:5178', 'ws://' + host + ':' + port),
        },
      },
    ],
  });
  await server.listen();
  console.log('网页调试已启动 ' + origin + '  ·  资料目录 ' + directory);
}
app.on('before-quit', () => {
  collector.cancel();
  drafts?.stop();
  stopAgentClis();
  try {
    pages?.flush();
  } catch {
    /* 统计写入不影响退出。 */
  }
  store?.close();
});
for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => app.quit());
app
  .whenReady()
  .then(start)
  .catch((err) => {
    console.error(err.message);
    try {
      pages?.flush();
    } catch {
      /* 统计写入不影响退出。 */
    }
    store?.close();
    app.exit(1);
  });
