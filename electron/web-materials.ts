import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { IncomingMessage } from 'node:http';
import { safeImageName, LOCAL_IMAGE_MAX_BYTES } from '../src/domain';
import type { Asset } from '../src/types';
import { parseWorkbook, saveImageBytes } from './importer';
import type { Store } from './store';

export async function knownUploads(store: Store, root: string, query: unknown) {
  if (
    !Array.isArray(query) ||
    query.length > 600 ||
    query.some((id) => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))
  )
    throw Error('素材标识不正确');
  const ids = new Set(query);
  const found: Asset[] = [];
  for (const asset of store.all<Asset>('assets')) {
    if (!ids.has(asset.id)) continue;
    const filename = path.join(root, asset.id);
    try {
      const info = await fs.lstat(filename);
      if (!info.isFile() || info.size !== asset.bytes || info.size > LOCAL_IMAGE_MAX_BYTES)
        continue;
      const digest = createHash('sha256')
        .update(await fs.readFile(filename))
        .digest('hex');
      if (digest === asset.id) found.push(asset);
    } catch {
      /* 文件损坏或缺失时由当前所选文件补齐。 */
    }
  }
  return found;
}

// 浏览器只提交选择的文件字节。所有临时路径和最终哈希文件名均由本机服务构造。
export async function importWebFile(
  store: Store,
  assets: string,
  req: IncomingMessage,
  isBook: boolean,
) {
  let name = '';
  try {
    name = decodeURIComponent(String(req.headers['x-file-name'] || '')).normalize('NFC');
  } catch {}
  if (
    !safeImageName(name) ||
    name.startsWith('.') ||
    /[\x00-\x1f]/.test(name) ||
    Buffer.byteLength(name) > 245 ||
    !(isBook ? /\.xlsx$/i : /\.(jpe?g|png)$/i).test(name)
  )
    throw Error('请选择有效的文件名和格式');
  const limit = isBook ? 80 * 1024 * 1024 : LOCAL_IMAGE_MAX_BYTES;
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw Error('文件过大，图片最大 20 MB，Excel 最大 80 MB');
    chunks.push(part);
  }
  if (!size) throw Error('文件为空，请重新选择');
  const bytes = Buffer.concat(chunks);
  if (!isBook) {
    const asset = await saveImageBytes(bytes, name);
    if (asset.width * asset.height > 64_000_000) throw Error('图片像素过大，请缩小尺寸后再试');
    if (asset.format === 'png' ? !/\.png$/i.test(name) : !/\.jpe?g$/i.test(name))
      asset.name = name.replace(/\.[^.]+$/, '.' + asset.format);
    await fs.mkdir(assets, { recursive: true, mode: 0o700 });
    const dir = await fs.mkdtemp(path.join(assets, '.import-'));
    try {
      const file = path.join(dir, 'upload');
      await fs.writeFile(file, bytes, { mode: 0o600, flag: 'wx' });
      await fs.rename(file, path.join(assets, asset.id));
      store.saveAssets([asset]);
      return asset;
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'goods-book-'));
  try {
    const file = path.join(dir, name);
    await fs.writeFile(file, bytes, { mode: 0o600, flag: 'wx' });
    const products = await parseWorkbook(file, assets);
    if (!products.length || products.length > 200) throw Error('单份表格应含 1 至 200 件商品');
    const images = products.flatMap((p) => Object.values(p.images));
    if (images.length) store.saveAssets(images);
    return products;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
