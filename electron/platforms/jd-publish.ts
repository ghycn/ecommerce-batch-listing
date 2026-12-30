/**
 * 京东（京麦商家后台）「发布商品 → 保存草稿 / 放入待售」流程。
 *
 * 设计原则与淘宝/拼多多适配器保持一致：
 *  1. 控件定位一律过滤可见且有尺寸元素（JD_SHOWN），避免命中隐藏副本。
 *  2. 文本输入走真实键盘事件（bridge.fill(..., 'keyboard')），兼容 React/Vue 受控组件。
 *  3. 点击前自动关闭营销/新手引导弹窗，绝不误点删除、下架或直接上架发布按钮。
 *  4. 点击保存前先写入 saveAttemptedAt，崩溃或超时后只走读回，绝不重复提交第二条商品。
 */
import { uploadJdImages, verifyJdImages, type JdImageManifest } from './jd-images';
import {
  jdSelectOption,
  jdSkuTable,
  jdSkuAttribute,
  jdSaveControl,
  jdSaveResponse,
  type JdFormRow,
} from './jd-form';
import { JD_ENTRY_READY, selectJdCategory } from './jd-category';
export { jdCategorySegments } from './jd-category';
import path from 'node:path';
import { BrowserBridge, delay } from '../browser-bridge';
import { ExecutionError } from '../execution';
import type { Product, Shop, Task, TaskStep } from '../../src/types';
import {
  type CategoryAttributeAgent,
  type CategoryFieldSpec,
  type CategoryRecipe,
  computeSchemaHash,
} from '../category-attribute-agent';

// ─────────────────────────── 常量 ───────────────────────────

export const JD_PUBLISH_ENTRY = 'https://wares-jdm.jd.com/ware/categorySelectNew?source=1';
export const JD_WARE_PUBLISH_ENTRY = 'https://ware-jdm.jd.com/productlaunch/productIndex?source=1';
export const JD_PUBLISH_FALLBACK_ENTRY = 'https://shop.jd.com/jdm/ware/publish';
export const JD_ITEM_EDIT = 'https://ware.shop.jd.com/ware/publish/edit';
export const JD_DRAFT_LIST =
  'https://wares-jdm.jd.com/ware/wareList?activeTab=DraftWare&businessModel=0';
export const JD_WAITING_LIST =
  'https://wares-jdm.jd.com/ware/wareList?activeTab=ForsaleWare&businessModel=0';

export const JD_PUBLISH_HOSTS = new Set([
  'shop.jd.com',
  'wares-jdm.jd.com',
  'ware-jdm.jd.com',
  'ware.shop.jd.com',
  'item.shop.jd.com',
  'vender.shop.jd.com',
  'vc.jd.com',
]);

export const JD_MAIN_IMAGE_LIMIT = 10;
export const JD_DETAIL_IMAGE_LIMIT = 50;
/** 京麦普通发品标题框与资料库均使用 60 个字符权重。 */
export const JD_TITLE_LIMIT = 60;

export const JD_SHOWN =
  "const shown=e=>{if(!e)return false;const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&getComputedStyle(e).visibility!=='hidden';};";

// ─────────────────────── 纯函数（可单测） ───────────────────────

export function normalizeJdPublishUrl(raw?: string | null): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  const withProto = value.startsWith('//') ? `https:${value}` : value;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'https:' || parsed.port) return '';
    if (parsed.username || parsed.password) return '';
    const host = parsed.hostname.toLowerCase();
    if (!JD_PUBLISH_HOSTS.has(host)) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function buildJdPublishEntries(detected?: { publishUrl?: string | null }): string[] {
  const entries: string[] = [];
  const push = (url?: string | null) => {
    const norm = normalizeJdPublishUrl(url);
    if (norm && !entries.includes(norm)) entries.push(norm);
  };
  push(detected?.publishUrl);
  push(JD_PUBLISH_ENTRY);
  push(JD_WARE_PUBLISH_ENTRY);
  push(JD_PUBLISH_FALLBACK_ENTRY);
  return entries;
}

/** 京东标题字符长度：汉字/全角按 2 字符计，其余按 1 字符计。 */
export function jdCharLength(text: string): number {
  let total = 0;
  for (const char of text) total += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(char) ? 2 : 1;
  return total;
}

export function jdTitleProblem(title: string): string | null {
  const text = (title || '').trim();
  if (!text) return '商品标题为空';
  const length = jdCharLength(text);
  if (length > JD_TITLE_LIMIT)
    return `商品标题超长：${length}/${JD_TITLE_LIMIT}（汉字按 2 字符计）`;
  return null;
}

export function jdImagePlan(product: Pick<Product, 'main' | 'detail' | 'whiteBg'>): {
  main: string[];
  detail: string[];
  whiteBg: string[];
  overflow: { main: number; detail: number };
} {
  const main = (product.main || []).slice(0, JD_MAIN_IMAGE_LIMIT);
  const detail = (product.detail || []).slice(0, JD_DETAIL_IMAGE_LIMIT);
  const whiteBg = (product.whiteBg || []).slice(0, 1);
  return {
    main,
    detail,
    whiteBg,
    overflow: {
      main: Math.max(0, (product.main || []).length - JD_MAIN_IMAGE_LIMIT),
      detail: Math.max(0, (product.detail || []).length - JD_DETAIL_IMAGE_LIMIT),
    },
  };
}

/** 京东价：取第一个有库存 SKU 的 single（兼容只填 group 的旧资料）。 */
export function jdPrice(product: Pick<Product, 'skus'>): string | null {
  const skus = product.skus || [];
  const inStock = skus.filter((sku) => Number(sku.stock) > 0);
  const pool = inStock.length ? inStock : skus;
  for (const sku of pool) {
    const value = String(sku.single || sku.group || '').trim();
    if (/^\d+(\.\d{1,2})?$/.test(value) && Number(value) > 0) return value;
  }
  return null;
}

export function jdQuantity(product: Pick<Product, 'skus'>): number {
  return (product.skus || []).reduce((sum, sku) => sum + (Number(sku.stock) || 0), 0);
}

export function jdListingSettings(product: Pick<Product, 'jd'>) {
  const j = product.jd;
  const pick = (value: string | undefined, fallback: string) => (value || '').trim() || fallback;
  return {
    packListing: pick(j?.packListing, '商品本体×1'),
    deliveryTime: pick(j?.deliveryTime, '48小时'),
    shelfTime: pick(j?.shelfTime, '放入待售'),
    weight: (j?.weight || '').trim(),
    originProvince: (j?.originProvince || '').trim(),
    originCity: (j?.originCity || '').trim(),
  };
}

export type JdSkuPlan = {
  multiSku: boolean;
  dimensions: Array<{ name: string; values: string[] }>;
  rows: Array<{
    values: string[];
    price: string;
    stock: string;
    code: string;
    image?: string;
  }>;
};

/**
 * 校验并生成京东 SKU 销售属性计划：
 * - 单规格：不建销售属性，只写统一价格与库存；
 * - 多规格：支持 1–2 个维度，要求覆盖完整笛卡尔积并按维度顺序重排。
 */
export function buildJdSkuPlan(product: Pick<Product, 'skus' | 'code' | 'outerId'>): JdSkuPlan {
  const skus = product.skus || [];
  if (!skus.length) {
    throw new ExecutionError('invalid_product', '商品缺少规格（SKU）信息', 'edit_product');
  }
  for (const [index, sku] of skus.entries()) {
    if (!/^\d+$/.test(String(sku.stock ?? '').trim()) || Number(sku.stock) > 99999999)
      throw new ExecutionError(
        'invalid_product',
        `第 ${index + 1} 行库存须为非负整数且最多八位`,
        'edit_product',
      );
  }
  const hasOptions = skus.some((s) =>
    (s.options || []).some((o) => o.name.trim() || o.value.trim()),
  );
  if (!hasOptions) {
    if (skus.length > 1) {
      throw new ExecutionError(
        'invalid_product',
        '存在多条规格但未填写区分方式（如颜色、尺码），请补全后再上架京东',
        'edit_product',
      );
    }
    const only = skus[0];
    const price = String(only.single || only.group || '').trim();
    if (!/^\d+(\.\d{1,2})?$/.test(price) || Number(price) <= 0) {
      throw new ExecutionError('invalid_product', '京东价须为正金额，最多两位小数', 'edit_product');
    }
    return {
      multiSku: false,
      dimensions: [],
      rows: [
        {
          values: [],
          price,
          stock: String(only.stock || '0').trim(),
          code: String(only.code || product.outerId || product.code || '').trim(),
          ...(only.image ? { image: only.image } : {}),
        },
      ],
    };
  }

  const firstDims = (skus[0].options || []).map((o) => o.name.trim()).filter(Boolean);
  if (!firstDims.length || firstDims.length > 2) {
    throw new ExecutionError(
      'invalid_product',
      '京东规格维度须为 1 至 2 组（如颜色 + 尺码）',
      'edit_product',
    );
  }
  if (new Set(firstDims).size !== firstDims.length)
    throw new ExecutionError('invalid_product', '京东销售属性维度不能重复', 'edit_product');
  const dimValues: string[][] = firstDims.map(() => []);
  const byKey = new Map<
    string,
    { values: string[]; price: string; stock: string; code: string; image?: string }
  >();
  for (const [idx, sku] of skus.entries()) {
    const opts = sku.options || [];
    const names = opts.map((o) => o.name.trim());
    if (names.length !== firstDims.length || names.some((n, i) => n !== firstDims[i])) {
      throw new ExecutionError(
        'invalid_product',
        `第 ${idx + 1} 行规格维度名称或顺序与首行不一致`,
        'edit_product',
      );
    }
    const values = opts.map((o) => o.value.trim());
    if (values.some((v) => !v)) {
      throw new ExecutionError(
        'invalid_product',
        `第 ${idx + 1} 行规格存在空的选项值`,
        'edit_product',
      );
    }
    const price = String(sku.single || sku.group || '').trim();
    if (!/^\d+(\.\d{1,2})?$/.test(price) || Number(price) <= 0) {
      throw new ExecutionError(
        'invalid_product',
        `第 ${idx + 1} 行规格的京东价无效：${price || '空'}`,
        'edit_product',
      );
    }
    values.forEach((v, i) => {
      if (!dimValues[i].includes(v)) dimValues[i].push(v);
    });
    const key = values.join('\u0000');
    if (byKey.has(key)) {
      throw new ExecutionError(
        'invalid_product',
        `规格组合重复：${values.join(' / ')}`,
        'edit_product',
      );
    }
    byKey.set(key, {
      values,
      price,
      stock: String(sku.stock || '0').trim(),
      code: String(sku.code || '').trim(),
      ...(sku.image ? { image: sku.image } : {}),
    });
  }

  const expectedCount = dimValues.reduce((acc, list) => acc * list.length, 1);
  if (byKey.size !== expectedCount) {
    throw new ExecutionError(
      'invalid_product',
      `规格组合不完整：按当前维度应有 ${expectedCount} 种组合，但资料中只有 ${byKey.size} 行`,
      'edit_product',
    );
  }

  // 固定资料遍历顺序，实际填表时再按规格值匹配对应行。
  const combinations: string[][] = [[]];
  for (const list of dimValues) {
    const next: string[][] = [];
    for (const prefix of combinations) {
      for (const value of list) next.push([...prefix, value]);
    }
    combinations.length = 0;
    combinations.push(...next);
  }

  return {
    multiSku: true,
    dimensions: firstDims.map((name, i) => ({ name, values: dimValues[i] })),
    rows: combinations.map((values) => byKey.get(values.join('\u0000'))!),
  };
}

export type JdAttributePlan = { name: string; value: string };

export function buildJdAttributePlan(
  product: Pick<Product, 'material' | 'audience' | 'foldable' | 'attributes'>,
): JdAttributePlan[] {
  const out: JdAttributePlan[] = [];
  const seen = new Set<string>();
  const add = (name: string, value: string) => {
    const k = name.trim();
    const v = value.trim();
    if (!k || !v || seen.has(k)) return;
    seen.add(k);
    out.push({ name: k, value: v });
  };
  for (const attr of product.attributes || []) add(attr.name, attr.value);
  add('材质', product.material || '');
  add('适用人群', product.audience || '');
  add('是否可折叠', product.foldable || '');
  return out;
}

/** 京东草稿页提交前安全确认：只允许草稿或待售，保留旧表里的立即上架标记用于提示。 */
export function resolveJdSaveActionLabel(shelfTime: string): {
  mode: 'draft' | 'wait' | 'publish';
  buttonPatterns: string[];
} {
  const v = (shelfTime || '').trim();
  if (v === '保存草稿') {
    return { mode: 'draft', buttonPatterns: ['保存草稿', '存草稿', '存为草稿'] };
  }
  if (v && v !== '放入待售') {
    return { mode: 'publish', buttonPatterns: [] };
  }
  return {
    mode: 'wait',
    buttonPatterns: ['提交暂不上架', '放入待售', '存为待售', '放入仓库'],
  };
}

// ─────────────────────── 页面自动化执行 ───────────────────────

export type JdPublishDeps = {
  locateField?: import('../execution').ExecutionContext['locateJdField'];
  bridge: BrowserBridge;
  directory: string;
  patch: (values: Partial<Task>, message?: string) => void;
  step: <T>(name: string, work: () => Promise<T>, stage?: TaskStep) => Promise<T>;
  guard: () => void;
  check: (key: string, status: 'passed' | 'failed' | 'not_applicable', message: string) => void;
  categoryAgent?: CategoryAttributeAgent;
  categoryRoute?: import('../category-routing').CategoryRoute;
};

type JdProbedAttr = {
  name: string;
  required: boolean;
  controlType: 'text' | 'select' | 'multi_select';
  options: string[];
};

const DISMISS_JD_POPUPS = `(() => {
  ${JD_SHOWN}
  const t = (e) => (e?.innerText || e?.getAttribute?.('aria-label') || e?.getAttribute?.('title') || '').replace(/\\s+/g, ' ').trim();
  const safe = /^(?:知道了|我知道了|暂不处理|以后再说|下次再说|不再提示|跳过|关闭|取消|close|×|✕|✖)$/i;
  const dialogs = [...document.querySelectorAll('[role="dialog"],.el-dialog,.ant-modal,.jad-modal,.jdm-modal,[class*="guide"],[class*="popup"]')].filter(shown);
  let closed = 0;
  for (const d of dialogs) {
    const dt = t(d);
    if (/安全验证|滑块|短信验证|确认删除|确认下架|确认提交/.test(dt)) continue;
    const closeBtn = d.querySelector('.el-dialog__headerbtn,.ant-modal-close,.jad-modal-close,[aria-label="Close"],[aria-label="关闭"],[class*="close"]');
    if (closeBtn && shown(closeBtn)) { closeBtn.click(); closed++; continue; }
    const btn = [...d.querySelectorAll('button,a,[role="button"]')].filter(shown).find((b) => safe.test(t(b)));
    if (btn) { btn.click(); closed++; }
  }
  return closed;
})()`;

export class JdPublish {
  private pendingRecipe?: CategoryRecipe;
  constructor(private deps: JdPublishDeps) {}
  confirmDraftAttributes() {
    const candidate = this.pendingRecipe;
    if (!candidate || !this.deps.categoryAgent) return;
    this.pendingRecipe = undefined;
    try {
      const result = this.deps.categoryAgent.markVerified('jd', candidate.categoryKey, candidate);
      if (result?.status === 'active')
        this.deps.patch({}, '本店类目属性已从京麦草稿逐项核对，下次将复用字段对应关系');
    } catch {
      this.deps.patch({}, '草稿已核对，类目规则未能保存');
    }
  }

  private async dismissPopups() {
    try {
      await this.deps.bridge.eval<number>(DISMISS_JD_POPUPS, 5000);
    } catch {
      /* 弹窗清理失败不阻塞主流程 */
    }
  }

  private async openPublishEntry(): Promise<void> {
    const { bridge } = this.deps;
    // 先尝试从当前京麦工作台提取真实的「发布商品」链接
    const detectedUrl = await bridge
      .eval<string>(
        `(() => {
          const links = [...document.querySelectorAll('a[href]')];
          const hit = links.find((a) => /^(?:商品发布|发布(?:新)?商品|添加(?:新)?商品)$/.test((a.innerText || '').trim()) && /jd\\.com/i.test(a.href));
          return hit ? hit.href : '';
        })()`,
        5000,
      )
      .catch(() => '');

    const candidates = buildJdPublishEntries({ publishUrl: detectedUrl });
    let opened = false;
    let lastError = '';
    for (const url of candidates) {
      this.deps.guard();
      try {
        await bridge.navigate(url);
        const ready = await bridge.wait(
          async () => {
            await this.dismissPopups();
            return bridge.eval<boolean>(JD_ENTRY_READY, 5000).catch(() => false);
          },
          18000,
          `京麦发品页未就绪：${url}`,
        );
        if (ready) {
          opened = true;
          break;
        }
      } catch (error) {
        lastError = (error as Error).message;
      }
    }
    if (!opened) {
      throw new ExecutionError(
        'form_changed',
        `未能打开京麦商品发布页（已尝试 ${candidates.length} 个入口）：${lastError || '请确认店铺已开通商品发布权限'}`,
        'inspect_form',
      );
    }
    const currentUrl = await bridge.eval<string>('location.href', 5000).catch(() => '');
    if (currentUrl) this.deps.patch({ formUrl: currentUrl });
  }

  private async selectCategory(product: Product): Promise<void> {
    const { bridge } = this.deps;
    const actual = await selectJdCategory(
      bridge,
      product.category,
      product.brand.trim(),
      this.deps.categoryRoute,
    );
    if (this.deps.categoryRoute?.automatic) product.category = actual;
    const formUrl = normalizeJdPublishUrl(await bridge.eval<string>('location.href'));
    const url = formUrl ? new URL(formUrl) : null;
    if (
      !url ||
      url.origin !== 'https://wares-jdm.jd.com' ||
      url.pathname !== '/popPublish/' ||
      ['draftId', 'wareId', 'productId'].some((key) => url.searchParams.has(key))
    )
      throw new ExecutionError(
        'form_changed',
        '当前页面不是京麦新建商品页，已停止填写',
        'inspect_form',
      );
    this.deps.patch({ formUrl });
    this.deps.check('category', 'passed', `已核对类目：${actual}`);
  }

  /** 按标签文案定位可见输入框并用真实键盘写入。 */
  private async fillLabeledInput(
    labelPattern: string,
    value: string,
    marker: string,
  ): Promise<boolean> {
    if (!value.trim()) return false;
    const selector = await this.deps.bridge.eval<string>(
      `(() => {
        ${JD_SHOWN}
        const re = new RegExp(${JSON.stringify(labelPattern)});
        const containers = [...document.querySelectorAll('.jd-form-item,.shop-itemnum,.el-form-item,.ant-form-item,.jad-form-item,[class*="field-row"]')].filter(shown);
        for (const box of containers) {
          const labelEl = box.querySelector('label,.el-form-item__label,.ant-form-item-label,[class*="label"],th');
          const labelText = (box.classList.contains('shop-itemnum')?'货号':(labelEl?.innerText || '').replace(/\\s+/g, ' ').trim()).slice(0, 50);
          if (!re.test(labelText)) continue;
          const input = [...box.querySelectorAll('input,textarea')].find(
            (e) => shown(e) && !e.disabled && !e.readOnly && !e.closest('.jd-select') && !['checkbox','radio','file','hidden','submit','button'].includes(e.type),
          );
          if (!input) continue;
          input.setAttribute('data-jd-field', ${JSON.stringify(marker)});
          return '[data-jd-field="' + ${JSON.stringify(marker)} + '"]';
        }
        return '';
      })()`,
      5000,
    );
    if (!selector && (marker === 'title' || marker === 'outerId') && this.deps.locateField)
      return this.deps.locateField(marker, this.deps.bridge);
    if (!selector) return false;
    await this.deps.bridge.fill(selector, value, 'keyboard');
    return true;
  }

  /** 按标签文案打开下拉并选中最匹配选项。 */
  private async selectLabeledOption(
    labelPattern: string,
    value: string,
    search = false,
  ): Promise<boolean> {
    if (!value.trim()) return false;
    const run = (step: 'open' | 'search' | 'pick' | 'check') =>
      this.deps.bridge.eval<ReturnType<typeof jdSelectOption>>(
        `(${jdSelectOption.toString()})(${JSON.stringify(labelPattern)},${JSON.stringify(value.trim())},'${step}')`,
      );
    const status = await run('open');
    if (status === 'selected') return true;
    if (status === 'missing') return false;
    try {
      if (search) {
        await this.deps.bridge.wait(async () => (await run('search')) === 'searched', 3500);
      }
      await this.deps.bridge.wait(
        async () => ['picked', 'selected'].includes(await run('pick')),
        3500,
      );
      return await this.deps.bridge.wait(async () => (await run('check')) === 'selected', 2500);
    } catch (error) {
      if (error instanceof ExecutionError && error.code === 'page_timeout') return false;
      throw error;
    }
  }

  private async fillBasicInfo(product: Product): Promise<void> {
    const settings = jdListingSettings(product);
    const titleFilled = await this.fillLabeledInput(
      '商品(?:标题|名称)',
      product.title.trim(),
      'title',
    );
    if (!titleFilled) {
      throw new ExecutionError(
        'form_changed',
        '未找到京麦商品标题输入框，请核对当前发品页',
        'inspect_form',
      );
    }
    this.deps.check('basic', 'passed', `已填写商品标题：${product.title.trim().slice(0, 40)}`);

    // 标题输入后 Tab 可能会打开品牌搜索框，先填写货号让它失焦，恢复已选品牌。
    const itemCode = (product.outerId || product.code || '').trim();
    if (itemCode) {
      if (
        !(await this.fillLabeledInput('^(?:商品货号|货号|商家编码|外部编码)', itemCode, 'outerId'))
      )
        this.failCheck('basic', '京麦未找到货号输入框');
    }

    // 品牌（可选下拉或输入）
    if (product.brand.trim()) {
      const brandSelected =
        (await this.selectLabeledOption(
          '^(?:商品)?品牌$',
          product.brand.trim(),
          product.brand.trim() !== '无品牌',
        )) || (await this.fillLabeledInput('(?:商品)?品牌', product.brand.trim(), 'brand'));
      if (!brandSelected) this.failCheck('brand', `京麦未确认品牌「${product.brand.trim()}」`);
      this.deps.check('brand', 'passed', `已核对品牌：${product.brand.trim()}`);
    } else {
      this.deps.check('brand', 'not_applicable', '商品资料未填写品牌');
    }

    // 包装清单与商品毛重
    await this.fillLabeledInput('包装清单', settings.packListing, 'packListing');
    if (settings.weight) {
      await this.fillLabeledInput('(?:商品毛重|毛重|重量)', settings.weight, 'weight');
    }
  }

  private async probeFormAttributes(): Promise<JdProbedAttr[]> {
    return this.deps.bridge
      .eval<JdProbedAttr[]>(
        `(() => {
          ${JD_SHOWN}
          const out = [];
          const seen = new Set();
          const items = [...document.querySelectorAll('.jd-form-item.common-form-item,.el-form-item,.ant-form-item,.jad-form-item,[class*="attr-item"],[class*="prop-item"]')].filter(shown);
          for (const item of items) {
            const labelEl = item.querySelector('label,.el-form-item__label,.ant-form-item-label,[class*="label"]');
            const raw = (labelEl?.innerText || '').replace(/\\s+/g, ' ').replace(/[*:：]+/g, '').trim();
            if (!raw || raw.length > 30 || seen.has(raw)) continue;
            if (/^(?:发货时效|无理由退货|SPU|商品标题|商品名称|商品品牌|品牌|商品货号|货号|商家编码|京东价|市场价|库存|主图|商品主图|详情|运费模板|包装清单|上架时间|上架方式)$/.test(raw)) continue;
            seen.add(raw);
            const required = item.classList.contains('is-required') || /\\*/.test(labelEl?.innerText || '') || !!item.querySelector('.ant-form-item-required');
            const isSelect = !!item.querySelector('.jd-select,.el-select,.ant-select,.jad-select,select,[role="combobox"]');
            const isMulti = !!item.querySelector('input[type="checkbox"],.ant-select-multiple,.el-select__tags');
            out.push({
              name: raw,
              required,
              controlType: isMulti ? 'multi_select' : isSelect ? 'select' : 'text',
              options: [],
            });
          }
          return out.slice(0, 60);
        })()`,
        5000,
      )
      .catch(() => []);
  }

  private async fillAttributes(product: Product, shop: Shop): Promise<void> {
    const plan = buildJdAttributePlan(product);
    const probed = await this.probeFormAttributes();
    const resolvedMap = new Map<string, string>(plan.map((item) => [item.name, item.value]));

    // 若已配置类目属性 Agent，则尝试适配新类目必填属性
    if (this.deps.categoryAgent && probed.length) {
      const schemaFields: CategoryFieldSpec[] = probed.map((f, index) => ({
        id: `jd-attr-${index}`,
        name: f.name,
        required: f.required,
        controlType: f.controlType,
        options: f.options,
      }));
      const schemaHash = computeSchemaHash(schemaFields);
      const categoryKey = product.category.trim() || `jd-${schemaHash.slice(0, 10)}`;
      try {
        const adapted = await this.deps.categoryAgent.resolveForCategory({
          platform: 'jd',
          categoryKey,
          categoryPath: product.category.trim() || categoryKey,
          schemaFields,
          schemaHashOverride: schemaHash,
          product,
          log: (message) => this.deps.patch({}, message),
        });
        if (
          this.deps.categoryAgent.verifiedInputOnly &&
          adapted.recipe &&
          adapted.appliedRules.length
        ) {
          const learned = new Set([
            ...Object.values(adapted.recipe.fieldAliases),
            ...Object.keys(adapted.recipe.optionAliases),
          ]);
          const draftAttributes = schemaFields.flatMap((f) =>
            learned.has(f.name) && adapted.attributes[f.name]
              ? [{ id: f.id, name: f.name, value: adapted.attributes[f.name] }]
              : [],
          );
          if (draftAttributes.length) {
            this.deps.patch({ draftAttributes });
            if (adapted.usedAgent && adapted.recipe.status === 'candidate')
              this.pendingRecipe = adapted.recipe;
          }
        }
        for (const [k, v] of Object.entries(adapted.attributes || {})) {
          if (!resolvedMap.has(k) && v.trim()) resolvedMap.set(k, v.trim());
        }
      } catch {
        /* Agent 适配为增强项，失败不阻断既有资料填写 */
      }
    }

    let filledCount = 0;
    for (const [name, value] of resolvedMap.entries()) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const ok =
        (await this.selectLabeledOption(`^\\*?\\s*${escaped}\\s*[：:]?$`, value)) ||
        (await this.fillLabeledInput(
          `^\\*?\\s*${escaped}\\s*[：:]?$`,
          value,
          `attr-${filledCount}`,
        ));
      if (ok) filledCount++;
      else if (
        product.attributes?.some((a) => a.name.trim() === name && a.required) ||
        probed.some((a) => a.name === name && a.required)
      )
        this.failCheck('attributes', `京麦必填属性「${name}」未填写成功`);
    }
    this.deps.check(
      'attributes',
      'passed',
      resolvedMap.size
        ? `已填写 ${filledCount}/${resolvedMap.size} 项类目属性`
        : '无额外类目属性需填写',
    );
  }

  private failCheck(key: string, message: string): never {
    this.deps.check(key, 'failed', message);
    throw new ExecutionError('form_changed', message, 'inspect_form');
  }

  private async skuFields(plan: JdSkuPlan, waitForInputs = false) {
    const names = plan.dimensions.map((d) => d.name);
    const read = () =>
      this.deps.bridge.eval<JdFormRow[]>(`(${jdSkuTable.toString()})(${JSON.stringify(names)})`);
    let rows = await read();
    // 修改规格后行数可能不变，等实际规格值更新后再关联图片和价格。
    const expectedValues = new Set(plan.rows.map((row) => JSON.stringify(row.values)));
    const ready = () =>
      rows.length === plan.rows.length &&
      rows.every(
        (row) => row.price && row.stock && expectedValues.has(JSON.stringify(row.values)),
      ) &&
      new Set(rows.map((row) => JSON.stringify(row.values))).size === expectedValues.size;
    if (rows.length !== plan.rows.length || (waitForInputs && !ready())) {
      try {
        await this.deps.bridge.wait(async () => {
          rows = await read();
          return ready();
        }, 6500);
      } catch (error) {
        if (!(error instanceof ExecutionError && error.code === 'page_timeout')) throw error;
      }
    }
    if (rows.length !== plan.rows.length)
      this.failCheck(
        'skus',
        `京麦规格表读取到 ${rows.length} 行，资料为 ${plan.rows.length} 行，请核对销售属性和表格是否完整显示`,
      );
    const byKey = new Map(rows.map((row) => [JSON.stringify(row.values), row]));
    return plan.rows.map((item, index) => {
      const fields = byKey.get(JSON.stringify(item.values));
      if (!fields?.price || !fields.stock || (fields.attrRequired && !fields.attr))
        this.failCheck(
          'skus',
          `京麦规格「${item.values.join(' / ') || index + 1}」未匹配到唯一的价格和库存或必填 SKU 属性输入框`,
        );
      return { ...fields, price: fields.price, stock: fields.stock };
    });
  }

  async verifySkus(plan: JdSkuPlan) {
    const rows = await this.skuFields(plan);
    for (const [i, row] of rows.entries()) {
      const expected = plan.rows[i];
      if (
        !row.price.value ||
        !row.stock.value ||
        Number(row.price.value) !== Number(expected.price) ||
        Number(row.stock.value) !== Number(expected.stock) ||
        (row.attr && !/^已设置[1-9]\d*项$/.test(row.attr.value)) ||
        (expected.code && row.code?.value !== expected.code)
      )
        this.failCheck(
          'skus',
          `京麦规格「${expected.values.join(' / ') || i + 1}」价格、库存、属性或商家 SKU 与资料不一致，请核对`,
        );
    }
    this.deps.check('skus', 'passed', `已逐行核对 ${rows.length} 个 SKU 的价格、库存和编码`);
    return rows;
  }

  async verifyListing(plan: JdSkuPlan, manifest?: JdImageManifest) {
    const rows = await this.verifySkus(plan);
    if (!manifest) return;
    try {
      await verifyJdImages(this.deps.bridge, manifest, rows);
    } catch (error) {
      this.deps.check('images', 'failed', (error as Error).message);
      throw error;
    }
  }

  private async fillSkus(product: Product, plan: JdSkuPlan): Promise<void> {
    const { bridge } = this.deps;
    for (const [index, dim] of plan.dimensions.entries()) {
      for (const value of dim.values) {
        this.deps.guard();
        const selector = await bridge.wait(
          () =>
            bridge.eval<string>(`(() => {
          ${JD_SHOWN}
          const groups=[...document.querySelectorAll('.sale-dimension-container')].filter(shown);
          const group=groups.find(e=>e.querySelector('.sale-dimension-header-name')?.innerText.trim()===${JSON.stringify(dim.name)});
          if(!group) return '';
          const inputs=[...group.querySelectorAll('.sale-unstructured-template_item input')].filter(e=>shown(e)&&!e.disabled&&!e.readOnly);
          if(inputs.some(e=>e.value.trim()===${JSON.stringify(value)})) return 'existing';
          const input=inputs.find(e=>!e.value.trim());
          if(!input) return '';
          for(const e of document.querySelectorAll('[data-jd-spec-input]')) e.removeAttribute('data-jd-spec-input');
          input.setAttribute('data-jd-spec-input','${index}');
          return '[data-jd-spec-input="${index}"]';
        })()`),
          3500,
          `未找到京麦销售属性「${dim.name}」的空白输入框，请按后台维度名填写资料`,
        );
        // 京麦接收首个字符后会复制出一条有值的输入框，原框清空留作下一项。
        // 只对同一维度的唯一同值项失焦，触发 SKU 表格更新。
        const accepted = () =>
          bridge.eval<boolean>(`(() => {
          ${JD_SHOWN}
          const group=[...document.querySelectorAll('.sale-dimension-container')].find(e=>shown(e)&&e.querySelector('.sale-dimension-header-name')?.innerText.trim()===${JSON.stringify(dim.name)});
          const hits=[...(group?.querySelectorAll('.sale-unstructured-template_item input')||[])].filter(e=>shown(e)&&e.value.trim()===${JSON.stringify(value)});
          if(hits.length!==1) return false;
          if(document.activeElement===hits[0]) hits[0].blur();
          return true;
        })()`);
        if (selector !== 'existing') await bridge.fill(selector, value, 'keyboard', '', accepted);
        await bridge.wait(accepted, 2500, `京麦未接收销售属性「${dim.name}：${value}」`);
      }
    }
    const rows = await this.skuFields(plan, true);
    for (const [i, row] of rows.entries()) {
      this.deps.guard();
      const item = plan.rows[i];
      if (item.code && !row.code) this.failCheck('skus', '未找到商家 SKU 输入框');
      await bridge.fill(row.price.selector, item.price, 'keyboard');
      await bridge.fill(row.stock.selector, item.stock, 'keyboard');
      if (item.code && row.code) await bridge.fill(row.code.selector, item.code, 'keyboard');
      if (product.reference.trim() && row.market)
        await bridge.fill(row.market.selector, product.reference.trim(), 'keyboard');
    }
    await this.fillSkuAttributes(product, plan);
    await this.verifySkus(plan);
  }

  private async fillSkuAttributes(product: Product, plan: JdSkuPlan) {
    const { bridge } = this.deps;
    const rows = await this.skuFields(plan);
    for (const [i, row] of rows.entries()) {
      if (!row.attr || /^已设置[1-9]\d*项$/.test(row.attr.value)) continue;
      this.deps.guard();
      const selector = JSON.stringify(row.attr.selector);
      await bridge.eval(`document.querySelector(${selector}).click()`);
      const run = (action: string, name = '', value = '') =>
        bridge.eval<boolean | string[]>(
          `(${jdSkuAttribute.toString()})('${action}',${JSON.stringify(name)},${JSON.stringify(value)})`,
        );
      const fields = await bridge.wait(() => run('fields'), 4000, '未能读取京麦 SKU 必填属性');
      if (!Array.isArray(fields)) this.failCheck('skus', '未读取到 SKU 属性名称');
      for (const name of fields) {
        const idx = plan.dimensions.findIndex((d) => d.name === name);
        const fallback = plan.rows[i].values
          .flatMap((v) => v.split(/\s+/))
          .filter((v) => /^[一-龥]{1,5}色$/.test(v));
        const value =
          plan.rows[i].values[idx] ||
          (name === '颜色' && fallback.length === 1 ? fallback[0] : '') ||
          product.attributes?.find((a) => a.name.trim() === name)?.value.trim();
        if (!value)
          this.failCheck('skus', `第 ${i + 1} 行缺少京麦 SKU 属性「${name}」，请在资料中补充`);
        for (const step of ['open', 'search', 'pick', 'check']) {
          await bridge.wait(
            () => run(step, name, value),
            4000,
            `第 ${i + 1} 行京麦 SKU 属性「${name}」未确认「${value}」`,
          );
        }
      }
      if (!(await run('confirm'))) this.failCheck('skus', '京麦 SKU 属性抽屉未找到确定按钮');
      await bridge.wait(
        () =>
          bridge.eval<boolean>(`(() => {
        ${JD_SHOWN}
        return ![...document.querySelectorAll('.shop-sku-attr-drawer')].some(shown) && /^已设置[1-9]\\d*项$/.test(document.querySelector(${selector})?.value||'');
      })()`),
        4500,
        `第 ${i + 1} 行 SKU 属性未写入`,
      );
    }
  }

  private async uploadImages(
    product: Product,
    plan: ReturnType<typeof jdImagePlan>,
    skus: JdSkuPlan,
  ) {
    const { bridge, directory } = this.deps;
    const assets = path.join(directory, 'assets');
    const manifest: JdImageManifest = [];
    const upload = async (
      kind: JdImageManifest[number]['kind'],
      names: string[],
      row?: string,
      values?: string[],
    ) => {
      if (!names.length) return;
      const keys = await uploadJdImages(bridge, product, assets, { kind, row }, names);
      manifest.push({ kind, values, keys });
    };
    try {
      await upload('main', plan.main);
      if (plan.whiteBg.length || skus.rows.some((r) => r.image)) {
        const rows = await this.skuFields(skus);
        for (const [i, sku] of skus.rows.entries()) {
          this.deps.guard();
          const row = rows[i].price.selector;
          if (sku.image) await upload('spec', [sku.image], row, sku.values);
          if (plan.whiteBg.length) await upload('white', plan.whiteBg, row, sku.values);
        }
      }
      await upload('detail', plan.detail);
    } catch (error) {
      this.deps.check('images', 'failed', (error as Error).message);
      throw error;
    }
    this.deps.check(
      'images',
      'passed',
      `已核对主图 ${plan.main.length} 张、详情图 ${plan.detail.length} 张、规格图 ${skus.rows.filter((r) => r.image).length} 张、白底图 ${manifest.filter((x) => x.kind === 'white').length} 张`,
    );
    this.deps.patch({ jdImageManifest: manifest });
    return manifest;
  }

  private async fillLogisticsAndServices(product: Product): Promise<void> {
    const settings = jdListingSettings(product);
    if (product.freight.trim()) {
      const freightOk = await this.selectLabeledOption('运费模[板版]', product.freight.trim());
      if (!freightOk) this.failCheck('freight', `京麦未确认运费模板「${product.freight.trim()}」`);
      this.deps.check('freight', 'passed', `已核对运费模板：${product.freight.trim()}`);
    } else {
      this.deps.check('freight', 'not_applicable', '未指定运费模板，沿用店铺默认配置');
    }

    if (settings.deliveryTime) {
      if (
        !(await this.selectLabeledOption('(?:发货时效|发货时间|承诺发货)', settings.deliveryTime))
      )
        this.failCheck('shipping', `京麦未确认发货时效「${settings.deliveryTime}」`);
      this.deps.check('shipping', 'passed', `发货时效：${settings.deliveryTime}`);
    } else {
      this.deps.check('shipping', 'not_applicable', '沿用京麦默认发货时效');
    }

    if (settings.originProvince) {
      await this.selectLabeledOption('发货地', settings.originProvince);
      if (settings.originCity) {
        await delay(300);
        await this.selectLabeledOption('发货地', settings.originCity);
      }
    }

    const returns = product.services?.sevenDay;
    if (returns === '是' || returns === '否') {
      const target = returns === '是' ? '支持7天无理由退货' : '不支持7天无理由退货';
      if (!(await this.selectLabeledOption('无理由退货', target)))
        this.failCheck('services', `京麦未确认「${target}」`);
      this.deps.check('services', 'passed', `已核对：${target}`);
    } else this.deps.check('services', 'not_applicable', '无理由退货沿用平台规则');
    this.deps.check('discount', 'not_applicable', '京东发品不涉及拼多多满件折扣项');
  }

  private async submitDraft(t: Task, product: Product): Promise<{ goodsId?: string }> {
    const { bridge } = this.deps;
    const settings = jdListingSettings(product);
    const action = resolveJdSaveActionLabel(settings.shelfTime);
    if (
      action.mode === 'publish' ||
      (t.webDraftOnly && action.mode !== 'draft') ||
      (t.webWarehouseOnly && action.mode !== 'wait')
    )
      throw new ExecutionError(
        'invalid_product',
        '自动任务不执行立即上架，请选择保存草稿或放入待售',
        'edit_product',
      );
    if (t.saveAttemptedAt || t.goodsId)
      throw new ExecutionError('save_uncertain', '已尝试保存，禁止重复提交', 'readback');
    const expected = JSON.stringify({
      title: product.title.trim(),
      code: (product.outerId || product.code).trim(),
    });
    const prepare = await bridge.eval<ReturnType<typeof jdSaveControl>>(
      `(${jdSaveControl.toString()})(${JSON.stringify(action.buttonPatterns)},false,${expected})`,
    );
    if (!prepare.label)
      throw new ExecutionError('form_changed', prepare.error || '未找到保存按钮', 'inspect_form');
    this.deps.guard();
    this.deps.patch(
      { saveAttemptedAt: new Date().toISOString() },
      `准备在京麦点击「${prepare.label}」`,
    );
    const clicked = await bridge.eval<ReturnType<typeof jdSaveControl>>(
      `(${jdSaveControl.toString()})(${JSON.stringify([prepare.label])},true,${expected})`,
    );
    if (!clicked.label) {
      this.deps.patch({ saveAttemptedAt: undefined });
      throw new ExecutionError(
        'form_changed',
        clicked.error || '页面有变化，未点击保存',
        'inspect_form',
      );
    }
    const response = await bridge.wait(
      () => bridge.eval<ReturnType<typeof jdSaveResponse>>(`(${jdSaveResponse.toString()})()`),
      20000,
      '京麦保存结果不明确，请核对原商品，勿重复提交',
    );
    if (!response || response.error)
      throw new ExecutionError(
        'save_uncertain',
        (response && response.error) || '请人工核对保存结果',
        'readback',
      );
    const goodsId = response.goodsId;
    if (goodsId) this.deps.patch({ goodsId }, `京麦已返回商品编号：${goodsId}`);
    return { goodsId };
  }

  async run(t: Task, shop: Shop): Promise<{ goodsId?: string }> {
    const product = { ...t.productSnapshot };
    if (!['放入待售', '保存草稿'].includes(jdListingSettings(product).shelfTime))
      throw new ExecutionError(
        'invalid_product',
        '京麦自动任务只支持保存草稿或放入待售',
        'edit_product',
      );
    if (t.saveAttemptedAt || t.goodsId)
      throw new ExecutionError('save_uncertain', '已尝试保存，请读回原商品', 'readback');
    const titleErr = jdTitleProblem(product.title);
    if (titleErr) throw new ExecutionError('invalid_product', titleErr, 'edit_product');
    const price = jdPrice(product);
    if (!price) throw new ExecutionError('invalid_product', '缺少有效的京东价', 'edit_product');
    const imgPlan = jdImagePlan(product);
    if (!imgPlan.main.length) {
      throw new ExecutionError('invalid_product', '请至少提供一张商品主图', 'edit_product');
    }
    const skuPlan = buildJdSkuPlan(product);

    await this.deps.step('打开京麦发布商品页', () => this.openPublishEntry(), 'form');
    await this.deps.step('选择京麦商品类目', () => this.selectCategory(product), 'form');
    await this.deps.step('填写商品基本信息', () => this.fillBasicInfo(product), 'basic');
    await this.deps.step('填写类目属性', () => this.fillAttributes(product, shop), 'basic');
    await this.deps.step('填写价格、库存与规格', () => this.fillSkus(product, skuPlan), 'skus');
    const manifest = await this.deps.step(
      '上传商品主图、规格图、白底图与详情图',
      () => this.uploadImages(product, imgPlan, skuPlan),
      'images',
    );
    await this.deps.step(
      '配置物流与售后服务',
      () => this.fillLogisticsAndServices(product),
      'services',
    );
    await this.deps.step(
      '保存前核对京麦图片、价格和库存',
      () => this.verifyListing(skuPlan, manifest),
      'pre_save',
    );
    return await this.deps.step(
      '保存京东商品草稿/待售',
      () => this.submitDraft(t, product),
      'save',
    );
  }
}
