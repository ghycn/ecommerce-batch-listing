import type { JdGallery } from './jd-public';
import { publicImageUrl } from './link-page';

const maxSheetBytes = 2_000_000;

// 同一系列的多个 SKU 可以共用一份样式。只看本商品介绍节点引用的模块，不执行样式。
export function jdGallerySheet(raw: string) {
  if (typeof raw !== 'string' || raw.length > 1024) return;
  try {
    const address = new URL(raw.startsWith('//') ? 'https:' + raw : raw);
    if (
      address.origin !== 'https://sku-market-gw.jd.com' ||
      address.username ||
      address.password ||
      !/^\/css\/pc\/\d{5,24}\.css$/.test(address.pathname)
    )
      return;
    const stamp = address.searchParams.get('t');
    address.search = '';
    address.hash = '';
    if (stamp && /^\d{1,18}$/.test(stamp)) address.searchParams.set('t', stamp);
    return address.href;
  } catch {
    return;
  }
}
export function galleryUrls(css: string, modules: string[]) {
  if (
    typeof css !== 'string' ||
    css.length > maxSheetBytes ||
    !Array.isArray(modules) ||
    modules.length > 100
  )
    return [];
  const refs = new Set(modules);
  const images = new Map<string, string>();
  const ambiguous = new Set<string>();
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, key, style] of rules.matchAll(/\.([Mm]\d{5,32})\s*\{([^{}]{1,4096})\}/g)) {
    if (!refs.has(key)) continue;
    for (const [, raw] of style.matchAll(
      /(?:^|;)\s*background(?:-image)?\s*:\s*(?:[^;{}]*?\s)?url\(\s*["']?([^"')\s]+)["']?\s*\)/gi,
    )) {
      const url = publicImageUrl('jd', raw);
      if (!url || !/\.(?:360buyimg|jdcdn)\.com$/i.test(new URL(url).hostname)) continue;
      if (images.has(key) && images.get(key) !== url) ambiguous.add(key);
      images.set(key, url);
    }
  }
  return [
    ...new Set(
      modules.flatMap((key) => (!ambiguous.has(key) && images.has(key) ? [images.get(key)!] : [])),
    ),
  ];
}
async function readSheet(url: string, stop: AbortSignal) {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(6000)]);
  const response = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal,
    headers: { accept: 'text/css' },
  });
  if (
    !response.ok ||
    !response.body ||
    !/^text\/css(?:;|$)/i.test(response.headers.get('content-type') || '') ||
    Number(response.headers.get('content-length')) > maxSheetBytes
  ) {
    await response.body?.cancel();
    return '';
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0,
    css = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      signal.throwIfAborted();
      bytes += value.byteLength;
      if (bytes > maxSheetBytes) {
        await reader.cancel();
        return '';
      }
      css += decoder.decode(value, { stream: true });
    }
    return css + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export async function completeJdGallery(
  item: { sourceSku?: string; detail: string[]; warnings: string[] },
  gallery: JdGallery,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (
    !gallery ||
    !item.sourceSku ||
    item.sourceSku !== gallery.sku ||
    !/^[1-9]\d{4,23}$/.test(item.sourceSku) ||
    !Array.isArray(gallery.modules) ||
    !gallery.modules.length ||
    gallery.modules.length > 100 ||
    !gallery.modules.every((k) => typeof k === 'string' && /^M\d{5,32}$/.test(k))
  )
    return;
  const url = jdGallerySheet(gallery.url);
  if (!url) return;
  let images: string[] = [];
  try {
    const css = await readSheet(url, signal);
    signal.throwIfAborted();
    images = galleryUrls(css, gallery.modules);
  } catch {
    signal.throwIfAborted();
  }
  if (images.length) item.detail = [...new Set([...images, ...item.detail])].slice(0, 60);
  if (item.detail.length < gallery.modules.length)
    item.warnings.push('京东商品介绍有部分图片未能核对，请检查详情图');
}
