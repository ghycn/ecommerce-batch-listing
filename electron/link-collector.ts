import { BrowserWindow, session } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import { imageSize } from 'image-size';
import {
  parseProductLink,
  sourceKey,
  resolveProductLink,
  type LinkItem,
  type SourcePlatform,
  type LinkInput,
} from '../src/product-links';
import { findDtsProduct, readDtsImages, requestDtsExport } from './link-workbook';
import { BrowserBridge } from './browser-bridge';
import type { BridgeSetup } from './bridge-setup';
import { cleanItem, mergeSourceItems, type SourceItem } from '../src/link-data';
import { publicImageUrl, productPageScript, type PageProduct } from '../src/link-page';
import { completeJdGallery } from '../src/jd-gallery';
import { collectLinkImages } from './public-product';
import type { Store } from './store';
import type { PageAgent } from './page-agent';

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
// 只补回类目时继续等待可能稍晚渲染的价格和规格，每次使用最新页面值。
// 类目只沿用本次采集同一商品已验证的导航，不把旧售价、规格、图片或缺价提示带入新结果。
function currentPageItem(
  data: PageProduct,
  identity: ReturnType<typeof resolveProductLink>,
  previous?: SourceItem,
) {
  const item = cleanItem({ ...data, platform: identity.platform, goodsId: identity.goodsId });
  if (item.platform === 'jd' && item.sourceSku && data.jdGallery?.sku === item.sourceSku)
    item.jdGallery = data.jdGallery;
  if (
    previous?.sourceCategory &&
    previous.sourceSku === item.sourceSku &&
    previous.sourceCategoryId &&
    previous.platform === item.platform &&
    previous.goodsId === item.goodsId &&
    previous.title === item.title &&
    !item.sourceCategory &&
    !item.sourceCategoryId
  ) {
    item.sourceCategory = previous.sourceCategory;
    item.sourceCategoryId = previous.sourceCategoryId;
    item.categorySource = previous.categorySource;
    item.warnings.push(
      ...previous.warnings.filter((w) => w.startsWith('Agent ') && w.includes('来源类目')),
    );
  }
  return item;
}

function priceReady(item: SourceItem) {
  if (item.platform !== 'jd' || !item.sourceSku)
    return item.variants.length ? item.variants.every((v) => !!v.price) : !!item.price;
  return !!(item.price || item.variants.some((v) => v.sourceId === item.sourceSku && v.price));
}

function restoredTitleOrImages(before: PageProduct, after: PageProduct) {
  return (
    !!after.title &&
    (before.title !== after.title ||
      before.main.length !== after.main.length ||
      before.detail.length !== after.detail.length)
  );
}

async function readInBrowser(
  raw: string,
  setup: BridgeSetup,
  signal: AbortSignal,
  downloads?: string,
  pages?: PageAgent,
): Promise<SourceItem> {
  const link = parseProductLink(raw);
  const bridge = new BrowserBridge(link.url);
  await bridge.openProductTab(setup);
  try {
    let last: SourceItem | undefined,
      blocked = '';
    let assisted = false;
    let menuOpened = false,
      requested = false;
    for (let i = 0; i < 16; i++) {
      await delay(700, undefined, { signal });
      try {
        const result = await bridge.eval<{ url: string; data: PageProduct }>(
          `({url:location.href,data:${productPageScript(!!pages)}})`,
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
        if (
          pages &&
          !assisted &&
          i >= (tryExport && !requested ? 7 : 2) &&
          result.data &&
          (!result.data.title ||
            !result.data.main.length ||
            !result.data.detail.length ||
            (identity.platform === 'jd' &&
              result.data.hasCategoryNavigation &&
              !result.data.sourceCategory &&
              !result.data.sourceCategoryId))
        ) {
          assisted = true;
          const original = result.data;
          result.data = await pages.recoverLink(
            identity.url,
            result.data,
            (code) => bridge.eval(code, 5000),
            signal,
          );
          signal.throwIfAborted();
          if ((await bridge.eval<string>('location.href', 5000)) !== result.url) {
            last = undefined;
            continue;
          }
          // 扩展已两次读取并确认同一页面。继续按旧选择器轮询会把补回的标题或图片丢掉。
          if (restoredTitleOrImages(original, result.data))
            return currentPageItem(result.data, identity, last);
        }
        if (!result.data?.title) {
          last = undefined;
          continue;
        }
        last = currentPageItem(result.data, identity, last);
        if (i >= (tryExport && !requested ? 7 : 2) && last.main.length && priceReady(last))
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
async function readPage(
  w: BrowserWindow,
  raw: string,
  signal: AbortSignal,
  pages?: PageAgent,
): Promise<SourceItem> {
  const link = parseProductLink(raw);
  const tab = w.webContents;
  let assisted = false;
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
      let data: PageProduct = await tab.executeJavaScriptInIsolatedWorld(1001, [
        { code: productPageScript(!!pages) },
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
      if (
        pages &&
        !assisted &&
        attempt >= 3 &&
        data &&
        (!data.title ||
          !data.main.length ||
          !data.detail.length ||
          (resolved.platform === 'jd' &&
            data.hasCategoryNavigation &&
            !data.sourceCategory &&
            !data.sourceCategoryId))
      ) {
        assisted = true;
        const original = data;
        data = await pages.recoverLink(
          resolved.url,
          data,
          (code) => tab.executeJavaScriptInIsolatedWorld(1001, [{ code }]),
          signal,
        );
        signal.throwIfAborted();
        if (w.isDestroyed() || tab.getURL() !== before) {
          last = undefined;
          continue;
        }
        if (restoredTitleOrImages(original, data)) return currentPageItem(data, resolved, last);
      }
      if (!data?.title) {
        last = undefined;
        continue;
      }
      const item = currentPageItem(data, resolved, last);
      // 已经连续读到相同的完整资料即可提前结束。缺项时留给动态内容一次稳定机会。
      if (
        last &&
        attempt >= 1 &&
        item.main.length &&
        item.detail.length &&
        priceReady(item) &&
        !(
          pages &&
          resolved.platform === 'jd' &&
          data.hasCategoryNavigation &&
          !item.sourceCategory &&
          !item.sourceCategoryId
        ) &&
        JSON.stringify(item) === JSON.stringify(last)
      )
        return item;
      if (last && attempt >= 3 && item.main.length && priceReady(item)) return item;
      if (
        last &&
        attempt >= 7 &&
        item.main.length &&
        item.variants.length &&
        JSON.stringify(last) === JSON.stringify(item)
      )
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
  private current = new Map<string, AbortController>();
  // 只有独立的公开页或已导入的数据包可以并读。受用户控制的浏览器保持独占。
  constructor(private parallelPublic = false) {}
  get busy() {
    return this.current.size > 0;
  }
  cancel() {
    for (const controller of this.current.values()) controller.abort();
  }
  async collect(
    { input, matchDownloads, useBrowser, downloadDts }: LinkInput,
    store: Store,
    assetsDir: string,
    downloads: string,
    setup?: BridgeSetup,
    pages?: PageAgent,
  ): Promise<LinkItem> {
    const lane =
      this.parallelPublic && !useBrowser && !setup
        ? sourceKey(typeof input === 'string' ? parseProductLink(input).platform : input?.platform)
        : '*';
    if (
      this.current.size >= 2 ||
      this.current.has(lane) ||
      this.current.has('*') ||
      (lane === '*' && this.busy)
    )
      throw Error('正在读取上一件商品');
    const controller = new AbortController();
    this.current.set(lane, controller);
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
        const readOriginalPage = async () => {
          const extensions = pages?.enabled('link') ? pages : undefined;
          if (useBrowser === true && !setup) throw Error('未连接浏览器');
          if (useBrowser === true)
            return readInBrowser(
              input,
              setup!,
              signal,
              downloadDts === true && matchDownloads === true && !local ? downloads : undefined,
              extensions,
            );
          reader = readerWindow();
          try {
            return await readPage(reader, input, signal, extensions);
          } finally {
            if (!reader.isDestroyed()) reader.destroy();
          }
        };
        const fromPage = async () => {
          const fresh = await readOriginalPage();
          if (fresh.platform === 'jd' && fresh.jdGallery) {
            const gallery = fresh.jdGallery;
            delete fresh.jdGallery;
            await completeJdGallery(fresh, gallery, signal);
          }
          return fresh;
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
              const extra = await fromPage();
              item = mergeSourceItems(local, extra);
              item.warnings.push(...extra.warnings.filter((w) => w.startsWith('Agent ')));
            } catch (error) {
              signal.throwIfAborted();
              const mismatch = (error as Error).message || '';
              item.warnings.push(
                /不一致|冲突|不能合并/.test(mismatch)
                  ? '网页与表格资料不一致，请核对来源商品、售价及规格图'
                  : '网页未能补齐资料，已保留店透视数据',
              );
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
        if (total > 120 * 1024 * 1024) throw Error('单件商品图片过大');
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
      this.current.delete(lane);
    }
  }
}
