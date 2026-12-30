import { useState } from 'react';
import { Modal } from '../ui/Modal';
import { priceSummary, sourceNames, type LinkItem } from '../product-links';
import type { Asset } from '../types';
import './link-item-details.css';

type Selection = { image: Asset; caption: string };
export function LinkItemDetails({ item, onClose }: { item: LinkItem; onClose: () => void }) {
  const [selected, setSelected] = useState<Selection | undefined>(() =>
    item.main[0]
      ? { image: item.main[0], caption: '主图 1' }
      : item.detail[0]
        ? { image: item.detail[0], caption: '详情图 1' }
        : undefined,
  );
  const show = (image: Asset, caption: string) => setSelected({ image, caption });
  const strip = (label: string, images: Asset[]) => (
    <div className="link-detail-strip">
      <h3>
        {label} <span>{images.length}</span>
      </h3>
      {!!images.length && (
        <div>
          {images.map((image, i) => {
            const caption = label + ' ' + (i + 1);
            return (
              <button
                type="button"
                key={i}
                aria-label={'查看' + caption}
                aria-pressed={selected?.caption === caption}
                onClick={() => show(image, caption)}
              >
                <img loading="lazy" src={image.url} alt="" />
                <span>{i + 1}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
  return (
    <Modal
      title="采集明细"
      subtitle={sourceNames[item.platform] + ' · ' + (item.sourceSku || item.goodsId)}
      className="link-detail-modal"
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">来源页标价仅供核对，缺价款保留为空。</span>
          <button type="button" className="button primary" onClick={onClose}>
            完成
          </button>
        </>
      }
    >
      <div className="modal-body link-detail-grid">
        <div className="link-detail-image">
          {selected ? (
            <>
              <div key={selected.caption}>
                <img src={selected.image.url} alt={selected.caption} />
              </div>
              <small>
                {selected.caption}　{selected.image.width} × {selected.image.height}
              </small>
            </>
          ) : (
            <small>未读取到图片</small>
          )}
        </div>
        <section className="link-detail-info">
          <h3>{item.title}</h3>
          <p>{[item.brand, item.sourceCategory].filter(Boolean).join(' · ')}</p>
          <div className="link-detail-summary">
            <strong>{priceSummary(item)}</strong>
            <span>已读 SKU {item.variants.length} 款</span>
          </div>
          {!!item.warnings.length && <p className="link-detail-hint">{item.warnings.join('。')}</p>}
          {!!item.variants.length && (
            <div className="link-detail-rows">
              <table>
                <thead>
                  <tr>
                    <th>规格图</th>
                    <th>来源 SKU</th>
                    <th>规格</th>
                    <th>商品页售价</th>
                  </tr>
                </thead>
                <tbody>
                  {item.variants.map((row, i) => {
                    const image = row.image;
                    return (
                      <tr key={i}>
                        <td>
                          {image ? (
                            <button
                              type="button"
                              aria-label={'查看规格图 ' + (i + 1)}
                              onClick={() => show(image, '规格图 ' + (i + 1))}
                            >
                              <img src={image.url} alt="" loading="lazy" />
                            </button>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>
                          {row.sourceId || '—'}
                          {row.sourceId && item.sourceSku === row.sourceId && <small>当前款</small>}
                        </td>
                        <td>
                          {row.options.map((o) => o.name + ' · ' + o.value).join(' / ') ||
                            '默认规格'}
                        </td>
                        <td>{row.price ? '¥' + row.price : '待补售价'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {strip('主图', item.main)}
          {strip('详情图', item.detail)}
        </section>
      </div>
    </Modal>
  );
}
