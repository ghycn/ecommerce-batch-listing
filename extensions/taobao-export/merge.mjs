// 只合并勾选中的同编号商品，合并前先检查冲突，避免一半成功、一半失败。
export function matchPackages(items, rows, getCategory) {
  const changes = new Map();
  for (const row of rows) {
    const id = row['商品ID'];
    const item = items.get(id);
    if (!item) continue;
    if (row['来源平台'] && !['淘宝', '天猫'].includes(row['来源平台'])) continue;
    const url = row['商品链接'];
    if (url) {
      let link;
      try {
        link = new URL(url, 'https://item.taobao.com');
      } catch {
        continue;
      }
      if (!/(^|\.)(?:taobao|tmall)\.com$/.test(link.hostname)) continue;
      const linkId = link.searchParams.get('id');
      if (linkId && linkId !== id) throw Error('表格中商品 ' + id + ' 的链接编号不一致，请核对');
    }
    const patch = changes.get(id) || {};
    const category = getCategory(row);
    const categoryId = row['类目ID'] || row['商品类目ID'];
    if (categoryId && /^[1-9]\d{0,19}$/.test(categoryId)) {
      const current = item.categoryId || patch.categoryId;
      if (current && current !== categoryId)
        throw Error('商品 ' + id + ' 的类目 ID 与表格不一致，请核对');
      if (!current) patch.categoryId = categoryId;
    }
    if (category && item.manual === undefined) {
      patch.listCategory = category;
      patch.listSource = row['类目来源'] || (row['商品标题'] ? '导入表格' : '店透视列表');
    }
    if (row['商品标题'] && row['资料来源'] !== '搜索列表' && 'SKU价格' in row) {
      patch.packageRows ??= [];
      patch.packageRows.push(row);
      if (patch.packageRows.length > 400) throw Error('商品 ' + id + ' 的规格超过 400 行，请拆分');
    }
    if (Object.keys(patch).length) changes.set(id, patch);
  }
  for (const [id, patch] of changes) Object.assign(items.get(id), patch);
  return changes.size;
}

// 详情失败时仍保留卡片。列表与详情类目冲突时保留可按商品 ID 复核的卡片值。
export function addDetails(item, data) {
  const conflict = data.categoryId && item.categoryId && data.categoryId !== item.categoryId;
  const useLabel = !item.category && !item.categoryIds?.length && !conflict && !!data.category;
  Object.assign(item, {
    ...data,
    loaded: true,
    detailCategory: !!useLabel,
    error: conflict ? '详情与列表类目不同，已保留列表值' : '',
    priceFromDetail: !!data.price,
    price: data.price || item.price,
    main: data.main.length ? data.main : item.main,
    mainSource: data.main.length ? data.mainSource || '详情页商品图片' : '列表缩略图',
    categoryId: item.categoryId || data.categoryId,
    categoryIds: item.categoryIds?.length ? item.categoryIds : conflict ? [] : data.categoryIds,
    category: useLabel ? data.category : item.category,
  });
}
