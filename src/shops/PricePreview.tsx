import { linkTarget } from '../domain';
import { applyShopListingRule } from '../shop-listing-rule';
import type { Product, Shop, ShopListingRule, WebDraftPlan } from '../types';

// 使用与实际生成任务相同的规则。只举这家店可执行的一款，跳过已拦截的商品。
export function PricePreview({
  shop,
  rule,
  products,
  plan,
}: {
  shop?: Shop;
  rule?: ShopListingRule | null;
  products: Product[];
  plan?: WebDraftPlan;
}) {
  if (
    !shop ||
    !rule ||
    ((!rule.priceMode || rule.priceMode === 'none') &&
      (!rule.priceEnding || rule.priceEnding === 'none'))
  )
    return null;
  const skipped = new Set(
    plan?.issues.filter((issue) => issue.shopId === shop.id).map((issue) => issue.productId),
  );
  const product = products.find(
    (p) => !skipped.has(p.id) && linkTarget(p) === shop.platform && p.skus[0]?.single,
  );
  if (!product) return null;
  const before = product.skus[0];
  const platform = linkTarget(product);
  try {
    const { product: priced } = applyShopListingRule(
      product,
      { ...shop, listingRule: rule },
      platform,
    );
    const after = priced.skus[0];
    const label = platform === 'taobao' ? '一口价' : platform === 'jd' ? '京东价' : '单买价';
    const prices = [label + ' ¥' + before.single + ' → ¥' + after.single];
    if (before.group && platform !== 'taobao' && platform !== 'jd')
      prices.push('拼单价 ¥' + before.group + ' → ¥' + after.group);
    return (
      <div role="status" className="shop-price-preview">
        <span>
          本店试算 · {product.code} · {before.spec || '第 1 款'}
        </span>
        <strong>{prices.join(' · ')}</strong>
      </div>
    );
  } catch (error) {
    return (
      <p className="error-message" role="alert">
        {(error as Error).message}
      </p>
    );
  }
}
