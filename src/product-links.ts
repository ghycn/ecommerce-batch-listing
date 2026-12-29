import {
  DOUYIN_TEMPLATE_FORMAT,
  JD_TEMPLATE_FORMAT,
  TAOBAO_TEMPLATE_FORMAT,
  isLinkProduct,
  linkTarget,
  newProduct,
  withSkuOptions,
} from './domain';
import { type PlatformId } from './platforms';
import type { Asset, Product } from './types';

export type SourcePlatform = PlatformId | 'tmall';
export const sourceNames = {
  taobao: '淘宝',
  tmall: '天猫',
  jd: '京东',
  pdd: '拼多多',
  douyin: '抖音',
};
export const sourceKey = (platform: SourcePlatform) => (platform === 'tmall' ? 'taobao' : platform);

export type LinkItem = {
  via?: 'dts' | 'web' | 'extension' | 'file';
  platform: SourcePlatform;
  goodsId: string;
  title: string;
  brand: string;
  attributes?: { name: string; value: string }[];
  price: string;
  variants: {
    options: { name: string; value: string }[];
    price: string;
    image?: Asset;
    sourceId?: string;
  }[];
  main: Asset[];
  detail: Asset[];
  warnings: string[];
};
export type LinkInput = {
  downloadDts?: boolean;
  input: string | import('./link-data').SourceItem;
  matchDownloads: boolean;
  useBrowser: boolean;
};

export function priceSummary(item: LinkItem) {
  const values = item.variants.length ? item.variants.map((v) => v.price) : [item.price];
  const prices = values.map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (!prices.length) return '待补售价';
  const low = Math.min(...prices),
    high = Math.max(...prices),
    missing = values.length - prices.length;
  return '¥' + low + (high > low ? '–' + high : '') + (missing ? ' · 缺 ' + missing + ' 项' : '');
}

type Link = { platform: SourcePlatform; url: string; goodsId: string };
const shortHosts = new Map<string, SourcePlatform>([
  ['u.jd.com', 'jd'],
  ['3.cn', 'jd'],
  ['union-click.jd.com', 'jd'],
  ['m.tb.cn', 'taobao'],
  ['e.tb.cn', 'taobao'],
  ['s.click.taobao.com', 'taobao'],
  ['p.pinduoduo.com', 'pdd'],
  ['p.pinduoduo.cn', 'pdd'],
  ['v.douyin.com', 'douyin'],
  ['haohuo.jinritemai.com', 'douyin'],
  ['douyinec.com', 'douyin'],
]);

export function parseProductLink(input: string): Link {
  const invalid = new Error('请使用拼多多、淘宝/天猫、京东或抖音的商品详情链接');
  if (typeof input !== 'string' || input.length > 4096 || !/^https?:\/\//i.test(input))
    throw invalid;
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    throw invalid;
  }
  if (u.username || u.password || u.port) throw invalid;
  u.protocol = 'https:';
  u.hash = '';
  const h = u.hostname,
    path = u.pathname;
  const link = (platform: SourcePlatform, id: string | null | undefined): Link => {
    if (!id || !/^[1-9]\d{2,24}$/.test(id)) throw invalid;
    return { platform, goodsId: id, url: u.href };
  };
  if (
    ['item.jd.com', 'item.jd.hk', 'item.m.jd.com', 'item.m.jd.hk', 'item.m.jd.com.cn'].includes(h)
  ) {
    const slug = path.match(/^\/product\/([A-Za-z0-9_-]{16,48})\.html$/)?.[1];
    if (slug) return { platform: 'jd', goodsId: slug, url: u.href };
    return link(
      'jd',
      path.match(/^\/(?:product\/|ware\/view\/)?(\d+)\.html?\/?$/i)?.[1] ||
        u.searchParams.get('wareId') ||
        u.searchParams.get('skuId'),
    );
  }
  if (
    [
      'item.taobao.com',
      'detail.tmall.com',
      'detail.m.tmall.com',
      'detail.tmall.hk',
      'h5.m.taobao.com',
      'item.m.taobao.com',
      'main.m.taobao.com',
      'm.tb.cn',
    ].includes(h) &&
    /^\/(?:awp\/core\/detail|item|detail|detail\/index|i\d+)\.html?\/?$/i.test(path)
  ) {
    return link(
      h.includes('tmall.') ? 'tmall' : 'taobao',
      u.searchParams.get('id') || u.searchParams.get('itemId') || path.match(/^\/i(\d+)/)?.[1],
    );
  }
  if (
    [
      'mobile.yangkeduo.com',
      'mobile.pinduoduo.com',
      'm.pinduoduo.com',
      'www.pinduoduo.com',
    ].includes(h) &&
    (path === '/poros/h5' ||
      /^\/(?:goods\d*|goods_detail|goods_share|goods[\/_]\d+)\.html?$/i.test(path))
  ) {
    return link('pdd', u.searchParams.get('goods_id') || path.match(/goods[\/_](\d+)/)?.[1]);
  }
  if (
    [
      'www.douyin.com',
      'douyin.com',
      'haohuo.jinritemai.com',
      'haohuo.snssdk.com',
      'shop.douyin.com',
      'www.douyinmall.com',
    ].includes(h)
  ) {
    const id = path.match(/^\/(?:mall\/)?(?:product|goods|item)\/(\d+)\/?$/)?.[1];
    if (id) return link('douyin', id);
    if (/\/(?:product|goods|item|trade\/detail)(?:[/.]|$)/i.test(path)) {
      return link(
        'douyin',
        u.searchParams.get('product_id') ||
          u.searchParams.get('id') ||
          u.searchParams.get('productId'),
      );
    }
  }
  const platform = shortHosts.get(h);
  if (
    platform &&
    path.length > 1 &&
    (h !== 'haohuo.jinritemai.com' || path.startsWith('/ecommerce/'))
  )
    return { platform, goodsId: '', url: u.href };
  throw invalid;
}

export function resolveProductLink(input: string, landed: string) {
  const origin = parseProductLink(input);
  const result = parseProductLink(landed);
  if (
    !result.goodsId ||
    sourceKey(result.platform) !== sourceKey(origin.platform) ||
    (origin.goodsId && origin.goodsId !== result.goodsId)
  )
    throw Error('跳转后未找到原商品，请复制浏览器中完整的商品链接');
  return result;
}

export function splitProductLinks(text: string) {
  const urls = text.match(/https?:\/\/[^\s<>"'，。；、！【】（）《》「」￥¥]+/gi) || [];
  const links: string[] = [];
  const seen = new Set<string>();
  for (const raw of urls) {
    const url = raw.replace(/[),.;!]+$/, '');
    let key = url;
    try {
      const item = parseProductLink(url);
      key = item.goodsId ? sourceKey(item.platform) + ':' + item.goodsId : item.url;
    } catch {
      /* 无效链接单独显示，其他行照常处理。 */
    }
    if (seen.has(key)) continue;
    seen.add(key);
    links.push(url);
    if (links.length > 50) throw Error('每次最多采集 50 条不同的商品链接，请分批粘贴');
  }
  if (!links.length) throw Error('没有找到商品链接，请粘贴含 http:// 或 https:// 的分享内容');
  return { links, duplicates: urls.length - links.length };
}

const codes = { jd: 'JD', tmall: 'TB', taobao: 'TB', pdd: 'PDD', douyin: 'DY' };
export const DEFAULT_LINK_STOCK = '50';
type ListingDefaults = {
  category?: string;
  originProvince?: string;
  originCity?: string;
  freight?: string;
};

/** 资料库按保存时间倒序传入。只复用目标平台的类目、发货地或运费模板。 */
export function recentLinkDefaults(
  products: readonly Product[],
  target: PlatformId,
): ListingDefaults | undefined {
  const last = products.find(
    (p) =>
      isLinkProduct(p) &&
      linkTarget(p) === target &&
      (p.category.trim() ||
        (target === 'taobao' ? p.taobao?.originProvince && p.taobao.originCity : p.freight.trim())),
  );
  if (!last) return;
  return target === 'taobao'
    ? {
        category: last.category,
        originProvince: last.taobao?.originProvince,
        originCity: last.taobao?.originCity,
      }
    : { category: last.category, freight: last.freight };
}

export function toTargetProduct(
  item: LinkItem,
  target: PlatformId,
  defaults: ListingDefaults & { stock?: string } = {},
): Product {
  const p = newProduct(`${codes[target]}-${codes[item.platform]}-${item.goodsId}`, item.title);
  p.source = `链接采集 · ${sourceNames[item.platform]} ${item.goodsId}`;
  p.templateFormat = {
    taobao: TAOBAO_TEMPLATE_FORMAT,
    pdd: '运营模板 v3',
    douyin: DOUYIN_TEMPLATE_FORMAT,
    jd: JD_TEMPLATE_FORMAT,
  }[target];
  p.brand = item.brand;
  p.category = defaults.category?.trim() || '';
  if (target !== 'taobao') p.freight = defaults.freight?.trim() || '';
  p.attributes = (item.attributes || [])
    .filter(
      (a) => !['品牌', '商品品牌', '授权品牌', '材质', '适用人群', '是否可折叠'].includes(a.name),
    )
    .slice(0, 50)
    .map((a) => ({ ...a, required: false }));
  p.material = item.attributes?.find((a) => a.name === '材质')?.value || '';
  // 不移植来源店铺的库存、类目编号、运费模板、商家编码及销售状态。
  if (target === 'taobao')
    p.taobao = {
      originProvince: defaults.originProvince?.trim() || '',
      originCity: defaults.originCity?.trim() || '',
      deliveryTime: '48小时',
      extractWay: '邮寄',
      freightBearer: '卖家承担',
      shelfTime: '放入仓库',
      auctionPoint: '0.5',
    };
  if (target === 'jd')
    p.jd = { packListing: '商品本体×1', deliveryTime: '48小时', shelfTime: '保存草稿' };
  const variants: LinkItem['variants'] = item.variants.length
    ? item.variants
    : [{ options: [], price: item.price }];
  p.skus = variants.map(({ options, price, image }) =>
    withSkuOptions(
      {
        spec: '',
        single: price,
        group: target === 'taobao' || target === 'jd' ? '' : price,
        stock: defaults.stock?.trim() || DEFAULT_LINK_STOCK,
        ...(image ? { image: image.name } : {}),
      },
      options,
    ),
  );
  for (const [kind, assets] of [
    ['main', item.main],
    ['detail', item.detail],
  ] as const) {
    const max = kind === 'main' ? (target === 'taobao' ? 5 : 10) : target === 'taobao' ? 20 : 50;
    for (const a of assets.slice(0, max)) {
      p.images[a.name] = { ...a };
      p[kind].push(a.name);
    }
  }
  for (const v of variants) if (v.image) p.images[v.image.name] = { ...v.image };
  return p;
}
