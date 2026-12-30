import { useRef, useState } from 'react';
import { ArrowRight, FileInput, LoaderCircle, Square, Link2, RefreshCw } from 'lucide-react';
import type { Product } from '../types';
import { LinkItemDetails } from './LinkItemDetails';
import { PLATFORM_IDS, type PlatformId, platformMeta } from '../platforms';
import {
  DEFAULT_LINK_STOCK,
  recentLinkDefaults,
  sourceKey,
  parseProductLink,
  priceSummary,
  sourceNames,
  splitProductLinks,
  toTargetProduct,
  makeTransferBatch,
  type TargetDefaults,
  type LinkItem,
} from '../product-links';
import type { SourceItem } from '../link-data';
import { webDebug, webDrafts } from '../dev-mode';

type Job = {
  input: string | SourceItem;
  status: 'waiting' | 'reading' | 'done' | 'failed' | 'duplicate';
  item?: LinkItem;
  message?: string;
  checked: boolean;
  elapsedMs?: number;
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
  const [compact, setCompact] = useState(false);
  const [more, setMore] = useState<TargetDefaults>({});
  const [target, setTarget] = useState<PlatformId>(webDrafts ? 'taobao' : 'pdd');
  const [preview, setPreview] = useState<LinkItem>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [stock, setStock] = useState(DEFAULT_LINK_STOCK);
  const [category, setCategory] = useState('');
  const [reference, setReference] = useState('');
  const [shipping, setShipping] = useState('');
  const [freight, setFreight] = useState('');
  const [originProvince, setOriginProvince] = useState('');
  const [originCity, setOriginCity] = useState('');
  const recent = recentLinkDefaults(products, target);
  const [matchDownloads, setMatchDownloads] = useState(true);
  const [useBrowser, setUseBrowser] = useState(false);
  const [downloadDts, setDownloadDts] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const stopped = useRef(false);
  const cancelling = useRef<Promise<void> | null>(null);
  const stop = () => {
    if (stopped.current) return;
    stopped.current = true;
    setNotice('已停止安排新商品，已完成的结果会保留。');
    // 还在浏览器中解析文件时没有发出采集请求，不取消其他页面的采集。
    if (jobs.some((job) => job.status === 'reading')) {
      cancelling.current = window.desktop.cancelProductLink().catch(() => {
        setNotice('已停止安排新商品，未能取消当前请求，正在等待当前读取结束。');
      });
    }
  };
  const picked = jobs.filter((j) => j.checked && j.item);
  const done = jobs.filter((j) => j.item);
  const run = async (batch: Job[]) => {
    if (stopped.current) return;
    setBusy(true);
    let rows = batch;
    setJobs(rows);
    const parallel = webDrafts && !useBrowser;
    const lanes = rows.map(({ input }) => {
      if (!parallel) return '*';
      try {
        return sourceKey(
          typeof input === 'string' ? parseProductLink(input).platform : input.platform,
        );
      } catch {
        return 'invalid';
      }
    });
    const inFlight = new Set<string>();
    const work = async () => {
      while (!stopped.current) {
        const i = rows.findIndex((row, n) => row.status === 'waiting' && !inFlight.has(lanes[n]));
        if (i < 0) return;
        const job = rows[i],
          started = performance.now();
        inFlight.add(lanes[i]);
        const patch = (values: Partial<Job>) => {
          rows = rows.map((entry, n) => (n === i ? { ...entry, ...values } : entry));
          setJobs(rows);
        };
        patch({ status: 'reading', message: '', elapsedMs: undefined });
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
              (r.item.sourceSku || r.item.goodsId) === (item.sourceSku || item.goodsId) &&
              sourceKey(r.item.platform) === sourceKey(item.platform),
          );
          patch(
            duplicate
              ? { status: 'duplicate', message: '这件商品已在本批次中' }
              : { item, status: 'done', checked: !stopped.current },
          );
        } catch (e) {
          patch({ status: 'failed', message: (e as Error).message });
        } finally {
          inFlight.delete(lanes[i]);
          patch({ elapsedMs: Math.round(performance.now() - started) });
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: parallel ? 2 : 1 }, work));
      if (webDrafts && rows.some((r) => r.item) && !stopped.current) setCompact(true);
    } finally {
      await cancelling.current;
      cancelling.current = null;
      setBusy(false);
    }
  };
  const start = async (files?: File[]) => {
    stopped.current = false;
    setNotice('');
    setBusy(true);
    try {
      let inputs: (string | SourceItem)[] = [];
      if (files || text.trim().startsWith('{')) {
        const { parseLinkPackage, readDtsWorkbook, mergeSourceItems, itemKey } =
          await import('../link-data');
        const items = new Map<string, SourceItem>();
        const add = (p: SourceItem) => {
          const key = itemKey(p),
            old = items.get(key);
          items.set(key, old ? mergeSourceItems(old, p) : p);
        };
        if (files)
          for (const f of files) {
            if (stopped.current) return;
            const limit = /\.xlsx$/i.test(f.name) ? 80 : 20;
            if (f.size > limit * 1024 * 1024) throw Error('数据包须小于 ' + limit + ' MB');
            const data = /\.xlsx$/i.test(f.name)
              ? await readDtsWorkbook(new Uint8Array(await f.arrayBuffer()))
              : parseLinkPackage(await f.text());
            if (stopped.current) return;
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
      if (!stopped.current) setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const review = () => {
    if (stock && !/^\d{1,8}$/.test(stock)) return setNotice('库存须为 0 至 99999999 之间的整数');
    if (webDrafts && !stock.trim()) return setNotice('请明确填写目标库存，可填 0');
    const defaults = {
      stock,
      category,
      freight,
      originProvince,
      originCity,
      autoCategory: webDrafts,
      reference,
      shipping,
    };
    try {
      const items = picked.map((j) => j.item!);
      onReview(
        webDrafts
          ? makeTransferBatch(items, { [target]: defaults, ...more }, stock)
          : items.map((item) => toTargetProduct(item, target, defaults)),
      );
    } catch (e) {
      setNotice((e as Error).message);
    }
  };
  return (
    <div
      className={
        'collection-workspace link-collect' + (webDrafts && done.length ? ' has-inputs' : '')
      }
    >
      {preview && <LinkItemDetails item={preview} onClose={() => setPreview(undefined)} />}
      <section id="link-request" className="link-input" hidden={compact && !busy}>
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
            导入商品 Excel（含店透视）
          </button>
          <small>只采集可访问的商品，请确认有权使用图文素材。</small>
          {busy ? (
            <button className="button" onClick={stop}>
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
      {compact && !busy && notice && (
        <p role="status" className="link-feedback">
          {notice}
        </p>
      )}
      <div className="link-summary">
        {webDrafts && done.length > 0 && !busy && (
          <button
            type="button"
            className="text-button"
            aria-controls="link-request"
            aria-expanded={!compact}
            onClick={() => setCompact(!compact)}
          >
            {compact ? '修改链接 / 继续导入' : '收起链接'}
          </button>
        )}
        <strong>
          采集结果 {done.length} / {jobs.length}
        </strong>
        {busy ? <LoaderCircle className="spin" size={16} /> : null}
        {!busy && jobs.some((j) => ['failed', 'waiting'].includes(j.status)) ? (
          <button
            className="text-button"
            disabled={disabled}
            onClick={() => {
              stopped.current = false;
              setNotice('');
              void run(jobs.map((j) => (j.status === 'failed' ? { ...j, status: 'waiting' } : j)));
            }}
          >
            <RefreshCw size={14} />
            重试未完成
          </button>
        ) : null}
        <span>已选 {picked.length} 件</span>
      </div>
      {jobs.length ? (
        <div className="link-results">
          {jobs.map(({ item, input, status, checked, message, elapsedMs }, i) => (
            <div className="link-row" key={i}>
              <label className="link-result-check">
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
                      ? `${sourceNames[item.platform]} · ${item.sourceSku || item.goodsId}　${item.via === 'dts' ? '店透视下载记录' : item.via === 'file' ? '导入表格' : item.via === 'extension' ? '已连接浏览器' : '商品页'}　主图 ${item.main.length}　详情图 ${item.detail.length}　规格 ${item.variants.length}　有图规格 ${item.variants.filter((v) => v.image).length}　价格 ${item.variants.length ? item.variants.filter((v) => v.price).length : item.price ? 1 : 0} 项　属性 ${item.attributes?.length || 0}`
                      : status === 'reading'
                        ? '读取商品与图片中…'
                        : message || '等待采集'}
                  </small>
                  {elapsedMs !== undefined && (
                    <small>采集 {(elapsedMs / 1000).toFixed(2)} 秒</small>
                  )}
                  {item?.sourceSku && (
                    <small>
                      当前 SKU　{item.sourceSku}
                      {item.variants
                        .find((v) => v.sourceId === item.sourceSku)
                        ?.options.map((o) => ' · ' + o.name + ' ' + o.value)
                        .join('')}
                      {item.price && ' · ¥' + item.price}
                    </small>
                  )}
                  {item && (item.sourceCategory || item.sourceCategoryId) ? (
                    <small>
                      来源类目　{item.sourceCategory || '名称待核对'}
                      {item.sourceCategoryId && ' · ID ' + item.sourceCategoryId}
                      {item.categorySource && ' · ' + item.categorySource}
                    </small>
                  ) : null}
                  {item?.warnings.length ? (
                    <small className="link-warning">{item.warnings.join('；')}</small>
                  ) : null}
                </div>
              </label>
              {item ? (
                <button type="button" className="button" onClick={() => setPreview(item)}>
                  核对明细
                </button>
              ) : (
                <span>
                  {status === 'failed' ? '未读到' : status === 'duplicate' ? '已跳过' : ''}
                </span>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className="link-placeholder">
          可导入五平台商品导出表。淘宝和天猫也可同时选择店透视列表和数据包，按商品 ID
          合并类目、图片和规格。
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
      {webDrafts && done.length > 0 && (
        <details className="extra-markets">
          <summary>
            同时搬到其他平台
            {Object.keys(more).length ? ' · 已加选 ' + Object.keys(more).length + ' 个平台' : ''}
          </summary>
          <p>同一份商品分别生成目标资料。各平台单独匹配类目，价格和库存沿用本批设置。</p>
          {PLATFORM_IDS.filter((id) => id !== target).map((id) => {
            const config = more[id];
            const change = (key: string, value: string) =>
              setMore((old) => ({ ...old, [id]: { ...old[id], [key]: value } }));
            const label = platformMeta(id).label;
            return (
              <div className="extra-market" key={id}>
                <label>
                  <input
                    type="checkbox"
                    checked={!!config}
                    onChange={(e) => {
                      const next = { ...more };
                      if (e.target.checked) next[id] = {};
                      else delete next[id];
                      setMore(next);
                    }}
                  />
                  {label}
                </label>
                {config && (
                  <>
                    <input
                      aria-label={label + '类目'}
                      value={config.category || ''}
                      placeholder="自动匹配类目"
                      onChange={(e) => change('category', e.target.value)}
                    />
                    <input
                      aria-label={label + '运费模板'}
                      value={config.freight || ''}
                      placeholder="运费模板"
                      onChange={(e) => change('freight', e.target.value)}
                    />
                    {id === 'taobao' && (
                      <>
                        <input
                          aria-label="淘宝发货省份"
                          value={config.originProvince || ''}
                          placeholder="发货省份"
                          onChange={(e) => change('originProvince', e.target.value)}
                        />
                        <input
                          aria-label="淘宝发货城市"
                          value={config.originCity || ''}
                          placeholder="发货城市"
                          onChange={(e) => change('originCity', e.target.value)}
                        />
                      </>
                    )}
                    {id === 'pdd' && (
                      <>
                        <input
                          aria-label="拼多多参考价"
                          inputMode="decimal"
                          value={config.reference || ''}
                          placeholder="参考价"
                          onChange={(e) => change('reference', e.target.value)}
                        />
                        <select
                          aria-label="拼多多发货承诺"
                          value={config.shipping || ''}
                          onChange={(e) => change('shipping', e.target.value)}
                        >
                          <option value="">发货承诺</option>
                          <option>24小时</option>
                          <option>48小时</option>
                        </select>
                      </>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </details>
      )}
      <section className="link-target">
        <label>
          上架平台
          <select
            value={target}
            onChange={(e) => {
              setTarget(e.target.value as PlatformId);
              setMore({});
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
            placeholder={
              webDrafts
                ? '留空逐件自动匹配'
                : target === 'taobao'
                  ? '留空沿用淘系来源类目'
                  : '可稍后逐件填'
            }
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
        {target === 'pdd' && (
          <>
            <label>
              参考价（元）
              <input
                value={reference}
                inputMode="decimal"
                placeholder="高于单买价"
                onChange={(e) => setReference(e.target.value)}
              />
            </label>
            <label>
              发货承诺
              <select value={shipping} onChange={(e) => setShipping(e.target.value)}>
                <option value="">请选择</option>
                <option>24小时</option>
                <option>48小时</option>
              </select>
            </label>
          </>
        )}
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
          {Object.keys(more).length
            ? '核对 ' + picked.length * (1 + Object.keys(more).length) + ' 份资料并选店'
            : '核对商品并选店'}{' '}
          <ArrowRight size={15} />
        </button>
        {webDrafts && (
          <span className="transfer-rule">
            类目留空逐件匹配，手填应用于本批。物流留空时查找本店已核验设置。各款沿用来源售价，库存按上方数量填写。只存草稿。
          </span>
        )}
      </section>
    </div>
  );
}
