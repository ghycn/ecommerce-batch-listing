import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { BrowserBridge, delay } from '../browser-bridge';
import { ExecutionError } from '../execution';
import { saveImage } from '../importer';
import { exportProductWorkbook } from '../workbook-export';
import { JD_TEMPLATE_FORMAT, newProduct, usesBrowserLogin } from '../../src/domain';
import { JD_TRUSTED_ORIGINS, JD_WORKBENCH, JdLogin } from './jd-login';
import { JD_ITEM_EDIT, JD_SHOWN, normalizeJdPublishUrl } from './jd-publish';
import type { CollectionState, Product, Shop, ShopGoods } from '../../src/types';

/**
 * 京东（京麦商家后台）店铺商品列表采集与详情读取。
 * 供桌面端「店铺商品采集」与 MCP read_shop_listings / read_shop_listing_detail 共用。
 */
const LIST_URL = 'https://wares-jdm.jd.com/ware/wareList?activeTab=OnsaleWare&businessModel=0';

const READ_LIST = `(() => {
  ${JD_SHOWN}
  const t = (e) => (e?.innerText || '').replace(/\\s+/g, ' ').trim();
  const rawRows = [...document.querySelectorAll('table tbody tr,[role="row"],[class*="ware-row"],[class*="goods-row"]')].filter((r) => shown(r) && !r.closest('thead'));
  const seen = new Set();
  const rows = [];
  for (const r of rawRows) {
    const text = t(r);
    if (!text) continue;
    const links = [...r.querySelectorAll('a[href]')];
    const editLink = links.find((a) => /edit|publish/i.test(a.href) && /jd\\.com/i.test(a.href)) || links.find((a) => /编辑/.test(t(a)));
    const linkId = (editLink?.href || '').match(/[?&](?:wareId|ware_id|skuId|id)=(\\d{6,16})/i)?.[1] || '';
    const textId = text.match(/(?:商品编码|商品编号|SPU|wareId)\\s*[:：]?\\s*(\\d{6,16})/i)?.[1] || '';
    const goodsId = textId || linkId;
    if (!goodsId || seen.has(goodsId)) continue;
    seen.add(goodsId);
    const titleEl = r.querySelector('.ware-info__name,[class*="title"],[class*="ware-name"],a[title]');
    const title = (titleEl ? titleEl.getAttribute('title') || t(titleEl) : text.split(/(?:商品编码|商品编号|SPU|wareId)/i)[0]).trim();
    const img = r.querySelector('img');
    const priceMatch = text.match(/[¥￥]\\s*\\d+(?:\\.\\d+)?/);
    rows.push({
      goodsId,
      title: title || ('京东商品 ' + goodsId),
      price: priceMatch ? priceMatch[0].replace(/\\s+/g, '') : '',
      thumbnail: img ? img.currentSrc || img.src || '' : '',
      editUrl: editLink?.href || '',
    });
  }
  const bodyText = t(document.body);
  const empty = /暂无(?:在售)?商品|没有找到符合条件的商品|共\\s*0\\s*(?:件|条)/.test(bodyText);
  return { rows, empty, ready: rows.length > 0 || empty };
})()`;

const READ_ITEM = `(() => {
  ${JD_SHOWN}
  const byLabel = (re) => {
    for (const box of document.querySelectorAll('.el-form-item,.ant-form-item,.jad-form-item,[class*="form-item"]')) {
      if (!shown(box)) continue;
      const lbl = (box.querySelector('label,[class*="label"]')?.innerText || '').trim();
      if (!re.test(lbl)) continue;
      const input = [...box.querySelectorAll('input,textarea')].find((e) => shown(e) && !['checkbox','radio','file','hidden'].includes(e.type));
      if (input && input.value) return input.value.trim();
    }
    return '';
  };
  const imgs = [...document.querySelectorAll('img')]
    .map((i) => i.currentSrc || i.src || '')
    .filter((s) => /^https?:\\/\\//i.test(s) && /360buyimg\\.com|jd\\.com/i.test(s) && !/logo|avatar|icon|\\.svg/i.test(s));
  return {
    url:location.href,
    title: byLabel(/商品(?:标题|名称)/),
    brand: byLabel(/品牌/),
    code: byLabel(/货号|商家编码/),
    price: byLabel(/京东价|售价|一口价/),
    stock: byLabel(/库存/),
    packListing: byLabel(/包装清单/),
    main: [...new Set(imgs)].slice(0, 10),
  };
})()`;

export class JdCollector {
  private bridge = new BrowserBridge(JD_WORKBENCH, JD_TRUSTED_ORIGINS);
  private shop?: Shop;
  private controller = new AbortController();
  state: CollectionState = {
    shopId: '',
    shopName: '',
    status: 'idle',
    message: '',
    goods: [],
    completeList: false,
    completed: 0,
    total: 0,
  };

  constructor(
    private cacheDirectory: string,
    private templateFile: string,
    private decrypt: (shop: Shop) => Promise<string>,
    private onChanged: (state: CollectionState) => void = () => {},
    private shopValid: (shop: Shop) => boolean = () => true,
    private pages?: import('../page-agent').PageAgent,
  ) {}

  disconnect() {
    this.bridge.disconnect();
  }
  get busy() {
    return this.state.status === 'listing' || this.state.status === 'exporting';
  }

  cancel() {
    this.controller.abort();
    if (this.busy) {
      this.emit({ status: 'cancelled', message: '已取消采集' });
    }
  }

  private emit(patch: Partial<CollectionState>) {
    this.state = { ...this.state, ...patch };
    this.onChanged(this.state);
  }

  private guard(shop: Shop) {
    if (this.controller.signal.aborted) throw new ExecutionError('paused', '采集已取消');
    if (!this.shopValid(shop))
      throw new ExecutionError('shop_changed', '店铺资料已变化，采集已停止');
  }

  async list(shop: Shop): Promise<CollectionState> {
    if (this.busy) throw new Error('正在采集中，请稍候');
    this.controller = new AbortController();
    this.shop = shop;
    this.emit({
      shopId: shop.id,
      shopName: shop.name,
      status: 'listing',
      message: '正在连接浏览器并核对京麦店铺…',
      goods: [],
      completeList: false,
      completed: 0,
      total: 0,
      outputPath: undefined,
    });
    try {
      await this.bridge.connect(shop.browserProfile);
      this.guard(shop);
      await new JdLogin(
        this.bridge,
        this.decrypt,
        () => {},
        () => this.guard(shop),
      ).run(shop, usesBrowserLogin(shop) ? 'check' : 'reuse');
      this.emit({ message: '正在打开京麦在售商品列表…' });
      await this.bridge.navigate(LIST_URL);
      const data = await this.bridge.wait(
        async () => {
          this.guard(shop);
          const res = await this.bridge.eval<{
            rows: ShopGoods[];
            empty: boolean;
            ready: boolean;
          }>(READ_LIST, 8000);
          return res.ready ? res : false;
        },
        25000,
        '京麦商品列表未加载完成',
      );
      this.emit({
        status: 'ready',
        goods: data.rows,
        completeList: true,
        total: data.rows.length,
        message: data.rows.length
          ? `已读取 ${data.rows.length} 件京麦在售商品`
          : '该京东店铺当前没有在售商品',
      });
      return this.state;
    } catch (error) {
      if (!this.controller.signal.aborted) {
        this.emit({
          status: 'error',
          message: (error as Error).message || '读取京麦商品列表失败',
        });
      }
      throw error;
    }
  }

  async readDetail(
    shop: Shop,
    goodsId: string,
    assetsDir: string,
  ): Promise<{ product: Product; warnings: string[] }> {
    await this.bridge.connect(shop.browserProfile);
    this.guard(shop);
    await new JdLogin(
      this.bridge,
      this.decrypt,
      () => {},
      () => this.guard(shop),
    ).run(shop, usesBrowserLogin(shop) ? 'check' : 'reuse');
    const existing =
      this.state.shopId === shop.id
        ? this.state.goods.find((g) => g.goodsId === goodsId)
        : undefined;
    const isOriginal = (raw: string) => {
      const normalized = normalizeJdPublishUrl(raw);
      if (!normalized) return false;
      const u = new URL(normalized);
      const ids = ['wareId', 'ware_id', 'skuId', 'productId', 'id'].flatMap((k) =>
        u.searchParams.getAll(k),
      );
      return ids.length > 0 && ids.every((id) => id === goodsId);
    };
    const editUrl = existing?.editUrl || `${JD_ITEM_EDIT}?wareId=${encodeURIComponent(goodsId)}`;
    if (!isOriginal(editUrl)) throw Error('京麦编辑地址与所选商品编号不一致');
    this.guard(shop);
    await this.bridge.navigate(editUrl);
    await delay(1500);
    this.guard(shop);
    const detail = await this.bridge.eval<{
      url: string;
      title: string;
      brand: string;
      code: string;
      price: string;
      stock: string;
      packListing: string;
      main: string[];
    }>(READ_ITEM, 10000);

    this.guard(shop);
    if (!isOriginal(detail.url)) throw Error('京麦编辑页与所选商品编号不一致');
    const warnings: string[] = [];
    if (!detail.title && existing?.title && this.pages?.enabled('shop')) {
      const value = await this.pages.readShop(
        'jd',
        goodsId,
        existing.title,
        this.bridge,
        this.controller.signal,
        () => this.guard(shop),
      );
      this.guard(shop);
      if ((await this.bridge.eval<string>('location.href')) !== detail.url)
        throw Error('京麦页面已改变，请核对商品编号');
      if (value) {
        detail.title = value;
        warnings.push('Agent 扩展脚本已核对原页标题');
      }
    }
    if (!detail.title && !existing?.title) throw Error('未读取到京麦商品标题，请检查原商品页');
    const product = newProduct(
      detail.code || `JD-${goodsId}`,
      detail.title || existing?.title || `京东商品 ${goodsId}`,
    );
    product.templateFormat = JD_TEMPLATE_FORMAT;
    product.source = `京东采集：${shop.name} / ${goodsId}`;
    product.brand = detail.brand || '';
    product.expectedShop = shop.name;
    product.shopId = shop.id;
    const rawPrice = (detail.price || existing?.price || '').trim().replace(/^[¥￥]\s*/, '');
    const price = /^\d+(?:\.\d{1,2})?$/.test(rawPrice) ? rawPrice : '';
    const stock = /^\d+$/.test(detail.stock?.trim() || '') ? detail.stock.trim() : '';
    if (!price) warnings.push('未读到唯一售价，请核对商品资料');
    if (!stock) warnings.push('未读到实际库存，已留空，请核对商品资料');
    product.skus = [
      {
        spec: '默认规格',
        group: price,
        single: price,
        stock,
      },
    ];
    product.jd = {
      packListing: detail.packListing || '商品本体×1',
      deliveryTime: '48小时',
      shelfTime: '放入待售',
    };

    await fs.mkdir(assetsDir, { recursive: true });
    for (const [idx, url] of (detail.main || []).slice(0, 10).entries()) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        const tmpFile = path.join(assetsDir, `jd-${goodsId}-main-${idx + 1}.jpg`);
        await fs.writeFile(tmpFile, buf);
        const asset = await saveImage(tmpFile, assetsDir);
        const name = `主图-${idx + 1}.${asset.format || 'jpg'}`;
        product.images[name] = { ...asset, name };
        product.main.push(name);
      } catch {
        warnings.push(`主图 ${idx + 1} 下载失败`);
      }
    }
    return { product, warnings };
  }

  async export(goodsIds: string[], outputPath: string): Promise<CollectionState> {
    if (this.busy) throw new Error('正在导出中，请稍候');
    if (!this.shop) throw new Error('请先读取京东店铺商品列表');
    if (
      !Array.isArray(goodsIds) ||
      !goodsIds.length ||
      goodsIds.length > 50 ||
      new Set(goodsIds).size !== goodsIds.length ||
      this.state.shopId !== this.shop.id ||
      goodsIds.some(
        (id) => typeof id !== 'string' || !id || !this.state.goods.some((g) => g.goodsId === id),
      )
    )
      throw Error('请选择当前京东店铺列表里的 1 至 50 件商品');
    this.controller = new AbortController();
    const shop = this.shop;
    const tempDir = path.join(this.cacheDirectory, `jd-export-${randomUUID()}`);
    const pendingFile = outputPath + '.' + randomUUID() + '.tmp';
    this.emit({
      status: 'exporting',
      outputPath: undefined,
      operation: 'file',
      completed: 0,
      total: goodsIds.length,
      exportIds: goodsIds,
      message: `正在导出 ${goodsIds.length} 件京东商品…`,
    });
    try {
      await fs.mkdir(tempDir, { recursive: true });
      const files: { name: string; bytes: Buffer }[] = [];
      let warningCount = 0;
      for (const [idx, id] of goodsIds.entries()) {
        this.guard(shop);
        const { product, warnings } = await this.readDetail(shop, id, tempDir);
        this.guard(shop);
        if (warnings.length) {
          warningCount++;
          this.emit({
            goods: this.state.goods.map((g) =>
              g.goodsId === id ? { ...g, message: warnings.join('，') } : g,
            ),
          });
        }
        const bytes = await exportProductWorkbook(product, this.templateFile, tempDir);
        const safeCode = product.code.replace(/[\\/:*?"<>|]/g, '-').slice(0, 60);
        files.push({ name: `${String(idx + 1).padStart(2, '0')}-${safeCode}.xlsx`, bytes });
        this.emit({ completed: idx + 1, message: `已导出 ${idx + 1} / ${goodsIds.length}` });
      }
      this.guard(shop);
      let output = files[0].bytes;
      if (files.length > 1) {
        const zip = new JSZip();
        for (const f of files) zip.file(f.name, f.bytes);
        output = await zip.generateAsync({ type: 'nodebuffer' });
      }
      this.guard(shop);
      await fs.writeFile(pendingFile, output, { flag: 'wx', mode: 0o600 });
      this.guard(shop);
      await fs.rename(pendingFile, outputPath);
      this.emit({
        status: 'done',
        outputPath,
        message:
          `已完成导出（${files.length} 件京东商品）` +
          (warningCount ? `，${warningCount} 件有采集提示，请核对` : ''),
      });
      return this.state;
    } catch (error) {
      const stopped = this.controller.signal.aborted;
      this.emit({
        status: stopped ? 'cancelled' : 'error',
        message: stopped ? '已取消采集' : (error as Error)?.message || '京东商品导出失败',
      });
      throw error;
    } finally {
      await fs.rm(pendingFile, { force: true }).catch(() => {});
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
