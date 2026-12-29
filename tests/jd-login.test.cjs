const test = require('node:test');
const assert = require('node:assert/strict');
const {
  JD_LOGIN_URL,
  JD_LOGOUT_URL,
  JD_WORKBENCH,
  JdLogin,
} = require('../dist-electron/electron/platforms/jd-login.js');
const { ShopLoginError } = require('../dist-electron/electron/platforms/shop-login.js');

const shop = {
  id: 'shop-jd-1',
  name: '示例京东旗舰店',
  account: 'jd_demo_main',
  credentialsSaved: true,
  platform: 'jd',
  updatedAt: '2026-10-01T00:00:00.000Z',
};

function makeBridge(states) {
  let idx = 0;
  const navigated = [];
  const filled = [];
  const cdpCalls = [];
  const nextState = () => states[Math.min(idx++, states.length - 1)];
  return {
    navigated,
    filled,
    cdpCalls,
    navigate: async (url) => {
      navigated.push(url);
    },
    eval: async (code) => {
      if (code.includes('#loginsubmit')) return true;
      if (code.includes('.login-tab-r')) return true;
      return nextState();
    },
    fill: async (selector, value) => {
      filled.push([selector, value]);
    },
    wait: async (fn) => {
      for (let i = 0; i < 5; i++) {
        const res = await fn();
        if (res) return res;
      }
      throw new Error('timeout');
    },
    call: async (action, args) => {
      cdpCalls.push({ action, args });
      if (args?.method === 'Network.getCookies') {
        return { cookies: [{ name: 'thor', domain: '.jd.com', path: '/' }] };
      }
      return {};
    },
  };
}

test('已登录目标京东店铺时直接核对通过并带回 venderId', async () => {
  const loggedIn = {
    trusted: true,
    names: ['示例京东旗舰店'],
    shopNames: ['示例京东旗舰店'],
    venderId: 88990011,
    loginPage: false,
    form: false,
    rejected: false,
    challenge: false,
    leftLogin: true,
  };
  const bridge = makeBridge([loggedIn, loggedIn]);
  const identity = await new JdLogin(bridge, async () => 'secret').run(shop, 'reuse');
  assert.equal(bridge.navigated[0], JD_WORKBENCH);
  assert.equal(identity.mallId, 88990011);
  assert.equal(bridge.filled.length, 0);
});

test('reuse 模式下浏览器登录的是别家京东店铺时直接报错且不擅自退出', async () => {
  const otherShop = {
    trusted: true,
    names: ['别家京东店铺'],
    shopNames: ['别家京东店铺'],
    loginPage: false,
    form: false,
    rejected: false,
    challenge: false,
    leftLogin: true,
  };
  const bridge = makeBridge([otherShop]);
  await assert.rejects(
    () => new JdLogin(bridge, async () => 'secret').run(shop, 'reuse'),
    (err) => err instanceof ShopLoginError && /不一致/.test(err.message),
  );
  assert.equal(bridge.navigated.includes(JD_LOGOUT_URL), false);
});

test('relogin 模式下识别到另一家店铺会自动退出并填写账号密码重新登录', async () => {
  const otherShop = {
    trusted: true,
    names: ['别家京东店铺'],
    shopNames: ['别家京东店铺'],
    loginPage: false,
    form: false,
    rejected: false,
    challenge: false,
    leftLogin: true,
  };
  const loginPage = {
    trusted: true,
    names: [],
    shopNames: [],
    loginPage: true,
    form: true,
    rejected: false,
    challenge: false,
    leftLogin: false,
  };
  const targetShop = {
    trusted: true,
    names: ['示例京东旗舰店'],
    shopNames: ['示例京东旗舰店'],
    loginPage: false,
    form: false,
    rejected: false,
    challenge: false,
    leftLogin: true,
  };
  // state calls: initial(otherShop) -> loggedOut(loginPage) -> openLogin(loginPage) -> page(loginPage) -> trusted(loginPage) -> trusted(loginPage) -> trusted(loginPage) -> verify(targetShop)
  const bridge = makeBridge([
    otherShop,
    loginPage,
    loginPage,
    loginPage,
    loginPage,
    loginPage,
    loginPage,
    targetShop,
  ]);
  await new JdLogin(bridge, async () => 'my-jd-pass').run(shop, 'relogin');
  assert.ok(bridge.navigated.includes(JD_LOGOUT_URL));
  assert.ok(bridge.navigated.includes(JD_LOGIN_URL));
  assert.deepEqual(bridge.filled, [
    ['#loginname', 'jd_demo_main'],
    ['#nloginpwd', 'my-jd-pass'],
  ]);
});

test('后台提示账号密码错误时返回 credentials_rejected 且不重试', async () => {
  const rejected = {
    trusted: true,
    names: [],
    shopNames: [],
    loginPage: true,
    form: true,
    rejected: true,
    challenge: false,
    leftLogin: false,
  };
  const bridge = makeBridge([rejected]);
  await assert.rejects(
    () => new JdLogin(bridge, async () => 'wrong').run(shop, 'check'),
    (err) => err instanceof ShopLoginError && err.loginStatus === 'credentials_rejected',
  );
});

test('京麦首页先渲染导航菜单时等待店名出现，不触发退出', async () => {
  const skeleton = {
    trusted: true,
    leftLogin: true,
    names: ['商品', '首页'],
    shopNames: [],
    loginPage: false,
  };
  const loggedIn = { ...skeleton, shopNames: [shop.name] };
  const bridge = makeBridge([skeleton, loggedIn, loggedIn]);
  const identity = await new JdLogin(bridge, async () => '').run(shop, 'relogin');
  assert.equal(identity.mallName, shop.name);
  assert.deepEqual(bridge.navigated, [JD_WORKBENCH]);
});

test('京东订单采集窗口先连接再核对，错店时不重登、不取密码、不清理会话', async () => {
  const { JdAdapter } = require('../dist-electron/electron/platforms/jd-adapter');
  const profile = { provider: 'order-collector', profileId: 'order:' + 'a'.repeat(64) };
  const candidate = { ...shop, browserProfile: profile, loginMode: 'browser', account: '' };
  const state = { trusted: true, leftLogin: true, shopNames: [shop.name], names: [shop.name] };
  const bridge = makeBridge([state]);
  const connected = [];
  bridge.connect = async (p) => connected.push(p);
  const adapter = new JdAdapter('', async () => assert.fail('不应读取密码'));
  adapter.bridge = bridge;
  assert.equal((await adapter.verifyLogin(candidate, 'check', () => {})).mallName, shop.name);
  state.shopNames = ['其他店'];
  for (const mode of ['check', 'relogin'])
    await assert.rejects(
      adapter.verifyLogin(candidate, mode, () => {}),
      /不一致/,
    );
  assert.deepEqual(connected, [profile, profile, profile]);
  assert.deepEqual(bridge.navigated, []);
  assert.deepEqual(bridge.cdpCalls, []);
  assert.deepEqual(bridge.filled, []);
});
