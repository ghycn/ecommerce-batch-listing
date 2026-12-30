import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import { parseProductLink, sourceKey, sourceNames, type SourcePlatform } from './product-links';
import { publicImageUrl, type PageProduct } from './link-page';

export type SourceItem = PageProduct & {
  platform: SourcePlatform;
  goodsId: string;
  listOnly?: boolean;
};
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
  const sourceSku = p.platform === 'jd' ? asText(p.sourceSku, 80) : '';
  if (
    sourceSku &&
    (!/^[1-9]\d{4,23}$/.test(sourceSku) || (/^\d+$/.test(p.goodsId) && sourceSku !== p.goodsId))
  )
    throw Error('京东链接与商品编号不一致');
  if (!Array.isArray(p.variants) || p.variants.length > 400)
    throw Error('单件商品最多支持 400 个规格组合');
  const image = (s: string) => publicImageUrl(p.platform, s) || '';
  const images = (values: string[]) => unique(values.map(image));
  const variants = p.variants.map((s) => {
    const declaredSingle =
      p.variants.length === 1 && /^[1-9]\d{0,24}$/.test(asText(s.sourceId, 80)) && !p.listOnly;
    if (!Array.isArray(s.options) || (!s.options.length && !declaredSingle) || s.options.length > 2)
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
  const skuKeys = new Map<string, string>();
  for (const variant of variants) {
    if (!variant.sourceId) continue;
    const key = JSON.stringify(variant.options.map((o) => [o.name, o.value]).sort());
    const first = skuKeys.get(variant.sourceId);
    if (first && first !== key) throw Error('相同 SKU 编号的规格选项不一致，请核对来源数据');
    skuKeys.set(variant.sourceId, key);
  }
  const attributes = (p.attributes || [])
    .slice(0, 100)
    .map((a) => ({ name: asText(a.name, 100), value: asText(a.value, 500) }))
    .filter((a) => a.name && a.value);
  const warnings = (p.warnings || []).map((w) => asText(w)).slice(0, 12);
  if (p.main.length > 60 || p.detail.length > 60)
    warnings.push('来源相册超过 60 张，需核对图片取舍');
  const main = images(p.main.slice(0, 60)),
    detail = images(p.detail.slice(0, 60));
  if (
    variants.some((v, i) => p.variants[i].image && !v.image) ||
    [...p.main.slice(0, 60), ...p.detail.slice(0, 60)].some((url) => url && !image(url))
  )
    warnings.push('部分图片未能读取，请核对原素材');
  if (!main.length) warnings.push('请补充主图');
  if (!variants.length) warnings.push('未识别完整规格，暂用默认规格');
  if (variants.length ? variants.some((s) => !s.price) : !money(p.price))
    warnings.push('请补齐售价');
  return {
    platform: p.platform,
    goodsId: p.goodsId,
    ...(sourceSku ? { sourceSku } : {}),
    title: asText(p.title),
    ...(p.listOnly === true && !variants.length ? { listOnly: true } : {}),
    sourceCategory: asText(p.sourceCategory),
    sourceCategoryId: /^[1-9]\d{0,19}$/.test(asText(p.sourceCategoryId))
      ? asText(p.sourceCategoryId)
      : '',
    categorySource: asText(p.categorySource, 60),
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

// 两份相册可能各自缺了几张。每对相邻图片形成顺序约束，只有唯一的排序才能直接采用。
function mergeAlbum(a: string[], b: string[], label: string, issues: string[]) {
  const lists = [unique(a), unique(b)];
  if (!lists[0].length || !lists[1].length) return unique([...a, ...b]);
  const primary = unique([...a, ...b]);
  const after = new Map(primary.map((k) => [k, new Set<string>()]));
  const count = new Map(primary.map((k) => [k, 0]));
  for (const list of lists) {
    for (let i = 1; i < list.length; i++) {
      const edges = after.get(list[i - 1])!;
      if (edges.has(list[i])) continue;
      edges.add(list[i]);
      count.set(list[i], count.get(list[i])! + 1);
    }
  }
  const ordered: string[] = [];
  const ready = primary.filter((k) => !count.get(k));
  while (ready.length === 1) {
    const head = ready.pop()!;
    ordered.push(head);
    for (const next of after.get(head)!) {
      const n = count.get(next)! - 1;
      count.set(next, n);
      if (!n) ready.push(next);
    }
  }
  if (ordered.length === primary.length) return ordered;
  issues.push('来源' + label + '顺序无法唯一核对，保留首份顺序并列出新增图片，请核实');
  return primary;
}

export function mergeSourceItems(a: SourceItem, b: SourceItem): SourceItem {
  if (itemKey(a) !== itemKey(b)) throw Error('来源商品不一致，不能合并');
  if (a.sourceSku && b.sourceSku && a.sourceSku !== b.sourceSku)
    throw Error('来源 SKU 编号不一致，不能合并');
  // 列表只提供参考价。优先保留数据包的主图顺序和真实规格。
  if (a.listOnly && !b.listOnly) return mergeSourceItems(b, a);
  if (a.sourceCategoryId && b.sourceCategoryId && a.sourceCategoryId !== b.sourceCategoryId)
    throw Error('商品 ' + a.goodsId + ' 的两份表格中类目 ID 不一致，请核对后再导入');
  const key = (s: SourceItem['variants'][number]) =>
    JSON.stringify(s.options.map((o) => [o.name.trim(), o.value.trim()]).sort());
  const conflicts: string[] = [];
  if (a.brand && b.brand && a.brand.trim() !== b.brand.trim())
    conflicts.push('两份资料的品牌不一致，请核对授权品牌');
  if (a.sourceCategory && b.sourceCategory && a.sourceCategory !== b.sourceCategory)
    conflicts.push('两份资料的来源类目不一致，请核对');
  for (const attr of a.attributes || []) {
    const other = b.attributes?.find((x) => x.name === attr.name);
    if (other?.value && attr.value && other.value !== attr.value)
      conflicts.push('来源属性「' + attr.name + '」不一致，请核对');
  }
  const main = b.listOnly && a.main.length ? a.main : mergeAlbum(a.main, b.main, '主图', conflicts);
  const detail = mergeAlbum(a.detail, b.detail, '详情图', conflicts);
  const variants = a.variants.map((s) => ({ ...s }));
  for (const row of b.variants) {
    const found =
      (row.sourceId && variants.find((s) => s.sourceId === row.sourceId)) ||
      variants.find((s) => key(s) === key(row));
    if (!found) {
      variants.push(row);
      continue;
    }
    if (found.sourceId && row.sourceId && found.sourceId !== row.sourceId)
      throw Error('相同规格的 SKU 编号不一致，不能合并');
    if (key(found) !== key(row)) throw Error('相同 SKU 编号的规格选项不一致，不能合并');
    if (found.price && row.price && Number(found.price) !== Number(row.price)) {
      if (found.sourceId && row.sourceId)
        throw Error('相同 SKU 的售价不一致，请核对来源时间和活动价');
      conflicts.push('同名规格售价不一致，保留首份资料的价格，请核实');
    }
    if (found.image && row.image && found.image !== row.image)
      conflicts.push('同一 SKU 的规格图不一致，请核对');
    found.price ||= row.price;
    found.image ||= row.image;
    found.sourceId ||= row.sourceId;
    found.sourceStock ||= row.sourceStock;
  }
  const attrs = new Map([...(b.attributes || []), ...(a.attributes || [])].map((o) => [o.name, o]));
  return cleanItem({
    ...a,
    platform: b.platform === 'tmall' ? b.platform : a.platform,
    sourceSku: a.sourceSku || b.sourceSku,
    sourceCategory: a.sourceCategory || b.sourceCategory,
    sourceCategoryId: a.sourceCategoryId || b.sourceCategoryId,
    categorySource: a.sourceCategory ? a.categorySource : b.categorySource,
    variants,
    attributes: [...attrs.values()],
    price: a.price || b.price,
    brand: a.brand || b.brand,
    main,
    detail,
    video: a.video || b.video,
    warnings: [...new Set([...conflicts, ...(a.warnings || []), ...(b.warnings || [])])].filter(
      (w) =>
        /不一致|顺序无法唯一|未能读取|超过 60|未能解析|过多或维度/.test(w) &&
        !(detail.length && w === '未能读取详情图，请核对来源详情页'),
    ),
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

// 保留原始单元格。扩展合并数据包时不应把空规格变成「默认规格」，也不能改写来源库存。
export async function readDtsRows(data: Uint8Array): Promise<Record<string, string>[]> {
  if (data.length > 80 * 1024 * 1024) throw Error('表格过大，请分批导入');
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
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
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
  const records: Record<string, string>[] = [];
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
    if (
      row.includes('商品ID') &&
      (row.includes('商品标题') ||
        (row.includes('标题') && row.includes('类目') && row.includes('主图')))
    ) {
      header = row;
      continue;
    }
    if (!row[header.indexOf('商品ID')]) continue;
    const record: Record<string, string> = Object.create(null);
    header.forEach((key, i) => {
      if (key) record[key] = row[i] || '';
    });
    records.push(record);
  }
  if (!records.length) throw Error('请使用含商品ID的店透视商品列表、商品数据包或类目导出表');
  return records;
}

export function workbookCategory(row: Record<string, string>) {
  const category = row['商品类目'] || row['类目路径'] || row['类目'] || '';
  return /^(?:-|--|暂无数据|官方暂无数据|未知|待核对)$/.test(category) ? '' : category;
}

export async function readDtsWorkbook(data: Uint8Array): Promise<SourceItem[]> {
  const result = new Map<string, SourceItem>();
  const previous = new Map<string, SourcePlatform | null>();
  for (const row of await readDtsRows(data)) {
    const value = (k: string) => row[k] || '';
    const goodsId = value('商品ID');
    const isList = !Object.hasOwn(row, '商品标题');
    const listOnly =
      isList ||
      value('资料来源') === '搜索列表' ||
      (!value('资料来源') &&
        value('价格来源') === '列表展示价' &&
        !value('SKU规格名称') &&
        !value('规格1') &&
        !value('商品详情图') &&
        !value('商品属性'));
    const declared = (Object.keys(sourceNames) as SourcePlatform[]).find(
      (k) => sourceNames[k] === value('来源平台'),
    );
    let platform: SourcePlatform | undefined =
      declared ||
      (value('是否天猫') === '是' ? 'tmall' : value('是否天猫') === '否' ? 'taobao' : undefined);
    const link = value('商品链接');
    if (link) {
      try {
        const parsed = parseProductLink(link.startsWith('//') ? 'https:' + link : link);
        if (declared && sourceKey(declared) !== sourceKey(parsed.platform))
          throw new RangeError('商品 ' + goodsId + ' 的链接与来源平台不一致');
        // 京东新版链接是独立的字母数字标识，详情页可另外提供可读的数字货号。
        const opaque =
          parsed.platform === 'jd' && /[a-z_-]/i.test(parsed.goodsId) && /^\d+$/.test(goodsId);
        if (parsed.goodsId && parsed.goodsId !== goodsId && !opaque)
          throw new RangeError('商品 ' + goodsId + ' 的链接与编号不一致');
        if (platform !== 'tmall' || parsed.platform !== 'taobao') platform = parsed.platform;
      } catch (error) {
        if (error instanceof RangeError) throw error;
      }
    }
    const known = previous.get(goodsId);
    if (!platform && known === null)
      throw Error('商品 ' + goodsId + ' 涉及多个平台，请补充每行的来源平台');
    platform ||= known || 'taobao';
    previous.set(
      goodsId,
      known === null || (known && sourceKey(known) !== sourceKey(platform)) ? null : platform,
    );
    const key = sourceKey(platform) + ':' + goodsId;
    if (!result.has(key)) {
      const attrs = value('商品属性')
        .split(/[；;\n]/)
        .map((s) => s.match(/^([^：:]+)[：:](.+)$/))
        .flatMap((m) => (m ? [{ name: m[1].trim(), value: m[2].trim() }] : []));
      result.set(key, {
        goodsId,
        platform,
        title: value('商品标题') || value('标题'),
        sourceCategory: workbookCategory(row),
        listOnly,
        sourceCategoryId: value('商品类目ID') || value('类目ID'),
        categorySource: value('类目来源') || (isList ? '店透视列表' : ''),
        price: listOnly ? value('价格') || value('SKU价格') : '',
        brand: attrs.find((a) => a.name === '品牌')?.value || '',
        attributes: attrs,
        main: isList
          ? [value('主图')]
          : Object.keys(row)
              .filter((h) => /^主图位置\d+$/.test(h))
              .map(value),
        detail: value('商品详情图').split(/[；;\s]+/),
        video: value('主图视频'),
        variants: [],
        warnings: [],
      });
      if (result.size > 50) throw Error('一次最多导入 50 件商品');
    }
    const item = result.get(key)!;
    const categoryId = value('商品类目ID') || value('类目ID');
    if (item.sourceCategoryId && categoryId && item.sourceCategoryId !== categoryId)
      throw Error('商品 ' + goodsId + ' 在同一表内存在不同类目 ID');
    item.sourceCategory ||= workbookCategory(row);
    item.sourceCategoryId ||= categoryId;
    if (listOnly) continue;
    if (platform === 'jd' && value('核对提示') && item.warnings.length < 12) {
      const notes = value('核对提示').slice(0, 1200).split('；');
      item.warnings = unique([
        ...item.warnings,
        ...notes.filter((n) => /当前 SKU|公开标价/.test(n)),
      ]);
    }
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
  return [...result.values()].map((row) => {
    const item = cleanItem(row);
    // 京东新版链接中短码与数字货号不同，表格中须有唯一同号规格才能认定当前款。
    if (item.platform === 'jd' && /^[1-9]\d{4,23}$/.test(item.goodsId)) {
      const current = item.variants.filter((v) => v.sourceId === item.goodsId);
      if (current.length === 1) {
        item.sourceSku = item.goodsId;
        item.price = current[0].price;
      }
    }
    return item;
  });
}
