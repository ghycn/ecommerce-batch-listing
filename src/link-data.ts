import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import { sourceKey, sourceNames, type SourcePlatform } from './product-links';
import { publicImageUrl, type PageProduct } from './link-page';

export type SourceItem = PageProduct & { platform: SourcePlatform; goodsId: string };
const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
const asText = (v: unknown, n = 200) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const money = (value: unknown) =>
  typeof value === 'string' && /^\d{1,8}(\.\d{1,2})?$/.test(value) && Number(value) > 0
    ? value
    : '';
export const itemKey = (p: SourceItem) => sourceKey(p.platform) + ':' + p.goodsId;
export function cleanItem(p: SourceItem): SourceItem {
  if (
    !p ||
    !Object.hasOwn(sourceNames, p.platform) ||
    typeof p.goodsId !== 'string' ||
    !(p.platform === 'jd' ? /^[\w-]{3,48}$/ : /^[1-9]\d{2,24}$/).test(p.goodsId) ||
    !asText(p.title)
  )
    throw Error('商品数据缺少有效的平台、编号或标题');
  if (!Array.isArray(p.variants) || p.variants.length > 400)
    throw Error('单件商品最多支持 400 个规格组合');
  const image = (s: string) => publicImageUrl(p.platform, s) || '';
  const images = (values: string[]) => unique(values.map(image));
  const variants = p.variants.map((s) => {
    if (!Array.isArray(s.options) || !s.options.length || s.options.length > 2)
      throw Error('规格组合须包含 1 到 2 个维度');
    const options = s.options.map((o) => ({
      name: asText(o.name, 50),
      value: asText(o.value, 100),
    }));
    return {
      options,
      price: money(s.price),
      image: s.image ? image(s.image) : undefined,
      sourceId: asText(s.sourceId, 80),
      sourceStock: asText(s.sourceStock, 20),
    };
  });
  const attributes = (p.attributes || [])
    .slice(0, 100)
    .map((a) => ({ name: asText(a.name, 100), value: asText(a.value, 500) }))
    .filter((a) => a.name && a.value);
  const warnings = (p.warnings || []).map((w) => asText(w)).slice(0, 12);
  const main = images(p.main.slice(0, 12)),
    detail = images(p.detail.slice(0, 50));
  if (!main.length) warnings.push('请补充主图');
  if (!variants.length) warnings.push('未识别完整规格，暂用默认规格');
  if (variants.length ? variants.some((s) => !s.price) : !money(p.price))
    warnings.push('请补齐售价');
  return {
    platform: p.platform,
    goodsId: p.goodsId,
    title: asText(p.title),
    brand: asText(p.brand, 100),
    price: money(p.price),
    variants,
    attributes,
    main,
    detail,
    warnings: unique(warnings),
    video: p.video ? image(p.video) : undefined,
  };
}

export function mergeSourceItems(a: SourceItem, b: SourceItem): SourceItem {
  if (itemKey(a) !== itemKey(b)) throw Error('来源商品不一致，不能合并');
  const key = (s: SourceItem['variants'][number]) =>
    JSON.stringify(s.options.map((o) => [o.name.trim(), o.value.trim()]).sort());
  const variants = a.variants.map((s) => ({ ...s }));
  for (const row of b.variants) {
    const found =
      (row.sourceId && variants.find((s) => s.sourceId === row.sourceId)) ||
      variants.find((s) => key(s) === key(row));
    if (!found) {
      variants.push(row);
      continue;
    }
    found.price ||= row.price;
    found.image ||= row.image;
    found.sourceId ||= row.sourceId;
    found.sourceStock ||= row.sourceStock;
  }
  const attrs = new Map([...(b.attributes || []), ...(a.attributes || [])].map((o) => [o.name, o]));
  return cleanItem({
    ...a,
    variants,
    attributes: [...attrs.values()],
    price: a.price || b.price,
    brand: a.brand || b.brand,
    main: unique([...a.main, ...b.main]),
    detail: unique([...a.detail, ...b.detail]),
    video: a.video || b.video,
    warnings: [],
  });
}

export function parseLinkPackage(input: string): SourceItem[] {
  const data = JSON.parse(input);
  if (
    data.format !== 'goods-links-v1' ||
    !Array.isArray(data.items) ||
    !data.items.length ||
    data.items.length > 50
  )
    throw Error('请使用采集助手导出的商品数据包（1–50 件）');
  return data.items.map(cleanItem);
}

export async function readDtsWorkbook(data: Uint8Array): Promise<SourceItem[]> {
  if (data.length > 20 * 1024 * 1024) throw Error('表格过大，请分批导入');
  const zip = await JSZip.loadAsync(data);
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@',
    parseTagValue: false,
    removeNSPrefix: true,
    processEntities: false,
  });
  const read = async (name: string) => {
    const file = zip.file(name);
    if (!file) return {};
    const size = (file as unknown as { _data?: { uncompressedSize?: number } })._data
      ?.uncompressedSize;
    if (!size || size > 32 * 1024 * 1024) throw Error('商品表格内容过大');
    const xml = await file.async('string');
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('表格包含不支持的内容');
    return parser.parse(xml);
  };
  const list = (v: any): any[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
  const str = (v: any): string =>
    String(v?.['#text'] ?? v ?? '')
      .trim()
      .replace(/&amp;/g, '&');
  const cell = (si: any): string =>
    si?.r
      ? list(si.r)
          .map((r) => str(r.t))
          .join('')
      : str(si?.t);
  const shared = list((await read('xl/sharedStrings.xml')).sst?.si).map(cell);
  const rows = list((await read('xl/worksheets/sheet1.xml')).worksheet?.sheetData?.row);
  if (rows.length > 20003) throw Error('表格超过 2 万行，请拆分');
  const result = new Map<string, SourceItem>();
  let header: string[] = [];
  for (const raw of rows) {
    const row: string[] = [];
    for (const c of list(raw.c)) {
      const col =
        (String(c['@r'] || '').match(/^[A-Z]+/)?.[0] || '')
          .split('')
          .reduce((n, s) => n * 26 + s.charCodeAt(0) - 64, 0) - 1;
      if (col >= 0 && col < 100)
        row[col] = c['@t'] === 's' ? shared[Number(c.v)] : c.is ? cell(c.is) : str(c.v);
    }
    if (row.includes('商品ID') && row.includes('商品标题')) {
      header = row;
      continue;
    }
    const value = (k: string) => row[header.indexOf(k)] || '';
    const goodsId = value('商品ID');
    if (!goodsId) continue;
    if (!result.has(goodsId)) {
      const attrs = value('商品属性')
        .split(/[；;\n]/)
        .map((s) => s.match(/^([^：:]+)[：:](.+)$/))
        .flatMap((m) => (m ? [{ name: m[1].trim(), value: m[2].trim() }] : []));
      const link = value('商品链接');
      const platform = link.includes('tmall.')
        ? 'tmall'
        : link.includes('jd.com')
          ? 'jd'
          : link.includes('yangkeduo.')
            ? 'pdd'
            : /douyin|jinritemai/.test(link)
              ? 'douyin'
              : 'taobao';
      result.set(goodsId, {
        goodsId,
        platform,
        title: value('商品标题'),
        price: '',
        brand: attrs.find((a) => a.name === '品牌')?.value || '',
        attributes: attrs,
        main: header.flatMap((h, i) => (/^主图位置\d+$/.test(h) && row[i] ? [row[i]] : [])),
        detail: value('商品详情图').split(/[；;\s]+/),
        video: value('主图视频'),
        variants: [],
        warnings: [],
      });
      if (result.size > 50) throw Error('一次最多导入 50 件商品');
    }
    const item = result.get(goodsId)!;
    const options = [1, 2, 3]
      .map((i) => ({ name: value('规格' + i + '类型') || '规格' + i, value: value('规格' + i) }))
      .filter((o) => o.value);
    if (options.length > 2)
      throw Error('商品 ' + goodsId + ' 有超过两组规格，请先在表格中合并多余维度');
    if (!options.length && value('SKU规格名称'))
      options.push({ name: '款式', value: value('SKU规格名称') });
    if (!options.length) options.push({ name: '规格', value: '默认规格' });
    item.variants.push({
      options,
      price: value('SKU价格'),
      sourceId: value('SKU编码'),
      sourceStock: value('SKU库存'),
      image: value('SKU规格图'),
    });
  }
  if (!result.size) throw Error('未识别到店透视商品数据包，请确认包含商品ID、商品标题列');
  return [...result.values()].map(cleanItem);
}
