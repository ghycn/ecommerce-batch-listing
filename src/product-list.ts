import { linkTarget, problems } from './domain';
import { normalizePlatform, platformMeta, type PlatformId } from './platforms';
import type { Product, Shop, Task } from './types';

const pageSize = 40;

// 商品版本或绑定店铺变更时才需要重算规格、图片、价格。筛选和勾选只读本次结果。
export function indexProducts(products: Product[], webDraftOnly = false, shops: Shop[] = []) {
  const byId = new Map(shops.map((shop) => [shop.id, shop]));
  const byName = new Map<string, Shop>();
  for (const shop of shops) {
    const name = shop.name.trim();
    if (name && !byName.has(name)) byName.set(name, shop);
  }
  const details = new Map(
    products.map((product) => {
      const shop =
        (product.shopId ? byId.get(product.shopId) : undefined) ??
        byName.get(product.expectedShop?.trim());
      const target = shop ? normalizePlatform(shop.platform) : linkTarget(product);
      const issues = problems(product, target, webDraftOnly, true);
      return [
        product.id,
        {
          product,
          target,
          issues,
          enabled: platformMeta(target).enabled,
          search: (product.title + ' ' + product.code).toLowerCase(),
        },
      ];
    }),
  );
  const entries = [...details.values()];
  const complete = entries.filter((row) => !row.issues.length);
  const readyIds = new Set(complete.filter((row) => row.enabled).map((row) => row.product.id));
  return { entries, details, readyIds, readyCount: complete.length };
}

export function listProducts(
  { entries, readyIds, readyCount }: ReturnType<typeof indexProducts>,
  search: string,
  filter: string,
  page: number,
  selected: ReadonlySet<string>,
) {
  const query = search.trim().toLowerCase();
  const visible: Product[] = [];
  const chosen: Product[] = [];
  for (const row of entries) {
    const { product } = row;
    if (
      row.search.includes(query) &&
      (filter === 'all' || (row.issues.length ? 'incomplete' : 'ready') === filter)
    )
      visible.push(product);
    // 选择跨页保留，失效或平台尚未开放的资料不随全选进入发品。
    if (selected.has(product.id) && readyIds.has(product.id)) chosen.push(product);
  }
  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
  const currentPage = Math.max(0, Math.min(page, pageCount - 1));
  const rows = visible.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  return {
    readyCount,
    visible,
    pageCount,
    currentPage,
    rows,
    chosen,
    readyRows: rows.filter((p) => readyIds.has(p.id)),
  };
}

export function productList(
  products: Product[],
  search: string,
  filter: string,
  page: number,
  selected: ReadonlySet<string>,
  webDraftOnly = false,
) {
  return listProducts(indexProducts(products, webDraftOnly), search, filter, page, selected);
}

// 兼容旧记录的商品编码和重新导入的本机编号，切换平台后不显示其他平台的任务。
export function latestProductTasks(tasks: Task[]) {
  type Entry = { time: number; task: Task };
  const byId = new Map<string, Entry>(),
    byCode = new Map<string, Entry>();
  function track(index: Map<string, Entry>, key: string, entry: Entry) {
    if (key && (index.get(key)?.time ?? -Infinity) < entry.time) index.set(key, entry);
  }
  for (const task of tasks) {
    if (task.clearedAt || !task.shopName) continue;
    const platform =
      task.platform ?? (task.productSnapshot ? linkTarget(task.productSnapshot) : undefined);
    if (!platform) continue;
    const entry = { time: Date.parse(task.time) || 0, task };
    if (task.productSnapshot?.id) track(byId, platform + ':' + task.productSnapshot.id, entry);
    if (task.code) track(byCode, platform + ':' + task.code, entry);
  }
  return (product: Product, platform: PlatformId) => {
    const a = byId.get(platform + ':' + product.id);
    const b = byCode.get(platform + ':' + product.code);
    return (!b || (a && a.time >= b.time) ? a : b)?.task;
  };
}
