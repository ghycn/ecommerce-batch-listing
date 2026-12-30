import type { Asset, ImageTarget, Product, Shop, Sku } from './types';
import { autoCategory } from './category-match';
import { RIM_OPTIONS } from './pdd-rim';
import type { PlatformId } from './platforms';
export const uid = () => crypto.randomUUID();
/** 淘宝模板的 templateFormat 标记；导入器与校验都按它分支。 */
export const TAOBAO_TEMPLATE_FORMAT = '淘宝运营模板 v4';
export const isTaobaoProduct = (p: Product) => p.templateFormat === TAOBAO_TEMPLATE_FORMAT;
export const DOUYIN_TEMPLATE_FORMAT = '抖店运营模板 v3';
export const JD_TEMPLATE_FORMAT = '京东运营模板 v1';
// 旧采集记录可能只有来源。运营明确切换过平台后以当前模板为准。
const useCollectedPlatform = (p: Product) =>
  !isStructuredProduct(p) && p.templateFormat !== 'jd-v1';
export const isDouyinProduct = (p: Product) =>
  p.templateFormat === DOUYIN_TEMPLATE_FORMAT ||
  (useCollectedPlatform(p) && p.source?.startsWith('抖店采集：'));
export const isJdProduct = (p: Product) =>
  p.templateFormat === JD_TEMPLATE_FORMAT ||
  p.templateFormat === 'jd-v1' ||
  (useCollectedPlatform(p) && p.source?.startsWith('京东采集：'));

export const DOUYIN_SALE_FIELDS = {
  发货模式: 'presell_type',
  发货时效: 'delivery_delay_day',
  库存计数: 'reduce_type',
  限购数量: 'max_buy_num',
  上架状态: 'start_sale_type',
  开启参考价: 'reference_price_enable',
} as const;

export function douyinInstallation(p?: Product) {
  if (!p?.install) return p?.services?.storeInstallation;
  const template = p.install.template.trim();
  return /^\d{6,}$/.test(template) ? { templateId: template } : { templateName: template };
}

export const PRODUCT_IMAGE_SLOTS = ['main', 'detail', 'threeToFour', 'whiteBg', 'usp'] as const;
export const LOCAL_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const MAIN_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
export const imageSizeText = (bytes: number) =>
  Number.isFinite(bytes) && bytes >= 0 ? `${(bytes / 1024 / 1024).toFixed(2)} MB` : '大小未读取';
export function imageProblems(a: Asset, kind: string, taobao = false): string[] {
  const out: string[] = [];
  if (!Number.isSafeInteger(a.bytes) || a.bytes <= 0)
    out.push(`${a.name}：无法确认图片大小，请重新添加`);
  else if (a.bytes > LOCAL_IMAGE_MAX_BYTES)
    out.push(`${a.name}：${imageSizeText(a.bytes)}，超过本机单张读取上限 20MB`);
  if (
    !Number.isSafeInteger(a.width) ||
    !Number.isSafeInteger(a.height) ||
    a.width <= 0 ||
    a.height <= 0
  )
    out.push(`${a.name} 图片尺寸无效`);
  if (a.format !== undefined && !['png', 'jpg'].includes(a.format))
    out.push(`${a.name}：只支持 PNG 或 JPEG 图片`);
  if (kind === 'main') {
    if (Number.isSafeInteger(a.bytes) && a.bytes >= MAIN_IMAGE_MAX_BYTES)
      out.push(`${a.name}：${imageSizeText(a.bytes)}，主图须小于 3MB`);
    if (
      a.width <= 480 ||
      a.height <= 480 ||
      !(a.width === a.height || (!taobao && a.width * 4 === a.height * 3))
    )
      out.push(
        taobao ? `${a.name} 须为 1:1，宽高大于 480px` : `${a.name} 须为 1:1 或 3:4，宽高大于 480px`,
      );
  }
  // 详情与规格图没有已核实的统一平台大小上限；执行时读取当前上传区要求。
  return out;
}
export function imageUploadSizeLimit(
  text: string,
): { bytes: number; strict: boolean; label: string } | undefined {
  const patterns = [
    /(?:大小|体积|单张|单个|图片|文件)([^。；;\n]{0,24}?)(不(?:能|可|得)?超过|不能大于|最大(?:为|支持|不超过)?|小于|≤|<=|<)\s*(\d+(?:\.\d+)?)\s*(MB|M|KB|K)(?![a-z])/gi,
    /(?:大小|体积|单张|单个)([^。；;\n]{0,12}?)(\d+(?:\.\d+)?)\s*(MB|M|KB|K)\s*(以内|以下)/gi,
  ];
  const limits: { bytes: number; strict: boolean; label: string }[] = [];
  for (const [index, pattern] of patterns.entries())
    for (const match of text.matchAll(pattern)) {
      const before = text.slice(Math.max(0, (match.index || 0) - 8), match.index);
      if (/建议|推荐/.test(match[1]) || /(?:建议|推荐)[^。；;]*$/.test(before)) continue;
      const amount = Number(match[index === 0 ? 3 : 2]),
        unit = match[index === 0 ? 4 : 3].toUpperCase();
      const bytes = amount * (unit.startsWith('K') ? 1024 : 1024 * 1024);
      if (Number.isFinite(bytes) && bytes > 0)
        limits.push({
          bytes,
          strict: index === 0 && ['小于', '<'].includes(match[2]),
          label: match[0].trim(),
        });
    }
  return limits.sort((a, b) => a.bytes - b.bytes || Number(b.strict) - Number(a.strict))[0];
}
/**
 * 商品资料里的「运费模板」是否必填。
 * 天猫发品表单没有独立的运费模板字段（运费只能在勾选「邮寄」后选承担方），
 * 京东（京麦）在未指定时沿用店铺默认运费模板或包邮设置；因此不强制拦下淘宝与京东任务。
 */
export const requiresFreightTemplate = (platform: PlatformId) =>
  platform !== 'taobao' && platform !== 'jd';
export const isLinkProduct = (p: Product) => p.source?.startsWith('链接采集 · ');
export function linkTarget(p: Product): PlatformId {
  if (isJdProduct(p)) return 'jd';
  return isTaobaoProduct(p) ? 'taobao' : isDouyinProduct(p) ? 'douyin' : 'pdd';
}
export function usesBrowserLogin(shop: Shop) {
  if (shop.browserProfile?.provider === 'pdd-local')
    return (
      shop.loginMode === 'browser' &&
      shop.platform === 'pdd' &&
      shop.id === shop.browserProfile.profileId &&
      /^localpdd:[a-f0-9]{64}$/.test(shop.id) &&
      !shop.browserProfile.apiUrl
    );

  if (shop.browserProfile?.provider === 'order-collector')
    return (
      shop.loginMode === 'browser' &&
      (shop.platform === 'taobao' ||
        shop.platform === 'douyin' ||
        shop.platform === 'jd' ||
        shop.platform === 'pdd') &&
      /^order:[a-f0-9]{64}$/.test(shop.browserProfile.profileId)
    );
  return (
    shop.loginMode === 'sms' &&
    (shop.platform === 'douyin' ||
      (shop.browserProfile?.provider === 'bitbrowser' &&
        Boolean(shop.browserProfile.profileId?.trim())))
  );
}
export const isStructuredProduct = (p: Product) =>
  [
    '运营模板 v2',
    '运营模板 v3',
    TAOBAO_TEMPLATE_FORMAT,
    DOUYIN_TEMPLATE_FORMAT,
    JD_TEMPLATE_FORMAT,
  ].includes(p.templateFormat);
// Missing previews are a prompt, not a universal platform requirement. The
// selected shop's current category decides whether execution needs an image.
/**
 * 规格图算不算「待补」。
 * 拼多多表单里有规格图单元格，缺图值得提醒；抖店、淘宝、京东后台不强制每行都配规格图，
 * 所以这三个平台不再把缺图当成待办。
 */
export const missingSkuImages = (p: Product, platform?: PlatformId): number[] =>
  platform === 'douyin' ||
  platform === 'jd' ||
  (!platform && (isDouyinProduct(p) || isJdProduct(p))) ||
  isTaobaoProduct(p)
    ? []
    : p.skus.flatMap((sku, index) =>
        sku.options?.some((option) => option.name.trim() || option.value.trim()) &&
        (!sku.image || !Object.hasOwn(p.images, sku.image))
          ? [index]
          : [],
      );
export function withSkuOptions(sku: Sku, options: { name: string; value: string }[]): Sku {
  const next = options.map((option) => ({ ...option }));
  while (next.length && !next.at(-1)!.name.trim() && !next.at(-1)!.value.trim()) next.pop();
  return {
    ...sku,
    options: next,
    spec: next.length
      ? next.map((option) => `${option.name}:${option.value}`).join(' / ')
      : '默认规格',
  };
}
export const safeImageName = (name: unknown): name is string =>
  typeof name === 'string' &&
  name.length > 0 &&
  name.length <= 250 &&
  !['.', '..', '__proto__', 'constructor', 'prototype'].includes(name) &&
  !/[\\/;；\u0000]/.test(name);
export const fields = [
  ['code', '商品编码'],
  ['brand', '商品品牌'],
  ['title', '商品标题'],
  ['category', '商品类目'],
  ['material', '材质'],
  ['audience', '适用人群'],
] as const;
export const extraFields = [
  ['reference', '参考价'],
  ['foldable', '是否可折叠'],
  ['skuCode', '规格编码'],
  ['discount', '满2件折扣（折）'],
  ['shipping', '发货承诺'],
  ['freight', '运费模板'],
] as const;
// Common PDD defaults; custom names come from imported/saved products and are checked against the selected shop before execution.
export const freightOptions = (current: string, products: readonly Product[]) => [
  ...new Set(
    [
      '新疆西藏不配送默认模板',
      '新疆西藏收费默认模板',
      ...products.map((p) => p.freight),
      current,
    ].filter(Boolean),
  ),
];
export function newProduct(code = '', title = ''): Product {
  return {
    id: uid(),
    code,
    title,
    category: '',
    brand: '',
    material: '',
    audience: '',
    foldable: '',
    reference: '',
    skuCode: '',
    discount: '',
    shipping: '',
    freight: '',
    expectedShop: '',
    demo: false,
    source: '',
    skus: [{ spec: '默认规格', group: '', single: '', stock: '' }],
    main: [],
    detail: [],
    images: {},
    templateFormat: '逐项填写',
  };
}
/**
 * 商品资料完整度检查。`platform` 目前只用来放宽抖店的属性白名单：
 * 抖店类目属性由 schema 决定，不像拼多多那几项固定中文名。
 */
export function problems(
  p: Product,
  platform?: PlatformId,
  webDraftOnly = false,
  beforeShop = false,
): string[] {
  const checkDeliveryAtShop = beforeShop && webDraftOnly && !!p.transfer;
  const out: string[] = [];
  const taobao = isTaobaoProduct(p);
  const douyin = platform === 'douyin' || (platform === undefined && isDouyinProduct(p));
  if (webDraftOnly && p.transfer?.review?.length) out.push(...p.transfer.review);
  if (isLinkProduct(p)) {
    const target = linkTarget(p);
    if (platform && platform !== target)
      out.push('商品模板与目标店铺平台不同，请返回采集结果重新选择上架平台');
    if (!checkDeliveryAtShop && requiresFreightTemplate(target) && !p.freight.trim())
      out.push('请填写目标店铺的运费模板');
    if (target === 'taobao' && p.taobao?.shelfTime !== '放入仓库')
      out.push('采集到淘宝的商品须选择放入仓库');
  }
  const jd = platform === 'jd' || (platform === undefined && isJdProduct(p));
  const singlePriceOnly = taobao || jd;
  for (const [key, label] of [
    ['code', '商品编码'],
    ['title', '商品标题'],
    ['category', '商品类目'],
    // 「参考价」与「发货承诺」都是拼多多口径：天猫/抖店/京东不强制要求这两项。
    ...(taobao || douyin || jd
      ? []
      : ([
          ['reference', '参考价'],
          ['shipping', '发货承诺'],
        ] as const)),
  ] as const)
    if (!p[key].trim() && !(key === 'category' && webDraftOnly && autoCategory(p)))
      out.push(`请补充${label}`);
  if ([...p.title].reduce((n, c) => n + (c.charCodeAt(0) > 127 ? 2 : 1), 0) > 60)
    out.push('商品标题最多 60 字符，汉字按 2 字符计');
  if (!p.skus.length) out.push('请补充商品规格');
  const specs = new Set<string>();
  const skuCodes = new Set<string>();
  const combinations = new Set<string>();
  p.skus.forEach((s, i) => {
    // 问题清单要说清是哪一行：结构化商品带上组合的选项值（如「组合 3（红款）」）。
    const label = isStructuredProduct(p)
      ? (s.options || [])
          .map((o) => o.value.trim())
          .filter(Boolean)
          .join(' / ')
      : s.spec.trim();
    const row = `${isStructuredProduct(p) ? '组合' : '规格'} ${i + 1}${label ? `（${label}）` : ''}`;
    if (!s.spec.trim()) out.push(`${row} 名称未填写`);
    if (!isStructuredProduct(p) && specs.has(s.spec.trim())) out.push(`规格名称重复：${s.spec}`);
    specs.add(s.spec.trim());
    if (s.code?.trim()) {
      if (skuCodes.has(s.code.trim())) out.push(`商品编码重复：${s.code}`);
      skuCodes.add(s.code.trim());
    }
    if (isStructuredProduct(p)) {
      const options = s.options || [];
      const combination = JSON.stringify(options.map((o) => [o.name.trim(), o.value.trim()]));
      if (combinations.has(combination)) out.push(`${row} 与前面的规格组合重复`);
      combinations.add(combination);
      if (options.length > 2 || options.some((o) => !o.name.trim() || !o.value.trim()))
        out.push(`${row} 请同时填写区分方式和具体选项，如“颜色＋紫色”，最多填两组`);
      if (new Set(options.map((o) => o.name.trim())).size !== options.length)
        out.push(`${row} 的两组区分方式不能相同，如不要都填“颜色”`);
      if (p.skus.length > 1 && !options.length) out.push(`${row} 请填清是哪一款，如“颜色＋紫色”`);
      if (
        options.map((o) => o.name.trim()).join('\u0000') !==
        (p.skus[0].options || []).map((o) => o.name.trim()).join('\u0000')
      )
        out.push('每行的区分方式和顺序要一致，如第一组都填颜色，第二组都填尺寸');
    }
    // 天猫只有一个「一口价」、京东只有一个「京东价」（均存在 single）；拼多多是拼单价 + 单买价两列。
    for (const [key, label] of singlePriceOnly
      ? ([['single', jd ? '京东价' : '一口价']] as const)
      : ([
          ['group', '拼单价'],
          ['single', '单买价'],
        ] as const))
      if (!/^\d+(\.\d{1,2})?$/.test(s[key].trim()) || Number(s[key]) <= 0) {
        // 手填三位小数、或公式缓存带一长串小数，都原样留在资料里，由这里点名让运营决定。
        out.push(
          /^\d+\.\d{3,}$/.test(s[key].trim())
            ? `${row} ${label}是「${s[key].trim()}」，超过两位小数，后台只收两位；程序不会替你取整，请确认后改（编辑器里有「金额取整」按钮）`
            : `${row} ${label}须为正金额，最多两位小数`,
        );
      }
    if (!singlePriceOnly && Number(s.group) > Number(s.single))
      out.push(`${row} 拼单价不能高于单买价`);
    if (!/^\d+$/.test(s.stock.trim()) || Number(s.stock) > 99999999)
      out.push(`${row} 库存须为非负整数`);
  });
  // 到店安装：开启后每行规格都必须带轮辋直径，且只能取后台下拉里的固定文案。
  // 模板可以留空——它有两种来源：资料里填过，或这家店铺在界面上选过一次（会记在店铺上）。
  if (p.install) {
    for (const [i, s] of p.skus.entries())
      if (!s.rim || !RIM_OPTIONS.includes(s.rim))
        out.push(`第${i + 1}行规格的轮辋直径须从后台下拉选择，如 17英寸、防爆胎18英寸`);
  }
  const services = { sevenDay: '按平台规则', invoice: '否', authenticity: '否', ...p.services };
  if (p.category.endsWith('沐浴桶/沐浴盆') && services.sevenDay === '否')
    out.push('当前泡脚桶类目必须支持 7 天无理由退货');
  // 空值表示「运营还没选」：执行阶段按当前类目规则取默认，并在执行记录里写明，
  // 所以这里只校验写了的取值，不把空当错误（写死「否」反而可能在要求假一赔十的类目被拦下）。
  for (const [label, value] of [
    ['7天无理由退货', services.sevenDay],
    ['正品发票', services.invoice],
    ['假一赔十', services.authenticity],
  ])
    if (value && !['是', '否', '按平台规则'].includes(value))
      out.push(`${label}请选择是、否或按平台规则`);
  const attributes = new Set<string>();
  for (const a of p.attributes || []) {
    if (!a.name.trim() || (a.required && !a.value.trim()))
      out.push(`类目属性${a.name || '名称'}未填写完整`);
    if (
      attributes.has(a.name.trim()) ||
      // 抖店的品牌/材质这些都是类目属性本身，不是拼多多那几个保留字段，不能按重复报。
      (!douyin &&
        ['材质', '适用人群', '是否可折叠', '品牌', '商品品牌', '授权品牌'].includes(a.name.trim()))
    )
      out.push(`类目属性重复：${a.name}`);
    attributes.add(a.name.trim());
  }
  if (
    !singlePriceOnly &&
    p.reference.trim() &&
    (!/^\d+(\.\d{1,2})?$/.test(p.reference) ||
      Number(p.reference) <= Math.max(...p.skus.map((s) => Number(s.single))))
  )
    out.push('参考价须高于单买价');
  if (
    !singlePriceOnly &&
    p.discount.trim() &&
    (!Number.isFinite(Number(p.discount)) || Number(p.discount) < 5 || Number(p.discount) > 9.9)
  )
    out.push('满 2 件折扣须为 5.0 至 9.9 折');
  // 图片位上限按平台走：天猫 1:1主图最多 5 张、详情图最多 20 张；京东 1:1主图最多 10 张、详情图最多 50 张。
  for (const [key, label, max] of taobao
    ? ([
        ['main', '主图', 5],
        ['detail', '详情图', webDraftOnly ? 50 : 20],
        ['threeToFour', '3:4主图', 5],
        ['whiteBg', '白底图', 1],
        ['usp', '卖点图', 1],
      ] as const)
    : jd
      ? ([
          ['main', '主图', 10],
          ['detail', '详情图', 50],
          ['whiteBg', '白底图', 1],
        ] as const)
      : ([
          ['main', '主图', 10],
          ['detail', '详情图', 50],
        ] as const)) {
    const names = p[key] || [];
    if (key === 'main' && !names.length) out.push('请补充主图');
    if (names.length > max) out.push(`${label}最多 ${max} 张`);
    if (new Set(names).size !== names.length) out.push(`${label}图片重复`);
    for (const name of names) {
      if (!safeImageName(name)) {
        out.push(`${label}文件名无效：${name}`);
        continue;
      }
      const a = Object.hasOwn(p.images, name) ? p.images[name] : undefined;
      if (!a) out.push(`${label}未匹配：${name}`);
      else out.push(...imageProblems({ ...a, name }, key, singlePriceOnly));
    }
  }
  for (const [i, s] of p.skus.entries())
    if (s.image) {
      if (!safeImageName(s.image)) out.push(`规格 ${i + 1} 图片文件名无效`);
      else if (!Object.hasOwn(p.images, s.image)) out.push(`规格图未匹配：${s.image}`);
      else {
        const a = p.images[s.image];
        out.push(...imageProblems({ ...a, name: s.image }, 'sku', singlePriceOnly));
      }
    }
  // 淘宝发品专有设置：这几项在天猫后台都是必填或半必填，模板里就要拦住。
  if (p.taobao && !jd) {
    const t = p.taobao;
    if (
      (!t.originProvince.trim() || !t.originCity.trim()) &&
      !(
        checkDeliveryAtShop &&
        t.extractWay === '邮寄' &&
        !t.originProvince.trim() &&
        !t.originCity.trim()
      )
    )
      out.push('淘宝发货地必须填到「省 / 市」两级，少一级后台会报「必填项未填」');
    if (!['邮寄', '电子交易凭证'].includes(t.extractWay))
      out.push('提取方式请选择邮寄或电子交易凭证');
    if (!['卖家承担', '买家承担'].includes(t.freightBearer))
      out.push('运费承担请选择卖家承担或买家承担');
    if (!['今日发', '48小时', '大于48小时'].includes(t.deliveryTime))
      out.push('发货时间请选择今日发、48小时或大于48小时');
    if (!['放入仓库', '立刻上架', '定时上架'].includes(t.shelfTime))
      out.push('上架时间请选择放入仓库、立刻上架或定时上架');
    if (!/^[01](\.5)?$/.test(t.auctionPoint.trim()) || Number(t.auctionPoint) > 1.5)
      out.push('返点比例须为 0.5% 至 1.5%，且是 0.5 的整数倍');
  }
  // 京东发品专有设置校验
  if (p.jd && jd) {
    const j = p.jd;
    if (j.deliveryTime && !['24小时', '48小时', '72小时'].includes(j.deliveryTime))
      out.push('京东发货时效请选择 24小时、48小时或 72小时');
    if (j.shelfTime && !['保存草稿', '放入待售'].includes(j.shelfTime))
      out.push('京麦自动任务只支持保存草稿或放入待售，正式上架请在京麦后台操作');
    if (j.weight?.trim() && (!/^\d+(\.\d{1,3})?$/.test(j.weight.trim()) || Number(j.weight) <= 0))
      out.push('京东商品毛重（kg）须为正数，最多三位小数');
  }
  return [...new Set(out)];
}
export function lowestPrice(p: Product): string {
  const prices = p.skus
    .map((s) => Number(s.group || s.single))
    .filter((n) => Number.isFinite(n) && n > 0);
  return prices.length ? `¥${Math.min(...prices).toFixed(2)}` : '价格待补充';
}
// Keep the image lists authoritative. A filename collision must never replace another image.
export function applyImages(p: Product, assets: Asset[], target: ImageTarget): Product {
  const replacing = target.kind === 'sku' || target.index !== undefined;
  if (replacing && assets.length !== 1) throw Error('替换图片或添加规格图时，请只选择一张图片');
  if (!assets.length) return p;
  const failures = assets.flatMap((a) =>
    imageProblems(a, target.kind, isTaobaoProduct(p) || isJdProduct(p)),
  );
  if (failures.length)
    throw Object.assign(
      new Error(
        failures.length <= 2
          ? failures.join('；')
          : `所选图片未添加，共 ${failures.length} 项校验问题，请查看完整列表`,
      ),
      { imageIssues: failures },
    );
  const images = { ...p.images };
  const names = [...new Map(assets.map((a) => [a.id, a])).values()].map((asset) => {
    const found = Object.keys(images).find((name) => images[name].id === asset.id);
    if (found) return found;
    let name = asset.name;
    if (Object.hasOwn(images, name)) {
      const extension = /\.[^.]+$/.exec(name)?.[0] || '.jpg';
      name = `图片-${asset.id}${extension}`;
    }
    images[name] = { ...asset, name };
    return name;
  });
  if (target.kind === 'sku') {
    if (target.index === undefined || !p.skus[target.index])
      throw Error('规格组合已变化，请重新选择');
    return {
      ...p,
      images,
      skus: p.skus.map((sku, i) => (i === target.index ? { ...sku, image: names[0] } : sku)),
    };
  }
  let list = [...p[target.kind]];
  if (target.index !== undefined) {
    if (!list[target.index]) throw Error('图片位置已变化，请重新选择');
    if (list.some((name, i) => i !== target.index && images[name]?.id === images[names[0]].id))
      throw Error('该图片已在此清单中，请选择其他图片');
    list[target.index] = names[0];
  } else {
    const additions = names.filter(
      (name) => !list.some((current) => images[current]?.id === images[name].id),
    );
    if (!additions.length) throw Error('所选图片已在此清单中，无需重复添加');
    list = [...list, ...additions];
  }
  const max = target.kind === 'main' ? 10 : 50;
  if (list.length > max)
    throw Error(`${target.kind === 'main' ? '轮播图' : '详情图'}最多 ${max} 张，请减少所选图片`);
  return { ...p, images, [target.kind]: list };
}

export function productChanges(before: Product, after: Product) {
  const changes: { label: string; before: string; after: string }[] = [];
  for (const [key, label] of [...fields, ...extraFields])
    if (before[key] !== after[key])
      changes.push({ label, before: before[key] || '未填写', after: after[key] || '未填写' });
  const skuText = (p: Product) =>
    p.skus
      .map(
        (s, i) =>
          `${i + 1}. ${s.spec}；拼单 ${s.group} / 单买 ${s.single} / 库存 ${s.stock}${s.code ? `；编码 ${s.code}` : ''}${s.image ? '；有规格图' : ''}`,
      )
      .join('\n');
  const skuIdentity = (p: Product) =>
    p.skus.map((s) => ({
      spec: s.spec,
      options: (s.options || []).map((o) => ({ name: o.name, value: o.value })),
      code: s.code || '',
      group: s.group,
      single: s.single,
      stock: s.stock,
      image: s.image ? p.images[s.image]?.id || s.image : '',
    }));
  if (JSON.stringify(skuIdentity(before)) !== JSON.stringify(skuIdentity(after)))
    changes.push({
      label: '规格组合、价格、库存与规格图',
      before: skuText(before),
      after: `${skuText(after)}\n请核对规格图是否需要替换。`,
    });
  for (const [key, label] of [
    ['main', '轮播图与顺序'],
    ['detail', '详情图与顺序'],
  ] as const) {
    const ids = (p: Product) => p[key].map((name) => p.images[name]?.id || name);
    if (JSON.stringify(ids(before)) !== JSON.stringify(ids(after)))
      changes.push({
        label,
        before: `${before[key].length} 张`,
        after: `${after[key].length} 张，图片或顺序有变化，请在识别结果中核对。`,
      });
  }
  for (const [key, label] of [
    ['attributes', '其他类目属性'],
    ['services', '服务与承诺'],
  ] as const) {
    const display = (p: Product) =>
      key === 'attributes'
        ? (p.attributes || [])
            .map((a) => `${a.name}：${a.value || '未填写'}${a.required ? '（后台必填）' : ''}`)
            .join('\n')
        : `7天无理由退货：${p.services?.sevenDay || '按平台规则'}；正品发票：${p.services?.invoice || '否'}；假一赔十：${p.services?.authenticity || '否'}`;
    if (display(before) !== display(after))
      changes.push({
        label,
        before: display(before) || '未填写',
        after: display(after) || '未填写',
      });
  }
  return changes;
}
/**
 * 添加店铺时要不要填密码。
 * 抖店手机号只能短信验证码登录（后台按 sms 存），邮箱才走密码；其它平台都要密码。
 */
export function shopNeedsPassword(platform: string, account: string): boolean {
  if (platform !== 'douyin') return true;
  return /@/.test(String(account || '').trim());
}

/**
 * 这家店能不能在没有「已保存密码」的情况下直接登录与核对。
 * 抖店手机号走短信验证码：密码本来就不该存，登录态完全靠浏览器，所以不该被「待补充密码」挡住。
 */
export function shopCanLoginWithoutPassword(
  platform: string,
  account: string,
  loginMode?: string,
): boolean {
  if (platform !== 'douyin') return false;
  if (loginMode === 'password') return false;
  return !/@/.test(String(account || '').trim());
}

export function shopNameFromAccount(account: string): string {
  const text = account.trim();
  const index = text.search(/[:：]/);
  return index > 0 && text.slice(index + 1).trim() ? text.slice(0, index).trim() : '';
}
/**
 * 决定这条店铺记录最终保存的名称。
 *
 * 手填永远优先：后台店铺名称才是权威值，登录账号的前半段只是「主账号名」，
 * 主账号名和后台店铺名称可能不同。
 * 所以不能让推导结果覆盖用户输入，推导只在用户留空时兜底。
 *
 * 后四个参数可选：不传时就是拼多多那种「必须手填名称」的老行为。
 */
export function resolveShopName(
  name: string,
  account = '',
  isNew = false,
  deriveName = false,
  derived = '',
): string {
  const typed = name.trim();
  const fallback =
    isNew && deriveName ? String(derived || shopNameFromAccount(account)).trim() : '';
  if (!typed && !fallback)
    throw new Error(
      deriveName
        ? '请填写与后台一致的店铺名称；登录账号可按“店铺名:子账号”填写'
        : '请填写与后台一致的店铺名称',
    );
  const resolved = typed || fallback;
  if (resolved.length > 50) throw new Error('店铺名称须为 1 至 50 个字符');
  return resolved;
}
