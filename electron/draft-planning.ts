import { createHash } from 'node:crypto';
import type { DraftDelivery, PlatformId, Product, Task, WebDraftIssue } from '../src/types';

type Conflict = Pick<WebDraftIssue, 'kind' | 'reason' | 'taskId'>;

// 只比较会带入商家表单的内容。导入时间、图片文件名、本机路径和临时链接均会变化。
function fingerprint(p: Product) {
  const { savedAt, source, id, shopId, expectedShop, collectionSource, images, ...rest } = p;
  const asset = (name: string) => images?.[name]?.id || name;
  const number = (s: unknown) =>
    typeof s === 'string' && /^\d+(?:\.\d+)?$/.test(s) ? String(Number(s)) : s;
  const content = {
    ...rest,
    ...Object.fromEntries(
      (['main', 'detail', 'whiteBg', 'threeToFour', 'usp'] as const).map((k) => [
        k,
        (p[k] || []).map(asset),
      ]),
    ),
    skus: (p.skus || []).map((s) => ({
      ...s,
      image: s.image ? asset(s.image) : '',
      stock: number(s.stock),
      single: number(s.single),
      group: number(s.group),
    })),
  };
  const stable = JSON.stringify(content, (_key, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value))
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((k) => [k, value[k]]),
      );
    return value;
  });
  return createHash('sha256').update(stable).digest('hex');
}

export function draftConflict(
  history: Task[],
  shopId: string,
  p: Product,
  warehouse = false,
  excludeId?: string,
): Conflict | undefined {
  const removed = new Set(
    history
      .filter(
        (t) =>
          t.shopId === shopId &&
          t.webDraftOnly &&
          t.platform === 'taobao' &&
          t.draftCleanup?.state === 'removed',
      )
      .map((t) => t.draftCleanup!.id),
  );
  const source = transferKey(p);
  const candidates = history.filter(
    (t) =>
      t.shopId === shopId &&
      !(t.platform === 'taobao' && t.webDraftOnly && t.goodsId && removed.has(t.goodsId)) &&
      t.id !== excludeId &&
      (t.code === p.code ||
        t.productSnapshot?.id === p.id ||
        (source && source === transferKey(t.productSnapshot)) ||
        (p.outerId && p.outerId === (t.productSnapshot?.outerId || t.code))),
  );
  const uncertain = candidates.find(
    (t) =>
      t.status === 'uncertain' ||
      (t.saveAttemptedAt &&
        (t.status !== 'succeeded' ||
          (t.platform === 'taobao' && t.webDraftOnly && !t.goodsId && !t.result?.goodsId))),
  );
  if (uncertain)
    return {
      kind: 'verify',
      taskId: uncertain.id,
      reason: '已有保存动作待核对，禁止重复创建，请先核对原记录',
    };
  // 分配编号和腾位都发生在保存之前。归档只影响显示，不能撤销已经发出的请求。
  const room = candidates.find(
    (t) =>
      t.platform === 'taobao' &&
      (t.draftCleanup?.state === 'pending' || t.draftCleanup?.state === 'uncertain'),
  );
  if (room)
    return {
      kind: 'verify',
      taskId: room.id,
      reason: '原任务已发出腾位请求，请先核对原记录，避免再次清理草稿',
    };
  const allocation = candidates.find(
    (t) =>
      t.platform === 'pdd' &&
      t.status !== 'succeeded' &&
      t.apiDraft?.createAttemptedAt &&
      (!t.goodsId || !t.apiDraft.commitId),
  );
  if (allocation)
    return {
      kind: 'verify',
      taskId: allocation.id,
      reason: '拼多多已申请草稿编号，结果待核对，不会再次申请',
    };
  const pending = candidates.find(
    (t) =>
      (!t.clearedAt ||
        (t.platform === 'pdd' && t.apiDraft?.createAttemptedAt) ||
        (t.platform === 'taobao' && t.draftCleanup?.state === 'removed')) &&
      (t.status === 'running' ||
        t.agentDiagnosis?.status === 'running' ||
        t.status === 'prepared' ||
        t.status === 'awaiting_user' ||
        t.status === 'failed'),
  );
  if (pending)
    return {
      kind: 'resume',
      taskId: pending.id,
      reason: '已有未完成任务，请从原记录继续，避免重复创建',
    };
  const saved = candidates.filter(
    (t) => t.status === 'succeeded' && (!warehouse || !t.webDraftOnly),
  );
  if (!saved.length) return;
  const digest = fingerprint(p);
  const same = saved.find(
    (t) =>
      (source && transferKey(t.productSnapshot) === source) ||
      (t.code === p.code &&
        (t.productSnapshot?.savedAt === p.savedAt ||
          (t.productSnapshot && fingerprint(t.productSnapshot) === digest))),
  );
  if (same)
    return {
      kind: 'duplicate',
      taskId: same.id,
      reason:
        (source && source === transferKey(same.productSnapshot)
          ? '同店已有该来源商品的草稿'
          : '同店已有相同的商品资料') +
        (same.goodsId ? '（编号 ' + same.goodsId + '）' : '') +
        '，已拦截重复创建',
    };
}

// 核对店铺只读且有独立浏览器。控制总并发，返回顺序由调用方维持。
export async function verifyInParallel<T>(items: T[], work: (item: T) => Promise<void>, limit = 3) {
  let index = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (index < items.length) await work(items[index++]);
    }),
  );
}

export function transferKey(p?: Product) {
  if (!p?.transfer) return '';
  const { source, sourceId } = p.transfer;
  if (!sourceId) return '';
  return (source === 'tmall' ? 'taobao' : source) + ':' + sourceId;
}

// 只从当前店铺有草稿编号、回执和物流字段核对结果的任务取值。不将默认值写回共享资料。
export function resolveDraftDelivery(
  product: Product,
  shop: { id: string; name: string; platform?: PlatformId | null },
  history: Task[],
): { product: Product; defaults?: DraftDelivery } {
  if (!product.transfer || !shop.platform || shop.platform === 'jd') return { product };
  const tb = shop.platform === 'taobao';
  const settings = product.taobao;
  const origin =
    tb &&
    settings?.extractWay === '邮寄' &&
    !settings.originProvince?.trim() &&
    !settings.originCity?.trim();
  const freight =
    !product.freight?.trim() &&
    (!tb || (settings?.extractWay === '邮寄' && settings.freightBearer === '卖家承担'));
  if (!origin && !freight) return { product };
  const origins = new Map<string, { originProvince: string; originCity: string }>();
  const templates = new Set<string>();
  const removed = new Set(
    history
      .filter(
        (t) =>
          t.shopId === shop.id && t.platform === 'taobao' && t.draftCleanup?.state === 'removed',
      )
      .map((t) => t.draftCleanup!.id),
  );
  for (const t of history) {
    const receipt = t.result,
      prior = t.productSnapshot;
    if (
      t.clearedAt ||
      t.shopId !== shop.id ||
      t.shopName !== shop.name ||
      t.platform !== shop.platform ||
      !t.webDraftOnly ||
      t.webWarehouseOnly ||
      t.status !== 'succeeded' ||
      !t.goodsId ||
      removed.has(t.goodsId) ||
      !receipt ||
      receipt.goodsId !== t.goodsId ||
      receipt.shopName !== shop.name ||
      receipt.title !== prior?.title ||
      !Number.isFinite(Date.parse(receipt.verifiedAt))
    )
      continue;
    const passed = (key: string) =>
      t.backendChecks?.some((v) => v.key === key && v.status === 'passed');
    const former = prior.taobao;
    if (origin && former?.extractWay === '邮寄' && passed('shipping')) {
      const province = former.originProvince?.trim(),
        city = former.originCity?.trim();
      if (province && city)
        origins.set(province + ' / ' + city, { originProvince: province, originCity: city });
    }
    const value = prior.freight?.trim();
    if (!freight || !value || !passed(shop.platform === 'douyin' ? 'freight_id' : 'freight'))
      continue;
    const sameCategory = product.category?.trim()
      ? prior.category === product.category
      : !!product.transfer.category &&
        prior.transfer?.source === product.transfer.source &&
        prior.transfer.category === product.transfer.category;
    if (tb && (former?.extractWay !== '邮寄' || former.freightBearer !== settings?.freightBearer))
      continue;
    if (sameCategory || (tb && value === '系统模板-商家默认模板')) templates.add(value);
  }
  const [where] = origins.keys(),
    [name] = templates;
  const defaults: DraftDelivery = {
    shopId: shop.id,
    shopName: shop.name,
    productId: product.id,
    code: product.code,
  };
  if (origins.size === 1) defaults.origin = where;
  if (templates.size === 1) defaults.freight = name;
  if (!defaults.origin && !defaults.freight) return { product };
  return {
    product: {
      ...product,
      ...(defaults.origin ? { taobao: { ...settings!, ...origins.get(where) } } : {}),
      ...(defaults.freight ? { freight: defaults.freight } : {}),
    },
    defaults,
  };
}
