import type { BrowserBridge } from '../browser-bridge';
import { ExecutionError } from '../execution';

export function jdCategorySegments(category: string): string[] {
  // 「家庭清洁/纸品」等是单个类目，只有没有层级分隔符时才按旧版斜线路径解析。
  return category
    .split(/[>＞→]/.test(category) ? /[>＞→]/ : /\//)
    .map((s) => s.trim())
    .filter(Boolean);
}

export const JD_TITLE_INPUT =
  'input[placeholder="请输入商品标题"],input[placeholder="请输入商品名称"],textarea[placeholder="请输入商品标题"]';

export const JD_ENTRY_READY = `(() => {
  const visible = (e) => e && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const normal = document.querySelector('#tab-normal');
  if (visible(normal) && normal.getAttribute('aria-selected') !== 'true' && !normal.classList.contains('is-active')) {
    normal.click();
    return false;
  }
  return [...document.querySelectorAll('.vc-category-column__item,.cat-recently-info,${JD_TITLE_INPUT}')].some(visible);
})()`;

function chooseCategory(path: string[], index: number) {
  const visible = (e: HTMLElement) =>
    e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const nodes = (selector: string) =>
    [...document.querySelectorAll<HTMLElement>(selector)].filter(visible);
  const selected = nodes('.productlaunch-category-active .productlaunch-category-item').map((e) =>
    e.innerText.trim(),
  );
  const matches = (parts: string[]) =>
    parts.length >= path.length &&
    path.every((part, i) => part === parts[parts.length - path.length + i]);
  if (matches(selected)) return 'done';
  if (index === 0) {
    const recent = nodes('.cat-recently-info').filter((e) =>
      matches(e.innerText.split(/[>＞]/).map((v) => v.trim())),
    );
    if (recent.length === 1) {
      recent[0].click();
      return 'recent';
    }
  }
  if (index >= path.length) return '';
  const column = nodes('.vc-category-column')[index];
  if (!column) return '';
  const items = [...column.querySelectorAll<HTMLElement>('.vc-category-column__name')].filter(
    (e) => visible(e) && e.innerText.trim() === path[index],
  );
  if (items.length !== 1) return '';
  items[0].click();
  return 'next';
}

export async function selectJdCategory(bridge: BrowserBridge, category: string, brand: string) {
  const path = jdCategorySegments(category);
  if (!path.length) throw new ExecutionError('invalid_product', '商品类目不能为空', 'edit_product');
  const inForm = `!!document.querySelector('${JD_TITLE_INPUT}')?.getClientRects().length`;
  if (!(await bridge.eval<boolean>(inForm))) {
    for (let i = 0; i <= path.length; i++) {
      const state = await bridge.wait(
        () => bridge.eval<string>(`(${chooseCategory.toString()})(${JSON.stringify(path)},${i})`),
        6500,
        `京麦未选中「${path[i] || category}」，请核对完整类目路径和店铺资质`,
      );
      if (state === 'done') break;
      if (state === 'recent') i = path.length - 1;
    }
    const brandSelector = '.jd-form-item .jd-select input[placeholder="请输入品牌名"]';
    const required = await bridge.eval<boolean>(
      `!!document.querySelector('${brandSelector}')?.closest('.is-required')`,
    );
    if (required && !brand)
      throw new ExecutionError(
        'invalid_product',
        '该京麦类目要求选择品牌，请填写授权品牌或「无品牌」',
        'edit_product',
      );
    if (brand && (await bridge.eval<boolean>(`!!document.querySelector('${brandSelector}')`))) {
      await bridge.eval(`(() => {
        const input=document.querySelector('${brandSelector}');
        if(input?.getAttribute('aria-expanded')!=='true')input?.click();
      })()`);
      await bridge.wait(
        () =>
          bridge.eval<boolean>(`(() => {
        const input=document.querySelector('${brandSelector}');
        return input?.getAttribute('aria-expanded')==='true' && !input.disabled && (${JSON.stringify(brand)}==='无品牌'||!input.readOnly);
      })()`),
        5000,
        '京麦品牌选择框未打开',
      );
      // 该搜索框失焦后会清空关键词，不能使用带 Tab 的 keyboardFill。
      if (brand !== '无品牌')
        await bridge.eval(`(() => {
        const input=document.querySelector('${brandSelector}');
        input.focus();
        input.value=${JSON.stringify(brand)};
        input.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
      await bridge.wait(
        () =>
          bridge.eval<boolean>(`(() => {
        const input=document.querySelector('${brandSelector}');
        const popup=document.getElementById(input.getAttribute('aria-controls'));
        if(input.getAttribute('aria-expanded')!=='true')return false;
        const items=[...(popup?.querySelectorAll('.jd-select-dropdown__item:not(.is-disabled)')||[])].filter(e=>e.getClientRects().length && e.innerText.trim()===${JSON.stringify(brand)});
        if(items.length!==1) return false;
        items[0].click();
        return true;
      })()`),
        6000,
        `京麦类目下未找到唯一品牌「${brand}」，请核对完整品牌名`,
      );
    }
    await bridge.wait(
      () =>
        bridge.eval<boolean>(`(() => {
      const input=document.querySelector('${brandSelector}');
      if(input && ${JSON.stringify(brand)} && (input.getAttribute('aria-expanded')==='true'||input.value.trim()!==${JSON.stringify(brand)})) return false;
      const buttons=[...document.querySelectorAll('.category-lauch button,button.jd-button')].filter(b=>b.getClientRects().length&&!b.disabled&&b.getAttribute('aria-disabled')!=='true'&&/^下一步[，,]完善其他商品信息$/.test(b.innerText.trim()));
      if(buttons.length!==1) return false;
      buttons[0].click();
      return true;
    })()`),
      5000,
      '京麦未确认类目和品牌，无法进入下一步',
    );
    await bridge.wait(
      () => bridge.eval<boolean>(inForm).catch(() => false),
      25000,
      '选择类目后未进入京麦商品编辑表单页',
    );
  }
  const actual = await bridge.eval<string>(
    `document.querySelector('#category-name')?.innerText || ''`,
  );
  const parts = jdCategorySegments(actual);
  if (
    parts.length < path.length ||
    !path.every((name, i) => parts[parts.length - path.length + i] === name)
  )
    throw new ExecutionError(
      'form_changed',
      `京麦表单类目「${actual || '未读到'}」与资料「${category}」不一致`,
      'inspect_form',
    );
  return actual;
}
