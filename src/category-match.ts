import type { Product, Task } from './types';

// 来源平台的类目编号和运费编号不能用作目标平台的编号。路径只提供匹配证据。
export function categoryParts(value: unknown): string[] {
  if (typeof value !== 'string' || value.length > 400 || /[\r\n\u0000-\u001f]/.test(value))
    return [];
  const parts = value
    .split(/\s*(?:>+|＞+|→|»|\||｜|\s+\/\s+)\s*/u)
    .map((v) => v.trim())
    .filter(Boolean);
  if (!parts.length || parts.length > 10 || parts.some((v) => v.length > 90 || /^\d{4,}$/.test(v)))
    return [];
  return parts;
}

export function categoryText(value: unknown) {
  const parts = categoryParts(value);
  return /^(?:默认分类|未分类|全部商品|类目|暂无数据|未知|待核对|暂无|[-—]+)$/.test(
    parts.at(-1) || '',
  )
    ? ''
    : parts.join(' > ');
}

export function autoCategory(p: Product): boolean {
  return p.transfer?.automatic === true && !p.category.trim();
}

const norm = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s·]+/g, '');
const equivalents = [
  ['萨克斯风', '萨克斯管', '萨克斯'],
  ['双肩包', '双肩背包'],
  ['t恤', 't恤衫'],
  ['u盘', 'usb闪存盘'],
  ['笔记本电脑', '笔记本计算机'],
  ['移动电源', '充电宝'],
  ['电吹风', '吹风机'],
  ['瑜伽垫', '瑜珈垫'],
];
function aliases(v: string) {
  const key = norm(v);
  return equivalents.find((group) => group.includes(key)) || [key];
}
export const sameCategoryName = (a: string, b: string) => aliases(a).includes(norm(b));
const generic =
  /^(?:其他|其它|其他类|其它类|配件|通用|套装|周边|组合|商品|用品|工具|其他配件|其它配件|更多|默认|新品)$/;
const ambiguous = /^(小号|中号|大号|电源|线|套|包|架|壳|头|笔|表|台|类|罩|箱|盖|盒|头部)$/;
const verticals = [
  ['男装', '女装', '童装'],
  ['男鞋', '女鞋', '童鞋'],
  ['男童', '女童'],
  ['男士', '女士'],
];
const cleanPath = (s: string) => categoryParts(s).map(norm).join('>');
function incompatible(text: string, target: string) {
  if (
    /(女童|儿童|婴幼|男童|宝宝|童装|童鞋)/.test(text) &&
    /(男装|女装|成人|男士|女士)/.test(target)
  )
    return true;
  if (/(成人|女士|男士)/.test(text) && /(儿童|童装|童鞋|婴幼)/.test(target)) return true;
  return verticals.some((group) =>
    group.some(
      (a) =>
        text.includes(a) && !target.includes(a) && group.some((b) => b !== a && target.includes(b)),
    ),
  );
}

// 没有来源路径时，仅用完整品类词。限定词之后的商品名和词中命中（如手机壳中的手机）不算。
export function titleSupportsCategory(title: string, leaf: string, fullPath = '') {
  if (generic.test(norm(leaf)) || incompatible(title, fullPath)) return false;
  const s = norm(title).replace(/[【】\[\]，,、（）()！!。:：-]+$/g, '');
  return aliases(leaf).some((word) => {
    if (word.length < 2) return false;
    if (
      ambiguous.test(word) &&
      !(
        word === '小号' &&
        /乐器|铜管|西洋/.test(fullPath) &&
        /(?:铜管|降[b♭]|巴哈|吹奏|小号乐器|西洋乐器)/i.test(s)
      )
    )
      return false;
    const index = s.lastIndexOf(word);
    if (index < 0 || /适用|兼容|通用|适配|用于|专用|替换|配套|适合/.test(s.slice(0, index)))
      return false;
    const rest = s.slice(index + word.length);
    if (!rest) return true;
    return (
      /^(?:[【（(\[，,、：:／/-]|\d)/.test(rest) &&
      !/配件|替换|保护|收纳|专用|维修|耗材|套装|贴膜|外壳|支架|罩|刷头|枪头|套$/.test(rest)
    );
  });
}

export type CategoryChoice = NonNullable<Task['categoryMatch']> & { index: number };
export function matchTargetCategory(
  p: Product,
  paths: string[],
  verified?: string,
): CategoryChoice | undefined {
  const manual = !autoCategory(p);
  const wanted = categoryParts(manual ? p.category : p.transfer?.category);
  const source = norm(wanted.at(-1) || '');
  const choices = paths
    .flatMap<CategoryChoice & { rank: number }>((path, index) => {
      const parts = categoryParts(path),
        leaf = parts.at(-1);
      if (!leaf) return [];
      if (
        !manual &&
        wanted.length === 1 &&
        ambiguous.test(source) &&
        !titleSupportsCategory(p.title, leaf, path)
      )
        return [];
      const pathKey = cleanPath(path);
      if (verified && !manual && cleanPath(verified) === pathKey && !incompatible(p.title, path))
        return [{ path, index, via: 'history' as const, rank: 1000 }];
      const suffix =
        wanted.length &&
        parts.length >= wanted.length &&
        wanted.every((w, i) => norm(w) === norm(parts[parts.length - wanted.length + i]));
      if (
        suffix &&
        (manual || (!incompatible(p.title, path) && (!generic.test(source) || wanted.length > 1)))
      )
        return [
          { path, index, via: 'exact' as const, rank: parts.length === wanted.length ? 900 : 800 },
        ];
      if (manual || incompatible(p.title + wanted.join(''), path) || generic.test(norm(leaf)))
        return [];
      if (source && !generic.test(source)) {
        if (!sameCategoryName(source, leaf)) return [];
        const shared = parts
          .slice(0, -1)
          .filter((seg) => wanted.slice(0, -1).some((w) => sameCategoryName(w, seg))).length;
        if (ambiguous.test(source) && !shared && !titleSupportsCategory(p.title, leaf, path))
          return [];
        return [
          {
            path,
            index,
            via: source === norm(leaf) ? ('leaf' as const) : ('alias' as const),
            rank: 500 + shared * 10 + Number(norm(leaf) === source),
          },
        ];
      }
      if (!titleSupportsCategory(p.title, leaf, path)) return [];
      return [{ path, index, via: 'title' as const, rank: 100 + norm(leaf).length }];
    })
    .sort((a, b) => b.rank - a.rank);
  if (!choices.length || choices[0].rank === choices[1]?.rank) return;
  const { index, path, via } = choices[0];
  return { index, path, via };
}

// 父级只作为导航依据，最终必须再核验完整路径，绝不把父级或第一条推荐当成末级。
export function matchCategoryLevel(
  p: Product,
  names: string[],
  picked: string[],
  verified?: string,
) {
  const target = categoryParts(verified || p.category || p.transfer?.category);
  if (!target.length) return;
  const last = picked.at(-1);
  const start = last ? target.findIndex((s) => sameCategoryName(last, s)) + 1 : 0;
  for (const seg of target.slice(start)) {
    const matches = names.filter((n) => sameCategoryName(n, seg));
    if (matches.length > 1) return;
    if (matches.length === 1) return matches[0];
  }
}
export function routeFromHistory(t: Task, history: Task[]) {
  const transfer = t.productSnapshot.transfer;
  if (!transfer || !autoCategory(t.productSnapshot)) return;
  const parts = categoryParts(transfer.category);
  if (parts.length === 1 && ambiguous.test(norm(parts[0]))) return;
  const useTitle = !parts.length || generic.test(norm(parts.at(-1) || ''));
  const candidates = new Set<string>();
  for (const prior of history) {
    const prev = prior.productSnapshot?.transfer;
    if (
      prior.shopId !== t.shopId ||
      prior.platform !== t.platform ||
      !prior.webDraftOnly ||
      prior.webWarehouseOnly ||
      prior.status !== 'succeeded' ||
      !prior.goodsId ||
      prior.clearedAt ||
      (t.shopName && prior.shopName !== t.shopName)
    )
      continue;
    if (useTitle) {
      const receipt = prior.result;
      if (
        !receipt ||
        receipt.goodsId !== prior.goodsId ||
        !Number.isFinite(Date.parse(receipt.verifiedAt)) ||
        (t.shopName && receipt.shopName !== t.shopName)
      )
        continue;
      const checked = prior.backendChecks?.some(
        (c) => c.key === 'category' && c.status === 'passed',
      );
      const path = categoryText(
        prior.categoryMatch?.path || (checked && prior.productSnapshot?.category),
      );
      const segments = categoryParts(path);
      if (
        segments.length > 1 &&
        titleSupportsCategory(t.productSnapshot.title, segments.at(-1)!, path)
      )
        candidates.add(path);
    } else if (
      prior.categoryMatch &&
      prev?.source === transfer.source &&
      cleanPath(prev.category) === cleanPath(transfer.category)
    ) {
      const path = categoryText(prior.categoryMatch.path);
      if (path) candidates.add(path);
    }
  }
  return candidates.size === 1 ? [...candidates][0] : undefined;
}

// 只让 Agent 在页面已展示且有商品证据的候选中决策。不能把“适用于 X”当作 X。
export function relatedCategoryPaths(p: Product, paths: string[]) {
  const src = categoryParts(p.transfer?.category);
  const source = norm(src.at(-1) || '');
  const title = norm(p.title);
  return paths.flatMap((path, index) => {
    const segments = categoryParts(path),
      leaf = norm(segments.at(-1) || '');
    if (
      !leaf ||
      leaf.length < 2 ||
      ambiguous.test(leaf) ||
      generic.test(leaf) ||
      incompatible(p.title + src.join(''), path)
    )
      return [];
    if (!source || generic.test(source)) {
      // 允许在品类词后带有卖点、容量和型号的标题上求助模型。配件和兼容性文案均须排除。
      if (
        paths.filter((v) => cleanPath(v) === cleanPath(path)).length !== 1 ||
        /适用|适配|兼容|替换|配套|用于|专用|推荐/.test(title)
      )
        return [];
      const possible = aliases(leaf).some((name) => {
        const at = title.lastIndexOf(name);
        if (at < 0 || name.length < 3) return false;
        const rest = title.slice(at + name.length);
        return (
          /^(?:大容量|小容量|家用|商用|便携|男女通用|加厚|轻便|迷你|加大|两用|多功能|耐用|防水|可折叠|可调节|升级款|新款|不锈钢|纯棉|型号)/.test(
            rest,
          ) &&
          !/替换|盖|专用|壳|配件|耗材|保护|支架|外套|收纳|维修|吸管|刷|贴膜|清洁|套装|底座|配套|零件|耳罩|防尘|管线|包装|礼盒|套$|袋$|包$/.test(
            rest,
          )
        );
      });
      return possible ? [{ path, index }] : [];
    }
    if (!titleSupportsCategory(title, leaf, path)) return [];
    const sharedRoot = src
      .slice(0, -1)
      .some((name) => segments.slice(0, -1).some((other) => sameCategoryName(name, other)));
    const common = [...new Set(leaf)].filter((c) => source.includes(c)).length;
    if (!sharedRoot && (common < 2 || common < Math.min(leaf.length, source.length) * 0.65))
      return [];
    if (/配件|替换|维修|套装|耗材/.test(source) !== /配件|替换|维修|套装|耗材/.test(leaf))
      return [];
    if (paths.filter((v) => cleanPath(v) === cleanPath(path)).length !== 1) return [];
    return [{ index, path }];
  });
}
