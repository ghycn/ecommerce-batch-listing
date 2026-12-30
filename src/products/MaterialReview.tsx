import { useMemo, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { PLATFORM_IDS, platformMeta } from '../platforms';
import type { PlatformId, Product } from '../types';
import {
  knownMaterials,
  materialProduct,
  assignMaterialImages,
  type MaterialRole,
  type MaterialDefaults,
} from '../materials';
import type { MaterialSet } from '../web/web-materials';
import { problems } from '../domain';
import { webDrafts } from '../dev-mode';

export function MaterialReview({
  set,
  library,
  onClose,
  onReview,
  onExisting,
}: {
  set: MaterialSet;
  library: Product[];
  onClose: () => void;
  onReview: (items: Product[]) => void;
  onExisting: (items: Product[]) => void;
}) {
  const [target, setTarget] = useState<PlatformId>('taobao');
  const [opts, setOpts] = useState<MaterialDefaults>({});
  const [reuse, setReuse] = useState(true);
  const [roles, setRoles] = useState<Record<string, MaterialRole | undefined>>({});
  const groups = useMemo(
    () => set.groups.map((g) => assignMaterialImages(g, roles)),
    [set.groups, roles],
  );
  const previous = useMemo(
    () => groups.map((g) => knownMaterials(g, target, library)),
    [groups, target, library],
  );
  const known = previous.filter(Boolean).length;
  const prepared = useMemo(
    () =>
      groups.map((g, i) => {
        if (!g.main.length && !g.detail.length && !g.sku.length) return;
        const old = previous[i];
        return materialProduct(g, target, opts, reuse && old ? [old] : []);
      }),
    [groups, target, opts, reuse, previous],
  );
  const all = [...set.products, ...prepared.filter((p): p is Product => !!p)];
  const ready = all.filter((p) => !problems(p, undefined, webDrafts, true).length).length;
  const matchedOnly =
    webDrafts &&
    reuse &&
    all.length > 0 &&
    known === all.length &&
    ready === all.length &&
    Object.values(opts).every((v) => !v?.trim());
  const field = (key: keyof MaterialDefaults, label: string, placeholder = '可逐件补充') => (
    <label>
      {label}
      <input
        value={opts[key] || ''}
        placeholder={placeholder}
        inputMode={
          key === 'stock' ? 'numeric' : key === 'price' || key === 'reference' ? 'decimal' : 'text'
        }
        onChange={(e) => setOpts({ ...opts, [key]: e.target.value })}
      />
    </label>
  );
  return (
    <Modal
      title="整理本地商品素材"
      subtitle={
        all.length + ' 件商品 · 本机已有 ' + set.cached + ' 张图片 · 新读取 ' + set.imported + ' 张'
      }
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">
            {ready} 件可选店预检
            {all.length > ready ? '，另有 ' + (all.length - ready) + ' 件待补充' : ''} ·
            尚未写入店铺
          </span>
          <button className="button" onClick={onClose}>
            取消
          </button>
          <button
            className={'button' + (matchedOnly ? '' : ' primary')}
            disabled={!all.length}
            onClick={() => onReview(all)}
          >
            核对商品资料
          </button>
          {matchedOnly && (
            <button className="button primary" onClick={() => onExisting(all)}>
              直接选择店铺
            </button>
          )}
        </>
      }
    >
      <div className="modal-body material-review">
        {set.failures.length > 0 && (
          <details className="error-message" open>
            <summary>{set.failures.length} 项未能导入</summary>
            {set.failures.map((msg, i) => (
              <p key={i}>{msg}</p>
            ))}
          </details>
        )}
        {set.groups.length > 0 && (
          <>
            <div className="material-fields">
              <label>
                图片组目标平台
                <select
                  value={target}
                  onChange={(e) => {
                    setTarget(e.target.value as PlatformId);
                    setOpts({ price: opts.price, stock: opts.stock, brand: opts.brand });
                  }}
                >
                  {PLATFORM_IDS.map((id) => (
                    <option key={id} value={id}>
                      {platformMeta(id).label}
                    </option>
                  ))}
                </select>
              </label>
              {field('price', '每款售价（元）', '不默认定价')}
              {field('stock', '每款库存（件）', '可填 0')}
              {field('brand', '品牌')}
              {field('category', '类目', webDrafts ? '留空自动匹配' : '请输入目标路径')}
              {field('freight', '运费模板', target === 'taobao' ? '本店默认模板' : '目标店铺模板')}
              {target === 'taobao' && (
                <>
                  {field('originProvince', '发货省份')}
                  {field('originCity', '发货城市')}
                </>
              )}
              {target === 'pdd' && (
                <>
                  {field('reference', '参考价（元）', '高于单买价')}
                  <label>
                    发货承诺
                    <select
                      value={opts.shipping || ''}
                      onChange={(e) => setOpts({ ...opts, shipping: e.target.value })}
                    >
                      <option value="">待补充</option>
                      <option>24小时</option>
                      <option>48小时</option>
                    </select>
                  </label>
                </>
              )}
            </div>
            <p className="quiet-note">
              填写的值应用于本批图片组。发货地和运费模板留空时，选店后查找本店唯一的已核验设置。Excel
              商品沿用表格资料。
            </p>
            {known > 0 && (
              <label className="material-match">
                <input
                  type="checkbox"
                  checked={reuse}
                  onChange={(e) => setReuse(e.target.checked)}
                />
                沿用 {known} 件同平台、图片一致的本机资料，包括原售价和库存。上方手填值优先。
              </label>
            )}
          </>
        )}
        <ul className="material-summary">
          {groups.map((g, i) => {
            const p = prepared[i];
            return (
              <li key={g.path}>
                {g.main[0] ? <img src={g.main[0].file.url} alt="" /> : <FolderOpen size={26} />}
                <div>
                  <strong>{g.title}</strong>
                  <span>
                    {g.main.length} 张主图 · {g.detail.length} 张详情图 · {g.sku.length} 张规格图
                  </span>
                  {g.sku.length > 0 && p && (
                    <span>
                      {p.skus.map((s) => s.options?.map((v) => v.value).join(' / ')).join('、')}
                    </span>
                  )}
                  {previous[i] && reuse && p && (
                    <span>
                      沿用 {p.code} · {p.title}
                    </span>
                  )}
                  {g.notes.map((note) => (
                    <span key={note}>{note}</span>
                  ))}
                  {!!set.groups[i].extra.length && (
                    <details className="material-roles" open={set.groups[i].extra.length <= 6}>
                      <summary>分配散放图片 · {set.groups[i].extra.length} 张</summary>
                      {set.groups[i].extra.map(({ relative, file }) => (
                        <label key={relative}>
                          <img loading="lazy" alt="" src={file.url} />
                          <span>{file.name}</span>
                          <select
                            value={roles[relative] || ''}
                            aria-label={'图片用途 ' + file.name}
                            onChange={(e) => {
                              const role = e.target.value as MaterialRole | '';
                              setRoles((before) => ({ ...before, [relative]: role || undefined }));
                            }}
                          >
                            <option value="">待核实</option>
                            <option value="main">主图</option>
                            <option value="detail">详情图</option>
                            <option value="sku">规格图</option>
                            <option value="skip">不导入</option>
                          </select>
                        </label>
                      ))}
                    </details>
                  )}
                </div>
              </li>
            );
          })}
          {set.products.map((p) => (
            <li key={p.id}>
              <FolderOpen size={19} />
              <div>
                <strong>{p.title}</strong>
                <span>
                  Excel · {p.code} · {p.skus.length} 个组合
                </span>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
