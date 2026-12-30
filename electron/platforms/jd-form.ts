/** 在京麦页面中执行，函数序列化后不能引用模块中的变量。 */
export function jdSkuTable(dimensions: string[]) {
  const visible = (e: HTMLElement) =>
    e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const tables = [...document.querySelectorAll('table')].filter(
    (t) =>
      visible(t) &&
      /京东价|销售价|一口价/.test(t.tHead?.innerText || '') &&
      /库存/.test(t.tHead?.innerText || ''),
  );
  if (tables.length !== 1) return [];
  const table = tables[0];
  const headers = [...table.tHead!.rows[0].cells].map((c) => c.innerText.replace(/[\s*]/g, ''));
  const columns = dimensions.map((name) => headers.indexOf(name.replace(/\s+/g, '')));
  const attrIndex = headers.indexOf('SKU属性');
  const attrRequired =
    attrIndex >= 0 && table.tHead!.rows[0].cells[attrIndex].innerText.includes('*');
  const spans: { cell: HTMLTableCellElement; end: number }[] = [];
  const rows = [...table.tBodies]
    .flatMap((b) => [...b.rows])
    .filter((r) => visible(r) && r.cells.length && !r.matches('.padding-start,.padding-end'));
  return rows.map((row, i) => {
    let index = 0;
    for (const cell of row.cells) {
      while (spans[index]?.end > i) index++;
      for (let j = 0; j < cell.colSpan; j++) spans[index++] = { cell, end: i + cell.rowSpan };
    }
    const at = (idx: number) => (spans[idx]?.end > i ? spans[idx].cell : undefined);
    const field = (re: RegExp, key: string) => {
      const cell = at(headers.findIndex((h) => re.test(h)));
      const input =
        cell &&
        [...cell.querySelectorAll('input')].find(
          (e) =>
            visible(e) && !e.disabled && !e.readOnly && ['text', 'number', 'tel'].includes(e.type),
        );
      if (!input) return null;
      const tag = 'jd-sku-' + i + '-' + key;
      input.setAttribute('data-jd-sku', tag);
      return { selector: '[data-jd-sku="' + tag + '"]', value: input.value.trim() };
    };
    const values = columns.map((idx) => {
      const cell = at(idx);
      return (cell?.querySelector('input')?.value || cell?.innerText || '').trim();
    });
    return {
      values,
      attrRequired,
      attr: attrRequired ? field(/^SKU属性$/, 'attr') : null,
      price: field(/^(京东价|售价|销售价|一口价)/, 'price'),
      stock: field(/^(总库存|库存)/, 'stock'),
      code: field(/^(商家SKU|货号|商家编码|规格编码)/i, 'code'),
      market: field(/^(市场价|参考价|划线价)/, 'market'),
    };
  });
}
export type JdFormRow = ReturnType<typeof jdSkuTable>[number];

export function jdSaveControl(
  labels: string[],
  click: boolean,
  expected?: { title: string; code: string },
) {
  if (expected) {
    const url = new URL(location.href);
    if (
      url.origin !== 'https://wares-jdm.jd.com' ||
      url.pathname !== '/popPublish/' ||
      ['draftId', 'wareId', 'productId'].some((k) => url.searchParams.has(k))
    )
      return { error: '当前页面不是京麦新建商品页' };
    const title = document
      .querySelector<HTMLInputElement>('.shop-title__fill input[placeholder="请输入商品标题"]')
      ?.value.trim();
    const code = document.querySelector<HTMLInputElement>('.shop-itemnum input')?.value.trim();
    if (title !== expected.title || code !== expected.code)
      return { error: '保存前商品标题或货号已变化' };
  }
  const visible = (e: HTMLElement) =>
    e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const errors = [
    ...document.querySelectorAll<HTMLElement>(
      '.jd-form-item__error,.el-form-item__error,.ant-form-item-explain-error',
    ),
  ]
    .filter(visible)
    .map((e) => e.innerText.trim())
    .filter(Boolean);
  if (errors.length) return { error: errors.slice(0, 4).join('，') };
  const scope =
    document.querySelector('.ware-shop-new-publish-product .btn-box-content') || document;
  const buttons = [...scope.querySelectorAll<HTMLButtonElement>('button,[role=button]')].filter(
    (b) =>
      visible(b) &&
      !b.disabled &&
      b.getAttribute('aria-disabled') !== 'true' &&
      !b.closest('[role=dialog]') &&
      labels.includes(b.innerText.replace(/\s+/g, '')),
  );
  if (buttons.length !== 1) return { error: '未找到唯一可用的「' + labels[0] + '」按钮' };
  const label = buttons[0].innerText.replace(/\s+/g, '');
  if (click) buttons[0].click();
  return { label };
}

export function jdSaveResponse() {
  const shown = (e: HTMLElement) =>
    e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const messages = [
    ...document.querySelectorAll<HTMLElement>(
      '.jd-message,.jd-notification,.jd-form-item__error,.jd-message-box,[role=alert],.jd-dialog',
    ),
  ]
    .filter(shown)
    .map((e) => e.innerText.trim())
    .filter(Boolean);
  const error = messages.find((s) => /失败|请填写|必填|不能为空|错误|请上传|请选择/.test(s));
  if (error) return { error: error.slice(0, 180) };
  const success = messages.find((s) =>
    /保存成功|草稿已保存|提交成功|已放入待售|成功保存|已保存至草稿箱/.test(s),
  );
  const params = new URL(location.href).searchParams;
  const id =
    params.get('draftId') ||
    params.get('wareId') ||
    success?.match(/(?:商品编码|商品编号|草稿编号|SPU|wareId)\s*[:：]?\s*(\d{5,20})\b/i)?.[1];
  if (id && /^\d{5,20}$/.test(id)) return { goodsId: id };
  return success ? { success: true } : false;
}

export function readJdList(tab: 'DraftWare' | 'ForsaleWare') {
  const selected = document.querySelector('#tab-' + tab)?.getAttribute('aria-selected') === 'true';
  if (!selected) return [];
  return [...document.querySelectorAll<HTMLElement>('tbody tr.render-row')]
    .filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden')
    .map((e) => {
      const text = e.innerText.replace(/\s+/g, ' ').trim();
      const title = e.querySelector<HTMLElement>('.ware-info__name')?.innerText.trim() || '';
      const id =
        text.match(
          /(?:商品编码|商品编号|草稿编号|草稿ID|SPU|wareId)\s*[:：]?\s*(\d{5,20})\b/i,
        )?.[1] || '';
      const code = text.match(/货号\s*[:：]\s*([^\s]+)/)?.[1] || '';
      return { id, title, code, text: text.slice(0, 200) };
    });
}

export function jdSelectOption(
  pattern: string,
  target: string,
  step: 'open' | 'search' | 'pick' | 'check',
) {
  const shown = (e: HTMLElement) =>
    e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const re = new RegExp(pattern);
  const boxes = [
    ...document.querySelectorAll<HTMLElement>(
      '.jd-form-item,.el-form-item,.ant-form-item,.jad-form-item',
    ),
  ].filter(
    (e) =>
      shown(e) &&
      re.test(
        e
          .querySelector<HTMLElement>('.jd-form-item__label,label,.ant-form-item-label')
          ?.innerText.trim() || '',
      ),
  );
  if (boxes.length !== 1) return 'missing';
  const input = [
    ...boxes[0].querySelectorAll<HTMLInputElement>(
      '.jd-select input,.el-select input,.ant-select input,.jad-select input,input[role=combobox]',
    ),
  ].find(shown);
  if (!input) return 'missing';
  const matches = (value: string) =>
    value
      .trim()
      .replace(/\[-?\d+\](?:-.+)?$/, '')
      .trim() === target ||
    (/^\d+小时$/.test(target) && value.trim() === target + '发货');
  if (input.getAttribute('aria-expanded') !== 'true') {
    if (matches(input.value)) return 'selected';
    // 京麦有时只显示品牌编号，此时标题前的只读品牌栏保留实际名称。
    if (
      /^-?\d+$/.test(input.value.trim()) &&
      /^(商品)?品牌$/.test(boxes[0].querySelector('label')?.innerText.trim() || '')
    ) {
      const names = [
        ...document.querySelectorAll<HTMLInputElement>(
          '.shop-title__fill input[readonly]:not([placeholder="请输入商品标题"])',
        ),
      ].filter(shown);
      if (names.length === 1 && names[0].value.trim() === target) return 'selected';
    }
  }
  if (step === 'open') {
    if (input.getAttribute('aria-expanded') !== 'true') input.click();
    return 'opened';
  }
  if (step === 'search') {
    if (input.getAttribute('aria-expanded') !== 'true' || input.readOnly) return 'waiting';
    input.focus();
    input.value = target;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return 'searched';
  }
  if (step === 'pick') {
    const popup = document.getElementById(input.getAttribute('aria-controls') || '');
    const items = [
      ...(popup || document).querySelectorAll<HTMLElement>(
        '.jd-select-dropdown__item,.el-select-dropdown__item,.ant-select-item-option,.jad-select-item,[role=option]',
      ),
    ].filter(
      (e) =>
        shown(e) &&
        !e.classList.contains('is-disabled') &&
        e.getAttribute('aria-disabled') !== 'true' &&
        matches(e.innerText),
    );
    if (items.length === 1) {
      items[0].click();
      return 'picked';
    }
  }
  return 'waiting';
}

// 京麦「销售属性」生成 SKU 行后，部分品类另有必填的 SKU 属性抽屉。
export function jdSkuAttribute(
  action: 'fields' | 'open' | 'search' | 'pick' | 'check' | 'confirm',
  name = '',
  value = '',
) {
  const visible = (e: HTMLElement) =>
    e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const drawer = [...document.querySelectorAll<HTMLElement>('.shop-sku-attr-drawer')].find(visible);
  if (!drawer) return false;
  const fields = [
    ...drawer.querySelectorAll<HTMLElement>('.shop-dynamic-component-title.is-required-star'),
  ].filter(visible);
  if (action === 'fields') return fields.length ? fields.map((e) => e.innerText.trim()) : false;
  if (action === 'confirm') {
    const confirm = [...drawer.querySelectorAll('button')].find(
      (e) => visible(e) && !e.disabled && e.innerText.trim() === '确定',
    );
    if (!confirm) return false;
    confirm.click();
    return true;
  }
  const field = fields.find((e) => e.innerText.trim() === name)?.closest('.shop-dynamic-component');
  const wrapper = field?.querySelector<HTMLElement>('.jd-select-v2__wrapper');
  const input = wrapper?.querySelector('input');
  if (!input || !wrapper) return false;
  if (action === 'open') {
    if (input.getAttribute('aria-expanded') !== 'true') wrapper.click();
    return true;
  }
  if (action === 'search') {
    if (input.getAttribute('aria-expanded') !== 'true') return false;
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  if (action === 'pick') {
    if (input.getAttribute('aria-expanded') !== 'true') return false;
    const hits = [
      ...document.querySelectorAll<HTMLElement>(
        '.jd-select-v2__popper .jd-select-dropdown__option-item:not(.is-disabled)',
      ),
    ].filter((e) => visible(e) && e.innerText.trim() === value);
    if (hits.length !== 1) return false;
    hits[0].click();
    return true;
  }
  return (
    wrapper.querySelector<HTMLElement>('.jd-select-v2__placeholder')?.innerText.trim() === value
  );
}

// 草稿箱不显示商品编号。仅打开标题和本次保存时间匹配的唯一记录，从编辑页取 draftId。
export function openJdDraftRow(title: string, attemptedAt: string, brand = '') {
  if (document.querySelector('#tab-DraftWare')?.getAttribute('aria-selected') !== 'true')
    return false;
  const rows = [...document.querySelectorAll<HTMLElement>('tbody tr.render-row')].filter((row) => {
    if (!row.getClientRects().length || getComputedStyle(row).visibility === 'hidden') return false;
    // 品牌商品在列表里自动加品牌前缀，编辑页的标题输入框仍是原文。
    const displayed = row
      .querySelector<HTMLElement>('.product-box .product-name')
      ?.innerText.trim();
    if (displayed !== title && (!brand || brand === '无品牌' || displayed !== brand + title))
      return false;
    const edited = row.querySelector<HTMLElement>('.base-time-content')?.innerText.trim();
    if (!edited) return false;
    const elapsed = Date.parse(edited.replace(' ', 'T') + '+08:00') - Date.parse(attemptedAt);
    return elapsed >= -5000 && elapsed <= 120000;
  });
  if (rows.length > 1) return 'ambiguous';
  if (!rows.length) return false;
  const edit = [...rows[0].querySelectorAll('button')].filter(
    (b) => b.getClientRects().length && !b.disabled && b.innerText.trim() === '编辑',
  );
  if (edit.length !== 1) return false;
  // 仅在本次同步点击内接住京麦提供的编辑地址，后续由桥接在原页导航。
  const original = window.open;
  const destinations: string[] = [];
  window.open = (url) => {
    destinations.push(String(url || ''));
    return null;
  };
  try {
    edit[0].click();
  } finally {
    window.open = original;
  }
  if (!destinations.length) return 'opened';
  if (destinations.length !== 1) return 'invalid';
  try {
    const url = new URL(destinations[0], location.href);
    if (
      url.origin !== 'https://wares-jdm.jd.com' ||
      url.username ||
      url.password ||
      !['/popPublish/', '/newPublish/'].includes(url.pathname) ||
      url.searchParams.getAll('draftId').length !== 1 ||
      !/^\d+$/.test(url.searchParams.get('draftId') || '') ||
      ['wareId', 'productId'].some((k) => url.searchParams.has(k))
    )
      return 'invalid';
    return { draftUrl: url.href };
  } catch {
    return 'invalid';
  }
}

export function jdDraftFacts() {
  const url = new URL(location.href);
  const id = url.searchParams.get('draftId');
  if (
    url.origin !== 'https://wares-jdm.jd.com' ||
    url.pathname !== '/popPublish/' ||
    !id ||
    !/^\d+$/.test(id)
  )
    return false;
  const title = document
    .querySelector<HTMLInputElement>('.shop-title__fill input[placeholder="请输入商品标题"]')
    ?.value.trim();
  const code = document.querySelector<HTMLInputElement>('.shop-itemnum input')?.value.trim();
  if (!title || !code) return false;
  const main = [
    ...document.querySelectorAll<HTMLImageElement>('.shop-main-img .shop-img-upload__img img'),
  ].filter((e) => e.getClientRects().length && e.src.startsWith('https://')).length;
  const detail = Number(
    document
      .querySelector<HTMLElement>('.shop-editor_quick-edit')
      ?.innerText.match(/已添加\s*(\d+)\s*\//)?.[1] || 0,
  );
  url.searchParams.delete('logUuid');
  const category = document.querySelector<HTMLElement>('#category-name')?.innerText.trim() || '';
  let brand =
    [...document.querySelectorAll<HTMLElement>('.jd-form-item')]
      .find(
        (e) =>
          e.getClientRects().length &&
          /^(商品)?品牌$/.test(e.querySelector('label')?.innerText.trim() || ''),
      )
      ?.querySelector<HTMLInputElement>('.jd-select input')
      ?.value.trim()
      .replace(/\[-?\d+\]$/, '') || '';
  if (/^-?\d+$/.test(brand)) {
    const names = [
      ...document.querySelectorAll<HTMLInputElement>(
        '.shop-title__fill input[readonly]:not([placeholder="请输入商品标题"])',
      ),
    ].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
    if (names.length === 1 && names[0].value.trim()) brand = names[0].value.trim();
  }
  return { id, title, code, main, detail, category, brand, formUrl: url.href };
}
