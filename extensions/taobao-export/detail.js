import { completeJdGallery } from './jd-gallery.mjs';
import { detailLink, otherDetail } from './platforms';
import { readProductPage, publicImageUrl } from '../../src/link-page';
import { boundProduct, categoryOf } from './product.mjs';
import { downloadData, localCatalog } from './workbook';

function productDescriptions(doc, fallback, image) {
  const nodes = doc.querySelectorAll(
    '#description img, #J_DivItemDesc img, #detail-content img, [class*="descV8"] img, [class*="detailContent"] img, [class*="detail-content"] img, [class*="detailImg"] img, [class*="detail-img"] img',
  );
  const urls = new Set();
  for (const el of nodes) {
    if (
      el.closest(
        '[class*="recommend" i], [class*="comment" i], [class*="review" i], [class*="related" i]',
      )
    )
      continue;
    const src =
      [
        'data-ks-lazyload',
        'data-src',
        'data-lazy-src',
        'data-origin',
        'data-url',
        'data-original',
        'src',
      ]
        .map((k) => image(el.getAttribute(k)))
        .find(Boolean) || image(el.currentSrc);
    if (src) urls.add(src);
  }
  const candidates = nodes.length ? [...urls] : fallback.map(image);
  // 淘宝图文占位图会同时出现在已加载商品和待加载区域，切勿写进商品详情图。
  return [
    ...new Set(candidates.filter((url) => url && !/-tps-\d{1,2}-\d{1,2}\./i.test(url))),
  ].slice(0, 50);
}

async function readDetail(id) {
  const target = detailLink(location.href);
  if (!target || id !== target.id) return;
  if (
    /验证|登录|访问受限/.test(document.title) ||
    /请完成安全验证|拖动滑块完成/.test(document.body.innerText.slice(0, 400))
  )
    return { stop: '请先在商品页完成登录或验证' };
  if (!['taobao', 'tmall'].includes(target.platform)) {
    const item = otherDetail(document, target);
    if (target.platform === 'jd' && item?.title) await completeJdGallery(document, item);
    return item;
  }
  const page = readProductPage();
  if (page.blocked) return { error: page.blocked, title: page.blocked };
  if (!page.title) return;
  const binding = boundProduct(document, id);
  if (binding.mismatch) return { stop: '页面中的商品编号和链接不一致，请刷新商品页后重试' };
  const attributes = new Map((page.attributes || []).map((a) => [a.name, a.value]));
  for (const label of document.querySelectorAll('[class*="generalParamsInfoItemTitle"]')) {
    const name = label.innerText.trim().replace(/[：:]$/, '');
    const value = label.parentElement?.innerText
      .trim()
      .slice(label.innerText.trim().length)
      .replace(/^[\s：:]+/, '')
      .trim();
    if (name && value && name.length <= 80 && value.length <= 500) attributes.set(name, value);
  }
  page.attributes = Array.from(attributes, ([name, value]) => ({ name, value })).slice(0, 100);
  page.brand ||= attributes.get('品牌') || '';
  const skus = new Map((Array.isArray(binding.skus) ? binding.skus : []).map((r) => [r.sku, r]));
  const image = (raw) => publicImageUrl('taobao', raw) || '';
  const carousel = Array.isArray(binding.main) ? binding.main.map(image).filter(Boolean) : [];
  if (Array.isArray(binding.variants) && binding.variants.length) {
    const original = new Map(page.variants.map((v) => [v.sourceId, v]));
    page.variants = binding.variants.map((v) => ({
      ...v,
      price: skus.get(v.sourceId)?.price || original.get(v.sourceId)?.price || '',
    }));
  } else if (binding.variantNote) page.variants = [];
  for (const variant of page.variants) {
    const sku = skus.get(variant.sourceId);
    variant.sourceStock = sku?.stock;
    variant.price ||= sku?.price || '';
    if (variant.image) variant.image = image(variant.image);
  }
  const product = skus.get('0');
  page.price ||= product?.price || '';
  page.main = [...new Set(carousel.length ? carousel : page.main.map(image).filter(Boolean))];
  page.detail = productDescriptions(document, page.detail, image);
  return {
    ...page,
    ...categoryOf(document, id, binding),
    mainSource: carousel.length ? '详情页主轮播' : '详情页商品图片',
    variantNote: binding.variantNote,
    sourceStock: !page.variants.length && skus.size === 1 ? product?.stock : undefined,
    loaded: true,
    priceFromDetail: !!page.price,
    detailCategory: true,
  };
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg.type === 'list-category') return;
  const target = detailLink(location.href);
  if (!target) return;
  const verifyJdNumber =
    target.platform === 'jd' && /[a-z_-]/i.test(target.id) && /^\d{5,24}$/.test(msg.id);
  if (msg.type !== 'export-current' && msg.id !== target.id && !verifyJdNumber) return;
  readDetail(target.id)
    .then(async (item) => {
      if (detailLink(location.href)?.id !== target.id) return { error: '商品已切换，请重新导出' };
      if (msg.type !== 'export-current') {
        if (verifyJdNumber && !item?.stop) {
          if (!item?.sourceSku) return null;
          if (item.sourceSku !== msg.id) return { error: '跳转后的京东货号不一致，已保留列表资料' };
          return { ...item, link: target.link };
        }
        return item || null;
      }
      if (!item || item.error || item.stop)
        return { error: item?.stop || item?.error || '请等待商品详情加载完成，再点击导出' };
      const tao = ['tmall', 'taobao'].includes(target.platform);
      if (tao && !item.category && !item.categoryIds?.length) {
        const fromList = await chrome.runtime
          .sendMessage({ type: 'lookup-list-path', lookupId: target.id, known: item.categoryId })
          .catch(() => null);
        if (
          fromList?.categoryId &&
          fromList.categoryIds?.at(-1) === fromList.categoryId &&
          (!item.categoryId || item.categoryId === fromList.categoryId)
        ) {
          item.categoryId = fromList.categoryId;
          item.categoryIds = fromList.categoryIds;
          item.pathFromList = true;
        }
      }
      const catalog = tao ? await localCatalog() : {};
      if (detailLink(location.href)?.id !== target.id) return { error: '商品已切换，请重新导出' };
      return downloadData([{ ...item, ...target }], catalog);
    })
    .then(respond, (error) => respond({ error: error.message }));
  return true;
});
