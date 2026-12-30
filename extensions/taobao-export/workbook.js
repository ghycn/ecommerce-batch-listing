import { columnName, escapeXml, singleSheetXlsx } from '../../src/simple-xlsx';
import { resolveCategory } from './product.mjs';

const headers = [
  '商品ID',
  '商品标题',
  '商品类目',
  '类目ID',
  '类目来源',
  '商品链接',
  'SKU规格名称',
  '规格1类型',
  '规格1',
  '规格2类型',
  '规格2',
  '规格3类型',
  '规格3',
  'SKU编码',
  'SKU价格',
  'SKU库存',
  'SKU规格图',
  '主图位置1',
  '主图位置2',
  '主图位置3',
  '主图位置4',
  '主图位置5',
  '商品详情图',
  '商品属性',
  '白底图',
  '吊牌图',
  '主图视频',
  '价格来源',
  '标题建议（待核对）',
  '类目路径ID',
  '资料来源',
  '来源平台',
  '主图来源',
  '规格图来源',
  '核对提示',
];
const widths = [
  19, 55, 52, 16, 26, 44, 24, 16, 20, 16, 20, 16, 20, 21, 14, 14, 30, 30, 30, 30, 30, 30, 45, 44,
  22, 22, 22, 23, 54, 55, 20, 16, 21, 26, 62,
];
function row(values, n) {
  return (
    '<row r="' +
    n +
    '" ht="' +
    (n === 1 ? 26 : 21) +
    '" customHeight="1">' +
    values
      .map((v, i) => {
        if (v == null || v === '') return '';
        const ref = columnName(i) + n;
        const text = String(v).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
        if (text.length > 32767)
          throw Error('第 ' + n + ' 行的' + headers[i] + '超过 Excel 单元格限制');
        if (
          (headers[i] === 'SKU价格' || headers[i] === 'SKU库存') &&
          /^\d{1,12}(\.\d{1,2})?$/.test(text)
        )
          return '<c r="' + ref + '"><v>' + text + '</v></c>';
        return (
          '<c r="' +
          ref +
          '" t="inlineStr" s="' +
          (n === 1 ? 2 : 0) +
          '"><is><t xml:space="preserve">' +
          escapeXml(text) +
          '</t></is></c>'
        );
      })
      .join('') +
    '</row>'
  );
}

export async function exportData(items, catalog) {
  const rows = [row(headers, 1)];
  for (const item of items) {
    const [category, source] = resolveCategory(item, catalog);
    const attrs = [...item.attributes];
    if (item.brand && !attrs.some((a) => a.name === '品牌'))
      attrs.unshift({ name: '品牌', value: item.brand });
    const variants = item.variants.length
      ? item.variants
      : [{ options: [], price: item.price, sourceStock: item.sourceStock }];
    const info = {
      来源平台: { jd: '京东', pdd: '拼多多', douyin: '抖音', taobao: '淘宝', tmall: '天猫' }[
        item.platform
      ],
      商品ID:
        item.platform === 'jd' && item.sourceSku && /[a-z_-]/i.test(item.id)
          ? item.sourceSku
          : item.id,
      商品标题: item.title,
      商品类目: category,
      类目ID: item.categoryId,
      类目来源: source,
      商品链接: item.link,
      商品详情图: item.detail.join('；'),
      商品属性: attrs.map((a) => a.name + '：' + a.value).join('；'),
      主图视频: item.video,
      '标题建议（待核对）': item.hint,
      类目路径ID: item.categoryIds?.join(' > '),
      资料来源: item.packageRows ? '导入数据包' : item.loaded ? '商品详情' : '搜索列表',
      主图来源: item.main.length
        ? item.mainSource || (item.loaded ? '详情页商品图片' : '列表缩略图')
        : '',
      核对提示: [
        item.error,
        !category && '类目名称待核对',
        !item.loaded && !item.packageRows && '仅列表资料，未读取详情和规格',
        item.variantNote,
      ]
        .filter(Boolean)
        .join('；'),
    };
    item.main.slice(0, 5).forEach((url, i) => {
      info['主图位置' + (i + 1)] = url;
    });
    if (item.packageRows) {
      for (const original of item.packageRows) {
        // 只采用模板字段，不让导入文件覆盖本页商品编号、链接或核对过的类目。
        const data = {
          ...info,
          商品标题: original['商品标题'],
          主图来源: original['主图位置1'] ? '导入数据包' : '',
          规格图来源: original['SKU规格图'] ? '导入数据包' : '',
          价格来源: original['SKU价格'] ? '导入数据包' : '待补',
        };
        for (const column of headers.slice(6, 27)) {
          if (Object.hasOwn(original, column)) data[column] = original[column];
        }
        rows.push(
          row(
            headers.map((k) => data[k]),
            rows.length + 1,
          ),
        );
      }
      continue;
    }
    const images = new Map();
    for (const v of variants) if (v.image) images.set(v.image, (images.get(v.image) || 0) + 1);
    for (const v of variants) {
      const data = {
        ...info,
        SKU规格名称: v.options.map((o) => o.value).join(' / '),
        SKU编码: v.sourceId || (!item.variants.length ? item.sourceSku : ''),
        SKU价格: v.price,
        SKU库存: v.sourceStock,
        SKU规格图: v.image,
        规格图来源: v.image ? v.imageSource || '页面规格选项' : '',
        核对提示: [
          info.核对提示,
          item.loaded && !v.price && '价格待补',
          item.loaded && !item.detail.length && '未读取到详情图',
          item.loaded && !item.variants.length && !item.variantNote && '未读取到独立规格',
          item.variants.length && !v.image ? '未读取到独立规格图' : '',
          images.get(v.image) > 1 && '多个规格共用同一图片链接',
        ]
          .filter(Boolean)
          .join('；'),
        价格来源: !v.price
          ? '待补'
          : v.priceSource ||
            (item.variants.length
              ? '详情页规格'
              : item.priceFromDetail
                ? '详情页展示价'
                : '列表展示价'),
      };
      v.options.forEach((option, i) => {
        data['规格' + (i + 1) + '类型'] = option.name;
        data['规格' + (i + 1)] = option.value;
      });
      rows.push(
        row(
          headers.map((k) => data[k]),
          rows.length + 1,
        ),
      );
    }
  }
  const cols = widths
    .map(
      (w, i) =>
        '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>',
    )
    .join('');
  return singleSheetXlsx(
    '商品数据',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane xSplit="2" ySplit="1" topLeftCell="C2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><cols>' +
      cols +
      '</cols><sheetData>' +
      rows.join('') +
      '</sheetData><autoFilter ref="A1:' +
      columnName(headers.length - 1) +
      rows.length +
      '"/></worksheet>',
  );
}

export function localCatalog() {
  return chrome.runtime.sendMessage({ type: 'category-catalog' }).catch(() => ({}));
}

export async function downloadData(items, catalog) {
  const bytes = await exportData(items, catalog);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
  );
  const day = new Date().toLocaleDateString('sv-SE').replace(/-/g, '');
  a.download =
    '商品运营台_含类目_' +
    (items.length === 1 ? 'ID' + items[0].id : items.length + '件') +
    '_' +
    day +
    '.xlsx';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  return {
    count: items.length,
    matched: items.filter((i) => resolveCategory(i, catalog)[0]).length,
  };
}
