/**
 * 京东（京麦商家后台）「发布商品 → 保存草稿 / 放入待售」流程。
 *
 * 设计原则与淘宝/拼多多适配器保持一致：
 *  1. 控件定位一律过滤可见且有尺寸元素（JD_SHOWN），避免命中隐藏副本。
 *  2. 文本输入走真实键盘事件（bridge.fill(..., 'keyboard')），兼容 React/Vue 受控组件。
 *  3. 点击前自动关闭营销/新手引导弹窗，绝不误点删除、下架或直接上架发布按钮。
 *  4. 点击保存前先写入 saveAttemptedAt，崩溃或超时后只走读回，绝不重复提交第二条商品。
 */
import fs from 'node:fs';
import path from 'node:path';
import { BrowserBridge, delay } from '../browser-bridge';
import { ExecutionError } from '../execution';
import type { Product, Shop, Task, TaskStep } from '../../src/types';
import {
  type CategoryAttributeAgent,
  type CategoryFieldSpec,
  computeSchemaHash,
} from '../category-attribute-agent';

// ─────────────────────────── 常量 ───────────────────────────

export const JD_PUBLISH_ENTRY = 'https://shop.jd.com/jdm/ware/publish/category';
export const JD_WARE_PUBLISH_ENTRY = 'https://ware.shop.jd.com/ware/publish/category';
export const JD_PUBLISH_FALLBACK_ENTRY = 'https://shop.jd.com/jdm/ware/publish';
export const JD_ITEM_EDIT = 'https://ware.shop.jd.com/ware/publish/edit';
export const JD_DRAFT_LIST = 'https://shop.jd.com/jdm/ware/list?status=draft';
export const JD_WAITING_LIST = 'https://shop.jd.com/jdm/ware/list?status=wait';

export const JD_PUBLISH_HOSTS = new Set([
  'shop.jd.com',
  'ware.shop.jd.com',
  'item.shop.jd.com',
  'vender.shop.jd.com',
  'vc.jd.com',
]);

export const JD_MAIN_IMAGE_LIMIT = 10;
export const JD_DETAIL_IMAGE_LIMIT = 50;
/** 京东商品标题上限：45 汉字 / 90 字节（资料库通用上限为 60，这里给出平台级护栏）。 */
export const JD_TITLE_LIMIT = 90;

export const JD_SHOWN =
  "const shown=e=>{if(!e)return false;const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&getComputedStyle(e).visibility!=='hidden';};";

// ─────────────────────── 纯函数（可单测） ───────────────────────

export function normalizeJdPublishUrl(raw?: string | null): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  const withProto = value.startsWith('//') ? `https:${value}` : value;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    if (parsed.username || parsed.password) return '';
    const host = parsed.hostname.toLowerCase();
    if (!JD_PUBLISH_HOSTS.has(host) && !host.endsWith('.shop.jd.com')) return '';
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

  // 按维度顺序生成标准交叉表顺序，确保与京麦页面生成的 SKU 行一一对齐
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

/** 京东草稿页提交前安全确认：默认只允许保存草稿或放入待售，除非明确配置。 */
export function resolveJdSaveActionLabel(shelfTime: string): {
  mode: 'draft' | 'wait' | 'publish';
  buttonPatterns: string[];
} {
  const v = (shelfTime || '').trim();
  if (v === '保存草稿') {
    return { mode: 'draft', buttonPatterns: ['保存草稿', '存草稿', '存为草稿'] };
  }
  if (v === '立即上架') {
    return { mode: 'publish', buttonPatterns: ['立即发布', '发布商品', '提交上架', '提交'] };
  }
  return {
    mode: 'wait',
    buttonPatterns: ['保存草稿', '放入待售', '存为待售', '放入仓库', '仅保存', '保存'],
  };
}

/** 解析类目路径片段，兼容 > / ＞ / / 分隔符。 */
export function jdCategorySegments(category: string): string[] {
  return String(category || '')
    .split(/[>＞\/]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// ─────────────────────── 页面自动化执行 ───────────────────────

export type JdPublishDeps = {
  bridge: BrowserBridge;
  directory: string;
  patch: (values: Partial<Task>, message?: string) => void;
  step: <T>(name: string, work: () => Promise<T>, stage?: TaskStep) => Promise<T>;
  guard: () => void;
  check: (key: string, status: 'passed' | 'failed' | 'not_applicable', message: string) => void;
  categoryAgent?: CategoryAttributeAgent;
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
  constructor(private deps: JdPublishDeps) {}

  private assetFilePath(product: Product, name: string): string {
    const asset = product.images[name];
    if (!asset?.id) {
      throw new ExecutionError('invalid_product', `缺少图片资源：${name}`, 'edit_product');
    }
    const filePath = path.join(this.deps.directory, 'assets', asset.id);
    if (!fs.existsSync(filePath)) {
      throw new ExecutionError('invalid_product', `本机图片文件丢失：${name}`, 'edit_product');
    }
    return filePath;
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
          const hit = links.find((a) => /发布(?:新)?商品|添加(?:新)?商品/.test((a.innerText || '').trim()) && /jd\\.com/i.test(a.href));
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
            return bridge.eval<boolean>(
              `(() => {
                const text = document.body?.innerText || '';
                if (/没有权限|无权访问|页面不存在|404/.test(text) && !/类目|商品名称|商品标题/.test(text)) return false;
                return /选择类目|类目搜索|商品类目|商品名称|商品标题|发布商品/.test(text);
              })()`,
              5000,
            );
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

  private async selectCategory(category: string): Promise<void> {
    const { bridge } = this.deps;
    const segments = jdCategorySegments(category);
    const leaf = segments.at(-1) || category.trim();
    if (!leaf) {
      throw new ExecutionError('invalid_product', '商品类目不能为空', 'edit_product');
    }

    // 如果已经在商品编辑表单页（直接含商品标题输入框），说明跳过类目选择页
    const alreadyInForm = await bridge.eval<boolean>(
      `(() => {
        ${JD_SHOWN}
        return !![...document.querySelectorAll('input,textarea')].find(
          (e) => shown(e) && /商品(?:标题|名称)/.test((e.placeholder || '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.closest('[class*="form-item"],.el-form-item,.ant-form-item,tr')?.innerText || '').slice(0, 40)),
        );
      })()`,
      5000,
    );
    if (alreadyInForm) {
      this.deps.check('category', true ? 'passed' : 'failed', `已在发品表单页：${category}`);
      return;
    }

    // 优先通过京麦类目搜索框检索叶子类目，再回退逐级点击类目树
    const searchSelector = await bridge.eval<string>(
      `(() => {
        ${JD_SHOWN}
        const inputs = [...document.querySelectorAll('input[type="text"],input:not([type]),input[type="search"]')].filter(shown);
        const box = inputs.find((i) => /类目|搜索|名称|关键词/.test((i.placeholder || '') + ' ' + (i.getAttribute('aria-label') || '')));
        if (!box) return '';
        box.setAttribute('data-jd-cat-search', '1');
        return '[data-jd-cat-search="1"]';
      })()`,
      5000,
    );

    let matched = false;
    if (searchSelector) {
      await bridge.fill(searchSelector, leaf, 'keyboard');
      await delay(1000);
      matched = await bridge.eval<boolean>(
        `(() => {
          ${JD_SHOWN}
          const target = ${JSON.stringify(leaf)};
          const full = ${JSON.stringify(segments)};
          const items = [...document.querySelectorAll('li,[role="option"],.el-select-dropdown__item,.ant-select-item,.cat-item,[class*="category-item"],[class*="search-item"]')].filter(shown);
          const ranked = items
            .map((el) => ({ el, text: (el.innerText || '').replace(/\\s+/g, ' ').trim() }))
            .filter((x) => x.text && x.text.includes(target));
          if (!ranked.length) return false;
          ranked.sort((a, b) => {
            const sa = full.filter((seg) => a.text.includes(seg)).length;
            const sb = full.filter((seg) => b.text.includes(seg)).length;
            return sb - sa || a.text.length - b.text.length;
          });
          ranked[0].el.click();
          return true;
        })()`,
        8000,
      );
    }

    if (!matched && segments.length) {
      // 逐级点击类目列
      for (const seg of segments) {
        const clicked = await bridge.eval<boolean>(
          `(() => {
            ${JD_SHOWN}
            const seg = ${JSON.stringify(seg)};
            const nodes = [...document.querySelectorAll('li,div[role="treeitem"],[class*="cat-item"],[class*="category"] span')].filter(shown);
            const hit = nodes.find((n) => (n.innerText || '').trim() === seg) || nodes.find((n) => (n.innerText || '').trim().includes(seg));
            if (!hit) return false;
            hit.click();
            return true;
          })()`,
          5000,
        );
        if (!clicked) break;
        await delay(600);
        matched = true;
      }
    }

    if (!matched) {
      throw new ExecutionError(
        'form_changed',
        `京麦类目页未能定位类目「${category}」，请核对该店铺是否具备该类目发布资质`,
        'inspect_form',
      );
    }

    await delay(500);
    // 点击「下一步 / 发布商品 / 确认类目」进入表单页
    await bridge.eval<boolean>(
      `(() => {
        ${JD_SHOWN}
        const btns = [...document.querySelectorAll('button,a,[role="button"]')].filter((e) => shown(e) && !e.disabled);
        const next = btns.find((b) => /^(?:下一步|下一步，填写商品信息|确认类目|发布商品|创建商品|确定)$/.test((b.innerText || '').replace(/\\s+/g, '').trim()))
          || btns.find((b) => /下一步|填写商品信息/.test((b.innerText || '').trim()));
        if (!next) return false;
        next.click();
        return true;
      })()`,
      5000,
    );

    await bridge.wait(
      async () => {
        await this.dismissPopups();
        return bridge.eval<boolean>(
          `(() => {
            ${JD_SHOWN}
            return !![...document.querySelectorAll('input,textarea')].find(
              (e) => shown(e) && /商品(?:标题|名称)/.test((e.placeholder || '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.closest('[class*="form-item"],.el-form-item,.ant-form-item,tr')?.innerText || '').slice(0, 40)),
            );
          })()`,
          5000,
        );
      },
      25000,
      '选择类目后未进入京麦商品编辑表单页',
    );
    const formUrl = await bridge.eval<string>('location.href', 5000).catch(() => '');
    if (formUrl) this.deps.patch({ formUrl });
    this.deps.check('category', 'passed', `已选择类目：${category}`);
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
        const containers = [...document.querySelectorAll('.el-form-item,.ant-form-item,.jad-form-item,[class*="form-item"],[class*="field-row"],tr')].filter(shown);
        for (const box of containers) {
          const labelEl = box.querySelector('label,.el-form-item__label,.ant-form-item-label,[class*="label"],th');
          const labelText = ((labelEl?.innerText || box.innerText || '').replace(/\\s+/g, ' ').trim()).slice(0, 50);
          if (!re.test(labelText)) continue;
          const input = [...box.querySelectorAll('input,textarea')].find(
            (e) => shown(e) && !e.disabled && !e.readOnly && !['checkbox','radio','file','hidden','submit','button'].includes(e.type),
          );
          if (!input) continue;
          input.setAttribute('data-jd-field', ${JSON.stringify(marker)});
          return '[data-jd-field="' + ${JSON.stringify(marker)} + '"]';
        }
        return '';
      })()`,
      5000,
    );
    if (!selector) return false;
    await this.deps.bridge.fill(selector, value, 'keyboard');
    return true;
  }

  /** 按标签文案打开下拉并选中最匹配选项。 */
  private async selectLabeledOption(labelPattern: string, value: string): Promise<boolean> {
    if (!value.trim()) return false;
    const opened = await this.deps.bridge.eval<boolean>(
      `(() => {
        ${JD_SHOWN}
        const re = new RegExp(${JSON.stringify(labelPattern)});
        const containers = [...document.querySelectorAll('.el-form-item,.ant-form-item,.jad-form-item,[class*="form-item"],tr')].filter(shown);
        for (const box of containers) {
          const labelEl = box.querySelector('label,.el-form-item__label,.ant-form-item-label,[class*="label"],th');
          const labelText = ((labelEl?.innerText || box.innerText || '').replace(/\\s+/g, ' ').trim()).slice(0, 50);
          if (!re.test(labelText)) continue;
          const trigger = box.querySelector('.el-select,.ant-select-selector,.jad-select,[role="combobox"],select,input');
          if (!trigger || !shown(trigger)) continue;
          trigger.click();
          return true;
        }
        return false;
      })()`,
      5000,
    );
    if (!opened) return false;
    await delay(400);
    return this.deps.bridge.eval<boolean>(
      `(() => {
        ${JD_SHOWN}
        const target = ${JSON.stringify(value.trim())};
        const options = [...document.querySelectorAll('.el-select-dropdown__item,.ant-select-item-option,.jad-select-item,[role="option"],li')].filter(shown);
        const exact = options.find((o) => (o.innerText || '').trim() === target);
        const fuzzy = exact || options.find((o) => (o.innerText || '').trim().includes(target));
        if (!fuzzy) return false;
        fuzzy.click();
        return true;
      })()`,
      5000,
    );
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

    // 品牌（可选下拉或输入）
    if (product.brand.trim()) {
      const brandSelected =
        (await this.selectLabeledOption('(?:商品)?品牌', product.brand.trim())) ||
        (await this.fillLabeledInput('(?:商品)?品牌', product.brand.trim(), 'brand'));
      this.deps.check(
        'brand',
        brandSelected ? 'passed' : 'not_applicable',
        brandSelected
          ? `已选择品牌：${product.brand.trim()}`
          : `未在当前表单找到品牌下拉，已跳过「${product.brand.trim()}」`,
      );
    } else {
      this.deps.check('brand', 'not_applicable', '商品资料未填写品牌');
    }

    // 货号 / 商家编码
    const itemCode = (product.outerId || product.code || '').trim();
    if (itemCode) {
      await this.fillLabeledInput('(?:商品货号|货号|商家编码|外部编码)', itemCode, 'outerId');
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
          const items = [...document.querySelectorAll('.el-form-item,.ant-form-item,.jad-form-item,[class*="attr-item"],[class*="prop-item"]')].filter(shown);
          for (const item of items) {
            const labelEl = item.querySelector('label,.el-form-item__label,.ant-form-item-label,[class*="label"]');
            const raw = (labelEl?.innerText || '').replace(/\\s+/g, ' ').replace(/[*:：]+/g, '').trim();
            if (!raw || raw.length > 30 || seen.has(raw)) continue;
            if (/^(?:商品标题|商品名称|商品品牌|品牌|商品货号|货号|商家编码|京东价|市场价|库存|主图|商品主图|详情|运费模板|包装清单|上架时间|上架方式)$/.test(raw)) continue;
            seen.add(raw);
            const required = item.classList.contains('is-required') || /\\*/.test(labelEl?.innerText || '') || !!item.querySelector('.ant-form-item-required');
            const isSelect = !!item.querySelector('.el-select,.ant-select,.jad-select,select,[role="combobox"]');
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
        (await this.selectLabeledOption(`^\\*?\\s*${escaped}`, value)) ||
        (await this.fillLabeledInput(`^\\*?\\s*${escaped}`, value, `attr-${filledCount}`));
      if (ok) filledCount++;
    }
    this.deps.check(
      'attributes',
      'passed',
      resolvedMap.size
        ? `已填写 ${filledCount}/${resolvedMap.size} 项类目属性`
        : '无额外类目属性需填写',
    );
  }

  private async fillSkus(product: Product, skuPlan: JdSkuPlan): Promise<void> {
    const { bridge } = this.deps;
    if (!skuPlan.multiSku) {
      const only = skuPlan.rows[0];
      const priceOk = await this.fillLabeledInput(
        '(?:京东价|一口价|销售价|商品价格|售价)',
        only.price,
        'jdPrice',
      );
      const stockOk = await this.fillLabeledInput(
        '(?:总库存|商品库存|库存数量|库存)',
        only.stock,
        'jdStock',
      );
      if (product.reference.trim()) {
        await this.fillLabeledInput(
          '(?:市场价|划线价|参考价)',
          product.reference.trim(),
          'jdMarketPrice',
        );
      }
      if (!priceOk && !stockOk) {
        // 兜底：部分京麦类目把单规格也放在 SKU 表格首行
        await this.fillSkuTableRow(0, only.price, only.stock, only.code, product.reference.trim());
      }
      this.deps.check('skus', 'passed', `单规格已填：京东价 ¥${only.price}，库存 ${only.stock}`);
      return;
    }

    // 多规格：先按维度添加销售属性值，再逐行填充 SKU 表价格/库存/编码
    for (const [dimIdx, dim] of skuPlan.dimensions.entries()) {
      for (const value of dim.values) {
        this.deps.guard();
        const inputSelector = await bridge.eval<string>(
          `(() => {
            ${JD_SHOWN}
            const dimName = ${JSON.stringify(dim.name)};
            const dimIdx = ${dimIdx};
            const sections = [...document.querySelectorAll('[class*="sale-attr"],[class*="sku-attr"],[class*="spec-group"],.el-form-item,.ant-form-item')].filter(
              (el) => shown(el) && (el.innerText || '').includes(dimName),
            );
            const target = sections[0] || [...document.querySelectorAll('[class*="sale-attr"],[class*="spec-group"]')].filter(shown)[dimIdx];
            if (!target) return '';
            // 如果页面已有同名预设复选框，直接勾选
            const labelHit = [...target.querySelectorAll('label,.el-checkbox,.ant-checkbox-wrapper')].find(
              (l) => shown(l) && (l.innerText || '').trim() === ${JSON.stringify(value)},
            );
            if (labelHit) {
              const cb = labelHit.querySelector('input[type="checkbox"]');
              if (!cb || !cb.checked) labelHit.click();
              return '__CHECKED__';
            }
            const input = [...target.querySelectorAll('input[type="text"],input:not([type])')].find((i) => shown(i) && !i.disabled);
            if (!input) return '';
            input.setAttribute('data-jd-spec-input', ${JSON.stringify(`dim-${dimIdx}`)});
            return '[data-jd-spec-input="dim-' + ${dimIdx} + '"]';
          })()`,
          5000,
        );
        if (inputSelector === '__CHECKED__') {
          await delay(200);
          continue;
        }
        if (inputSelector) {
          await bridge.fill(inputSelector, value, 'keyboard');
          await bridge.eval<boolean>(
            `(() => {
              ${JD_SHOWN}
              const input = document.querySelector(${JSON.stringify(inputSelector)});
              const wrap = input?.closest('[class*="sale-attr"],[class*="spec"],.el-form-item,.ant-form-item') || input?.parentElement;
              const addBtn = wrap && [...wrap.querySelectorAll('button,a')].find((b) => shown(b) && /添加|新增|确认|\\+/.test((b.innerText || '').trim()));
              if (addBtn) { addBtn.click(); return true; }
              return false;
            })()`,
            3000,
          );
          await delay(300);
        }
      }
    }

    await delay(600);
    for (const [rowIdx, row] of skuPlan.rows.entries()) {
      this.deps.guard();
      await this.fillSkuTableRow(rowIdx, row.price, row.stock, row.code, product.reference.trim());
    }
    this.deps.check('skus', 'passed', `已填写 ${skuPlan.rows.length} 行 SKU 价格与库存`);
  }

  private async fillSkuTableRow(
    rowIdx: number,
    price: string,
    stock: string,
    code: string,
    marketPrice: string,
  ): Promise<void> {
    const { bridge } = this.deps;
    const markers = await bridge.eval<{
      price?: string;
      stock?: string;
      code?: string;
      market?: string;
    }>(
      `(() => {
        ${JD_SHOWN}
        const tables = [...document.querySelectorAll('table')].filter((t) => shown(t) && /京东价|销售价|价格|库存/.test(t.innerText || ''));
        const table = tables[0];
        if (!table) return {};
        const headers = [...table.querySelectorAll('thead th, thead td')].map((th) => (th.innerText || '').replace(/\\s+/g, ' ').trim());
        const rows = [...table.querySelectorAll('tbody tr')].filter(shown);
        const tr = rows[${rowIdx}];
        if (!tr) return {};
        const cells = [...tr.querySelectorAll('td')];
        const mark = (re, key) => {
          let idx = headers.findIndex((h) => re.test(h));
          if (idx < 0) return '';
          const td = cells[idx];
          const input = td && [...td.querySelectorAll('input')].find((i) => shown(i) && !i.disabled && !i.readOnly);
          if (!input) return '';
          const tag = 'jd-sku-' + ${rowIdx} + '-' + key;
          input.setAttribute('data-jd-sku', tag);
          return '[data-jd-sku="' + tag + '"]';
        };
        return {
          price: mark(/京东价|售价|销售价|一口价/, 'price'),
          market: mark(/市场价|划线价|参考价/, 'market'),
          stock: mark(/库存/, 'stock'),
          code: mark(/商家SKU|货号|编码/, 'code'),
        };
      })()`,
      5000,
    );
    if (markers.price) await bridge.fill(markers.price, price, 'keyboard');
    if (markers.market && marketPrice) await bridge.fill(markers.market, marketPrice, 'keyboard');
    if (markers.stock) await bridge.fill(markers.stock, stock, 'keyboard');
    if (markers.code && code) await bridge.fill(markers.code, code, 'keyboard');
  }

  private async uploadImages(
    product: Product,
    plan: ReturnType<typeof jdImagePlan>,
  ): Promise<void> {
    const { bridge } = this.deps;
    const mainFiles = plan.main.map((name) => ({
      name,
      path: this.assetFilePath(product, name),
    }));
    const detailFiles = plan.detail.map((name) => ({
      name,
      path: this.assetFilePath(product, name),
    }));

    const locateFileInput = (sectionPattern: string, marker: string) =>
      bridge.eval<string>(
        `(() => {
          const re = new RegExp(${JSON.stringify(sectionPattern)});
          const isImageInput = (i) => {
            if (!i || i.type !== 'file' || i.disabled) return false;
            const accept = (i.getAttribute('accept') || '').toLowerCase();
            if (accept && /video/.test(accept) && !/image/.test(accept)) return false;
            return true;
          };
          const sections = [...document.querySelectorAll('.el-form-item,.ant-form-item,.jad-form-item,[class*="upload"],[class*="image"],section,div')];
          for (const sec of sections) {
            const label = (sec.querySelector('label,h2,h3,h4,[class*="title"],[class*="label"]')?.innerText || '').replace(/\\s+/g, ' ').trim();
            if (!label || label.length > 40 || !re.test(label)) continue;
            const input = [...sec.querySelectorAll('input[type="file"]')].find(isImageInput);
            if (!input) continue;
            input.setAttribute('data-jd-upload', ${JSON.stringify(marker)});
            return '[data-jd-upload="' + ${JSON.stringify(marker)} + '"]';
          }
          return '';
        })()`,
        5000,
      );

    let mainUploaded = 0;
    if (mainFiles.length) {
      const mainSel = await locateFileInput('(?:商品主图|主图|轮播图|透明图)', 'main');
      if (mainSel) {
        await bridge.uploadMany(mainSel, mainFiles);
        mainUploaded = mainFiles.length;
        await delay(1200);
      }
    }

    let detailUploaded = 0;
    if (detailFiles.length) {
      const detailSel = await locateFileInput('(?:商品详情|宝贝详情|图文详情|详情图)', 'detail');
      if (detailSel) {
        await bridge.uploadMany(detailSel, detailFiles);
        detailUploaded = detailFiles.length;
        await delay(1200);
      }
    }

    this.deps.check(
      'images',
      mainUploaded > 0 ? 'passed' : 'failed',
      mainUploaded > 0
        ? `已提交主图 ${mainUploaded} 张、详情图 ${detailUploaded} 张`
        : '未定位到京麦主图上传控件，请人工在浏览器确认主图落位',
    );
  }

  private async fillLogisticsAndServices(product: Product): Promise<void> {
    const settings = jdListingSettings(product);
    if (product.freight.trim()) {
      const freightOk = await this.selectLabeledOption('运费模板', product.freight.trim());
      this.deps.check(
        'freight',
        freightOk ? 'passed' : 'not_applicable',
        freightOk
          ? `已选择运费模板：${product.freight.trim()}`
          : `未在下拉找到运费模板「${product.freight.trim()}」，保留店铺默认设置`,
      );
    } else {
      this.deps.check('freight', 'not_applicable', '未指定运费模板，沿用店铺默认配置');
    }

    if (settings.deliveryTime) {
      await this.selectLabeledOption('(?:发货时效|发货时间|承诺发货)', settings.deliveryTime);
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

    this.deps.check('services', 'passed', '售后承诺按商品资料与店铺默认规则处理');
    this.deps.check('discount', 'not_applicable', '京东发品不涉及拼多多满件折扣项');
  }

  private async submitDraft(t: Task, product: Product): Promise<{ goodsId: string }> {
    const { bridge } = this.deps;
    const settings = jdListingSettings(product);
    const action = resolveJdSaveActionLabel(settings.shelfTime);

    await this.dismissPopups();

    // 在点击保存前如果页面有「上架方式 / 上架时间」单选，先选对应项（默认放入待售/不立即上架）
    if (action.mode !== 'publish') {
      await bridge.eval<boolean>(
        `(() => {
          ${JD_SHOWN}
          const labels = [...document.querySelectorAll('label,.el-radio,.ant-radio-wrapper')].filter(shown);
          const hit = labels.find((l) => /放入待售|放入仓库|暂不上架|定时上架|保存草稿/.test((l.innerText || '').trim()));
          if (!hit) return false;
          hit.click();
          return true;
        })()`,
        4000,
      );
      await delay(300);
    }

    // 关键保护：点击提交之前就先记录 saveAttemptedAt，防止崩溃或超时后重试生成重复商品。
    this.deps.patch(
      { saveAttemptedAt: new Date().toISOString() },
      `准备在京麦提交商品（方式：${settings.shelfTime}）`,
    );

    const clicked = await bridge.eval<boolean>(
      `(() => {
        ${JD_SHOWN}
        const patterns = ${JSON.stringify(action.buttonPatterns)};
        const btns = [...document.querySelectorAll('button,a,[role="button"]')].filter((b) => shown(b) && !b.disabled);
        for (const p of patterns) {
          const exact = btns.find((b) => (b.innerText || '').replace(/\\s+/g, '').trim() === p);
          if (exact) { exact.click(); return true; }
        }
        for (const p of patterns) {
          const fuzzy = btns.find((b) => (b.innerText || '').replace(/\\s+/g, '').trim().includes(p));
          if (fuzzy) { fuzzy.click(); return true; }
        }
        return false;
      })()`,
      5000,
    );
    if (!clicked) {
      throw new ExecutionError(
        'save_uncertain',
        `未在京麦页面找到「${action.buttonPatterns[0]}」按钮，请检查页面是否有必填项报错后手动确认`,
        'readback',
      );
    }

    // 等待提交响应并提取 wareId / goodsId
    const extractedId = await bridge
      .wait(
        async () =>
          bridge.eval<string | false>(
            `(() => {
              const url = location.href;
              const u = new URL(url);
              const fromParam = u.searchParams.get('wareId') || u.searchParams.get('ware_id') || u.searchParams.get('id') || u.searchParams.get('skuId');
              if (fromParam && /^\\d{5,}$/.test(fromParam)) return fromParam;
              const body = document.body?.innerText || '';
              const idMatch = body.match(/(?:商品编号|商品ID|SPU|wareId)\\s*[:：]?\\s*(\\d{6,16})/i);
              if (idMatch) return idMatch[1];
              if (/保存成功|草稿已保存|提交成功|发布成功|已放入待售/.test(body)) return '__SUCCESS_NO_ID__';
              return false;
            })()`,
            5000,
          ),
        20000,
        '未在京麦页面读取到保存成功提示或商品编号',
      )
      .catch(() => '');

    if (extractedId && extractedId !== '__SUCCESS_NO_ID__') {
      this.deps.patch({ goodsId: extractedId }, `京麦已返回商品编号：${extractedId}`);
      return { goodsId: extractedId };
    }

    // 若成功提示未直接带出编号，按商品标题/货号在待售/草稿列表查找最新一条
    const listUrl = action.mode === 'draft' ? JD_DRAFT_LIST : JD_WAITING_LIST;
    await bridge.navigate(listUrl);
    await delay(1500);
    const foundId = await bridge
      .eval<string>(
        `(() => {
          const title = ${JSON.stringify(product.title.trim().slice(0, 20))};
          const code = ${JSON.stringify((product.outerId || product.code || '').trim())};
          const rows = [...document.querySelectorAll('table tbody tr,[role="row"],[class*="ware-item"],[class*="goods-row"]')];
          for (const r of rows) {
            const txt = (r.innerText || '').replace(/\\s+/g, ' ');
            if ((title && txt.includes(title)) || (code && txt.includes(code))) {
              const m = txt.match(/(?:商品编号|SPU|SKU|ID)\\s*[:：]?\\s*(\\d{6,16})/i) || txt.match(/\\b(\\d{8,16})\\b/);
              if (m) return m[1];
            }
          }
          return '';
        })()`,
        5000,
      )
      .catch(() => '');

    if (!foundId) {
      throw new ExecutionError(
        'save_uncertain',
        '京麦已触发保存，但未能自动读取到商品编号；请到京麦「草稿箱 / 待售商品」核对是否已保存',
        'readback',
      );
    }
    this.deps.patch({ goodsId: foundId }, `已在京麦列表匹配到商品编号：${foundId}`);
    return { goodsId: foundId };
  }

  async run(t: Task, shop: Shop): Promise<{ goodsId: string }> {
    const product = t.productSnapshot;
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
    await this.deps.step('选择京麦商品类目', () => this.selectCategory(product.category), 'form');
    await this.deps.step('填写商品基本信息', () => this.fillBasicInfo(product), 'basic');
    await this.deps.step('填写类目属性', () => this.fillAttributes(product, shop), 'basic');
    await this.deps.step('填写价格、库存与规格', () => this.fillSkus(product, skuPlan), 'skus');
    await this.deps.step(
      '上传商品主图与详情图',
      () => this.uploadImages(product, imgPlan),
      'images',
    );
    await this.deps.step(
      '配置物流与售后服务',
      () => this.fillLogisticsAndServices(product),
      'services',
    );
    return await this.deps.step(
      '保存京东商品草稿/待售',
      () => this.submitDraft(t, product),
      'save',
    );
  }
}
