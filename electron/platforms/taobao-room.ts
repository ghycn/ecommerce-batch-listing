import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Task } from '../../src/types';
import type { BrowserBridge } from '../browser-bridge';
import { ExecutionError, type ExecutionContext } from '../execution';

type Row = { id: string; name: string; lastModify: string };
type Backup = {
  version: 1;
  taskId: string;
  shopId: string;
  shopName: string;
  category: string;
  draft: Row;
  savedAt: string;
  product: Record<string, unknown>;
};
type RoomInput = {
  bridge: BrowserBridge;
  task: Task;
  context: Pick<ExecutionContext, 'guard' | 'patch'>;
  directory: string;
  history: Task[];
  enabled: boolean;
};
type PageArgs = {
  phase: 'inspect' | 'list' | 'backup' | 'open' | 'select' | 'ready' | 'confirm' | 'after';
  shop: string;
  title: string;
  code: string;
  category: string;
  session: string;
  target?: Row;
  rows?: Row[];
};
type PageResult = {
  ok: boolean;
  waiting?: boolean;
  count?: number;
  rows?: Row[];
  product?: Record<string, unknown>;
};
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
function stop(reason: string): never {
  throw new ExecutionError('form_changed', '千牛草稿箱 · ' + reason, 'inspect_form', true);
}
function timestamp(row: Row) {
  const value = Date.parse(row.lastModify.replace(' ', 'T') + '+08:00');
  if (
    !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(row.lastModify) ||
    !Number.isFinite(value) ||
    new Date(value + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ') !== row.lastModify
  )
    stop('无法核对草稿修改时间，未选择清理对象');
  return value;
}
function assertRows(rows: Row[]) {
  const ids = new Set<string>(),
    labels = new Set<string>();
  for (const row of rows) {
    const label = JSON.stringify([row.name, row.lastModify]);
    if (
      !/^[1-9]\d{0,19}$/.test(row.id) ||
      !row.name?.trim() ||
      row.name.length > 240 ||
      ids.has(row.id) ||
      labels.has(label)
    )
      stop('草稿编号、名称和时间无法唯一核对');
    timestamp(row);
    ids.add(row.id);
    labels.add(label);
  }
}
function listDigest(rows: Row[]) {
  return sha(
    JSON.stringify(
      rows.map((r) => [r.id, r.name, r.lastModify]).sort((a, b) => a[0].localeCompare(b[0])),
    ),
  );
}

export function chooseOldDraft(rows: Row[], task: Task, history: Task[]) {
  if (rows.length !== 10) return;
  assertRows(rows);
  const before = Date.parse(task.startedAt || task.time);
  const local = history.filter(
    (t) =>
      t.shopId === task.shopId && t.platform === 'taobao' && t.webDraftOnly && t.id !== task.id,
  );
  if (
    local.some((prior) => {
      const log = prior.draftCleanup;
      return (
        log &&
        log.category === task.taobaoDraftCategory &&
        (log.state === 'pending' || log.state === 'uncertain')
      );
    })
  )
    stop('本店同类目有腾位结果待核对，请先核对原任务，不会再次删除');
  const test = (row: Row) =>
    local.some(
      (t) =>
        t.status === 'succeeded' &&
        t.goodsId === row.id &&
        t.result?.goodsId === row.id &&
        t.title === row.name &&
        (t.code === task.code ||
          (t.productSnapshot.id && t.productSnapshot.id === task.productSnapshot.id)) &&
        t.saveAttemptedAt &&
        Math.abs(Date.parse(t.saveAttemptedAt) - timestamp(row)) < 20000 &&
        t.productSnapshot.skus.length > 0 &&
        t.productSnapshot.skus.every((s) => s.stock.trim() === '0'),
    );
  const eligible = rows.filter(
    (row) =>
      timestamp(row) < before - 3000 &&
      !local.some(
        (t) =>
          t.status !== 'succeeded' &&
          (t.goodsId === row.id || (t.title === row.name && !!t.saveAttemptedAt)),
      ),
  );
  eligible.sort(
    (a, b) =>
      Number(test(b)) - Number(test(a)) || timestamp(a) - timestamp(b) || a.id.localeCompare(b.id),
  );
  return eligible[0];
}

// 仅在程序自己的新品表单执行。请求只使用当前页面已观察到的同源列表和草稿详情地址。
// 删除只能经页面草稿菜单的专用控件，不能调用删除 URL、通用“确定”或提交按钮。
export async function taobaoRoomPage(input: PageArgs): Promise<PageResult> {
  const fail = { ok: false };
  const visible = (el: Element) =>
    el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  const all = (s: string) => Array.from(document.querySelectorAll<HTMLElement>(s)).filter(visible);
  const entry = new URL(location.href);
  const matches = (field: string, expected: string) => {
    const fields = all(
      '#sell-field-' + field + ' input:not([type=hidden]),#sell-field-' + field + ' textarea',
    );
    return (
      !!expected && fields.length === 1 && (fields[0] as HTMLInputElement).value.trim() === expected
    );
  };
  const valid = () =>
    matches('title', input.title) &&
    matches('outerId', input.code) &&
    entry.href === location.href &&
    entry.origin === 'https://item.upload.taobao.com' &&
    entry.pathname === '/sell/v2/publish.htm' &&
    entry.searchParams.getAll('catId').length === 1 &&
    entry.searchParams.get('catId') === input.category &&
    !Array.from(entry.searchParams.keys()).some((k) =>
      /^(?:dbDraftId|draftId|id|itemId|goodsId|editId)$/i.test(k),
    ) &&
    document.body.innerText
      .split('\n')
      .slice(0, 12)
      .filter((s) => s.trim() === input.shop).length === 1;
  const store = document as Document & {
    __goodsRoom?: {
      key: string;
      page: string;
      selected?: string;
      clicked?: boolean;
      verifiedButton?: HTMLButtonElement;
      verifiedAt?: number;
    };
  };
  const same = () =>
    valid() &&
    store.__goodsRoom?.key === input.session &&
    store.__goodsRoom?.page === location.href;
  const countButton = () => {
    const buttons = all('button[type="button"]').filter(
      (b) =>
        b.querySelector('i.next-icon-email') &&
        !b.matches(':disabled,[aria-disabled=true]') &&
        b.closest('.next-btn-group') &&
        Array.from(b.closest('.next-btn-group')!.querySelectorAll<HTMLElement>('button')).filter(
          (v) =>
            visible(v) &&
            v.innerText.trim() === '保存草稿' &&
            !v.matches(':disabled,[aria-disabled=true]'),
        ).length === 1,
    );
    return buttons.length === 1 ? buttons[0] : undefined;
  };
  const read = async () => {
    if (!same()) return;
    const u = performance
      .getEntriesByType('resource')
      .map((r) => r.name)
      .reverse()
      .map((url) => new URL(url, location.href))
      .find(
        (u) =>
          !u.username &&
          !u.password &&
          u.origin === entry.origin &&
          u.pathname === '/sell/draftList.json' &&
          u.searchParams.getAll('catId').length === 1 &&
          u.searchParams.get('catId') === input.category,
      );
    if (!u) return;
    const res = await fetch(u, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok || !same()) return;
    const data = await res.json();
    if (
      data.success !== true ||
      !Array.isArray(data.list) ||
      data.count !== data.list.length ||
      data.count > 10
    )
      return;
    const rows: Row[] = [];
    for (const r of data.list) {
      if (
        (typeof r.id !== 'string' && !Number.isSafeInteger(r.id)) ||
        typeof r.name !== 'string' ||
        typeof r.lastModify !== 'string'
      )
        return;
      const url = new URL(r.loadUrl, location.href);
      if (
        !/^[1-9]\d{0,19}$/.test(String(r.id)) ||
        url.origin !== entry.origin ||
        url.username ||
        url.password ||
        url.hash ||
        url.pathname !== '/sell/v2/draft.htm' ||
        url.searchParams.size !== 1 ||
        url.searchParams.get('dbDraftId') !== String(r.id)
      )
        return;
      rows.push({ id: String(r.id), name: r.name, lastModify: r.lastModify });
    }
    return rows;
  };
  const intact = (rows: Row[] | undefined) =>
    rows?.length === 10 &&
    input.rows?.length === 10 &&
    input.rows.every(
      (a) =>
        rows.filter((b) => a.id === b.id && a.name === b.name && a.lastModify === b.lastModify)
          .length === 1,
    );
  const target = input.target;
  const matchRow = () => {
    const items = all('[class*="draftListItem-"]').filter(
      (r) =>
        r.querySelector<HTMLElement>('[class*="draftItemName-"]')?.innerText.trim() ===
          target?.name &&
        target &&
        r.textContent?.includes(target.lastModify),
    );
    if (items.length !== 1) return;
    const buttons = Array.from(
      items[0].querySelectorAll<HTMLElement>('a[class*="draftItemDelete-"]'),
    ).filter(
      (a) =>
        visible(a) &&
        a.innerText.trim() === '删除' &&
        !a.matches('[disabled],[aria-disabled=true]') &&
        /^(?:#|javascript:void\(0\);?|javascript:;)?$/i.test(a.getAttribute('href') || '') &&
        (!a.dataset.id || a.dataset.id === target?.id),
    );
    return buttons.length === 1 ? buttons[0] : undefined;
  };
  try {
    if (input.phase === 'inspect') {
      const b = countButton(),
        label = b?.innerText.trim() || '';
      if (!b && /草稿(?:箱|数量)?(?:已满|已达上限)/.test(document.body.innerText)) return fail;
      // 满额控件未出现时无清理授权。保持其它千牛版本原有草稿流程。
      if (!b || !/^\d+$/.test(label)) return { ok: true, count: 0 };
      const count = Number(label);
      if (count < 10) return { ok: true, count };
      if (!valid() || count !== 10) return fail;
      store.__goodsRoom = { key: input.session, page: entry.href };
      return { ok: true, count };
    }
    if (input.phase === 'after') {
      if (!valid()) return fail;
      if (!same()) store.__goodsRoom = { key: input.session, page: entry.href };
      const rows = await read();
      return rows && same() ? { ok: true, rows } : fail;
    }
    if (!same()) return fail;
    if (input.phase === 'list') {
      const rows = await read();
      return rows && same() ? { ok: true, rows } : fail;
    }
    if (
      !target ||
      !input.rows?.some(
        (r) => r.id === target.id && r.name === target.name && r.lastModify === target.lastModify,
      )
    )
      return fail;
    if (input.phase === 'backup') {
      if (!intact(await read()) || !same()) return fail;
      const url = new URL('/sell/v2/draft.htm', entry.origin);
      url.searchParams.set('dbDraftId', target.id);
      const res = await fetch(url, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok || !same()) return fail;
      const html = await res.text();
      if (!same() || html.length > 16 * 1024 * 1024) return fail;
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const scripts = Array.from(doc.scripts)
        .map((s) => s.textContent || '')
        .filter((s) => /^\s*window\.Json\s*=\s*\{/.test(s));
      if (scripts.length !== 1) return fail;
      const text = scripts[0],
        start = text.indexOf('{');
      let depth = 0,
        quoted = false,
        escape = false,
        end = start;
      for (; end < text.length; end++) {
        const c = text[end];
        if (quoted) {
          if (escape) escape = false;
          else if (c === '\\') escape = true;
          else if (c === '"') quoted = false;
        } else if (c === '"') quoted = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) break;
      }
      const data = JSON.parse(text.slice(start, end + 1)),
        form = data.models?.formValues;
      const desc = form?.descRepublicOfSell;
      if (
        !form ||
        String(desc?.descPageRenderParam?.catId) !== input.category ||
        desc?.descPageCommitParam?.newItem !== true ||
        (form.title !== target.name &&
          !(!form.title && /^草稿_\d{4}-\d\d-\d\d /.test(target.name))) ||
        (form.dbDraftId != null && String(form.dbDraftId) !== target.id) ||
        (form.itemId && String(form.itemId) !== '0')
      )
        return fail;
      const content = JSON.parse(desc.descPageCommitParam.templateContent || '{"groups":[]}');
      if (!Array.isArray(content.groups)) return fail;
      const templates =
        data.components?.tbExtractWay?.props?.subItems?.flatMap((o: any) => o.dataSource || []) ||
        [];
      const template = templates.find(
        (o: any) => String(o.value) === String(form.tbExtractWay?.template),
      )?.text;
      const product: Record<string, unknown> = { description: content, freightName: template };
      for (const name of [
        'title',
        'outerId',
        'price',
        'quantity',
        'catProp',
        'sku',
        'skuProps',
        'mainImagesGroup',
        'tbExtractWay',
        'deliveryTime',
        'location',
        'shippingArea',
        'startTime',
        'marketPrice',
        'subtitle',
        'sellPoint',
        'threeToFour',
        'whiteBg',
        'service',
        'sellProp',
        'itemProp',
      ]) {
        if (form[name] !== undefined) product[name] = form[name];
      }
      return same() ? { ok: true, product } : fail;
    }
    if (input.phase === 'open') {
      const button = countButton();
      if (
        !button ||
        button.innerText.trim() !== '10' ||
        all('[role=alertdialog],[role=dialog]').length
      )
        return fail;
      if (!matchRow()) button.click();
      return { ok: true };
    }
    if (input.phase === 'select') {
      if (store.__goodsRoom?.selected || all('[role=alertdialog],[role=dialog]').length)
        return fail;
      const button = matchRow();
      if (!button)
        return all('[class*="draftListItem-"]').length ? fail : { ok: false, waiting: true };
      store.__goodsRoom!.selected = target.id;
      button.click();
      return { ok: true };
    }
    if (input.phase === 'confirm' || input.phase === 'ready') {
      const confirm = () => {
        const modals = all('[role=alertdialog],[role=dialog]');
        if (modals.length !== 1) return;
        const dialog = modals[0],
          words = dialog.innerText.replace(/\s+/g, '');
        if (
          !/确定删除该草稿[?？]删除草稿不影响您现在编辑的内容/.test(words) ||
          /发布|上架|商品删除|批量|入仓/.test(words)
        )
          return;
        const buttons = Array.from(
          dialog.querySelectorAll<HTMLButtonElement>('button[type=button]'),
        ).filter(
          (b) =>
            visible(b) &&
            !b.disabled &&
            b.getAttribute('aria-disabled') !== 'true' &&
            b.innerText.trim() === '删除',
        );
        return buttons.length === 1 ? buttons[0] : undefined;
      };
      if (countButton()?.innerText.trim() !== '10') return fail;
      const b = confirm();
      if (!b && input.phase === 'ready' && !all('[role=alertdialog],[role=dialog]').length)
        return { ok: false, waiting: true };
      const marker = store.__goodsRoom;
      if (!b || !marker || marker.selected !== target.id || marker.clicked) return fail;
      if (input.phase === 'ready') {
        if (!intact(await read()) || !same() || b !== confirm()) return fail;
        marker.verifiedButton = b;
        marker.verifiedAt = performance.now();
        return { ok: true };
      }
      if (
        b !== marker.verifiedButton ||
        marker.verifiedAt === undefined ||
        performance.now() - marker.verifiedAt > 2000
      )
        return fail;
      marker.clicked = true;
      b.click();
      return { ok: true };
    }
    return fail;
  } catch {
    return fail;
  }
}

// 备份只保留商品字段；过滤敏感键和图片查询参数。文件名由本地记录确定。
function sanitizeBackup(product: Record<string, unknown>) {
  const value = JSON.stringify(product, (key, value) => {
    if (
      /(?:token|cookie|secret|password|session|signature|credential|authorization|csrf|accesskey|phone|mobile|login|account|username|sellerId|userId|__proto__|constructor|prototype)/i.test(
        key,
      )
    )
      return;
    if (typeof value === 'string')
      return value
        .replace(/((?:https?:)?\/\/[^\s?"'#()]+)[?#][^\s"'()]+/gi, '$1')
        .replace(/(?:Bearer\s+|(?:token|cookie|secret|signature|password)=)[^\s&]+/gi, '[已移除]');
    return value;
  });
  if (!value || value.length > 5 * 1024 * 1024) stop('商品备份不完整，未执行清理');
  return JSON.parse(value) as Record<string, unknown>;
}
function backupFile(directory: string, t: Task, id: string) {
  if (
    !/^[a-f0-9-]{36}$/.test(t.id) ||
    !/^order:[a-f0-9]{64}$/.test(t.shopId) ||
    !/^[1-9]\d{0,19}$/.test(id)
  )
    stop('无法核对原任务，未执行清理');
  return path.join(
    directory,
    'draft-backups',
    'taobao',
    t.shopId.slice(6),
    t.id + '-' + id + '.json',
  );
}
async function writeBackup(directory: string, t: Task, record: Backup) {
  const file = backupFile(directory, t, record.draft.id);
  const body = JSON.stringify(record, null, 2);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const handle = await fs.open(file, 'wx', 0o600);
  try {
    await handle.writeFile(body);
    await handle.sync();
  } finally {
    await handle.close();
  }
  if ((await fs.readFile(file, 'utf8')) !== body) stop('备份落盘校验失败，未执行清理');
  return sha(body);
}
export async function loadDraftBackup(directory: string, t: Task): Promise<Backup> {
  const log = t.draftCleanup;
  if (!log || !t.webDraftOnly || t.platform !== 'taobao') stop('原任务没有备份');
  const file = backupFile(directory, t, log.id);
  const stats = await fs.lstat(file);
  if (!stats.isFile() || stats.size > 24 * 1024 * 1024) stop('原备份格式不符');
  const data = await fs.readFile(file, 'utf8');
  if (sha(data) !== log.backupHash) stop('原备份内容有变动');
  const parsed = JSON.parse(data) as Backup;
  if (
    parsed.taskId !== t.id ||
    parsed.shopId !== t.shopId ||
    parsed.draft.id !== log.id ||
    parsed.category !== log.category
  )
    stop('原备份与任务不符');
  return parsed;
}

export async function ensureTaobaoRoom({
  bridge,
  context,
  task,
  directory,
  history,
  enabled,
}: RoomInput) {
  if (!enabled) return;
  const category = task.taobaoDraftCategory || '';
  if (
    !bridge.ownsCurrentTab ||
    !task.webDraftOnly ||
    task.webWarehouseOnly ||
    task.platform !== 'taobao' ||
    task.saveAttemptedAt ||
    task.goodsId ||
    task.status !== 'running' ||
    !task.shopName ||
    !task.productSnapshot?.title
  )
    stop('工作页或原任务未通过核对，未清理草稿');
  const args: Omit<PageArgs, 'phase'> = {
    shop: task.shopName,
    category,
    session: randomUUID(),
    title: task.productSnapshot.title.trim(),
    code: task.productSnapshot.outerId?.trim() || task.productSnapshot.code?.trim(),
  };
  const run = async (phase: PageArgs['phase']) => {
    context.guard();
    if (!bridge.ownsCurrentTab) stop('工作页已切换，请核对原记录');
    const result = await bridge.eval<PageResult>(
      '(' + taobaoRoomPage.toString() + ')(' + JSON.stringify({ ...args, phase }) + ')',
      6500,
    );
    context.guard();
    return result;
  };
  const original = task.draftCleanup;
  if (original && original.category !== category)
    stop('原任务已有清理记录且类目发生变化，请先核对');
  if (original && original.state !== 'backed_up') {
    if (original.state === 'removed') {
      const res = await run('inspect');
      if (res?.ok && typeof res.count === 'number' && res.count < 10) return;
      const fresh = await run('after');
      if (
        fresh.ok &&
        fresh.rows?.length === 9 &&
        !fresh.rows.some((r) => r.id === original.id) &&
        listDigest(fresh.rows) === original.remainingHash
      )
        return;
      stop('同一任务已腾位一次，当前仍满额，请核对');
    }
    const after = await run('after');
    if (
      after.ok &&
      after.rows?.length === 9 &&
      !after.rows.some((r) => r.id === original.id) &&
      listDigest(after.rows) === original.remainingHash
    ) {
      context.patch(
        { draftCleanup: { ...original, state: 'removed' } },
        '已只读确认原草稿腾位结果，不再删除',
      );
      return;
    }
    stop('已有清理操作，结果待核对，不会再次删除');
  }
  const inspect = await run('inspect');
  if (!inspect?.ok) stop('店铺、类目或容量未能核对，未执行清理');
  if (inspect.count !== 10) return;
  if (!/^[1-9]\d{0,15}$/.test(category)) stop('类目编号未确认，未执行清理');
  const list = await run('list');
  if (!list.ok || list.rows?.length !== 10) stop('页面数量与实时清单不符，未执行清理');
  const rows = list.rows;
  const target = chooseOldDraft(rows, task, history);
  if (!target) stop('没有能够安全核对的旧草稿，未执行清理');
  args.target = target;
  args.rows = rows;
  const backup = await run('backup');
  if (!backup.ok || !backup.product) stop('原草稿变化或无法完整备份，未执行清理');
  const fields = sanitizeBackup(backup.product);
  const remainingHash = listDigest(rows.filter((r) => r.id !== target.id));
  let journal: NonNullable<Task['draftCleanup']>;
  if (original) {
    // 确认按钮从未触发，且仅在备份、对象和其余九条均完全一致时继续同一笔清理。
    if (
      original.id !== target.id ||
      original.name !== target.name ||
      original.lastModify !== target.lastModify ||
      original.remainingHash !== remainingHash
    )
      stop('原草稿或其余清单已变化，已保留当前草稿');
    const saved = await loadDraftBackup(directory, task);
    if (JSON.stringify(fields) !== JSON.stringify(saved.product))
      stop('原草稿内容变化，未执行清理');
    journal = original;
  } else {
    const at = new Date().toISOString();
    const backupHash = await writeBackup(directory, task, {
      version: 1,
      taskId: task.id,
      shopId: task.shopId,
      shopName: task.shopName,
      category,
      draft: target,
      savedAt: at,
      product: fields,
    }).catch(() => stop('无法安全保存备份，已保留原草稿'));
    journal = { ...target, at, category, backupHash, state: 'backed_up', remainingHash };
    context.patch(
      { draftCleanup: journal },
      '同店同类目已满 10 条，已备份草稿 ' + target.id + '，原修改时间 ' + target.lastModify,
    );
  }
  context.guard();
  if (!(await run('open')).ok) stop('满额菜单未能核对，未执行清理');
  const waitFor = async (phase: 'select' | 'ready', timeout: number, message: string) =>
    bridge.wait(
      async () => {
        const result = await run(phase);
        if (!result.ok && !result.waiting) stop(message);
        return result.ok;
      },
      timeout,
      message,
    );
  await waitFor('select', 3000, '旧草稿名称或时间无法唯一核对，未执行清理');
  await waitFor('ready', 4000, '草稿清单或删除提示发生变化，未执行清理');
  context.guard();
  context.patch(
    { draftCleanup: { ...journal, state: 'pending' } },
    '已核对原草稿编号和专用删除弹窗，等待清理回执',
  );
  try {
    if (!(await run('confirm')).ok) stop('无法确认原草稿的删除结果');
    await bridge.wait(
      async () => {
        const { rows: after, ok } = await run('after');
        return (
          ok &&
          after?.length === 9 &&
          !after.some((r) => r.id === target.id) &&
          listDigest(after) === journal.remainingHash
        );
      },
      5500,
      '清理结果待核对',
    );
    context.patch(
      { draftCleanup: { ...journal, state: 'removed' } },
      '已确认只删除旧草稿 ' + target.id + '，另外 9 条记录未变化',
    );
  } catch {
    context.patch(
      { draftCleanup: { ...journal, state: 'uncertain' } },
      '清理结果待核对，不会自动再删',
    );
    stop('清理结果待核对，已停止，禁止再次删除');
  }
}
