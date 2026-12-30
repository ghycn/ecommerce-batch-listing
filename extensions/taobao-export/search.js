import { site, listingItem, targets, detailLink } from './platforms';
import { resolveCategory, suggestions } from './product.mjs';
import { downloadData, localCatalog } from './workbook';
import { readDtsRows, workbookCategory } from '../../src/link-data';
import { publicImageUrl } from '../../src/link-page';
import { addDetails, matchPackages } from './merge.mjs';
import css from './style.css?inline';

// 仅在用户展开后请求当前商品的规格图，保留原始选项和空图位置。
function addPreview(parent, item) {
  const entries = item.packageRows
    ? item.packageRows.map((r) => ({
        label: r['SKU规格名称'] || [r['规格1'], r['规格2'], r['规格3']].filter(Boolean).join(' / '),
        image: r['SKU规格图'],
        price: r['SKU价格'],
        stock: r['SKU库存'],
        id: r['SKU编码'],
      }))
    : item.variants.map((v) => ({
        label: v.options.map((o) => o.value).join(' / '),
        image: v.image,
        price: v.price,
        stock: v.sourceStock,
        id: v.sourceId,
      }));
  if (!entries.length || !entries.some((r) => r.label || r.image)) return;
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = '核对规格和图片（' + entries.length + ' 款）';
  details.append(summary);
  details.ontoggle = () => {
    if (!details.open || details.childElementCount > 1) return;
    const counts = new Map();
    const rows = entries.map((entry) => ({
      ...entry,
      image: publicImageUrl(item.platform, entry.image),
    }));
    for (const row of rows) if (row.image) counts.set(row.image, (counts.get(row.image) || 0) + 1);
    for (const row of rows) {
      const line = document.createElement('div');
      line.className = 'sku';
      const photo = document.createElement('span');
      photo.textContent = '无图';
      if (row.image) {
        const link = document.createElement('a');
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.href = row.image;
        link.title = '查看原规格图';
        const img = document.createElement('img');
        img.alt = row.label || '规格图';
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        img.onerror = () => {
          link.textContent = '查看原图';
        };
        img.src = row.image;
        link.append(img);
        photo.replaceChildren(link);
      }
      const caption = document.createElement('div');
      caption.textContent = row.label || '未提供规格名称';
      const info = document.createElement('small');
      info.textContent = [
        row.id ? 'SKU ' + row.id : '',
        row.price ? '¥' + row.price : '待补价',
        row.stock ? '库存 ' + row.stock : '库存待核对',
        counts.get(row.image) > 1 ? '多款共用此链接' : '',
      ]
        .filter(Boolean)
        .join(' · ');
      caption.append(info);
      line.append(photo, caption);
      details.append(line);
    }
  };
  parent.append(details);
}

function mount(catalog) {
  let matches;
  const suggest = (title) =>
    (matches ??= suggestions(catalog))(title, new URL(location.href).searchParams.get('q')?.trim());
  const host = document.createElement('div');
  host.id = 'goods-category-export';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>${css}</style>
    <section hidden>
      <header><b>核对商品类目</b><button id="close">返回列表</button></header>
      <p>可直接导出本页资料。需要规格和详情图时，点「读取详情」逐件打开临时商品页，或合并已下载的店透视表格。</p>
      <div class="summary" id="counts"></div>
      <div id="list"></div>
      <p role="status" id="status"></p>
      <footer><input hidden type="file" multiple accept=".xlsx" id="file"><button id="import">合并店透视表</button><button id="read">读取详情</button><button id="save" class="primary">导出 Excel</button></footer>
    </section>
    <nav><b>类目导出</b><button id="all"></button><form><input placeholder="输入商品 ID" aria-label="本页商品 ID" inputmode="numeric"><button>勾选</button></form>
    <button id="review" class="primary"></button><button id="mini" title="收起或展开">−</button></nav>`;
  document.body.append(host);
  host.dataset.goodsExportUi = '';
  const $ = (selector) => root.querySelector(selector);
  const platform = site(location.hostname);
  if (platform === 'jd') $('nav input').inputMode = 'text';
  if (platform !== 'taobao' && platform !== 'tmall') {
    $('#import').hidden = true;
    $('section p').textContent =
      '可直接导出列表数据。需要类目、规格及图片时，点「读取详情」逐件打开临时商品页。';
  }
  const selected = new Map();
  const cards = new Map();
  const products = new Map();
  let busy = false,
    processing = false,
    stop = false,
    collapsed = false;
  function update() {
    $('#all').textContent = selected.size
      ? '清空选择'
      : products.size > 50
        ? '选前 50 件'
        : '全选本页 (' + products.size + ')';
    $('#all').disabled = !products.size;
    $('#review').disabled = !selected.size;
    $('#review').textContent = '核对并导出 · ' + selected.size;
    for (const { item, button } of cards.values()) {
      button.hidden = collapsed || !$('section').hidden;
      const on = selected.has(item.id);
      button.textContent = on ? '✓ 已选' : '＋ 选取';
      button.setAttribute('aria-pressed', String(on));
    }
  }
  function toggle(item) {
    if (busy || processing || !$('section').hidden) return;
    if (selected.has(item.id)) selected.delete(item.id);
    else if (selected.size < 50) selected.set(item.id, item);
    else return alert('每次最多选择 50 件商品');
    update();
  }
  const identity = (node) =>
    [
      node.href,
      node.dataset.sku,
      node.dataset.skuId,
      node.dataset.productId,
      node.dataset.goodsId,
      node.dataset.itemId,
      node.querySelector('a[href]')?.href,
    ].join('|');
  function scan() {
    for (const [a, row] of cards) {
      if (!a.isConnected || row.identity !== identity(a) || !row.tag.isConnected) {
        row.tag.remove();
        cards.delete(a);
      }
    }
    for (const a of document.querySelectorAll(targets(platform))) {
      if (cards.has(a)) continue;
      const found = listingItem(a, platform);
      if (!found) continue;
      const item = products.get(found.id) || found;
      if (!item.categoryId && found.categoryId) {
        item.categoryId = found.categoryId;
        item.categoryIds = found.categoryIds;
      }
      if (!item.main.length) item.main = found.main;
      if (!item.price) item.price = found.price;
      products.set(item.id, item);
      const tag = document.createElement('span');
      tag.className = 'goods-category-pick';
      tag.style.cssText = 'position:absolute;left:9px;top:9px;z-index:99;line-height:1';
      const shadow = tag.attachShadow({ mode: 'closed' });
      shadow.innerHTML =
        '<style>button{cursor:pointer;padding:5px 9px;border-radius:8px;background:#fff;color:#116657;border:1px solid #1b806c;font:bold 13px/18px system-ui;box-shadow:0 2px 7px #0002}button[aria-pressed=true]{color:white;background:#106957}</style><button type="button"></button>';
      const button = shadow.querySelector('button');
      button.setAttribute('aria-label', '选取 ' + item.title);
      button.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggle(item);
      };
      if (getComputedStyle(a).position === 'static') a.style.position = 'relative';
      a.append(tag);
      cards.set(a, {
        item,
        button,
        tag,
        identity: identity(a),
        sourcePath: { id: found.id, categoryId: found.categoryId, categoryIds: found.categoryIds },
      });
    }
    if (!busy && !processing && $('section').hidden) {
      const ids = new Set([...cards.values()].map((row) => row.item.id));
      for (const id of products.keys())
        if (!ids.has(id)) {
          products.delete(id);
          selected.delete(id);
        }
    }
    update();
  }
  let timer;
  new MutationObserver(() => {
    if (!timer)
      timer = setTimeout(() => {
        timer = null;
        scan();
      }, 450);
  }).observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      'href',
      'src',
      'data-sku',
      'data-sku-id',
      'data-product-id',
      'data-goods-id',
      'data-item-id',
    ],
  });
  scan();
  $('#mini').onclick = () => {
    collapsed = !collapsed;
    $('nav').classList.toggle('small', collapsed);
    $('#mini').textContent = collapsed ? '类目导出' : '−';
    update();
  };
  $('#all').onclick = () => {
    if (selected.size) selected.clear();
    else for (const item of products.values()) if (selected.size < 50) selected.set(item.id, item);
    update();
  };
  const field = $('nav input');
  field.oninput = () => field.setCustomValidity('');
  $('form').onsubmit = (e) => {
    e.preventDefault();
    const item = products.get(field.value.trim());
    if (!item) {
      field.setCustomValidity('本页未找到该商品，请检查编号或先滚动加载更多商品');
      field.reportValidity();
      return;
    }
    if (!selected.has(item.id)) toggle(item);
    field.value = '';
  };
  $('#import').onclick = () => $('#file').click();
  function processFile(active) {
    processing = active;
    for (const id of ['#import', '#read', '#save', '#close']) $(id).disabled = active;
    for (const input of root.querySelectorAll('article input,article button'))
      input.disabled = active;
  }
  $('#file').onchange = async (e) => {
    const files = Array.from(e.target.files);
    e.target.value = '';
    if (!files.length || processing || busy) return;
    processFile(true);
    $('#status').textContent = '正在按商品 ID 匹配表格…';
    try {
      const records = [];
      for (const file of files) {
        if (file.size > 80 * 1024 * 1024) throw Error('文件超过 80 MB，请分批导出');
        const rows = await readDtsRows(new Uint8Array(await file.arrayBuffer()));
        for (const row of rows) if (selected.has(row['商品ID'])) records.push(row);
        if (records.length > 20000) throw Error('商品行数超过 2 万，请拆分文件');
      }
      const count = matchPackages(selected, records, workbookCategory);
      render('已按商品 ID 匹配 ' + count + ' / ' + selected.size + ' 件，未匹配的商品保持原值。');
    } catch (error) {
      $('#status').textContent = error.message;
    } finally {
      processFile(false);
    }
  };
  function updateCounts() {
    const rows = [...selected.values()];
    const filled = rows.filter((item) => resolveCategory(item, catalog)[0]).length;
    const enriched = rows.filter((item) => item.loaded || item.packageRows).length;
    $('#counts').textContent =
      '已选 ' +
      rows.length +
      ' 件　有类目 ' +
      filled +
      ' 件　缺类目 ' +
      (rows.length - filled) +
      ' 件　已补资料 ' +
      enriched +
      ' 件';
  }
  function render(message = '') {
    const list = $('#list');
    list.replaceChildren();
    updateCounts();
    for (const item of selected.values()) {
      const [category] = resolveCategory(item, catalog);
      const row = document.createElement('article');
      row.innerHTML =
        '<strong></strong><small></small><input placeholder="未读到类目，可手动填写" maxlength="200" aria-label="商品类目">';
      row.querySelector('strong').textContent = item.packageRows?.[0]?.['商品标题'] || item.title;
      const info = row.querySelector('small');
      const describe = () => {
        info.textContent = [
          item.id,
          item.packageRows ? '' : item.price ? '¥' + item.price : '待补价',
          item.categoryId ? '来源类目 ID ' + item.categoryId : '',
          resolveCategory(item, catalog)[1],
          item.error || (item.loaded ? '详情已读' : ''),
          item.loaded && !item.packageRows
            ? '主图 ' +
              Math.min(5, item.main.length) +
              ' · 详情图 ' +
              item.detail.length +
              ' · 规格图 ' +
              item.variants.filter((v) => v.image).length +
              '/' +
              item.variants.length
            : '',
          item.variantNote || '',
          item.packageRows ? '已合并数据包 ' + item.packageRows.length + ' 行' : '',
        ]
          .filter(Boolean)
          .join(' · ');
      };
      describe();
      const input = row.querySelector('input');
      input.value = category;
      input.title = category;
      input.disabled = busy;
      input.oninput = () => {
        item.manual = input.value;
        describe();
        updateCounts();
        $('#status').textContent = '将按当前类目导出，来源 ID 单独保留。';
      };
      if (!category && !item.categoryId && !busy && ['tmall', 'taobao'].includes(item.platform)) {
        for (const hint of suggest(item.title)) {
          const pick = document.createElement('button');
          pick.textContent = '采用标题建议 · ' + hint;
          pick.onclick = () => {
            item.manual = hint;
            item.adopted = hint;
            render('已手动选取建议类目，请在发布前核对。');
          };
          row.append(pick);
        }
      }
      if (!busy) addPreview(row, item);
      list.append(row);
    }
    $('#read').textContent = busy ? '停止读取' : '读取详情';
    $('#save').disabled = busy;
    $('#close').disabled = busy;
    $('#import').disabled = busy;
    $('#status').textContent =
      message ||
      (['taobao', 'tmall'].includes(platform)
        ? '本地名称来自历史目录，请按来源核对。改名会保留原始类目编号。'
        : '类目只采用本平台提供的资料。未提供时可以手动填写。');
  }
  $('#review').onclick = () => {
    $('section').hidden = false;
    $('nav').hidden = true;
    update();
    render();
  };
  $('#close').onclick = () => {
    $('section').hidden = true;
    $('nav').hidden = false;
    scan();
  };
  $('#read').onclick = async () => {
    if (busy) {
      stop = true;
      $('#status').textContent = '当前商品读完后停止';
      return;
    }
    busy = true;
    stop = false;
    let n = 0,
      message = '';
    try {
      for (const item of selected.values()) {
        if (stop) break;
        render('正在读取 ' + ++n + ' / ' + selected.size + '　' + item.id);
        const data = await chrome.runtime.sendMessage({ id: item.id, link: item.link });
        if (data.stop) {
          message = data.stop;
          break;
        }
        if (data.error) {
          item.error = data.error;
          continue;
        }
        addDetails(item, data);
      }
    } catch {
      message = '扩展连接中断，请刷新搜索页重试';
    } finally {
      busy = false;
      render(message || (stop ? '已停止读取' : ''));
    }
  };
  async function save(items) {
    if (busy || processing || !items.length) return;
    processFile(true);
    try {
      const records = items.map((item) => {
        const [category] = resolveCategory(item, catalog);
        const hints =
          category || item.categoryId || !['tmall', 'taobao'].includes(item.platform)
            ? []
            : suggest(item.title);
        return { ...item, hint: hints.length === 1 ? hints[0] : '' };
      });
      const result = await downloadData(records, catalog);
      $('#status').textContent =
        '已请求下载 ' + items.length + ' 件商品，请在浏览器下载记录中查看。';
      return result;
    } catch (e) {
      $('#status').textContent = e.message;
      return { error: e.message };
    } finally {
      processFile(false);
    }
  }
  $('#save').onclick = () => save([...selected.values()]);
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg.type === 'list-category' && ['taobao', 'tmall'].includes(platform)) {
      const rows = [];
      for (const [a, card] of cards) {
        if (card.item.id === msg.lookupId && a.isConnected && card.identity === identity(a))
          rows.push(card.sourcePath);
      }
      respond(rows);
      return;
    }
    if (msg.type !== 'export-current' || busy || processing) return;
    if ($('section').hidden) scan();
    const items = selected.size ? [...selected.values()] : [...products.values()].slice(0, 50);
    if (!items.length) return;
    save(items).then(respond);
    return true;
  });
}
if (!detailLink(location.href) && !document.getElementById('goods-category-export')) {
  if (['taobao', 'tmall'].includes(site(location.hostname))) localCatalog().then(mount);
  else mount({});
}
