const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
  TB_PUBLISH_ENTRY_STATE,
  TB_OPEN_IMAGE_CARD,
} = require('../dist-electron/electron/platforms/taobao-publish');

function entry(hostname = 'sell.publish.tmall.com') {
  const clicks = [];
  const element = (innerText) => ({
    innerText,
    getBoundingClientRect: () => ({ width: 100, height: 32 }),
    getAttribute: () => null,
  });
  const cards = ['搜索发品', '以图发品'].map((label) => {
    const button = {
      ...element('开启'),
      click() {
        clicks.push(label);
      },
    };
    return {
      ...element(label),
      button,
      querySelector: (s) => (s === '.title' ? element(label) : null),
      querySelectorAll: (s) => (s === 'button.model-button' ? [button] : []),
    };
  });
  const tabs = [];
  const page = {
    location: { hostname, href: 'https://' + hostname + '/tmall/ai/category.htm' },
    getComputedStyle: () => ({ visibility: 'visible' }),
    document: {
      body: { innerText: '商品发布' },
      querySelectorAll: (s) =>
        s === '.sell-component-ai-category-bootstrap-block' ? cards : s === '.item-tab' ? tabs : [],
    },
  };
  return {
    cards,
    tabs,
    element,
    clicks,
    state: () => vm.runInNewContext(TB_PUBLISH_ENTRY_STATE, page),
    open: () => vm.runInNewContext(TB_OPEN_IMAGE_CARD, page),
  };
}

test('两张卡片都有开启时，仅开启以图发品，不误点搜索发品', () => {
  const p = entry();
  assert.equal(p.state().aiCard, true);
  assert.equal(p.state().uploadReady, false);
  assert.deepEqual(p.clicks, []);
  assert.equal(p.open(), true);
  assert.deepEqual(p.clicks, ['以图发品']);
});
test('千牛发品入口不点击重复、禁用、改名或错误域名上的按钮', () => {
  for (const scenario of ['重复', '禁用', '改名', '错误域名']) {
    const p = entry(scenario === '错误域名' ? 'other.example' : undefined);
    if (scenario === '重复') p.cards.push(p.cards[1]);
    if (scenario === '禁用') p.cards[1].button.disabled = true;
    if (scenario === '改名') p.cards[1].button.innerText = '发布';
    assert.equal(p.state().aiCard, false);
    assert.equal(p.open(), false);
    assert.deepEqual(p.clicks, []);
  }
});
test('千牛保留旧版标签识别，登录和错误跳转不必等待上传框超时', () => {
  const p = entry();
  p.cards.length = 0;
  p.tabs.push(p.element('以图发品'));
  assert.equal(p.state().aiTab, true);
  for (const host of ['login.taobao.com', 'error.taobao.com']) assert.ok(entry(host).state().error);
});
