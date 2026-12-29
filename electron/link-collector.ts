import { BrowserWindow, session } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import { imageSize } from 'image-size';
import {
  parseProductLink,
  resolveProductLink,
  type LinkItem,
  type SourcePlatform,
  type LinkInput,
} from '../src/product-links';
import { findDtsProduct, readDtsImages, requestDtsExport } from './link-workbook';
import { BrowserBridge } from './browser-bridge';
import type { BridgeSetup } from './bridge-setup';
import { cleanItem, mergeSourceItems, type SourceItem } from '../src/link-data';
import { publicImageUrl, readProductPage, type PageProduct } from '../src/link-page';
import { collectLinkImages } from './public-product';
import type { Store } from './store';

const partitions = new Set<string>();
function readerWindow() {
  const name = 'product-collector';
  const isolated = session.fromPartition(name, { cache: false });
  if (!partitions.has(name)) {
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_w, _p, done) => done(false));
    isolated.on('will-download', (event) => event.preventDefault());
    isolated.webRequest.onBeforeRequest((req, done) => {
      if (req.resourceType !== 'mainFrame' || req.url === 'about:blank') return done({});
      try {
        parseProductLink(req.url);
        done({});
      } catch {
        done({ cancel: true });
      }
    });
    partitions.add(name);
  }
  const w = new BrowserWindow({
    show: false,
    width: 1360,
    height: 960,
    webPreferences: {
      session: isolated,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => {
    try {
      parseProductLink(e.url);
    } catch {
      e.preventDefault();
    }
  });
  w.webContents.setAudioMuted(true);
  return w;
}

const accessError =
  '未读到商品详情。请在 Edge 完成登录或验证后使用已连接浏览器重试，或导入店透视商品数据包';
async function readInBrowser(
  raw: string,
  setup: BridgeSetup,
  signal: AbortSignal,
  downloads?: string,
): Promise<SourceItem> {
  const link = parseProductLink(raw);
  const bridge = new BrowserBridge(link.url);
  await bridge.openProductTab(setup);
  try {
    let last: SourceItem | undefined,
      blocked = '';
    let menuOpened = false,
      requested = false;
    for (let i = 0; i < 16; i++) {
      await delay(700, undefined, { signal });
      try {
        const result = await bridge.eval<{ url: string; data: PageProduct }>(
          `({url:location.href,data:(${readProductPage.toString()})(document)})`,
          5000,
        );
        const identity = resolveProductLink(raw, result.url);
        if (result.data?.blocked) {
          blocked = result.data.blocked;
          last = undefined;
          break;
        }
        const tryExport = downloads && ['taobao', 'tmall'].includes(identity.platform);
        if (tryExport && i >= 2 && i < 8 && !requested) {
          // 不重复触发下载。即使浏览器未返回结果也只等待本地文件。
          const pageUrl = JSON.stringify(result.url);
          const code = `location.href===${pageUrl} ? (${requestDtsExport.toString()})(${JSON.stringify(identity.goodsId)},${!menuOpened}) : 'unavailable'`;
          requested = true;
          const outcome = await bridge.eval<string>(code, 3000).catch(() => 'unknown');
          if (outcome === 'opened') menuOpened = true;
          requested = outcome === 'requested' || outcome === 'unknown';
          if (requested) {
            for (let j = 0; j < 15; j++) {
              await delay(600, undefined, { signal });
              const exported = await findDtsProduct(downloads, result.url);
              if (exported) return { ...exported, via: 'dts' };
            }
          }
        }
        if (!result.data?.title) {
          last = undefined;
          continue;
        }
        last = cleanItem({
          ...result.data,
          platform: identity.platform,
          goodsId: identity.goodsId,
        });
        if (
          i >= (tryExport && !requested ? 7 : 2) &&
          last.main.length &&
          (last.variants.length || last.price)
        )
          return last;
      } catch {
        last = undefined;
      }
    }
    if (last) return last;
    throw Error(blocked || accessError);
  } finally {
    await bridge.closeTab();
  }
}
async function readPage(w: BrowserWindow, raw: string, signal: AbortSignal): Promise<SourceItem> {
  const link = parseProductLink(raw);
  const tab = w.webContents;
  // 分享短链可能有多次跳转。只在落到同一平台的商品页后读取。
  void tab.loadURL(link.url).catch(() => {});
  let last: SourceItem | undefined,
    blocked = '';
  for (let attempt = 0; attempt < 24; attempt++) {
    await delay(550, undefined, { signal });
    if (w.isDestroyed()) break;
    try {
      const before = tab.getURL();
      const resolved = resolveProductLink(raw, before);
      const data: PageProduct = await tab.executeJavaScriptInIsolatedWorld(1001, [
        { code: `(${readProductPage.toString()})(document)` },
      ]);
      if (before !== tab.getURL()) {
        last = undefined;
        continue;
      }
      if (data?.blocked) {
        blocked = data.blocked;
        last = undefined;
        break;
      }
      if (!data?.title) {
        last = undefined;
        continue;
      }
      const item = cleanItem({ ...data, platform: resolved.platform, goodsId: resolved.goodsId });
      if (last && attempt >= 3 && item.main.length && (item.variants.length || item.price))
        return item;
      last = item;
    } catch {
      last = undefined; /* 转场期间页面上下文会重建。 */
    }
  }
  if (last && !w.isDestroyed() && resolveProductLink(raw, tab.getURL()).goodsId === last.goodsId)
    return last;
  throw Error(blocked || accessError);
}

async function downloadImage(platform: SourcePlatform, url: string, stop: AbortSignal) {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(10000)]);
  let current: string | null = url;
  for (let i = 0; i < 4; i++) {
    if (!current || !publicImageUrl(platform, current)) break;
    const res = await fetch(current, {
      redirect: 'manual',
      signal,
      headers: { accept: 'image/jpeg,image/png,image/webp;q=0.9' },
    });
    const next = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && next) {
      await res.body?.cancel();
      current = publicImageUrl(platform, new URL(next, current).href);
      continue;
    }
    const max = 12 * 1024 * 1024;
    if (!res.ok || !res.body || Number(res.headers.get('content-length')) > max) {
      await res.body?.cancel();
      break;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.byteLength;
      if (size > max) throw Error('图片超过读取上限');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  throw Error('图片无法下载');
}

// 浏览器负责将网页常用的 WebP、AVIF 转为本地商品库支持的 JPEG。
async function jpeg(w: BrowserWindow, bytes: Buffer) {
  const code = `(async()=>{
  const data=Uint8Array.from(atob('${bytes.toString('base64')}'),c=>c.charCodeAt(0));
  const bmp=await createImageBitmap(new Blob([data]));
  const canvas=document.createElement('canvas');
  canvas.width=bmp.width;canvas.height=bmp.height;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='white';ctx.fillRect(0,0,bmp.width,bmp.height);ctx.drawImage(bmp,0,0);bmp.close();
  return canvas.toDataURL('image/jpeg',0.93).split(',')[1];
 })()`;
  return Buffer.from(
    await w.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code }]),
    'base64',
  );
}

export class LinkCollector {
  private current?: AbortController;
  cancel() {
    this.current?.abort();
  }
  async collect(
    { input, matchDownloads, useBrowser, downloadDts }: LinkInput,
    store: Store,
    assetsDir: string,
    downloads: string,
    setup: BridgeSetup,
  ): Promise<LinkItem> {
    if (this.current) throw Error('正在读取上一件商品');
    const controller = (this.current = new AbortController());
    const signal = controller.signal;
    const timeout = setTimeout(() => controller.abort(), 90000);
    let reader: BrowserWindow | undefined, decoder: BrowserWindow | undefined;
    let decoderReady: Promise<void> | undefined;
    const dispose = () => {
      for (const w of [reader, decoder]) if (w && !w.isDestroyed()) w.destroy();
    };
    signal.addEventListener('abort', dispose, { once: true });
    try {
      let item: SourceItem;
      let localImages = new Map<string, Buffer>();
      let via: LinkItem['via'] = 'file';
      if (typeof input === 'string') {
        parseProductLink(input);
        const local = matchDownloads === true ? await findDtsProduct(downloads, input) : undefined;
        signal.throwIfAborted();
        const fromPage = async () => {
          if (useBrowser === true)
            return readInBrowser(
              input,
              setup,
              signal,
              downloadDts === true && matchDownloads === true && !local ? downloads : undefined,
            );
          reader = readerWindow();
          try {
            return await readPage(reader, input, signal);
          } finally {
            if (!reader.isDestroyed()) reader.destroy();
          }
        };
        if (local) {
          item = local;
          via = 'dts';
          localImages = await readDtsImages(downloads, local, local.downloadDay).catch(
            () => new Map(),
          );
          if (
            !item.main.length ||
            !item.detail.length ||
            !item.attributes?.length ||
            item.variants.some((s) => !s.price)
          ) {
            try {
              item = mergeSourceItems(local, await fromPage());
            } catch {
              signal.throwIfAborted();
              item.warnings.push('网页未能补齐资料，已保留店透视数据');
            }
          }
        } else {
          via = useBrowser ? 'extension' : 'web';
          item = await fromPage();
          if (item.via === 'dts') via = 'dts';
        }
      } else item = cleanItem(input);
      let total = 0;
      const download = async (url: string) => {
        if (total > 120 * 1024 * 1024) throw Error('单件商品图片过大');
        const data = localImages.get(url) ?? (await downloadImage(item.platform, url, signal));
        signal.throwIfAborted();
        total += data.length;
        const dimensions = imageSize(data);
        if (
          !dimensions.height ||
          !dimensions.width ||
          dimensions.height * dimensions.width > 32_000_000
        )
          throw Error('图片尺寸异常');
        if (dimensions.type === 'jpg' || dimensions.type === 'png') return data;
        if (!['webp', 'avif', 'heif', 'gif'].includes(dimensions.type || ''))
          throw Error('不支持的图片类型');
        if (!decoder) {
          decoder = readerWindow();
          decoderReady = decoder.loadURL('about:blank');
        }
        await decoderReady;
        signal.throwIfAborted();
        return jpeg(decoder, data);
      };
      const { assets, main, detail, variants, warnings } = await collectLinkImages(
        item.platform,
        item,
        assetsDir,
        download,
        signal,
      );
      signal.throwIfAborted();
      if (assets.length) store.saveAssets(assets);
      return {
        ...item,
        via,
        main,
        detail,
        variants,
        warnings: [...new Set([...item.warnings, ...warnings])],
      };
    } catch (e) {
      if (signal.aborted) throw Error('采集已停止或等待超时，可单独重试');
      throw e;
    } finally {
      clearTimeout(timeout);
      dispose();
      this.current = undefined;
    }
  }
}
