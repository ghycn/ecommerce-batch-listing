const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
  JD_LOGIN_STATE,
  matchesJdIdentity,
  jdIdentityProblem,
  jdDifferentShop,
  jdShopIdentityMessage,
} = require('../dist-electron/electron/platforms/jd-identity.js');

function runState(hostname, pathname, dom) {
  const visibleRect = [{ width: 100, height: 24 }];
  const makeEl = (spec = {}) => ({
    innerText: spec.text || '',
    textContent: spec.text || '',
    children: [],
    disabled: false,
    getClientRects: () => (spec.hidden ? [] : visibleRect),
    getAttribute: (k) => spec.attrs?.[k] || null,
    querySelectorAll: () => [],
  });
  const elements = dom.elements || {};
  const document = {
    body: { innerText: dom.bodyText || '' },
    querySelector: (sel) => {
      for (const [k, v] of Object.entries(elements)) {
        if (sel.includes(k)) return Array.isArray(v) ? v[0] : v;
      }
      return null;
    },
    querySelectorAll: (sel) => {
      const out = [];
      for (const [k, v] of Object.entries(elements)) {
        if (sel.includes(k)) out.push(...(Array.isArray(v) ? v : [v]));
      }
      return out;
    },
  };
  const sandbox = {
    location: { hostname, pathname },
    document,
    window: dom.window || {},
    getComputedStyle: () => ({ visibility: 'visible' }),
  };
  return vm.runInNewContext(JD_LOGIN_STATE, sandbox);
}

test('京麦登录页识别为登录页并检测到密码表单', () => {
  const state = runState('passport.jd.com', '/new/login.aspx', {
    elements: {
      '#loginname': { getClientRects: () => [{}], getAttribute: () => null },
      '#nloginpwd': { getClientRects: () => [{}], getAttribute: () => null },
    },
  });
  assert.equal(state.trusted, true);
  assert.equal(state.loginPage, true);
  assert.equal(state.form, true);
  assert.equal(state.leftLogin, false);
});

test('京麦工作台读到店铺名称与 venderId 视为已离开登录页', () => {
  const state = runState('shop.jd.com', '/jdm/home', {
    elements: {
      '[class*=shopName]': {
        innerText: '示例京东旗舰店',
        textContent: '示例京东旗舰店',
        children: [],
        getClientRects: () => [{}],
        getAttribute: () => null,
        querySelectorAll: () => [],
      },
    },
    window: { __INITIAL_STATE__: { shopInfo: { shopId: 12345678, shopName: '示例京东旗舰店' } } },
  });
  assert.equal(state.trusted, true);
  assert.equal(state.leftLogin, true);
  assert.equal(state.venderId, 12345678);
  assert.ok(state.shopNames.includes('示例京东旗舰店'));
});

test('工作台出现滑块或安全验证不算登录完成', () => {
  const state = runState('shop.jd.com', '/jdm/home', {
    bodyText: '请拖动滑块完成安全验证',
  });
  assert.equal(state.challenge, true);
  assert.equal(state.leftLogin, false);
});

test('登录页错误文案识别为账号或密码被拒绝', () => {
  const state = runState('passport.jd.com', '/new/login.aspx', {
    bodyText: '账户名与密码不匹配，请重新输入',
  });
  assert.equal(state.rejected, true);
  assert.equal(state.leftLogin, false);
});

test('非京东域名不受信任，脚本不读取任何信息', () => {
  const state = runState('evil.example.com', '/login', {
    bodyText: '示例京东旗舰店',
  });
  assert.equal(state.trusted, false);
  assert.deepEqual([...state.shopNames], []);
});

test('店铺身份按店名核对，子账号格式额外核对子账号名', () => {
  assert.equal(
    matchesJdIdentity(['示例京东旗舰店'], { name: '示例京东旗舰店', account: 'jd_main' }),
    true,
  );
  assert.equal(
    matchesJdIdentity(['示例京东旗舰店'], { name: '示例京东旗舰店', account: 'jd_main:sub01' }),
    false,
  );
  assert.equal(
    matchesJdIdentity(['示例京东旗舰店', 'sub01'], {
      name: '示例京东旗舰店',
      account: 'jd_main:sub01',
    }),
    true,
  );
  assert.match(jdShopIdentityMessage({ name: '示例京东旗舰店' }), /示例京东旗舰店/);
});

test('仅在确认是另一家店时才允许自动退出切店', () => {
  const shop = { name: 'DemoJDStore', account: 'jd_main' };
  assert.equal(jdDifferentShop([], shop, []), false, '未读到店名不得擅自退出');
  assert.equal(jdDifferentShop([], shop, ['demojdstore']), false, '仅大小写不同不得擅自退出');
  assert.equal(jdDifferentShop([], shop, ['DemoJDStore']), false, '同一家店不得退出');
  assert.equal(jdDifferentShop([], shop, ['另一家京东店']), true, '确认为别家店允许退出');
  assert.match(jdIdentityProblem([], shop, ['demojdstore']), /仅大小写不同/);
});

test('京麦首页从顶部店名独立取值，普通京东域名不能当成工作台', () => {
  const node = {
    innerText: '演示旗舰店',
    textContent: '演示旗舰店',
    getClientRects: () => [{}],
    getAttribute: () => null,
    querySelectorAll: () => [],
  };
  const state = runState('shop.jd.com', '/jdm/home', {
    elements: { '.shop-menu-accountV1__right-account-top-name': node },
  });
  assert.deepEqual([...state.shopNames], ['演示旗舰店']);
  assert.equal(runState('www.jd.com', '/', {}).trusted, false);
  assert.equal(runState('passport.shop.jd.com', '/login/index.action/jdm', {}).loginPage, true);
  assert.equal(runState('wares-jdm.jd.com', '/popPublish/', {}).leftLogin, true);
});
