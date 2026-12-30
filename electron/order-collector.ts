import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { OrderShop, OrderShopDirectory, Shop } from '../src/types';
import type { Store } from './store';
import { readOrderShops } from './order-shops';

// 通过看板的系统验证、店铺目录与「打开后台」访问。不会读取或复制店铺登录文件。
class CollectorLocked extends Error {
  constructor(readonly port: number) {
    super('请在商品运营台的店铺管理中解锁指标看板连接');
  }
}
const channels = new Map([
  ['taobao', '千牛'],
  ['tmall', '天猫'],
  ['doudian', '抖店'],
  ['jd', '京东'],
  ['kuaishou', '快手'],
  ['pinduoduo', '拼多多'],
]);
type Service = { port: number; rpc: boolean };
type WindowEntry = {
  shop: OrderShop;
  key: string;
  port: number;
  service: Service;
  sellerId: string;
};
type Verify = (
  shop: Shop,
) => Promise<{ douyinShopId?: string; mallId?: number; userId?: number } | void>;

function directoryRows(raw: unknown, service: Service): WindowEntry[] {
  if (!Array.isArray(raw)) throw Error('订单采集目录格式错误');
  const keys = new Set<string>();
  const ports = new Set<number>();
  const rows: WindowEntry[] = [];
  for (const p of raw) {
    const channel = channels.get(p?.platform);
    const name = typeof p?.shop_name === 'string' ? p.shop_name.trim() : '';
    const key = p?.id;
    const port = p?.cdp_port;
    if (
      !channel ||
      !name ||
      typeof key !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(key) ||
      !Number.isInteger(port) ||
      port < 1024 ||
      port > 65535 ||
      port === service.port ||
      keys.has(key) ||
      ports.has(port)
    )
      throw Error('订单采集的店铺标识或窗口配置不正确');
    keys.add(key);
    ports.add(port);
    if (p.enabled !== true) continue;
    const sellerId = String(p.seller_id ?? '').trim();
    const id =
      'order:' +
      createHash('sha256')
        .update(JSON.stringify([p.platform, name, key, sellerId]))
        .digest('hex');
    const platform =
      p.platform === 'doudian'
        ? 'douyin'
        : p.platform === 'taobao' || p.platform === 'tmall'
          ? 'taobao'
          : p.platform === 'jd'
            ? 'jd'
            : p.platform === 'pinduoduo'
              ? 'pdd'
              : null;
    const shop: OrderShop = { id, name, channel, platform };
    if (platform) shop.session = p.has_session === true ? 'saved' : 'missing';
    rows.push({ shop, key, port, sellerId, service });
  }
  return rows;
}

export class OrderCollector {
  #authorization?: { port: number; token: string };
  constructor(private readonly request: typeof fetch = (...args) => fetch(...args)) {}

  /** 仅在用户主动解锁时调用原生验证。网页不能指定凭证、验证理由或服务地址。 */
  async unlock() {
    try {
      await this.directory();
    } catch (error) {
      if (!(error instanceof CollectorLocked)) throw error;
      const { port } = error;
      const result = await this.json(
        port,
        '/api/metrics-board.rpc',
        {
          method: 'POST',
          path: '/api/lock/unlock',
          body: { reason: '允许商品运营台读取已保存的店铺目录并连接选定商家后台' },
        },
        90000,
      );
      const token = result?.json?.token;
      if (
        result?.status !== 200 ||
        result?.json?.ok !== true ||
        typeof token !== 'string' ||
        !token
      )
        throw Error('指标看板系统验证未完成');
      this.#authorization = { port, token };
      await this.directory();
    }
  }

  private async json(port: number, route: string, body?: unknown, timeout = 1800) {
    const response = await this.request(`http://127.0.0.1:${port}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw Error('本机服务未就绪');
    return response.json();
  }

  private async call(service: Service, key?: string) {
    const path = key ? '/api/open/' + key : '/api/profiles';
    if (!service.rpc) return this.json(service.port, path, key ? {} : undefined);
    const auth = this.#authorization;
    // 与看板官方客户端一致。旧版宿主只转发 method/path/body，因此还要在
    // 本机 RPC 的 JSON 消息内传 _lt。外层 HTTP 地址固定，永不含验证凭证。
    const token = auth?.port === service.port ? auth.token : undefined;
    const result = await this.json(service.port, '/api/metrics-board.rpc', {
      ...(key
        ? { method: 'POST', path, body: token ? { _lt: token } : {} }
        : { method: 'GET', path: token ? path + '?_lt=' + encodeURIComponent(token) : path }),
      ...(token ? { lockToken: token } : {}),
    });
    if (result?.status === 423) {
      if (this.#authorization === auth) this.#authorization = undefined;
      throw new CollectorLocked(service.port);
    }
    if (result?.status !== (key ? 202 : 200)) throw Error('订单采集服务请求失败');
    return result.json;
  }

  private async entries() {
    const override = process.env.SHOP_ORDER_COLLECT_RPC_PORT;
    const services = override
      ? [{ port: Number(override), rpc: true }]
      : [
          { port: 8766, rpc: true },
          { port: 8765, rpc: false },
        ];
    for (const service of services) {
      if (!Number.isInteger(service.port) || service.port < 1024 || service.port > 65535) break;
      const raw = await this.call(service).catch((error) => {
        if (error instanceof CollectorLocked) throw error;
        return undefined;
      });
      if (raw !== undefined) return directoryRows(raw, service);
    }
    throw Error('请在同一台电脑打开订单采集的指标看板网页版，再刷新店铺');
  }

  async directory(): Promise<OrderShopDirectory> {
    const rows = await this.entries();
    return { status: 'ready', shops: rows.map((row) => row.shop) };
  }

  private async resolve(id: string) {
    if (!/^order:[a-f0-9]{64}$/.test(id)) throw Error('店铺标识无效');
    const row = (await this.entries()).find((entry) => entry.shop.id === id);
    if (!row?.shop.session) throw Error('订单采集店铺已变更或停用，请刷新店铺后核对');
    if (row.shop.session !== 'saved') throw Error('请先在订单采集项目登录该店，再刷新店铺');
    return row;
  }

  async check(shop: Shop) {
    const row = await this.resolve(shop.browserProfile?.profileId || '');
    if (row.shop.platform !== shop.platform || row.shop.name !== shop.name)
      throw Error('订单采集店铺与绑定信息不一致，请重新核对');
  }

  /** 只读核对不调用打开后台，浏览器已关闭时由调用方保留待核对状态。 */
  async existingWindow(id: string): Promise<string | undefined> {
    const { port } = await this.resolve(id);
    const result = await this.json(port, '/json/version', undefined, 1200).catch(() => null);
    const ws = String(result?.webSocketDebuggerUrl || '').replace(
      'ws://localhost:',
      'ws://127.0.0.1:',
    );
    const prefix = 'ws://127.0.0.1:' + port + '/devtools/browser/';
    if (ws.startsWith(prefix) && /^[A-Za-z0-9-]{1,128}$/.test(ws.slice(prefix.length))) return ws;
  }

  /** 由原服务在本机恢复指定店铺的浏览器会话。只接受该店已登记端口的浏览器连接。 */
  async open(id: string, connectedWs?: string): Promise<string> {
    const { service, key, port, shop } = await this.resolve(id);
    // 已核验的同一连接仍在登记端口时，无需再次要求看板拉起后台。
    if (connectedWs && connectedWs.startsWith('ws://127.0.0.1:' + port + '/devtools/browser/')) {
      const version = await this.json(port, '/json/version', undefined, 1000).catch(() => null);
      if (
        version?.webSocketDebuggerUrl?.replace('ws://localhost:', 'ws://127.0.0.1:') === connectedWs
      )
        return connectedWs;
    }
    const opened = await this.call(service, key).catch((error) => {
      if (error instanceof CollectorLocked) throw error;
      return null;
    });
    if (!opened?.ok || opened.profile_id !== key || opened.shop !== shop.name)
      throw Error('订单采集未确认目标店铺，请到指标看板检查该店窗口');
    // 打开接口是异步的，等待恢复完成后再新建商品标签页。
    const deadline = Date.now() + 28000;
    const origins =
      shop.platform === 'jd'
        ? ['https://shop.jd.com/', 'https://wares-jdm.jd.com/', 'https://ware-jdm.jd.com/']
        : shop.platform === 'pdd'
          ? ['https://mms.pinduoduo.com/']
          : [
              shop.platform === 'douyin'
                ? 'https://fxg.jinritemai.com/'
                : 'https://myseller.taobao.com/',
            ];
    do {
      const version = await this.json(port, '/json/version', undefined, 1000).catch(() => null);
      if (version) {
        const ws = String(version.webSocketDebuggerUrl ?? '');
        if (
          !new RegExp(
            '^ws://(?:127\\.0\\.0\\.1|localhost):' + port + '/devtools/browser/[A-Za-z0-9-]+$',
          ).test(ws)
        )
          throw Error('采集窗口连接地址与登记信息不一致');
        const pages = await this.json(port, '/json/list', undefined, 1000).catch(() => null);
        if (
          Array.isArray(pages) &&
          pages.some(
            (p) =>
              p?.type === 'page' &&
              typeof p.url === 'string' &&
              origins.some((origin) => p.url.startsWith(origin)),
          )
        )
          return ws.replace('ws://localhost:', 'ws://127.0.0.1:');
      }
      await wait(400);
    } while (Date.now() < deadline);
    throw Error('未看到该店商家后台，请在订单采集项目打开后台并完成登录或验证，再重试');
  }

  /** 只核对采集窗口的身份，不写入店铺。窗口编号、账号、密码都不从前端接收。 */
  async verifySession(id: string, verify: Verify, existing: Shop[] = []): Promise<Shop> {
    const { shop, sellerId } = await this.resolve(id);
    if (existing.some((s) => s.platform === shop.platform && s.name.trim() === shop.name))
      throw Error('商品运营台已有同名店铺，请在店铺管理中核对');
    const candidate: Shop = {
      id: randomUUID(),
      name: shop.name,
      platform: shop.platform!,
      account: '',
      credentialsSaved: false,
      loginMode: 'browser',
      updatedAt: new Date().toISOString(),
      browserProfile: { provider: 'order-collector', profileId: id },
    };
    const verified = await verify(candidate);
    if (candidate.platform === 'pdd') {
      const mall = verified?.mallId,
        user = verified?.userId;
      if (
        !mall ||
        !user ||
        !Number.isSafeInteger(mall) ||
        !Number.isSafeInteger(user) ||
        mall <= 0 ||
        user <= 0 ||
        (sellerId && sellerId !== String(mall))
      )
        throw Error('拼多多店铺或操作员编号缺失，或与采集登记不符，请核对店铺');
      if (existing.some((s) => s.platform === 'pdd' && s.mallId === mall))
        throw Error('该拼多多店铺编号已在商品运营台绑定');
      candidate.mallId = mall;
      candidate.userId = user;
      candidate.boundAt = new Date().toISOString();
    }
    if (candidate.platform === 'douyin') {
      const bound = verified?.douyinShopId?.trim();
      if (!bound || (sellerId && sellerId !== bound))
        throw Error('抖店后台编号缺失或与采集登记不符，请核对店铺');
      if (existing.some((s) => s.platform === 'douyin' && s.douyinShopId === bound))
        throw Error('该抖店编号已在商品运营台绑定');
      candidate.douyinShopId = bound;
      candidate.douyinBoundAt = new Date().toISOString();
    }
    candidate.loginObservation = { status: 'verified', checkedAt: new Date().toISOString() };
    return candidate;
  }

  async bind(store: Store, id: string, verify: Verify): Promise<Shop> {
    const candidate = await this.verifySession(id, verify, store.all<Shop>('shops'));
    store.saveShop(candidate, '');
    return candidate;
  }
}

export const orderCollector = new OrderCollector();

export async function listOrderShops(): Promise<OrderShopDirectory> {
  if (process.platform === 'darwin' || process.env.SHOP_ORDER_COLLECT_RPC_PORT) {
    try {
      return await orderCollector.directory();
    } catch (error) {
      if (error instanceof CollectorLocked)
        return { status: 'unavailable', collectorLocked: true, shops: [] };
      return { ...readOrderShops(), collectorOffline: true };
    }
  }
  return readOrderShops();
}
