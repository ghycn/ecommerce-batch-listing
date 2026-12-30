import type { OrderShop, Product } from '../../src/types';
import { loadDouyinProfile } from '../platforms/douyin-profile';
import { douyinMatrix } from '../platforms/douyin-web-matrix';
import { buildJdSkuPlan, jdTitleProblem } from '../platforms/jd-publish';
import { assertApiMatrix, parsePddShippingSeconds } from '../platforms/pdd-api-draft';
import { taobaoSkuPlan, taobaoTitleProblem } from '../platforms/taobao-publish';

// 执行适配器与预检共用规格计划。平台当前权限、可用品牌和模板仍须在商家页面确认。
export function validateShopProduct(p: Product, shop: OrderShop, directory: string) {
  if (p.expectedShop?.trim() && p.expectedShop.trim() !== shop.name.trim())
    throw Error('资料已指定其他店铺，请核对店铺名称');
  if (shop.platform === 'taobao') {
    const message = taobaoTitleProblem(p.title);
    if (message) throw Error(message);
    const plan = taobaoSkuPlan(p);
    if (plan.kind === 'unsupported') throw Error(plan.reason);
  } else if (shop.platform === 'jd') {
    const message = jdTitleProblem(p.title);
    if (message) throw Error(message);
    buildJdSkuPlan(p);
  } else if (shop.platform === 'pdd') {
    assertApiMatrix(p);
    if (!parsePddShippingSeconds(p.shipping)) throw Error('请明确选择拼多多 24 或 48 小时发货承诺');
    if (!p.freight.trim()) throw Error('请指定拼多多目标店铺的运费模板');
  } else if (shop.platform === 'douyin') {
    const { profile, sources, warnings } = loadDouyinProfile(directory, shop.id);
    if (warnings.length || profile.save.mode !== 'site')
      throw Error('请核对本店抖店配置，网页只允许页面保存草稿');
    const title = (profile.title.prefix + p.title.trim() + profile.title.suffix).trim();
    if (title.length < profile.title.min || title.length > profile.title.max)
      throw Error('抖店标题需 ' + profile.title.min + ' 至 ' + profile.title.max + ' 个字符');
    if (
      p.main.length < profile.images.minMain ||
      p.main.length > profile.images.maxMain ||
      p.detail.length > profile.site.detail.max
    )
      throw Error(
        '抖店需 ' +
          profile.images.minMain +
          ' 至 ' +
          profile.images.maxMain +
          ' 张主图，详情图最多 ' +
          profile.site.detail.max +
          ' 张',
      );
    if (p.skus.length > profile.sku.maxCount)
      throw Error('本店配置仅接受 ' + profile.sku.maxCount + ' 个规格');
    if (!profile.sku.zeroStockAllowed && p.skus.some((s) => Number(s.stock) === 0))
      throw Error('本店配置不允许零库存建稿');
    const photos = Object.fromEntries(
      Object.entries(p.images).map(([k, a]) => [k, 'https://asset.invalid/' + a.id]),
    );
    douyinMatrix(
      p.skus,
      profile.sku.fallbackSpecName,
      sources.length ? profile.sku.maxDims : 2,
      photos,
    );
  }
}
