import { autoCategory } from '../category-match';
import { useId, useRef, useState } from 'react';
import { webDrafts } from '../dev-mode';
import { CheckCircle2, AlertCircle, ImagePlus, Plus, Trash2 } from 'lucide-react';
import type { Asset, ImageTarget, Product, Shop } from '../types';
import {
  applyImages,
  extraFields,
  fields,
  freightOptions,
  problems,
  productChanges,
  isStructuredProduct,
  isLinkProduct,
  isTaobaoProduct,
  isDouyinProduct,
  isJdProduct,
  missingSkuImages,
} from '../domain';
import { PictureEditor, SkuEditor } from './ProductEditors';
import { normalizePlatform, type PlatformId } from '../platforms';
import { Modal } from '../ui/Modal';
import { Status } from '../ui/Status';
import { InstallEditor } from './InstallEditor';
type EditorSection = 'basic' | 'skus' | 'images' | 'settings';
const editorSections: { id: EditorSection; label: string }[] = [
  { id: 'basic', label: '基本资料' },
  { id: 'skus', label: '规格与价格' },
  { id: 'images', label: '商品图片' },
  { id: 'settings', label: '发货与服务' },
];
export function Recognition({
  initial,
  existing,
  shops,
  onClose,
  onSaved,
}: {
  initial: Product[];
  existing: Product[];
  shops: Shop[];
  onClose: () => void;
  onSaved: (records: Product[]) => Promise<void>;
}) {
  const [products, setProducts] = useState(initial);
  const [section, setSection] = useState<EditorSection>('basic');
  const editorId = useId();
  const editorRef = useRef<HTMLFieldSetElement>(null);
  const chooseSection = (next: EditorSection) => {
    setSection(next);
    editorRef.current?.scrollTo({ top: 0 });
  };
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [exported, setExported] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [exportError, setExportError] = useState('');
  const [imageError, setImageError] = useState('');
  const [imageIssues, setImageIssues] = useState<string[]>([]);
  const [showImageIssues, setShowImageIssues] = useState(false);
  const p = products[index];
  /** 这条资料要去哪家店：优先按绑定的店铺记录，其次按资料里写的店铺名。 */
  const platformFor = (product: Product): PlatformId => {
    const shop =
      shops.find((s) => s.id === product.shopId) ||
      shops.find((s) => s.name.trim() === product.expectedShop.trim());
    if (shop) return normalizePlatform(shop.platform);
    if (isDouyinProduct(product)) return 'douyin';
    if (isTaobaoProduct(product)) return 'taobao';
    return isJdProduct(product) ? 'jd' : 'pdd';
  };
  const [reviewIssues, setReviewIssues] = useState(false);
  const [closing, setClosing] = useState(false);
  const [reviewUpdates, setReviewUpdates] = useState(false);
  const [choices, setChoices] = useState<
    Record<string, { existingId: string; action: 'update' | 'skip' }>
  >({});
  const [preview, setPreview] = useState<Asset | null>(null);
  const [originalSize, setOriginalSize] = useState(false);
  const conflicts = products.flatMap((product, index) => {
    const found = existing.find(
      (item) => item.code.trim() === product.code.trim() && item.id !== product.id,
    );
    return found ? [{ product, existing: found, index }] : [];
  });
  const choiceFor = (product: Product) => {
    const conflict = conflicts.find((c) => c.product.id === product.id);
    const choice = choices[product.id];
    return conflict && choice?.existingId === conflict.existing.id ? choice.action : undefined;
  };
  const kept = products.filter((product) => choiceFor(product) !== 'skip');
  const missingImageCount = kept.reduce(
    (count, product) => count + missingSkuImages(product, platformFor(product)).length,
    0,
  );
  const reports = products
    .map((product, index) => ({
      product,
      index,
      issues: problems(product, platformFor(product), webDrafts, true),
    }))
    .filter((report) => choiceFor(report.product) !== 'skip' && report.issues.length);
  const issues = reports.find((report) => report.index === index)?.issues || [];
  const incomplete = reports.length;
  const issueCount = reports.reduce((count, report) => count + report.issues.length, 0);
  const update = (fn: (p: Product) => Product) => {
    setExported(false);
    setExportError('');
    setImageError('');
    setImageIssues([]);
    setProducts((all) => all.map((item, i) => (i === index ? fn(item) : item)));
  };
  const field = (key: keyof Product, value: string) => update((p) => ({ ...p, [key]: value }));
  /**
   * 价格与参考价只给建议，绝不自动改数：导入的合法报价（39.9 / 49.99）保持原样，
   * 运营点按钮才应用，避免「只是打开编辑器」就把商品报价改了。
   */
  const priceHint = (() => {
    const highest = p.skus.reduce((max, sku) => {
      const value = Number(sku.single);
      return Number.isFinite(value) && value > max ? value : max;
    }, 0);
    const needsRound = p.skus.some(
      (sku) => /\.\d{3,}/.test(sku.group || '') || /\.\d{3,}/.test(sku.single || ''),
    );
    const reference = Number(p.reference);
    const referenceLow =
      platformFor(p) === 'pdd' &&
      highest > 0 &&
      !(Number.isFinite(reference) && reference > highest);
    return {
      needsRound,
      referenceLow,
      wantReference: String(Math.ceil(highest) + 10),
    };
  })();
  const roundPrices = () =>
    update((product) => ({
      ...product,
      skus: product.skus.map((sku) => {
        const group = /\.\d{3,}/.test(sku.group || '')
          ? String(Math.round(Number(sku.group)))
          : sku.group;
        const rounded = /\.\d{3,}/.test(sku.single || '')
          ? String(Math.ceil(Number(sku.single)))
          : sku.single;
        // 单买价不能低于拼单价，取整撞上了就抬到同一个数。
        const single = Number(rounded) < Number(group) ? group : rounded;
        return { ...sku, group, single };
      }),
    }));
  const applyReference = () =>
    update((product) => ({ ...product, reference: priceHint.wantReference }));
  const dirty = JSON.stringify(products) !== JSON.stringify(initial);
  const requestClose = () => {
    if (!busy) dirty ? setClosing(true) : onClose();
  };
  const supplement = async (target: ImageTarget) => {
    setBusy(true);
    setError('');
    setImageError('');
    setImageIssues([]);
    try {
      const assets = await window.desktop.supplement();
      if (!assets) return;
      const next = applyImages(p, assets, target);
      update(() => next);
    } catch (e) {
      setImageError((e as Error).message);
      const all = (e as Error & { imageIssues?: unknown }).imageIssues;
      setImageIssues(
        Array.isArray(all) && all.every((s) => typeof s === 'string')
          ? all
          : [(e as Error).message],
      );
    } finally {
      setBusy(false);
    }
  };
  const exportExcel = async () => {
    if (busy) return;
    setBusy(true);
    setExportingExcel(true);
    setExportError('');
    setImageError('');
    setError('');
    setExported(false);
    try {
      const match = conflicts.find((c) => c.product.id === p.id);
      if (match && !choiceFor(p)) throw Error('请先核对重复商品，选择更新或跳过');
      const product = match ? { ...p, id: match.existing.id, savedAt: match.existing.savedAt } : p;
      if (await window.desktop.exportProduct(product)) setExported(true);
    } catch (e) {
      setExportError((e as Error).message);
    } finally {
      setExportingExcel(false);
      setBusy(false);
    }
  };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setExported(false);
    setExportError('');
    setImageError('');
    setError('');
    try {
      const codes = kept.map((product) => product.code.trim());
      if (new Set(codes).size !== codes.length)
        throw Error('本次资料中有重复商品编码，请先修改编码');
      if (conflicts.some((c) => !choiceFor(c.product)))
        throw Error('请先核对重复商品，选择更新或跳过');
      const records = kept.map((product) => {
        const match = conflicts.find((c) => c.product.id === product.id);
        return match
          ? { ...product, id: match.existing.id, savedAt: match.existing.savedAt }
          : product;
      });
      if (!records.length) {
        onClose();
        return;
      }
      await window.desktop.saveProducts(records);
      await onSaved(records);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const continueSave = () => {
    setClosing(false);
    setReviewUpdates(false);
    if (incomplete) setReviewIssues(true);
    else void save();
  };
  const extraField = ([key, label]: (typeof extraFields)[number]) => (
    <label key={key}>
      {key === 'skuCode' ? '规格编码（选填）' : label}
      <>
        {key === 'freight' && (isLinkProduct(p) || isTaobaoProduct(p) || isJdProduct(p)) ? (
          <input
            aria-label="运费模板"
            value={p.freight}
            placeholder="请按目标店铺的模板填写"
            onChange={(e) => field('freight', e.target.value)}
          />
        ) : key === 'freight' ? (
          <select
            aria-label="运费模板"
            value={p.freight}
            onChange={(e) => field('freight', e.target.value)}
          >
            <option value="">选店后确认</option>
            {freightOptions(p.freight, existing).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        ) : (
          <input
            aria-label={label}
            value={p[key]}
            placeholder={key === 'discount' ? '留空，选店后确认' : undefined}
            onChange={(e) => field(key, e.target.value)}
          />
        )}
      </>
      {key === 'freight' ? (
        <p className="quiet-note">
          {isJdProduct(p)
            ? '请使用京麦店铺的运费模板名称。'
            : isTaobaoProduct(p)
              ? '按店铺模板全名填写。网页发品选择卖家承担且留空时，匹配「系统模板-商家默认模板」。'
              : '可选择常用模板，导入或已保存的其他模板会保留，执行时按目标店铺核对。'}
        </p>
      ) : key === 'discount' ? (
        <p className="quiet-note">留空时待选店后确认，不自动确定值。</p>
      ) : null}
    </label>
  );
  const requestSave = () => {
    if (busy) return;
    setError('');
    setClosing(false);
    if (conflicts.length) setReviewUpdates(true);
    else continueSave();
  };
  const returnToEdit = (productIndex = reports[0]?.index ?? index) => {
    setIndex(productIndex);
    setReviewIssues(false);
    setError('');
  };
  return (
    <>
      <Modal
        title="编辑商品资料"
        className="product-editor-modal"
        open={!closing}
        subtitle={`${products.length} 件商品 · ${products.reduce((n, p) => n + p.skus.length, 0)} 个组合${incomplete ? ` · ${incomplete} 件待补充` : missingImageCount ? ` · ${missingImageCount} 个组合未添加规格图` : ' · 本机检查通过'}`}
        wide
        onClose={requestClose}
        busy={busy}
        footer={
          <>
            <div className="footer-note">
              {exportingExcel ? (
                <span role="status">正在导出含图 Excel…</span>
              ) : exportError || imageError ? (
                <span className="footer-export-error" role="alert">
                  {exportError || imageError}
                  {imageError && imageIssues.length ? (
                    <button className="text-button" onClick={() => setShowImageIssues(true)}>
                      查看全部问题（{imageIssues.length}）
                    </button>
                  ) : null}
                </span>
              ) : exported ? (
                <span role="status">含图 Excel 已导出，图片已嵌入，可直接分享。</span>
              ) : incomplete ? (
                <span className="pending-summary">
                  <AlertCircle size={15} />
                  {incomplete} 件商品 · {issueCount} 项待补充
                  <button
                    className="text-button"
                    onClick={() => {
                      setError('');
                      setReviewIssues(true);
                    }}
                    disabled={busy}
                  >
                    查看问题
                  </button>
                </span>
              ) : missingImageCount ? (
                <span className="pending-summary" role="status">
                  <AlertCircle size={15} />
                  {missingImageCount} 个组合未添加规格图
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() => {
                      const next = products.findIndex(
                        (product) =>
                          choiceFor(product) !== 'skip' &&
                          missingSkuImages(product, platformFor(product)).length,
                      );
                      if (next >= 0) setIndex(next);
                      chooseSection('skus');
                    }}
                  >
                    去补充
                  </button>
                </span>
              ) : (
                '保存到本机资料库，再选择执行店铺。'
              )}
            </div>
            <div className="button-group">
              <button
                className="button"
                onClick={() => void exportExcel()}
                disabled={busy || choiceFor(p) === 'skip'}
              >
                {exportingExcel ? '正在导出…' : '导出当前商品 Excel'}
              </button>
              <button className="button" onClick={requestClose} disabled={busy}>
                取消
              </button>
              <button className="button primary" onClick={requestSave} disabled={busy}>
                {busy && !exportingExcel ? '正在处理…' : '保存商品资料'}
              </button>
            </div>
          </>
        }
      >
        <div className="recognition-layout">
          <aside className="recognition-list" aria-label="识别商品列表">
            {(() => {
              const readyCount = products.filter(
                (item) =>
                  !problems(item, platformFor(item), webDrafts, true).length &&
                  !missingSkuImages(item, platformFor(item)).length,
              ).length;
              const pendingCount = products.length - readyCount;
              return (
                <div className="recognition-list-head">
                  <strong>共 {products.length} 件</strong>
                  <span>
                    {readyCount} 通过{pendingCount ? ` · ${pendingCount} 待补` : ''}
                  </span>
                </div>
              );
            })()}
            <div className="recognition-list-items">
              {products.map((item, i) => {
                const thumbUrl = item.images[item.main[0]]?.url;
                const itemPlatform = platformFor(item);
                const itemProblems = problems(item, itemPlatform, webDrafts, true);
                const itemMissingSku = missingSkuImages(item, itemPlatform);
                const itemComplete = !itemProblems.length && !itemMissingSku.length;
                return (
                  <button
                    key={item.id}
                    className={`recognition-item ${i === index ? 'active' : ''}`}
                    onClick={() => {
                      setIndex(i);
                      editorRef.current?.scrollTo({ top: 0 });
                      setExported(false);
                      setExportError('');
                      setImageError('');
                    }}
                    disabled={busy}
                    aria-pressed={i === index}
                  >
                    <span className="recognition-thumb" aria-hidden="true">
                      {thumbUrl ? <img src={thumbUrl} alt="" /> : <ImagePlus size={15} />}
                    </span>
                    <span className="recognition-item-body">
                      <strong>{item.title || '商品标题待填写'}</strong>
                      <span className="recognition-item-code">{item.code || '商品编码待填写'}</span>
                      <Status
                        complete={itemComplete}
                        note={
                          !itemProblems.length && itemMissingSku.length ? '规格图待确认' : undefined
                        }
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>
          <div className="editor-workspace">
            <nav className="editor-tabs" role="tablist" aria-label="商品资料分区">
              {editorSections.map(({ id, label }, tabIndex) => (
                <button
                  key={id}
                  id={`${editorId}-${id}-tab`}
                  role="tab"
                  type="button"
                  aria-selected={section === id}
                  aria-controls={`${editorId}-${id}-panel`}
                  tabIndex={section === id ? 0 : -1}
                  disabled={busy}
                  onClick={() => chooseSection(id)}
                  onKeyDown={(event) => {
                    let next = tabIndex;
                    if (event.key === 'ArrowRight') next = (tabIndex + 1) % editorSections.length;
                    else if (event.key === 'ArrowLeft')
                      next = (tabIndex + editorSections.length - 1) % editorSections.length;
                    else if (event.key === 'Home') next = 0;
                    else if (event.key === 'End') next = editorSections.length - 1;
                    else return;
                    event.preventDefault();
                    chooseSection(editorSections[next].id);
                    event.currentTarget.parentElement
                      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                      [next]?.focus();
                  }}
                >
                  {label}
                  {id === 'skus' ? (
                    <span
                      className={
                        missingSkuImages(p, platformFor(p)).length
                          ? 'editor-tab-count warning'
                          : 'editor-tab-count'
                      }
                    >
                      {missingSkuImages(p, platformFor(p)).length
                        ? `${missingSkuImages(p, platformFor(p)).length} 缺图`
                        : p.skus.length}
                    </span>
                  ) : null}
                  {id === 'images' ? (
                    <span className="editor-tab-count">{p.main.length + p.detail.length}</span>
                  ) : null}
                </button>
              ))}
            </nav>
            <fieldset className="editor editor-panels" ref={editorRef} disabled={busy}>
              {exported ? (
                <p className="success-message" role="status">
                  含图 Excel 已导出。图片已嵌入，发给同事即可直接导入。
                </p>
              ) : null}
              {error ? (
                <div className="error-message" role="alert">
                  {error}
                </div>
              ) : null}
              {conflicts.length ? (
                <div className="duplicate-banner">
                  <div>
                    <strong>发现 {conflicts.length} 件同编码商品</strong>
                    <p>可核对变化后更新已有资料，或跳过本次导入。</p>
                  </div>
                  <button className="button" disabled={busy} onClick={() => setReviewUpdates(true)}>
                    核对重复商品
                  </button>
                </div>
              ) : null}
              <section
                role="tabpanel"
                id={`${editorId}-basic-panel`}
                aria-labelledby={`${editorId}-basic-tab`}
                hidden={section !== 'basic'}
                className="editor-panel"
              >
                <div className="section-title">
                  <h3>基本资料</h3>
                  <span>{p.source}</span>
                </div>
                {webDrafts && !!p.transfer?.review?.length && (
                  <div className="draft-review needs-review">
                    <strong>来源资料需核对</strong>
                    {p.transfer.review.map((s, i) => (
                      <span key={i}>{s}</span>
                    ))}
                    <button
                      className="text-button"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        update((item) => ({
                          ...item,
                          transfer: { ...item.transfer!, review: undefined },
                        }))
                      }
                    >
                      已核实商品信息、图片和规格
                    </button>
                  </div>
                )}
                <div className="field-grid">
                  {fields.map(([key, label]) => (
                    <label
                      key={key}
                      className={key === 'title' || key === 'category' ? 'full' : ''}
                    >
                      {key === 'brand' ? '商品品牌' : label}
                      <input
                        aria-label={key === 'brand' ? '商品品牌' : label}
                        value={p[key]}
                        onChange={(e) => field(key, e.target.value)}
                        aria-invalid={
                          ['code', 'title', 'category'].includes(key) &&
                          !p[key].trim() &&
                          !(key === 'category' && webDrafts && autoCategory(p))
                        }
                        maxLength={key === 'title' ? 80 : 200}
                        placeholder={
                          key === 'category'
                            ? webDrafts && p.transfer?.automatic
                              ? '留空自动匹配目标店铺类目'
                              : '例如：足浴盆/足浴桶'
                            : undefined
                        }
                      />
                      {key === 'brand' ? (
                        <p className="quiet-note">可留空，选店后确认品牌及资质。</p>
                      ) : null}
                      {key === 'code' ? (
                        <p className="quiet-note">
                          必填，同一份资料里不能重复。拼多多的商品货号（out_goods_sn）用它；抖店后台的「商家编码」在每条
                          SKU 各自的「商品编码」里（选填），不共用这个号码。
                        </p>
                      ) : null}
                      {key === 'category' ? (
                        <p className="quiet-note">
                          {webDrafts && p.transfer?.automatic
                            ? (p.transfer.category
                                ? '来源类目　' + p.transfer.category + '。'
                                : '') + '留空时从目标店铺匹配，填入路径可指定类目。'
                            : '建议填写目标平台的完整路径，避免同名类目。'}
                        </p>
                      ) : null}
                    </label>
                  ))}
                </div>
                <div className="field-grid editor-basic-extra">
                  {extraFields.filter(([key]) => key === 'foldable').map(extraField)}
                </div>
                {isStructuredProduct(p) ? (
                  <details className="editor-attributes" open={!!p.attributes?.length}>
                    <summary>
                      更多类目属性
                      {p.attributes?.length ? `（${p.attributes.length} 项）` : '（选填）'}
                    </summary>
                    <div className="section-title">
                      <h3>其他类目属性</h3>
                      <button
                        className="text-button"
                        disabled={busy || (p.attributes?.length || 0) >= 50}
                        onClick={() =>
                          update((p) => ({
                            ...p,
                            attributes: [
                              ...(p.attributes || []),
                              { name: '', value: '', required: false },
                            ],
                          }))
                        }
                      >
                        <Plus size={15} />
                        添加属性
                      </button>
                    </div>
                    {(p.attributes || []).map((a, n) => (
                      <div className="attribute-row" key={n}>
                        <input
                          aria-label={`属性 ${n + 1} 名称`}
                          placeholder="后台属性名称"
                          value={a.name}
                          onChange={(e) =>
                            update((p) => ({
                              ...p,
                              attributes: p.attributes?.map((x, i) =>
                                i === n ? { ...x, name: e.target.value } : x,
                              ),
                            }))
                          }
                        />
                        <input
                          aria-label={`属性 ${n + 1} 值`}
                          placeholder="对应可选值"
                          value={a.value}
                          onChange={(e) =>
                            update((p) => ({
                              ...p,
                              attributes: p.attributes?.map((x, i) =>
                                i === n ? { ...x, value: e.target.value } : x,
                              ),
                            }))
                          }
                        />
                        <label>
                          <input
                            type="checkbox"
                            checked={a.required}
                            onChange={(e) =>
                              update((p) => ({
                                ...p,
                                attributes: p.attributes?.map((x, i) =>
                                  i === n ? { ...x, required: e.target.checked } : x,
                                ),
                              }))
                            }
                          />
                          后台必填
                        </label>
                        <button
                          className="icon-button small"
                          aria-label={`删除属性 ${n + 1}`}
                          onClick={() =>
                            update((p) => ({
                              ...p,
                              attributes: p.attributes?.filter((_, i) => i !== n),
                            }))
                          }
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    ))}
                    <p className="quiet-note">
                      属性名称与值按当前类目填写；“后台必填”以该类目实际要求为准，不由运营自行决定。后台要求在执行前核验。
                    </p>
                  </details>
                ) : null}
              </section>
              <section
                role="tabpanel"
                id={`${editorId}-skus-panel`}
                aria-labelledby={`${editorId}-skus-tab`}
                hidden={section !== 'skus'}
                className="editor-panel"
              >
                <div className="section-title">
                  <h3>规格、价格与库存</h3>
                  <button
                    className="text-button"
                    disabled={busy || p.skus.length >= 100}
                    onClick={() =>
                      update((p) => ({
                        ...p,
                        skus: [
                          ...p.skus,
                          {
                            spec: isStructuredProduct(p) ? '默认规格' : '',
                            group: '',
                            single: '',
                            stock: '',
                            code: '',
                            image: '',
                            options: (p.skus[0]?.options || []).map((option) => ({
                              name: option.name,
                              value: '',
                            })),
                          },
                        ],
                      }))
                    }
                  >
                    <Plus size={15} />
                    添加规格组合
                  </button>
                </div>
                {priceHint.needsRound || priceHint.referenceLow ? (
                  <div className="price-advice">
                    <p className="quiet-note">
                      {priceHint.referenceLow
                        ? `参考价不高于最高单买价，后台会拒绝提交。建议填 ${priceHint.wantReference}。`
                        : ''}
                      {priceHint.needsRound ? ' 有报价超过两位小数，后台只收两位。' : ''}
                      {' 都不会自动改，点按钮才应用。'}
                    </p>
                    <span className="price-advice-actions">
                      {priceHint.referenceLow ? (
                        <button
                          type="button"
                          className="button"
                          disabled={busy}
                          onClick={applyReference}
                        >
                          参考价填 {priceHint.wantReference}
                        </button>
                      ) : null}
                      {priceHint.needsRound ? (
                        <button
                          type="button"
                          className="button"
                          disabled={busy}
                          onClick={roundPrices}
                        >
                          金额取整
                        </button>
                      ) : null}
                    </span>
                  </div>
                ) : null}
                {isStructuredProduct(p) ? (
                  <SkuEditor
                    key={p.id}
                    product={p}
                    platform={platformFor(p)}
                    disabled={busy}
                    pricingFields={
                      platformFor(p) === 'pdd' &&
                      extraFields
                        .filter(([key]) => key === 'reference' || key === 'discount')
                        .map(extraField)
                    }
                    onChange={(skus) => update((p) => ({ ...p, skus }))}
                    onImage={(target) => void supplement(target)}
                    onPreview={(asset) => {
                      setOriginalSize(false);
                      setPreview(asset);
                    }}
                  />
                ) : (
                  <div className="table-scroll">
                    <table className="sku-table">
                      <thead>
                        <tr>
                          <th>规格</th>
                          <th>拼单价（元）</th>
                          <th>单买价（元）</th>
                          <th>库存</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {p.skus.map((sku, n) => (
                          <tr key={n}>
                            {(['spec', 'group', 'single', 'stock'] as const).map((key, col) => (
                              <td key={key}>
                                <input
                                  disabled={busy}
                                  aria-label={`第 ${n + 1} 个规格${['名称', '拼单价', '单买价', '库存'][col]}`}
                                  value={sku[key]}
                                  inputMode={
                                    key === 'spec'
                                      ? 'text'
                                      : key === 'stock'
                                        ? 'numeric'
                                        : 'decimal'
                                  }
                                  onChange={(e) =>
                                    update((p) => ({
                                      ...p,
                                      skus: p.skus.map((s, i) =>
                                        i === n ? { ...s, [key]: e.target.value } : s,
                                      ),
                                    }))
                                  }
                                />
                              </td>
                            ))}
                            <td>
                              <button
                                className="icon-button small"
                                aria-label={`删除第 ${n + 1} 个规格`}
                                disabled={busy || p.skus.length === 1}
                                onClick={() =>
                                  update((p) => ({ ...p, skus: p.skus.filter((_, i) => i !== n) }))
                                }
                              >
                                <Trash2 size={15} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {!isStructuredProduct(p) ? (
                  <div className="editor-price-settings field-grid">
                    {extraFields
                      .filter(
                        ([key]) =>
                          key === 'reference' ||
                          key === 'discount' ||
                          (!isStructuredProduct(p) && key === 'skuCode'),
                      )
                      .map(extraField)}
                  </div>
                ) : null}
              </section>
              <section
                role="tabpanel"
                id={`${editorId}-images-panel`}
                aria-labelledby={`${editorId}-images-tab`}
                hidden={section !== 'images'}
                className="editor-panel"
              >
                <div className="section-title">
                  <h3>商品图片</h3>
                </div>
                <p className="quiet-note">
                  可批量添加轮播图和详情图，无需先插进 Excel。核对顺序后，点击“导出当前商品
                  Excel”，系统会自动嵌入图片。
                </p>
                <PictureEditor
                  product={p}
                  disabled={busy}
                  onChange={(key, names) => update((p) => ({ ...p, [key]: names }))}
                  onImage={(target) => void supplement(target)}
                  onPreview={(asset) => {
                    setOriginalSize(false);
                    setPreview(asset);
                  }}
                />
              </section>
              <section
                role="tabpanel"
                id={`${editorId}-settings-panel`}
                aria-labelledby={`${editorId}-settings-tab`}
                hidden={section !== 'settings'}
                className="editor-panel"
              >
                <div className="section-title">
                  <h3>发货设置</h3>
                </div>
                <div className="field-grid">
                  {isTaobaoProduct(p) && p.taobao ? (
                    <>
                      {(
                        [
                          ['originProvince', '发货省份'],
                          ['originCity', '发货城市'],
                        ] as const
                      ).map(([key, title]) => (
                        <label key={key}>
                          {title}
                          <input
                            aria-label={title}
                            value={p.taobao![key]}
                            onChange={(e) => {
                              const value = e.target.value;
                              update((prev) => ({
                                ...prev,
                                taobao: { ...prev.taobao!, [key]: value },
                              }));
                            }}
                          />
                        </label>
                      ))}
                      {(
                        [
                          ['deliveryTime', '发货时间', ['今日发', '48小时', '大于48小时']],
                          ['freightBearer', '运费承担', ['卖家承担', '买家承担']],
                        ] as const
                      ).map(([key, title, values]) => (
                        <label key={key}>
                          {title}
                          <select
                            value={p.taobao![key]}
                            onChange={(e) => {
                              const value = e.target.value;
                              update((prev) => ({
                                ...prev,
                                taobao: { ...prev.taobao!, [key]: value },
                              }));
                            }}
                          >
                            {values.map((v) => (
                              <option key={v}>{v}</option>
                            ))}
                          </select>
                        </label>
                      ))}
                      {extraFields.filter(([key]) => key === 'freight').map(extraField)}
                      <p className="quiet-note">上架方式为{p.taobao.shelfTime}</p>
                    </>
                  ) : (
                    extraFields
                      .filter(([key]) => key === 'freight' || key === 'shipping')
                      .map(extraField)
                  )}
                </div>
                {isJdProduct(p) ? (
                  <>
                    <div className="section-title">
                      <h3>京东发品设置</h3>
                    </div>
                    <div className="field-grid">
                      <label>
                        包装清单
                        <input
                          aria-label="包装清单"
                          value={p.jd?.packListing ?? '商品本体×1'}
                          onChange={(e) => {
                            const value = e.target.value;
                            update((prev) => ({
                              ...prev,
                              jd: {
                                packListing: value,
                                deliveryTime: prev.jd?.deliveryTime || '48小时',
                                shelfTime: prev.jd?.shelfTime || '保存草稿',
                                ...(prev.jd?.weight ? { weight: prev.jd.weight } : {}),
                                ...(prev.jd?.originProvince
                                  ? { originProvince: prev.jd.originProvince }
                                  : {}),
                                ...(prev.jd?.originCity ? { originCity: prev.jd.originCity } : {}),
                              },
                            }));
                          }}
                        />
                      </label>
                      <label>
                        商品毛重（kg，选填）
                        <input
                          aria-label="商品毛重（kg）"
                          value={p.jd?.weight ?? ''}
                          placeholder="如 0.85"
                          onChange={(e) => {
                            const value = e.target.value;
                            update((prev) => ({
                              ...prev,
                              jd: {
                                packListing: prev.jd?.packListing || '商品本体×1',
                                deliveryTime: prev.jd?.deliveryTime || '48小时',
                                shelfTime: prev.jd?.shelfTime || '保存草稿',
                                ...(prev.jd?.originProvince
                                  ? { originProvince: prev.jd.originProvince }
                                  : {}),
                                ...(prev.jd?.originCity ? { originCity: prev.jd.originCity } : {}),
                                weight: value,
                              },
                            }));
                          }}
                        />
                      </label>
                      <label>
                        发货时效
                        <select
                          aria-label="京东发货时效"
                          value={p.jd?.deliveryTime || '48小时'}
                          onChange={(e) => {
                            const value = e.target.value;
                            update((prev) => ({
                              ...prev,
                              jd: {
                                packListing: prev.jd?.packListing || '商品本体×1',
                                deliveryTime: value,
                                shelfTime: prev.jd?.shelfTime || '保存草稿',
                                ...(prev.jd?.weight ? { weight: prev.jd.weight } : {}),
                                ...(prev.jd?.originProvince
                                  ? { originProvince: prev.jd.originProvince }
                                  : {}),
                                ...(prev.jd?.originCity ? { originCity: prev.jd.originCity } : {}),
                              },
                            }));
                          }}
                        >
                          {['24小时', '48小时', '72小时'].map((v) => (
                            <option key={v}>{v}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        上架方式
                        <select
                          aria-label="京东上架方式"
                          value={p.jd?.shelfTime || '保存草稿'}
                          onChange={(e) => {
                            const value = e.target.value;
                            update((prev) => ({
                              ...prev,
                              jd: {
                                packListing: prev.jd?.packListing || '商品本体×1',
                                deliveryTime: prev.jd?.deliveryTime || '48小时',
                                shelfTime: value,
                                ...(prev.jd?.weight ? { weight: prev.jd.weight } : {}),
                                ...(prev.jd?.originProvince
                                  ? { originProvince: prev.jd.originProvince }
                                  : {}),
                                ...(prev.jd?.originCity ? { originCity: prev.jd.originCity } : {}),
                              },
                            }));
                          }}
                        >
                          {p.jd?.shelfTime === '立即上架' && (
                            <option disabled value="立即上架">
                              立即上架（请改选）
                            </option>
                          )}
                          {['放入待售', '保存草稿'].map((v) => (
                            <option key={v}>{v}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </>
                ) : null}
                {isStructuredProduct(p) ? (
                  <>
                    <div className="section-title">
                      <h3>服务与承诺</h3>
                    </div>
                    <div className="field-grid">
                      {(
                        [
                          ['sevenDay', '7天无理由退货'],
                          ['invoice', '正品发票'],
                          ['authenticity', '假一赔十'],
                        ] as const
                      ).map(([key, label]) => (
                        <label key={key}>
                          {label}
                          <select
                            value={p.services?.[key] ?? (key === 'sevenDay' ? '按平台规则' : '否')}
                            onChange={(e) =>
                              update((p) => ({
                                ...p,
                                services: {
                                  sevenDay: '按平台规则',
                                  invoice: '否',
                                  authenticity: '否',
                                  ...p.services,
                                  [key]: e.target.value,
                                },
                              }))
                            }
                          >
                            {p.services?.[key] === '' ? (
                              <option value="">未读取，请确认</option>
                            ) : null}
                            {['是', '否', '按平台规则'].map((v) => (
                              <option key={v}>{v}</option>
                            ))}
                          </select>
                        </label>
                      ))}
                    </div>
                    <InstallEditor product={p} update={update} />
                  </>
                ) : null}
              </section>
              {!issues.length && !missingSkuImages(p, platformFor(p)).length ? (
                <div className="complete-note">
                  <CheckCircle2 size={16} />
                  {webDrafts && p.transfer
                    ? '可选店预检。发货地或运费模板留空时，按店铺查找已核验设置。'
                    : '本机检查通过，保存后可选择店铺。后台规则仍需核验。'}
                </div>
              ) : null}
            </fieldset>
          </div>
        </div>
      </Modal>
      {showImageIssues ? (
        <Modal
          title="图片校验问题"
          subtitle={`${imageIssues.length} 项，请核对后重新选择图片`}
          onClose={() => setShowImageIssues(false)}
          footer={
            <button className="button primary" onClick={() => setShowImageIssues(false)}>
              返回选图
            </button>
          }
        >
          <div className="modal-body image-issues-list">
            <p>本次选择的图片未加入商品，原有图片保持不变。</p>
            <ul>
              {imageIssues.map((issue, i) => (
                <li key={i}>{issue}</li>
              ))}
            </ul>
          </div>
        </Modal>
      ) : null}
      {reviewIssues ? (
        <Modal
          title="商品资料还需补充"
          subtitle={`${incomplete} 件商品，共 ${issueCount} 项。请核对以下问题后继续。`}
          role="alertdialog"
          onClose={() => returnToEdit()}
          busy={busy}
          footer={
            <div className="issue-actions">
              <button
                className="button"
                data-autofocus
                onClick={() => returnToEdit()}
                disabled={busy}
              >
                返回修改
              </button>
              <button
                className="button primary"
                onClick={() => {
                  if (conflicts.some((c) => !choiceFor(c.product))) {
                    setReviewIssues(false);
                    setReviewUpdates(true);
                  } else void save();
                }}
                disabled={busy}
              >
                {busy ? '正在保存…' : '仍保存为待补充'}
              </button>
            </div>
          }
        >
          <div className="modal-body issue-review">
            {error ? (
              <div className="error-message" role="alert">
                {error}
              </div>
            ) : null}
            <p className="issue-guidance">
              可先保存到本机资料库。待补充商品完善后，才能选择店铺执行。
            </p>
            {reports.map((report) => (
              <section className="issue-product" key={report.product.id}>
                <div className="issue-product-heading">
                  <div>
                    <h3>{report.product.title || '商品标题待填写'}</h3>
                    <p>{report.product.code || '商品编码待填写'}</p>
                  </div>
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() => returnToEdit(report.index)}
                  >
                    修改此商品
                  </button>
                </div>
                <ul>
                  {report.issues.map((issue) => (
                    <li key={issue}>
                      <AlertCircle size={15} />
                      <span>{issue}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </Modal>
      ) : null}
      {closing ? (
        <Modal
          title="有修改尚未保存"
          role="alertdialog"
          onClose={() => setClosing(false)}
          footer={
            <div className="close-actions">
              <button className="button" data-autofocus onClick={() => setClosing(false)}>
                继续编辑
              </button>
              <button className="button danger-text" onClick={onClose}>
                放弃修改
              </button>
              <button className="button primary" onClick={requestSave}>
                保存资料
              </button>
            </div>
          }
        >
          <div className="modal-body">
            <p>关闭后，本次修改将丢失。可以先保存资料，也可以返回继续编辑。</p>
          </div>
        </Modal>
      ) : null}
      {reviewUpdates ? (
        <Modal
          title="核对重复商品"
          subtitle="按商品编码匹配。确认更新后，本次整份资料将替换已有商品资料，包括留空字段。"
          wide
          onClose={() => setReviewUpdates(false)}
          busy={busy}
          footer={
            <>
              <span className="footer-note">已有待执行任务保留创建时的商品资料版本。</span>
              <div className="button-group">
                <button className="button" data-autofocus onClick={() => setReviewUpdates(false)}>
                  返回编辑
                </button>
                <button
                  className="button primary"
                  disabled={busy || conflicts.some((c) => !choiceFor(c.product))}
                  onClick={continueSave}
                >
                  {kept.length ? '确认并继续保存' : '全部跳过并关闭'}
                </button>
              </div>
            </>
          }
        >
          <div className="modal-body update-review">
            {conflicts.map((conflict) => (
              <section className="update-product" key={conflict.product.id}>
                <h3>{conflict.product.title || '商品标题待填写'}</h3>
                <p>
                  {conflict.product.code} · 已有资料保存于{' '}
                  {conflict.existing.savedAt
                    ? new Date(conflict.existing.savedAt).toLocaleString('zh-CN')
                    : '之前'}
                </p>
                <div className="update-choices">
                  {(['update', 'skip'] as const).map((action) => (
                    <label key={action}>
                      <input
                        type="radio"
                        name={`duplicate-${conflict.product.id}`}
                        checked={choiceFor(conflict.product) === action}
                        onChange={() =>
                          setChoices((old) => ({
                            ...old,
                            [conflict.product.id]: { existingId: conflict.existing.id, action },
                          }))
                        }
                      />
                      {action === 'update' ? '更新已有商品资料' : '跳过这件商品'}
                    </label>
                  ))}
                </div>
                {productChanges(conflict.existing, conflict.product).length ? (
                  <table className="changes-table">
                    <thead>
                      <tr>
                        <th>变化项目</th>
                        <th>已有资料</th>
                        <th>本次资料</th>
                      </tr>
                    </thead>
                    <tbody>
                      {productChanges(conflict.existing, conflict.product).map((change) => (
                        <tr key={change.label}>
                          <th>{change.label}</th>
                          <td>{change.before}</td>
                          <td>{change.after}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p className="quiet-note">内容相同，建议选择跳过。</p>
                )}
              </section>
            ))}
          </div>
        </Modal>
      ) : null}
      {preview ? (
        <Modal
          title="查看商品图片"
          subtitle={`${preview.width} × ${preview.height} 像素 · ${(preview.bytes / 1024 / 1024).toFixed(2)} MB`}
          wide
          onClose={() => setPreview(null)}
          footer={
            <>
              <span className="footer-note">
                {originalSize ? '原始尺寸，可滚动查看完整图片。' : '已按窗口缩放，原图不会改变。'}
              </span>
              <div className="button-group">
                <button className="button" onClick={() => setOriginalSize((value) => !value)}>
                  {originalSize ? '适应窗口' : '查看原始尺寸'}
                </button>
                <button className="button primary" data-autofocus onClick={() => setPreview(null)}>
                  返回编辑
                </button>
              </div>
            </>
          }
        >
          <div className={`modal-body image-viewer ${originalSize ? 'original' : ''}`}>
            <img
              src={preview.url}
              alt="商品图片"
              style={originalSize ? { width: preview.width, height: preview.height } : undefined}
            />
          </div>
        </Modal>
      ) : null}
    </>
  );
}
