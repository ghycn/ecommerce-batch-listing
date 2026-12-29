import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { BrowserBridge, delay } from '../browser-bridge';
import { ExecutionError } from '../execution';
import { saveImage } from '../importer';
import { exportProductWorkbook } from '../workbook-export';
import { JD_TEMPLATE_FORMAT, newProduct } from '../../src/domain';
import { JD_LOGIN_URL, JD_WORKBENCH, JdLogin } from './jd-login';
import { JD_ITEM_EDIT, JD_SHOWN } from './jd-publish';
import type { CollectionState, Product, Shop, ShopGoods } from '../../src/types';

/**
 * 京东（京麦商家后台）店铺商品列表采集与详情读取。
 * 供桌面端「店铺商品采集」与 MCP read_shop_listings / read_shop_listing_detail 共用。
 */
const LIST_URL = 'https://shop.jd.com/jdm/ware/list?status=on_sale';
const TRUSTED_ORIGINS = [
  JD_LOGIN_URL,
  'https://passport.jd.com',
  'https://shop.jd.com',
  'https://ware.shop.jd.com',
  'https://item.shop.jd.com',
  'https://vender.shop.jd.com',
  'https://vc.jd.com',
];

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
    const textId = text.match(/(?:商品编号|SPU|SKU|ID)\\s*[:：]?\\s*(\\d{6,16})/i)?.[1] || '';
    const goodsId = textId || linkId;
    if (!goodsId || seen.has(goodsId)) continue;
    seen.add(goodsId);
    const titleEl = r.querySelector('[class*="title"],[class*="ware-name"],a[title]');
    const title = (titleEl ? titleEl.getAttribute('title') || t(titleEl) : text.split(/(?:商品编号|SPU|SKU|ID)/i)[0]).trim();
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
  private bridge = new BrowserBridge(JD_WORKBENCH, TRUSTED_ORIGINS);
  private shop?: Shop;
  private cancelled = false;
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
  ) {}

  get busy() {
    return this.state.status === 'listing' || this.state.status === 'exporting';
  }

  cancel() {
    this.cancelled = true;
    if (this.busy) {
      this.emit({ status: 'cancelled', message: '已取消采集' });
    }
  }

  private emit(patch: Partial<CollectionState>) {
    this.state = { ...this.state, ...patch };
    this.onChanged(this.state);
  }

  private guard(shop: Shop) {
    if (this.cancelled) throw new ExecutionError('paused', '采集已取消');
    if (!this.shopValid(shop))
      throw new ExecutionError('shop_changed', '店铺资料已变化，采集已停止');
  }

  async list(shop: Shop): Promise<CollectionState> {
    if (this.busy) throw new Error('正在采集中，请稍候');
    this.cancelled = false;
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
      ).run(shop, 'reuse');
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
      if (!this.cancelled) {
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
    ).run(shop, 'reuse');
    const existing = this.state.goods.find((g) => g.goodsId === goodsId);
    const editUrl = existing?.editUrl || `${JD_ITEM_EDIT}?wareId=${encodeURIComponent(goodsId)}`;
    await this.bridge.navigate(editUrl);
    await delay(1500);
    const detail = await this.bridge.eval<{
      title: string;
      brand: string;
      code: string;
      price: string;
      stock: string;
      packListing: string;
      main: string[];
    }>(READ_ITEM, 10000);

    const product = newProduct(
      detail.code || `JD-${goodsId}`,
      detail.title || existing?.title || `京东商品 ${goodsId}`,
    );
    product.templateFormat = JD_TEMPLATE_FORMAT;
    product.source = `京东采集：${shop.name} / ${goodsId}`;
    product.brand = detail.brand || '';
    product.expectedShop = shop.name;
    product.shopId = shop.id;
    const price = (detail.price || existing?.price || '').replace(/[^\d.]/g, '');
    product.skus = [
      {
        spec: '默认规格',
        group: price,
        single: price,
        stock: (detail.stock || '1').replace(/[^\d]/g, '') || '1',
      },
    ];
    product.jd = {
      packListing: detail.packListing || '商品本体×1',
      deliveryTime: '48小时',
      shelfTime: '放入待售',
    };

    const warnings: string[] = [];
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
    this.cancelled = false;
    const shop = this.shop;
    const tempDir = path.join(this.cacheDirectory, `jd-export-${randomUUID()}`);
    await fs.mkdir(tempDir, { recursive: true });
    this.emit({
      status: 'exporting',
      operation: 'file',
      completed: 0,
      total: goodsIds.length,
      exportIds: goodsIds,
      message: `正在导出 ${goodsIds.length} 件京东商品…`,
    });
    try {
      const files: { name: string; bytes: Buffer }[] = [];
      for (const [idx, id] of goodsIds.entries()) {
        this.guard(shop);
        const { product } = await this.readDetail(shop, id, tempDir);
        const bytes = await exportProductWorkbook(product, this.templateFile, tempDir);
        const safeCode = product.code.replace(/[\\/:*?"<>|]/g, '-').slice(0, 60);
        files.push({ name: `${String(idx + 1).padStart(2, '0')}-${safeCode}.xlsx`, bytes });
        this.emit({ completed: idx + 1, message: `已导出 ${idx + 1} / ${goodsIds.length}` });
      }
      if (files.length === 1) {
        await fs.writeFile(outputPath, files[0].bytes);
      } else {
        const zip = new JSZip();
        for (const f of files) zip.file(f.name, f.bytes);
        await fs.writeFile(outputPath, await zip.generateAsync({ type: 'nodebuffer' }));
      }
      this.emit({
        status: 'done',
        outputPath,
        message: `已完成导出（${files.length} 件京东商品）`,
      });
      return this.state;
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
