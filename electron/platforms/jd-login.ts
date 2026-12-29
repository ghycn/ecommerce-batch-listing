import { delay, type BrowserBridge } from '../browser-bridge';
import { ExecutionError } from '../execution';
import { ShopLoginError } from './shop-login';
import {
  JD_LOGIN_STATE,
  matchesJdIdentity,
  jdIdentityProblem,
  jdDifferentShop,
  jdShopIdentityMessage,
  type JdLoginState,
} from './jd-identity';
import type { Shop, ShopLoginEvent } from '../../src/types';

/** 京麦商家工作台入口；未登录时京东会重定向到 passport.jd.com 登录页。 */
export const JD_WORKBENCH = 'https://shop.jd.com/';

export const JD_TRUSTED_ORIGINS = [
  JD_WORKBENCH,
  'https://passport.shop.jd.com',
  'https://passport.jd.com',
  'https://ware-jdm.jd.com',
  'https://wares-jdm.jd.com',
  'https://ware.shop.jd.com',
  'https://item.shop.jd.com',
  'https://vender.shop.jd.com',
  'https://vc.jd.com',
  'https://ssa.jd.com',
];

/** 京东统一退出入口。切换店铺时先走这里清理服务端会话与 Cookie。 */
export const JD_LOGOUT_URL =
  'https://passport.jd.com/uc/login?ltype=logout&ReturnUrl=' + encodeURIComponent(JD_WORKBENCH);

/** 京东商家统一登录页。 */
export const JD_LOGIN_URL =
  'https://passport.jd.com/new/login.aspx?ReturnUrl=' + encodeURIComponent(JD_WORKBENCH);

/** 备用京麦登录页。 */
export const JD_LOGIN_FALLBACK_URL =
  'https://passport.jd.com/uc/login?ReturnUrl=' + encodeURIComponent(JD_WORKBENCH);

type Bridge = Pick<BrowserBridge, 'eval' | 'fill' | 'wait' | 'navigate' | 'call'>;

/** 切换到账号密码登录视图；返回 true 表示账号和密码输入框已经可见。 */
export const JD_SHOW_PASSWORD_FORM = `(() => {
  const visible = (e) =>
    !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const id = document.querySelector('#loginname,input[name="loginname"]');
  const pwd = document.querySelector('#nloginpwd,input[type="password"]');
  if (visible(id) && visible(pwd)) return true;
  const tab = [
    ...document.querySelectorAll('.login-tab-r a,.login-tab-r,a,button,div[role="tab"],span'),
  ].find((el) => visible(el) && /^(?:账户登录|账号登录|密码登录)$/.test((el.innerText || '').trim()));
  if (!tab) return false;
  tab.click();
  return false;
})()`;

/** 点击当前登录表单下唯一的登录按钮。 */
export const JD_SUBMIT_LOGIN = `(() => {
  const visible = (e) =>
    !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const byId = document.querySelector('#loginsubmit');
  if (visible(byId) && !byId.disabled) {
    byId.click();
    return true;
  }
  const buttons = [
    ...document.querySelectorAll('a.btn-img.btn-entry,button[type="submit"],button.login-btn'),
  ].filter((e) => visible(e) && !e.disabled);
  if (buttons.length !== 1) return false;
  buttons[0].click();
  return true;
})()`;

// 工作台骨架先于顶部的店名渲染，菜单文案不能当作登录完成的证据。
const identityReady = (state: JdLoginState) => state.leftLogin && state.shopNames.length > 0;

export class JdLogin {
  private lastState?: JdLoginState;
  constructor(
    private bridge: Bridge,
    private decrypt: (shop: Shop) => Promise<string>,
    private onEvent: (event: ShopLoginEvent) => void = () => {},
    private guard: () => void = () => {},
  ) {}

  private async step<T>(name: string, work: () => Promise<T>): Promise<T> {
    this.guard();
    const startedAt = new Date().toISOString();
    const start = performance.now();
    this.onEvent({ name, startedAt, status: 'running' });
    try {
      const value = await work();
      this.onEvent({
        name,
        startedAt,
        status: 'done',
        durationMs: Math.round(performance.now() - start),
      });
      return value;
    } catch (error) {
      this.onEvent({
        name,
        startedAt,
        status: 'failed',
        durationMs: Math.round(performance.now() - start),
      });
      throw error;
    }
  }

  private async state() {
    this.guard();
    return (this.lastState = await this.bridge.eval<JdLoginState>(JD_LOGIN_STATE, 5000));
  }

  private async trusted() {
    if (!(await this.state()).trusted)
      throw new ShopLoginError('failed', '当前页面不是京麦商家后台地址，已停止操作');
  }

  private async poll(check: (state: JdLoginState) => boolean, message: string, timeout = 15000) {
    return this.bridge.wait(
      async () => {
        const state = await this.state();
        return check(state) ? state : false;
      },
      timeout,
      message,
    );
  }

  private timeoutState(message: string) {
    const state = this.lastState;
    const where = state?.trusted
      ? state.leftLogin
        ? '已在京麦商家后台'
        : `当前页面：${state.structure?.host || '未知地址'}`
      : '页面地址未确认';
    return new ShopLoginError('failed', `${message}（${where}）`, state?.structure);
  }

  /** 切换店铺：退出当前京麦账号，退出后由调用方继续走登录流程。 */
  private async logoutCurrent(shop: Shop, structure?: JdLoginState['structure']) {
    this.guard();
    try {
      await this.bridge.navigate(JD_LOGOUT_URL);
      await delay(1500);
    } catch {
      // 退出页打不开不算失败，下面还有清 Cookie 的兜底。
    }
    if (await this.loggedOut()) return;
    this.guard();
    await this.clearJdCookies();
    if (await this.loggedOut()) return;
    throw new ShopLoginError(
      'failed',
      `未能自动退出当前京麦账号（${shop.name}），请在浏览器手动退出后再点「退出并重新登录」`,
      structure,
    );
  }

  /** 打开京麦工作台确认是否已经不在登录态。 */
  private async loggedOut(): Promise<boolean> {
    this.guard();
    try {
      await this.bridge.navigate(JD_WORKBENCH);
    } catch {
      return false;
    }
    try {
      const state = await this.poll(
        (current) => current.trusted && !current.leftLogin,
        '京麦工作台未加载',
        20000,
      );
      return !state.leftLogin;
    } catch {
      return false;
    }
  }

  /** 精确删除京东域下的 Cookie（含 HttpOnly），不触碰浏览器里的其他网站。 */
  private async clearJdCookies() {
    const urls = [
      'https://shop.jd.com',
      'https://passport.jd.com',
      'https://ware.shop.jd.com',
      'https://item.shop.jd.com',
      'https://vender.shop.jd.com',
      'https://vc.jd.com',
      'https://www.jd.com',
    ];
    const result = await this.bridge.call<{
      cookies?: { name: string; domain: string; path: string }[];
    }>('cdp', { method: 'Network.getCookies', params: { urls } });
    for (const cookie of result?.cookies || []) {
      if (!/(?:^|\.)jd\.com$/.test(cookie.domain)) continue;
      await this.bridge.call('cdp', {
        method: 'Network.deleteCookies',
        params: { name: cookie.name, domain: cookie.domain, path: cookie.path },
      });
    }
  }

  /** 只读核对：不再提交账号密码，只判断当前登录结果并核对店铺身份。 */
  private async verify(shop: Shop): Promise<JdLoginState> {
    let result: JdLoginState;
    try {
      result = await this.poll(
        (state) =>
          state.trusted &&
          (identityReady(state) ||
            state.rejected ||
            state.challenge ||
            (state.loginPage && state.form)),
        '登录结果尚未确认，请查看已连接的浏览器后核对登录状态',
        20000,
      );
    } catch (error) {
      if (error instanceof ExecutionError && error.code === 'page_timeout')
        throw this.timeoutState('尚未读取到登录结果');
      throw error;
    }
    if (result.leftLogin) {
      const problem = jdIdentityProblem(result.names, shop, result.shopNames);
      if (problem) throw new ShopLoginError('failed', problem, result.structure);
      return result;
    }
    if (result.rejected)
      throw new ShopLoginError(
        'credentials_rejected',
        '后台提示账号或密码有误，请修改店铺登录信息；程序不会反复尝试',
      );
    if (result.challenge)
      throw new ShopLoginError(
        'verification_required',
        '请在已连接的浏览器完成滑块或短信验证码，再点击“核对登录结果”',
      );
    throw new ShopLoginError(
      'failed',
      '当前仍停留在京东登录页，请先在浏览器完成扫码、密码或短信登录，再点击“核对登录结果”',
      result.structure,
    );
  }

  private async waitForManualLogin(shop: Shop, timeout: number): Promise<JdLoginState> {
    try {
      await this.poll(
        (state) => state.trusted && (identityReady(state) || state.rejected || state.challenge),
        '等待登录完成超时',
        timeout,
      );
    } catch (error) {
      if (error instanceof ExecutionError && error.code === 'page_timeout')
        throw new ShopLoginError(
          'verification_required',
          '仍在等待登录完成：请在已连接的浏览器扫码或输入验证码，然后点击“核对登录结果”',
        );
      throw error;
    }
    return this.verify(shop);
  }

  private async showPasswordForm() {
    try {
      await this.bridge.wait(
        async () => {
          await this.trusted();
          return this.bridge.eval<boolean>(JD_SHOW_PASSWORD_FORM, 5000);
        },
        12000,
        '密码登录输入框未显示',
      );
    } catch (error) {
      if (error instanceof ExecutionError && error.code === 'page_timeout')
        throw new ShopLoginError(
          'verification_required',
          '京麦登录页未显示密码登录输入框，请在已连接的浏览器继续登录，再点击“核对登录结果”',
        );
      throw error;
    }
  }

  async run(
    shop: Shop,
    mode: 'reuse' | 'relogin' | 'check' = 'relogin',
  ): Promise<{ mallId?: number; mallName?: string } | undefined> {
    this.lastState = undefined;
    // 复用采集窗口只核验当前店铺，不在共享会话里退出、清理 Cookie 或尝试密码登录。
    if (mode === 'check' || shop.browserProfile?.provider === 'order-collector') {
      const verified = await this.step('核对京麦后台店铺', () => this.verify(shop));
      return verified.venderId
        ? { mallId: verified.venderId, mallName: shop.name }
        : { mallName: shop.name };
    }
    let initial: JdLoginState;
    try {
      initial = await this.step('打开京麦工作台', async () => {
        await this.bridge.navigate(JD_WORKBENCH);
        return this.poll(
          (state) =>
            state.trusted &&
            (identityReady(state) || state.loginPage || state.challenge || state.rejected),
          '京麦工作台或店铺名称未加载，请检查已连接的浏览器',
          20000,
        );
      });
    } catch (error) {
      if (error instanceof ExecutionError && error.code === 'page_timeout')
        throw this.timeoutState('京麦工作台未加载');
      throw error;
    }
    // 已登录态处理：能匹配就直接核对；匹配不上时，只有 relogin 且确认为另一家店才自动退出切店。
    if (initial.leftLogin) {
      const problem = jdIdentityProblem(initial.names, shop, initial.shopNames);
      if (problem) {
        if (mode !== 'relogin' || !jdDifferentShop(initial.names, shop, initial.shopNames))
          throw new ShopLoginError(
            'failed',
            `${problem}。当前浏览器登录的是其他店铺，请在该浏览器退出登录后重新开始`,
            initial.structure,
          );
        await this.step('退出当前京麦账号', () => this.logoutCurrent(shop, initial.structure));
      } else {
        const verified = await this.step('核对京麦后台店铺', () => this.verify(shop));
        return verified.venderId
          ? { mallId: verified.venderId, mallName: shop.name }
          : { mallName: shop.name };
      }
    }
    await this.step('打开京麦登录页', async () => {
      const waitLoginReady = (timeout: number) =>
        this.poll(
          (state) =>
            state.trusted &&
            (state.loginPage || state.form || state.challenge || identityReady(state)),
          '京麦登录页未加载，请检查已连接的浏览器',
          timeout,
        );
      try {
        await this.bridge.navigate(JD_LOGIN_URL);
        await waitLoginReady(15000);
      } catch (error) {
        if (error instanceof ShopLoginError) throw error;
        await this.bridge.navigate(JD_LOGIN_FALLBACK_URL);
        await waitLoginReady(20000);
      }
    });
    const page = await this.state();
    if (page.leftLogin) {
      const verified = await this.step('核对京麦后台店铺', () => this.verify(shop));
      return verified.venderId
        ? { mallId: verified.venderId, mallName: shop.name }
        : { mallName: shop.name };
    }
    if (page.challenge)
      throw new ShopLoginError(
        'verification_required',
        '请在已连接的浏览器完成滑块或短信验证码，再点击“核对登录结果”',
      );
    let password = '';
    await this.step('读取本机保存的登录信息', async () => {
      try {
        password = await this.decrypt(shop);
      } catch {
        password = '';
      }
    });
    try {
      // 无可用密码或默认扫码页未直接展示表单时，交由运营在浏览器完成扫码/短信登录。
      if (!password) {
        const verified = await this.step('等待人工登录', () =>
          this.waitForManualLogin(shop, 90000),
        );
        return verified.venderId
          ? { mallId: verified.venderId, mallName: shop.name }
          : { mallName: shop.name };
      }
      await this.step('填写保存的账号和密码', async () => {
        await this.showPasswordForm();
        try {
          await this.bridge.fill('#loginname', shop.account);
          await this.trusted();
          await this.bridge.fill('#nloginpwd', password);
        } catch (error) {
          if (error instanceof ShopLoginError || error instanceof ExecutionError) throw error;
          throw new ShopLoginError('failed', '账号密码填写未确认，请检查京东登录页面');
        }
      });
      password = '';
      await this.step('点击登录', async () => {
        await this.trusted();
        const clicked = await this.bridge.eval<boolean>(JD_SUBMIT_LOGIN, 5000);
        if (!clicked)
          throw new ShopLoginError('failed', '登录按钮未就绪或无法唯一定位，请检查已连接的浏览器');
      });
      const verified = await this.step('核对京麦后台店铺', () => this.verify(shop));
      return verified.venderId
        ? { mallId: verified.venderId, mallName: shop.name }
        : { mallName: shop.name };
    } finally {
      password = '';
    }
  }
}

export { matchesJdIdentity, jdShopIdentityMessage };
