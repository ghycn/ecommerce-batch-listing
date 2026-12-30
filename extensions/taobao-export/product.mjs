const validId = (s) => (/^[1-9]\d{0,19}$/.test(s || '') ? String(s) : '');
const clean = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').slice(0, 200) : '');
const name = (s) =>
  !clean(s) || /^(?:\d+|undefined|null|未知|待核对|加载中|[-\uE000-\uF8FF]+)$/.test(clean(s))
    ? ''
    : clean(s);
const params = (s) => Object.fromEntries(new URLSearchParams((s || '').replace(/;/g, '&')));
function categoryFields(obj, id) {
  const itemId = obj.itemId || obj.itemid || obj.item_id || obj.auctionId || obj.auction_id;
  if (itemId && String(itemId) !== id) return {};
  const categoryId = validId(
    obj.categoryId ||
      obj.category_id ||
      obj.cateId ||
      obj.cate_id ||
      obj.leafCateId ||
      obj.catId ||
      obj.catid ||
      obj.cat_id ||
      obj.leafCategory ||
      obj.leafCategoryId ||
      obj.leafCatId ||
      obj.category?.toString().replace(/^item_/, ''),
  );
  const category = name(
    obj.categoryPath ||
      obj.categoryName ||
      obj.catName ||
      obj.leafCategoryName ||
      (categoryId ? '' : obj.category),
  );
  const categoryIds =
    Array.isArray(obj.categoryIds) &&
    obj.categoryIds.length <= 12 &&
    obj.categoryIds.every((value) => typeof value === 'string' && validId(value)) &&
    obj.categoryIds.at(-1) === categoryId
      ? obj.categoryIds
      : [];
  return { categoryId, category, categoryIds };
}

// 只使用本商品的类目字段，不从推荐区、搜索关键词或标题推断。
export function boundProduct(root, id) {
  const node = root.nodeType === 9 ? root.documentElement : root;
  let record = {};
  function receive(event) {
    if (
      typeof event.detail !== 'string' ||
      event.detail.length > (root.nodeType === 9 ? 1500000 : 5000)
    )
      return;
    try {
      const parsed = JSON.parse(event.detail);
      if (id ? parsed?.itemId === id : validId(parsed?.itemId)) record = parsed;
    } catch {}
  }
  node.addEventListener('goods-export-found', receive);
  node.dispatchEvent(new CustomEvent('goods-export-category', { detail: id }));
  node.removeEventListener('goods-export-found', receive);
  return record;
}

export function categoryOf(root, id, card) {
  const evidence = [categoryFields(card || boundProduct(root, id), id)];
  if (root.nodeType === 9) {
    const meta = (k) =>
      root.querySelector('meta[name="' + k + '"],meta[property="' + k + '"]')?.content;
    evidence.push(categoryFields(params(meta('microscope-data')), id));
    evidence.push(
      categoryFields({ categoryId: meta('categoryId'), category: meta('product:category') }, id),
    );
    for (const el of root.querySelectorAll('[exparams],meta[name="aplus-exparams"]')) {
      const fields = params(el.getAttribute('exparams') || el.content);
      if (fields.category) fields.categoryId = fields.category.replace(/^item_/i, '');
      evidence.push(categoryFields({ ...fields, category: '' }, id));
    }
    for (const script of root.querySelectorAll('script:not([src])')) {
      const raw = script.textContent;
      if (!raw || raw.length > 4000000) continue;
      if (script.type === 'application/ld+json') {
        try {
          const data = JSON.parse(raw);
          const product = [data, ...(data['@graph'] || [])].find((p) =>
            /^Product(Group)?$/.test(p?.['@type']),
          );
          if (product) evidence.push(categoryFields(product, id));
        } catch {}
      }
      if (!raw.includes(id)) continue;
      // 平铺的 item 元数据也可能位于页面的嵌套 JSON 中。
      for (const m of raw.matchAll(/"(?:itemId|item_id|auctionId)"\s*:\s*"?(\d+)"?/g)) {
        if (m[1] !== id) continue;
        const start = raw.lastIndexOf('{', m.index);
        if (start < 0 || m.index - start > 100000) continue;
        let depth = 0,
          quoted = false;
        for (let i = start; i < Math.min(raw.length, start + 250000); i++) {
          const c = raw[i];
          if (quoted && c === '\\') {
            i++;
            continue;
          }
          if (c === '"') quoted = !quoted;
          if (quoted) continue;
          if (c === '{') depth++;
          if (c === '}' && --depth === 0) {
            try {
              evidence.push(categoryFields(JSON.parse(raw.slice(start, i + 1)), id));
            } catch {}
            break;
          }
        }
      }
    }
  } else {
    evidence.push(
      categoryFields(root.dataset, id),
      categoryFields(params(root.getAttribute('data-aplus-report')), id),
    );
    const url = new URL(root.href);
    evidence.push(
      categoryFields(
        { catId: url.searchParams.get('catId') || url.searchParams.get('categoryId') },
        id,
      ),
    );
  }
  const categoryId = evidence.find((e) => e.categoryId)?.categoryId || '';
  const category =
    evidence.find((e) => e.category && (!e.categoryId || e.categoryId === categoryId))?.category ||
    '';
  const categoryIds =
    evidence.find((e) => e.categoryId === categoryId && e.categoryIds?.length)?.categoryIds || [];
  return { categoryId, category, categoryIds };
}

export function cardData(a) {
  const u = new URL(a.href);
  if (!['item.taobao.com', 'detail.tmall.com', 'click.simba.taobao.com'].includes(u.hostname))
    return;
  const ad = u.hostname === 'click.simba.taobao.com';
  const linkId = validId(
    (!ad && u.searchParams.get('id')) ||
      a.dataset.itemId ||
      a.id.match(/^item_id_(\d+)$/)?.[1] ||
      params(a.getAttribute('data-aplus-report')).auction_id,
  );
  const card = boundProduct(a, linkId);
  const id = linkId || (ad ? validId(card.itemId) : '');
  if (!id || id.length < 5) return;
  const img = a.querySelector('img[src*="alicdn"],img[data-src],img');
  if (!img) return;
  const label = a.querySelector('[class*="title" i]:not([class*="subTitle" i])');
  const title = clean(
    label?.innerText || img.alt || a.title || a.innerText.split('\n').find((v) => v.length >= 5),
  ).replace(/^天猫\s*/, '');
  if (!title) return;
  const tmall =
    u.hostname === 'detail.tmall.com' ||
    card.tmall === true ||
    !!a.querySelector('img[alt="天猫"]');
  const price =
    a.innerText.match(/[¥￥]\s*([\d,]+(?:\s*\.\d{1,2})?)/)?.[1].replace(/[,\s]/g, '') || '';
  const photo = typeof card.image === 'string' ? card.image : '';
  const src = [photo, img.dataset.src, img.currentSrc, img.src].find((v) =>
    /^(?:https?:)?\/\/([\w.-]+\.)?(?:alicdn\.com|tbcdn\.cn|taobaocdn\.com)\//i.test(v || ''),
  );
  const url = src
    ? src
        .replace(/^\/\//, 'https://')
        .replace(/^https?:\/\/g\.search(\d+)\.alicdn\.com\//, 'https://g-search$1.alicdn.com/')
    : '';
  return {
    id,
    tmall,
    title,
    price,
    main: url ? [url] : [],
    detail: [],
    variants: [],
    attributes: [],
    link: 'https://' + (tmall ? 'detail.tmall.com' : 'item.taobao.com') + '/item.htm?id=' + id,
    ...categoryOf(a, id, card),
  };
}

export function resolveCategory(item, catalog) {
  if (item.manual !== undefined)
    return [
      item.manual.trim(),
      item.manual.trim()
        ? item.adopted === item.manual
          ? '选用标题建议（待核对）'
          : '手工填写'
        : '待核对',
    ];
  if (item.listCategory) return [item.listCategory, item.listSource || '店透视列表'];
  if (item.category) return [item.category, item.detailCategory ? '详情页' : '搜索列表'];
  if (item.platform && !['taobao', 'tmall'].includes(item.platform))
    return ['', item.categoryId ? '仅有来源类目 ID' : '待核对'];
  if (item.categoryIds?.length && item.categoryIds.at(-1) === item.categoryId) {
    const names = item.categoryIds.map((id) => catalog[id]?.[1]);
    if (names.every(Boolean))
      return [
        names.join(' > '),
        item.pathFromList ? '同窗口搜索列表 · 本地名称' : '淘宝类目路径 · 本地名称',
      ];
    if (names.at(-1)) return [names.at(-1), '淘宝末级类目 · 上级待核对'];
    return ['', '淘宝类目 ID · 名称待核对'];
  }
  let id = item.categoryId;
  if (!id || !catalog[id]) return ['', '待核对'];
  const parts = [];
  while (id && catalog[id] && parts.length < 10) {
    const [parent, label] = catalog[id];
    parts.unshift(label);
    id = parent;
  }
  return [parts.join(' > '), '历史类目表（待核对）'];
}

// 只有相同编号、相同末级且没有路径冲突的搜索卡片才可用于补充详情。
export function matchingPath(id, candidates, known = '') {
  const paths = new Map();
  for (const row of candidates) {
    if (row?.id !== id || !Array.isArray(row.categoryIds)) continue;
    const path = row.categoryIds;
    if (
      !path.length ||
      path.length > 12 ||
      !path.every((k) => typeof k === 'string' && validId(k)) ||
      path.at(-1) !== row.categoryId
    )
      continue;
    if (known && row.categoryId !== known) return;
    paths.set(path.join(' '), { categoryId: row.categoryId, categoryIds: path });
  }
  return paths.size === 1 ? [...paths.values()][0] : undefined;
}

// 候选只用于人工选择，不能作为平台类目或类目编号回填。
export function suggestions(catalog) {
  const parents = new Set(Object.values(catalog).map(([parent]) => String(parent)));
  const index = new Map();
  for (const [id, [, label]] of Object.entries(catalog)) {
    if (
      parents.has(id) ||
      label.length < 2 ||
      label.length > 12 ||
      !/^[一-龥]+$/.test(label) ||
      /其他|其它|通用/.test(label)
    )
      continue;
    if (!index.has(label)) index.set(label, []);
    index.get(label).push(id);
  }
  return (title, keyword = '') => {
    if (/教材|教程|书籍|教学视频|乐谱|配件|保养|维修|清洁/.test(title)) return [];
    if (keyword && title.includes(keyword) && index.get(keyword)?.length === 1) {
      return [resolveCategory({ categoryId: index.get(keyword)[0] }, catalog)[0]];
    }
    const ids = new Set();
    for (let n = Math.min(12, title.length); n >= 2; n--) {
      for (let i = 0; i <= title.length - n; i++)
        for (const id of index.get(title.slice(i, i + n)) || []) ids.add(id);
      if (ids.size) break;
    }
    return [...ids].slice(0, 3).map((categoryId) => resolveCategory({ categoryId }, catalog)[0]);
  };
}
