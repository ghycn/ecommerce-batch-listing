import path from 'node:path';
import { linkTarget, problems } from '../../src/domain';
import { applyShopListingRule } from '../../src/shop-listing-rule';
import type {
  Asset,
  DraftDelivery,
  OrderShop,
  OrderShopDirectory,
  Product,
  Task,
  WebDraftBatch as Batch,
  WebDraftIssue,
  WebDraftPlan,
} from '../../src/types';
import {
  draftConflict,
  verifyInParallel,
  transferKey,
  resolveDraftDelivery,
} from '../draft-planning';
import { validateLocalImageFiles } from '../importer';
import type { Store } from '../store';
import { validateProduct, assertBatch } from './draft-guards';
import { validateShopProduct } from './shop-product';

export type WorkItem = {
  defaults?: DraftDelivery;
  product: Product;
  selection: Batch['selections'][number];
  entry: OrderShop;
};

type IssueDetails = Pick<WebDraftIssue, 'shopId' | 'shopName' | 'code' | 'productId'>;
type Candidate = { row: WorkItem; base: IssueDetails; keys: string[] };

// 只有资格审查通过的商品才读原图。同款多店只核验一次，共用的文件按内容标识复用。
async function checkImages(candidates: (Candidate | WebDraftIssue)[], directory: string) {
  const assets = new Map<string, Promise<Asset>>();
  const invalid = new Set<string>();
  const products = new Map<string, Product>();
  for (const c of candidates) if ('row' in c) products.set(c.row.product.id, c.row.product);
  await verifyInParallel(
    [...products.values()],
    async (product) => {
      try {
        await validateLocalImageFiles(product, path.join(directory, 'assets'), assets);
      } catch {
        invalid.add(product.id);
      }
    },
    4,
  );
  return invalid;
}

// 预检只读本机目录和商品，不打开商家窗口，既不保存绑定也不创建任务。
export async function planDraftBatch(
  data: Batch,
  store: Pick<Store, 'all'>,
  root: string,
  readDirectory?: () => Promise<OrderShopDirectory>,
) {
  assertBatch(data, true);
  if (!readDirectory) throw Error('无法读取已登录的店铺目录');
  const directory = await readDirectory();
  const locked =
    directory.status !== 'ready' || directory.collectorOffline || directory.collectorLocked;
  const available = locked
    ? directory.shops.filter((s) => s.platform === 'pdd' && s.id.startsWith('localpdd:'))
    : directory.shops;
  const entries = new Map(available.map((s) => [s.id, s]));
  if (locked && !data.selections.some((s) => entries.has(s.shopId)))
    throw Error('请先在店铺管理解锁指标看板连接');
  const catalog = new Map(store.all<Product>('products').map((p) => [p.id, p]));
  const byShop = new Map<string, Task[]>();
  for (const task of store.all<Task>('tasks')) {
    if (!entries.has(task.shopId)) continue;
    if (!byShop.has(task.shopId)) byShop.set(task.shopId, []);
    byShop.get(task.shopId)!.push(task);
  }
  const items: WorkItem[] = [];
  const issues: WebDraftIssue[] = [];
  const targets = new Set(
    data.products.flatMap((ref) => {
      const p = catalog.get(ref.id);
      return p ? [linkTarget(p)] : [];
    }),
  );
  const mixed = targets.size > 1;
  if (mixed) {
    for (const ref of data.products) {
      const p = catalog.get(ref.id);
      if (p && !data.selections.some((s) => entries.get(s.shopId)?.platform === linkTarget(p))) {
        const name = { taobao: '千牛', jd: '京麦', pdd: '拼多多', douyin: '抖店' }[linkTarget(p)];
        issues.push({
          kind: 'unselected',
          productId: p.id,
          shopId: '',
          shopName: name,
          code: p.code,
          reason: '本次未选择' + name + '店铺，保留商品资料',
        });
      }
    }
  }
  const combinations = data.selections.reduce((total, s) => {
    const target = entries.get(s.shopId)?.platform;
    return (
      total +
      data.products.filter((ref) => {
        const product = catalog.get(ref.id);
        return !mixed || !target || !product || linkTarget(product) === target;
      }).length
    );
  }, issues.length);
  if (combinations > 200) throw Error('每批最多 200 项，请减少商品或店铺数量');

  const candidates: (Candidate | WebDraftIssue)[] = [];
  for (const selection of data.selections) {
    const entry = entries.get(selection.shopId);
    const history = byShop.get(selection.shopId) ?? [];
    for (const ref of data.products) {
      const product = catalog.get(ref.id);
      if (mixed && product && entry?.platform && linkTarget(product) !== entry.platform) continue;
      const base = {
        shopId: selection.shopId,
        shopName: entry?.name || '原店铺',
        productId: ref.id,
        code: product?.code || '原商品',
      };
      if (!entry?.platform || entry.session !== 'saved') {
        candidates.push({
          ...base,
          kind: 'session',
          reason: '店铺未启用或登录已失效，请在指标看板核对',
        });
        continue;
      }
      if (!product || product.savedAt !== ref.savedAt) {
        candidates.push({ ...base, kind: 'blocked', reason: '资料已更新或移除，请刷新后重新选择' });
        continue;
      }
      try {
        validateProduct(product, { id: entry.id, platform: entry.platform });
        const resolved = resolveDraftDelivery(product, entry, history);
        const { product: snapshot } = applyShopListingRule(
          resolved.product,
          {
            id: entry.id,
            name: entry.name,
            listingRule: selection.listingRule ?? undefined,
          },
          entry.platform,
        );
        const errors = problems(snapshot, entry.platform, true);
        if (errors.length) throw Error(errors.slice(0, 3).join('、'));
        const conflict = draftConflict(history, entry.id, snapshot);
        if (conflict) {
          candidates.push({ ...base, ...conflict });
          continue;
        }
        validateShopProduct(snapshot, entry, root);
        const keys = [transferKey(snapshot), snapshot.outerId || snapshot.code]
          .filter(Boolean)
          .map((k) => entry.id + '|' + k);

        candidates.push({
          base,
          keys,
          row: { product: resolved.product, selection, entry, defaults: resolved.defaults },
        });
      } catch (error) {
        candidates.push({
          ...base,
          kind: 'blocked',
          reason: (error as Error).message.slice(0, 240),
        });
      }
    }
  }
  const invalid = await checkImages(candidates, root);
  const allocated = new Set<string>();
  // 先排除损坏素材，再按用户选择顺序去重，避免第一份坏图占用同款名额。
  for (const candidate of candidates) {
    if ('kind' in candidate) {
      issues.push(candidate);
      continue;
    }
    const { base, row, keys } = candidate;
    if (invalid.has(row.product.id)) {
      issues.push({
        ...base,
        kind: 'blocked',
        reason: '本机图片缺失、格式不符或已变化，请重新导入原图',
      });
      continue;
    }
    if (keys.some((k) => allocated.has(k))) {
      issues.push({
        ...base,
        kind: 'duplicate',
        reason: '本批同店已包含该来源商品或商家编码，已跳过重复项',
      });
      continue;
    }
    keys.forEach((k) => allocated.add(k));

    items.push(row);
  }
  if (items.length + issues.length > 200) throw Error('每批最多 200 项，请减少商品或店铺数量');
  const defaults = items.flatMap((row) => (row.defaults ? [row.defaults] : []));
  const plan: WebDraftPlan = {
    total: items.length + issues.length,
    ready: items.length,
    issues,
    ...(defaults.length ? { defaults } : {}),
  };
  return { plan, items };
}
