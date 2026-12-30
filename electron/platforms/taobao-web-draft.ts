import type { BrowserBridge } from '../browser-bridge';
import { ExecutionError } from '../execution';

// 千牛仓库的「提交」并非草稿动作。检查和点击在同一个页面脚本内完成，不按坐标重试。
export function draftAction(click: boolean) {
  if (
    ![
      'https://item.upload.taobao.com',
      'https://sell.publish.tmall.com',
      'https://item.publish.taobao.com',
      'https://upload.taobao.com',
    ].includes(location.origin)
  )
    return false;
  const visible = (el: HTMLElement) =>
    el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  for (const field of ['shelfTime', 'startTime']) {
    const selector = '#sell-field-' + field;
    if (!document.querySelector(selector)) continue;
    const radio = document.querySelector<HTMLInputElement>(selector + ' input[type=radio]:checked');
    const label =
      radio?.closest<HTMLElement>('.radio-item')?.innerText.trim() ||
      radio?.closest('label')?.innerText.trim();
    if (label !== '放入仓库') return false;
  }
  const buttons = Array.from(document.querySelectorAll<HTMLElement>('button,[role=button]')).filter(
    (el) =>
      visible(el) &&
      /^(保存草稿|保存为草稿|存草稿|存为草稿|保存到草稿箱)$/.test(el.innerText.trim()),
  );
  const button = buttons[0];
  if (
    buttons.length !== 1 ||
    button.matches(':disabled,[aria-disabled=true],a[href]') ||
    button.closest('a[href]') ||
    (button instanceof HTMLButtonElement && button.form && button.type === 'submit')
  )
    return false;
  const footer = button.parentElement?.parentElement;
  const state = () =>
    footer?.querySelector<HTMLElement>('[class*="stateText-"]')?.innerText.trim() || '';
  if (state() === '正在保存') return false;
  if (click) {
    // 同一分钟多次保存的时间文案相同，必须看到这次点击后“正在保存 → 最后保存于”。
    if (footer) {
      let saving = false;
      const watch = () => {
        const text = state();
        if (text === '正在保存') saving = true;
        return saving && /^最后保存于\s*\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text);
      };
      const page = document as Document & { __goodsDraftCheck?: () => boolean };
      page.__goodsDraftCheck = watch;
      if (typeof MutationObserver !== 'undefined') {
        const observer = new MutationObserver(() => {
          if (watch()) observer.disconnect();
        });
        observer.observe(footer, { subtree: true, childList: true, characterData: true });
        setTimeout(() => observer.disconnect(), 16000);
      }
    }
    button.click();
  }
  return true;
}

export function draftReceipt() {
  if ((document as Document & { __goodsDraftCheck?: () => boolean }).__goodsDraftCheck?.())
    return true;
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[role=alert],[role=status],.next-message,.ant-message-notice,.next-feedback,.next-toast',
    ),
  ).some(
    (el) =>
      el.getClientRects().length &&
      getComputedStyle(el).visibility === 'visible' &&
      /^(?:保存草稿成功|草稿保存成功|已保存至草稿箱|已保存到草稿箱|草稿已保存|已存为草稿)[！!。]?$/.test(
        el.innerText.trim(),
      ),
  );
}

export async function saveTaobaoWebDraft(
  bridge: BrowserBridge,
  guard: () => void,
  mark: () => void,
  ensureRoom?: (bridge: BrowserBridge) => Promise<void>,
) {
  const receipt = '(' + draftReceipt.toString() + ')()';
  const action = '(' + draftAction.toString() + ')';
  guard();
  if (!(await bridge.eval<boolean>(action + '(false)')) || (await bridge.eval<boolean>(receipt)))
    throw new ExecutionError(
      'form_changed',
      '未找到唯一可用的保存草稿按钮，或页面已有保存提示。已停止，未点击提交或发布。',
      'inspect_form',
      true,
    );
  guard();
  if (ensureRoom) {
    await ensureRoom(bridge);
    guard();
    if (!(await bridge.eval<boolean>(action + '(false)')) || (await bridge.eval<boolean>(receipt)))
      throw new ExecutionError(
        'form_changed',
        '千牛草稿箱或表单状态发生变化，请核对原页面',
        'inspect_form',
      );
    guard();
  }
  await bridge.watchBeforeSave?.();
  guard();
  mark();
  if (!(await bridge.eval<boolean>(action + '(true)')))
    throw new ExecutionError(
      'save_uncertain',
      '草稿按钮状态变化，已停止，请核对原页面',
      'readback',
      true,
    );
  await bridge.wait(
    () => bridge.eval<boolean>(receipt),
    15000,
    '未收到明确的草稿保存成功提示，请在千牛草稿箱核对，勿重复保存',
  );
}

// 入仓是独立的提交动作。复查与点击在同一轮页面脚本中完成，拒绝编辑旧商品。
export function warehouseAction(click: boolean, title: string, code: string) {
  const url = new URL(location.href);
  const taobao =
    url.origin === 'https://item.upload.taobao.com' && url.pathname === '/sell/v2/publish.htm';
  const tmall =
    url.origin === 'https://sell.publish.tmall.com' && url.pathname === '/tmall/itemEdit.htm';
  if (
    (!taobao && !tmall) ||
    [...url.searchParams.keys()].some((k) =>
      /^(?:itemId|primaryId|id|dbDraftId|draftId|auctionId)$/i.test(k),
    )
  )
    return false;
  const visible = (el: HTMLElement) =>
    el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  const matches = (selector: string, expected: string) => {
    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>(selector)).filter(
      visible,
    );
    return !!expected && inputs.length === 1 && inputs[0].value.trim() === expected;
  };
  if (!matches('#sell-field-title input', title) || !matches('#sell-field-outerId input', code))
    return false;
  const radios = document.querySelectorAll<HTMLInputElement>(
    '#sell-field-startTime input[type=radio]:checked, #sell-field-shelfTime input[type=radio]:checked',
  );
  if (radios.length !== 1) return false;
  const label = radios[0].closest<HTMLElement>('.radio-item') || radios[0].closest('label');
  if (!label || !visible(label) || label.innerText.trim() !== '放入仓库') return false;
  const buttons = Array.from(document.querySelectorAll<HTMLElement>('button,[role=button]')).filter(
    (el) => visible(el) && el.innerText.trim() === (taobao ? '提交宝贝信息' : '提交'),
  );
  if (
    buttons.length !== 1 ||
    buttons[0].matches(':disabled,[aria-disabled=true]') ||
    buttons[0].closest('a[href]')
  )
    return false;
  if (click) buttons[0].click();
  return true;
}
