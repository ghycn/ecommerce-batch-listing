// 各平台商品页只读取能按商品编号核对的公开商品数据。
(() => {
  const host = location.hostname;
  const jd = /(^|\.)jd\.(com|hk)$|^item\.m\.jd\.com\.cn$/.test(host);
  const pdd = /(^|\.)(pinduoduo|yangkeduo)\.com$/.test(host);
  const text = (v) => (typeof v === 'string' ? v.trim().slice(0, 300) : '');
  const id = (v) =>
    typeof v === 'number' && !Number.isSafeInteger(v)
      ? ''
      : /^[1-9]\d{0,24}$/.test(v || '')
        ? String(v)
        : '';
  const array = (v) => (Array.isArray(v) ? v : []);
  const firstList = (...lists) => lists.find((v) => Array.isArray(v) && v.length) || [];
  const money = (v) => (/^\d{1,8}(?:\.\d{1,2})?$/.test(String(v)) ? String(v) : '');
  const cents = (v) => (/^\d{1,10}$/.test(String(v)) ? (Number(v) / 100).toFixed(2) : '');
  function image(src) {
    const v =
      typeof src === 'string'
        ? src
        : src?.url_list?.[0] ||
          src?.urlList?.[0] ||
          src?.url ||
          src?.imageUrl ||
          src?.image_url ||
          src?.imgUrl ||
          '';
    if (typeof v !== 'string' || v.length > 4096) return '';
    return jd && /^jfs\//.test(v) ? 'https://img10.360buyimg.com/n0/' + v : v;
  }
  function findTarget(roots, expected) {
    const seen = new Set();
    for (let i = 0; i < roots.length && i < 1200; i++) {
      const v = roots[i];
      if (!v || typeof v !== 'object' || seen.has(v)) continue;
      seen.add(v);
      const key = id(
        v.goodsID || v.goodsId || v.goods_id || v.product_id || v.productId || v.productID,
      );
      if (key && key !== expected) continue;
      if (
        key === expected &&
        (v.goodsName ||
          v.goods_name ||
          v.title ||
          v.product_name ||
          v.productName ||
          v.skus ||
          v.sku_list)
      )
        return v;
      for (const [k, child] of Object.entries(v)) {
        if (roots.length >= 1200) break;
        if (
          child &&
          typeof child === 'object' &&
          !/user|seller|recommend|review|comment|auth|session|coupon|trade|address|similar/i.test(k)
        )
          roots.push(child);
      }
    }
  }
  function currentProduct(key) {
    if (jd) {
      const p = window.pageConfig?.product;
      const opaque = location.pathname === '/product/' + key + '.html' && /[a-z_-]/i.test(key);
      if (!p || !id(p.skuid || p.skuId) || (!opaque && String(p.skuid || p.skuId) !== key)) return;
      return p;
    }
    const roots = pdd
      ? [
          window.rawData?.store?.initDataObj?.goods,
          window.rawData?.store?.goods,
          window.rawData?.store?.initDataObj,
        ]
      : [
          window._ROUTER_DATA?.loaderData,
          window.__INITIAL_STATE__?.product,
          window.__NEXT_DATA__?.props,
        ];
    for (const script of document.querySelectorAll(
      '#RENDER_DATA,#__NEXT_DATA__,script[type="application/json"]',
    )) {
      let raw = script.textContent;
      if (!raw || raw.length > 4000000) continue;
      try {
        if (/^%7B/i.test(raw)) raw = decodeURIComponent(raw);
        if (raw.includes(key))
          roots.push(JSON.parse(raw.replace(/(:\s*)(\d{16,25})(?=\s*[,}])/g, '$1"$2"')));
      } catch {}
    }
    return findTarget(roots, key);
  }
  function collect(key) {
    const p = currentProduct(key);
    if (!p) return;
    const path = jd
      ? array(p.cat)
      : [
          p.catID1 || p.catId1 || p.first_cid,
          p.catID2 || p.catId2 || p.second_cid,
          p.catID3 || p.catId3 || p.third_cid,
          p.catID4 || p.catId4,
        ];
    const categoryIds = path.map(id).filter(Boolean);
    const categoryId =
      id(p.categoryId || p.category_id || p.catID || p.catId || p.cat_id || p.leaf_category_id) ||
      categoryIds.at(-1) ||
      '';
    const category =
      [
        p.catName1 || p.first_cname,
        p.catName2 || p.second_cname,
        p.catName3 || p.third_cname,
        p.catName4,
      ]
        .map(text)
        .filter(Boolean)
        .join(' > ') || text(p.categoryName || p.category_name || p.catName);
    const gallery = array(p.goodsGallery || p.goods_gallery);
    const main = [
      ...firstList(p.images, p.pics, p.topGallery, p.top_gallery, p.product_images),
      ...gallery.filter((g) => Number(g.type) === 1),
      p.image,
      p.hdThumbUrl,
      p.thumbUrl,
    ]
      .map(image)
      .filter(Boolean)
      .slice(0, 12);
    const detail = [
      ...firstList(p.detailGallery, p.detail_gallery, p.description_images, p.detail_images),
      ...gallery.filter((g) => Number(g.type) === 2),
    ]
      .map(image)
      .filter(Boolean)
      .slice(0, 50);
    const attributes = array(p.goodsProperty || p.goods_property || p.properties)
      .map((o) => ({ name: text(o.name || o.key), value: text(o.value || o.val) }))
      .filter((o) => o.name && o.value)
      .slice(0, 80);
    const optionsById = new Map();
    for (const group of array(p.specs || p.spec_info?.specs || p.spec_list)) {
      for (const value of array(group.values || group.spec_values)) {
        const k = id(value.id || value.spec_id || value.value_id);
        if (k)
          optionsById.set(k, {
            name: text(group.name || group.spec_name),
            value: text(value.name || value.value),
            image: image(value.image || value.pic),
          });
      }
    }
    const variants = [];
    const skuRows = firstList(p.skus, p.sku_list, p.skuList, p.colorSize);
    const matchedIds = new Set();
    for (const row of skuRows.slice(0, 400)) {
      if (!row || typeof row !== 'object') continue;
      const sourceId = id(row.skuId || row.skuID || row.sku_id || row.skuid || row.id);
      if (!sourceId || matchedIds.has(sourceId)) continue;
      const specs = firstList(row.specs, row.spec_list, row.spec_detail);
      const ids = firstList(row.spec_ids, row.specIds);
      const mapped = ids.map((i) => optionsById.get(id(i)));
      let options = specs.map((v) => ({
        name: text(v.spec_key || v.specKey || v.name),
        value: text(v.spec_value || v.specValue || v.value),
      }));
      if (!options.length && mapped.every(Boolean))
        options = mapped.map((o) => ({ name: o.name, value: o.value }));
      if (jd)
        options = [
          { name: '颜色', value: text(row.Color || row.color) },
          { name: '尺码', value: text(row.Size || row.size) },
        ];
      if (!jd && options.some((o) => !o.name || !o.value)) continue;
      options = options.filter((o) => o.name && o.value);
      if (!options.length && text(row.specName || row.spec_name || row.sku_name))
        options = [{ name: '规格', value: text(row.specName || row.spec_name || row.sku_name) }];
      if (!options.length || options.length > 3) continue;
      const price =
        money(row.priceText || row.price_text) ||
        (pdd
          ? cents(row.groupPrice ?? row.group_price)
          : jd
            ? money(row.price)
            : cents(row.discount_price ?? row.price_in_cent));
      const stock = row.quantity ?? row.stock_num ?? row.stock;
      const perSku = image(
        row.thumbUrl ||
          row.thumb_url ||
          row.image ||
          row.imgPath ||
          row.pic ||
          row.sku_img ||
          row.sku_image ||
          row.spec_pic,
      );
      const mappedImage =
        mapped.every(Boolean) &&
        mapped.find(
          (o) => o.image && options.some((s) => s.name === o.name && s.value === o.value),
        );
      matchedIds.add(sourceId);
      variants.push({
        sourceId,
        options,
        price,
        sourceStock: /^\d{1,12}$/.test(String(stock)) ? String(stock) : '',
        image: perSku || mappedImage?.image || '',
        imageSource: perSku ? 'SKU 编号' : mappedImage ? '规格属性 · ' + mappedImage.name : '',
      });
    }
    return {
      itemId: key,
      sourceSku: jd ? id(p.skuid || p.skuId) : '',
      title: text(
        p.goodsName || p.goods_name || p.product_name || p.productName || p.title || p.name,
      ),
      categoryId,
      category,
      categoryIds: categoryIds.at(-1) === categoryId ? categoryIds : [],
      main,
      detail,
      attributes,
      variants,
      variantNote: skuRows.length > variants.length ? '部分规格未能按编号配对，请核对' : '',
      price: money(p.priceText || p.price_text),
    };
  }
  document.addEventListener(
    'goods-export-category',
    (event) => {
      if (
        event.target !== document.documentElement ||
        typeof event.detail !== 'string' ||
        (!id(event.detail) && !(jd && /^[a-zA-Z\d_-]{16,48}$/.test(event.detail)))
      )
        return;
      const result = collect(event.detail);
      if (result)
        event.target.dispatchEvent(
          new CustomEvent('goods-export-found', { detail: JSON.stringify(result) }),
        );
    },
    true,
  );
})();
