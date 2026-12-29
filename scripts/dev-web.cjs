// Electron 仅在后台提供与桌面版一致的网页解析、图片解码与独立 SQLite 资料库。
const { app } = require('electron');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { Store } = require('../dist-electron/electron/store');
const { listOrderShops } = require('../dist-electron/electron/order-collector');
const { LinkCollector } = require('../dist-electron/electron/link-collector');
const { createDevApi } = require('./dev-web-api.cjs');
const host = '127.0.0.1',
  port = 5179;
const origin = 'http://' + host + ':' + port;
const directory = path.join(app.getPath('appData'), '商品运营台-网页调试');
app.setPath('userData', directory);
app.on('window-all-closed', () => {});
const collector = new LinkCollector();
let store;
async function start() {
  const { createServer } = await import('vite');
  const nonce = randomBytes(18).toString('base64');
  store = await Store.open(directory);
  const api = createDevApi({
    store,
    readOrderShops: listOrderShops,
    collector,
    origin,
    assets: path.join(directory, 'assets'),
    downloads: app.getPath('downloads'),
  });
  const server = await createServer({
    root: path.resolve(__dirname, '..'),
    mode: 'web',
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
  store?.close();
});
for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => app.quit());
app
  .whenReady()
  .then(start)
  .catch((err) => {
    console.error(err.message);
    store?.close();
    app.exit(1);
  });
