import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { publicImageUrl, type PageProduct } from '../src/link-page';
import { resolveProductLink, type SourcePlatform } from '../src/product-links';
import type { Task } from '../src/types';
import { PageScriptEngine, type Scope, type Field } from './page-scripts';
import type { BrowserBridge } from './browser-bridge';

type NodeInfo = { field: Field; shape: string; values: string[] };
type Observation = { url: string; nodes: NodeInfo[]; blocked: boolean };
type Evaluate = (code: string) => Promise<unknown>;
type Bridge = Pick<BrowserBridge, 'eval' | 'fill'>;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// 只在页面内运行固定函数。候选值、输入框内容、链接等保留在本机。
function observe(
  scope: Scope,
  mark?: { index: number; token: string; url: string; field: Field; shape: string },
): Observation {
  const url = location.href;
  const jdPublic = scope === 'link' && location.origin === 'https://item.jd.com';
  let notice = (document.body?.innerText || '').slice(0, 1200);
  // 京东公开详情页的顶部导航常驻“你好，请登录 免费注册”。只排除已识别的导航问候，
  // 登录墙、表单、验证码及正文中其他登录提示仍然停止补读。
  if (
    jdPublic &&
    document.querySelector('#shortcut-2024 .login .link-login') &&
    document.querySelector('.sku-name .sku-name-title')
  ) {
    notice = notice.replace(/你好[，,]\s*请登录\s+免费注册/, '');
  }
  const blocked =
    !!document.querySelector('input[type=password]:not([hidden]),iframe[src*="captcha"]') ||
    /安全验证|访问受限|请完成验证|验证码登录|请先登录|商品不存在|已下架|宝贝不存在|拖动滑块|无权访问|权限不足|请完成安全验证|登录淘宝|身份验证|用户登录|请登录|商品已失效/.test(
      document.title + ' ' + notice,
    );
  const nodes: NodeInfo[] = [];
  if (blocked || (mark && mark.url !== url)) return { url, nodes, blocked: true };
  const visible = (el: HTMLElement) =>
    el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility === 'visible' &&
    !el.closest(
      'nav,aside,footer,[hidden],[aria-hidden=true],[role=dialog],[class*="recommend" i],[class*="related" i],[class*="advert" i]',
    );
  const shape = (el: HTMLElement) =>
    [el.parentElement, el]
      .map((node) =>
        [
          node?.tagName,
          ...Array.from(node?.classList || [])
            .slice(0, 4)
            .filter((v) => /^[a-zA-Z_-]{2,38}$/.test(v)),
        ].join('.'),
      )
      .join('>');
  if (scope === 'link') {
    if (jdPublic) {
      // 导航尾部可能混有品牌和店名。仅接受京东公开类目链接，并逐级核对父子编号。
      const crumbs = Array.from(
        document.querySelectorAll<HTMLElement>('#crumb-wrap .crumb, #crumb-wrap .breadcrumb'),
      ).filter(visible);
      if (crumbs.length === 1) {
        const links = Array.from(crumbs[0].querySelectorAll<HTMLAnchorElement>('a[href]')).filter(
          visible,
        );
        const labels: string[] = [];
        let parent = '';
        const valid =
          links.length >= 2 &&
          links.length <= 5 &&
          links.every((link) => {
            const address = new URL(link.href);
            const path = address.searchParams.get('cat') || '';
            const label = link.innerText.trim().replace(/\s+/g, ' ');
            if (
              address.origin !== 'https://list.jd.com' ||
              address.username ||
              address.password ||
              address.pathname !== '/list.html' ||
              address.searchParams.getAll('cat').length !== 1 ||
              !label ||
              label.length > 60 ||
              /[<>]|https?:|请登录|推荐/.test(label)
            )
              return false;
            const level = path.split(',').at(-1)!;
            if (
              !/^[1-9]\d{0,19}$/.test(level) ||
              path !== (parent ? parent + ',' : '') + level ||
              parent.split(',').includes(level)
            )
              return false;
            parent = path;
            labels.push(label);
            return true;
          });
        if (valid)
          nodes.push({
            field: 'sourceCategory',
            shape: shape(crumbs[0]),
            values: [labels.join(' > '), parent.split(',').at(-1)!],
          });
      }
    }
    const headings = document.querySelectorAll<HTMLElement>(
      '[class*="headline" i],[class*="subject" i],[class*="goods_name" i],[class*="item-name" i],[class*="product-name" i],[data-testid*="title" i]',
    );
    for (const el of [...headings].slice(0, 50)) {
      if (!visible(el) || el.closest('a,button,form') || el.querySelector('a,button,input'))
        continue;
      const value = el.innerText.trim().replace(/\s+/g, ' ');
      if (
        value.length < 4 ||
        value.length > 180 ||
        /登录|验证码|推荐|猜你喜欢|店铺首页|商品详情$|^https?:|二维码|加载中|下载APP|扫一扫|人气榜|排行榜/.test(
          value,
        )
      )
        continue;
      nodes.push({ field: 'title', shape: shape(el), values: [value] });
    }
    const groups = document.querySelectorAll<HTMLElement>(
      '[class*="hero" i],[class*="photos" i],[class*="preview" i],[class*="album" i],[class*="slide" i],[class*="magnif" i],[class*="richtext" i],[class*="description" i],[class*="introduction" i],[class*="detail-pic" i]',
    );
    for (const el of [...groups].slice(0, 50)) {
      if (!visible(el)) continue;
      const field = /richtext|description|introduction|detail-pic/i.test(el.className)
        ? 'detail'
        : 'main';
      const values = [
        ...new Set(
          [...el.querySelectorAll('img')]
            .filter(
              (img) =>
                visible(img) &&
                !img.closest('a') &&
                Math.max(img.naturalWidth, img.width) >= 200 &&
                Math.max(img.naturalHeight, img.height) >= 180,
            )
            .map((img) => img.dataset.src || img.currentSrc || img.src)
            .filter(
              (v) => v && v.length <= 4096 && !/logo|avatar|icon|sprite|qrcode|\.svg/i.test(v),
            ),
        ),
      ].slice(0, field === 'main' ? 12 : 60);
      if (values.length) nodes.push({ field, shape: shape(el), values });
    }
  } else {
    const inputs: HTMLElement[] = [];
    for (const el of [
      ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea'),
    ].slice(0, 300)) {
      if (
        !['text', 'textarea'].includes(el.type) ||
        !visible(el) ||
        el.disabled ||
        el.readOnly ||
        el.closest('[role=combobox],table,[class*="sku" i],[class*="select" i]')
      )
        continue;
      const label = (
        el.labels?.[0]?.innerText ||
        el.getAttribute('aria-label') ||
        el.closest('[class*="field"],[class*="form-item"]')?.querySelector('label')?.innerText ||
        el.placeholder ||
        ''
      )
        .replace(/[\s*：:]/g, '')
        .replace(/^(请)?输入/, '');
      const field = /^(商品标题|商品名称|宝贝标题|宝贝名称|产品名称|产品标题|商品主标题)$/.test(
        label,
      )
        ? 'title'
        : /^(商品货号|货号|商家编码|外部编码|商家货号|商品款号)$/.test(label)
          ? 'outerId'
          : undefined;
      if (!field || (scope === 'shop' && field !== 'title')) continue;
      if (
        /password|mobile|phone|price|stock|sku|captcha|验证码|售价|价格|库存|密码|手机/i.test(
          [el.id, el.name, el.placeholder, el.autocomplete].join(' '),
        )
      )
        continue;
      inputs.push(el);
      nodes.push({ field, shape: shape(el) + ':' + label, values: [el.value] });
    }
    if (
      mark &&
      scope === 'fill' &&
      nodes[mark.index]?.field === mark.field &&
      nodes[mark.index].shape === mark.shape &&
      nodes[mark.index].values[0] === '' &&
      nodes.filter((n) => n.field === mark.field).length === 1
    )
      inputs[mark.index].setAttribute('data-agent-field', mark.token);
  }
  return { url, nodes: nodes.slice(0, 24), blocked: false };
}

function shopUrl(platform: SourcePlatform, id: string, url: string) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port || u.username || u.password || !/^\d+$/.test(id))
    return false;
  const hosts =
    platform === 'jd'
      ? ['ware.shop.jd.com', 'wares-jdm.jd.com', 'ware-jdm.jd.com', 'item.shop.jd.com']
      : platform === 'taobao'
        ? [
            'item.upload.taobao.com',
            'item.publish.taobao.com',
            'upload.taobao.com',
            'sell.publish.tmall.com',
          ]
        : platform === 'pdd'
          ? ['mms.pinduoduo.com']
          : [];
  const ids = ['wareId', 'ware_id', 'itemId', 'item_id', 'id', 'goods_id', 'skuId'].flatMap((k) =>
    platform === 'pdd' && k !== 'goods_id' ? [] : u.searchParams.getAll(k),
  );
  return (
    hosts.includes(u.hostname) &&
    /edit|publish|goods_add/i.test(u.pathname) &&
    ids.length > 0 &&
    ids.every((v) => v === id)
  );
}

// 再校验一次来自页面/浏览器桥的结构。模型只接收有限长度的标签、类名和已知字段名。
const domPart = /^[A-Z][A-Z0-9_-]{0,47}(?:\.[a-zA-Z_-]{2,38}){0,4}$/;
function usable(node: NodeInfo, scope: Scope, platform: SourcePlatform, expectedTitle?: string) {
  const { shape, field, values } = node;
  if (
    typeof shape !== 'string' ||
    shape.length > 440 ||
    !Array.isArray(values) ||
    !values.every((v) => typeof v === 'string')
  )
    return false;
  if (field === 'record')
    return (
      scope === 'shop' &&
      platform === 'douyin' &&
      /^data(?:\.[a-zA-Z_]{1,32}){0,4}$/.test(shape) &&
      values.length === 1 &&
      /^[a-f0-9]{64}$/.test(values[0])
    );
  const [dom, label, ...extra] = shape.split(':');
  const parts = dom.split('>');
  if (extra.length || parts.length !== 2 || !parts.every((part) => domPart.test(part)))
    return false;
  if (scope === 'link') {
    if (label !== undefined) return false;
    if (field === 'sourceCategory')
      return (
        platform === 'jd' &&
        /\.crumb(?:\.|$)|\.breadcrumb(?:\.|$)/.test(parts[1]) &&
        values.length === 2 &&
        values[0].length <= 200 &&
        /^[^<>\r\n]{1,60}(?: > [^<>\r\n]{1,60}){1,4}$/.test(values[0]) &&
        /^[1-9]\d{0,19}$/.test(values[1])
      );
    if (field === 'main' || field === 'detail')
      return (
        values.length > 0 &&
        values.length <= (field === 'main' ? 12 : 60) &&
        values.every((v) => !!publicImageUrl(platform, v))
      );
    return (
      field === 'title' &&
      values.length === 1 &&
      values[0].trim().length >= 4 &&
      values[0].length <= 180
    );
  }
  if (!label || values.length !== 1 || !/^(INPUT|TEXTAREA)(\.|$)/.test(parts[1])) return false;
  if (
    field === 'title'
      ? !/^(商品标题|商品名称|宝贝标题|宝贝名称|产品名称|产品标题|商品主标题)$/.test(label)
      : field !== 'outerId' || !/^(商品货号|货号|商家编码|外部编码|商家货号|商品款号)$/.test(label)
  )
    return false;
  return scope === 'fill'
    ? values[0] === ''
    : scope === 'shop' && field === 'title' && values[0].trim() === expectedTitle;
}

export class PageAgent extends PageScriptEngine {
  private async locate(
    scope: Scope,
    platform: SourcePlatform,
    fields: Field[],
    observePage: () => Promise<Observation>,
    valid: (url: string) => boolean,
    signal: AbortSignal,
    guard: () => void,
    expectedTitle?: string,
  ) {
    const check = () => {
      signal.throwIfAborted();
      guard();
    };
    check();
    if (!fields.length || !this.enabled(scope)) return;
    const scan = async () => {
      check();
      const page = await observePage();
      check();
      if (
        !page ||
        page.blocked !== false ||
        !valid(page.url) ||
        !Array.isArray(page.nodes) ||
        page.nodes.length > 24
      )
        return;
      return page;
    };
    const before = await scan();
    if (!before) return;
    const unique = (page: Observation, node: NodeInfo) =>
      page.nodes.filter(
        (n) => n.field === node.field && (scope !== 'link' || n.shape === node.shape),
      ).length === 1;
    const candidates = before.nodes
      .map(({ field, shape }, id) => ({ field, shape, id }))
      .filter(
        ({ field, id }) =>
          fields.includes(field) &&
          unique(before, before.nodes[id]) &&
          usable(before.nodes[id], scope, platform, expectedTitle),
      );
    if (!candidates.length) return;
    if (scope !== 'link' && candidates.length !== 1) return;
    const plan = await this.plan(scope, platform, new URL(before.url).hostname, candidates, signal);
    check();
    if (!plan) return;
    const { selection, unchanged } = plan;
    await wait(160, undefined, { signal });
    const after = await scan();
    if (!after || after.url !== before.url || !this.enabled(scope) || !unchanged()) return;
    for (const index of Object.values(selection)) {
      if (
        !unique(after, before.nodes[index]) ||
        JSON.stringify(before.nodes[index]) !== JSON.stringify(after.nodes[index])
      )
        return;
    }
    return {
      page: after,
      ...plan,
      commit: () => {
        check();
        plan.commit();
      },
    };
  }
  async recoverLink(
    raw: string,
    base: PageProduct,
    read: Evaluate,
    signal: AbortSignal,
  ): Promise<PageProduct> {
    signal.throwIfAborted();
    if (base.blocked || !this.enabled('link')) return base;
    try {
      if (
        base.title &&
        base.main.length &&
        base.detail.length &&
        (base.sourceCategory || base.sourceCategoryId)
      )
        return base;
      const fields: Field[] = [];
      if (!base.title) fields.push('title');
      if (!base.main.length) fields.push('main');
      if (!base.detail.length) fields.push('detail');
      let identity: ReturnType<typeof resolveProductLink> | undefined;
      const valid = (url: string) => {
        const landed = resolveProductLink(raw, url);
        if (identity && identity.goodsId !== landed.goodsId) return false;
        identity = landed;
        return true;
      };
      const source = resolveProductLink(raw, (await read('location.href')) as string);
      identity = source;
      if (source.platform === 'jd' && !base.sourceCategory && !base.sourceCategoryId && base.title)
        fields.push('sourceCategory');
      const hit = await this.locate(
        'link',
        source.platform,
        fields,
        () => read('(' + observe.toString() + ')("link")') as Promise<Observation>,
        valid,
        signal,
        () => {},
      );
      if (!hit) return base;
      const item = { ...base };
      for (const [key, index] of Object.entries(hit.selection)) {
        const values = hit.page.nodes[index].values;
        if (key === 'title') item.title = values[0];
        if (key === 'sourceCategory') {
          item.sourceCategory = values[0];
          item.sourceCategoryId = values[1];
          item.categorySource = '京东商品页类目导航';
        }
        if (key === 'main' || key === 'detail') {
          const pictures = values.map((v) => publicImageUrl(source.platform, v));
          if (pictures.some((v) => !v)) return base;
          item[key] = pictures as string[];
        }
      }
      if (!item.title) return base;
      hit.commit();
      const names = Object.keys(hit.selection).map((k) =>
        k === 'main'
          ? '主图'
          : k === 'detail'
            ? '详情图'
            : k === 'sourceCategory'
              ? '来源类目'
              : '标题',
      );
      return {
        ...item,
        warnings: [
          ...base.warnings.filter(
            (w) =>
              !(item.main.length && w === '请补充主图') &&
              !(item.detail.length && w === '未能读取详情图，请核对来源详情页'),
          ),
          'Agent ' +
            (hit.cached ? '复用已验证规则' : '重新定位') +
            '读取' +
            names.join('、') +
            '，请核对',
        ],
      };
    } catch {
      signal.throwIfAborted();
      return base;
    }
  }
  async readShop(
    platform: SourcePlatform,
    id: string,
    title: string,
    bridge: Pick<Bridge, 'eval'>,
    signal: AbortSignal,
    guard: () => void,
  ) {
    if (!title?.trim()) return;
    try {
      const hit = await this.locate(
        'shop',
        platform,
        ['title'],
        () => bridge.eval<Observation>('(' + observe.toString() + ')("shop")'),
        (url) => shopUrl(platform, id, url),
        signal,
        guard,
        title.trim(),
      );
      if (!hit || hit.selection.title === undefined) return;
      const value = hit.page.nodes[hit.selection.title].values[0].trim();
      if (value !== title.trim()) return;
      hit.commit();
      return value;
    } catch {
      signal.throwIfAborted();
      guard();
      return;
    }
  }
  /** 详情接口包装层改版时，只读相同编号的完整原记录。路径来自已有响应，模型只能选序号。 */
  async readDouyinRecord(
    id: string,
    first: unknown,
    again: () => Promise<unknown>,
    signal: AbortSignal,
    guard: () => void,
  ) {
    const url = 'https://fxg.jinritemai.com/product/tproduct/previewDetail';
    let firstRead = true;
    let selected: Record<string, unknown> | undefined;
    const scan = async (): Promise<Observation> => {
      const source = firstRead ? first : await again();
      firstRead = false;
      const nodes: NodeInfo[] = [];
      let count = 0;
      const inspect = (raw: unknown, path: string[], depth: number) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw) || depth > 4 || ++count > 64)
          return;
        const object = raw as Record<string, unknown>;
        if (object.product_id != null) {
          if (
            String(object.product_id) === id &&
            typeof object.name === 'string' &&
            object.name.trim() &&
            (Array.isArray(object.spec_prices) ||
              typeof object.discount_price === 'number' ||
              typeof object.market_price === 'number')
          ) {
            nodes.push({
              field: 'record',
              shape: path.join('.'),
              values: [
                digest([
                  id,
                  object.name,
                  object.spec_prices,
                  object.discount_price,
                  object.market_price,
                ]),
              ],
            });
            selected = object;
          }
          return;
        }
        for (const [key, child] of Object.entries(object).slice(0, 50)) {
          if (
            /^(?:data|result|payload|item|product|goods|detail|info|base|product_?info|product_?detail|item_?info|item_?detail|goods_?detail|goods_?info)$/i.test(
              key,
            )
          )
            inspect(child, [...path, key], depth + 1);
        }
      };
      inspect(source, ['data'], 0);
      return { url, nodes, blocked: nodes.length !== 1 || count > 64 };
    };
    try {
      const hit = await this.locate(
        'shop',
        'douyin',
        ['record'],
        scan,
        (u) => u === url,
        signal,
        guard,
      );
      if (!hit || hit.selection.record !== 0 || !selected) return;
      hit.commit();
      return selected;
    } catch {
      signal.throwIfAborted();
      guard();
      return;
    }
  }
  async fillJd(
    task: Task,
    field: 'title' | 'outerId',
    bridge: Bridge,
    signal: AbortSignal,
    guard: () => void,
  ) {
    return this.fillListingField('jd', task, field, bridge, signal, guard);
  }
  async fillTaobao(
    task: Task,
    field: 'title' | 'outerId',
    bridge: Bridge,
    signal: AbortSignal,
    guard: () => void,
  ) {
    return this.fillListingField('taobao', task, field, bridge, signal, guard);
  }
  private async fillListingField(
    platform: 'taobao' | 'jd',
    task: Task,
    field: 'title' | 'outerId',
    bridge: Bridge,
    signal: AbortSignal,
    guard: () => void,
  ) {
    const value = (
      field === 'title'
        ? task.productSnapshot.title
        : task.productSnapshot.outerId || task.productSnapshot.code
    ).trim();
    const permitted = () =>
      task.platform === platform &&
      !task.goodsId &&
      !task.saveAttemptedAt &&
      this.enabled('fill') &&
      (platform === 'jd' ||
        (task.webDraftOnly === true && !task.webWarehouseOnly && !!task.shopName));
    if (!value || !permitted()) return false;
    const shopGate =
      platform === 'taobao'
        ? 'document.body.innerText.split("\\n").slice(0,12).filter(v=>v.trim()===' +
          JSON.stringify(task.shopName) +
          ').length===1'
        : 'true';
    const read = () =>
      bridge.eval<Observation>('(' + shopGate + ')?(' + observe.toString() + ')("fill"):null');
    const valid = (url: string) => {
      const u = new URL(url);
      if (platform === 'taobao')
        return (
          u.origin === 'https://item.upload.taobao.com' &&
          !u.username &&
          !u.password &&
          !u.hash &&
          u.pathname === '/sell/v2/publish.htm' &&
          u.searchParams.getAll('catId').length === 1 &&
          /^[1-9]\d*$/.test(u.searchParams.get('catId') || '') &&
          ![...u.searchParams.keys()].some((k) =>
            /^(?:id|dbDraftId|draftId|itemId|goodsId|editId)$/i.test(k),
          )
        );
      return (
        u.origin === 'https://wares-jdm.jd.com' &&
        !u.username &&
        !u.password &&
        !u.hash &&
        u.pathname === '/popPublish/' &&
        ![...u.searchParams.keys()].some((k) =>
          /^(id|draft_?id|ware_?id|product_?id|sku_?id|item_?id|goods_?id)$/i.test(k),
        )
      );
    };
    let hit;
    try {
      hit = await this.locate('fill', platform, [field], read, valid, signal, guard);
    } catch {
      signal.throwIfAborted();
      guard();
      return false;
    }
    if (!hit || !permitted()) return false;
    const index = hit.selection[field];
    if (index === undefined || hit.page.nodes[index].values[0] !== '') return false;
    const token = randomUUID();
    const mark = { index, field, token, url: hit.page.url, shape: hit.page.nodes[index].shape };
    const selector = '[data-agent-field="' + token + '"]';
    const check = () => {
      guard();
      signal.throwIfAborted();
      if (!permitted() || !hit.unchanged()) throw Error('任务已变化，停止自动定位');
    };
    check();
    await bridge.eval(
      '(' + shopGate + ')&&(' + observe.toString() + ')("fill",' + JSON.stringify(mark) + ')',
    );
    check();
    if (
      !(await bridge.eval(
        '(' +
          shopGate +
          ')&&location.href===' +
          JSON.stringify(mark.url) +
          ' && document.querySelectorAll(' +
          JSON.stringify(selector) +
          ').length===1',
      ))
    )
      return false;
    check();
    await bridge.fill(selector, value, 'keyboard', '');
    await wait(200, undefined, { signal });
    check();
    const after = await read();
    check();
    if (
      !after ||
      after.url !== mark.url ||
      after.blocked ||
      after.nodes.filter((n) => n.field === field).length !== 1 ||
      after.nodes[index]?.field !== field ||
      after.nodes[index].shape !== mark.shape ||
      after.nodes[index].values[0] !== value
    )
      throw Error('Agent 填写后未能核对原字段，已停止');
    hit.commit();
    return true;
  }
}
