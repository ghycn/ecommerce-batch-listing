// pnpm build && pnpm exec electron tests/agent-desktop-electron.cjs
// 实际打包入口、预加载脚本、IPC 与临时资料库。禁用外部进程、更新、MCP 与真实会话。
const { app, dialog, session } = require('electron');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-desktop-test-'));
const root = path.resolve(__dirname, '..');
app.disableHardwareAcceleration();
app.dock?.hide();
process.env.GOODS_WORKSPACE_DATA_DIR = dir;
delete process.env.GOODS_DEV_URL;
app.setPath('userData', dir);
app.setPath('sessionData', dir);
app.getAppPath = () => root;
const providers = ['codex', 'claude', 'agy'];
const replies = {
  codex: 'OK',
  claude: '{"type":"result","subtype":"success","result":"OK","is_error":false}',
  agy: '{"event":"result","result":{"status":"SUCCESS","response":"OK"}}',
};
for (const key of providers) {
  fs.writeFileSync(
    path.join(dir, key),
    "#!/bin/sh\nif [ \"$1\" = '--version' ]; then echo 'fixture 1.2.3'; exit 0; fi\n/bin/cat >/dev/null\necho '" +
      replies[key] +
      "'\n",
    { mode: 0o700 },
  );
}
process.env.PATH = dir + path.delimiter + process.env.PATH;
const realSpawn = cp.spawn;
cp.spawn = (file, ...args) => {
  if (!providers.some((name) => file === path.join(dir, name)))
    throw Error('测试只允许使用临时目录的 CLI 夹具');
  return realSpawn(file, ...args);
};
const offline = async () => {
  throw Error('离线测试');
};
global.fetch = offline;
const get = (file) => require(path.join(root, 'dist-electron/electron', file));
get('mcp-server').LocalMcpServer.prototype.init = async () => ({});
get('app-updater').AppUpdater.prototype.check = async () => ({});
get('env-check').shouldAutoCheck = () => false;
get('bridge-setup').BridgeSetup.prototype.start = async () => ({
  state: 'ready',
  message: 'fixture',
});
get('bridge-setup').stageBridgeRuntime = async () => dir;
get('order-collector').listOrderShops = async () => ({ status: 'missing', shops: [] });
app.on('ready', () =>
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] },
    (_details, cb) => cb({ cancel: true }),
  ),
);
let done = false;
const finish = (error) => {
  if (done) return;
  done = true;
  if (error) console.error(error);
  else
    console.log(
      'Electron 桌面端已验证真实设置与 IPC，三种模拟 CLI 的版本、保存、验证、脚本开关和批量采集状态均通过。',
    );
  process.exitCode = error ? 1 : 0;
  app.quit();
};
app.on('will-quit', () => {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
setTimeout(() => finish(Error('Electron 桌面验证超时')), 20000).unref();
dialog.showErrorBox = (_title, message) => finish(Error(message));
app.on('browser-window-created', (_event, win) => {
  win.hide();
  win.webContents.once('did-finish-load', async () => {
    try {
      const invoke = (key, ...args) =>
        win.webContents.executeJavaScript(
          'window.desktop[' + JSON.stringify(key) + '](...' + JSON.stringify(args) + ')',
        );
      const list = await invoke('agentClis');
      assert.deepEqual(
        list.map((v) => v.provider),
        providers,
      );
      for (const item of list) {
        assert.equal(item.version, '1.2.3');
        assert.equal(item.path, path.join(dir, item.provider));
      }
      assert.equal((await invoke('agentConfig')).provider, 'api');
      for (const provider of providers) {
        const input = {
          provider,
          cli: { [provider]: { model: 'test', effort: 'max' } },
          baseUrl: '',
          model: '',
          apiKey: '',
          autoCollect: true,
        };
        const result = await invoke('testAgentConfig', input);
        assert.match(result.model, /test/);
        const stored = await invoke('saveAgentConfig', input);
        assert.equal(stored.provider, provider);
        assert.equal(stored.keySaved, false);
        assert.equal((await invoke('agentConfig')).cli[provider].effort, 'max');
      }
      assert.equal((await invoke('pageScripts')).collect, true);
      assert.equal((await invoke('collectionBatchState')).active, false);
      await assert.rejects(invoke('listCollectionBatch', ['not-a-shop']), /店铺/);
      await assert.rejects(invoke('saveAgentConfig', { provider: 'shell' }), /后端/);
      assert.equal((await invoke('agentConfig')).provider, 'agy');
      finish();
    } catch (e) {
      finish(e);
    }
  });
});
require(path.join(root, 'dist-electron/electron/main'));
