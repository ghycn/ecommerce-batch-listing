import type { Product } from '../../src/types';
import { ExecutionError } from '../execution';

export type ClassicPlan = import('../../src/types').DouyinClassicPlan;
type Row = ClassicPlan['rows'][number];
type Dimension = ClassicPlan['spec'][number];
function invalid(message: string): never {
  throw new ExecutionError('invalid_product', message, 'edit_product', false);
}

// 规格图属于选项。每个选项必须对应唯一的图片，不能把红色 M 的图借给蓝色 M。
export function douyinMatrix(
  skus: Product['skus'],
  fallback: string,
  maxDims: number,
  pictures?: Record<string, string>,
) {
  if (!skus.length) invalid('抖店规格为空');
  const labels = skus[0].options?.map((o) => o.name.trim()) || [];
  if (
    labels.length > Math.min(maxDims, 2) ||
    new Set(labels).size !== labels.length ||
    labels.some((v) => !v)
  )
    invalid('抖店当前类目不支持这组规格维度');
  const rows = skus.map((s) => {
    if ((s.options?.length || 0) !== labels.length) invalid('各款的规格维度不一致');
    if (!labels.length) return [s.spec.trim() || fallback];
    return labels.map((name) => {
      const matches = s.options!.filter((o) => o.name.trim() === name);
      if (matches.length !== 1 || !matches[0].value.trim()) invalid('各款的规格维度或选项缺失');
      return matches[0].value.trim();
    });
  });
  const names = labels.length ? labels : [fallback];
  const unique = names.map((_, i) => [...new Set(rows.map((r) => r[i]))]);
  if (
    unique.reduce((n, v) => n * v.length, 1) !== skus.length ||
    new Set(rows.map((r) => JSON.stringify(r))).size !== skus.length
  )
    invalid('规格组合不完整或重复，未擅自增加组合');
  const images = skus.map((s) => {
    if (!pictures || !s.image) return '';
    const url = Object.hasOwn(pictures, s.image) && pictures[s.image];
    if (!url || !url.startsWith('https://')) invalid('规格图未获得平台回执');
    return url;
  });
  const primary = images.some(Boolean)
    ? unique.findIndex((options, i) =>
        options.every((value) => {
          const byValue = new Set(images.filter((_, j) => rows[j][i] === value));
          return byValue.size === 1;
        }),
      )
    : 0;
  if (primary < 0) invalid('各规格选项与图片无法唯一对应，请核对规格图');
  const order = names
    .map((_, i) => i)
    .sort((a, b) => Number(b === primary) - Number(a === primary));
  const now = String(Date.now());
  const spec: Dimension[] = order.map((i, index) => ({
    id: now + String(index + 2),
    name: names[i],
    is_default: index === 0,
    spec_values: unique[i].map((value, j) => {
      const url = i === primary ? images[rows.findIndex((r) => r[i] === value)] : '';
      return {
        id: now + String((i + 1) * 1000 + j),
        name: value,
        ...(url ? { img_url: url } : {}),
      };
    }),
  }));
  const ids = rows.map((row) =>
    order.map((i, j) => spec[j].spec_values.find((v) => v.name === row[i])!.id),
  );
  return { spec, ids };
}

// 以下函数均可在页面隔离环境执行。不依赖数组位置，不接受重名、缺行或重复编号。
export function remapDouyinMatrix(source: Dimension[], rows: Row[], current: Dimension[]) {
  if (!Array.isArray(current) || !source.length || current.length !== source.length)
    throw Error('规格维度数量变化');
  const image = (v: string) =>
    String(v || '')
      .split(/[?#]/)[0]
      .replace(
        /^https:\/\/p\d+-aio\.ecombdimg\.com\/obj\/ecom-shop-material\//i,
        'https://p-aio.ecombdimg.com/obj/ecom-shop-material/',
      );
  const seen = new Set<string>();
  const byDim = current.map((d) => {
    const old = source.filter((s) => s.name === d.name);
    if (
      old.length !== 1 ||
      current.filter((s) => s.name === d.name).length !== 1 ||
      !Array.isArray(d.spec_values) ||
      d.spec_values.length !== old[0].spec_values.length
    )
      throw Error('规格名称或选项数量变化');
    const entries = new Map<string, string>();
    for (const v of old[0].spec_values) {
      const matching = d.spec_values.filter((x) => x.name === v.name);
      if (matching.length !== 1 || !matching[0].id || seen.has(String(matching[0].id)))
        throw Error('规格选项或编号不唯一');
      const next = matching[0];
      if (v.img_url && image(v.img_url) !== image(next.img_url || ''))
        throw Error('规格图与选项不一致');
      entries.set(String(v.id), String(next.id));
      seen.add(String(next.id));
    }
    return entries;
  });
  const used = new Set<string>();
  return rows.map((row) => {
    if (!Array.isArray(row.spec_detail_ids) || row.spec_detail_ids.length !== source.length)
      throw Error('SKU 规格维度缺失');
    const next = byDim.map((map) => {
      const matches = row.spec_detail_ids.filter((id) => map.has(String(id)));
      if (matches.length !== 1) throw Error('规格值与 SKU 组合无法核对');
      return map.get(String(matches[0]))!;
    });
    const key = JSON.stringify(next);
    if (used.has(key)) throw Error('规格组合重复');
    used.add(key);
    return { ...row, spec_detail_ids: next };
  });
}

export function verifyDouyinClassic(
  v: Record<string, any>,
  p: ClassicPlan,
  remap: typeof remapDouyinMatrix,
) {
  if (v.title !== p.title || String(v.goods_category?.category_leaf_id) !== p.leaf)
    return '抖店标题或类目不符';
  if (String(v.start_sale_type) !== '1') return '抖店未确认下架状态';
  if (!p.freight || String(v.freight_id) !== p.freight) return '抖店运费模板不符';
  for (const [id, options] of Object.entries(p.props)) {
    const actual = v.category_properties?.[id];
    if (
      !Array.isArray(actual) ||
      actual.length !== options.length ||
      options.some(
        (option) =>
          actual.filter(
            (a) =>
              String(a.value_id) === String(option.value_id) && a.value_name === option.value_name,
          ).length !== 1,
      )
    )
      return '抖店品牌或属性不一致';
  }
  const normal = (url: string) =>
    String(url || '')
      .split(/[?#]/)[0]
      .replace(
        /^https:\/\/p\d+-aio\.ecombdimg\.com\/obj\/ecom-shop-material\//i,
        'https://p-aio.ecombdimg.com/obj/ecom-shop-material/',
      );
  const main = Array.isArray(v.pic) ? v.pic.map((m: any) => normal(m.url || m)) : [];
  if (
    !main.length ||
    main.length !== p.main.length ||
    p.main.some((s, i) => !s || normal(s) !== main[i])
  )
    return '抖店主图数量或顺序不一致';
  if (p.detail.length) {
    const detail = Array.from(
      String(v.description || '').matchAll(/<img\b[^>]*?src=["']([^"']+)["']/gi),
      (m) => normal(m[1]),
    );
    if (detail.length !== p.detail.length || p.detail.some((s, i) => !s || normal(s) !== detail[i]))
      return '抖店详情图数量或顺序不一致';
  }
  if (!p.rows.length || !Array.isArray(v.sku_detail) || v.sku_detail.length !== p.rows.length)
    return '抖店 SKU 行数变化';
  let expected;
  try {
    expected = remap(p.spec, p.rows, v.spec_detail);
  } catch (e) {
    return (e as Error).message || '抖店规格不匹配';
  }
  const key = (ids: string[]) => JSON.stringify(Array.isArray(ids) ? ids.map(String).sort() : []);
  for (const row of expected) {
    const hits = v.sku_detail.filter(
      (r: Row) => key(r.spec_detail_ids) === key(row.spec_detail_ids),
    );
    if (hits.length !== 1) return '抖店规格与 SKU 对应不唯一';
    const actual = hits[0],
      qty = actual.stock_info?.stock_num;
    if (
      !/^\d+$/.test(String(qty)) ||
      Number(qty) !== Number(row.stock_info.stock_num) ||
      !/^\d+(\.\d{1,2})?$/.test(String(actual.price)) ||
      Number(actual.price) !== Number(row.price) ||
      (row.code && actual.code !== row.code)
    )
      return '抖店 SKU 价格、库存或商家编码不符';
  }
  return '';
}
export function classicDraftAction(
  ps: { shopId: string },
  v: Record<string, any>,
  p: ClassicPlan,
  click: boolean,
  verify: typeof verifyDouyinClassic,
  remap: typeof remapDouyinMatrix,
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
    return '店铺或抖店新建页已改变';
  const mismatch = verify(v, p, remap);
  if (mismatch) return mismatch;
  const buttons = [...document.querySelectorAll('button')].filter(
    (b) =>
      b.getClientRects().length &&
      getComputedStyle(b).visibility === 'visible' &&
      b.innerText.trim() === '保存草稿',
  );
  const b = buttons[0],
    doc = document as Document & { __goodsDyDraftAttempt?: boolean };
  if (
    buttons.length !== 1 ||
    b.type !== 'button' ||
    b.disabled ||
    b.closest('a,[aria-disabled=true],[role=dialog]') ||
    doc.__goodsDyDraftAttempt
  )
    return '未确认唯一草稿按钮或已有保存记录';
  if (click) {
    doc.__goodsDyDraftAttempt = true;
    b.click();
  }
  return '';
}
