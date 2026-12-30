import { useEffect, useState } from 'react';
import {
  X,
  AlertCircle,
  Plus,
  Trash2,
  Store,
  Search,
  ShieldCheck,
  LogIn,
  MoreHorizontal,
  Pencil,
  Globe,
  Link2,
  Play,
  Sparkles,
} from 'lucide-react';
import type { BitBrowserListResult, Shop, Workspace } from '../types';
import { shopCanLoginWithoutPassword } from '../domain';
import {
  PLATFORMS,
  PLATFORM_ORDER,
  normalizePlatform,
  platformMeta,
  type PlatformId,
} from '../platforms';
import { Modal } from '../ui/Modal';
import { maskAccount, shopBindMeta, bitShopInput } from './shop-display';
export function ShopManagement({
  shops,
  selectedId,
  bitStatus,
  onSelect,
  onAdd,
  onEdit,
  onLogin,
  onRemove,
  onBindBrowser,
  onOpenBrowser,
  onManageBrowsers,
  onWorkspaceUpdated,
  onNotice,
  disabled,
}: {
  shops: Shop[];
  selectedId: string;
  bitStatus?: BitBrowserListResult | null;
  onSelect: (id: string) => void;
  onAdd: (platform: PlatformId) => void;
  onEdit: (shop: Shop) => void;
  onLogin: (shop: Shop) => void;
  onRemove: (shop: Shop) => void;
  onBindBrowser?: (shop: Shop) => void;
  onOpenBrowser?: (shop: Shop) => void;
  onManageBrowsers?: () => void;
  onWorkspaceUpdated?: (next: Workspace) => void;
  onNotice?: (text: string) => void;
  disabled: boolean;
}) {
  const [search, setSearch] = useState('');
  const [menu, setMenu] = useState<{ shop: Shop; top: number; right: number } | null>(null);
  const [removingShop, setRemovingShop] = useState<Shop | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);
  const [removeError, setRemoveError] = useState('');
  const [bitImportOpen, setBitImportOpen] = useState(false);
  const [bitSelectedIds, setBitSelectedIds] = useState<string[]>([]);
  const [bitImporting, setBitImporting] = useState(false);
  const [bitImportError, setBitImportError] = useState('');
  const [platform, setPlatform] = useState<PlatformId>(() =>
    normalizePlatform(shops.find((shop) => shop.id === selectedId)?.platform),
  );
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);
  // 选中店铺变化时（含刚在另一平台新增店铺）跟随切换到对应平台。
  useEffect(() => {
    const shop = shops.find((s) => s.id === selectedId);
    if (shop) setPlatform(normalizePlatform(shop.platform));
  }, [selectedId, shops]);
  const meta = platformMeta(platform);
  const all = shops.filter((shop) => normalizePlatform(shop.platform) === platform);
  const visible = all.filter((shop) =>
    `${shop.name} ${shop.account}`.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const current = visible.find((shop) => shop.id === selectedId) || visible[0];
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>店铺管理</h1>
          <p>按平台维护店铺登录信息，支持一键核对后台身份与编号绑定</p>
        </div>
        {onManageBrowsers ? (
          <div className="page-actions">
            <button type="button" className="button" onClick={onManageBrowsers}>
              <Globe size={15} strokeWidth={1.75} aria-hidden="true" />
              浏览器管理
            </button>
          </div>
        ) : null}
      </div>
      <div className="platform-workspace">
        <aside className="platform-panel" aria-label="店铺平台">
          <h2>平台</h2>
          {PLATFORM_ORDER.map((id) => {
            const item = PLATFORMS[id];
            const count = shops.filter((shop) => normalizePlatform(shop.platform) === id).length;
            return (
              <button
                key={id}
                className={`platform-entry ${platform === id ? 'active' : ''}`}
                aria-current={platform === id ? 'true' : undefined}
                disabled={disabled}
                onClick={() => {
                  setPlatform(id);
                  setSearch('');
                }}
              >
                <span className={`platform-icon platform-${id}`} aria-hidden="true">
                  {id === 'pdd' ? '拼' : id === 'taobao' ? '淘' : id === 'jd' ? '京' : '抖'}
                </span>
                <span className="platform-entry-copy">
                  <strong>{item.label}</strong>
                  <small>
                    {!item.enabled ? '暂未开放' : item.draftPublishing ? '已接入' : '仅登录核对'}
                  </small>
                </span>
                <span className="platform-entry-count">{count}</span>
              </button>
            );
          })}
        </aside>
        <section className="account-panel" aria-label={`${meta.label}店铺`}>
          <header className="account-panel-head">
            <div className="account-panel-title">
              <h2>
                {meta.label}店铺 <span className="count-pill">{all.length}</span>
              </h2>
            </div>
            <div className="account-panel-controls">
              <label className="search account-search">
                <Search size={15} strokeWidth={1.75} />
                <input
                  aria-label="搜索店铺"
                  value={search}
                  placeholder="搜索店铺名称或账号"
                  onChange={(e) => setSearch(e.target.value)}
                />
                {search ? (
                  <button
                    className="icon-button small"
                    aria-label="清空店铺搜索"
                    onClick={() => setSearch('')}
                  >
                    <X size={14} strokeWidth={1.75} />
                  </button>
                ) : null}
              </label>
              {bitStatus?.available && bitStatus.profiles.length > 0 && meta.enabled ? (
                <button
                  className="button"
                  disabled={disabled}
                  onClick={() => {
                    const boundIds = new Set(
                      all.map((s) => s.browserProfile?.profileId).filter(Boolean),
                    );
                    const unbound = bitStatus.profiles
                      .filter((p) => p.cdpSupported && !boundIds.has(p.id))
                      .map((p) => p.id);
                    setBitSelectedIds(unbound);
                    setBitImportError('');
                    setBitImportOpen(true);
                  }}
                >
                  <Sparkles size={15} strokeWidth={1.75} />
                  从比特一键导入（{bitStatus.profiles.length}）
                </button>
              ) : null}
              <button
                className="button primary"
                disabled={disabled || !meta.enabled}
                onClick={() => {
                  setSearch('');
                  onAdd(platform);
                }}
              >
                <Plus size={16} strokeWidth={1.75} />
                添加店铺
              </button>
            </div>
          </header>
          {!meta.enabled || !meta.draftPublishing ? (
            <div className="connection-note account-inline-note" role="status">
              <AlertCircle size={15} strokeWidth={1.75} />
              <p>
                {!meta.enabled ? `${meta.label}暂未开放，已有资料保留` : meta.draftPendingMessage}
              </p>
            </div>
          ) : null}
          {visible.length ? (
            <div className="account-table-scroll">
              <table className="account-table">
                <thead>
                  <tr>
                    <th>店铺名称</th>
                    <th>登录账号</th>
                    <th>登录与凭据</th>
                    <th className="align-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((shop) => {
                    const boundId = shop.douyinShopId || (shop.mallId ? String(shop.mallId) : '');
                    const orderSession = shop.browserProfile?.provider === 'order-collector';
                    const bitBrowserSession =
                      !shop.credentialsSaved &&
                      Boolean(shop.browserProfile?.profileId) &&
                      shop.loginMode === 'sms';
                    const canLogin =
                      meta.enabled &&
                      (shop.credentialsSaved ||
                        orderSession ||
                        bitBrowserSession ||
                        shopCanLoginWithoutPassword(
                          String(shop.platform || ''),
                          shop.account,
                          shop.loginMode,
                        ));
                    const smsMode =
                      bitBrowserSession ||
                      (!shop.credentialsSaved &&
                        shopCanLoginWithoutPassword(
                          String(shop.platform || ''),
                          shop.account,
                          shop.loginMode,
                        ));
                    return (
                      <tr
                        key={shop.id}
                        className={current?.id === shop.id ? 'selected' : ''}
                        onClick={() => onSelect(shop.id)}
                      >
                        <td>
                          <div className="shop-name-cell">
                            <button
                              type="button"
                              className="shop-name-button"
                              onClick={() => onSelect(shop.id)}
                            >
                              {shop.name}
                            </button>
                            <div className="shop-id-meta">
                              {(() => {
                                const bind = shopBindMeta(
                                  shop,
                                  normalizePlatform(shop.platform),
                                  boundId,
                                );
                                return (
                                  <>
                                    <span
                                      className={bind.bound ? 'shop-bound-id' : 'shop-unbound-tag'}
                                      title={bind.title}
                                    >
                                      {bind.label}
                                    </span>
                                    {shop.browserProfile?.provider === 'bitbrowser' ? (
                                      <button
                                        type="button"
                                        className="shop-bound-id shop-bound-btn"
                                        style={{ marginLeft: 6 }}
                                        disabled={disabled}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onSelect(shop.id);
                                          onBindBrowser?.(shop);
                                        }}
                                        title={`点击更换比特窗口（当前：${shop.browserProfile.profileName || shop.browserProfile.profileId}）`}
                                      >
                                        比特
                                        {shop.browserProfile.profileSeq
                                          ? ` #${shop.browserProfile.profileSeq}`
                                          : ''}
                                      </button>
                                    ) : orderSession ? (
                                      <span className="shop-unbound-tag">订单采集</span>
                                    ) : onBindBrowser ? (
                                      <button
                                        type="button"
                                        className="shop-unbound-tag shop-bound-btn"
                                        style={{ marginLeft: 6 }}
                                        disabled={disabled}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onSelect(shop.id);
                                          onBindBrowser(shop);
                                        }}
                                        title="点击绑定本机比特浏览器窗口"
                                      >
                                        + 绑定比特窗口
                                      </button>
                                    ) : null}
                                  </>
                                );
                              })()}
                            </div>
                          </div>
                        </td>
                        <td>
                          <span className="shop-account" title={maskAccount(shop.account)}>
                            {orderSession ? '由订单采集管理' : maskAccount(shop.account)}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`saved-credential${
                              shop.credentialsSaved || smsMode || orderSession
                                ? ' is-ready'
                                : ' is-missing'
                            }`}
                          >
                            <ShieldCheck size={13} strokeWidth={1.75} />
                            {orderSession
                              ? '复用采集窗口'
                              : shop.credentialsSaved
                                ? '密码已保存'
                                : bitBrowserSession
                                  ? '比特窗口 · 免密浏览器态'
                                  : smsMode
                                    ? '短信登录 · 浏览器态'
                                    : '待补充密码'}
                          </span>
                        </td>
                        <td className="align-right" onClick={(e) => e.stopPropagation()}>
                          <div className="shop-row-actions">
                            <button
                              type="button"
                              className="button row-action-btn"
                              disabled={disabled || !canLogin}
                              onClick={() => {
                                onSelect(shop.id);
                                onLogin(shop);
                              }}
                            >
                              <LogIn size={13} strokeWidth={1.75} />
                              登录核对
                            </button>
                            <button
                              type="button"
                              className="button icon-row-btn"
                              aria-label={`更多操作 ${shop.name}`}
                              aria-haspopup="menu"
                              aria-expanded={menu?.shop.id === shop.id}
                              title="更多操作"
                              disabled={disabled || !meta.enabled}
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                setMenu((prev) =>
                                  prev?.shop.id === shop.id
                                    ? null
                                    : {
                                        shop,
                                        top: rect.bottom + 6,
                                        right: Math.max(12, window.innerWidth - rect.right),
                                      },
                                );
                              }}
                            >
                              <MoreHorizontal size={15} strokeWidth={1.75} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty account-empty">
              <span className="empty-symbol">
                <Store size={28} strokeWidth={1.5} />
              </span>
              <h3>
                {!meta.enabled
                  ? `${meta.label}暂未开放`
                  : all.length
                    ? '没有匹配的店铺'
                    : `添加你的第一家${meta.label}店铺`}
              </h3>
              <p>
                {!meta.enabled
                  ? '已有店铺资料仍保存在本机'
                  : all.length
                    ? '试试其他店铺名称或登录账号'
                    : `填写${meta.label}店铺名称与登录信息后，即可直接核对后台身份`}
              </p>
              {!all.length && meta.enabled ? (
                <button
                  className="button primary"
                  disabled={disabled}
                  onClick={() => onAdd(platform)}
                >
                  <Plus size={16} strokeWidth={1.75} />
                  添加店铺
                </button>
              ) : null}
            </div>
          )}
          <footer className="account-panel-foot">
            <p>
              <ShieldCheck size={14} strokeWidth={1.75} />
              账号密码加密保存在本机，默认通过已绑定的比特浏览器窗口免扩展核对登录身份
            </p>
          </footer>
        </section>
      </div>
      {menu ? (
        <div
          className="platform-popover shop-more-menu"
          role="menu"
          aria-label="店铺更多操作"
          style={{ top: menu.top, right: menu.right }}
          onClick={(e) => e.stopPropagation()}
        >
          {menu.shop.browserProfile?.provider !== 'order-collector' && (
            <button
              type="button"
              role="menuitem"
              className="platform-popover-item"
              onClick={() => {
                const targetShop = menu.shop;
                setMenu(null);
                onSelect(targetShop.id);
                onEdit(targetShop);
              }}
            >
              <Pencil size={14} strokeWidth={1.75} />
              <span>编辑登录信息</span>
            </button>
          )}
          {onBindBrowser && menu.shop.browserProfile?.provider !== 'order-collector' ? (
            <button
              type="button"
              role="menuitem"
              className="platform-popover-item"
              onClick={() => {
                const targetShop = menu.shop;
                setMenu(null);
                onSelect(targetShop.id);
                onBindBrowser(targetShop);
              }}
            >
              <Link2 size={14} strokeWidth={1.75} />
              <span>
                {menu.shop.browserProfile?.provider === 'bitbrowser'
                  ? '更换比特浏览器窗口'
                  : '绑定比特浏览器窗口'}
              </span>
            </button>
          ) : null}
          {onOpenBrowser && menu.shop.browserProfile?.provider === 'bitbrowser' ? (
            <button
              type="button"
              role="menuitem"
              className="platform-popover-item"
              onClick={() => {
                const targetShop = menu.shop;
                setMenu(null);
                onSelect(targetShop.id);
                onOpenBrowser(targetShop);
              }}
            >
              <Play size={14} strokeWidth={1.75} />
              <span>打开比特浏览器</span>
            </button>
          ) : null}
          <div className="popover-divider" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="platform-popover-item danger"
            onClick={() => {
              const targetShop = menu.shop;
              setMenu(null);
              onSelect(targetShop.id);
              setRemoveError('');
              setRemovingShop(targetShop);
            }}
          >
            <Trash2 size={14} strokeWidth={1.75} />
            <span>删除店铺</span>
          </button>
        </div>
      ) : null}
      {bitImportOpen && bitStatus?.available ? (
        <Modal
          title={`从比特浏览器一键导入${meta.label}店铺`}
          subtitle="勾选要绑定的比特窗口，免填密码，直接复用各窗口独立登录态。"
          onClose={() => setBitImportOpen(false)}
          busy={bitImporting}
          footer={
            <>
              <span className="footer-note">已选 {bitSelectedIds.length} 个窗口</span>
              <div className="button-group">
                <button
                  type="button"
                  className="button"
                  disabled={bitImporting}
                  onClick={() => setBitImportOpen(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="button primary"
                  disabled={bitImporting || bitSelectedIds.length === 0}
                  onClick={async () => {
                    setBitImporting(true);
                    setBitImportError('');
                    let latestWs: Workspace | null = null;
                    let importedCount = 0;
                    const errors: string[] = [];
                    try {
                      for (const pid of bitSelectedIds) {
                        const prof = bitStatus.profiles.find((p) => p.id === pid);
                        if (!prof) continue;
                        const cleanName = (prof.name || `比特窗口#${prof.seq}`).trim().slice(0, 40);
                        try {
                          latestWs = await window.desktop.saveShop(
                            bitShopInput(cleanName, platform, prof, bitStatus.apiUrl),
                          );
                          importedCount += 1;
                        } catch (e) {
                          errors.push(`${cleanName}：${(e as Error).message}`);
                        }
                      }
                      if (latestWs) onWorkspaceUpdated?.(latestWs);
                      if (importedCount > 0) {
                        onNotice?.(
                          `已从比特一键导入 ${importedCount} 家${meta.label}店铺（免密码浏览器态）`,
                        );
                      }
                      if (errors.length) {
                        setBitImportError(errors.slice(0, 3).join('；'));
                      } else {
                        setBitImportOpen(false);
                      }
                    } finally {
                      setBitImporting(false);
                    }
                  }}
                >
                  {bitImporting ? '正在导入…' : `一键免密导入（${bitSelectedIds.length}）`}
                </button>
              </div>
            </>
          }
        >
          <div className="modal-body">
            <div className="bit-import-list">
              {bitStatus.profiles.map((prof) => {
                const alreadyBound = all.some((s) => s.browserProfile?.profileId === prof.id);
                const checked = bitSelectedIds.includes(prof.id);
                return (
                  <label
                    key={prof.id}
                    className={`bit-import-row ${alreadyBound ? 'bound' : ''} ${checked ? 'checked' : ''}`}
                  >
                    <input
                      type="checkbox"
                      disabled={alreadyBound || !prof.cdpSupported || bitImporting}
                      checked={alreadyBound || checked}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setBitSelectedIds((prev) =>
                            prev.includes(prof.id) ? prev : [...prev, prof.id],
                          );
                        } else {
                          setBitSelectedIds((prev) => prev.filter((id) => id !== prof.id));
                        }
                      }}
                    />
                    <span className="bit-import-seq">#{prof.seq}</span>
                    <span className="bit-import-info">
                      <strong>{prof.name || `窗口 #${prof.seq}`}</strong>
                      <small>{prof.remark || `Chrome ${prof.coreVersion || ''}`}</small>
                    </span>
                    <span className={`bit-import-tag ${alreadyBound ? 'ok' : ''}`}>
                      {alreadyBound ? '已绑定' : !prof.cdpSupported ? '非 Chrome' : '可导入'}
                    </span>
                  </label>
                );
              })}
            </div>
            {bitImportError ? (
              <div className="error-message" role="alert">
                {bitImportError}
              </div>
            ) : null}
          </div>
        </Modal>
      ) : null}
      {removingShop ? (
        <Modal
          title="删除店铺"
          subtitle="此操作仅移除本机店铺记录，不会影响商家后台数据"
          onClose={() => {
            if (!removingBusy) {
              setRemovingShop(null);
              setRemoveError('');
            }
          }}
          busy={removingBusy}
          footer={
            <>
              <span className="footer-note">商品资料与历史执行记录都会保留</span>
              <div className="button-group">
                <button
                  type="button"
                  className="button"
                  disabled={removingBusy}
                  onClick={() => {
                    setRemovingShop(null);
                    setRemoveError('');
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="button danger-primary"
                  disabled={removingBusy}
                  onClick={async () => {
                    setRemovingBusy(true);
                    setRemoveError('');
                    try {
                      await onRemove(removingShop);
                      setRemovingShop(null);
                    } catch (err) {
                      setRemoveError((err as Error).message || '删除失败，请重试');
                    } finally {
                      setRemovingBusy(false);
                    }
                  }}
                >
                  <Trash2 size={14} strokeWidth={1.75} />
                  {removingBusy ? '正在删除…' : '确认删除'}
                </button>
              </div>
            </>
          }
        >
          <div className="modal-body confirm-delete-body">
            <div className="confirm-delete-banner">
              <span className="confirm-delete-icon" aria-hidden="true">
                <Trash2 size={18} strokeWidth={1.75} />
              </span>
              <div>
                <strong>确认删除「{removingShop.name}」？</strong>
                <p>
                  登录账号 <code>{maskAccount(removingShop.account)}</code>{' '}
                  及本机加密凭据将被移除；已保存的商品资料与历史执行记录不受影响。
                </p>
              </div>
            </div>
            {removeError ? <p className="env-check-error">{removeError}</p> : null}
          </div>
        </Modal>
      ) : null}
    </>
  );
}
