import { parseProductLink, sourceKey } from '../../src/product-links';
import { publicImageUrl, readProductPage } from '../../src/link-page';
import { cardData, categoryOf, boundProduct } from './product.mjs';

export function site(host) {
  if (/(^|\.)jd\.(com|hk)$|^item\.m\.jd\.com\.cn$/.test(host)) return 'jd';
  if (/(^|\.)(yangkeduo|pinduoduo)\.com$/.test(host)) return 'pdd';
  if (/(^|\.)(douyin|douyinmall|jinritemai|snssdk)\.com$/.test(host)) return 'douyin';
  if (/(^|\.)tmall\.(com|hk)$/.test(host)) return 'tmall';
  if (/(^|\.)taobao\.com$/.test(host)) return 'taobao';
}

export function detailLink(raw) {
  try {
    const link = parseProductLink(raw);
    if (!link.goodsId) return;
    const u = new URL(link.url);
    const keys = {
      jd: ['skuId', 'wareId'],
      pdd: ['goods_id'],
      douyin: ['product_id', 'productId', 'id'],
      taobao: ['id', 'itemId'],
      tmall: ['id', 'itemId'],
    };
    const clean = new URL(u.origin + u.pathname);
    for (const key of keys[link.platform])
      if (u.searchParams.get(key) === link.goodsId) clean.searchParams.set(key, link.goodsId);
    const url = clean.href;
    if (parseProductLink(url).goodsId !== link.goodsId) return;
    return { id: link.goodsId, link: url, platform: link.platform };
  } catch {
    return;
  }
}

export function allowedDetail(sender, target, id) {
  try {
    const u = new URL(sender);
    const valid = detailLink(target);
    if (
      !valid ||
      valid.id !== id ||
      u.protocol !== 'https:' ||
      sourceKey(valid.platform) !== sourceKey(site(u.hostname))
    )
      return;
    return valid.link;
  } catch {
    return;
  }
}

const ids = { jd: '[data-sku],[data-sku-id]', pdd: '[data-goods-id]', douyin: '[data-product-id]' };
export function targets(platform) {
  if (platform === 'taobao') return 'a[href*="item.htm"],a[href*="click.simba.taobao.com"]';
  if (platform === 'tmall') return 'a[href*="item.htm"]';
  return (
    'a[href*="item.jd."],a[href*="goods"],a[href*="product"],a[href*="jinritemai"],a[href*="trade/detail"],a[href*="/mall/item/"],' +
    ids[platform]
  );
}
function fromId(platform, node) {
  const d = node.dataset;
  const id = platform === 'jd' ? d.sku || d.skuId : platform === 'pdd' ? d.goodsId : d.productId;
  if (!/^[1-9]\d{4,24}$/.test(id || '')) return;
  return detailLink(
    {
      jd: 'https://item.jd.com/' + id + '.html',
      pdd: 'https://mobile.yangkeduo.com/goods.html?goods_id=' + id,
      douyin: 'https://haohuo.jinritemai.com/ecommerce/trade/detail/index.html?id=' + id,
    }[platform],
  );
}
const txt = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 200) : '');
function media(platform, el) {
  return (
    ['data-origin', 'data-src', 'data-lazy-img', 'data-lazy-src', 'data-original', 'src']
      .map((key) => publicImageUrl(platform, el?.getAttribute(key)))
      .find(Boolean) || ''
  );
}
function label(element, selectors) {
  const node = element.querySelector(selectors);
  return txt(node?.getAttribute('title') || node?.innerText || node?.textContent);
}
export function listingItem(a, platform) {
  if (platform === 'taobao' || platform === 'tmall') {
    const row = cardData(a);
    if (!row) return;
    return { ...row, platform: row.tmall ? 'tmall' : 'taobao' };
  }
  if (!platform || !a.querySelector('img') || a.closest('[data-goods-export-ui]')) return;
  if (a.matches('a') && a.parentElement?.closest(ids[platform])) return;
  const anchor = a.matches('a')
    ? a
    : a.querySelector(
        'a[href*="item.jd."],a[href*="goods"],a[href*="product"],a[href*="jinritemai"]',
      );
  const target = detailLink(anchor?.href) || fromId(platform, a);
  if (!target || target.platform !== platform) return;
  const region =
    a.closest(
      '.gl-item,[class*="goods-card"],[class*="goodsItem"],[class*="productCard"],[class*="product-card"]',
    ) || a;
  const img = region.querySelector('img');
  const title =
    label(
      region,
      '.p-name em,.p-name,[class*="title" i],[class*="goodsName"],[class*="productName"]',
    ) ||
    txt(img?.alt || anchor?.title) ||
    txt(region.innerText?.split('\n').find((s) => s.length > 5 && !/^[￥¥]/.test(s)));
  if (!title) return;
  const priceText =
    label(region, '.p-price,[class*="price" i]') ||
    region.innerText?.match(/[￥¥]\s*[\d,.]+/)?.[0] ||
    '';
  const price = priceText.replace(/[,\s]/g, '').match(/\d{1,8}(?:\.\d{1,2})?/)?.[0] || '';
  const picture = media(platform, img);
  const cat = region.dataset.categoryId || region.dataset.catId || region.dataset.cateId || '';
  return {
    ...target,
    title,
    price,
    main: picture ? [picture] : [],
    detail: [],
    variants: [],
    attributes: [],
    categoryId: /^\d+$/.test(cat) ? cat : '',
    category: txt(region.dataset.categoryName),
    categoryIds: [],
  };
}
export function pageCategory(doc, platform, id) {
  if (platform === 'tmall' || platform === 'taobao') return categoryOf(doc, id);
  const clean = (v) => (/^(首页|京东首页|拼多多|抖音商城|淘宝|天猫|[>\s]+)$/.test(v) ? '' : txt(v));
  const crumb = doc.querySelector(
    '.crumb-wrap .crumb,.breadcrumb,[class*="breadcrumb" i],[itemtype*="BreadcrumbList"]',
  );
  const parts = crumb
    ? [...crumb.querySelectorAll('a')]
        .filter((a) => platform !== 'jd' || /list\.jd\.|category|cat=/.test(a.href))
        .map((a) => clean(a.innerText))
        .filter(Boolean)
    : [];
  const category =
    parts.join(' > ') ||
    clean(
      doc.querySelector('meta[property="product:category"],meta[itemprop="category"]')?.content,
    ) ||
    '';
  const cid =
    doc.querySelector('meta[itemprop="categoryID"],meta[name="categoryId"]')?.content || '';
  const path =
    platform === 'jd'
      ? [...(crumb?.querySelectorAll('a[href*="cat="]') || [])]
          .map((a) => new URL(a.href).searchParams.get('cat'))
          .filter(Boolean)
          .at(-1)
          ?.split(',') || []
      : [];
  const categoryIds = path.every((x) => /^\d+$/.test(x)) ? path : [];
  return { category, categoryId: /^\d+$/.test(cid) ? cid : categoryIds.at(-1) || '', categoryIds };
}
// 京东标价、规格选择和商品介绍只用运营台共同的页面解析器，避免在扩展里再次捡到推荐图。
export function otherDetail(doc, target) {
  const { platform, id } = target;
  const titleText = doc.title.trim();
  if (
    /^(?:登录|安全验证|拼多多APP下载|拼多多客户端下载|访问受限|验证码|页面不存在|商品不存在)/.test(
      titleText,
    )
  )
    return { stop: '当前为登录、验证或下载页，未读取商品' };
  const raw = readProductPage(doc);
  if (raw.blocked) return { stop: raw.blocked };
  const state = boundProduct(doc, id);
  if (platform === 'jd' && state.sourceSku && raw.sourceSku && state.sourceSku !== raw.sourceSku)
    return { stop: '京东商品编号与页面信息不一致，请核对原链接' };
  const sourceSku = raw.sourceSku || state.sourceSku || '';
  const record = pageCategory(doc, platform, id);
  const filter = (list) => [
    ...new Set(list.map((src) => publicImageUrl(platform, src)).filter(Boolean)),
  ];
  const title =
    txt(state.title) ||
    raw.title ||
    label(doc, '.sku-name-title,.goods-name,[class*="productTitle"],[class*="goodsTitle"],h1');
  if (
    !title ||
    /^(?:京东|拼多多|抖音|天猫|登录|访问验证|打开APP|商品详情|拼多多APP下载|网页无法访问)(?:商城|网)?$/i.test(
      title,
    )
  )
    return;
  const selectedMain = filter(state.main || []);
  const main = selectedMain.length ? selectedMain : filter(raw.main);
  const selectedDetail = filter(state.detail || []);
  const detail =
    platform === 'jd'
      ? raw.detail.length
        ? filter(raw.detail)
        : selectedDetail
      : selectedDetail.length
        ? selectedDetail
        : filter([
            ...raw.detail,
            ...Array.from(
              doc.querySelectorAll(
                '#J-detail-content img,[class*="goodsDetail"] img,[class*="descImg"] img,[class*="detailImage"] img',
              ),
            ).map((n) => media(platform, n)),
          ]);
  if (!main.length && !raw.price && !state.price && !raw.variants.length && !state.variants?.length)
    return;
  const stored = state.variants?.length ? state.variants : raw.variants;
  const variants = stored.map((v) => ({
    ...v,
    price:
      v.price ||
      (platform === 'jd' && sourceSku && v.sourceId === sourceSku ? state.price || raw.price : ''),
    image: publicImageUrl(platform, v.image) || '',
  }));
  const attrs = new Map(
    [...(raw.attributes || []), ...(state.attributes || [])].map((a) => [a.name, a.value]),
  );
  const fullCrumb =
    platform === 'jd' &&
    record.categoryIds.length >= (state.categoryIds?.length || 0) &&
    record.categoryIds.length;
  return {
    ...raw,
    title,
    sourceSku,
    main: main.slice(0, 12),
    detail: detail.slice(0, 50),
    price: state.price || raw.price,
    variants,
    variantNote:
      platform === 'jd' && !state.variants?.length
        ? [state.variantNote, ...raw.warnings.filter((text) => /当前 SKU|公开标价/.test(text))]
            .filter(Boolean)
            .join('；')
        : state.variantNote,
    attributes: [...attrs].map(([name, value]) => ({ name, value })),
    category: fullCrumb ? record.category : state.category || record.category,
    categoryIds: fullCrumb
      ? record.categoryIds
      : state.categoryIds?.length
        ? state.categoryIds
        : record.categoryIds,
    categoryId: fullCrumb ? record.categoryId : state.categoryId || record.categoryId,
    detailCategory: true,
    loaded: true,
    priceFromDetail: !!(state.price || raw.price),
  };
}
