/**
 * 京东（京麦商家后台）的登录状态与店铺身份判定。
 *
 * 京麦登录入口在 passport.jd.com，登录成功后进入 shop.jd.com（或 *.shop.jd.com / vc.jd.com）工作台；
 * 顶部导航栏展示店铺名称，登录账号可能是京东用户名、子账号或手机号。
 * 因此身份以店铺名称为准，子账号格式（主账号:子账号）才要求子账号名也出现。
 */
type ShopIdentity = { name: string; account: string };

export type JdLoginState = {
  trusted: boolean;
  /** 工作台顶部候选文本，用于核对子账号等附加信息。 */
  names: string[];
  /** 京麦工作台店铺名称元素读到的名称；优先用它核对店铺。 */
  shopNames: string[];
  /** 若页面暴露了商家/店铺数字编号，顺带带回以便记录绑定。 */
  venderId?: number;
  loginPage: boolean;
  form: boolean;
  rejected: boolean;
  challenge: boolean;
  /** 已离开登录页并进入京麦商家后台，但尚未核对身份。 */
  leftLogin: boolean;
  /** 页面可见提示文字（仅用于判定，不进日志）。 */
  message?: string;
  structure?: {
    host: string;
    loginHost: string;
    workbenchHost: boolean;
    formVisible: boolean;
    sliderVisible: boolean;
    nameCount: number;
    shopNameCount: number;
  };
};

const asciiLower = (value: string) => value.replace(/[A-Z]/g, (c) => c.toLowerCase());
const caseOnly = (names: string[], value: string) =>
  names.some((name) => name !== value && asciiLower(name) === asciiLower(value));

/** 子账号按「主账号:子账号」填写时，冒号后的部分是子账号名。 */
export const jdSubAccountOf = (account: string) => {
  const index = account.search(/[:：]/);
  return index > 0 && account.slice(index + 1).trim() ? account.slice(index + 1).trim() : '';
};

export function matchesJdIdentity(
  names: string[],
  shop: ShopIdentity,
  shopNames: string[] = [],
): boolean {
  const scope = shopNames.length ? shopNames : names;
  if (!scope.includes(shop.name)) return false;
  const sub = jdSubAccountOf(shop.account);
  return sub ? names.includes(sub) : true;
}

export function jdIdentityProblem(
  names: string[],
  shop: ShopIdentity,
  shopNames: string[] = [],
): string {
  const scope = shopNames.length ? shopNames : names;
  if (!scope.length)
    return '已登录京麦商家后台，但未读取到店铺名称，请检查后台顶部的店铺区域后重试';
  if (scope.includes(shop.name)) {
    const sub = jdSubAccountOf(shop.account);
    if (sub && !names.includes(sub))
      return `后台店铺名称已匹配，但未读取到子账号“${sub}”；已保留当前登录，请核对后台账号区`;
    return '';
  }
  if (caseOnly(scope, shop.name))
    return `后台店铺名称与保存的“${shop.name}”仅大小写不同，请到店铺管理按后台名称修改后继续`;
  return `后台店铺名称与保存的“${shop.name}”不一致，请核对店铺管理中的名称和当前后台店铺`;
}

/**
 * 当前登录的是**另一家店**（而不是「读不到名称」或「仅大小写不同」）。
 * 只有这种情况才允许在「退出并重新登录」时自动退出当前账号。
 */
export function jdDifferentShop(
  names: string[],
  shop: ShopIdentity,
  shopNames: string[] = [],
): boolean {
  const scope = shopNames.length ? shopNames : names;
  if (!scope.length) return false;
  if (scope.includes(shop.name)) return false;
  if (caseOnly(scope, shop.name)) return false;
  return true;
}

export const jdShopIdentityMessage = (shop: Pick<ShopIdentity, 'name'>) =>
  `已核对京麦后台店铺：${shop.name}`;

/** 页面脚本：只返回分类和候选名称，不返回密码、Cookie 或整页正文。 */
export const JD_LOGIN_STATE = `(() => {
  const HOST = location.hostname;
  const KNOWN = [
    'shop.jd.com',
    'ware-jdm.jd.com',
    'wares-jdm.jd.com',
    'passport.shop.jd.com',
    'passport.jd.com',
    'ware.shop.jd.com',
    'item.shop.jd.com',
    'vender.shop.jd.com',
    'vc.jd.com',
    'ssa.jd.com',
    'm.shop.jd.com',
  ];
  const trusted = KNOWN.includes(HOST) || /\\.shop\\.jd\\.com$/.test(HOST);
  const loginHost = /(^|\\.)(passport|ssa|safe)\\.jd\\.com$/.test(HOST) || /\\/login/i.test(location.pathname);
  const workbenchHost =
    !loginHost &&
    (HOST === 'wares-jdm.jd.com' || HOST === 'ware-jdm.jd.com' || /(^|\\.)shop\\.jd\\.com$/.test(HOST) || /(^|\\.)vc\\.jd\\.com$/.test(HOST));
  if (!trusted) {
    return {
      trusted: false,
      names: [],
      shopNames: [],
      loginPage: false,
      form: false,
      rejected: false,
      challenge: false,
      leftLogin: false,
    };
  }
  const visible = (e) =>
    !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const passwordForm =
    visible(document.querySelector('#loginname,input[name="loginname"],input[placeholder*="账号"],input[placeholder*="用户名"]')) &&
    visible(document.querySelector('#nloginpwd,input[type="password"]'));
  const smsForm =
    visible(document.querySelector('input[placeholder*="手机号"],input[name="phone"]')) &&
    visible(document.querySelector('input[placeholder*="验证码"],input[name="authcode"]'));
  const qrVisible = visible(document.querySelector('.qrcode-img,.qrcode-main,[class*="qrcode"]'));
  const form = passwordForm || smsForm;
  const sliderVisible = visible(
    document.querySelector('.JDJRV-bigimg,.JDJRV-slide,.JDJRV-wrap,[id*="JDJRV"],[class*="captcha-slide"]'),
  );
  const body = document.body ? document.body.innerText : '';
  const errorEl = [
    ...document.querySelectorAll('.msg-error,.login-error,.error-msg,.form-error,[class*="error-tip"]'),
  ].find(visible);
  const message = errorEl ? (errorEl.innerText || '').trim().slice(0, 120) : '';
  const rejected =
    /账户名与密码不匹配|账号或密码错误|用户名或密码错误|密码不正确|密码错误|账号不存在|账户不存在|账户已被锁定|账号已被冻结/.test(
      body,
    ) ||
    /账户名与密码不匹配|账号或密码错误|密码不正确|密码错误|账号不存在/.test(message);
  const challenge =
    sliderVisible ||
    /向右滑动|拖动滑块|滑动完成拼图|请完成安全验证|安全验证|请输入短信验证码|手机动态码|人机验证|点击完成验证/.test(
      body,
    ) ||
    /安全验证|验证码|滑块/.test(message);
  const readText = (node) => {
    const text =
      typeof node.innerText === 'string' && node.innerText.trim() ? node.innerText : node.textContent;
    return String(text || '')
      .replace(/\\s+/g, ' ')
      .trim();
  };
  const names = [];
  const push = (value) => {
    const text = String(value || '')
      .replace(/\\s+/g, ' ')
      .trim();
    if (!text || text.length > 60 || names.includes(text) || names.length >= 40) return;
    names.push(text);
  };
  const roots = [
    '.shop-menu-accountV1__right-account-top-name',
    'header',
    '[role=banner]',
    '.jdm-header',
    '.jm-header',
    '[class*=header]',
    '[class*=Header]',
    '[class*=topbar]',
    '[class*=Topbar]',
    '[class*=shop-info]',
    '[class*=shopInfo]',
    '[class*=shopName]',
    '[class*=vender]',
    '[class*=user-info]',
    '[class*=userInfo]',
  ];
  for (const selector of roots) {
    for (const root of document.querySelectorAll(selector)) {
      if (!visible(root)) continue;
      push(root.getAttribute('title'));
      for (const node of root.querySelectorAll('*')) {
        if (node.children.length || !visible(node)) continue;
        push(node.getAttribute('title'));
        push(node.textContent);
      }
      push(readText(root));
    }
  }
  const shopNames = [];
  const pushShopName = (value) => {
    const text = String(value || '')
      .replace(/\\s+/g, ' ')
      .trim();
    if (!text || text.length > 60 || shopNames.includes(text) || shopNames.length >= 8) return;
    shopNames.push(text);
  };
  for (const node of document.querySelectorAll(
    '.shop-menu-accountV1__right-account-top-name,.shop-base__right-title-name,[class*=shopName],[class*=shop-name],[class*=storeName],[class*=store-name],[class*=venderName],[class*=seller-name],[data-shop-name]',
  )) {
    if (!visible(node)) continue;
    pushShopName(node.getAttribute('data-shop-name'));
    pushShopName(node.getAttribute('title'));
    pushShopName(readText(node));
  }
  let venderId;
  try {
    const state = window.__INITIAL_STATE__ || window.__JDM_STATE__ || window.shopInfo || null;
    const rawId =
      state?.shopInfo?.shopId ??
      state?.shopInfo?.venderId ??
      state?.venderId ??
      state?.shopId ??
      state?.user?.venderId;
    if (typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0) venderId = rawId;
    else if (typeof rawId === 'string' && /^\\d{3,16}$/.test(rawId.trim()))
      venderId = Number(rawId.trim());
    const stateName = state?.shopInfo?.shopName || state?.shopName || state?.venderName;
    if (typeof stateName === 'string' && stateName.trim()) pushShopName(stateName);
  } catch {}
  const loginPage = loginHost || form || (qrVisible && !workbenchHost);
  return {
    trusted: true,
    names,
    shopNames,
    ...(venderId ? { venderId } : {}),
    loginPage,
    form,
    rejected,
    challenge,
    leftLogin: workbenchHost && !form && !rejected && !challenge,
    message,
    structure: {
      host: HOST,
      loginHost: loginHost ? 'yes' : 'no',
      workbenchHost,
      formVisible: form,
      sliderVisible,
      nameCount: names.length,
      shopNameCount: shopNames.length,
    },
  };
})()`;
