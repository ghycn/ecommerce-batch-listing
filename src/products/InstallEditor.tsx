import { useEffect, useState } from 'react';
import type { Product } from '../types';
import { isJdProduct } from '../domain';
import { rimDiameterLabel } from '../pdd-rim';

/**
 * 到店安装：表格里填的是意图（要不要装、装到店还是到家、用哪个模板），
 * 这里让人在保存前看见它，必要时就地改。模板名留到执行时换 SIST_ 编号，
 * 解析结果落在 apiDraft.installTemplateId，已经解析过就把编号显示出来。
 */
export function InstallEditor(props: {
  product: Product;
  update: (fn: (p: Product) => Product) => void;
}) {
  const { product, update } = props;
  const taobao = Boolean(product.taobao) || isJdProduct(product) || Boolean(product.jd);
  const install = product.install;
  const total = product.skus.length;
  const withRim = product.skus.filter((sku) => sku.rim).length;
  // 开着到店安装却有空行时，打开就按规格补上——后台那一列是必填，没必要让人逐行点。
  useEffect(() => {
    if (taobao || !install || total === 0 || withRim === total) return;
    update((p) => ({
      ...p,
      skus: p.skus.map((sku) =>
        sku.rim
          ? sku
          : {
              ...sku,
              rim:
                rimDiameterLabel(...(sku.options || []).map((option) => option.value), p.title) ||
                '',
            },
      ),
    }));
  }, [taobao, Boolean(install), total, withRim]);
  // 后台模板做成下拉：名字每次都不一样，运营不该记 SIST_ 编号。
  const [templates, setTemplates] = useState<{ label: string; value: string }[]>([]);
  const [templateNote, setTemplateNote] = useState('');
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const readTemplates = async () => {
    setLoadingTemplates(true);
    setTemplateNote('');
    try {
      const list = await window.desktop.installTemplates(product.id);
      setTemplates(list);
      if (!list.length) setTemplateNote('后台一个模板也没有，请先到拼多多后台新建到店安装模板。');
      else if (list.length === 1) {
        applyTemplate(list[0]);
        setTemplateNote(`后台只有一个模板「${list[0].label}」，已经选上并记到这家店了。`);
      } else
        setTemplateNote(`读到 ${list.length} 个模板，选一个就会记到这家店，下次新建商品自动带上。`);
    } catch (error) {
      // 主进程抛错经 IPC 会被包一层 "Error invoking remote method 'x': Error: ..."，界面上只留原因。
      const text = error instanceof Error ? error.message : String(error);
      setTemplateNote(text.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ''));
    } finally {
      setLoadingTemplates(false);
    }
  };
  const applyTemplate = (option: { label: string; value: string }) => {
    update((p) => ({
      ...p,
      install: {
        delivery: p.install?.delivery ?? 'store',
        template: option.value,
      },
    }));
    void window.desktop
      .bindInstallTemplate(product.id, { id: option.value, label: option.label })
      .catch(() => undefined);
  };
  if (taobao) return null;
  const patch = (field: 'delivery' | 'template', value: string) =>
    update((p) => ({
      ...p,
      install: {
        delivery:
          field === 'delivery' ? (value as 'store' | 'home') : (p.install?.delivery ?? 'store'),
        template: field === 'template' ? value : (p.install?.template ?? ''),
      },
    }));
  return (
    <>
      <div className="section-title">
        <h3>到店安装</h3>
      </div>
      {install ? (
        <div className="install-block">
          <div className="field-grid">
            <label>
              安装类型
              <select value={install.delivery} onChange={(e) => patch('delivery', e.target.value)}>
                <option value="store">配送到店</option>
                <option value="home">配送到家</option>
              </select>
            </label>
            <label>
              后台模板
              <select
                value={install.template}
                onChange={(e) => {
                  const picked = templates.find((option) => option.value === e.target.value);
                  if (picked) applyTemplate(picked);
                  else patch('template', e.target.value);
                }}
              >
                <option value="">点右边「读取后台模板」再选</option>
                {install.template &&
                !templates.some((option) => option.value === install.template) ? (
                  <option value={install.template}>{install.template}</option>
                ) : null}
                {templates.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="install-foot">
            <p className="quiet-note">
              {withRim < total
                ? `轮辋直径 ${withRim}/${total} 行已填，缺的行后台会拒绝提交。`
                : `轮辋直径 ${total} 行齐全。`}
              {
                ' 执行时按名称到后台下拉里换成 SIST_ 开头模板编号，换不到会停下来告诉你后台有哪些模板。'
              }
            </p>
            <button
              type="button"
              className="button"
              onClick={() =>
                update((p) => ({
                  ...p,
                  skus: p.skus.map((sku) =>
                    sku.rim
                      ? sku
                      : {
                          ...sku,
                          rim:
                            rimDiameterLabel(
                              ...(sku.options || []).map((option) => option.value),
                              p.title,
                            ) || '',
                        },
                  ),
                }))
              }
            >
              按规格自动填轮辋直径
            </button>
            <button
              type="button"
              className="button"
              disabled={loadingTemplates}
              onClick={() => void readTemplates()}
            >
              {loadingTemplates ? '读取中…' : '读取后台模板'}
            </button>
          </div>
          {templateNote ? <p className="quiet-note">{templateNote}</p> : null}
        </div>
      ) : (
        <div className="install-block install-empty">
          <div className="install-copy">
            <strong>未开启</strong>
            <p className="quiet-note">
              表格「到店安装」填「是」即开启。开启后后台的「价格及库存」会多出一列必填的轮辋直径。
            </p>
          </div>
          <button
            type="button"
            className="button"
            onClick={() => update((p) => ({ ...p, install: { delivery: 'store', template: '' } }))}
          >
            开启到店安装
          </button>
        </div>
      )}
    </>
  );
}
