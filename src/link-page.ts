import { readJdPublic, type JdGallery } from './jd-public';
import type { LinkItem, SourcePlatform } from './product-links';
const imageHosts: Record<SourcePlatform, string[]> = {
  jd: ['360buyimg.com', 'jdcdn.com', 'jd.com'],
  tmall: ['alicdn.com', 'taobaocdn.com', 'tbcdn.cn', 'taobao.com'],
  taobao: ['alicdn.com', 'taobaocdn.com', 'tbcdn.cn', 'taobao.com', 'tmall.com'],
  pdd: ['pddpic.com', 'yangkeduo.com', 'pinduoduo.com'],
  douyin: [
    'ecombdimg.com',
    'douyinpic.com',
    'byteimg.com',
    'bytedance.com',
    'douyinstatic.com',
    'pstatp.com',
  ],
};
export function publicImageUrl(platform: SourcePlatform, raw: string): string | null {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  try {
    const u = new URL(raw.startsWith('//') ? 'https:' + raw : raw);
    if (
      !['https:', 'http:'].includes(u.protocol) ||
      u.username ||
      u.password ||
      u.port ||
      !imageHosts[platform].some((host) => u.hostname === host || u.hostname.endsWith('.' + host))
    )
      return null;
    u.protocol = 'https:';
    return u.href;
  } catch {
    return null;
  }
}

export type PageProduct = Omit<
  LinkItem,
  'platform' | 'goodsId' | 'main' | 'detail' | 'variants'
> & {
  main: string[];
  detail: string[];
  variants: {
    options: { name: string; value: string }[];
    price: string;
    image?: string;
    imageSource?: string;
    priceSource?: string;
    sourceId?: string;
    sourceStock?: string;
  }[];
  jdGallery?: JdGallery;
  hasCategoryNavigation?: boolean;
  video?: string;
  blocked?: string;
};
// 只向页面注入固定的两个纯读取函数，不插入来自页面或用户的程序文本。
export function productPageScript(allowPartial = false) {
  return (
    '(' +
    readProductPage.toString() +
    ')(document,' +
    !!allowPartial +
    ',(' +
    readJdPublic.toString() +
    '))'
  );
}
export function readProductPage(
  doc: Document = document,
  allowPartial = false,
  jdReader?: typeof readJdPublic,
): PageProduct {
  const text = (v: unknown, max = 200) =>
    typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
  const price = (v: unknown) => {
    const s = String(v ?? '')
      .trim()
      .replace(/^[¥￥]\s*/, '')
      .replace(/,/g, '');
    return /^\d{1,8}(?:\.\d{1,2})?$/.test(s) && Number(s) > 0 ? s : '';
  };
  const many = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, 101) : v ? [v] : []);
  const object = (v: unknown): Record<string, unknown> =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const query = (s: string) => doc.querySelector(s);
  const meta = (name: string) =>
    text(
      query(`meta[property="${name}"],meta[name="${name}"],meta[itemprop="${name}"]`)?.getAttribute(
        'content',
      ),
      4096,
    );
  const first = (selectors: string[]) => {
    for (const selector of selectors) {
      const value = text(query(selector)?.textContent);
      if (value) return value;
    }
    return '';
  };
  const empty: PageProduct = {
    title: '',
    brand: '',
    price: '',
    main: [],
    detail: [],
    variants: [],
    warnings: [],
  };
  const title = text(doc.title);
  const notice = (doc.body?.innerText || '').trim().slice(0, 400);
  if (/宝贝不存在|商品不存在|可能已下架|商品已下架|该商品已失效/.test(notice))
    return { ...empty, blocked: '平台提示商品不存在或已下架，请检查商品链接' };
  if (/抖音APP扫码|进入抖音查看商品/.test(notice))
    return { ...empty, blocked: '页面要求进入抖音 App 查看商品，当前网页未提供商品详情' };
  if (
    /安全验证|访问验证|请先登录|验证码|登录淘宝|用户登录|请登录|页面不存在|访问受限|安全中心/.test(
      title,
    ) ||
    /请完成下方验证|请完成安全验证|拖动滑块完成|请先登录后查看|商品已下架|宝贝不存在|商品不存在|可能已下架|该商品已失效/.test(
      notice,
    )
  )
    return {
      ...empty,
      blocked: '页面需要登录或验证，请在原平台正常完成，或导入已授权的商品资料包',
    };

  const warnings: string[] = [];
  const currentId = (() => {
    try {
      const u = new URL(doc.location.href);
      return u.searchParams.get('goods_id') || u.searchParams.get('id') || '';
    } catch {
      return '';
    }
  })();
  const skuId = (v: unknown) =>
    typeof v === 'number' && !Number.isSafeInteger(v) ? '' : String(v ?? '');
  const productId = (v: Record<string, unknown>) =>
    skuId(v.goods_id || v.goodsId || v.itemId || v.item_id);
  const compatible = (v: Record<string, unknown>) => {
    if (!currentId) return true;
    if (productId(v) && productId(v) !== currentId) return false;
    if (typeof v.url === 'string') {
      try {
        const url = new URL(v.url, doc.location.href);
        const id = url.searchParams.get('goods_id') || url.searchParams.get('id');
        if (id && id !== currentId) return false;
      } catch {
        return false;
      }
    }
    return true;
  };
  const breadcrumbPaths = new Set<string>();
  const sameItem = (href: unknown) => {
    if (!currentId || typeof href !== 'string' || !href) return false;
    try {
      const origin = new URL(doc.location.href),
        target = new URL(href, origin);
      const key = origin.searchParams.has('goods_id') ? 'goods_id' : 'id';
      return (
        !target.username &&
        !target.password &&
        target.origin === origin.origin &&
        target.pathname === origin.pathname &&
        target.searchParams.getAll(key).length === 1 &&
        target.searchParams.get(key) === currentId
      );
    } catch {
      return false;
    }
  };
  const readCrumbs = (node: Record<string, unknown>) => {
    if (!currentId || node['@type'] !== 'BreadcrumbList' || !Array.isArray(node.itemListElement))
      return;
    const rows = node.itemListElement;
    if (
      rows.length < 3 ||
      rows.length > 10 ||
      !rows.every((v, i) => Number(object(v).position) === i + 1)
    )
      return;
    const last = object(rows.at(-1)),
      item = object(last.item);
    if (!sameItem(item['@id'] || item.url || last.item || last.url)) return;
    const names = rows
      .slice(0, -1)
      .map((v) => text(object(v).name || object(object(v).item).name, 100));
    if (/^(首页|淘宝网?|天猫|拼多多|全部分类)$/.test(names[0])) names.shift();
    if (
      names.length < 2 ||
      names.some(
        (v) =>
          !v || v.length > 60 || /[<>]|https?:|推荐|首页|旗舰店|品牌馆|店铺|登录|^\d+$/.test(v),
      )
    )
      return;
    breadcrumbPaths.add(names.join(' > '));
  };
  let product: Record<string, unknown> = {};
  for (const node of Array.from(doc.querySelectorAll('script[type="application/ld+json"]')).slice(
    0,
    12,
  )) {
    const json = node.textContent || '';
    if (!json || json.length > 1024 * 1024) continue;
    try {
      const root = JSON.parse(json);
      const entries = [
        ...many(root),
        ...many(object(root)['@graph']),
        ...many(object(root).mainEntity),
      ].map(object);
      for (const entry of entries) readCrumbs(entry);
      const found = entries.find(
        (entry) =>
          compatible(entry) &&
          many(entry['@type']).some((t) =>
            /^(?:https?:\/\/schema\.org\/)?Product(?:Group)?$/.test(String(t)),
          ),
      );
      if (found && (!Object.keys(product).length || sameItem(found.url))) product = found;
    } catch {
      /* 某些页面含有损坏的结构化数据，继续读取页面可见区域。 */
    }
  }
  // 仅解析页面内明确的商品 JSON 片段，不执行任何脚本文本。
  const chunks: { fields: Record<string, unknown>; bound: boolean }[] = [];
  let otherGoods = false;
  for (const node of Array.from(doc.querySelectorAll('script:not([src])')).slice(0, 100)) {
    const raw = node.textContent || '';
    if (
      raw.length > 4_000_000 ||
      !/(?:skuBase|skuCore|groupProps|goodsGallery|goodsName|goods_name|product_info|sku_list|skuList|topGallery|top_gallery|detailGallery|detail_gallery|itemId)/.test(
        raw,
      )
    )
      continue;
    const fields: Record<string, unknown> = {};
    for (const key of ['skuBase', 'skuCore', 'groupProps', 'item', 'goods', 'product_info']) {
      if (fields[key]) continue;
      const match = new RegExp('"' + key + '"\\s*:\\s*([\\[{])').exec(raw);
      if (!match) continue;
      const start = match.index + match[0].length - 1;
      let depth = 0,
        quoted = false;
      for (let i = start; i < raw.length; i++) {
        const ch = raw[i];
        if (quoted && ch === '\\') {
          i++;
          continue;
        }
        if (ch === '"') quoted = !quoted;
        if (quoted) continue;
        if (ch === '[' || ch === '{') depth++;
        if ((ch === ']' || ch === '}') && --depth === 0) {
          try {
            fields[key] = JSON.parse(raw.slice(start, i + 1));
          } catch {}
          break;
        }
      }
    }
    const entities = [fields.goods, fields.product_info, fields.item].filter(Boolean).map(object);
    if (entities.some((v) => !compatible(v))) {
      otherGoods = true;
      continue;
    }
    chunks.push({ fields, bound: !!currentId && entities.some((v) => productId(v) === currentId) });
  }
  // 含推荐商品时只接受可绑定到当前编号的数据块，避免单独遗留的价格表混到另一件 SKU。
  const fields: Record<string, unknown> = {};
  for (const chunk of chunks.sort((a, b) => Number(b.bound) - Number(a.bound))) {
    if (otherGoods && !chunk.bound) continue;
    for (const [k, v] of Object.entries(chunk.fields)) {
      if (!Object.hasOwn(fields, k)) fields[k] = v;
    }
  }
  const entities = [fields.goods, fields.product_info, fields.item].filter(Boolean).map(object);
  const goods = entities.find((v) => currentId && productId(v) === currentId) || entities[0] || {};
  const pathOf = (raw: unknown) => {
    const values = Array.isArray(raw)
      ? raw.map((entry) =>
          text(object(entry).name || object(entry).catName || object(entry).cat_name || entry, 80),
        )
      : text(raw, 380).split(/\s*(?:>+|＞|→|»|\|)\s*/);
    if (
      !values.length ||
      values.length > 8 ||
      values.some(
        (v) =>
          !v ||
          v.length > 80 ||
          /^[\d,;\s]+$|https?:|[<>]|未分类|未知|推荐|全部商品|默认分类/i.test(v),
      )
    )
      return '';
    return values.join(' > ');
  };
  const sourceCategory = [
    goods.categoryPath,
    goods.category_path,
    goods.catNamePath,
    goods.cat_name_path,
    goods.categoryName,
    goods.catName,
    goods.cat_name,
    goods.category_name,
    product.category,
    meta('product:category'),
    breadcrumbPaths.size === 1 ? [...breadcrumbPaths][0] : '',
  ]
    .map(pathOf)
    .find(Boolean);
  const cid = String(goods.categoryId || goods.catId || goods.cat_id || goods.category_id || '');
  const sourceCategoryId = /^[1-9]\d{0,19}$/.test(cid) ? cid : '';
  const attrs = new Map<string, string>();
  const attribute = (name: unknown, value: unknown) => {
    const k = text(name, 100),
      v = text(value, 500);
    if (k && v && attrs.size < 100 && !attrs.has(k)) attrs.set(k, v);
  };
  for (const entry of Array.from(
    doc.querySelectorAll<HTMLElement>('.goods-base .item, .goods-parameters .item'),
  )) {
    const [label, value] = entry.innerText.split('\n').map((s) => s.trim());
    if (!['商品编号', '店铺'].includes(label)) attribute(label, value);
  }
  for (const group of many(fields.groupProps))
    for (const entries of Object.values(object(group)))
      for (const row of many(entries))
        for (const [k, v] of Object.entries(object(row))) attribute(k, v);
  for (const entry of many(
    product.additionalProperty || goods.goodsProperty || goods.goods_property || goods.props,
  )) {
    const o = object(entry);
    const values = many(o.values)
      .map((v) => text(object(v).value || v, 120))
      .filter(Boolean);
    attribute(o.name || o.key, o.value || o.val || values.join('、'));
  }
  for (const el of Array.from(
    doc.querySelectorAll(
      '#parameter2 li, .p-parameter li, .attributes-list li, [class*="attributeItem"], [class*="paramItem"], [class*="ParamItem"], [class*="attrsItem"], [class*="infoItem"]',
    ),
  ).slice(0, 100)) {
    const parts = text(el.textContent, 600).match(/^([^：:]{1,30})[：:]\s*(.+)$/);
    if (parts) attribute(parts[1], parts[2]);
    else if (el.children.length === 2)
      attribute(el.children[0].textContent, el.children[1].textContent);
  }
  const images = (selector: string, max: number) => {
    const list: string[] = [];
    for (const el of Array.from(doc.querySelectorAll<HTMLImageElement>(selector)).slice(
      0,
      max * 2,
    )) {
      if (
        el.closest?.(
          'aside,footer,[class*="recommend" i],[class*="related" i],[class*="advert" i],[class*="comment" i],[class*="review-" i]',
        )
      )
        continue;
      let url =
        el.getAttribute('data-ks-lazyload') ||
        el.getAttribute('data-src') ||
        el.getAttribute('data-lazy-src') ||
        el.getAttribute('data-origin') ||
        el.getAttribute('data-url') ||
        el.currentSrc ||
        el.src;
      const jd = el.src?.match(
        /^https:\/\/(img\d+\.360buyimg\.com)\/n\d+\/(?:s\d+x\d+_)?(jfs\/[^?]+)$/i,
      );
      if (jd && selector.includes('#spec-list')) url = 'https://' + jd[1] + '/n0/' + jd[2];
      if (url && !url.startsWith('data:') && !list.includes(url)) list.push(text(url, 4096));
    }
    return list.slice(0, max);
  };
  const galleryUrl = (value: unknown) => {
    const img = object(value);
    return text(
      img.url || img.imageUrl || img.image_url || img.imgUrl || img.img_url || img.picUrl || value,
      4096,
    );
  };
  const sourceMain = many(
    goods.images || goods.topGallery || goods.top_gallery || goods.imgs || goods.pic,
  )
    .map(galleryUrl)
    .filter(Boolean);
  const main =
    sourceMain.length && currentId && productId(goods) === currentId
      ? [...new Set(sourceMain)]
      : [
          ...new Set(
            [
              ...sourceMain,
              ...many(product.image).map((img) =>
                text(object(img).url || object(img).contentUrl || img, 4096),
              ),
              meta('og:image'),
              meta('image'),
              ...images(
                '#spec-img, #spec-list img, .preview-list img, #J_ImgBooth, #J_UlThumb img, [class*="mainPic"] img, [class*="mainImg"] img, [class*="MainImage"] img, [class*="gallery"] img, [class*="Gallery"] img, [class*="swiper"] img, [class*="carousel"] img, [class*="goods-image"] img, [class*="product-image"] img',
                61,
              ),
            ].filter(Boolean),
          ),
        ];
  // 明确的详情相册顺序优先。懒加载 DOM 常只显示正在浏览的几张。
  const gallery = many(
    goods.detailGallery || goods.detail_gallery || goods.detailImages || goods.detail_images,
  );
  const supplied = gallery.map(galleryUrl).filter(Boolean);
  if (supplied.length !== gallery.length) warnings.push('来源详情图未能读取完整，请核对图片顺序');
  const detail = supplied.length
    ? [...new Set(supplied)]
    : images(
        '#detail-content img, #J-detail-content img, .ssd-module img, #description img, #J_DivItemDesc img, [class*="descV8"] img, [class*="detailContent"] img, [class*="detail-content"] img, [class*="goods-detail"] img, [class*="product-detail"] img, [class*="detailImg"] img, [class*="detail-img"] img',
        61,
      );
  if (main.length > 60 || detail.length > 60) warnings.push('来源相册超过 60 张，请核对图片取舍');
  if (!detail.length && !/\.jd\./i.test(doc.location?.hostname || ''))
    warnings.push('未能读取详情图，请核对来源详情页');
  const titleText =
    text(product.name) ||
    text(meta('og:title')) ||
    first([
      '.sku-name-title',
      '[itemprop="name"]',
      '[class*="mainTitle"]',
      '[class*="ItemTitle"]',
      '[class*="goodsName"]',
      '[class*="goods-title"]',
      '[class*="product-title"]',
      '[class*="productTitle"]',
      '.sku-name',
      '#J_Title h3',
      'h1',
    ]) ||
    (main.length ? title : '');
  let name = (text(goods.title || goods.goodsName || goods.goods_name || goods.name) || titleText)
    .replace(/\s*[-–_|]\s*(?:淘宝网?|天猫.*|拼多多|抖音商城|抖音电商|抖音|京东.*)\s*$/, '')
    .trim();
  if (
    !name ||
    /^(淘宝网?|天猫|拼多多(?:商城|APP下载)?|抖音商城|抖音|商品详情|登录|加载中|安全验证|打开APP|京东商城|京东)$/.test(
      name,
    ) ||
    /^https?:\/\//.test(name)
  ) {
    // 仅供本机扩展补读标题时保留已取得的价格、规格和原图。验证页仍在上方退出。
    if (!allowPartial) return empty;
    name = '';
  }
  const offerPrice = (v: unknown) => {
    const o = object(v);
    if (o.priceCurrency && o.priceCurrency !== 'CNY' && o.priceCurrency !== 'RMB') return '';
    return price(o.price);
  };
  const offers = many(product.offers);
  const visiblePrice = first([
    '[itemprop="price"]',
    '[class*="priceText"]',
    '.summary-price .price',
    '[class*="product-price"]',
    '[class*="goods-price"]',
    '[class*="priceValue"]',
  ]);
  const structuredPrice =
    (offers.length === 1 ? offerPrice(offers[0]) : '') ||
    price(meta('product:price:amount')) ||
    price(meta('price'));
  const amount = structuredPrice || price(visiblePrice);
  const variants: PageProduct['variants'] = [];
  const seen = new Set<string>();
  const add = (
    options: { name: string; value: string }[],
    amount: string,
    image?: string,
    sourceId?: string,
  ) => {
    const key = JSON.stringify(options);
    if (!options.length || seen.has(key)) return;
    seen.add(key);
    variants.push({
      options,
      price: amount,
      ...(image ? { image } : {}),
      ...(sourceId ? { sourceId } : {}),
    });
  };
  const props = new Map<string, { name: string; value: string; image: string }>();
  for (const prop of many(object(fields.skuBase).props).map(object)) {
    for (const v of many(prop.values).map(object))
      props.set(String(prop.pid) + ':' + v.vid, {
        name: text(prop.name, 50),
        value: text(v.name, 100),
        image: text(v.image, 4096),
      });
  }
  const skuInfo = object(object(fields.skuCore).sku2info);
  const skuRows = object(fields.skuBase).skus || goods.skus || goods.sku_list || goods.skuList;
  for (const row of (Array.isArray(skuRows) ? skuRows.slice(0, 401) : []).map(object)) {
    const path = text(row.propPath)
      .split(';')
      .filter(Boolean)
      .map((k) => props.get(k));
    if (path.some((p) => !p)) continue;
    const options = path.length
      ? path.map((p) => ({ name: p!.name, value: p!.value }))
      : many(row.specs)
          .map(object)
          .map((v) => ({
            name: text(v.spec_key || v.specKey || v.name, 50),
            value: text(v.spec_value || v.specValue || v.value, 100),
          }));
    const sourceId = skuId(row.skuId || row.sku_id);
    const hasNoSpecs = Array.isArray(row.specs) && row.specs.length === 0;
    const baseProps = object(fields.skuBase).props;
    const emptyPath = row.propPath === '' && Array.isArray(baseProps) && baseProps.length === 0;
    const explicitSingle =
      currentId &&
      productId(goods) === currentId &&
      Array.isArray(skuRows) &&
      skuRows.length === 1 &&
      /^[1-9]\d{0,24}$/.test(sourceId) &&
      (hasNoSpecs || emptyPath) &&
      !props.size &&
      !doc.querySelector(
        '[class*="skuItemWrapper"],.tb-prop,[class*="sku-group"],[class*="spec-group"],[class*="skuGroup"]',
      );
    if (
      (!options.length && !explicitSingle) ||
      options.length > 2 ||
      options.some((o) => !o.name || !o.value)
    )
      continue;
    if (!sourceId && (row.skuId || row.sku_id)) warnings.push('未能解析完整 SKU 编号，请核对组合');
    const info = object(skuInfo[sourceId]);
    const image =
      path.find((v) => v?.image)?.image || text(row.thumbUrl || row.thumb_url || row.image, 4096);
    // 只接受明文元价或字段明确标注“分”的数值，不能按数值大小推算单位。
    const prices = [
      object(info.price).priceText,
      row.priceText,
      row.price_text,
      row.groupPriceText,
      row.group_price_text,
    ]
      .map(price)
      .filter(Boolean);
    const fen =
      row.groupPriceFen ??
      row.group_price_fen ??
      row.priceInFen ??
      row.price_in_fen ??
      row.priceFen ??
      row.price_fen;
    if (/^\d{1,10}$/.test(String(fen)) && Number(fen) > 0)
      prices.push((Number(fen) / 100).toFixed(2));
    const conflict = new Set(prices.map(Number)).size > 1;
    if (conflict) warnings.push('同一 SKU 的售价不一致，请核对活动价和原价');
    variants.push({ options, price: conflict ? '' : prices[0] || '', image, sourceId });
  }
  if (Array.isArray(skuRows) && skuRows.length > variants.length && skuRows.length > 1)
    warnings.push('来源部分规格未能解析，请核对 SKU 数量和维度');
  const children = many(product.hasVariant);
  if (!variants.length)
    for (const row of children.length ? children : offers.length > 1 ? offers : []) {
      const child = object(row);
      const options = [
        { name: '颜色', value: text(child.color, 100) },
        { name: '尺码', value: text(child.size, 100) },
      ].filter((o) => o.value);
      const label = text(child.name, 100);
      if (!options.length && label && label !== name) options.push({ name: '款式', value: label });
      add(
        options,
        offerPrice(many(child.offers)[0]) || offerPrice(child),
        text(many(child.image)[0], 4096),
        typeof child.sku === 'number' && Number.isSafeInteger(child.sku)
          ? String(child.sku)
          : text(child.sku, 80),
      );
    }
  if (!variants.length) {
    const groups = Array.from(
      doc.querySelectorAll(
        '[class*="skuItemWrapper"], .tb-prop, [class*="sku-group"], [class*="spec-group"], [class*="skuGroup"]',
      ),
    ).slice(0, 4);
    if (groups.length === 1) {
      const label =
        text(groups[0].querySelector('[class*="label"],[class*="Label"],dt')?.textContent, 50) ||
        '款式';
      const values = groups[0].querySelectorAll(
        '[class*="valueItem"], [class*="ValueItem"], [data-value], [role="option"]',
      );
      for (const el of Array.from(values).slice(0, 101)) {
        const value = text(el.getAttribute('title') || el.textContent, 100);
        if (value) add([{ name: label, value }], '', el.querySelector('img')?.src);
      }
    }
    if (groups.length > 1) warnings.push('多组规格未公开具体组合，请按实物补齐');
  }
  const order = variants[0]?.options.map((o) => o.name) || [];
  for (const v of variants) {
    if (
      v.options.length === order.length &&
      new Set(order).size === order.length &&
      order.every((name) => v.options.filter((o) => o.name === name).length === 1)
    )
      v.options = order.map((name) => v.options.find((o) => o.name === name)!);
  }
  if (
    variants.length > 400 ||
    variants.some(
      (v) => v.options.map((o) => o.name).join() !== variants[0].options.map((o) => o.name).join(),
    )
  ) {
    variants.length = 0;
    warnings.push('来源规格过多或维度不一，请手动核对');
  }
  if (!variants.length) warnings.push('未识别完整规格，暂用默认规格');
  if (variants.length ? variants.some((v) => !v.price) : !amount) warnings.push('请补齐售价');
  const parsed: PageProduct = {
    ...(sourceCategory ? { sourceCategory, categorySource: '商品页结构化类目' } : {}),
    ...(sourceCategoryId ? { sourceCategoryId } : {}),
    title: name,
    brand: text(
      goods.brandName ||
        goods.brand_name ||
        object(goods.brand).name ||
        goods.brand ||
        object(product.brand).name ||
        product.brand ||
        attrs.get('品牌') ||
        meta('brand'),
      100,
    ),
    attributes: [...attrs].map(([name, value]) => ({ name, value })),
    price: amount,
    main: main.slice(0, 60),
    detail: detail.slice(0, 60),
    variants,
    warnings,
  };
  if (
    ['item.jd.com', 'item.jd.hk', 'item.m.jd.com', 'item.m.jd.hk', 'item.m.jd.com.cn'].includes(
      doc.location?.hostname,
    )
  )
    return (jdReader ?? readJdPublic)(doc, parsed, structuredPrice);
  return parsed;
}
