import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FolderOpen, LoaderCircle, Search } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { platformMeta } from '../platforms';
import { usesBrowserLogin } from '../domain';
import type { CollectionBatchShop, CollectionBatchState, Shop } from '../types';
import './collection-batch.css';

const labels: Record<CollectionBatchShop['status'], string> = {
  idle: '等待',
  queued: '排队中',
  listing: '读取中',
  ready: '已读取',
  exporting: '导出中',
  done: '已导出',
  error: '未完成',
  cancelled: '已停止',
  stopping: '正在停止',
};
const stoppable = (row: CollectionBatchShop) =>
  ['queued', 'listing', 'exporting'].includes(row.status);
const pageSize = 20;

export function CollectionBatchDialog({
  choices,
  onClose,
}: {
  choices: Shop[];
  onClose: () => void;
}) {
  const [batch, setBatch] = useState<CollectionBatchState>();
  const [sources, setSources] = useState(new Set<string>());
  const [items, setItems] = useState(new Map<string, Set<string>>());
  const [focus, setFocus] = useState('');
  const [choosing, setChoosing] = useState(true);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState('');
  const latest = useRef({ id: '', revision: -1 });
  function view(id: string) {
    setFocus(id);
    setQuery('');
    setPage(0);
  }
  useEffect(() => {
    let alive = true;
    const accept = (next: CollectionBatchState) => {
      if (!alive || next.revision < latest.current.revision) return;
      if (next.batchId !== latest.current.id) {
        setItems(new Map());
        setSources(new Set(next.shops.map((s) => s.shopId)));
        setChoosing(!next.shops.length);
        view(next.shops[0]?.shopId || '');
      }
      latest.current = { id: next.batchId, revision: next.revision };
      setBatch(next);
    };
    const off = window.desktop.onCollectionBatchChanged(accept);
    void window.desktop
      .collectionBatchState()
      .then(accept)
      .catch((e) => {
        if (alive) setError(e.message);
      });
    return () => {
      alive = false;
      off();
    };
  }, []);

  const rows = batch?.shops ?? [];
  const current = rows.find((s) => s.shopId === focus) ?? rows[0];
  const selection = items.get(current?.shopId) ?? new Set<string>();
  const term = query.trim().toLowerCase();
  const goods = (current?.goods || []).filter(
    (g) => !term || g.title.toLowerCase().includes(term) || g.goodsId.includes(term),
  );
  const last = Math.max(0, Math.ceil(goods.length / pageSize) - 1);
  const index = Math.min(last, page);
  const visible = goods.slice(index * pageSize, (index + 1) * pageSize);
  const selections = rows
    .map((s) => ({ shopId: s.shopId, ids: [...(items.get(s.shopId) || [])] }))
    .filter((s) => s.ids.length);
  const total = selections.reduce((n, s) => n + s.ids.length, 0);
  const busy = requesting || !!batch?.active;
  const eligible = choices.filter(
    (shop) => shop.credentialsSaved || usesBrowserLogin(shop) || shop.platform === 'douyin',
  );
  function pick(ids: string[], on: boolean) {
    if (!current) return;
    const next = new Set(selection);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    if (next.size > 50) {
      setError('每家店一次最多导出 50 件商品，请减少勾选数量。');
      return;
    }
    setError('');
    setItems((old) => new Map(old).set(current.shopId, next));
  }
  async function run() {
    if (!batch || busy) return;
    setError('');
    setRequesting(true);
    try {
      if (choosing) await window.desktop.listCollectionBatch([...sources]);
      else await window.desktop.exportCollectionBatch({ batchId: batch.batchId, selections });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRequesting(false);
    }
  }
  function stop(id?: string) {
    void window.desktop.cancelCollectionBatch(id).catch((e) => setError(e.message));
  }
  return (
    <Modal
      title="多店采集"
      className="batch-collection"
      busy={busy}
      onClose={onClose}
      subtitle={`最多 ${batch?.limit ?? '…'} 店同时采集。共享同一浏览器窗口的店铺依次执行。`}
      footer={
        <>
          {error ? (
            <span className="batch-error" role="alert">
              {error}
            </span>
          ) : (
            <span className="footer-note" aria-live="polite">
              {choosing
                ? '已选 ' + sources.size + ' 家店'
                : busy
                  ? '正在处理 ' + rows.filter(stoppable).length + ' 家店'
                  : '已选 ' + selections.length + ' 家店 · ' + total + ' 件商品'}
            </span>
          )}
          <div className="button-group">
            {busy ? (
              <button
                type="button"
                className="button"
                disabled={!batch?.active}
                onClick={() => stop()}
              >
                全部停止
              </button>
            ) : (
              <>
                {batch?.hasFolder && (
                  <button
                    type="button"
                    className="button"
                    onClick={() =>
                      void window.desktop
                        .openCollectionBatchFolder()
                        .catch((e) => setError(e.message))
                    }
                  >
                    <FolderOpen size={15} />
                    打开目录
                  </button>
                )}
                {!!rows.length && (
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      setError('');
                      setChoosing((v) => !v);
                    }}
                  >
                    {choosing ? '返回商品' : '重新选店'}
                  </button>
                )}
                <button
                  className="button primary"
                  type="button"
                  disabled={!batch || (choosing ? !sources.size : !total)}
                  onClick={() => void run()}
                >
                  {choosing ? '读取在售列表' : '按店导出'}
                </button>
              </>
            )}
          </div>
        </>
      }
    >
      <div className="modal-body batch-body">
        {choosing ? (
          <section className="batch-pick">
            <div className="batch-toolbar">
              <h3>选择来源店铺</h3>
              <button
                type="button"
                className="text-button"
                disabled={busy || !eligible.length}
                onClick={() =>
                  setSources(
                    new Set(eligible.length === sources.size ? [] : eligible.map((s) => s.id)),
                  )
                }
              >
                {eligible.length && eligible.length === sources.size
                  ? '清空选择'
                  : '选择全部可用店铺'}
              </button>
            </div>
            {choices.map((shop) => {
              const ready = eligible.includes(shop);
              const profile = shop.browserProfile;
              const channel =
                profile?.provider === 'bitbrowser'
                  ? '比特窗口 · ' + (profile.profileName || profile.profileSeq || profile.profileId)
                  : profile?.provider === 'order-collector'
                    ? '采集浏览器'
                    : '系统浏览器';
              return (
                <label className="batch-choice" key={shop.id}>
                  <input
                    type="checkbox"
                    disabled={busy || !ready}
                    aria-label={'选择' + shop.name}
                    checked={sources.has(shop.id)}
                    onChange={(e) => {
                      const next = new Set(sources);
                      if (e.target.checked) next.add(shop.id);
                      else next.delete(shop.id);
                      setSources(next);
                    }}
                  />
                  <span>{shop.name}</span>
                  <small>{platformMeta(shop.platform).label}</small>
                  <small title={channel}>{ready ? channel : '请先核对登录方式'}</small>
                </label>
              );
            })}
            <p className="batch-caption">
              先读取在售列表，再逐店勾选要导出的商品。每家店单独生成 Excel 或压缩包，最多 50 件。
            </p>
          </section>
        ) : (
          <div className="batch-split">
            <div className="batch-sources" aria-label="各店采集进度">
              {rows.map((row) => (
                <article key={row.shopId} className={row === current ? 'current' : ''}>
                  <button
                    type="button"
                    className="batch-view"
                    aria-label={'查看' + row.shopName}
                    aria-pressed={row === current}
                    onClick={() => view(row.shopId)}
                  >
                    <strong>{row.shopName}</strong>
                    <span>
                      {platformMeta(row.platform).label} · {labels[row.status]} · {row.count} 件
                    </span>
                    {!!items.get(row.shopId)?.size && (
                      <span>已选 {items.get(row.shopId)?.size} 件</span>
                    )}
                    {row.status === 'exporting' && (
                      <progress value={row.completed} max={row.total || 1} />
                    )}
                  </button>
                  {stoppable(row) && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => stop(row.shopId)}
                      aria-label={'停止' + row.shopName}
                    >
                      停止
                    </button>
                  )}
                </article>
              ))}
            </div>
            {current && (
              <section className="batch-products">
                <div className="batch-toolbar">
                  <h3>{current.shopName}</h3>
                  <small>已选 {selection.size} / 50</small>
                </div>
                <p
                  className={current.status === 'error' ? 'batch-error' : 'batch-caption'}
                  role="status"
                >
                  {busy && stoppable(current) && <LoaderCircle className="spin" size={14} />}
                  {current.message}
                  {!busy && current.count > 0 && !current.completeList
                    ? ' · 列表未完整，只显示已确认商品'
                    : ''}
                </p>
                {!busy && current.goods?.length ? (
                  <>
                    <div className="batch-toolbar batch-search">
                      <label>
                        <Search size={15} />
                        <input
                          type="search"
                          value={query}
                          aria-label="搜索本店商品"
                          placeholder="搜索标题或商品编号"
                          onChange={(e) => {
                            setQuery(e.target.value);
                            setPage(0);
                          }}
                        />
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          checked={
                            !!visible.length && visible.every((g) => selection.has(g.goodsId))
                          }
                          disabled={!visible.length}
                          onChange={(e) =>
                            pick(
                              visible.map((g) => g.goodsId),
                              e.target.checked,
                            )
                          }
                        />
                        全选本页
                      </label>
                    </div>
                    <div className="batch-goods" key={current.shopId + '-' + index}>
                      {visible.map((g) => (
                        <label className="batch-good" key={g.goodsId}>
                          <input
                            type="checkbox"
                            aria-label={'选择' + g.title}
                            checked={selection.has(g.goodsId)}
                            onChange={(e) => pick([g.goodsId], e.target.checked)}
                          />
                          <span>
                            <strong title={g.title}>{g.title}</strong>
                            <small>
                              {g.goodsId}
                              {g.message ? ' · ' + g.message : ''}
                            </small>
                          </span>
                          <small>{g.price}</small>
                        </label>
                      ))}
                      {!visible.length && <p className="batch-caption">没有匹配的商品</p>}
                    </div>
                    {last > 0 && (
                      <div className="batch-pages">
                        <button
                          className="icon-button"
                          type="button"
                          disabled={!index}
                          aria-label="上一页"
                          onClick={() => setPage(index - 1)}
                        >
                          <ChevronLeft size={16} />
                        </button>
                        {index + 1} / {last + 1}
                        <button
                          className="icon-button"
                          type="button"
                          disabled={index >= last}
                          aria-label="下一页"
                          onClick={() => setPage(index + 1)}
                        >
                          <ChevronRight size={16} />
                        </button>
                      </div>
                    )}
                  </>
                ) : null}
              </section>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
