import fs from 'node:fs/promises';
import path from 'node:path';
import { parseProductLink, sourceKey } from '../src/product-links';
import { readDtsWorkbook, type SourceItem } from '../src/link-data';
import JSZip from 'jszip';

/** 在已连接浏览器内运行。只允许对当前宝贝的店透视菜单请求一次 Excel。 */
export function requestDtsExport(goodsId: string, openMenu: boolean, doc: Document = document) {
  if (
    !doc.querySelector('a[href^="https://diantoushi.com/"], #dts_assistant') ||
    doc.body.innerText.match(/宝贝ID\s*[:：]\s*(\d+)/)?.[1] !== goodsId
  )
    return 'unavailable';
  const visible = (selector: string, label: RegExp) =>
    Array.from(doc.querySelectorAll<HTMLElement>(selector)).filter((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && label.test(el.innerText.trim());
    });
  const links = visible('li, [role="menuitem"]', /^下载\s*excel$/i);
  if (links.length === 1) {
    links[0].click();
    return 'requested';
  }
  if (!openMenu || links.length > 1) return 'unavailable';
  const buttons = visible('button,[role="button"]', /^商品图下载[\s\uE000-\uF8FF]*$/);
  if (buttons.length !== 1) return 'unavailable';
  buttons[0].click();
  return 'opened';
}

/** 只查找店透视已下载的同编号数据包，文件名和表内商品 ID 均需匹配。 */
export async function findDtsProduct(directory: string, input: string) {
  const { goodsId, platform } = parseProductLink(input);
  if (!goodsId || sourceKey(platform) !== 'taobao') return;
  const re = new RegExp(`^店透视_商品数据包_ID${goodsId}_\\d{8}(?: ?\\(\\d+\\))?\\.xlsx$`, 'i');
  const files = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
  const matches = await Promise.all(
    files
      .filter((f) => f.isFile() && re.test(f.name))
      .map(async (f) => {
        const file = path.join(directory, f.name);
        const stat = await fs.lstat(file).catch(() => null);
        return stat && stat.isFile() && stat.size <= 20 * 1024 * 1024
          ? { file, mtime: stat.mtimeMs }
          : null;
      }),
  );
  for (const candidate of matches
    .filter((m) => m !== null)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 3)) {
    try {
      const data = await readDtsWorkbook(await fs.readFile(candidate.file));
      const item = data.find((p) => p.goodsId === goodsId && sourceKey(p.platform) === 'taobao');
      if (item)
        return {
          ...item,
          platform,
          downloadDay: path.basename(candidate.file).match(/_(\d{8})/)![1],
        };
    } catch {
      /* 不完整的下载不应阻止读取页面。 */
    }
  }
}

/** 直接读内存中的图片条目，不把 ZIP 文件名用作本地路径。 */
export async function readDtsImages(directory: string, item: SourceItem, day: string) {
  const result = new Map<string, Buffer>();
  if (!/^\d{8}$/.test(day) || !/^\d+$/.test(item.goodsId) || sourceKey(item.platform) !== 'taobao')
    return result;
  const name = `店透视_下载全部（多文件）_ID${item.goodsId}_${day}.zip`;
  const file = path.join(directory, name);
  const stat = await fs.lstat(file).catch(() => null);
  if (!stat?.isFile() || stat.size > 120 * 1024 * 1024) return result;
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  const byOption = new Map<string, Set<string>>();
  for (const v of item.variants) {
    if (!v.image) continue;
    for (const o of v.options) {
      const matches = byOption.get(o.value) ?? new Set<string>();
      matches.add(v.image);
      byOption.set(o.value, matches);
    }
  }
  let total = 0;
  for (const entry of Object.values(zip.files)) {
    const group = entry.name.match(/^(1比1主图|详情图)\/\1_(\d+)\.(?:jpg|jpeg|webp|png)$/i);
    const sku = entry.name.match(/^SKU图\/SKU图_\d+_(.+)\.(?:jpg|jpeg|webp|png)$/i);
    const match = sku && byOption.get(sku[1]);
    const url = group
      ? (group[1] === '详情图' ? item.detail : item.main)[Number(group[2]) - 1]
      : match?.size === 1
        ? [...match][0]
        : undefined;
    if (!url || result.has(url)) continue;
    const size = (entry as unknown as { _data?: { uncompressedSize: number } })._data
      ?.uncompressedSize;
    if (!size || size > 12 * 1024 * 1024 || total + size > 120 * 1024 * 1024) continue;
    const bytes = await entry.async('nodebuffer');
    total += bytes.length;
    result.set(url, bytes);
  }
  return result;
}
