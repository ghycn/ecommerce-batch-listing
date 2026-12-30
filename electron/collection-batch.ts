import path from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { usesBrowserLogin } from '../src/domain';
import { normalizePlatform, requireEnabledPlatform, type PlatformId } from '../src/platforms';
import type {
  CollectionBatchState,
  CollectionBatchShop,
  CollectionBatchExport,
  CollectionState,
  Shop,
} from '../src/types';
import { withBridgeGate } from './browser-bridge';
import { channelKeyForShop, clampMaxConcurrentShops } from './task-runner';

type Worker = {
  list(shop: Shop): Promise<CollectionState>;
  export(ids: string[], destination: string): Promise<CollectionState>;
  cancel(): void;
  disconnect(): void;
};
type Row = {
  shop: Shop;
  key: string;
  worker: Worker;
  state: CollectionBatchShop;
  pending?: AbortController;
  running: boolean;
};
type Job = { row: Row; work: () => Promise<CollectionState> };
type Listen = (state: CollectionState) => void;

export function checkCollectionShop(shop: Shop | undefined) {
  if (!shop) throw Error('未找到店铺，请重新选择');
  requireEnabledPlatform(shop.platform);
  if (!shop.credentialsSaved && shop.platform !== 'douyin' && !usesBrowserLogin(shop))
    throw Error('请先在店铺管理核对「' + shop.name + '」的登录方式和凭据');
  return shop;
}
export function sameCollectionShop(current: Shop | undefined, shop: Shop) {
  return (
    !!current &&
    current.id === shop.id &&
    current.updatedAt === shop.updatedAt &&
    current.name === shop.name &&
    current.account === shop.account &&
    current.douyinShopId === shop.douyinShopId &&
    current.loginMode === shop.loginMode &&
    normalizePlatform(current.platform) === normalizePlatform(shop.platform) &&
    current.browserProfile?.apiUrl === shop.browserProfile?.apiUrl &&
    channelKeyForShop(current) === channelKeyForShop(shop)
  );
}

// 每个店铺独立保留采集器、商品列表和停止信号。共享扩展或同一窗口的店铺只会串行运行。
export class CollectionBatch {
  private rows = new Map<string, Row>();
  private id = '';
  private revision = 0;
  private active = false;
  private choosing = false;
  private folder?: string;
  constructor(
    private find: (id: string) => Shop | undefined,
    private create: (platform: PlatformId, emit: Listen) => Worker,
    private concurrency: () => number,
    private changed: (state: CollectionBatchState) => void,
  ) {}
  get busy() {
    return this.active || this.choosing;
  }
  get directory() {
    return this.folder;
  }
  state(): CollectionBatchState {
    return {
      batchId: this.id,
      revision: this.revision,
      limit: clampMaxConcurrentShops(this.concurrency()),
      active: this.active,
      hasFolder: !!this.folder,
      // 进度消息只发各店计数。完成后再传列表，避免逐件重复序列化所有店铺商品。
      shops: [...this.rows.values()].map(({ state }) => ({
        ...state,
        goods: this.active ? undefined : state.goods,
      })),
    };
  }
  private emit() {
    this.revision++;
    this.changed(this.state());
  }
  private assertCurrent(row: Row) {
    if (!sameCollectionShop(this.find(row.shop.id), row.shop))
      throw Error('来源店铺或窗口已变化，请重新读取在售列表');
  }
  private entry(shop: Shop): Row {
    const platform = normalizePlatform(shop.platform);
    const state: CollectionBatchShop = {
      shopId: shop.id,
      shopName: shop.name,
      platform,
      status: 'idle',
      message: '',
      count: 0,
      completed: 0,
      total: 0,
      completeList: false,
      goods: [],
    };
    const worker = this.create(platform, (next) => {
      if (
        !row.running ||
        row.pending?.signal.aborted ||
        next.shopId !== shop.id ||
        this.rows.get(shop.id) !== row
      )
        return;
      Object.assign(state, {
        message: next.message,
        total: next.total,
        completed: next.completed,
        count: next.goods.length,
      });
      this.emit();
    });
    const row: Row = { worker, shop, key: channelKeyForShop(shop), running: false, state };
    return row;
  }
  async list(ids: string[]) {
    if (this.busy) throw Error('请等待本批采集结束');
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.some((id) => typeof id !== 'string' || !id) ||
      new Set(ids).size !== ids.length
    )
      throw Error('请选择有效的来源店铺');
    const shops = ids.map((id) => structuredClone(checkCollectionShop(this.find(id))));
    const rows = shops.map((shop) => this.entry(shop));
    this.rows = new Map(rows.map((row) => [row.shop.id, row]));
    this.id = randomUUID();
    this.folder = undefined;
    await this.run(
      rows.map((row) => ({ row, work: () => row.worker.list(row.shop) })),
      true,
    );
  }
  private selections(value: CollectionBatchExport) {
    if (
      !value ||
      value.batchId !== this.id ||
      !this.id ||
      !Array.isArray(value.selections) ||
      !value.selections.length ||
      Object.keys(value).some((key) => key !== 'batchId' && key !== 'selections')
    )
      throw Error('在售列表已变化，请重新选择商品');
    const chosen = new Set<string>();
    return value.selections.map((item) => {
      const row = this.rows.get(item?.shopId);
      if (
        !row ||
        chosen.has(item.shopId) ||
        Object.keys(item).some((k) => k !== 'shopId' && k !== 'ids')
      )
        throw Error('来源店铺无效');
      this.assertCurrent(row);
      chosen.add(item.shopId);
      const { ids } = item;
      const goods = new Set(row.state.goods?.map((g) => g.goodsId));
      if (
        !Array.isArray(ids) ||
        ids.length < 1 ||
        ids.length > 50 ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => typeof id !== 'string' || !id || !goods.has(id))
      )
        throw Error('每店请选择当前列表中的 1 至 50 件商品');
      return { row, ids: [...ids] };
    });
  }
  async export(value: CollectionBatchExport, chooseFolder: () => Promise<string | undefined>) {
    if (this.busy) throw Error('请等待本批采集结束');
    const selected = this.selections(value);
    this.choosing = true;
    try {
      const parent = await chooseFolder();
      if (!parent) return;
      for (const { row } of selected) this.assertCurrent(row);
      // 每次导出创建独立子目录。文件路径完全由主进程构造，序号区分同名店铺。
      const folder = await mkdtemp(
        path.join(parent, '店铺采集-' + new Date().toISOString().slice(0, 10) + '-'),
      );
      this.folder = folder;
      await this.run(
        selected.map(({ row, ids }, index) => {
          const name = row.shop.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').slice(0, 40);
          const target = path.join(
            folder,
            String(index + 1).padStart(2, '0') + '-' + name + (ids.length > 1 ? '.zip' : '.xlsx'),
          );
          return { row, work: () => row.worker.export(ids, target) };
        }),
        false,
      );
    } finally {
      this.choosing = false;
    }
  }
  cancel(shopId?: string) {
    if (shopId !== undefined && (typeof shopId !== 'string' || !this.rows.has(shopId)))
      throw Error('请选择本批次中的店铺');
    for (const row of this.rows.values()) {
      if (
        (shopId !== undefined && shopId !== row.shop.id) ||
        !row.pending ||
        row.pending.signal.aborted
      )
        continue;
      row.pending.abort();
      row.state.status = row.running ? 'stopping' : 'cancelled';
      row.state.message = row.running ? '正在停止' : '已从队列移除';
      if (row.running) row.worker.cancel();
    }
    if (this.active) this.emit();
  }
  private async run(jobs: Job[], listing: boolean) {
    this.active = true;
    const occupied = new Set<string>();
    const limit = clampMaxConcurrentShops(this.concurrency());
    for (const { row } of jobs) {
      row.pending = new AbortController();
      Object.assign(row.state, {
        status: 'queued',
        completed: 0,
        total: 0,
        message: '等待可用窗口',
      });
    }
    this.emit();
    const next = async () => {
      while (jobs.length) {
        const i = jobs.findIndex(({ row }) => !occupied.has(row.key));
        if (i < 0) return;
        const [{ row, work }] = jobs.splice(i, 1);
        const token = row.pending!;
        if (token.signal.aborted) {
          row.pending = undefined;
          continue;
        }
        occupied.add(row.key);
        row.running = true;
        row.state.status = listing ? 'listing' : 'exporting';
        row.state.message = listing ? '正在读取在售列表' : '正在采集所选商品';
        this.emit();
        try {
          this.assertCurrent(row);
          const result = await withBridgeGate(() => token.signal.throwIfAborted(), work);
          token.signal.throwIfAborted();
          this.assertCurrent(row);
          if (result.shopId !== row.shop.id) throw Error('采集返回的来源店铺不一致');
          if (listing && new Set(result.goods.map((g) => g.goodsId)).size !== result.goods.length)
            throw Error('在售商品编号重复，请核对后台列表');
          Object.assign(row.state, {
            status: result.status,
            message: result.message,
            total: result.total,
            completed: result.completed,
            completeList: result.completeList,
            goods: result.goods.map(({ goodsId, title, price, status, message }) => ({
              goodsId,
              title,
              price,
              status,
              message,
            })),
          });
        } catch (error) {
          row.state.status = token.signal.aborted ? 'cancelled' : 'error';
          row.state.message = token.signal.aborted
            ? '本店已停止'
            : (error as Error)?.message || '采集失败，请重试';
        } finally {
          token.abort();
          row.running = false;
          row.pending = undefined;
          row.state.count = row.state.goods?.length || 0;
          occupied.delete(row.key);
          row.worker.disconnect();
          this.emit();
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, next));
    } finally {
      this.active = false;
      this.emit();
    }
  }
}
