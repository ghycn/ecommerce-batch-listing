import { build } from 'vite';
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';

const source = resolve('extensions/taobao-export');
const dir = resolve('outputs/taobao-export');
await mkdir(dir, { recursive: true });
// 默认使用已核验的目录快照，首次构建时缓存。也可以完全离线指定自己的类目表。
async function loadCatalog() {
  if (process.argv[2]) return readFile(process.argv[2], 'utf8');
  const cache = resolve('work/taobao-category-ed481fb.txt');
  const hash = '625c502b60a580aa79454e1c868940ff4441e648261f6a82f7b388273de7ad20';
  let content = await readFile(cache).catch(() => null);
  if (!content) {
    const response = await fetch(
      'https://api.github.com/repos/wsteel/taobao_itemcats/git/blobs/ed481fb56d34de62e5f8f1390ed526561cf0a278',
      {
        headers: { Accept: 'application/vnd.github.raw+json' },
        signal: AbortSignal.timeout(120000),
      },
    );
    if (!response.ok) throw Error('类目表下载失败，请指定本地 taobao_itemcats.txt 路径');
    content = Buffer.from(await response.arrayBuffer());
  }
  if (createHash('sha256').update(content).digest('hex') !== hash)
    throw Error('默认类目表校验失败，请指定本地 taobao_itemcats.txt 路径');
  await mkdir(resolve('work'), { recursive: true });
  await writeFile(cache, content);
  return content.toString('utf8');
}
const catalog = {};
for (const row of (await loadCatalog()).split(/\r?\n/)) {
  const match = row.match(/^(\d+),(\d+),'(.+)',[01]$/);
  if (match) catalog[match[1]] = [Number(match[2]), match[3]];
}
if (!Object.keys(catalog).length) throw Error('未识别到类目表');
await writeFile(resolve(dir, 'categories.json'), JSON.stringify(catalog));
for (const entry of ['detail', 'search', 'worker']) {
  await build({
    configFile: false,
    publicDir: false,
    esbuild: { charset: 'ascii' },
    build: {
      license: entry === 'search' ? { fileName: 'THIRD-PARTY-LICENSES.md' } : false,
      outDir: dir,
      emptyOutDir: false,
      target: 'chrome110',
      lib: {
        entry: resolve(source, entry + '.js'),
        formats: ['iife'],
        name: 'GoodsExport',
        fileName: () => entry + '.js',
      },
    },
  });
}
for (const name of ['manifest.json', 'page.js', 'market-product.js', 'README.md'])
  await copyFile(resolve(source, name), resolve(dir, name));
await copyFile(resolve('resources/icon.png'), resolve(dir, 'icon.png'));
const license = await readFile('node_modules/jszip/LICENSE.markdown', 'utf8');
await writeFile(resolve(dir, 'JSZip-LICENSE.txt'), license.split('GPL version 3')[0]);
const zip = new JSZip();
for (const name of [
  'manifest.json',
  'page.js',
  'worker.js',
  'market-product.js',
  'categories.json',
  'icon.png',
  'detail.js',
  'search.js',
  'README.md',
  'JSZip-LICENSE.txt',
  'THIRD-PARTY-LICENSES.md',
])
  zip.file(name, await readFile(resolve(dir, name)));
await writeFile(
  dir + '.zip',
  await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
);
console.log(dir, Object.keys(catalog).length, '个历史类目');
