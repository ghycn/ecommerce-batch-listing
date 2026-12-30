// 与千牛表单交互的函数会序列化到页面执行，不能引用模块变量。
export function exactCategory(rows: string[], wanted: string) {
  const parts = (s: string) =>
    s
      .split(/\s*>+\s*/)
      .map((part) => part.trim())
      .filter(Boolean);
  const target = parts(wanted);
  if (!target.length) return -1;
  const matches = rows.flatMap((text, i) => {
    const path = parts(text);
    return path.length >= target.length &&
      target.every((part, index) => path[path.length - target.length + index] === part)
      ? [i]
      : [];
  });
  return matches.length === 1 ? matches[0] : -1;
}

export function matchOption(wanted: string, options: string[], brand = false) {
  const normal = (s: string) => s.trim().normalize('NFC');
  const key = normal(wanted);
  if (!key) return '';
  let choices = options.filter((s) => normal(s) === key);
  if (!choices.length && brand)
    choices = options.filter((s) => s.split(/[／/]/).some((part) => normal(part) === key));
  return choices.length === 1 ? choices[0] : '';
}

type Photo = { width: number; height: number; size: number };
export type DetailPhoto = Photo & { url: string; id: string; name: string };

// 千牛「以图发品」首批主图和详情合计 20 张。后续图片在编辑页补入，不拆成多件商品。
export function draftPhotoBatches({ main, detail }: { main: string[]; detail: string[] }) {
  const first = Math.max(0, 20 - main.length);
  return { main, detail: detail.slice(0, first), remaining: detail.slice(first) };
}

export function imageOrder(actual: Photo[], main: Photo[], detail: Photo[]) {
  const key = (m: Photo) => [m.width, m.height, m.size].join(':');
  const source = [...main, ...detail].map(key);
  const seen = actual.map(key);
  if (
    !detail.length ||
    new Set(source).size !== source.length ||
    new Set(seen).size !== seen.length ||
    seen.some((k) => !source.includes(k))
  )
    return null;
  const find = (images: Photo[]) => images.map((m) => seen.indexOf(key(m)));
  const ordered = find(detail);
  if (ordered.includes(-1)) return null;
  const covers = find(main);
  return { main: covers.includes(-1) ? [] : covers, detail: ordered };
}

// 仅调用已渲染的图片编辑控件。控件结构、图片元数据或规格值变化时停止，避免串图。
// React 16/17 的宿主节点引用可能指向上一次渲染，需要先找到当前树。
export function formImages(
  action:
    | { kind: 'read' }
    | { kind: 'order'; main: number[]; detail: number[]; urls: string[]; append?: DetailPhoto[] }
    | {
        kind: 'sku';
        row: number;
        spec: string;
        image: { url: string; pix: string; name: string };
        slot: 'spec' | 'search';
        write: boolean;
      },
) {
  type Fiber = {
    return?: Fiber;
    alternate?: Fiber;
    stateNode?: { current?: Fiber };
    memoizedProps: Record<string, any>;
    type?: { displayName?: string };
  };
  const components = (el: Element | null) => {
    if (!el) return [];
    const key = Object.keys(el).find((k) => /^__react(InternalInstance|Fiber)\$/.test(k));
    if (!key) return [];
    const host = (el as unknown as Record<string, Fiber>)[key];
    let root = host;
    while (root.return) root = root.return;
    const list: Fiber[] = [];
    for (
      let f: Fiber | undefined =
        root.stateNode?.current === root.alternate && host.alternate ? host.alternate : host;
      f;
      f = f.return
    )
      list.push(f);
    return list;
  };
  if (action.kind === 'sku') {
    const tr = document.querySelectorAll('#sell-field-sku table tbody tr')[action.row];
    const cell = tr?.querySelector('td.sell-sku-cell-skuUniqueTitle');
    if (cell && cell.querySelector('textarea')?.value !== action.spec) return false;
    const target = action.slot === 'spec' ? cell : tr?.querySelector('td.sell-sku-cell-image');
    if (!target) return 'absent';
    const el = target.querySelector('.sell-component-image-v2');
    if (!el) return false;
    const matches = () =>
      Array.from(target.querySelectorAll('img.image-item')).some((i) => {
        const src = (i as HTMLImageElement).src.split('?')[0];
        const url = new URL(action.image.url, location.href).href.split('?')[0];
        return src === url || src.startsWith(url + '_');
      });
    if (matches()) return true;
    if (!action.write || target.querySelector('img.image-item')) return false;
    const props = components(el).find((f) => f.type?.displayName === 'ImageV2')?.memoizedProps;
    if (!props || props.readonly || typeof props.onChange !== 'function') return false;
    props.onChange([action.image]);
    return true;
  }
  const panel = components(
    document.querySelector('#sell-field-descRepublicOfSell img.image-item'),
  ).find(
    (f) =>
      Array.isArray(f.memoizedProps?.groupList) &&
      typeof f.memoizedProps.onDragComplete === 'function',
  )?.memoizedProps;
  if (!panel || panel.templateSellerGroups?.length) return null;
  const groups = panel.groupList;
  const entries = groups.map((group: any) => {
    const part = group?.components?.[0];
    if (group?.components?.length !== 1 || !part?.picMeta || !part.boxStyle?.['background-image'])
      return null;
    const { width, height, size } = part.picMeta;
    return { width, height, size, url: part.boxStyle['background-image'] };
  });
  if (entries.some((m: any) => !m || !m.size || !m.width || !m.height)) return null;
  if (action.kind === 'read') return entries;
  if (JSON.stringify(entries.map((m: any) => m.url)) !== JSON.stringify(action.urls)) return false;
  const nextGroups = action.detail.map((i) => groups[i]);
  if (action.append?.length) {
    if (panel.readonly || !nextGroups.length || nextGroups.some((g) => !g)) return false;
    const used = new Set(action.urls);
    for (const photo of action.append) {
      if (
        ![photo.width, photo.height, photo.size].every((n) => Number.isSafeInteger(n) && n > 0) ||
        !/^\d+$/.test(photo.id) ||
        !/^(?:https:)?\/\/[\w.-]+\.alicdn\.com\//i.test(photo.url) ||
        used.has(photo.url)
      )
        return false;
      used.add(photo.url);
      // 仅复制本商品中单张、同宽的纯图模块，保留编辑器使用的布局与样式。
      const template = action.detail
        .map((i) => groups[i])
        .find((g) => Number(g.components[0].picMeta.width) === photo.width);
      if (!template) return false;
      const group = structuredClone(template);
      const part = group.components[0];
      const meta = part.picMeta;
      const oldUrl = part.boxStyle['background-image'];
      if (meta.url && meta.url !== oldUrl) return false;
      const scale = photo.height / Number(meta.height);
      const replacements = new Map<string, string>();
      for (const item of [group, part]) {
        for (const key of ['id', 'uuid', 'groupId', 'componentId']) {
          const original = item[key];
          if (typeof original !== 'string' || !original) continue;
          // 千牛以同一个 groupId 关联模块与内部图片，不能分别生成三个不同的编号。
          const prefix = original.match(/^(group|component)/)?.[1] || '';
          if (!replacements.has(original))
            replacements.set(original, prefix + crypto.randomUUID().replaceAll('-', ''));
          item[key] = replacements.get(original);
        }
        for (const box of [item, item.boxStyle, item.style, item.imgStyle]) {
          if (!box) continue;
          if (typeof box.height === 'number') box.height = Math.round(box.height * scale);
          else if (typeof box.height === 'string' && /^\d+(?:\.\d+)?px$/.test(box.height))
            box.height = Math.round(parseFloat(box.height) * scale) + 'px';
        }
      }
      part.boxStyle['background-image'] = photo.url;
      Object.assign(meta, {
        id: photo.id,
        width: photo.width,
        height: photo.height,
        size: photo.size,
      });
      if ('url' in meta) meta.url = photo.url;
      if ('name' in meta) meta.name = photo.name;
      if ('picId' in meta) meta.picId = photo.id;
      if ('fileName' in meta) meta.fileName = photo.name;
      if ('pix' in meta) meta.pix = photo.width + 'x' + photo.height;
      nextGroups.push(group);
    }
  }
  if (action.main.length) {
    const editor = components(document.querySelector('#sell-field-mainImagesGroup img')).find(
      (f) =>
        f.memoizedProps?._id === 'mainImagesGroup' &&
        Array.isArray(f.memoizedProps.value) &&
        typeof f.memoizedProps.onChange === 'function',
    )?.memoizedProps;
    if (!editor || editor.readonly) return false;
    const next = action.main.map((i) => {
      const { url, width, height } = entries[i];
      return (
        editor.value.find((m: any) => m.url === url) || {
          url,
          width: String(width),
          height: String(height),
          pix: width + 'x' + height,
        }
      );
    });
    if (
      JSON.stringify(next.map((m) => m.url)) !== JSON.stringify(editor.value.map((m: any) => m.url))
    )
      editor.onChange(next);
  }
  if (
    action.append?.length ||
    action.detail.length !== groups.length ||
    action.detail.some((n, i) => n !== i)
  )
    panel.onDragComplete(nextGroups, panel.templateSellerGroups);
  return true;
}

export function readBrand() {
  const root = document.getElementById('sell-field-p-20000');
  if (!root) return null;
  const input = root.querySelector<HTMLInputElement>('.next-select-auto-complete input');
  const trigger = root.querySelector<HTMLElement>('.next-select-trigger');
  let value = input?.value.trim() || trigger?.innerText.trim() || '';
  // 搜索输入框可保留未提交的文字。新版组合框只读取失焦后提交给类目组件的值。
  if (input) {
    type BrandNode = {
      return?: BrandNode;
      type?: { displayName?: string };
      stateNode?: { props?: { value?: { text?: string } } };
    };
    const key = Object.keys(input).find((k) => /^__react(InternalInstance|Fiber)\$/.test(k));
    if (key)
      for (
        let node: BrandNode | undefined = (input as unknown as Record<string, BrandNode>)[key];
        node;
        node = node.return
      ) {
        if (node.type?.displayName !== 'SellCatPropCombobox' || !node.stateNode?.props) continue;
        value = node.stateNode.props.value?.text?.trim() || '';
        break;
      }
  }
  return {
    value: value === '请选择' ? '' : value,
    entered: input?.value.trim() || '',
    custom: !!input,
    required:
      !!root.querySelector('.required,.next-form-item-required') ||
      !!root
        .querySelector<HTMLElement>('.sell-component-info-wrapper-label')
        ?.innerText.includes('*'),
    invalid: !!root.querySelector('.next-message-error,.next-input-error,.next-select-error'),
  };
}

export function freightName(configured: string, bearer: string, draft: boolean) {
  return configured.trim() || (draft && bearer === '卖家承担' ? '系统模板-商家默认模板' : '');
}

export function originSelected(text: string, province: string, city: string) {
  const clean = (v: string) => v.replace(/\s/g, '').replace(/[省市]$/, '');
  const parts = text.trim().split(/\s*(?:\/|>|\s+)\s*/);
  return (
    parts.length === 2 && clean(parts[0]) === clean(province) && clean(parts[1]) === clean(city)
  );
}
