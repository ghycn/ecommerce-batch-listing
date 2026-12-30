const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
  taobaoSkuPlan,
  TaobaoPublish,
} = require('../dist-electron/electron/platforms/taobao-publish');
const {
  draftAction,
  draftReceipt,
} = require('../dist-electron/electron/platforms/taobao-web-draft');
const helpers = () => require('../dist-electron/electron/platforms/taobao-form');
test('千牛草稿没有同名字段时可略过明确标为非必填的型号，不能略过必填项', async () => {
  const checks = [];
  const flow = new TaobaoPublish({
    bridge: { eval: async () => [], call: async () => {} },
    guard() {},
    patch() {},
    check: (...args) => checks.push(args),
    step: async (label, fn) => (label === '填写类目属性' ? fn() : undefined),
  });
  flow.assetPath = () => '/mock/image.jpg';
  const task = (required, draft = true) => ({
    webDraftOnly: draft,
    productSnapshot: {
      title: '测试小号 180S-37',
      main: ['cover'],
      detail: [],
      skus: [{ spec: '默认', single: '9999', stock: '0' }],
      attributes: [{ name: '型号', value: '180S-37', required }],
    },
  });
  await flow.fillForm(task(false));
  assert.equal(checks[0][1], 'not_applicable');
  assert.match(checks[0][2], /型号/);
  await assert.rejects(flow.fillForm(task(true)), /型号/);
  await assert.rejects(flow.fillForm(task(false, false)), /型号/);
});
test('千牛图片空间以字符串 fileId 和 size 返回 19 位图片编号和字节数', async () => {
  const fileId = '1069808923443106789';
  const image = {
    fileId,
    size: '76810',
    pix: '750x1000',
    fileName: 'photo.jpg',
    url: 'https://img.alicdn.com/photo.jpg',
  };
  let input;
  const world = vm.createContext({
    window: {},
    document: {
      createElement: () => ({ style: {}, setAttribute() {}, remove() {} }),
      querySelector: () => input,
      body: {
        appendChild: (i) => {
          input = i;
        },
      },
    },
    FormData: class {
      append() {}
    },
    fetch: async () => ({ json: async () => ({ success: true, object: image }) }),
  });
  const flow = new TaobaoPublish({
    bridge: {
      eval: async (code) => vm.runInContext(code, world),
      uploadMany: async () => {
        input.files = [{}];
      },
      wait: async (fn) => {
        await new Promise((r) => setImmediate(r));
        return fn();
      },
    },
  });
  const meta = await flow.uploadImageToLibrary('photo.jpg', true);
  assert.equal(meta.id, fileId);
  assert.equal(meta.size, 76810);
});
test('历史类目使用完整路径匹配，不能将小号配件或其它类目当成小号', () => {
  const { exactCategory } = helpers();
  const wanted = '乐器/吉他/钢琴/配件 > 西洋乐器 > 西洋吹奏乐器 > 小号';
  const good = wanted.replaceAll(' > ', '>>');
  const recommendations = ['乐器配件>>小号配件', '西洋乐器>>萨克斯风', '收纳盒>>小号'];
  assert.equal(exactCategory(recommendations, wanted), -1);
  assert.equal(exactCategory([...recommendations, good], wanted), 3);
  assert.equal(exactCategory([good, good], wanted), -1);
  assert.equal(exactCategory([good], '小号'), 0);
  assert.equal(exactCategory([good, recommendations[2]], '小号'), -1);
  assert.equal(exactCategory([good], ''), -1);
});
test('千牛草稿按入口 20 张分批，2 张主图和 25 张详情不会被截短', () => {
  const { draftPhotoBatches } = helpers();
  const main = ['main1.jpg', 'main2.jpg'];
  const detail = Array.from({ length: 25 }, (_, i) => String(i + 1).padStart(2, '0') + '.jpg');
  const plan = draftPhotoBatches({ main, detail });
  assert.deepEqual(plan.main, main);
  assert.deepEqual(plan.detail, detail.slice(0, 18));
  assert.deepEqual(plan.remaining, detail.slice(18));
  assert.deepEqual(draftPhotoBatches({ main, detail: detail.slice(0, 8) }).remaining, []);
  assert.equal(detail.length, 25);
});

test('补入详情必须按原图顺序读回，不接受过期快照、重复链接或错误上传尺寸', () => {
  const { formImages } = helpers();
  const url = 'https://img.alicdn.com/imgextra/one.jpg';
  const image = {
    url: 'https://img.alicdn.com/imgextra/two.jpg',
    width: 750,
    height: 809,
    size: 72,
    id: '1234567890123456789',
    name: 'two.jpg',
  };
  const sample = {
    id: 'group1',
    groupId: 'group1',
    components: [
      {
        id: 'pic1',
        groupId: 'group1',
        componentId: 'component1',
        imgStyle: { width: 620, height: 826 },
        picMeta: { size: 60, width: 750, height: 1000, url, id: '1234567890123456788' },
        boxStyle: { 'background-image': url, height: 1000 },
      },
    ],
  };
  let stored;
  const props = { groupList: [sample], onDragComplete: (groups) => (stored = groups) };
  const host = { __reactFiber$test: { memoizedProps: props } };
  const command = { kind: 'order', main: [], detail: [0], urls: [url], append: [image] };
  const run = (action) =>
    vm.runInNewContext('(' + formImages + ')(' + JSON.stringify(action) + ')', {
      document: { querySelector: () => host },
      URL,
      structuredClone,
      crypto,
    });
  assert.equal(run({ ...command, append: [{ ...image, url }] }), false);
  assert.equal(run({ ...command, append: [{ ...image, width: 0 }] }), false);
  assert.equal(run({ ...command, urls: ['stale'] }), false);
  assert.equal(stored, undefined);
  assert.equal(run(command), true);
  assert.equal(stored.length, 2);
  assert.equal(stored[0], sample);
  assert.notEqual(stored[0].id, stored[1].id);
  assert.equal(stored[1].id, stored[1].groupId);
  assert.equal(stored[1].groupId, stored[1].components[0].groupId);
  assert.notEqual(stored[1].components[0].componentId, sample.components[0].componentId);
  assert.equal(stored[1].components[0].imgStyle.height, 668);
  assert.notEqual(stored[0].components[0].id, stored[1].components[0].id);
  assert.equal(stored[1].components[0].picMeta.id, image.id);
  assert.equal(stored[1].components[0].boxStyle.height, 809);
  assert.equal(stored[0].components[0].picMeta.height, 1000);
  props.groupList = stored;
  const read = run({ kind: 'read' });
  assert.equal(read[1].url, image.url);
  assert.equal(read[1].size, 72);
  assert.equal(read[1].height, 809);
});
test('SKU 图片随笛卡尔积排序，重复组合不能冒充完整规格', () => {
  const sku = (a, b, image) => ({
    options: [
      { name: '颜色', value: a },
      { name: '尺寸', value: b },
    ],
    single: '1',
    stock: '1',
    image,
  });
  const skus = [
    sku('红', '小', '1'),
    sku('蓝', '大', '4'),
    sku('蓝', '小', '3'),
    sku('红', '大', '2'),
  ];
  assert.deepEqual(
    taobaoSkuPlan({ skus }).rows.map((s) => s.image),
    ['1', '2', '3', '4'],
  );
  assert.equal(taobaoSkuPlan({ skus: [...skus.slice(0, 3), skus[0]] }).kind, 'unsupported');
});
test('按资料顺序从混排模块还原主图和详情，拒绝冲突、缺图及未知模块', () => {
  const { imageOrder } = helpers();
  const m = { width: 800, height: 800, size: 10 },
    a = { ...m, size: 20 },
    b = { ...m, size: 30 };
  assert.deepEqual(imageOrder([b, m, a], [m], [a, b]), { main: [1], detail: [2, 0] });
  assert.deepEqual(imageOrder([a, b], [m], [b, a]), { main: [], detail: [1, 0] });
  assert.equal(imageOrder([m, b, b], [m], [a, b]), null);
  assert.equal(imageOrder([m, a], [m], [a, b]), null);
  assert.equal(imageOrder([m, a, b], [m], [a]), null);
});
test('品牌匹配允许中英文别名，运费模板只允许精确匹配，多个同名拒绝', () => {
  const { matchOption } = helpers();
  assert.equal(matchOption('飞雁', ['飞雁牌', 'FLY/飞雁'], true), 'FLY/飞雁');
  assert.equal(matchOption('飞雁', ['飞雁牌', '无品牌'], true), '');
  assert.equal(matchOption('默认', ['系统模板-商家默认模板', '默认']), '默认');
  assert.equal(matchOption('包邮', ['运费/包邮']), '');
  assert.equal(matchOption('默认', ['默认', '默认']), '');
  assert.equal(matchOption('', ['默认']), '');
});
test('没有确认页品牌和货号时直接交给编辑页', async () => {
  const flow = new TaobaoPublish({
    bridge: {
      eval: async (code) => vm.runInNewContext(code, { document: { querySelectorAll: () => [] } }),
    },
  });
  assert.equal(await flow.confirmationFields({ brand: '飞雁', code: 'A' }), '');
});
test('新版上架时间未选放入仓库时禁止点击，旧保存时间不能充当本次回执', () => {
  let clicked = 0,
    label = '立刻上架',
    state = '最后保存于2026-12-29 21:36';
  const visible = { getClientRects: () => [{}], matches: () => false, closest: () => null };
  const info = {
    ...visible,
    get innerText() {
      return state;
    },
  };
  const button = {
    ...visible,
    innerText: '保存草稿',
    click() {
      clicked++;
    },
    parentElement: { parentElement: { querySelector: () => info } },
  };
  const ctx = {
    location: { origin: 'https://item.upload.taobao.com' },
    HTMLButtonElement: class {},
    getComputedStyle: () => ({ visibility: 'visible' }),
    document: {
      querySelector: (s) =>
        s.includes('startTime') ? { closest: () => ({ innerText: label }) } : null,
      querySelectorAll: (s) => (s.startsWith('button') ? [button] : []),
    },
  };
  const run = (fn, arg) => vm.runInNewContext('(' + fn + ')(' + arg + ')', ctx);
  assert.equal(run(draftAction, true), false);
  assert.equal(clicked, 0);
  label = '放入仓库';
  assert.equal(run(draftAction, true), true);
  assert.equal(run(draftReceipt), false);
  state = '正在保存';
  assert.equal(run(draftReceipt), false);
  state = '最后保存于2026-12-29 21:36';
  assert.equal(run(draftReceipt), true);
});
test('新版 SKU 图按实际规格核对，拒绝写入错行或覆盖其他图片', () => {
  const { formImages } = helpers();
  let spec = '大号',
    src = '',
    writes = 0;
  const el = {
    __reactFiber$test: {
      type: { displayName: 'ImageV2' },
      memoizedProps: {
        onChange: ([m]) => {
          writes++;
          src = m.url;
        },
      },
    },
  };
  const cell = {
    querySelector: (s) =>
      s === 'textarea' ? { value: spec } : s === 'img.image-item' ? (src ? { src } : null) : el,
    querySelectorAll: () => (src ? [{ src }] : []),
  };
  const ctx = {
    document: { querySelectorAll: () => [{ querySelector: () => cell }] },
    location: { href: 'https://item.upload.taobao.com/' },
    URL,
  };
  const action = {
    kind: 'sku',
    row: 0,
    spec: '小号',
    image: { url: 'https://img.alicdn.com/a.jpg' },
    slot: 'spec',
    write: true,
  };
  const run = () => vm.runInNewContext('(' + formImages + ')(' + JSON.stringify(action) + ')', ctx);
  assert.equal(run(), false);
  assert.equal(writes, 0);
  spec = '小号';
  assert.equal(run(), true);
  assert.equal(run(), true);
  assert.equal(writes, 1);
  src = 'https://img.alicdn.com/b.jpg';
  assert.equal(run(), false);
  assert.equal(writes, 1);
});
test('运费优先取目标模板，买家承担不推断包邮，卖家承担草稿可用商家默认模板', () => {
  const { freightName } = helpers();
  assert.equal(freightName(' 指定模板 ', '卖家承担', true), '指定模板');
  assert.equal(freightName('', '买家承担', true), '');
  assert.equal(freightName('', '卖家承担', true), '系统模板-商家默认模板');
  assert.equal(freightName('', '卖家承担', false), '');
});
test('发货地先选大陆，不能只因下拉框里有同名城市就通过省市核对', () => {
  const { originSelected } = helpers();
  assert.equal(originSelected('安徽 / 合肥', '北京', '北京'), false);
  assert.equal(originSelected('安徽 / 宿州', '江苏', '宿州'), false);
  assert.equal(originSelected('北京 / 北京', '北京', '北京'), true);
});

test('首次保存即使没有历史时间也能核对新回执', () => {
  const button = {
    innerText: '保存草稿',
    matches: () => false,
    closest: () => null,
    getClientRects: () => [{}],
    click() {},
    parentElement: { parentElement: { querySelector: () => state } },
  };
  let state = null;
  const ctx = {
    location: { origin: 'https://item.upload.taobao.com' },
    HTMLButtonElement: class {},
    getComputedStyle: () => ({ visibility: 'visible' }),
    document: {
      querySelector: () => null,
      querySelectorAll: (s) => (s.startsWith('button') ? [button] : []),
    },
  };
  const run = (f) => vm.runInNewContext('(' + f + ')(true)', ctx);
  assert.equal(run(draftAction), true);
  state = { innerText: '正在保存' };
  assert.equal(run(draftReceipt), false);
  state = { innerText: '最后保存于2026-12-29 21:55' };
  assert.equal(run(draftReceipt), true);
});

test('品牌搜索文字未被后台接受时不能误报成功，非必填草稿留空并提示', async () => {
  const checks = [];
  const flow = new TaobaoPublish({
    bridge: { eval: async () => ({ value: '', custom: false, invalid: false, required: false }) },
    check: (...a) => checks.push(a),
    patch() {},
  });
  flow.softWait = async () => false;
  await flow.editorBrand({ brand: '飞雁' }, '飞雁', true);
  assert.equal(checks[0][1], 'not_applicable');
  assert.match(checks[0][2], /飞雁/);
});
test('详情排序只重排对应图片组件，保留原始模块数据并拒绝过期快照', () => {
  const { formImages } = helpers();
  let groups;
  const part = (url) => ({
    components: [
      { picMeta: { size: 10, height: 10, width: 10 }, boxStyle: { 'background-image': url } },
    ],
  });
  const a = part('a'),
    b = part('b'),
    m = part('m');
  const props = { groupList: [b, m, a], onDragComplete: (v) => (groups = v) };
  const host = { __reactFiber$test: { memoizedProps: props } };
  const action = { kind: 'order', main: [], detail: [2, 0], urls: ['b', 'm', 'a'] };
  const run = () =>
    vm.runInNewContext('(' + formImages + ')(' + JSON.stringify(action) + ')', {
      document: { querySelector: () => host },
    });
  assert.equal(run(), true);
  assert.equal(groups[0], a);
  assert.equal(groups[1], b);
  assert.equal(groups.length, 2);
  props.groupList = [m, b, a];
  groups = null;
  assert.equal(run(), false);
  assert.equal(groups, null);
});
