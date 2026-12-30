// 可选 Electron 真窗口回归，独立数据目录和内存分区，拦截所有网页与图片请求。
const { app, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { Store } = require('../dist-electron/electron/store');
const { LinkCollector } = require('../dist-electron/electron/link-collector');
const { PageAgent } = require('../dist-electron/electron/page-agent');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goods-agent-electron-'));
app.setPath('userData', dir);
app.disableHardwareAcceleration();
app.dock?.hide();
app.on('window-all-closed', () => {});
const pixels = fs.readFileSync(path.resolve(__dirname, '../resources/icon.png'));
let store;
app
  .whenReady()
  .then(async () => {
    const isolated = session.fromPartition('product-collector', { cache: false });
    const localImage = () => new Response(pixels, { headers: { 'content-type': 'image/png' } });
    isolated.protocol.handle('https', (request) => {
      if (request.url.startsWith('https://img10.360buyimg.com/')) return localImage();
      const id = /^https:\/\/item\.jd\.com\/(\d+)\.html$/.exec(request.url)?.[1];
      if (!id) return new Response('not found', { status: 404 });
      return new Response(
        `<!doctype html><meta charset="utf-8"><title>商品详情</title>
      <main><h2 class="goods-headline">商品标题${id}</h2>
      <div class="hero-photos"><img width="500" height="500" src="https://img10.360buyimg.com/test/${id}.png"></div>
      <div class="priceValue">26.80</div></main>`,
        { headers: { 'content-type': 'text/html;charset=utf-8' } },
      );
    });
    global.fetch = async (url) => {
      assert.match(String(url), /^https:\/\/img10\.360buyimg\.com\/test\/[0-9]+\.png$/);
      return localImage();
    };
    store = await Store.open(dir);
    let calls = 0;
    const agent = new PageAgent(
      store,
      () => true,
      async (request) => {
        calls++;
        return Object.fromEntries(request.candidates.map((c) => [c.field, c.id]));
      },
    );
    if (process.env.TRACE_FIXTURE === '1') {
      const recover = agent.recoverLink.bind(agent);
      agent.recoverLink = async (raw, base, scan, signal) => {
        const value = await recover(raw, base, scan, signal);
        console.log({
          raw,
          before: [base.title, base.price, base.main.length],
          after: [value.title, value.price, value.main.length],
          calls,
        });
        return value;
      };
    }
    const collector = new LinkCollector();
    for (const id of ['110001', '110002']) {
      const item = await collector.collect(
        { input: 'https://item.jd.com/' + id + '.html', matchDownloads: false, useBrowser: false },
        store,
        path.join(dir, 'assets'),
        dir,
        undefined,
        agent,
      );
      assert.equal(item.title, '商品标题' + id);
      assert.equal(item.price, '26.80');
      assert.equal(item.main.length, 1);
      assert.equal(calls, 1);
    }
    assert.equal(agent.rules()[0].hits, 1);
    console.log('Electron 独立窗口已验证两件商品，首次调用一次，第二件直接复用。');
  })
  .then(
    () => finish(0),
    (e) => {
      console.error(e);
      finish(1);
    },
  );
function finish(code) {
  store?.close();
  fs.rmSync(dir, { recursive: true, force: true });
  app.exit(code);
}
