import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

// 商品采集、登录核验和发品可能各持有一个桥接实例。只串行化同店连接，不排队其他店铺。
const connections = new Map<string, Promise<void>>();
export async function connectShopTab(profileId: string, connect: () => Promise<void>) {
  const previous = connections.get(profileId) ?? Promise.resolve();
  const turn = previous.then(connect);
  const settled = turn.catch(() => {});
  connections.set(profileId, settled);
  try {
    await turn;
  } finally {
    if (connections.get(profileId) === settled) connections.delete(profileId);
  }
}

// 只记录本程序创建的 targetId。浏览器进程、店铺或平台变更后，旧编号不再有效。
const tabs = new Map<string, string>();
export class ListingTab {
  private readonly key: string;
  private readonly file?: string;
  constructor(profileId: string, origin: string, ws: string, workspace?: string) {
    this.key = createHash('sha256')
      .update(JSON.stringify([profileId, origin, ws]))
      .digest('hex');
    if (workspace) this.file = path.join(workspace, 'listing-tabs', this.key);
  }
  get targetId(): string {
    const cached = tabs.get(this.key);
    if (cached) return cached;
    if (this.file) {
      try {
        const id = fs.readFileSync(this.file, 'utf8').trim();
        if (/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
          tabs.set(this.key, id);
          return id;
        }
      } catch {
        /* 首次打开或跨进程缓存不可用。 */
      }
    }
    return '';
  }
  remember(id: string) {
    if (!id) return;
    tabs.set(this.key, id);
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.file, id, { mode: 0o600 });
    } catch {
      /* 无法落盘时仍在当前进程复用。 */
    }
  }
}

// 快照只留在这份网页的闭包中。本机只获得布尔结果，页面切换、原地改值或用户介入都会使凭据失效。
export function watchListingForm(mode: 'watch' | 'check', token: string) {
  const doc = document as Document & {
    __goodsUntouched?: { check: (key: string) => boolean; stop: () => void };
  };
  if (mode === 'check') return doc.__goodsUntouched?.check(token) === true;
  const entry = new URL(location.href);
  if (
    entry.origin !== 'https://item.upload.taobao.com' ||
    entry.pathname !== '/sell/v2/publish.htm' ||
    !/^\d+$/.test(entry.searchParams.get('catId') || '') ||
    [...entry.searchParams.keys()].some((k) =>
      /^(dbDraftId|draftId|id|itemId|goodsId|editId)$/i.test(k),
    ) ||
    !document.querySelector('#sell-field-title input,#sell-field-title textarea')
  )
    return false;
  doc.__goodsUntouched?.stop();
  const snapshot = () =>
    JSON.stringify([
      location.href,
      [
        ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
          'input:not([type=hidden]):not([type=password]),textarea,select',
        ),
      ].map((e) => [e.id, e.name, e.value, 'checked' in e && e.checked]),
      [...document.querySelectorAll<HTMLElement>('[contenteditable=true]')].map((e) => e.innerText),
      [...document.querySelectorAll<HTMLImageElement>('[id^=sell-field-] img.image-item')].map(
        (e) => e.src,
      ),
    ]);
  let edited = false;
  const state = snapshot();
  const events = [
    'input',
    'change',
    'beforeinput',
    'paste',
    'cut',
    'drop',
    'keydown',
    'pointerdown',
    'pagehide',
  ];
  const mark = (e: Event) => {
    if (e.isTrusted) edited = true;
  };
  for (const event of events) doc.addEventListener(event, mark, true);
  doc.__goodsUntouched = {
    check: (key) => key === token && !edited && state === snapshot(),
    stop: () => {
      edited = true;
      for (const event of events) doc.removeEventListener(event, mark, true);
    },
  };
  return true;
}
