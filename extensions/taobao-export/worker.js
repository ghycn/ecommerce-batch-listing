import { allowedDetail, detailLink } from './platforms';
import { matchingPath } from './product.mjs';

// 仅在单品导出时请求当前窗口中本扩展的列表脚本。无需读取标签标题、浏览记录或保存商品历史。
async function sameWindowPath(sender, msg) {
  const target = detailLink(sender.url);
  if (
    !sender.tab ||
    !target ||
    !['taobao', 'tmall'].includes(target.platform) ||
    target.id !== msg.lookupId
  )
    return;
  const tabs = await chrome.tabs.query({ windowId: sender.tab.windowId, discarded: false });
  const answers = await Promise.all(
    tabs
      .filter((t) => t.id !== sender.tab.id)
      .map((t) =>
        chrome.tabs
          .sendMessage(t.id, { type: 'list-category', lookupId: target.id }, { frameId: 0 })
          .catch(() => null),
      ),
  );
  return matchingPath(
    target.id,
    answers.flatMap((rows) => (Array.isArray(rows) ? rows : [])),
    msg.known,
  );
}
async function read(id, url) {
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    for (let i = 0; i < 18; i++) {
      await new Promise((resolve) => setTimeout(resolve, 750));
      const result = await chrome.tabs.sendMessage(tab.id, { id }).catch(() => null);
      if (
        result?.stop ||
        result?.error ||
        (result?.title &&
          ((i >= 3 && (result.variants?.length || result.detail?.length)) || i >= 7))
      )
        return result;
    }
    return { stop: '未能读取详情，请先检查登录、验证或商品链接' };
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}
let catalog;
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg.type === 'lookup-list-path') {
    sameWindowPath(sender, msg).then(
      (result) => respond(result || null),
      () => respond(null),
    );
    return true;
  }
  if (msg.type === 'category-catalog') {
    catalog ??= fetch(chrome.runtime.getURL('categories.json')).then((r) => r.json());
    catalog.then(respond, () => {
      catalog = undefined;
      respond({});
    });
    return true;
  }
  const link = allowedDetail(sender.url, msg.link, msg.id);
  if (!link) return;
  read(msg.id, link).then(respond, () => respond({ stop: '详情页读取失败' }));
  return true;
});
chrome.action.onClicked.addListener(async (tab) => {
  const result = await chrome.tabs
    .sendMessage(tab.id, { type: 'export-current' })
    .catch(() => null);
  await chrome.action.setBadgeText({
    tabId: tab.id,
    text: result?.count ? String(result.count) : '!',
  });
  await chrome.action.setTitle({
    tabId: tab.id,
    title: result?.count
      ? '已请求导出 ' + result.count + ' 件商品，含类目 ' + result.matched + ' 件'
      : result?.error || '请在商品列表或详情页刷新后再试',
  });
});
