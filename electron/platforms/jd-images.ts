import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { BrowserBridge } from '../browser-bridge';
import { ExecutionError } from '../execution';
import type { Product, Task } from '../../src/types';

export type JdImageManifest = NonNullable<Task['jdImageManifest']>;
type ImageSlot = JdImageManifest[number]['kind'];
const labels = { main: '主图', detail: '详情图', spec: '规格图', white: '白底图' };
type Slot = { kind: ImageSlot; row?: string };

// 详情图在「图片空间」里选，规格图和白底图的上传控件挂载在 body 下，必须按触发元素关联。
export function jdImageSlot(
  { kind, row }: Slot,
  action: 'open' | 'input' | 'verify' | 'read',
  count: number,
) {
  const shown = (e: HTMLElement) =>
    e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const visible = (selector: string) =>
    [...document.querySelectorAll<HTMLElement>(selector)].filter(shown);
  const tr = row ? document.querySelector(row)?.closest('tr') : null;
  const root =
    kind === 'main'
      ? visible('.shop-main-img')[0]
      : kind === 'detail'
        ? visible('.shop-editor_quick-edit')[0]
        : tr?.querySelector<HTMLElement>(
            kind === 'spec' ? '.shop-sku-spec-image' : '.shop-white-background',
          );
  if (!root || !shown(root)) return false;
  const dialog = visible('.image-zone-dialog')[0];
  const button = (box: HTMLElement, text: string) =>
    [...box.querySelectorAll('button')].find(
      (b) => shown(b) && !b.disabled && b.innerText.trim() === text,
    );
  const trigger = root.querySelector<HTMLElement>(
    '.shop-img-uploader__slot li.jd-tooltip__trigger,.shop-sku-img-uploader.jd-tooltip__trigger',
  );
  if (action === 'verify') {
    const failure = visible('.jd-message,.jd-notification,.jd-form-item__error').find((e) =>
      /上传失败|读取图片尺寸异常|图片格式不支持/.test(e.innerText),
    );
    if (failure) throw new Error(failure.innerText.trim().slice(0, 160));
  }
  if (action === 'open') {
    root.scrollIntoView({ block: 'center' });
    if (kind === 'detail') {
      if (dialog) return false;
      const add = button(root, '添加图片');
      if (!add) return false;
      add.click();
    } else {
      if (!trigger) return false;
      trigger.dispatchEvent(new MouseEvent('mouseenter'));
    }
    return true;
  }
  if (action === 'input') {
    let box: HTMLElement | null = root;
    if (kind === 'detail') {
      const local = dialog && button(dialog, '本地上传');
      box = document.getElementById(local?.getAttribute('aria-controls') || '');
    } else {
      box = document.getElementById(trigger?.getAttribute('aria-describedby') || '');
    }
    const inputs = box?.querySelectorAll<HTMLInputElement>(
      'input[type=file]:not([webkitdirectory]):not(:disabled)',
    );
    if (!inputs || inputs.length !== 1 || (!inputs[0].multiple && count > 1)) return false;
    for (const old of document.querySelectorAll('[data-jd-upload]'))
      old.removeAttribute('data-jd-upload');
    inputs[0].setAttribute('data-jd-upload', kind);
    return true;
  }
  if (kind === 'detail') {
    if (dialog && action === 'verify') {
      const selected = dialog.innerText.match(/已选\s*(\d+)\s*个/);
      const confirm = button(dialog, '确定');
      if (
        Number(selected?.[1]) === count &&
        confirm &&
        !dialog.hasAttribute('data-jd-confirming')
      ) {
        dialog.setAttribute('data-jd-confirming', '1');
        confirm.click();
      }
      return false;
    }
    if (Number(root.innerText.match(/已添加\s*(\d+)\s*\//)?.[1]) !== count) return false;
  }
  // 京麦的「上传中」转圈图标也是一张已加载的 HTTPS 图片。只核对实际商品图片，
  // 用原图路径消除缩略图尺寸、CDN 分片域名和 webp 转码参数的差异。
  if (
    [...root.querySelectorAll<HTMLElement>('.is-loading')].some(shown) ||
    /上传中/.test(root.innerText)
  )
    return false;
  const selector =
    kind === 'detail'
      ? '.shop-editor_quick-floor-img-content img'
      : kind === 'white'
        ? '.jd-image img'
        : '.shop-img-upload__img img';
  const images = [...root.querySelectorAll<HTMLImageElement>(selector)].filter(shown);
  if (images.length !== count) return false;
  const keys: string[] = [];
  for (const img of images) {
    if (action === 'verify' && (!img.complete || !img.naturalWidth)) return false;
    // 多张主图的 downloadurl 均为整组地址，只有 src 代表当前图片。
    const src = img.src;
    if (!src) return false;
    const url = new URL(src, 'https://wares-jdm.jd.com');
    const key = url.pathname.match(/(?:\/|_)jfs\/(.+?\.(?:png|jpe?g|webp))(?=!|\.webp$|$)/i)?.[1];
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.360buyimg.com') || !key) return false;
    keys.push(key);
  }
  if (action === 'verify') trigger?.dispatchEvent(new MouseEvent('mouseleave'));
  return keys;
}

export async function verifyJdImages(
  bridge: BrowserBridge,
  manifest: JdImageManifest,
  rows: Array<{ values: string[]; price: { selector: string } }>,
) {
  const selectors = new Map(rows.map((row) => [JSON.stringify(row.values), row.price.selector]));
  const slots = manifest.map(({ kind, values, keys }) => {
    const row = values ? selectors.get(JSON.stringify(values)) : undefined;
    if (values && !row)
      throw new ExecutionError(
        'form_changed',
        `京麦${labels[kind]}找不到对应 SKU 行`,
        'inspect_form',
      );
    return {
      slot: { kind, row },
      keys,
      label: labels[kind] + (values?.length ? '「' + values.join(' / ') + '」' : ''),
    };
  });
  const script = `(() => {
    const read=${jdImageSlot.toString()};
    return ${JSON.stringify(slots.map(({ slot, keys }) => ({ slot, count: keys.length })))}.map(({slot,count})=>read(slot,'read',count));
  })()`;
  let missing = '';
  try {
    await bridge.wait(async () => {
      const actual = await bridge.eval<(string[] | false)[]>(script);
      for (const [i, expected] of slots.entries()) {
        const keys = actual[i];
        if (!keys) {
          missing = expected.label;
          return false;
        }
        if (
          keys.length !== expected.keys.length ||
          keys.some((key, index) => key !== expected.keys[index])
        )
          throw new ExecutionError(
            'form_changed',
            `京麦${expected.label}的内容或顺序与上传结果不一致`,
            'inspect_form',
          );
      }
      return true;
    }, 8000);
  } catch (error) {
    if (error instanceof ExecutionError && error.code === 'page_timeout')
      throw new ExecutionError('form_changed', `京麦${missing}未显示或数量不符`, 'inspect_form');
    throw error;
  }
}

export async function uploadJdImages(
  bridge: BrowserBridge,
  product: Product,
  assets: string,
  slot: Slot,
  names: string[],
) {
  if (!names.length) return [];
  const label = labels[slot.kind];
  const run = (action: string) =>
    bridge.eval<ReturnType<typeof jdImageSlot>>(
      `(${jdImageSlot.toString()})(${JSON.stringify(slot)},'${action}',${names.length})`,
    );
  if (!(await run('open')))
    throw new ExecutionError('form_changed', `未找到京麦${label}上传区域`, 'inspect_form');
  await bridge.wait(() => run('input'), 6000, `未找到京麦${label}本地上传控件`);
  // 资料库以哈希存储无后缀文件，京麦按扩展名判断格式。
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'goods-jd-'));
  try {
    const files = [];
    for (const [i, name] of names.entries()) {
      const asset = product.images[name];
      if (!asset || !/^[a-f0-9]{64}$/.test(asset.id))
        throw new ExecutionError('invalid_product', `缺少图片资源：${name}`, 'edit_product');
      const ext = asset.format || (/\.png$/i.test(name) ? 'png' : 'jpg');
      const file = path.join(
        temp,
        `${String(i + 1).padStart(2, '0')}-${asset.id.slice(0, 16)}.${ext}`,
      );
      await fs.copyFile(path.join(assets, asset.id), file);
      files.push({ name, path: file });
    }
    await bridge.uploadMany(`[data-jd-upload="${slot.kind}"]`, files);
    return await bridge.wait(
      async () => {
        const result = await run('verify');
        return Array.isArray(result) ? result : false;
      },
      45000,
      `未确认京麦${label}已上传 ${names.length} 张，请检查图片空间和图片格式`,
    );
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}
