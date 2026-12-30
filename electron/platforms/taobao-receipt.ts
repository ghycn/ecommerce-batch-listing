import type { BrowserBridge } from '../browser-bridge';
import type { Task } from '../../src/types';
import { taobaoPrice, taobaoQuantity, taobaoSkuPlan } from './taobao-publish';

type Expected = {
  shop: string;
  title: string;
  code: string;
  brand: string;
  freight: string;
  price: number;
  stock: number;
  main: number;
  detail: number[][];
  skus: { name: string; price: number; stock: number; image: boolean }[];
  savedAt: number;
  category?: string;
  goodsId?: string;
  emptyBrand?: boolean;
  retryOlder?: boolean;
  attributes?: Task['draftAttributes'];
};

// 该函数在当前千牛工作页内执行。只读当前类目的草稿清单和同一次保存的草稿。
// 未核验时返回 null，绝不转到仓库或再次触发保存。页面返回的脚本只解析 JSON。
export async function readTaobaoReceipt(expected: Expected) {
  try {
    const editor = location.href;
    const sameShop = () =>
      location.href === editor &&
      location.origin === 'https://item.upload.taobao.com' &&
      location.pathname === '/sell/v2/publish.htm' &&
      document.body.innerText
        .split('\n')
        .slice(0, 12)
        .some((s) => s.trim() === expected.shop);
    if (!sameShop()) return null;
    const category = new URL(location.href).searchParams.get('catId') || '';
    if (
      !/^\d+$/.test(category) ||
      !Number.isFinite(expected.savedAt) ||
      (expected.category && expected.category !== category)
    )
      return null;
    const listUrl = performance
      .getEntriesByType('resource')
      .map((r) => new URL(r.name))
      .reverse()
      .find(
        (u) =>
          u.origin === location.origin &&
          u.pathname === '/sell/draftList.json' &&
          u.searchParams.get('catId') === category &&
          !u.username &&
          !u.password,
      );
    if (!listUrl) return null;
    const options = {
      method: 'GET',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(6000),
    } as const;
    // 新建草稿的保存回执可能早于列表更新。仅在没有同名记录时补读，所有读取共用 6 秒上限。
    type Row = { id: number | string; name: string; lastModify: string; loadUrl: string };
    let row: Row | undefined;
    for (const delay of [0, 360, 820, 1350]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      if (options.signal.aborted || !sameShop()) return null;
      const res = await fetch(listUrl, options);
      if (!res.ok) return null;
      const list = await res.json();
      if (!list.success || !Array.isArray(list.list)) return null;
      const named = (list.list as Row[]).filter((r) => r.name === expected.title);
      if (!named.length) continue;
      const matches = named.filter((r) => {
        if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(r.lastModify)) return false;
        const dt = Date.parse(r.lastModify.replace(' ', 'T') + '+08:00') - expected.savedAt;
        return dt >= -3000 && dt <= 18000;
      });
      if (
        !matches.length &&
        expected.retryOlder &&
        named.every(
          (r) => Date.parse(r.lastModify.replace(' ', 'T') + '+08:00') < expected.savedAt - 3000,
        )
      )
        continue;
      if (matches.length !== 1) return null;
      row = matches[0];
      break;
    }
    if (!row || !sameShop()) return null;
    const id = String(row.id);
    if (expected.goodsId && expected.goodsId !== id) return null;
    const url = new URL(row.loadUrl, location.href);
    if (
      !/^\d+$/.test(id) ||
      url.origin !== location.origin ||
      url.username ||
      url.password ||
      url.pathname !== '/sell/v2/draft.htm' ||
      url.searchParams.size !== 1 ||
      url.searchParams.get('dbDraftId') !== id
    )
      return null;
    const detail = await fetch(url, options);
    if (!detail.ok) return null;
    const html = await detail.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const script = Array.from(doc.scripts).find((s) =>
      /^\s*window\.Json\s*=\s*\{/.test(s.textContent || ''),
    )?.textContent;
    if (!script) return null;
    const start = script.indexOf('{');
    let depth = 0,
      quoted = false,
      escape = false,
      end = start;
    for (; end < script.length; end++) {
      const c = script[end];
      if (quoted) {
        if (escape) escape = false;
        else if (c === '\\') escape = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) break;
    }
    const json = JSON.parse(script.slice(start, end + 1));
    const form = json.models.formValues;
    const numberIs = (v: unknown, n: number) =>
      (typeof v === 'number' || (typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v))) &&
      Number(v) === n;
    if (
      form.title !== expected.title ||
      form.outerId !== expected.code ||
      form.startTime?.type !== 2 ||
      !numberIs(form.price, expected.price) ||
      !numberIs(form.quantity, expected.stock)
    )
      return null;
    const brand = form.catProp?.['p-20000']?.text || '';
    if (expected.emptyBrand && brand) return null;
    if (
      expected.brand &&
      !brand
        .split(/[／/]/)
        .map((s: string) => s.trim())
        .includes(expected.brand)
    )
      return null;
    for (const attr of expected.attributes || []) {
      const prop = form.catProp?.[attr.id];
      const values = Array.isArray(prop) ? prop : [prop];
      if (
        !values.length ||
        values
          .map((p) => (typeof p === 'string' ? p : p?.text || p?.label || ''))
          .join('、')
          .trim() !== attr.value.trim()
      )
        return null;
    }
    if (expected.freight) {
      const options =
        json.components.tbExtractWay?.props?.subItems?.flatMap((s: any) => s.dataSource || []) ||
        [];
      if (
        !options.some(
          (o: any) =>
            o.text === expected.freight && String(o.value) === String(form.tbExtractWay?.template),
        )
      )
        return null;
    }
    const sameImage = (img: HTMLImageElement, url: string) => {
      const remote = new URL(url, location.href);
      const current = new URL(img.src);
      return (
        remote.protocol === 'https:' &&
        current.origin === remote.origin &&
        (current.pathname === remote.pathname || current.pathname.startsWith(remote.pathname + '_'))
      );
    };
    const covers = form.mainImagesGroup.images;
    const main = document.querySelectorAll<HTMLImageElement>(
      '#sell-field-mainImagesGroup img.image-item',
    );
    if (
      !expected.main ||
      covers.length !== expected.main ||
      main.length !== expected.main ||
      !Array.from(main).every((el, i) => sameImage(el, covers[i].url))
    )
      return null;
    const rows = document.querySelectorAll('#sell-field-sku table tbody tr');
    if ((form.sku?.length || 0) !== expected.skus.length || rows.length !== expected.skus.length)
      return null;
    for (const [i, sku] of expected.skus.entries()) {
      const saved = form.sku[i];
      if (
        saved.props?.map((p: { text: string }) => p.text).join('/') !== sku.name ||
        !numberIs(saved.skuPrice, sku.price) ||
        !numberIs(saved.skuStock, sku.stock)
      )
        return null;
      if (sku.image) {
        const images = rows[i].querySelectorAll<HTMLImageElement>('img.image-item');
        if (
          saved.skuPicture?.length !== 1 ||
          !images.length ||
          !Array.from(images).every((el) => sameImage(el, saved.skuPicture[0].url))
        )
          return null;
      }
    }
    const desc = form.descRepublicOfSell;
    if (
      String(desc.descPageRenderParam.catId) !== category ||
      desc.descPageCommitParam.newItem !== true
    )
      return null;
    const groups = JSON.parse(desc.descPageCommitParam.templateContent).groups;
    const photos = document.querySelectorAll<HTMLImageElement>(
      '#sell-field-descRepublicOfSell img.image-item',
    );
    if (
      !Array.isArray(groups) ||
      groups.length !== expected.detail.length ||
      photos.length !== groups.length
    )
      return null;
    for (const [i, [w, h, bytes]] of expected.detail.entries()) {
      const components = groups[i].components;
      if (components.length !== 1) return null;
      const { picMeta, boxStyle } = components[0];
      if (
        !numberIs(picMeta.width, w) ||
        !numberIs(picMeta.height, h) ||
        !numberIs(picMeta.size, bytes) ||
        !sameImage(photos[i], boxStyle['background-image'])
      )
        return null;
    }
    return sameShop() ? { id, lastModify: String(row.lastModify), category } : null;
  } catch {
    return null;
  }
}

export async function verifyTaobaoReceipt(bridge: BrowserBridge, task: Task) {
  if (
    task.platform !== 'taobao' ||
    !task.webDraftOnly ||
    task.webWarehouseOnly ||
    !task.saveAttemptedAt
  )
    return null;
  const p = task.productSnapshot;
  const plan = taobaoSkuPlan(p);
  if (plan.kind === 'unsupported') return null;
  const emptyBrand =
    !!p.brand?.trim() &&
    task.backendChecks?.some((c) => c.key === 'brand' && c.status === 'not_applicable');
  const expected: Expected = {
    retryOlder: true,
    attributes: task.draftAttributes,
    category: task.taobaoDraftCategory,
    goodsId: task.goodsId,
    emptyBrand,
    shop: task.shopName,
    title: p.title,
    code: p.outerId?.trim() || p.code,
    brand: emptyBrand ? '' : p.brand?.trim() || '',
    price: Number(taobaoPrice(p)),
    stock: taobaoQuantity(p),
    freight: p.freight?.trim() || '',
    main: p.main.length,
    detail: p.detail.map((name) => {
      const asset = p.images[name];
      return [asset.width, asset.height, asset.bytes];
    }),
    skus:
      plan.kind === 'dimensions'
        ? plan.rows.map((row) => ({
            name: row.values.join('/'),
            price: Number(row.price),
            stock: Number(row.quantity),
            image: !!row.image,
          }))
        : [],
    savedAt: Date.parse(task.saveAttemptedAt),
  };
  const value = await bridge
    .eval<Awaited<ReturnType<typeof readTaobaoReceipt>>>(
      '(' + readTaobaoReceipt.toString() + ')(' + JSON.stringify(expected) + ')',
      7000,
    )
    .catch(() => null);
  if (
    !value ||
    !/^[1-9]\d{0,24}$/.test(value.id) ||
    (task.goodsId && task.goodsId !== value.id) ||
    (task.taobaoDraftCategory && task.taobaoDraftCategory !== value.category)
  )
    return null;
  return {
    goodsId: value.id,
    title: p.title,
    shopName: task.shopName,
    verifiedAt: new Date().toISOString(),
    status: '千牛草稿箱 · 未发布',
  };
}
