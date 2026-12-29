import { useRef, useState } from 'react';
import { ArrowRight, FileInput, LoaderCircle, Square, Link2, RefreshCw } from 'lucide-react';
import type { Product } from './types';
import { PLATFORM_IDS, type PlatformId, platformMeta } from './platforms';
import {
  DEFAULT_LINK_STOCK,
  recentLinkDefaults,
  sourceKey,
  priceSummary,
  sourceNames,
  splitProductLinks,
  toTargetProduct,
  type LinkItem,
} from './product-links';
import type { SourceItem } from './link-data';
import { webDebug } from './dev-mode';

type Job = {
  input: string | SourceItem;
  status: 'waiting' | 'reading' | 'done' | 'failed' | 'duplicate';
  item?: LinkItem;
  message?: string;
  checked: boolean;
};
export function LinkCollection({
  disabled,
  products,
  onReview,
}: {
  disabled: boolean;
  products: Product[];
  onReview: (p: Product[]) => void;
}) {
  const [text, setText] = useState('');
  const [target, setTarget] = useState<PlatformId>('pdd');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [stock, setStock] = useState(DEFAULT_LINK_STOCK);
  const [category, setCategory] = useState('');
  const [freight, setFreight] = useState('');
  const [originProvince, setOriginProvince] = useState('');
  const [originCity, setOriginCity] = useState('');
  const recent = recentLinkDefaults(products, target);
  const [matchDownloads, setMatchDownloads] = useState(true);
  const [useBrowser, setUseBrowser] = useState(false);
  const [downloadDts, setDownloadDts] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const stopped = useRef(false);
  const picked = jobs.filter((j) => j.checked && j.item);
  const done = jobs.filter((j) => j.item);
  const run = async (batch: Job[]) => {
    stopped.current = false;
    setBusy(true);
    let rows = batch;
    setJobs(rows);
    try {
      for (let i = 0; i < rows.length; i++) {
        if (stopped.current) break;
        const job = rows[i];
        if (job.status !== 'waiting') continue;
        const patch = (values: Partial<Job>) => {
          rows = rows.map((entry, n) => (n === i ? { ...entry, ...values } : entry));
          setJobs(rows);
        };
        patch({ status: 'reading', message: '' });
        try {
          const item = await window.desktop.collectProductLink({
            input: job.input,
            matchDownloads,
            useBrowser,
            downloadDts: useBrowser && matchDownloads && downloadDts,
          });
          const duplicate = rows.some(
            (r) =>
              r.item &&
              r.item.goodsId === item.goodsId &&
              sourceKey(r.item.platform) === sourceKey(item.platform),
          );
          patch(
            duplicate
              ? { status: 'duplicate', message: '这件商品已在本批次中' }
              : { item, status: 'done', checked: true },
          );
        } catch (e) {
          patch({ status: 'failed', message: (e as Error).message });
        }
      }
    } finally {
      setBusy(false);
    }
  };
  const start = async (files?: File[]) => {
    setNotice('');
    setBusy(true);
    try {
      let inputs: (string | SourceItem)[] = [];
      if (files || text.trim().startsWith('{')) {
        const { parseLinkPackage, readDtsWorkbook, mergeSourceItems, itemKey } =
          await import('./link-data');
        const items = new Map<string, SourceItem>();
        const add = (p: SourceItem) => {
          const key = itemKey(p),
            old = items.get(key);
          items.set(key, old ? mergeSourceItems(old, p) : p);
        };
        if (files)
          for (const f of files) {
            if (f.size > 20 * 1024 * 1024) throw Error('数据包须小于 20 MB');
            const data = /\.xlsx$/i.test(f.name)
              ? await readDtsWorkbook(new Uint8Array(await f.arrayBuffer()))
              : parseLinkPackage(await f.text());
            data.forEach(add);
          }
        else parseLinkPackage(text).forEach(add);
        inputs = [...items.values()];
      } else {
        const batch = splitProductLinks(text);
        inputs = batch.links;
        if (batch.duplicates) setNotice(`已合并 ${batch.duplicates} 条重复链接`);
      }
      if (!inputs.length || inputs.length > 50) throw Error('每次请选择 1–50 件商品');
      await run(inputs.map((input) => ({ input, status: 'waiting', checked: false })));
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const review = () => {
    if (stock && !/^\d{1,8}$/.test(stock)) return setNotice('库存须为 0 至 99999999 之间的整数');
    const defaults = { stock, category, freight, originProvince, originCity };
    onReview(picked.map((j) => toTargetProduct(j.item!, target, defaults)));
  };
  return (
    <div className="collection-workspace link-collect">
      <section className="link-input">
        <label htmlFor="link-text">
          <Link2 size={17} />
          商品链接<span>淘宝、天猫、京东、拼多多、抖音 · 最多 50 件</span>
        </label>
        <textarea
          id="link-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={busy}
          placeholder="每行粘贴一条商品链接，也可混贴多个平台的分享文案"
          rows={3}
        />
        <div className="link-options">
          <label>
            <input
              type="checkbox"
              checked={matchDownloads}
              disabled={busy}
              onChange={(e) => setMatchDownloads(e.target.checked)}
            />
            优先匹配下载目录中同编号的店透视数据包
          </label>
          {!webDebug && (
            <label>
              <input
                type="checkbox"
                checked={useBrowser}
                disabled={busy}
                onChange={(e) => setUseBrowser(e.target.checked)}
              />
              使用已连接的 Edge / Chrome（需 Kimi 扩展）
            </label>
          )}
          {useBrowser && matchDownloads ? (
            <label>
              <input
                type="checkbox"
                checked={downloadDts}
                disabled={busy}
                onChange={(e) => setDownloadDts(e.target.checked)}
              />
              无匹配表格时，尝试从店透视下载 Excel（淘宝 / 天猫）
            </label>
          ) : null}
        </div>
        <div className="link-actions">
          <input
            type="file"
            accept=".xlsx,.json"
            hidden
            multiple
            ref={file}
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              e.target.value = '';
              if (files.length) void start(files);
            }}
          />
          <button
            className="button"
            disabled={busy || disabled}
            onClick={() => file.current?.click()}
          >
            <FileInput size={16} />
            导入店透视 Excel
          </button>
          <small>只采集可访问的商品，请确认有权使用图文素材。</small>
          {busy ? (
            <button
              className="button"
              onClick={() => {
                stopped.current = true;
                void window.desktop.cancelProductLink();
              }}
            >
              <Square size={14} />
              停止
            </button>
          ) : (
            <button
              className="button primary"
              disabled={!text.trim() || disabled}
              onClick={() => void start()}
            >
              开始采集
            </button>
          )}
        </div>
        {notice ? <p role="status">{notice}</p> : null}
      </section>
      <div className="link-summary">
        <strong>
          采集结果 {done.length} / {jobs.length}
        </strong>
        {busy ? <LoaderCircle className="spin" size={16} /> : null}
        {!busy && jobs.some((j) => ['failed', 'waiting'].includes(j.status)) ? (
          <button
            className="text-button"
            onClick={() =>
              void run(jobs.map((j) => (j.status === 'failed' ? { ...j, status: 'waiting' } : j)))
            }
          >
            <RefreshCw size={14} />
            重试未完成
          </button>
        ) : null}
        <span>已选 {picked.length} 件</span>
      </div>
      {jobs.length ? (
        <div className="link-results">
          {jobs.map(({ item, input, status, checked, message }, i) => (
            <label className="link-row" key={i}>
              <input
                type="checkbox"
                checked={checked}
                disabled={!item || busy}
                onChange={(e) =>
                  setJobs(jobs.map((j, n) => (n === i ? { ...j, checked: e.target.checked } : j)))
                }
              />
              {item?.main[0] ? <img src={item.main[0].url} alt="" /> : <b>{i + 1}</b>}
              <div>
                <strong>
                  {item
                    ? item.title + '　' + priceSummary(item)
                    : typeof input === 'string'
                      ? input.split('?')[0]
                      : input.title}
                </strong>
                <small>
                  {item
                    ? `${sourceNames[item.platform]} · ${item.goodsId}　${item.via === 'dts' ? '店透视下载记录' : item.via === 'file' ? '导入表格' : item.via === 'extension' ? '已连接浏览器' : '商品页'}　主图 ${item.main.length}　详情图 ${item.detail.length}　规格 ${item.variants.length}　有图规格 ${item.variants.filter((v) => v.image).length}　价格 ${item.variants.length ? item.variants.filter((v) => v.price).length : item.price ? 1 : 0} 项　属性 ${item.attributes?.length || 0}`
                    : status === 'reading'
                      ? '读取商品与图片中…'
                      : message || '等待采集'}
                </small>
                {item?.warnings.length ? (
                  <small className="link-warning">{item.warnings.join('；')}</small>
                ) : null}
              </div>
              <span>
                {item
                  ? '待核对'
                  : status === 'failed'
                    ? '未读到'
                    : status === 'duplicate'
                      ? '已跳过'
                      : ''}
              </span>
            </label>
          ))}
        </div>
      ) : (
        <p className="link-placeholder">
          读取后可勾选商品，统一转换到目标平台。也可在店透视「商品图下载」中下载 Excel 后导入。
        </p>
      )}
      {recent ? (
        <div className="link-recent">
          <span>
            上次采集 · {platformMeta(target).label}　
            {[recent.category, recent.originProvince, recent.originCity, recent.freight]
              .filter(Boolean)
              .join(' / ')}
          </span>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              if (recent.category) setCategory(recent.category);
              if (recent.originProvince && recent.originCity) {
                setOriginProvince(recent.originProvince);
                setOriginCity(recent.originCity);
              }
              if (recent.freight) setFreight(recent.freight);
            }}
          >
            沿用上次
          </button>
        </div>
      ) : null}
      <section className="link-target">
        <label>
          上架平台
          <select
            value={target}
            onChange={(e) => {
              setTarget(e.target.value as PlatformId);
              setFreight('');
              setCategory('');
            }}
          >
            {PLATFORM_IDS.map((p) => (
              <option key={p} value={p}>
                {p === 'taobao' ? '淘宝 / 天猫' : platformMeta(p).label}
              </option>
            ))}
          </select>
        </label>
        <label>
          商品类目
          <input
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            placeholder="可稍后逐件填"
          />
        </label>
        <label>
          每个 SKU 库存（件）
          <input
            value={stock}
            onChange={(e) => setStock(e.target.value)}
            placeholder={`默认 ${DEFAULT_LINK_STOCK}`}
            inputMode="numeric"
          />
        </label>
        {target !== 'taobao' ? (
          <label>
            运费模板
            <input
              value={freight}
              onChange={(e) => setFreight(e.target.value)}
              placeholder="目标店铺的模板"
            />
          </label>
        ) : (
          <>
            <label>
              发货省份
              <input
                value={originProvince}
                onChange={(e) => setOriginProvince(e.target.value)}
                placeholder="省或直辖市"
              />
            </label>
            <label>
              发货城市
              <input
                value={originCity}
                onChange={(e) => setOriginCity(e.target.value)}
                placeholder="市"
              />
            </label>
          </>
        )}
        <button
          className="button primary"
          disabled={disabled || busy || !picked.length}
          onClick={review}
        >
          核对商品并选店 <ArrowRight size={15} />
        </button>
      </section>
    </div>
  );
}
