// 独立 Electron 回归。临时用户目录，先替换测试窗口的协议，再加载完全本地的页面。
const { app, session, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { Store } = require('../dist-electron/electron/store');
const { LocalPddDirectory, openPddWindow } = require('../dist-electron/electron/web-pdd-local');
const { PlatformRegistry } = require('../dist-electron/electron/platforms/registry');
const {
  pageApiScript,
  pageUploadScript,
} = require('../dist-electron/electron/platforms/pdd-api-draft');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-pdd-local-'));
app.setPath('userData', root);
app.disableHardwareAcceleration();
app.dock?.hide();
app.on('window-all-closed', () => {});
let store;
app
  .whenReady()
  .then(async () => {
    store = await Store.open(root);
    let next,
      opened = 0;
    const views = new Map();
    const online = [];
    const create = (id) => {
      const shop = { ...next };
      const partition = session.fromPartition('persist:listing-pdd-' + id.slice(9));
      partition.protocol.handle('https', (req) => {
        if (req.url !== 'https://mms.pinduoduo.com/home/')
          return new Response('blocked', { status: 403 });
        online.push(shop.name);
        const html =
          '<!doctype html><meta charset="utf-8"><header><div>' +
          shop.name +
          '</div><span>退出当前账号</span></header>' +
          '<script>localStorage.setItem("new_userinfo",JSON.stringify(' +
          JSON.stringify({
            id: shop.userId,
            mall: { mall_id: shop.mallId, mall_name: shop.name },
          }) +
          '));' +
          'window.__mms={fetch:{get:async()=>({read:true}),post:async()=>{throw Error("不允许写入")}}}</script>';
        return new Response(html, { headers: { 'Content-Type': 'text/html;charset=utf-8' } });
      });
      const w = openPddWindow(id, false);
      opened++;
      views.set(id, w);
      return w;
    };
    const accounts = new LocalPddDirectory(
      store,
      create,
      {
        check: async () => {
          throw Error('不能调用看板');
        },
        verifySession: async () => {
          throw Error('不能调用看板');
        },
      },
      async () => ({ status: 'ready', shops: [] }),
    );
    const registry = new PlatformRegistry(
      root,
      async () => {
        throw Error('不能读取密码');
      },
      undefined,
      undefined,
      (id) => accounts.port(id),
    );
    const ids = [];
    for (const [i, name] of ['模拟管乐一店', '模拟管乐二店'].entries()) {
      next = { name, mallId: 210 + i, userId: 610 + i };
      const { id } = await accounts.open(name);
      ids.push(id);
      await views.get(id).ready;
      await accounts.confirm(id);
      const current = await accounts.verifySession(id, (c) =>
        registry.forShop(c).verifyLogin(c, 'check', () => {}),
      );
      assert.equal(current.mallId, next.mallId);
      assert.equal(current.userId, next.userId);
      const driver = accounts.port(id);
      await driver.connect();
      assert.equal(
        await driver.evaluate('typeof require+"-"+typeof process', 4000),
        'undefined-undefined',
      );
      const check = pageApiScript({ route: '/fixture/metadata', method: 'get', body: {} }, current);
      assert.deepEqual(await driver.evaluate(check, 5000), { ok: true, value: { read: true } });
      if (i === 0) await driver.evaluate('localStorage.setItem("isolation_test","first")', 3000);
      else
        assert.equal(await driver.evaluate('localStorage.getItem("isolation_test")', 3000), null);
    }
    const shop = store.all('shops').find((s) => s.id === ids[0]);
    const stale = pageApiScript({ route: '/fixture/metadata', method: 'get', body: {} }, shop);
    assert.deepEqual(await accounts.port(ids[1]).evaluate(stale, 4000), {
      ok: false,
      identity: true,
    });
    const original = accounts.port(ids[0]);
    await original.evaluate("document.body.append('请完成安全验证')", 3000);
    assert.deepEqual(await original.evaluate(stale, 4000), { ok: false, identity: true });
    await original.evaluate('document.body.lastChild.remove()', 3000);
    await original.evaluate(
      `window.uploaded=0;window.__mms.fetch.post=async route=>{
    if(route.includes('/get_signature')){
      document.body.append('请完成安全验证');
      return {signature:'only-a-fixture'};
    }
    window.uploaded++;
    return {success:true};
  };void 0`,
      3000,
    );
    const push = pageUploadScript({ data: 'AQID', name: 'mock.png', mime: 'image/png' }, shop);
    assert.deepEqual(await original.evaluate(push, 4000), { ok: false, identity: true });
    assert.equal(await original.evaluate('window.uploaded', 2000), 0);
    assert.equal(opened, 2);
    assert.equal(BrowserWindow.getAllWindows().length, 2);
    assert.equal(online.length, 2);
    assert.equal(store.all('tasks').length, 0);
    console.log('两个真实隔离窗口，两个本地页面。首次绑定、身份复核、同店复用和跨店拦截全部通过。');
  })
  .then(
    () => finish(0),
    (e) => {
      console.error(e);
      finish(1);
    },
  );
function finish(code) {
  for (const w of BrowserWindow.getAllWindows()) w.destroy();
  store?.close();
  fs.rmSync(root, { recursive: true, force: true });
  app.exit(code);
}
