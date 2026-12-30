import { PricePreview } from './PricePreview';
import { DraftReview, useDraftPlan } from '../drafts/DraftReview';
import type { WebDraftIssue } from '../types';
import { useEffect, useRef, useState } from 'react';
import { webDebug, webDrafts, webSimulation } from '../dev-mode';
import { UnlockOrderShops } from './WebShopDirectory';
import { shopPickerOptions, type SupportedOrderShop } from '../order-shops';
import { AlertCircle, Plus } from 'lucide-react';
import type {
  BitBrowserListResult,
  OrderShopDirectory,
  Product,
  Shop,
  ShopListingPriceEnding,
  ShopListingPriceMode,
  ShopListingRule,
  ShopMainImageOrder,
} from '../types';
import { describeShopListingRule, normalizeShopListingRule } from '../shop-listing-rule';
import { linkTarget, shopCanLoginWithoutPassword } from '../domain';
import { BitBrowserPickerModal } from './BitBrowserManager';
import { normalizePlatform, platformMeta, type PlatformId } from '../platforms';
import { Modal } from '../ui/Modal';
import { maskAccount, shopBindMeta, bitShopInput } from './shop-display';
import { ShopEditor } from './ShopEditor';
type ShopRuleDraft = {
  priceMode: ShopListingPriceMode;
  priceValue: string;
  priceEnding: ShopListingPriceEnding;
  mainImageOrder: ShopMainImageOrder;
  skuCodePrefix: string;
  titlePrefix: string;
  titleSuffix: string;
};

const EMPTY_SHOP_RULE_DRAFT: ShopRuleDraft = {
  priceMode: 'none',
  priceValue: '',
  priceEnding: 'none',
  mainImageOrder: 'keep',
  skuCodePrefix: '',
  titlePrefix: '',
  titleSuffix: '',
};

function draftToRule(draft?: ShopRuleDraft): ShopListingRule | undefined {
  if (!draft) return undefined;
  return normalizeShopListingRule({
    priceMode: draft.priceMode,
    ...(draft.priceMode !== 'none' && draft.priceValue.trim() !== ''
      ? { priceValue: Number(draft.priceValue) }
      : {}),
    priceEnding: draft.priceEnding,
    mainImageOrder: draft.mainImageOrder,
    skuCodePrefix: draft.skuCodePrefix,
    titlePrefix: draft.titlePrefix,
    titleSuffix: draft.titleSuffix,
  });
}

export type ShopPickerSelection = {
  shopId: string;
  listingRule?: ShopListingRule | null;
};

function ShopCheckTimer() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const timer = window.setInterval(
      () => setSeconds(Math.floor((performance.now() - start) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, []);
  return <>正在核对店铺{seconds ? ' · ' + seconds + ' 秒' : '…'}</>;
}

export function ShopPicker({
  products = [],
  draftOnly = true,
  autoMakeRoom = false,
  suspended = false,
  syncError,
  running,
  onIssue = () => {},
  shops: allShops,
  targetPlatform,
  hasWaitingProducts,
  bitStatus,
  checkingBrowser,
  onRefreshBrowser,
  count,
  onClose,
  onPrepared,
  encryptionAvailable,
  onShopSaved,
}: {
  products?: Product[];
  draftOnly?: boolean;
  autoMakeRoom?: boolean;
  suspended?: boolean;
  syncError?: string;
  running?: boolean;
  onIssue?: (issue: WebDraftIssue) => void;
  shops: Shop[];
  targetPlatform?: PlatformId;
  hasWaitingProducts?: boolean;
  bitStatus: BitBrowserListResult | null;
  checkingBrowser: boolean;
  onRefreshBrowser: () => void;
  count: number;
  onClose: () => void;
  onPrepared: (selections: ShopPickerSelection[], warehouse?: boolean) => Promise<void>;
  encryptionAvailable: boolean;
  onShopSaved: (id: string) => Promise<void>;
}) {
  const optionsList = useRef<HTMLDivElement>(null);
  const firstIdentity = useRef(new Map<string, OrderShopDirectory['shops'][number]>());
  const [changedShops, setChangedShops] = useState(new Set<string>());
  const [directory, setDirectory] = useState<OrderShopDirectory | null>(null);
  const [reload, setReload] = useState(0);
  const [binding, setBinding] = useState<SupportedOrderShop | null>(null);
  const [verifying, setVerifying] = useState('');
  useEffect(() => {
    if (suspended) {
      setDirectory(null);
      return;
    }
    let active = true;
    window.desktop.listOrderShops().then(
      (result) => {
        if (!active) return;
        if (webDrafts) {
          const changed = new Set<string>();
          for (const shop of result.shops) {
            const original = firstIdentity.current.get(shop.id);
            if (!original) firstIdentity.current.set(shop.id, shop);
            else if (original.name !== shop.name || original.platform !== shop.platform)
              changed.add(shop.id);
          }
          setChangedShops(changed);
        }
        setDirectory(result);
      },
      () => {
        if (active) setDirectory({ status: 'unavailable', shops: [] });
      },
    );
    return () => {
      active = false;
    };
  }, [reload, suspended]);
  const targets = new Set(products.map(linkTarget));
  const routed = webDrafts && targets.size > 1;
  const { shops, pending, other } = shopPickerOptions(
    webDrafts || (webDebug && !directory) ? [] : allShops,
    routed
      ? directory?.shops.filter((s) => s.platform && targets.has(s.platform)) || []
      : (directory?.shops ?? []),
    targetPlatform,
    webDebug,
  );
  const localPddCount = directory?.shops.filter((s) => s.id.startsWith('localpdd:')).length || 0;
  const directoryNote = directory?.collectorLocked
    ? localPddCount
      ? '本机已绑定 ' + localPddCount + ' 家拼多多店铺 · 指标看板已锁定'
      : '指标看板连接已锁定'
    : !directory
      ? '正在读取订单采集库…'
      : {
          ready: `${localPddCount ? '本机目录' : '订单采集库'}共 ${directory.shops.length} 家${targetPlatform ? ` · ${platformMeta(targetPlatform).label}匹配 ${directory.shops.length - other.length} 家` : ''}`,
          missing: '未找到订单采集库',
          busy: '订单采集库正在更新，请稍后刷新',
          unavailable: '订单采集库读取失败，请检查本机配置',
        }[directory.status];
  const supportsWarehouse =
    webDrafts && !draftOnly && (targetPlatform === 'jd' || targetPlatform === 'taobao');
  const [chooseWarehouse, setChooseWarehouse] = useState(false);
  const warehouse = supportsWarehouse && chooseWarehouse;
  const draftConflict = webDrafts && targetPlatform === 'jd' && hasWaitingProducts && !warehouse;
  const warehouseLabel = targetPlatform === 'jd' ? '放入待售' : '放入仓库';
  const [chosenIds, setChosenIds] = useState<string[]>(() => {
    const bound = products[0]?.shopId;
    return webDrafts && bound && products.every((p) => p.shopId === bound) ? [bound] : [];
  });
  const [diffEnabled, setDiffEnabled] = useState(false);
  const [activeRuleShopId, setActiveRuleShopId] = useState('');
  const [ruleDrafts, setRuleDrafts] = useState<Record<string, ShopRuleDraft>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (syncError) setError('');
  }, [syncError]);
  const [adding, setAdding] = useState(false);

  const verifyOrderShop = async (shop: SupportedOrderShop) => {
    setBusy(true);
    setError('');
    setVerifying(shop.id);
    try {
      const id = await window.desktop.bindOrderShop(shop.id);
      await onShopSaved(id);
      setChosenIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
    } catch (e) {
      setError(`「${shop.name}」未关联。${(e as Error).message}`);
    } finally {
      setVerifying('');
      setBusy(false);
    }
  };

  const selectedShops = chosenIds
    .map((id) => shops.find((s) => s.id === id))
    .filter(
      (s): s is Shop =>
        !!s &&
        !changedShops.has(s.id) &&
        (!webDrafts ||
          !!directory?.shops.some((entry) => entry.id === s.id && entry.session === 'saved')) &&
        (s.browserProfile?.provider !== 'order-collector' ||
          !!directory?.shops.some(
            (entry) => entry.id === s.browserProfile?.profileId && entry.session === 'saved',
          )),
    );
  const isMultiShop = selectedShops.length >= 2;
  const unavailableCount = webDrafts && directory ? chosenIds.length - selectedShops.length : 0;
  // 删减店铺不能把剩余店铺的价格和 SKU 编码悄悄切回原值。
  const keepSingleRule =
    webDrafts && selectedShops.length === 1 && !!ruleDrafts[selectedShops[0].id];
  const showRules = isMultiShop || keepSingleRule;
  const effectiveActiveShopId = selectedShops.some((s) => s.id === activeRuleShopId)
    ? activeRuleShopId
    : selectedShops[0]?.id || '';
  const activeDraft = ruleDrafts[effectiveActiveShopId] || EMPTY_SHOP_RULE_DRAFT;

  const extensionShopCount = selectedShops.filter((s) => !s.browserProfile?.profileId).length;
  const duplicateProfile = (() => {
    const seen = new Set<string>();
    for (const s of selectedShops) {
      if (s.browserProfile?.profileId) {
        const key = s.browserProfile.provider + ':' + s.browserProfile.profileId;
        if (seen.has(key)) return true;
        seen.add(key);
      }
    }
    return false;
  })();
  const hasChannelConflict =
    !webDebug && isMultiShop && (extensionShopCount >= 2 || duplicateProfile);

  const invalidSelected = selectedShops.find((s) => {
    const m = platformMeta(s.platform);
    return !m.enabled || !m.draftPublishing;
  });

  const toggleShop = (shopId: string) => {
    setChosenIds((prev) => {
      const exists = prev.includes(shopId);
      const next = exists ? prev.filter((id) => id !== shopId) : [...prev, shopId];
      if (!exists && next.length === 2) {
        setActiveRuleShopId(shopId);
      }
      return next;
    });
  };

  const updateActiveDraft = (patch: Partial<ShopRuleDraft>) => {
    if (!effectiveActiveShopId) return;
    setRuleDrafts((prev) => ({
      ...prev,
      [effectiveActiveShopId]: {
        ...(prev[effectiveActiveShopId] || EMPTY_SHOP_RULE_DRAFT),
        ...patch,
      },
    }));
  };

  const applyAutoDifferentiate = () => {
    const orders: ShopMainImageOrder[] = ['keep', 'rotate', 'shuffle_rest', 'shuffle_all'];
    const nextDrafts: Record<string, ShopRuleDraft> = { ...ruleDrafts };
    selectedShops.forEach((shop, idx) => {
      if (idx === 0) {
        nextDrafts[shop.id] = { ...EMPTY_SHOP_RULE_DRAFT };
      } else {
        const pickedOrder = orders[idx % orders.length];
        nextDrafts[shop.id] = {
          priceMode: 'none',
          priceValue: '',
          priceEnding: 'none',
          mainImageOrder: pickedOrder === 'keep' ? 'rotate' : pickedOrder,
          skuCodePrefix: `S${idx + 1}-`,
          titlePrefix: '',
          titleSuffix: '',
        };
      }
    });
    setRuleDrafts(nextDrafts);
    setDiffEnabled(true);
    if (selectedShops[1]) setActiveRuleShopId(selectedShops[1].id);
  };

  let selections: ShopPickerSelection[] = [];
  let policyError = '';
  try {
    selections = selectedShops.map((shop) => ({
      shopId: shop.id,
      listingRule: showRules && diffEnabled ? (draftToRule(ruleDrafts[shop.id]) ?? null) : null,
    }));
  } catch (e) {
    policyError = (e as Error).message;
  }
  const pairCount = routed
    ? products.reduce(
        (n, p) => n + Math.max(1, selectedShops.filter((s) => s.platform === linkTarget(p)).length),
        0,
      )
    : selectedShops.length * count;
  const handlePlanIssue = (issue: WebDraftIssue) => {
    if (issue.kind !== 'unselected') return onIssue(issue);
    const product = products.find((p) => p.id === issue.productId);
    if (!product) return;
    const channel = linkTarget(product);
    const choice = optionsList.current?.querySelector<HTMLInputElement>(
      'input[data-shop-channel="' + channel + '"]:not(:disabled)',
    );
    if (!choice) {
      setError('没有可选的' + platformMeta(channel).label + '店铺，请在店铺管理核对登录后刷新');
      return;
    }
    setError('');
    choice.focus({ preventScroll: true });
    choice.closest('label')?.scrollIntoView({ block: 'center' });
  };
  const shouldPlan =
    webDrafts && !warehouse && selections.length > 0 && pairCount <= 200 && !draftConflict;
  const review = useDraftPlan(
    shouldPlan && !suspended && !running && !unavailableCount
      ? { products: products.map(({ id, savedAt }) => ({ id, savedAt })), selections }
      : undefined,
    reload,
  );
  return (
    <>
      <Modal
        className={webDrafts ? 'draft-picker' : ''}
        open={!suspended}
        title="选择目标店铺"
        subtitle={`已选 ${count} 件商品，可选择一家或多家店铺${webSimulation ? '模拟上架' : supportsWarehouse ? '' : '保存草稿'}。`}
        onClose={onClose}
        busy={busy || adding || !!binding}
        footer={
          <>
            <span className="footer-note">
              {pairCount > 200
                ? '合计超过 200 个任务，请减少商品或店铺数量'
                : invalidSelected
                  ? !platformMeta(invalidSelected.platform).enabled
                    ? `${platformMeta(invalidSelected.platform).label}暂未开放`
                    : platformMeta(invalidSelected.platform).draftPendingMessage
                  : hasChannelConflict
                    ? '多店并发需要独立的店铺窗口，不能共用扩展或同一窗口'
                    : webDrafts
                      ? draftConflict
                        ? '商品资料含「放入待售」。如需存草稿，请先将京东上架方式改为「保存草稿」。'
                        : warehouse
                          ? targetPlatform === 'jd'
                            ? '正式提交后请在京麦「已下架」核对，需手动上架'
                            : '将正式提交商品资料，需在商家后台手动开售'
                          : '会写入真实店铺的草稿箱，不会发布或提交入仓'
                      : webDebug
                        ? '仅在当前网页模拟上架，不会写入真实店铺'
                        : isMultiShop
                          ? `将并发向 ${selectedShops.length} 家店铺填写并保存草稿${diffEnabled ? '（已启用差异化防重）' : ''}`
                          : '使用对应店铺窗口核验身份后填写并保存草稿'}
            </span>
            <button
              className="button primary"
              disabled={
                !selectedShops.length ||
                !!unavailableCount ||
                !!running ||
                !!policyError ||
                (shouldPlan && !review.plan?.ready) ||
                draftConflict ||
                pairCount > 200 ||
                busy ||
                adding ||
                Boolean(invalidSelected) ||
                hasChannelConflict
              }
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  await onPrepared(selections, warehouse);
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {verifying ? (
                '正在核对登录…'
              ) : busy ? (
                webDrafts ? (
                  <ShopCheckTimer />
                ) : (
                  '启动中…'
                )
              ) : webDrafts ? (
                warehouse ? (
                  selectedShops.length ? (
                    `向 ${selectedShops.length} 家店铺提交 · ${warehouseLabel}`
                  ) : (
                    warehouseLabel
                  )
                ) : review.pending ? (
                  '正在预检…'
                ) : review.plan?.issues.length ? (
                  review.plan.ready ? (
                    `保存可用的 ${review.plan.ready} 项 · 跳过 ${review.plan.issues.length} 项`
                  ) : (
                    '暂无可保存项'
                  )
                ) : selectedShops.length ? (
                  `保存到 ${selectedShops.length} 家店铺草稿箱`
                ) : (
                  '保存到草稿箱'
                )
              ) : webDebug ? (
                '模拟上架'
              ) : isMultiShop ? (
                `并发启动 ${selectedShops.length} 家店铺并保存草稿`
              ) : (
                '开始填写并保存草稿'
              )}
            </button>
          </>
        }
      >
        <div className="modal-body shop-picker-body">
          {supportsWarehouse && (
            <div className="web-save-mode" role="radiogroup" aria-label="本次保存方式">
              <strong>本次保存方式</strong>
              <label>
                <input
                  type="radio"
                  name="save-mode"
                  checked={!warehouse}
                  disabled={busy}
                  onChange={() => setChooseWarehouse(false)}
                />
                保存草稿
              </label>
              <label>
                <input
                  type="radio"
                  name="save-mode"
                  checked={warehouse}
                  disabled={busy}
                  onChange={() => setChooseWarehouse(true)}
                />
                {warehouseLabel}
              </label>
              <span>{warehouse ? '提交后需手动上架' : '仅存草稿箱'}</span>
            </div>
          )}
          {syncError || error ? (
            <div className="error-message" role="alert">
              {syncError || error}
            </div>
          ) : null}
          {unavailableCount > 0 && (
            <div className="error-message" role="alert">
              <span>
                已选店铺中有 {unavailableCount} 家暂不可用。请核对登录后刷新，或从本批移除。
              </span>
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => setChosenIds(selectedShops.map((shop) => shop.id))}
              >
                移除不可用店铺
              </button>
            </div>
          )}
          <div className="picker-heading order-shop-heading">
            <span role="status">
              {directoryNote}
              {selectedShops.length ? ` · 已勾选 ${selectedShops.length} 家` : ''}
            </span>
            <button
              className="text-button"
              disabled={busy || !directory}
              onClick={() => {
                if (webSimulation) setChosenIds([]);
                setDirectory(null);
                setReload((n) => n + 1);
              }}
            >
              刷新店铺
            </button>
            {!webDebug && (
              <button className="text-button" disabled={busy} onClick={() => setAdding(true)}>
                <Plus size={16} />
                添加店铺
              </button>
            )}
          </div>
          {directory?.collectorOffline && (
            <div className="quiet-note">
              在本机打开订单采集的「指标看板」网页版后刷新店铺，即可检查可复用的登录。
            </div>
          )}
          {webDebug && directory?.collectorLocked && directory.canCheckSession && (
            <UnlockOrderShops refresh={() => setReload((n) => n + 1)} />
          )}
          {webDrafts &&
            targets.has('pdd') &&
            directory?.canBindLocalPdd &&
            !shops.some((s) => s.platform === 'pdd') && (
              <p className="quiet-note">
                尚无匹配的拼多多店铺。请到「店铺管理」点击「连接拼多多店铺」，在官方窗口完成首次登录。
              </p>
            )}
          {webDrafts && directory && !directory.collectorLocked && !shops.length && (
            <p role="status">
              没有匹配的店铺，请核对商品平台和指标看板。当前支持拼多多、淘宝、抖店和京东。
            </p>
          )}
          {routed && (
            <p className="quiet-note">
              按目标平台分配商品。
              {[...targets]
                .map(
                  (target) =>
                    platformMeta(target).label +
                    ' ' +
                    products.filter((p) => linkTarget(p) === target).length +
                    ' 件',
                )
                .join(' · ')}
            </p>
          )}
          {policyError ? (
            <p className="error-message" role="alert">
              {policyError}
            </p>
          ) : null}
          {review.error ? (
            <p className="error-message" role="alert">
              {review.error}　
              <button type="button" className="text-button" onClick={review.retry}>
                重新预检
              </button>
            </p>
          ) : null}
          {review.plan ? (
            <DraftReview
              plan={review.plan}
              products={products}
              onIssue={handlePlanIssue}
              busy={busy}
            />
          ) : null}
          {webDrafts &&
            autoMakeRoom &&
            !warehouse &&
            selectedShops.some((shop) => shop.platform === 'taobao') && (
              <p className="quiet-note">
                千牛同类目满额时，自动备份并删除一条旧草稿。可在店铺管理关闭。
              </p>
            )}
          {shops.length ? (
            <div className="shop-options" ref={optionsList}>
              {shops.map((shop) => {
                const platformId = normalizePlatform(shop.platform);
                const shopMeta = platformMeta(platformId);
                const platformGlyph =
                  platformId === 'pdd'
                    ? '拼'
                    : platformId === 'taobao'
                      ? '淘'
                      : platformId === 'jd'
                        ? '京'
                        : '抖';
                const boundId = shop.douyinShopId || (shop.mallId ? String(shop.mallId) : '');
                const checked = selectedShops.some((s) => s.id === shop.id);
                const linked = shop.browserProfile?.provider === 'order-collector';
                const entry = directory?.shops.find(
                  (s) => s.id === (linked ? shop.browserProfile?.profileId : shop.id),
                );
                const unavailable =
                  changedShops.has(shop.id) ||
                  ((linked || webDrafts) && entry?.session !== 'saved');
                const disabledShop =
                  busy || unavailable || !shopMeta.enabled || !shopMeta.draftPublishing;
                const statusTone = !shopMeta.enabled
                  ? 'neutral'
                  : shopMeta.draftPublishing
                    ? 'ready'
                    : 'neutral';
                const statusText = !shopMeta.enabled
                  ? '暂未开放'
                  : shopMeta.draftPublishing
                    ? shop.browserProfile?.provider === 'bitbrowser'
                      ? `比特 #${shop.browserProfile.profileSeq ?? ''}`
                      : shopCanLoginWithoutPassword(platformId, shop.account, shop.loginMode)
                        ? '短信登录可用'
                        : '扩展兼容'
                    : '仅登录与核对';
                return (
                  <label
                    className={`shop-option ${checked ? 'selected' : ''} ${
                      unavailable || !shopMeta.enabled || !shopMeta.draftPublishing
                        ? 'disabled'
                        : ''
                    }`}
                    key={shop.id}
                  >
                    <input
                      type="checkbox"
                      name="target-shop"
                      data-shop-channel={platformId}
                      value={shop.id}
                      checked={checked}
                      disabled={disabledShop}
                      onChange={() => toggleShop(shop.id)}
                    />
                    <span className={`platform-icon platform-${platformId}`} aria-hidden="true">
                      {platformGlyph}
                    </span>
                    <div className="shop-option-body">
                      <strong>
                        <span className="shop-option-name">{shop.name}</span>
                        <span className="shop-option-platform">{shopMeta.label}</span>
                      </strong>
                      {changedShops.has(shop.id) ? (
                        <span className="shop-option-meta">
                          店铺身份发生变化，请关闭选店窗口并重新核对
                        </span>
                      ) : linked ? (
                        <span className="shop-option-meta">
                          {unavailable
                            ? '请在指标看板确认登录后刷新店铺'
                            : '复用采集登录 · 执行前再次核验'}
                        </span>
                      ) : webDebug ? (
                        <span className="shop-option-meta">
                          {entry?.session === 'saved'
                            ? webDrafts
                              ? shop.id.startsWith('localpdd:')
                                ? '拼多多独立登录 · 执行前核对双编号'
                                : '登录已保存 · 执行前自动核对'
                              : directory?.canCheckSession
                                ? '已保存会话 · 可在店铺管理核对'
                                : '已保存会话 · 请在桌面版核对'
                            : shop.id.startsWith('order:')
                              ? '订单采集 · 登录未核验'
                              : '示例店铺'}
                        </span>
                      ) : (
                        <span className="shop-option-meta">
                          <span>{maskAccount(shop.account)}</span>
                          <span className="shop-option-sep" aria-hidden="true">
                            ·
                          </span>
                          {(() => {
                            const bind = shopBindMeta(shop, platformId, boundId);
                            return (
                              <span
                                className={bind.bound ? 'shop-option-bound' : 'shop-option-unbound'}
                              >
                                {bind.label}
                              </span>
                            );
                          })()}
                        </span>
                      )}
                    </div>
                    <span className={`status ${webDebug || unavailable ? 'neutral' : statusTone}`}>
                      {webDrafts
                        ? unavailable
                          ? '不可用'
                          : warehouse
                            ? warehouseLabel
                            : '仅存草稿'
                        : webDebug
                          ? '仅模拟'
                          : linked
                            ? unavailable
                              ? '未连接'
                              : '采集窗口'
                            : statusText}
                    </span>
                  </label>
                );
              })}
            </div>
          ) : !pending.length && !webDebug ? (
            <p>
              点击“添加店铺”保存账号（抖店手机号用短信验证码，不用密码），完成后会回到这里并选中新店铺。
            </p>
          ) : null}
          {pending.length > 0 && (
            <div className="shop-options" aria-label="待配置的订单采集店铺">
              {pending.map((shop) => (
                <button
                  type="button"
                  className="shop-option"
                  key={shop.id}
                  disabled={busy}
                  onClick={() => {
                    if (shop.session === 'saved') return void verifyOrderShop(shop);
                    setBinding(shop);
                    onRefreshBrowser();
                  }}
                >
                  <span className={`platform-icon platform-${shop.platform}`} aria-hidden="true">
                    {platformMeta(shop.platform).label[0]}
                  </span>
                  <div className="shop-option-body">
                    <strong>
                      <span className="shop-option-name">{shop.name}</span>
                      <span className="shop-option-platform">{shop.channel}</span>
                    </strong>
                    <span className="shop-option-meta">
                      {shop.session === 'saved'
                        ? '本机采集已保存会话 · 将打开后台核验'
                        : shop.session === 'missing'
                          ? '请先在指标看板登录后刷新，或绑定比特窗口'
                          : '订单采集 · 登录未核验'}
                    </span>
                  </div>
                  <span className="text-button">
                    {verifying === shop.id
                      ? '正在核对…'
                      : shop.session === 'saved'
                        ? '复用登录并核对'
                        : '绑定上架窗口'}
                  </span>
                </button>
              ))}
            </div>
          )}
          {other.length > 0 && (
            <details className="order-shop-other">
              <summary>其他平台店铺（{other.length} 家）</summary>
              {other.map((shop) => (
                <div key={shop.id}>
                  <span>
                    {shop.channel} · {shop.name}
                  </span>
                  <span>{shop.platform ? '与商品目标平台不符' : '暂不支持上架'}</span>
                </div>
              ))}
            </details>
          )}
          {hasChannelConflict ? (
            <div className="error-message" role="alert">
              {duplicateProfile
                ? '所选店铺共用同一个窗口，请为每家店铺选择独立窗口。'
                : '检测到 2 家以上所选店铺使用「系统浏览器（扩展兼容模式）」，并发上新请先在店铺管理绑定独立的比特浏览器窗口。'}
            </div>
          ) : null}
          {showRules ? (
            <section
              className="picker-diff-card"
              inert={busy}
              aria-label={keepSingleRule ? '本店调价与商品规则' : '多店同时上新差异化设置'}
            >
              <div className="picker-diff-head">
                <label className="picker-diff-toggle">
                  <input
                    type="checkbox"
                    checked={diffEnabled}
                    onChange={(e) => setDiffEnabled(e.target.checked)}
                  />
                  {keepSingleRule ? (
                    <div>
                      <strong>沿用这家店铺的规则</strong>
                      <span>
                        {diffEnabled
                          ? '已保留本店的价格、首图和编码设置。取消勾选可使用商品原值。'
                          : '当前使用商品原值。'}
                      </span>
                    </div>
                  ) : (
                    <div>
                      <strong>多店同时上新 · 差异化调价与防同质化（可选）</strong>
                      <span>
                        已选 {selectedShops.length}{' '}
                        家店铺，可按店差异化改价、轮换首图与加前缀，避免同款判重
                      </span>
                    </div>
                  )}
                </label>
                {isMultiShop && (
                  <button
                    type="button"
                    className="button picker-diff-auto-btn"
                    disabled={busy}
                    onClick={applyAutoDifferentiate}
                  >
                    一键防重
                  </button>
                )}
              </div>
              {diffEnabled ? (
                <div className="picker-diff-body">
                  <div
                    className="picker-diff-tabs"
                    role="tablist"
                    aria-label="按店铺配置差异化规则"
                  >
                    {selectedShops.map((shop, idx) => {
                      const isActive = shop.id === effectiveActiveShopId;
                      let summary = '';
                      try {
                        summary = describeShopListingRule(draftToRule(ruleDrafts[shop.id]));
                      } catch {
                        summary = '配置待修正';
                      }
                      return (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          key={shop.id}
                          className={`picker-diff-tab ${isActive ? 'active' : ''}`}
                          onClick={() => setActiveRuleShopId(shop.id)}
                        >
                          <span className="picker-diff-tab-title">
                            {idx + 1}. {shop.name}
                          </span>
                          <span className={`picker-diff-tab-tag ${summary ? 'has-rule' : ''}`}>
                            {summary ? '已设规则' : '原资料'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {(!webDrafts || review.plan) && (
                    <PricePreview
                      shop={selectedShops.find((shop) => shop.id === effectiveActiveShopId)}
                      products={products}
                      plan={review.plan}
                      rule={selections.find((s) => s.shopId === effectiveActiveShopId)?.listingRule}
                    />
                  )}
                  <div className="shop-rule-grid picker-diff-grid">
                    <div className="shop-rule-row shop-rule-row-2">
                      <label>
                        <span>价格调整</span>
                        <select
                          value={activeDraft.priceMode}
                          onChange={(e) =>
                            updateActiveDraft({
                              priceMode: e.target.value as ShopListingPriceMode,
                            })
                          }
                        >
                          <option value="none">不调价（按原资料）</option>
                          <option value="percent">按比例涨跌（%）</option>
                          <option value="fixed">固定加减金额（元）</option>
                        </select>
                      </label>
                      <label>
                        <span>
                          {activeDraft.priceMode === 'percent'
                            ? '涨跌幅度（%，可填负数）'
                            : activeDraft.priceMode === 'fixed'
                              ? '加减金额（元，可填负数）'
                              : '调价值'}
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          disabled={activeDraft.priceMode === 'none'}
                          value={activeDraft.priceValue}
                          placeholder={
                            activeDraft.priceMode === 'percent'
                              ? '如 10 表示 +10%'
                              : '如 15 表示 +15元'
                          }
                          onChange={(e) => updateActiveDraft({ priceValue: e.target.value })}
                        />
                      </label>
                    </div>
                    <div className="shop-rule-row shop-rule-row-2">
                      <label>
                        <span>价格尾数规则</span>
                        <select
                          value={activeDraft.priceEnding}
                          onChange={(e) =>
                            updateActiveDraft({
                              priceEnding: e.target.value as ShopListingPriceEnding,
                            })
                          }
                        >
                          <option value="none">不处理尾数</option>
                          <option value="int">保留整元（四舍五入）</option>
                          <option value=".9">统一 .9 尾数</option>
                          <option value=".8">统一 .8 尾数</option>
                          <option value=".99">统一 .99 尾数</option>
                        </select>
                      </label>
                      <label>
                        <span>主图防同质化顺序</span>
                        <select
                          value={activeDraft.mainImageOrder}
                          onChange={(e) =>
                            updateActiveDraft({
                              mainImageOrder: e.target.value as ShopMainImageOrder,
                            })
                          }
                        >
                          <option value="keep">保持原图顺序</option>
                          <option value="rotate">按店铺轮换首图</option>
                          <option value="shuffle_rest">保留首图，副图重排</option>
                          <option value="shuffle_all">全部主图按店重排</option>
                        </select>
                      </label>
                    </div>
                    <div className="shop-rule-row shop-rule-row-3">
                      <label>
                        <span>SKU 编码前缀</span>
                        <input
                          maxLength={20}
                          value={activeDraft.skuCodePrefix}
                          placeholder="如 S2-"
                          onChange={(e) => updateActiveDraft({ skuCodePrefix: e.target.value })}
                        />
                      </label>
                      <label>
                        <span>标题前缀</span>
                        <input
                          maxLength={16}
                          value={activeDraft.titlePrefix}
                          placeholder="如 【热销】"
                          onChange={(e) => updateActiveDraft({ titlePrefix: e.target.value })}
                        />
                      </label>
                      <label>
                        <span>标题后缀</span>
                        <input
                          maxLength={16}
                          value={activeDraft.titleSuffix}
                          placeholder="如 现货"
                          onChange={(e) => updateActiveDraft({ titleSuffix: e.target.value })}
                        />
                      </label>
                    </div>
                    <div className="picker-diff-foot">
                      <p className="shop-rule-note">
                        仅应用于本次任务，保留商品库原值。标题超长时会截短正文。
                      </p>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => updateActiveDraft({ ...EMPTY_SHOP_RULE_DRAFT })}
                      >
                        重置本店
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}
          <div className="connection-note">
            <AlertCircle size={16} />
            <p>
              {webDrafts
                ? '将逐店核对登录，再填写商品。无法确认所选保存方式时会停止。'
                : webDebug
                  ? '选店和模拟上架不会打开或写入商家后台。'
                  : '可复用本机订单采集已保存的登录。首次核对成功后仅在商品运营台保存关联，不会自动提交商品。'}
            </p>
          </div>
          {selectedShops.length && !invalidSelected && !webDebug ? (
            <section className="preflight-note">
              <strong>所选店铺执行前还需核验</strong>
              <ul>
                <li>店铺登录身份与品牌可选项</li>
                <li>类目属性、规格选项与图片要求</li>
                <li>该店铺的运费模板、发货与售后承诺</li>
                <li>满件折扣及折后价格</li>
              </ul>
              <p>
                执行时逐项核对后台资料；品牌资质与最终发布审核不在草稿核验范围。运费模板须确认；折扣留空时沿用后台设置。
              </p>
            </section>
          ) : null}
        </div>
      </Modal>
      {binding ? (
        <BitBrowserPickerModal
          title={`为「${binding.name}」绑定上架窗口`}
          shopName={binding.name}
          platform={binding.platform}
          shops={allShops}
          profiles={bitStatus?.profiles || []}
          available={Boolean(bitStatus?.available)}
          loading={checkingBrowser}
          errorMessage={bitStatus?.message}
          onRefresh={onRefreshBrowser}
          confirmLabel="保存到商品运营台并选中"
          onConfirm={async (profile) => {
            const next = await window.desktop.saveShop(
              bitShopInput(binding.name, binding.platform, profile, bitStatus?.apiUrl),
            );
            const saved = next.shops.find(
              (s) => s.platform === binding.platform && s.browserProfile?.profileId === profile.id,
            );
            if (!saved) throw Error('请到店铺管理核对已保存的店铺');
            await onShopSaved(saved.id);
            setChosenIds((ids) => [...ids, saved.id]);
            setBinding(null);
          }}
          onClose={() => setBinding(null)}
        />
      ) : null}
      {adding ? (
        <ShopEditor
          shops={allShops}
          platform={targetPlatform}
          encryptionAvailable={encryptionAvailable}
          onClose={() => setAdding(false)}
          onSaved={async (id) => {
            await onShopSaved(id);
            setChosenIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
          }}
        />
      ) : null}
    </>
  );
}
