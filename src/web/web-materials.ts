import { readWebResponse, webRequest } from './requests';
import type { Asset, Product } from '../types';
import { LOCAL_IMAGE_MAX_BYTES, PRODUCT_IMAGE_SLOTS } from '../domain';
import { organizeMaterials, type MaterialFile, type MaterialGroup } from '../materials';

type Input = MaterialFile<File>;
export type MaterialSet = {
  groups: MaterialGroup<Asset>[];
  products: Product[];
  failures: string[];
  cached: number;
  imported: number;
};
export function chooseMaterialFiles(kind: 'folder' | 'excel' | 'image'): Promise<Input[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.hidden = true;
    if (kind === 'folder') input.setAttribute('webkitdirectory', '');
    else input.accept = kind === 'excel' ? '.xlsx' : '.jpg,.jpeg,.png,.webp';
    input.dataset.purpose = 'goods-' + kind;
    const finish = () => {
      const selected = Array.from(input.files || []).map((file) => ({
        relative: file.webkitRelativePath || file.name,
        file,
      }));
      input.remove();
      resolve(selected);
    };
    input.addEventListener('change', finish, { once: true });
    input.addEventListener('cancel', finish, { once: true });
    document.body.append(input);
    input.click();
  });
}

export async function droppedMaterialFiles(data: DataTransfer) {
  const files = Array.from(data.files);
  const roots = Array.from(data.items || [])
    .map((item) => item.webkitGetAsEntry?.())
    .filter((v): v is FileSystemEntry => !!v);
  if (!roots.length)
    return files.map((file) => ({ relative: file.webkitRelativePath || file.name, file }));
  const result: Input[] = [];
  let total = 0;
  const walk = async (entry: FileSystemEntry, prefix: string, depth: number): Promise<void> => {
    if (entry.name.startsWith('.') || entry.name === '__MACOSX' || entry.name.startsWith('~$'))
      return;
    if (++total > 2600 || depth > 16 || result.length > 600)
      throw Error('目录过大，请分批选择商品文件夹');
    const relative = prefix + entry.name;
    if (entry.isFile) {
      if (!/\.(?:jpe?g|png|webp|xlsx)$/i.test(entry.name)) return;
      const file = await new Promise<File>((ok, fail) =>
        (entry as FileSystemFileEntry).file(ok, fail),
      );
      result.push({ relative, file });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const entries = await new Promise<FileSystemEntry[]>((ok, fail) =>
          reader.readEntries(ok, fail),
        );
        if (!entries.length) break;
        for (const child of entries) await walk(child, relative + '/', depth + 1);
      }
    }
  };
  for (const entry of roots) await walk(entry, '', 0);
  return result;
}

async function pool<T>(items: T[], work: (item: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, items.length) }, async () => {
      while (i < items.length) await work(items[i++]);
    }),
  );
}
async function upload<T>(file: File, book: boolean, signal: AbortSignal) {
  const r = await fetch('/__goods/' + (book ? 'material-workbook' : 'material-image'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
    },
    body: file,
    signal,
    redirect: 'error',
  });
  return readWebResponse<T>(r);
}

async function imageFile(file: File) {
  if (file.size > LOCAL_IMAGE_MAX_BYTES) throw Error('单张超过 20 MB');
  if (!/\.webp$/i.test(file.name)) return file;
  const image = await createImageBitmap(file);
  try {
    if (image.width * image.height > 32_000_000) throw Error('图片像素过大');
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    if (!context) throw Error('浏览器无法处理 WebP');
    context.drawImage(image, 0, 0);
    const bytes = await new Promise<Blob>((ok, fail) =>
      canvas.toBlob((blob) => (blob ? ok(blob) : fail(Error('WebP 解码失败'))), 'image/png'),
    );
    return new File([bytes], file.name.replace(/\.webp$/i, '.png'), { type: 'image/png' });
  } finally {
    image.close();
  }
}

async function readImages(
  entries: Input[],
  signal: AbortSignal,
  failures: string[],
  progress: (state: string) => void,
) {
  const hashes = new Map<string, { file: File; paths: string[] }>();
  const names = new Map<string, string>();
  let n = 0,
    cached = 0,
    imported = 0;
  await pool(entries, async ({ file: source, relative }) => {
    signal.throwIfAborted();
    try {
      const file = await imageFile(source);
      const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      const id = [...new Uint8Array(hash)].map((x) => x.toString(16).padStart(2, '0')).join('');
      names.set(relative, file.name);
      const group = hashes.get(id) || { file, paths: [] };
      group.paths.push(relative);
      hashes.set(id, group);
    } catch (e) {
      failures.push(relative + ' · ' + (e as Error).message);
    }
    progress('比对本机素材 ' + ++n + ' / ' + entries.length);
  });
  const result = new Map<string, Asset>();
  if (hashes.size) {
    const stored = await webRequest<Asset[]>('material-known', [...hashes.keys()], signal);
    const known = new Map(stored.map((a) => [a.id, a]));
    n = 0;
    await pool([...hashes], async ([id, { file, paths }]) => {
      signal.throwIfAborted();
      try {
        const asset = known.get(id) || (await upload<Asset>(file, false, signal));
        if (asset.id !== id) throw Error('图片内容与回执不符');
        if (known.has(id)) cached++;
        else imported++;
        for (const key of paths) {
          const original = names.get(key)!;
          const name = (asset.format === 'png' ? /\.png$/i : /\.jpe?g$/i).test(original)
            ? original
            : original.replace(/\.[^.]+$/, '.' + asset.format);
          result.set(key, { ...asset, name });
        }
      } catch (e) {
        signal.throwIfAborted();
        paths.forEach((key) => failures.push(key + ' · ' + (e as Error).message));
      }
      progress('整理图片 ' + ++n + ' / ' + hashes.size + ' · 已复用 ' + cached + ' 张');
    });
  }
  return { result, cached, imported };
}

export async function supplementWebImages() {
  const files = await chooseMaterialFiles('image');
  if (!files.length) return null;
  if (files.length > 60) throw Error('每次最多补充 60 张图片');
  const errors: string[] = [];
  const { result } = await readImages(files, new AbortController().signal, errors, () => {});
  if (errors.length) throw Error(errors[0]);
  return files.map((item) => result.get(item.relative)!);
}

export async function prepareMaterialSet(
  entries: Input[],
  signal: AbortSignal,
  progress: (s: string) => void,
): Promise<MaterialSet> {
  const relevant = entries.filter((f) => /\.(?:jpe?g|png|xlsx|webp)$/i.test(f.file.name));
  if (!relevant.length) throw Error('请选择商品图片或运营模板 .xlsx');
  if (relevant.reduce((n, e) => n + e.file.size, 0) > 1024 ** 3)
    throw Error('每批素材总量不能超过 1 GB');
  if (new Set(relevant.map((e) => e.relative)).size !== relevant.length)
    throw Error('检测到重名文件，请选择上级商品文件夹');
  const sets = organizeMaterials(relevant);
  const failures: string[] = [];
  const selected = sets.flatMap((g) => [
    ...g.main,
    ...g.detail,
    ...g.sku,
    ...g.extra.filter((x) => !g.main.includes(x)),
  ]);
  const { result, cached, imported } = await readImages(selected, signal, failures, progress);
  const groups: MaterialGroup<Asset>[] = [],
    products: Product[] = [];
  const books = sets.flatMap((g) => g.books.map((b) => ({ ...b, dir: g.path })));
  const resolved = (list: Input[]) =>
    list.flatMap(({ relative }) => {
      const file = result.get(relative);
      return file ? [{ relative, file }] : [];
    });
  for (const g of sets) {
    if (g.books.length || books.some((b) => g.path === (b.dir ? b.dir + '/' : '') + 'images'))
      continue;
    const main = resolved(g.main),
      detail = resolved(g.detail),
      sku = resolved(g.sku),
      extra = resolved(g.extra);
    if (!main.length && !detail.length && !sku.length && !extra.length) continue;
    if (
      main.length !== g.main.length ||
      detail.length !== g.detail.length ||
      sku.length !== g.sku.length ||
      extra.length !== g.extra.length
    ) {
      failures.push(g.title + ' · 商品图片没有全部读到，已跳过该商品');
      continue;
    }
    if (main.length > 60 || detail.length > 60 || sku.length > 400) {
      failures.push(g.title + ' · 单组图片超过 60 张或 SKU 超过 400 款，请分组整理');
      continue;
    }
    groups.push({
      path: g.path,
      title: g.title,
      notes: g.notes,
      main,
      detail,
      sku,
      extra,
      books: [],
    });
  }
  for (const { file, dir } of books) {
    if (file.size > 80 * 1024 * 1024) {
      failures.push(file.name + ' · 超过 80 MB');
      continue;
    }
    signal.throwIfAborted();
    progress('读取表格 ' + file.name);
    try {
      const list = await upload<Product[]>(file, true, signal);
      const prefix = dir ? dir + '/' : '';
      for (const p of list) {
        const refs = new Set([
          ...PRODUCT_IMAGE_SLOTS.flatMap((k) => p[k] || []),
          ...p.skus.map((s) => s.image || ''),
        ]);
        for (const name of refs) {
          if (!name || Object.hasOwn(p.images, name)) continue;
          const hits = [...result].filter(
            ([key]) => key.startsWith(prefix) && key.split('/').at(-1) === name,
          );
          if (hits.length === 1) p.images[name] = { ...hits[0][1], name };
        }
        products.push(p);
      }
    } catch (e) {
      signal.throwIfAborted();
      failures.push(file.name + ' · ' + (e as Error).message);
    }
  }
  if (!groups.length && !products.length) throw Error(failures[0] || '没有识别到商品图片或表格');
  if (groups.length + products.length > 200) throw Error('每批最多导入 200 件商品');
  return { groups, products, failures, cached, imported };
}
