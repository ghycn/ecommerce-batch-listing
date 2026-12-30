import type { Product, Shop, Task, WebDraftBatch as Batch } from '../../src/types';
import { isDouyinProduct, isJdProduct, isTaobaoProduct, usesBrowserLogin } from '../../src/domain';

export function validateProduct(
  p: Product,
  shop: Pick<Shop, 'id' | 'platform'>,
  warehouse = false,
) {
  if (warehouse && !['taobao', 'jd'].includes(shop.platform || ''))
    throw Error('网页入仓仅支持淘宝仓库或京麦待售');
  if (p.demo || (p.shopId && p.shopId !== shop.id)) throw Error('请核对商品和绑定店铺');
  if (shop.platform === 'taobao') {
    if (!isTaobaoProduct(p) || p.taobao?.shelfTime !== '放入仓库')
      throw Error('淘宝发品仅接受淘宝模板，禁止立刻或定时上架');
  } else if (shop.platform === 'jd') {
    if (warehouse) {
      if (!isJdProduct(p) || !['保存草稿', '放入待售'].includes(p.jd?.shelfTime || ''))
        throw Error('京麦待售仅接受京东模板，禁止立即上架');
    } else if (!isJdProduct(p) || p.jd?.shelfTime !== '保存草稿')
      throw Error('京麦网页草稿仅接受京东模板，请将上架方式设为「保存草稿」');
  } else if (shop.platform === 'pdd') {
    if (p.templateFormat !== '运营模板 v3' || p.jd || p.taobao || p.fields || p.sale)
      throw Error('拼多多网页草稿仅接受拼多多运营模板，不支持自定义表单覆盖');
  } else if (shop.platform !== 'douyin' || !isDouyinProduct(p)) {
    throw Error('商品模板与目标店铺平台不匹配');
  }
  if (
    shop.platform === 'douyin' &&
    (Object.keys(p.fields || {}).length ||
      Object.keys(p.sale || {}).some((k) => k !== 'freight_id'))
  )
    throw Error('网页草稿暂不接受自定义抖店表单覆盖，请使用商品资料中的价格和库存');
}

export function assertBatch(data: Batch, mixed = false) {
  if (
    !data ||
    Object.keys(data).some((k) => !['products', 'selections'].includes(k)) ||
    !Array.isArray(data.products) ||
    !Array.isArray(data.selections) ||
    !data.products.length ||
    !data.selections.length ||
    data.products.length > 200 ||
    data.selections.length > 200 ||
    (!mixed && data.products.length * data.selections.length > 200) ||
    data.products.some(
      (p) =>
        !p ||
        typeof p.id !== 'string' ||
        !p.savedAt ||
        Object.keys(p).some((k) => !['id', 'savedAt'].includes(k)),
    ) ||
    data.selections.some(
      (s) =>
        !s ||
        typeof s.shopId !== 'string' ||
        !/^(?:order|localpdd):[a-f0-9]{64}$/.test(s.shopId) ||
        Object.keys(s).some((k) => !['shopId', 'listingRule'].includes(k)),
    ) ||
    new Set(data.products.map((p) => p.id)).size !== data.products.length ||
    new Set(data.selections.map((s) => s.shopId)).size !== data.selections.length
  )
    throw Error('请选择有效商品和目标店铺，每批最多 200 件商品');
}

// 网页只传本机资料版本和采集目录标识。会话、执行方式和保存动作均由后台决定。
export function assertWebShop(shop: Shop) {
  if (
    !shop ||
    !usesBrowserLogin(shop) ||
    (shop.platform === 'pdd' && (!shop.mallId || !shop.userId)) ||
    (shop.browserProfile?.provider !== 'order-collector' &&
      shop.browserProfile?.provider !== 'pdd-local') ||
    shop.id !== shop.browserProfile.profileId
  )
    throw Error('请重新选择已保存会话的拼多多、千牛、抖店或京麦店铺');
}

export function assertWebTask(draftOnly: boolean, task: Task, shop: Shop) {
  assertWebShop(shop);
  if (draftOnly && !task.webDraftOnly) throw Error('当前仅允许保存草稿，无法入仓或放入待售');
  if (
    (task.webDraftOnly === true) === (task.webWarehouseOnly === true) ||
    (task.webWarehouseOnly &&
      shop.platform === 'jd' &&
      task.productSnapshot.jd?.shelfTime !== '放入待售') ||
    task.shopId !== shop.id ||
    task.platform !== shop.platform ||
    (shop.platform === 'pdd' &&
      (task.shopSnapshot?.mallId !== shop.mallId || task.shopSnapshot?.userId !== shop.userId)) ||
    task.executionMode !==
      (shop.platform === 'douyin' ? 'douyin_api' : shop.platform === 'pdd' ? 'pdd_api' : undefined)
  )
    throw Error('仅允许执行本机网页创建的发品任务');
  validateProduct(task.productSnapshot, shop, task.webWarehouseOnly);
}
