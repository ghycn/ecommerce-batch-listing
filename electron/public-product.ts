import type { SourcePlatform } from '../src/product-links';
import type { LinkItem } from '../src/product-links';
import { saveImageBytes } from './importer';
import type { Asset } from '../src/types';

import { publicImageUrl, type PageProduct } from '../src/link-page';
export { publicImageUrl, readProductPage } from '../src/link-page';
export async function collectLinkImages(
  platform: SourcePlatform,
  urls: Pick<PageProduct, 'main' | 'detail'> & Partial<Pick<PageProduct, 'variants'>>,
  dir: string,
  download: (url: string) => Promise<Buffer>,
  signal: AbortSignal,
) {
  const warnings: string[] = [];
  const assets = new Map<string, Asset>();
  const pending = new Map<string, Promise<Asset | undefined>>();
  let failed = 0;
  const read = async (raw: string): Promise<Asset | undefined> => {
    signal.throwIfAborted();
    const url = publicImageUrl(platform, raw);
    if (!url) {
      failed++;
      return;
    }
    if (!pending.has(url)) {
      pending.set(
        url,
        (async () => {
          try {
            const bytes = await download(url);
            signal.throwIfAborted();
            const asset = await saveImageBytes(bytes, '商品图片', dir);
            asset.name = '商品图-' + asset.id.slice(0, 16) + '.' + asset.format;
            assets.set(asset.id, asset);
            return asset;
          } catch {
            signal.throwIfAborted();
            failed++;
          }
        })(),
      );
    }
    return pending.get(url);
  };
  const variants: LinkItem['variants'] = (urls.variants || []).map(
    ({ options, price, sourceId }) => ({ options, price, sourceId }),
  );
  const queue = [
    ...urls.main.slice(0, 10),
    ...urls.detail.slice(0, 50),
    ...(urls.variants || []).map((s) => s.image || ''),
  ].filter(Boolean);
  const jobs = [...new Set(queue)].slice(0, 100);
  let index = 0;
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (index < jobs.length) await read(jobs[index++]);
    }),
  );
  signal.throwIfAborted();
  const get = async (raw?: string) =>
    raw ? pending.get(publicImageUrl(platform, raw) || '') : undefined;
  const group = async (list: string[]) => {
    const mapped = await Promise.all(list.map(get));
    return [...new Map(mapped.filter((a): a is Asset => !!a).map((a) => [a.id, a])).values()];
  };
  for (const [i, s] of (urls.variants || []).entries()) variants[i].image = await get(s.image);
  const main = await group(urls.main),
    detail = await group(urls.detail);
  if (failed) warnings.push(failed + ' 张图片未能读取');
  if (new Set(queue).size > 100) warnings.push('仅下载前 100 个图片链接，请核对缺图');
  if (!main.length) warnings.push('请补充主图');
  return { main, detail, variants, warnings, assets: [...assets.values()] };
}
