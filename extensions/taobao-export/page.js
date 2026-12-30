// 独立的扩展脚本访问不到 React 绑定的数据。在页面上下文只返回本卡片的商品字段。
(() => {
  const digits = (value) => (/^[1-9]\d{0,19}$/.test(value) ? String(value) : '');
  const image = (v) => {
    const url = typeof v === 'string' ? v : v?.url || v?.imageUrl || v?.src;
    return typeof url === 'string' && url.length <= 4096 ? url : '';
  };
  const text = (v) => (typeof v === 'string' ? v.trim().slice(0, 150) : '');
  // 规格图片按 pid:vid 和 propPath 连接。展示顺序、价格顺序和 SKU 顺序可能不同。
  function readVariants(base, record) {
    if (!Array.isArray(base?.skus) || !Array.isArray(base.props) || !base.skus.length) return;
    if (base.skus.length > 400 || base.props.length > 3) {
      record.variantNote = '商品规格超过导出范围，需另行核对';
      return;
    }
    const options = new Map();
    for (const group of base.props) {
      if (!Array.isArray(group?.values) || !text(group.name)) continue;
      for (const v of group.values.slice(0, 400)) {
        if (group.pid == null || v?.vid == null || !text(v.name)) continue;
        options.set(group.pid + ':' + v.vid, {
          name: text(group.name),
          value: text(v.name),
          image: image(v.image || v.imageUrl),
        });
      }
    }
    const rows = [];
    const seen = new Set();
    for (const row of base.skus) {
      const sourceId = digits(row?.skuId);
      const keys = text(row?.propPath).split(';').filter(Boolean);
      if (
        !sourceId ||
        seen.has(sourceId) ||
        !keys.length ||
        keys.length !== base.props.length ||
        new Set(keys.map((k) => k.split(':')[0])).size !== keys.length ||
        keys.some((k) => !options.has(k))
      )
        continue;
      seen.add(sourceId);
      const matched = keys.map((k) => options.get(k));
      const perSku = image(row.image || row.imageUrl);
      const shown = matched.find((v) => v.image);
      rows.push({
        sourceId,
        options: matched.map(({ name, value }) => ({ name, value })),
        image: perSku || shown?.image || '',
        imageSource: perSku ? 'SKU 编号' : shown ? '规格属性 · ' + shown.name : '',
      });
    }
    if (rows.length) record.variants = rows;
    if (base.props.length && rows.length !== base.skus.length)
      record.variantNote = '部分规格未能按属性编号配对，请核对';
  }
  function fields(item, expectedId, detail = false) {
    if (!item || typeof item !== 'object') return;
    const id = digits(item.item_id || item.itemId || item.auctionId || item.nid);
    if ((!id && !detail) || (expectedId && id && id !== expectedId)) return;
    const path = typeof item.categoryp === 'string' ? item.categoryp.trim().split(/\s+/) : [];
    const categoryIds = path.length <= 12 && path.every(digits) ? path : [];
    const categoryId =
      digits(
        item.leafCategory ||
          item.leafCategoryId ||
          item.leafCatId ||
          item.categoryId ||
          item.category_id ||
          item.catId ||
          item.cat_id,
      ) ||
      categoryIds.at(-1) ||
      '';
    const label = item.categoryPath || item.categoryName || item.catName;
    const category = typeof label === 'string' ? label.slice(0, 200) : '';
    if (detail && !categoryId && !category) return;
    const result = {
      itemId: id || expectedId,
      categoryId,
      category,
      categoryIds: categoryIds.at(-1) === categoryId ? categoryIds : [],
    };
    if (!detail) {
      const link = typeof item.auctionURL === 'string' ? item.auctionURL : '';
      result.tmall = /^(?:https?:)?\/\/detail\.tmall\.com\//.test(link);
      if (typeof item.pic_path === 'string') result.image = item.pic_path.slice(0, 2048);
    }
    return result;
  }

  function read(node, id) {
    if (['s.taobao.com', 'list.tmall.com'].includes(location.hostname)) {
      if (node.tagName !== 'A') return;
      const key = Object.keys(node).find(
        (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
      );
      let fiber = node[key];
      for (let i = 0; fiber && i < 10; i++, fiber = fiber.return) {
        const props = fiber.memoizedProps;
        const data = props?.data;
        for (const obj of [data, data?.item, props?.item, props?.auction]) {
          const result = fields(obj, id);
          if (result) return result;
        }
      }
    } else {
      const query = new URL(location.href).searchParams;
      if (!id || (query.get('id') || query.get('itemId')) !== id) return;
      const res = window.__ICE_APP_CONTEXT__?.loaderData?.home?.data?.res;
      if (res?.item?.itemId && String(res.item.itemId) !== id)
        return { itemId: id, mismatch: true };
      const record = { itemId: id };
      // 同一商品可能同时有竖版相册和商品主轮播，优先使用主轮播。
      const gallery = res?.componentsVO?.headImageVO?.images;
      if (Array.isArray(gallery)) record.main = gallery.slice(0, 12).map(image).filter(Boolean);
      readVariants(res?.skuBase, record);
      for (const item of [
        res?.item,
        res?.params?.trackParams,
        res?.params?.globalParams,
        res?.componentsVO?.xsRedPacketParamVO?.xsRedPocketParams,
        window.g_config?.item,
      ]) {
        const result = fields(item, id, true);
        if (result) {
          Object.assign(record, result);
          break;
        }
      }
      // 按 SKU 编号取展示价格和数量，不传递完整详情对象。
      const bySku = res?.skuCore?.sku2info;
      if (bySku && typeof bySku === 'object') {
        record.skus = [];
        for (const [sku, info] of Object.entries(bySku).slice(0, 401)) {
          if (!/^\d{1,24}$/.test(sku)) continue;
          const stock = String(info?.quantity ?? '');
          const price = String(info?.price?.priceText ?? '');
          record.skus.push({
            sku,
            stock: /^\d{1,12}$/.test(stock) ? stock : '',
            price: /^\d{1,8}(?:\.\d{1,2})?$/.test(price) ? price : '',
          });
        }
      }
      return record;
    }
  }

  document.addEventListener(
    'goods-export-category',
    (e) => {
      if (typeof e.detail !== 'string' || (e.detail && !/^\d{5,20}$/.test(e.detail))) return;
      const value = read(e.target, e.detail);
      if (value)
        e.target.dispatchEvent(
          new CustomEvent('goods-export-found', { detail: JSON.stringify(value) }),
        );
    },
    true,
  );
})();
