import { randomBytes } from 'node:crypto';
import type { OrderShop, OrderShopDirectory, Shop } from '../src/types';
import type { OrderCollector } from './order-collector';
import type { Store } from './store';
import { LOGIN_STATE } from './platforms/pdd-login';
import { matchesPddLogin, readPddAnchor } from './platforms/pdd-identity';

const home = 'https://mms.pinduoduo.com/home/';
const isLocal = (id: unknown): id is string =>
  typeof id === 'string' && /^localpdd:[a-f0-9]{64}$/.test(id);
type Pending = { id: string; name: string };
export interface LocalPddPort {
  id: string;
  connect(): Promise<void>;
  evaluate(code: string, timeout: number): Promise<unknown>;
}
export interface SellerWindow {
  ready: Promise<void>;
  isDestroyed(): boolean;
  url(): string;
  show(): void;
  close(): void;
  evaluate(code: string): Promise<unknown>;
}

export function allowedPddWindowUrl(raw: string, work = false) {
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.protocol !== 'https:' || url.port) return false;
    if (!work) return ['mms.pinduoduo.com', 'passport.pinduoduo.com'].includes(url.hostname);
    return (
      url.origin === 'https://mms.pinduoduo.com' &&
      /^\/home\/?$/.test(url.pathname) &&
      !/login|goods_add|captcha|passport|verify|challenge|redirect|returnUrl|[?&]goods_id=/i.test(
        url.search + url.hash,
      )
    );
  } catch {
    return false;
  }
}

// 商家自行登录的独立浏览器资料。窗口不加载预注入脚本，不开放调试端口或网页 IPC。
export function openPddWindow(id: string, visible = true): SellerWindow {
  if (!isLocal(id)) throw Error('拼多多窗口标识无效');
  const { BrowserWindow, session } = require('electron') as typeof import('electron');
  const profile = session.fromPartition('persist:listing-pdd-' + id.slice(9));
  profile.setPermissionRequestHandler((_web, _permission, respond) => respond(false));
  profile.setPermissionCheckHandler(() => false);
  if (!profile.listenerCount('will-download'))
    profile.on('will-download', (event) => event.preventDefault());
  const window = new BrowserWindow({
    width: 1270,
    height: 860,
    title: '拼多多商家后台',
    show: visible,
    webPreferences: {
      session: profile,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      devTools: false,
      webSecurity: true,
    },
  });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => {
    if (!allowedPddWindowUrl(url)) event.preventDefault();
  });
  contents.on('will-redirect', (event, url, _inPlace, main) => {
    if (main && !allowedPddWindowUrl(url)) event.preventDefault();
  });
  const ready = window.loadURL(home);
  void ready.catch(() => {}); // 错误由对应的连接或核对流程报告
  return {
    ready,
    url: () => contents.getURL(),
    isDestroyed: () => window.isDestroyed() || contents.isDestroyed(),
    show: () => {
      if (!visible) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    },
    close: () => window.close(),
    evaluate: (code) => contents.executeJavaScript(code, false),
  };
}

async function limit<T>(work: Promise<T>, ms: number, reason: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(reason)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

type Verify = Parameters<OrderCollector['verifySession']>[1];
export class LocalPddDirectory {
  private windows = new Map<string, SellerWindow>();
  private pending?: Pending;
  constructor(
    private store: Store,
    private create: (id: string) => SellerWindow,
    private external: Pick<OrderCollector, 'check' | 'verifySession'>,
    private readExternal: () => Promise<OrderShopDirectory>,
  ) {}
  private registered() {
    return this.store
      .all<Shop>('shops')
      .filter(
        (s) =>
          s.platform === 'pdd' &&
          s.loginMode === 'browser' &&
          s.browserProfile?.provider === 'pdd-local' &&
          s.id === s.browserProfile.profileId &&
          isLocal(s.id) &&
          !!s.mallId &&
          !!s.userId &&
          Number.isSafeInteger(s.mallId) &&
          Number.isSafeInteger(s.userId),
      );
  }
  private bound(id: string) {
    const row = this.registered().find((s) => s.id === id);
    if (!row) throw Error('请先在店铺管理核对并绑定拼多多店铺');
    return row;
  }
  async directory(): Promise<OrderShopDirectory> {
    const external = await this.readExternal().catch((): OrderShopDirectory => ({
      status: 'unavailable',
      collectorOffline: true,
      shops: [],
    }));
    const own = this.registered().map<OrderShop>((s) => ({
      id: s.id,
      name: s.name,
      channel: '拼多多 · 本机独立登录',
      platform: 'pdd',
      session: 'saved',
    }));
    const registered = external.shops.filter((s) => !isLocal(s.id));
    return {
      ...external,
      shops: [...registered, ...own],
      canBindLocalPdd: true,
      ...(this.pending ? { pendingPdd: { ...this.pending } } : {}),
    };
  }
  private window(id: string, focus: boolean) {
    if (!isLocal(id)) throw Error('无效的本机店铺');
    let current = this.windows.get(id);
    if (!current || current.isDestroyed()) {
      current = this.create(id);
      this.windows.set(id, current);
    } else if (focus) current.show();
    return current;
  }
  private async evaluate(id: string, code: string, ms: number) {
    const win = this.windows.get(id);
    const valid = () =>
      !!win &&
      this.windows.get(id) === win &&
      !win.isDestroyed() &&
      allowedPddWindowUrl(win.url(), true);
    if (!win || !valid()) throw Error('请在原拼多多窗口完成登录并返回商家后台首页');
    const value = await limit(win.evaluate(code), ms, '拼多多页面响应超时，请核对原窗口');
    if (!valid()) throw Error('原拼多多窗口发生变化，已停止');
    return value;
  }
  async open(name: unknown) {
    if (
      typeof name !== 'string' ||
      name !== name.trim() ||
      !name ||
      name.length > 80 ||
      /[\u0000-\u001f\\/:<>?#]/.test(name)
    )
      throw Error('请输入准确的拼多多店铺名称');
    if (this.pending && this.pending.name !== name)
      throw Error('请先完成或取消正在核对的拼多多店铺');
    const same = this.store
      .all<Shop>('shops')
      .filter((s) => s.platform === 'pdd' && s.name === name);
    const existing = this.registered().find((s) => s.name === name);
    if (same.length && (!existing || same.length !== 1))
      throw Error('该店铺已有其他绑定，请核对原记录');
    const id = existing?.id || this.pending?.id || 'localpdd:' + randomBytes(32).toString('hex');
    this.window(id, true);
    this.pending = { id, name };
    return { id, name };
  }
  async confirm(id: unknown) {
    const pending = this.pending;
    if (!pending || pending.id !== id || !isLocal(id)) throw Error('请重新打开对应的登录窗口');
    const state = (await this.evaluate(id, LOGIN_STATE, 5000)) as Parameters<
      typeof matchesPddLogin
    >[0];
    const anchor = readPddAnchor(state?.anchor);
    if (
      !anchor?.mallId ||
      !anchor.userId ||
      !state?.trusted ||
      !Array.isArray(state.names) ||
      !state.names.every((n) => typeof n === 'string') ||
      !matchesPddLogin({ ...state, anchor }, { name: pending.name, account: '' }) ||
      (anchor.mallName && anchor.mallName !== pending.name)
    )
      throw Error('未能核实店名、店铺编号和操作员编号，请完成官方登录并核对店名');
    if (this.pending !== pending) throw Error('本次登录已取消');
    const all = this.store.all<Shop>('shops').filter((s) => s.platform === 'pdd');
    const previous = all.find((s) => s.id === id);
    if (
      previous &&
      (previous.name !== pending.name ||
        previous.mallId !== anchor.mallId ||
        previous.userId !== anchor.userId ||
        previous.browserProfile?.provider !== 'pdd-local')
    )
      throw Error('原店铺或操作员身份已变化，请切回原账号');
    if (all.some((s) => s.id !== id && (s.mallId === anchor.mallId || s.name === pending.name)))
      throw Error('该拼多多店铺已绑定，请使用原店铺');
    const now = new Date().toISOString();
    if (!previous)
      this.store.saveShop(
        {
          id,
          name: pending.name,
          platform: 'pdd',
          account: '',
          credentialsSaved: false,
          loginMode: 'browser',
          browserProfile: { provider: 'pdd-local', profileId: id },
          updatedAt: now,
          boundAt: now,
          mallId: anchor.mallId,
          userId: anchor.userId,
          loginObservation: { status: 'verified', checkedAt: now },
        },
        '',
      );
    this.pending = undefined;
  }
  async cancel(id: unknown) {
    if (!this.pending || id !== this.pending.id || !isLocal(id))
      throw Error('没有对应的待核对店铺');
    this.pending = undefined;
    if (!this.registered().some((s) => s.id === id)) {
      const win = this.windows.get(id);
      if (win && !win.isDestroyed()) win.close();
      this.windows.delete(id);
    }
  }
  port(id: string): LocalPddPort {
    if (!isLocal(id)) throw Error('拼多多店铺编号不正确');
    return {
      id,
      connect: async () => {
        this.bound(id);
        const win = this.window(id, false);
        await limit(win.ready, 18000, '拼多多窗口打开超时，请核对原窗口').catch(() => {
          if (win.isDestroyed() || !allowedPddWindowUrl(win.url(), true))
            throw Error('请在拼多多官方窗口登录并返回商家后台首页');
        });
        if (win.isDestroyed() || !allowedPddWindowUrl(win.url(), true))
          throw Error('请在拼多多官方窗口登录并返回商家后台首页');
      },
      evaluate: (code, timeout) => {
        this.bound(id);
        return this.evaluate(id, code, timeout);
      },
    };
  }
  async verifySession(id: string, verify: Verify, existing: Shop[] = []): Promise<Shop> {
    if (!isLocal(id)) {
      const verified = await this.external.verifySession(id, verify, existing);
      if (
        verified.platform === 'pdd' &&
        this.registered().some((s) => s.mallId === verified.mallId || s.name === verified.name)
      )
        throw Error('该店已有本机拼多多绑定，请使用原关联');
      return verified;
    }
    const shop = this.bound(id);
    const checked = await verify(structuredClone(shop));
    if (!checked || checked.mallId !== shop.mallId || checked.userId !== shop.userId)
      throw Error('拼多多店铺或操作员身份不一致，未继续');
    await this.check(shop);
    return shop;
  }
  async check(shop: Shop) {
    if (!isLocal(shop.id)) {
      if (shop.browserProfile?.provider === 'pdd-local' || isLocal(shop.browserProfile?.profileId))
        throw Error('店铺来源不一致');
      return this.external.check(shop);
    }
    const current = this.bound(shop.id);
    if (
      shop.platform !== 'pdd' ||
      shop.browserProfile?.provider !== 'pdd-local' ||
      shop.browserProfile.profileId !== shop.id ||
      shop.name !== current.name ||
      shop.mallId !== current.mallId ||
      shop.userId !== current.userId
    )
      throw Error('原拼多多店铺或操作员已变化');
  }
}
