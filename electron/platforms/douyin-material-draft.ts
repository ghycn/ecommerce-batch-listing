import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import type { Product, Shop, Task } from '../../src/types';
import type { BrowserBridge } from '../browser-bridge';
import { ExecutionError, type ExecutionContext } from '../execution';
import type { DySchema } from './douyin-api-draft';
import { SITE_HELPERS } from './douyin-site-save';

import type { DouyinMaterialPlan as MaterialPlan, DouyinProps as Props } from '../../src/types';
function invalid(message: string): never {
  throw new ExecutionError('invalid_product', message, 'edit_product');
}

// 接口首屏只给部分品牌。使用当前类目表单实际选中的完整品牌及其业务编号，不能猜编号。
export function buildMaterialProps(
  schema: DySchema,
  brand: string,
  attributes: Record<string, string>,
  current: Props,
): Props {
  const props: Props = {};
  const fields = schema.model.category_properties?.items || [];
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, '');
  if (brand && !fields.some((f) => /品牌/.test(String(f.property_name || f.label))))
    invalid('当前类目无法确认品牌');
  for (const f of fields) {
    const key = String(f.property_id || f.id || '');
    const label = String(f.property_name || f.label || '');
    if (!key || !label || f.hidden === true) continue;
    if (/品牌/.test(label)) {
      if (!brand && !f.required) continue;
      const selected = current[key] || [];
      const hit = selected[0];
      if (
        !brand ||
        selected.length !== 1 ||
        !/^[1-9]\d*$/.test(String(hit?.value_id || '')) ||
        ![norm(hit.value_name), ...norm(hit.value_name).split('/')].includes(norm(brand))
      )
        invalid('未能在当前抖店表单确认品牌「' + brand + '」，请核对品牌与授权');
      props[key] = [{ value_id: String(hit.value_id), value_name: hit.value_name }];
      continue;
    }
    const value = attributes[label]?.trim();
    if (!value) {
      if (f.required) invalid('请在商品资料中填写抖店必填属性「' + label + '」');
      continue;
    }
    const options = (f.options || []) as Array<Record<string, unknown>>;
    const matching = options.filter(
      (o) => String(o.value_name || o.label || o.name || '') === value,
    );
    const chosen = matching[0];
    const id = String(chosen?.value_id ?? chosen?.value ?? '');
    if (matching.length !== 1 || !id)
      invalid('无法唯一确认抖店属性「' + label + '」的选项「' + value + '」');
    props[key] = [{ value_name: value, value_id: id }];
  }
  return props;
}

export type FormValues = {
  product_id?: string;
  is_edit?: boolean;
  title: string;
  goods_category: { category_leaf_id: string | number };
  category_properties: Props;
  freight_id: string;
  start_sale_type: string;
  pic: { url: string }[];
  description: string;
  spec_detail: { name: string; spec_values: { name: string; id: string; img_url: string }[] }[];
  sku_detail: {
    spec_detail_ids: string[];
    price: string;
    code?: string;
    stock_info: { stock_num: number };
  }[];
};
// 此函数同时用于页面最后一次检查和已保存资料的独立读回，须保持可独立执行。
export function verifyMaterialForm(v: FormValues, p: MaterialPlan): string {
  if (v.title !== p.title || String(v.goods_category?.category_leaf_id) !== p.leaf)
    return '标题或类目不匹配';
  if (String(v.start_sale_type) !== '1') return '商品状态未设为下架';
  if (String(v.freight_id) !== p.freight) return '运费模板不一致';
  for (const [id, options] of Object.entries(p.props)) {
    const got = v.category_properties?.[id];
    if (
      got?.length !== options.length ||
      options.some(
        (o) =>
          !got.some(
            (g) => g.value_name === o.value_name && String(g.value_id) === String(o.value_id),
          ),
      )
    )
      return '已选品牌或类目属性不一致';
  }
  const same = (url: string, key: string) =>
    !!key &&
    /^https:\/\/p\d+-aio\.ecombdimg\.com\/obj\/ecom-shop-material\//.test(url || '') &&
    url.split('?')[0].includes('_m_' + key + '_');
  if (v.pic?.length !== p.main.length || p.main.some((key, i) => !same(v.pic[i]?.url, key)))
    return '主图数量或顺序不一致';
  const detail = Array.from(
    (v.description || '').matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi),
    (m) => m[1],
  );
  if (detail.length !== p.detail.length || p.detail.some((key, i) => !same(detail[i], key)))
    return '详情图数量或顺序不一致';
  const dims = (v.spec_detail || []).filter((d) => d.name === p.dimension);
  const opts = dims[0]?.spec_values;
  if (dims.length !== 1 || opts?.length !== p.skus.length || v.sku_detail?.length !== p.skus.length)
    return '规格数量不一致';
  for (const sku of p.skus) {
    const matches = opts.filter((o) => o.name === sku.name);
    const opt = matches[0];
    if (matches.length !== 1 || !opt.id || !same(opt.img_url, sku.image))
      return sku.name + ' 规格图片不匹配';
    const rows = v.sku_detail.filter(
      (r) => r.spec_detail_ids?.length === 1 && String(r.spec_detail_ids[0]) === String(opt.id),
    );
    const row = rows[0];
    if (
      rows.length !== 1 ||
      Number(row.price) !== Number(sku.price) ||
      row.stock_info?.stock_num == null ||
      Number(row.stock_info.stock_num) !== sku.stock ||
      (sku.code && row.code !== sku.code)
    )
      return sku.name + ' 价格、库存或编码不匹配';
  }
  return '';
}

export function materialAction(
  ps: { shopId: string },
  v: FormValues,
  p: MaterialPlan,
  click: boolean,
  verify: typeof verifyMaterialForm,
) {
  if (
    location.origin !== 'https://fxg.jinritemai.com' ||
    location.pathname !== '/ffa/g/create' ||
    /(?:^|[?&])(?:product_id|id|draft_id|productId)=/i.test(location.search) ||
    v.product_id ||
    v.is_edit ||
    !p.shopId ||
    String(ps?.shopId) !== p.shopId
  )
    return '店铺身份或新建页已变化';
  const mismatch = verify(v, p);
  if (mismatch) return mismatch;
  const buttons = Array.from(document.querySelectorAll('button')).filter(
    (b) =>
      b.getClientRects().length &&
      getComputedStyle(b).visibility === 'visible' &&
      b.innerText.trim() === '保存草稿',
  );
  const b = buttons[0];
  const doc = document as Document & { __goodsDyDraftAttempt?: boolean };
  if (
    buttons.length !== 1 ||
    b.type !== 'button' ||
    b.disabled ||
    b.closest('a,[aria-disabled=true],[role=dialog]') ||
    doc.__goodsDyDraftAttempt
  )
    return '未找到唯一可用的保存草稿按钮或已经尝试保存';
  if (click) {
    doc.__goodsDyDraftAttempt = true;
    b.click();
  }
  return '';
}

type Flow = {
  bridge: BrowserBridge;
  directory: string;
  task: Task;
  shop: Shop;
  schema: DySchema;
  leaf: string;
  attributes: Record<string, string>;
  context: ExecutionContext;
  checkIdentity: () => Promise<void>;
  freightId?: string;
};

const mainInput = '[class*="styles_mainImg"] input[type=file][accept="image/*"]';
const detailInput = '[class*="styles_materialFormItem"] input[type=file][accept=".png,.jpg,.jpeg"]';
const titleInput = 'input[placeholder*="个字符"]';
const newPage = 'https://fxg.jinritemai.com/ffa/g/create';
const valuesScript = `const ps=__findStore()?.publishStore,ch=ps?.schemaForm?.children;
 const get=k=>__val(ch?.[k]?.value);
 const values=()=>Object.fromEntries(['product_id','is_edit','title','goods_category','category_properties','start_sale_type','freight_id','pic','description','spec_detail','sku_detail'].map(k=>[k,get(k)]));`;
function page<T>(bridge: BrowserBridge, script: string) {
  return bridge.eval<T>(
    '(()=>{' + SITE_HELPERS + ';' + valuesScript + ';' + script + '})()',
    45000,
  );
}
function script<T extends (...args: any[]) => unknown>(fn: T, ...args: Parameters<T>) {
  return '(' + fn.toString() + ')(' + args.map((a) => JSON.stringify(a)).join(',') + ')';
}

// 使用带正确扩展名、按顺序编号的副本。MD5 是此站图床文件名中的素材标识；本地文件完整性仍核对 SHA-256。
async function prepareFiles(p: Product, directory: string, temp: string) {
  const images = new Map<string, { path: string; name: string; key: string }>();
  const refs = [...p.main, ...p.detail, ...p.skus.map((s) => s.image || '')];
  for (const ref of new Set(refs)) {
    const asset = p.images[ref];
    if (!asset || !/^[0-9a-f]{64}$/.test(asset.id)) invalid('抖店素材缺失：' + ref);
    const raw = await fs.readFile(path.join(directory, 'assets', asset.id));
    if (createHash('sha256').update(raw).digest('hex') !== asset.id)
      invalid('抖店本地图片已变化：' + ref);
    const key = createHash('md5').update(raw).digest('hex');
    const name =
      String(images.size + 1).padStart(3, '0') +
      '-' +
      key +
      '.' +
      (asset.format === 'png' ? 'png' : 'jpg');
    const file = path.join(temp, name);
    await fs.writeFile(file, raw, { mode: 0o600 });
    images.set(ref, { key, path: file, name });
  }
  return (refs: string[]) => refs.map((n) => images.get(n)!);
}

// 每次点击只限当前材料步骤的“继续生成”。最终动作另行核对。
function advanceMaterials(title: string, count: number) {
  const next = [
    ...document.querySelectorAll<HTMLButtonElement>(
      'button[data-e2e-dom-observer="next_step_button"]',
    ),
  ].filter(
    (b) => b.getClientRects().length && !b.disabled && b.innerText.trim() === '确认信息，继续生成',
  );
  const matches = [
    ...document.querySelectorAll<HTMLInputElement>('input[placeholder*="个字符"]'),
  ].filter((e) => e.value === title);
  if (
    next.length !== 1 ||
    matches.length !== 1 ||
    document.querySelectorAll('[class*=styles_materialFormItem] [class*=materialImagePreview] img')
      .length !== count
  )
    return false;
  next[0].click();
  return true;
}

function addDimension() {
  const add = [...document.querySelectorAll('button')].filter(
    (b) =>
      b.getClientRects().length &&
      !b.disabled &&
      /^添加规格类型[（(]0\/\d+[）)]$/.test(b.innerText.trim()),
  );
  if (add.length !== 1) return false;
  add[0].scrollIntoView({ block: 'center' });
  add[0].click();
  return true;
}
function enterValue(el: HTMLInputElement, value: string) {
  el.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}
function markSpecImage(dimension: string, name: string) {
  const fields = [...document.querySelectorAll('input')].filter(
    (el) =>
      el.getClientRects().length && el.placeholder === '请输入' + dimension && el.value === name,
  );
  if (fields.length !== 1) return false;
  const files = fields[0]
    .closest('[class*="style_skuValue__"]')
    ?.querySelectorAll('input[type=file][accept="image/*"]:not(:disabled)');
  if (files?.length !== 1) return false;
  for (const prev of document.querySelectorAll('[data-goods-dy-spec]'))
    prev.removeAttribute('data-goods-dy-spec');
  files[0].setAttribute('data-goods-dy-spec', '1');
  return true;
}
function markCell(name: string, placeholder: string) {
  const rows = [...document.querySelectorAll('tr')].filter(
    (r) =>
      r.getClientRects().length &&
      r.innerText.split('\n').some((s) => s.trim() === name) &&
      r.querySelector('input[placeholder="请输入库存"]'),
  );
  if (rows.length !== 1) return false;
  const inputs = [...rows[0].querySelectorAll('input')].filter(
    (i) => i.getClientRects().length && !i.disabled && !i.readOnly && i.placeholder === placeholder,
  );
  if (inputs.length !== 1) return false;
  for (const prev of document.querySelectorAll('[data-goods-dy-cell]'))
    prev.removeAttribute('data-goods-dy-cell');
  inputs[0].setAttribute('data-goods-dy-cell', '1');
  return true;
}

async function fillSpecTable(
  bridge: BrowserBridge,
  plan: MaterialPlan,
  files: { name: string; path: string }[],
  ctx: ExecutionContext,
) {
  const name = JSON.stringify(plan.dimension);
  const wait = (body: string, hint: string) =>
    bridge.wait(() => page<boolean>(bridge, body), 6500, hint);
  const dimension = "(get('spec_detail')||[]).find(d=>d.name===" + name + ')';
  const fields =
    "Array.from(document.querySelectorAll('input')).filter(i=>i.getClientRects().length&&i.placeholder==='请输入'+" +
    name +
    '&&!i.disabled&&!i.readOnly)';
  if (!(await page(bridge, `return !!(${dimension})`))) {
    if (!(await bridge.eval(script(addDimension))))
      invalid('抖店已预填其他规格或无法添加规格，请核对');
    await wait(
      `const i=document.querySelector('[attr-field-id="spec_detail_0_name"] input[role=combobox]');
   const el=i?.closest('.ecom-g-select-selector');if(!el)return false;
   if(i.getAttribute('aria-expanded')!=='true')el.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));
   i.focus();return true;`,
      '未找到规格类型入口',
    );
    const menu = "document.querySelector('.auto-dropdown-id-spec_detail_0_name')";
    const mode = await bridge.wait(
      () =>
        page<string>(
          bridge,
          `const dd=${menu};if(!dd)return '';
     const hits=[...dd.querySelectorAll('.ecom-g-select-item-option')].filter(o=>o.getClientRects().length&&o.innerText.trim()===${name});
     if(hits.length===1){hits[0].click();return 'existing'}
     const add=[...dd.querySelectorAll('a')].filter(a=>a.getClientRects().length&&a.innerText.trim()==='创建类型');
     if(hits.length||add.length!==1)return '';add[0].click();return 'create'`,
        ),
      5000,
      '规格类型不明确',
    );
    if (mode === 'create') {
      await wait(
        `const i=${menu}?.querySelector('input[placeholder="请输入规格类型"]');if(!i)return false;(${enterValue.toString()})(i,${name});return true`,
        '缺少自定义规格类型输入框',
      );
      await wait(
        `const dd=${menu},b=dd?.querySelector('span[data-kora="确认"]');if(!b||dd.querySelector('input')?.value!==${name})return false;b.click();return true`,
        '未确认规格类型',
      );
    }
  }
  await wait(`return !!(${dimension})&&${fields}.length>0`, '抖店未接收规格类型');
  for (const [i, sku] of plan.skus.entries()) {
    ctx.guard();
    const val = JSON.stringify(sku.name);
    await wait(
      `const inputs=${fields};if(inputs.some(i=>i.value===${val}))return true;
     const blank=inputs.filter(i=>!i.value);if(blank.length!==1)return false;(${enterValue.toString()})(blank[0],${val});return true`,
      '无法输入规格 ' + sku.name,
    );
    await wait(
      `const row=${fields}.find(i=>i.value===${val});if(!row)return false;row.blur();
     return (${dimension})?.spec_values?.some(s=>s.name===${val})`,
      '规格未写入 ' + sku.name,
    );
    await wait(
      'return ' + script(markSpecImage, plan.dimension, sku.name),
      '未定位到规格图 ' + sku.name,
    );
    await bridge.uploadMany('[data-goods-dy-spec="1"]', [files[i]]);
    await bridge.wait(
      () =>
        page<boolean>(
          bridge,
          `return (${dimension})?.spec_values?.find(s=>s.name===${val})?.img_url?.includes(${JSON.stringify(sku.image)})`,
        ),
      25000,
      '规格图未匹配 ' + sku.name,
    );
  }
  for (const sku of plan.skus) {
    for (const [hint, value] of [
      ['请输入', sku.price],
      ['请输入库存', String(sku.stock)],
      ['请输入erp编码', sku.code],
    ]) {
      if (!value) continue;
      ctx.guard();
      await wait('return ' + script(markCell, sku.name, hint), '未定位到价格库存行 ' + sku.name);
      await bridge.fill('[data-goods-dy-cell="1"]', value, 'keyboard');
    }
  }
}

function pageMatches() {
  return (
    location.origin === 'https://fxg.jinritemai.com' &&
    location.pathname === '/ffa/g/create' &&
    !/(?:^|[?&])(?:product_id|id|draft_id|productId)=/i.test(location.search)
  );
}

/** 抖店“商品材料”入口。只使用新建页和明确的保存草稿按钮，保存意图落盘后不再点击第二遍。 */
export async function runMaterialDraft(opts: Flow): Promise<string | undefined> {
  const { bridge, task, shop, context: ctx, checkIdentity } = opts;
  const p = task.productSnapshot;
  if (
    !task.webDraftOnly ||
    task.webWarehouseOnly ||
    task.platform !== 'douyin' ||
    task.shopId !== shop.id ||
    shop.platform !== 'douyin' ||
    !shop.douyinShopId ||
    task.goodsId ||
    task.apiDraft?.productId ||
    task.saveAttemptedAt
  )
    throw new ExecutionError(
      'save_uncertain',
      '抖店任务状态或店铺身份不符，禁止重复建稿',
      'readback',
    );
  const dim = p.skus[0]?.options?.[0]?.name?.trim();
  if (!dim || p.skus.some((s) => s.options?.length !== 1 || s.options[0].name !== dim || !s.image))
    invalid('该抖店类目需一组规格和逐款规格图');
  const shopId = String(shop.douyinShopId);
  const formOK = `(${pageMatches.toString()})()&&String(ps?.shopId)===${JSON.stringify(shopId)}&&!get('product_id')&&!get('is_edit')`;
  await checkIdentity();
  await bridge.navigate(newPage);
  const kind = await bridge.wait(
    () =>
      bridge.eval<string>(`(()=>{
   const buttons=[...document.querySelectorAll('button')].filter(b=>b.getClientRects().length);
   if(buttons.some(b=>b.innerText.trim()==='确认信息，继续生成'))return 'materials';
   if(buttons.some(b=>b.innerText.trim()==='下一步'))return 'classic';
   return '';
 })()`),
    25000,
    '抖店商品创建入口未就绪',
  );
  if (kind === 'classic') return undefined;
  if (
    !(await page(
      bridge,
      `return ${formOK} && !get('title') && !get('pic')?.length && ${JSON.stringify([mainInput, detailInput, titleInput])}.every(sel=>document.querySelectorAll(sel).length===1)`,
    ))
  )
    throw new ExecutionError(
      'form_changed',
      '无法确认抖店空白商品材料表单，已停止',
      'inspect_form',
    );
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'goods-dy-'));
  try {
    const files = await prepareFiles(p, opts.directory, temp);
    const specs = files(p.skus.map((s) => s.image!));
    const plan: MaterialPlan = {
      shopId,
      title: p.title.trim(),
      leaf: opts.leaf,
      freight: opts.freightId ?? '',
      dimension: dim,
      props: {},
      main: files(p.main).map((x) => x.key),
      detail: files(p.detail).map((x) => x.key),
      skus: p.skus.map((s, i) => ({
        name: s.options![0].value,
        price: s.single,
        stock: Number(s.stock),
        code: s.code || '',
        image: specs[i].key,
      })),
    };
    if (
      !plan.title ||
      !plan.skus.length ||
      new Set(plan.skus.map((x) => x.name)).size !== plan.skus.length ||
      plan.skus.some(
        (x) => !x.name || !(Number(x.price) > 0) || !Number.isInteger(x.stock) || x.stock < 0,
      )
    )
      invalid('规格、价格或库存不完整');
    await ctx.step(
      '批量上传主图和详情图',
      async () => {
        await bridge.fill(titleInput, plan.title, 'keyboard');
        await bridge.uploadMany(mainInput, files(p.main));
        await bridge.uploadMany(detailInput, files(p.detail));
        await bridge.wait(
          () =>
            page<boolean>(
              bridge,
              `
       if(!(${formOK})||String(get('goods_category')?.category_leaf_id)!==${JSON.stringify(plan.leaf)}||
         get('title')!==${JSON.stringify(plan.title)}||get('pic')?.length!==${plan.main.length})return false;
       return ${script(advanceMaterials, plan.title, p.detail.length)}`,
            ),
          90000,
          '抖店未确认目标类目或图片尚未上传完成',
        );
      },
      'images',
    );
    await ctx.step(
      '等待抖店识别并核对品牌和属性',
      async () => {
        const state = await bridge.wait(
          () =>
            page<{ props: Props; freight: string }>(
              bridge,
              `
       if(!(${formOK})||String(get('goods_category')?.category_leaf_id)!==${JSON.stringify(plan.leaf)} ||
         !document.querySelector('input[placeholder="请输入库存"]') ||
         document.body.innerText.includes('继续解析你上传的材料') || !__btnText('保存草稿'))return false;
       return {props:get('category_properties')||{},freight:String(get('freight_id')??'')}`,
            ),
          65000,
          '抖店未完成材料识别或类目不符',
        );
        plan.props = buildMaterialProps(opts.schema, p.brand, opts.attributes, state.props);
        plan.freight = opts.freightId ?? state.freight;
        if (!/^\d+$/.test(plan.freight)) invalid('未确认抖店运费模板');
        const wrote = await page(
          bridge,
          `
       if(!(${formOK}))return false;
       const down=[...document.querySelectorAll('label.ecom-g-radio-wrapper')].filter(e=>e.getClientRects().length&&e.innerText.trim()==='下架'&&e.querySelector('input[type=radio]')?.value==='1');
       if(down.length!==1||down[0].querySelector('input').disabled)return false;
       if(!down[0].querySelector('input').checked)down[0].click();
       ch.category_properties.setValue(${JSON.stringify(plan.props)});
       if(String(get('freight_id'))!==${JSON.stringify(plan.freight)})ch.freight_id.setValue(${JSON.stringify(plan.freight)});
       return true;`,
        );
        if (!wrote) invalid('无法确认抖店“下架”选项，未保存');
      },
      'basic',
    );
    await ctx.step('填写规格图、价格和库存', () => fillSpecTable(bridge, plan, specs, ctx), 'skus');
    const action = (click: boolean) =>
      page<string>(
        bridge,
        `return (${materialAction.toString()})(ps,values(),${JSON.stringify(plan)},${click},${verifyMaterialForm.toString()})`,
      );
    await ctx.step(
      '核对主图、详情图顺序与规格行',
      async () => {
        await checkIdentity();
        const error = await action(false);
        if (error) throw new ExecutionError('form_changed', error, 'inspect_form');
        const media = await page<string[][]>(
          bridge,
          `return [get('pic').map(x=>x.url),
          [...get('description').matchAll(/<img\\b[^>]*?src=["']([^"']+)["']/gi)].map(x=>x[1])]`,
        );
        const uploads: NonNullable<NonNullable<Task['apiDraft']>['uploads']> = {};
        for (const [k, refs] of [p.main, p.detail].entries())
          refs.forEach((ref, i) => {
            const a = p.images[ref];
            uploads[ref] = { url: media[k][i].split('?')[0], width: a.width, height: a.height };
          });
        ctx.patch({
          apiDraft: {
            ...task.apiDraft,
            categoryId: Number(opts.leaf),
            uploads,
            douyinMaterial: plan,
          },
        });
      },
      'pre_save',
    );
    return await ctx.step(
      '抖店保存草稿',
      async () => {
        ctx.guard();
        ctx.patch({ saveAttemptedAt: new Date().toISOString() });
        const error = await action(true);
        if (error) throw new ExecutionError('save_uncertain', error, 'readback');
        return bridge.wait(
          () =>
            page<string>(
              bridge,
              `
        const id=String(get('product_id')||'');
        const ok=[...document.querySelectorAll('[role=dialog],.ecom-g-modal')].some(e=>e.getClientRects().length&&e.innerText.includes('保存成功')&&e.innerText.includes('草稿箱'));
        return ok && /^\\d{15,20}$/.test(id)&&String(ps?.shopId)===${JSON.stringify(shopId)}?id:'';`,
            ),
          60000,
          '未能确认草稿编号，请检查抖店草稿箱，不会重复保存',
        );
      },
      'save',
    );
  } finally {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}
