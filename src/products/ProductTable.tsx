import { useState, useRef, useEffect, useMemo, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { Boxes } from 'lucide-react';
import type { Product, Task } from '../types';
import { lowestPrice, missingSkuImages } from '../domain';
import { platformMeta, PLATFORM_ORDER, type PlatformId } from '../platforms';
import { indexProducts, latestProductTasks } from '../product-list';
import { taskStatusLabel } from '../task-progress';
import { Status } from '../ui/Status';

type Props = {
  rows: Product[];
  catalog: ReturnType<typeof indexProducts>;
  tasks: Task[];
  checkedIds: ReadonlySet<string>;
  shareMode: boolean;
  exportingId: string;
  updatingPlatformId: string;
  running: boolean;
  deleting: boolean;
  toggle: (ids: string[], checked: boolean) => void;
  onPreview: (product: Product) => void;
  onRecent: (id: string) => void;
  onChangePlatform: (product: Product, target: PlatformId) => void;
  onEdit: (product: Product) => void;
  onExport: (product: Product) => void;
  onRemove: (product: Product) => void;
  onNotice: (text: string) => void;
};
export function ProductTable({
  rows,
  catalog,
  tasks,
  checkedIds,
  shareMode,
  exportingId,
  updatingPlatformId,
  running,
  deleting,
  toggle,
  onPreview,
  onRecent,
  onChangePlatform,
  onEdit,
  onExport,
  onRemove,
  onNotice,
}: Props) {
  const checkableRows = shareMode ? rows : rows.filter((p) => catalog.readyIds.has(p.id));
  const findLatest = useMemo(() => latestProductTasks(tasks), [tasks]);
  const [copiedCode, setCopiedCode] = useState('');
  const copiedTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);
  const menuRef = useRef<HTMLDivElement>(null);
  const [platformMenu, setPlatformMenu] = useState<{
    product: Product;
    current: PlatformId;
    top: number;
    anchorTop: number;
    left: number;
  } | null>(null);
  useEffect(() => {
    if (!platformMenu) return;
    const close = () => setPlatformMenu(null);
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
  }, [platformMenu]);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!platformMenu || !menu) return;
    if (!rows.includes(platformMenu.product) || running) {
      setPlatformMenu(null);
      return;
    }
    const rect = menu.getBoundingClientRect();
    if (rect.bottom > window.innerHeight - 8)
      menu.style.top = Math.max(8, platformMenu.anchorTop - rect.height - 6) + 'px';
    if (rect.right > window.innerWidth - 8)
      menu.style.left = Math.max(8, window.innerWidth - rect.width - 8) + 'px';
  }, [platformMenu, rows, running]);
  return (
    <>
      <div className="table-scroll library-table-wrap">
        <table className="products-table">
          <thead>
            <tr>
              <th className="check-cell">
                <input
                  type="checkbox"
                  aria-label={shareMode ? '选择本页要导出的商品' : '选择本页本机检查通过的商品'}
                  checked={
                    checkableRows.length > 0 && checkableRows.every((p) => checkedIds.has(p.id))
                  }
                  disabled={!checkableRows.length || (shareMode && !!exportingId)}
                  onChange={(e) =>
                    toggle(
                      checkableRows.map((p) => p.id),
                      e.target.checked,
                    )
                  }
                />
              </th>
              <th>商品信息</th>
              <th>价格与规格</th>
              <th>资料状态</th>
              <th className="align-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const { target, enabled, issues } = catalog.details.get(p.id)!;
              const platform = platformMeta(target);
              const missingImages = missingSkuImages(p, target).length;
              const image = p.images[p.main[0]];
              const recent = findLatest(p, target);
              const isChecked = checkedIds.has(p.id) && (shareMode || (!issues.length && enabled));
              return (
                <tr key={p.id} className={isChecked ? 'selected' : undefined}>
                  <td className="check-cell">
                    <input
                      type="checkbox"
                      aria-label={`选择 ${p.title || p.code}`}
                      checked={isChecked}
                      disabled={shareMode ? !!exportingId : !!issues.length || !enabled}
                      onChange={(e) => toggle([p.id], e.target.checked)}
                    />
                  </td>
                  <td>
                    <div className="product-info">
                      {image ? (
                        <button
                          type="button"
                          className="product-thumb-btn"
                          title="点击查看大图"
                          aria-label={`查看大图 ${p.title || p.code}`}
                          onClick={() => onPreview(p)}
                        >
                          <img src={image.url} alt={p.title} width={48} height={48} />
                        </button>
                      ) : (
                        <span className="product-placeholder">
                          <Boxes size={18} strokeWidth={1.5} />
                        </span>
                      )}
                      <div className="product-meta">
                        <strong>{p.title || '商品标题待补充'}</strong>
                        <div className="product-sub">
                          <button
                            type="button"
                            className="product-code-btn"
                            title="点击复制商品编码"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(p.code);
                                setCopiedCode(p.id);
                                clearTimeout(copiedTimer.current);
                                copiedTimer.current = window.setTimeout(
                                  () => setCopiedCode(''),
                                  1400,
                                );
                              } catch {
                                onNotice('复制失败，请手动复制商品编码');
                              }
                            }}
                          >
                            {copiedCode === p.id ? '已复制' : p.code}
                          </button>
                          <button
                            type="button"
                            className={`platform-chip-btn platform-${target}`}
                            aria-label={`设置 ${p.title || p.code} 的目标平台`}
                            aria-haspopup="menu"
                            aria-expanded={platformMenu?.product.id === p.id}
                            title="点击设置目标平台"
                            disabled={updatingPlatformId === p.id || running}
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              setPlatformMenu((prev) =>
                                prev?.product.id === p.id
                                  ? null
                                  : {
                                      product: p,
                                      current: target,
                                      top: rect.bottom + 6,
                                      anchorTop: rect.top,
                                      left: rect.left,
                                    },
                              );
                            }}
                          >
                            {platform.label}
                          </button>
                          {recent?.shopName ? (
                            <button
                              type="button"
                              onClick={() => onRecent(recent.id)}
                              aria-label={
                                '查看最近任务 · ' +
                                (p.title || p.code) +
                                ' · ' +
                                recent.shopName +
                                ' · ' +
                                taskStatusLabel(recent)
                              }
                              className="product-last-shop"
                              title={`最近任务 · ${recent.shopName}`}
                            >
                              {taskStatusLabel(recent)} · {recent.shopName}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div className="price">
                      <strong>{lowestPrice(p)}</strong>
                      <span>{p.skus.length} 个规格</span>
                    </div>
                  </td>
                  <td>
                    {enabled ? (
                      <Status
                        complete={!issues.length && !missingImages}
                        note={!issues.length && missingImages ? '规格图待确认' : undefined}
                      />
                    ) : (
                      <span className="status neutral">{platform.label}暂未开放</span>
                    )}
                    <span className="cell-detail">
                      {issues.length
                        ? `${issues.length} 项待处理`
                        : `${p.main.length} 张主图 · ${p.detail.length} 张详情图`}
                    </span>
                  </td>
                  <td className="align-right">
                    <div className="row-actions">
                      <button className="button row-action-btn" onClick={() => onEdit(p)}>
                        编辑资料
                      </button>
                      <button
                        className="text-button row-export-btn"
                        disabled={!!exportingId}
                        title="导出含图 Excel"
                        onClick={() => onExport(p)}
                      >
                        {exportingId === p.id ? '导出中…' : '导出'}
                      </button>
                      <button
                        type="button"
                        className="text-button danger-link"
                        disabled={deleting || exportingId === p.id}
                        title="删除此商品资料"
                        onClick={() => onRemove(p)}
                      >
                        删除
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {platformMenu
        ? createPortal(
            <div
              ref={menuRef}
              className="platform-popover"
              role="menu"
              aria-label="选择目标平台"
              style={{ top: platformMenu.top, left: platformMenu.left }}
              onClick={(e) => e.stopPropagation()}
            >
              {PLATFORM_ORDER.map((id) => {
                const active = platformMenu.current === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    className={`platform-popover-item${active ? ' active' : ''}`}
                    onClick={() => {
                      const targetProduct = platformMenu.product;
                      setPlatformMenu(null);
                      if (id !== platformMenu.current) onChangePlatform(targetProduct, id);
                    }}
                  >
                    <span className={`platform-dot platform-${id}`} aria-hidden="true" />
                    <span>{platformMeta(id).label}</span>
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
