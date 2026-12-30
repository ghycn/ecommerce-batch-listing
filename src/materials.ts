import type { Asset, PlatformId, Product } from './types';
import { linkTarget, safeImageName } from './domain';
import { toTargetProduct } from './product-links';

export type MaterialFile<T> = { relative: string; file: T };
export type MaterialGroup<T> = {
  path: string;
  title: string;
  main: MaterialFile<T>[];
  detail: MaterialFile<T>[];
  sku: MaterialFile<T>[];
  extra: MaterialFile<T>[];
  books: MaterialFile<T>[];
  notes: string[];
};
const compare = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const role = (name: string) => {
  if (/^(?:sku|销售属性|规格|颜色图|色卡|款式)/i.test(name)) return 'sku';
  if (/^(?:详情|描述|细节|商品介绍|detail|description|长图)/i.test(name))
    return /长图|拼接|合并|long/i.test(name) ? 'long' : 'detail';
  if (/^(?:主图|首图|轮播|封面|main|cover|gallery)/i.test(name)) return 'main';
};
export function organizeMaterials<T>(files: MaterialFile<T>[]): MaterialGroup<T>[] {
  if (files.length > 600) throw Error('每批最多 600 个文件，请分批导入');
  const groups = new Map<string, MaterialGroup<T> & { long: MaterialFile<T>[] }>();
  for (const item of files) {
    const parts = item.relative.normalize('NFC').split('/');
    if (
      parts.length > 18 ||
      parts.some((s) => !s || s === '.' || s === '..' || s.includes('\\') || s.includes('\0'))
    )
      throw Error('文件路径无效，请重新选择商品目录');
    if (parts.some((s) => s.startsWith('.') || s.startsWith('~$') || s === '__MACOSX')) continue;
    const name = parts.pop()!;
    if (!/\.(?:jpg|jpeg|png|webp|xlsx)$/i.test(name)) continue;
    if (!safeImageName(name)) throw Error('文件名不支持，请检查 ' + name);
    const folderIndex = parts.findIndex((segment, i) => i > 0 && !!role(segment));
    const folder = folderIndex < 0 ? parts : parts.slice(0, folderIndex);
    const title = folder.at(-1) || '本地商品';
    const path = folder.join('/');
    const group = groups.get(path) || {
      path,
      title,
      main: [],
      detail: [],
      sku: [],
      books: [],
      notes: [],
      extra: [],
      long: [],
    };
    const kind = /\.xlsx$/i.test(name)
      ? 'books'
      : folderIndex >= 0
        ? role(parts[folderIndex])
        : role(name);
    (group[kind || 'extra'] as MaterialFile<T>[]).push(item);
    groups.set(path, group);
  }
  for (const group of groups.values()) {
    if (group.long.length) {
      if (group.detail.length)
        group.notes.push('已有分片，跳过 ' + group.long.length + ' 张备用长图');
      else group.detail.push(...group.long);
    }
    if (group.extra.length && !group.books.length) {
      if (!group.main.length) {
        group.main.push(...group.extra);
        group.notes.push('未分组图片暂列为主图，请核实图片用途');
      } else group.notes.push(group.extra.length + ' 张图片未分类，请核对用途');
    }
    for (const list of [group.main, group.detail, group.sku, group.books, group.extra])
      list.sort(
        (a, b) => compare.compare(a.relative, b.relative) || a.relative.localeCompare(b.relative),
      );
  }
  if (groups.size > 200) throw Error('每批最多 200 件商品');
  return [...groups.values()].sort((a, b) => compare.compare(a.path, b.path));
}

type Album = MaterialGroup<Asset>;
export type MaterialDefaults = {
  price?: string;
  stock?: string;
  category?: string;
  brand?: string;
  freight?: string;
  originProvince?: string;
  originCity?: string;
  shipping?: string;
  reference?: string;
};
const ids = (items: MaterialFile<Asset>[]) => items.map((v) => v.file.id);
const same = (a: string[], b: string[]) =>
  a.length === b.length && a.every((v, i) => !!v && v === b[i]);
export function knownMaterials(group: Album, target: PlatformId, library: Product[]) {
  if (!group.main.length || group.extra.length || (!group.detail.length && !group.sku.length))
    return;
  const matches = library.filter((p) => {
    if (p.demo || target !== linkTarget(p)) return false;
    const id = (name: string) => p.images[name]?.id || '';
    if (!same(p.main.map(id), ids(group.main)) || !same(p.detail.map(id), ids(group.detail)))
      return false;
    if (!group.sku.length) return p.skus.length === 1 && !p.skus[0].image;
    const seen = new Set<string>();
    const byOption = new Map(group.sku.map(({ file }) => [materialVariant(file.name), file.id]));
    return (
      byOption.size === group.sku.length &&
      p.skus.length === group.sku.length &&
      p.skus.every((s) => {
        const key = s.options?.length === 1 ? s.options[0].value.normalize('NFC').trim() : '';
        if (!key || seen.has(key) || !s.image || byOption.get(key) !== id(s.image)) return false;
        seen.add(key);
        return true;
      })
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export const materialVariant = (name: string) =>
  name
    .normalize('NFC')
    .replace(/\.[^.]+$/, '')
    .replace(/^\d{1,3}[-_、. ]+(?=\D)/, '')
    .trim();
// 构造短商品编码时纳入每个图片位、顺序和规格名，避免共用首图的不同商品互相覆盖。
// 这里的 FNV-1a 仅用于本机短编码。复用仍逐项比较原图 SHA-256 与规格，不依赖短编码。
function albumCode(group: Album) {
  const data = JSON.stringify([
    group.title.normalize('NFC'),
    ids(group.main),
    ids(group.detail),
    group.sku.map(({ file }) => [materialVariant(file.name), file.id]),
  ]);
  let value = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(data))
    value = BigInt.asUintN(64, (value ^ BigInt(byte)) * 0x100000001b3n);
  return value.toString(16).padStart(16, '0');
}
export function materialProduct(
  group: Album,
  target: PlatformId,
  defaults: MaterialDefaults,
  library: Product[],
) {
  const old = knownMaterials(group, target, library);
  const applyDefaults = (p: Product) => {
    const stock = defaults.stock?.trim(),
      price = defaults.price?.trim();
    if (stock || price)
      for (const sku of p.skus) {
        if (stock) sku.stock = stock;
        if (price) {
          sku.single = price;
          if (target === 'douyin' || target === 'pdd') sku.group = price;
        }
      }
    for (const key of ['brand', 'category', 'freight', 'shipping', 'reference'] as const)
      if (defaults[key]?.trim()) p[key] = defaults[key]!.trim();
    if (defaults.category?.trim() && p.transfer) p.transfer.automatic = false;
    if (p.taobao) {
      if (defaults.originProvince?.trim()) p.taobao.originProvince = defaults.originProvince.trim();
      if (defaults.originCity?.trim()) p.taobao.originCity = defaults.originCity.trim();
    }
    return p;
  };
  if (old) return applyDefaults(structuredClone(old));
  const skuLabel = target === 'taobao' ? '颜色分类' : target === 'jd' ? '规格' : '款式';
  const first = group.main[0]?.file || group.detail[0]?.file || group.sku[0]?.file;
  if (!first) throw Error(group.title + ' 没有可导入的图片');
  const id = albumCode(group);
  const p = toTargetProduct(
    {
      platform: target,
      goodsId: id,
      title: group.title,
      brand: '',
      price: '',
      main: group.main.map((v) => v.file),
      detail: group.detail.map((v) => v.file),
      variants: group.sku.map(({ file }) => ({
        price: '',
        options: [{ name: skuLabel, value: materialVariant(file.name) }],
        image: file,
      })),
      warnings: [],
    },
    target,
    { ...defaults, autoCategory: true },
  );
  p.source = '本地素材 · ' + group.title;
  p.code = 'LOCAL-' + target.toUpperCase() + '-' + id;
  p.transfer = {
    source: 'local',
    sourceId: id,
    category: '',
    automatic: !defaults.category?.trim(),
  };
  if (group.extra.length) p.transfer.review = group.notes.filter((n) => !n.includes('备用长图'));
  for (const sku of p.skus) sku.stock = '';
  return applyDefaults(p);
}

export type MaterialRole = 'main' | 'detail' | 'sku' | 'skip';
export function assignMaterialImages(
  group: Album,
  choices: Record<string, MaterialRole | undefined>,
): Album {
  if (!group.extra.length) return group;
  const loose = new Set(group.extra.map((f) => f.relative));
  const proposed = new Set(group.main.map((f) => f.relative));
  const result: Album = {
    ...group,
    main: group.main.filter((f) => !loose.has(f.relative)),
    detail: [...group.detail],
    sku: [...group.sku],
    extra: [],
    notes: group.notes.filter((n) => !n.includes('未分组') && !n.includes('未分类')),
  };
  for (const img of group.extra) {
    const role = choices[img.relative];
    if (!role) {
      result.extra.push(img);
      if (proposed.has(img.relative)) result.main.push(img);
    } else if (role !== 'skip') result[role].push(img);
  }
  if (result.extra.length) result.notes.push(result.extra.length + ' 张图片未分类，请核实图片用途');
  if (!result.main.length && !result.detail.length && !result.sku.length)
    result.notes.push('还没有分配图片，本组暂不导入');
  return result;
}
