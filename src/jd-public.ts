import type { PageProduct } from './link-page';

export type JdGallery = { url: string; modules: string[]; sku: string };

// 与 readProductPage 一起序列化到商品页。只读公开 DOM，不运行商家的脚本或点击切换规格。
export function readJdPublic(
  doc: Document,
  base: PageProduct,
  structuredPrice: string,
): PageProduct {
  const text = (raw: string | null | undefined) => raw?.replace(/\s+/g, ' ').trim() || '';
  const money = (raw: string | null | undefined) => {
    const value = text(raw)
      .replace(/^[¥￥]\s*/, '')
      .replace(/^(\d{1,3}(?:,\d{3})+)(?=\.|$)/, (s) => s.replace(/,/g, ''));
    return /^\d{1,8}(?:\.\d{1,2})?$/.test(value) && Number(value) > 0 ? value : '';
  };
  const id = (v: string | null | undefined) => (v && /^[1-9]\d{4,23}$/.test(v) ? v : '');
  // preview-wrap 同时包住主图和商品介绍，不能按 review 的任意子串排除。
  const unrelated =
    '[hidden],[aria-hidden=true],aside,footer,[role=dialog],.ssd-good-item,.ssd-good-img,[class*="recommend" i],[class*="related" i],[class*="comment" i],[class^="review" i],[class*=" review" i],[class*="-review" i],[class*="_review" i],[class*="buyerReview" i],#quality-life';
  const shown = (el: Element) => {
    if (el.closest(unrelated) || !el.getClientRects().length) return false;
    const css = doc.defaultView?.getComputedStyle(el);
    return !css || (css.visibility === 'visible' && css.display !== 'none' && css.opacity !== '0');
  };
  const elements = (root: ParentNode, selector: string) =>
    Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(shown);
  const ids = new Set<string>();
  const addId = (v: string | undefined | null) => {
    if (id(v)) ids.add(id(v));
  };
  const page = new URL(doc.location.href);
  addId(page.pathname.match(/^\/(?:product\/|ware\/view\/)?(\d+)\.html?\/?$/i)?.[1]);
  for (const key of ['wareId', 'skuId']) for (const v of page.searchParams.getAll(key)) addId(v);
  for (const el of elements(doc, '.sku-name .J-follow[data-id], .sku-name .collect[data-id]'))
    addId(el.dataset.id);
  for (const el of elements(doc, '.goods-base .item, .goods-parameters .item')) {
    addId(text(el.innerText).match(/^商品编号\s*[：:]?\s*(\d+)$/)?.[1]);
  }
  const photo = doc.querySelector<HTMLImageElement>('#spec-img');
  const imageSku = id(photo?.closest('[id^="main-img-"]')?.id.match(/^main-img-(\d+)$/)?.[1]);
  addId(imageSku);
  for (const tag of Array.from(doc.querySelectorAll('meta[name="mobile-agent"]'))) {
    addId(
      tag
        .getAttribute('content')
        ?.match(/url=(?:https:)?\/\/item\.m\.jd\.com\/product\/(\d+)\.html(?:\?|$)/i)?.[1],
    );
  }
  const mismatch = (): PageProduct => ({
    title: '',
    brand: '',
    main: [],
    detail: [],
    variants: [],
    price: '',
    warnings: [],
    blocked: '京东商品编号与页面信息不一致，请核对原链接',
  });
  if (ids.size > 1) return mismatch();
  const sourceSku = Array.from(ids)[0] || '';
  const warnings = base.warnings.filter(
    (w) => w !== '未识别完整规格，暂用默认规格' && w !== '请补齐售价',
  );
  const priceNodes = elements(
    doc,
    '.itemInfo-wrap .price-seo .price-box .value, #summary-price .p-price .price, .itemInfo-wrap .summary-price .p-price .price, #jd-price, #J-summary-price .p-price .price, main > .priceValue, .itemInfo-wrap .priceValue, .itemInfo-wrap .product-price',
  );
  const prices = new Map<number, string>();
  for (const el of priceNodes) {
    const bound = el.closest<HTMLElement>('[data-sku],[data-sku-id]');
    const claimed = id(bound?.dataset.sku || bound?.dataset.skuId);
    if (claimed && claimed !== sourceSku) continue;
    const value = money(el.innerText);
    if (value && value.length > (prices.get(Number(value))?.length ?? 0))
      prices.set(Number(value), value);
  }
  let amount = priceNodes.length
    ? prices.size === 1
      ? Array.from(prices.values())[0]
      : ''
    : structuredPrice;
  if (prices.size > 1) warnings.push('同款公开标价存在冲突，请核对原页面');
  const image = (el: HTMLImageElement | null) => {
    if (!el) return '';
    const raw =
      [
        'data-lazyload',
        'data-lazy-img',
        'data-ks-lazyload',
        'data-lazy-src',
        'data-src',
        'data-original',
        'data-origin',
        'data-url',
        'src',
      ]
        .map((k) => el.getAttribute(k))
        .find((v) => v && !v.startsWith('data:')) || el.currentSrc;
    if (!raw || raw.length > 4096) return '';
    if (/^jfs\//i.test(raw)) return 'https://img10.360buyimg.com/n0/' + raw;
    return raw.startsWith('//') ? 'https:' + raw : raw;
  };
  // 分享图和结构化数据可能排在主图之前，按 #spec-img 自己的路径匹配原图。
  const boundPhoto = image(photo).replace(
    /^(https:\/\/img\d+\.360buyimg\.com)\/n\d+\/(?:s\d+x\d+_)?(jfs\/[^?]+)$/i,
    '$1/n0/$2',
  );
  const currentImage = sourceSku && imageSku === sourceSku && boundPhoto ? boundPhoto : undefined;
  const variants: PageProduct['variants'] = [];
  const groups = elements(
    doc,
    '#choose-attrs [id^="choose-attr-"], #choose-attrs .li, #choose-color, #choose-version',
  ).filter((group) => group.querySelector('.item[data-sku],.item[data-sku-id]'));
  const uniqueGroups = groups.filter(
    (group) => !groups.some((other) => other !== group && group.contains(other)),
  );
  const options = uniqueGroups.map((group) => {
    const name =
      text(group.querySelector('.dt')?.textContent)
        .replace(/^选择\s*/, '')
        .replace(/[：:]\s*$/, '')
        .trim()
        .slice(0, 50) || '规格';
    return elements(group, '.item[data-sku],.item[data-sku-id]')
      .slice(0, 401)
      .map((el) => {
        const sourceId = id(el.dataset.sku || el.dataset.skuId);
        const value = text(el.dataset.value || el.title || el.innerText);
        const ownPrice = money(
          el.dataset.price || el.querySelector<HTMLElement>('.price')?.innerText,
        );
        return {
          option: { name, value },
          sourceId,
          selected: el.classList.contains('selected') || el.getAttribute('aria-checked') === 'true',
          price: ownPrice || (sourceId === sourceSku ? amount : ''),
          image:
            image(el.querySelector('img')) || (sourceId === sourceSku ? currentImage : undefined),
        };
      });
  });
  const validOption = (v: (typeof options)[number][number]) =>
    !!v.sourceId && !!v.option.value && v.option.value.length <= 100;
  // 只接收当前商品的完整数据表。JSON 中没有的组合不会通过颜色、尺码相乘推断。
  const readMatrix = (): PageProduct['variants'] => {
    if (!sourceSku) return [];
    for (const script of Array.from(
      doc.querySelectorAll<HTMLScriptElement>('script:not([src])'),
    ).slice(0, 100)) {
      const raw = script.textContent?.trim() || '';
      if (!raw || raw.length > 500_000 || !raw.includes('colorSize')) continue;
      const body =
        script.type === 'application/json' && script.id === 'pageConfig'
          ? raw
          : raw.match(
              /^(?:(?:var|const|let)\s+|window\.)?pageConfig\s*=\s*(\{[\s\S]*\})\s*;?$/,
            )?.[1];
      if (!body) continue;
      try {
        // 仅为未加引号的属性名补引号，仍由 JSON.parse 校验；不执行表达式。
        const plain = body.replace(
          /("(?:[^"\\]|\\.)*")|([A-Za-z_]\w*)\s*:/g,
          (_token, quoted, key) => quoted ?? JSON.stringify(key) + ':',
        );
        const config = JSON.parse(plain).product;
        const numericId = (v: unknown) =>
          typeof v === 'number' && !Number.isSafeInteger(v) ? '' : id(String(v || ''));
        if (
          !config ||
          numericId(config.skuid ?? config.skuId) !== sourceSku ||
          !Array.isArray(config.colorSize) ||
          !config.colorSize.length ||
          config.colorSize.length > 400
        )
          continue;
        const found: PageProduct['variants'] = [];
        const keys = new Set<string>(),
          numbers = new Set<string>();
        for (const row of config.colorSize) {
          const sourceId = numericId(row.skuId ?? row.skuid ?? row.skuID);
          const choices = [
            { name: '颜色', value: text(row.Color ?? row.color) },
            { name: '尺码', value: text(row.Size ?? row.size) },
          ].filter((v) => v.value);
          const key = JSON.stringify(choices);
          if (
            !sourceId ||
            !choices.length ||
            choices.some((v) => v.value.length > 100) ||
            keys.has(key) ||
            numbers.has(sourceId)
          )
            break;
          keys.add(key);
          numbers.add(sourceId);
          const rawImage = text(row.imgPath || row.image);
          const photo = /^jfs\//.test(rawImage)
            ? 'https://img10.360buyimg.com/n0/' + rawImage
            : rawImage;
          const ownPrice = money(String(row.priceText ?? row.price ?? ''));
          found.push({
            sourceId,
            options: choices,
            price: ownPrice || (sourceId === sourceSku ? amount : ''),
            image: photo || (sourceId === sourceSku ? currentImage : undefined),
          });
        }
        if (
          found.length === config.colorSize.length &&
          numbers.has(sourceSku) &&
          found.every(
            (row) =>
              row.options.map((o) => o.name).join() === found[0].options.map((o) => o.name).join(),
          )
        )
          return found;
      } catch {
        /* 非纯数据或不完整的表继续走商品页选项。 */
      }
    }
    return [];
  };
  const matrix = readMatrix();
  if (matrix.length) {
    variants.push(...matrix);
  } else if (options.length === 1) {
    const rows = options[0];
    const current = rows.filter((row) => row.selected);
    if (current.length > 1 || (current.length && sourceSku && current[0].sourceId !== sourceSku))
      return mismatch();
    if (
      rows.length <= 400 &&
      rows.every(validOption) &&
      new Set(rows.map((r) => r.sourceId)).size === rows.length &&
      new Set(rows.map((r) => r.option.value)).size === rows.length &&
      sourceSku &&
      rows.some((row) => row.sourceId === sourceSku)
    ) {
      for (const { sourceId, option, image, price } of rows) {
        variants.push({ sourceId, options: [option], image, price });
      }
    } else warnings.push('无法按商品编号确认完整的京东规格列表');
  } else if (options.length > 1) {
    // 多个联动选项只证明当前选中的组合，不能按各行相乘生成并不存在的 SKU。
    const selected = options.map((group) => group.filter((v) => v.selected));
    if (
      sourceSku &&
      selected.length === 2 &&
      selected.every(
        (group) => group.length === 1 && validOption(group[0]) && group[0].sourceId === sourceSku,
      ) &&
      new Set(selected.map((group) => group[0].option.name)).size === 2
    ) {
      variants.push({
        sourceId: sourceSku,
        options: selected.map((group) => group[0].option),
        price: amount,
        image: currentImage,
      });
      warnings.push('仅核对到当前 SKU，其他联动组合未公开');
    } else warnings.push('多组规格未公开可核对的组合，请手动核对');
  } else if (
    base.variants.length &&
    (!sourceSku || base.variants.some((v) => v.sourceId === sourceSku))
  ) {
    variants.push(
      ...base.variants.map((row) =>
        row.sourceId === sourceSku
          ? { ...row, price: row.price || amount, image: row.image || currentImage }
          : row,
      ),
    );
  } else if (sourceSku && base.title) {
    // 公开页有时只提供当前 SKU。在原题末尾原样摘取带计量单位的规格短语，注明来源。
    const label = base.title
      .match(
        /(?:^|\s)([^\s<>]{0,12}?\d+(?:\.\d+)?\s*(?:kg|ml|mg|g|l|千克|公斤|克|毫升|升|斤)(?:\s*[*x×X]\s*\d{1,4}\s*(?:瓶|袋|盒|包|罐|支|件|片|个)?)?)$/i,
      )?.[1]
      ?.trim();
    if (
      label &&
      doc.querySelector('.sku-name .sku-name-title') &&
      text(doc.querySelector('.sku-name .sku-name-title')?.textContent) === base.title
    ) {
      variants.push({
        sourceId: sourceSku,
        options: [{ name: '规格', value: label }],
        price: amount,
        image: currentImage,
      });
      warnings.push('仅核对到当前 SKU，规格文字摘自商品标题，未确认其他组合');
    } else warnings.push('仅读到当前 SKU 编号，页面未公开可核对的规格选项');
  }
  const current = sourceSku && variants.find((v) => v.sourceId === sourceSku);
  if (current) {
    if (currentImage && current.image === currentImage) current.imageSource = '当前 SKU 对应主图';
    if (prices.size > 1 || (amount && current.price && Number(amount) !== Number(current.price))) {
      amount = '';
      current.price = '';
      warnings.push('当前 SKU 标价不一致，请核对售价');
    } else if (amount && current.price && prices.size === 1) {
      current.priceSource = '详情页展示价';
    }
  }
  if (amount && priceNodes.some((el) => el.closest('.price-seo')))
    warnings.push('售价为页面公开标价，请核对实际成交价');
  if (!variants.length) warnings.push('未识别完整规格，暂用默认规格');
  if (variants.length ? variants.some((v) => !v.price) : !amount) warnings.push('请补齐售价');

  const primary = doc.querySelector('#J-detail-content, #detail-content');
  const regions = Array.from(
    doc.querySelectorAll<HTMLElement>(
      primary
        ? '#J-detail-content, #detail-content'
        : '.detailContent, .product-detail, .detail-content, #description, [class*="detailImg"], [class*="detail-img"]',
    ),
  ).filter((el) => !el.closest(unrelated));
  let jdGallery: JdGallery | undefined;
  const detail = new Set<string>();
  for (const region of regions) {
    for (const node of Array.from(region.querySelectorAll<HTMLElement>('img,.ssd-module')).slice(
      0,
      240,
    )) {
      if (node.closest(unrelated)) continue;
      if (node.tagName === 'IMG') {
        const src = image(node as HTMLImageElement);
        if (src && !/logo|icon|qrcode|placeholder|loading|\.svg(?:\?|$)/i.test(src))
          detail.add(src);
      } else {
        const bg = doc.defaultView?.getComputedStyle(node).backgroundImage || '';
        const src = bg.match(/^url\(["']?([^"')\s]+)["']?\)$/i)?.[1];
        if (src) detail.add(src);
      }
    }
    const css = region.querySelectorAll('[cssurl]');
    const modules = Array.from(region.querySelectorAll<HTMLElement>('.ssd-module[data-id]'))
      .filter((n) => !n.closest(unrelated))
      .map((n) => n.dataset.id || '');
    if (
      sourceSku &&
      region.id === 'J-detail-content' &&
      css.length === 1 &&
      modules.length &&
      modules.length <= 100 &&
      modules.every((k) => /^M\d{5,32}$/.test(k)) &&
      new Set(modules).size === modules.length
    ) {
      const url = css[0].getAttribute('cssurl') || '';
      if (url.length <= 1024) jdGallery = { sku: sourceSku, url, modules };
    }
  }
  return {
    ...base,
    sourceSku,
    price: amount,
    variants,
    ...(doc.querySelector('#crumb-wrap .crumb,#crumb-wrap .breadcrumb')
      ? { hasCategoryNavigation: true }
      : {}),
    detail: [...detail].slice(0, 60),
    warnings,
    jdGallery,
  };
}
