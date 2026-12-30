const test = require('node:test');
const a = require('node:assert/strict');
const {
  matchTargetCategory,
  categoryParts,
  autoCategory,
  routeFromHistory,
  matchCategoryLevel,
} = require('../dist-electron/src/category-match');
const { toTargetProduct } = require('../dist-electron/src/product-links');
const { problems } = require('../dist-electron/src/domain');
const { createCategoryRoute } = require('../dist-electron/electron/category-routing');
const source = {
  goodsId: '9208102',
  platform: 'pdd',
  brand: '示例',
  sourceCategory: '学习用品 > 文具 > 笔袋',
  sourceCategoryId: '349',
  title: '帆布笔袋',
  price: '9',
  main: [],
  detail: [],
  variants: [],
  warnings: [],
};
const transfer = (data = {}, target = 'jd', defaults = {}) =>
  toTargetProduct({ ...source, ...data }, target, { autoCategory: true, ...defaults });
test('网页自动匹配只携带来源文本，缺少名称时仍可对照目标候选，明确手填优先', () => {
  const p = transfer();
  a.equal(autoCategory(p), true);
  a.equal(p.category, '');
  a.deepEqual(p.transfer, {
    source: 'pdd',
    sourceId: '9208102',
    category: source.sourceCategory,
    automatic: true,
  });
  a(!problems(p, 'jd', true).some((e) => e.includes('类目')));
  a(problems(p, 'jd').some((e) => e.includes('类目')));
  p.category = '个人护理 > 收纳';
  a(!autoCategory(p));
  a(!autoCategory(transfer({}, 'jd', { category: '手填' })));
  a.equal(transfer({ sourceCategory: '123456' }).transfer.category, '');
  a.equal(transfer({ sourceCategory: '默认分类' }).transfer.category, '');
  a.deepEqual(categoryParts('  家庭清洁/纸品 ＞ 纸巾 → 手帕纸  '), [
    '家庭清洁/纸品',
    '纸巾',
    '手帕纸',
  ]);
});
test('只从目标平台候选中匹配，优先路径，兼容规范的同义类目', () => {
  const p = transfer();
  const candidates = ['母婴 > 文具盒', '文教 > 文具 > 笔袋', '办公 > 纸张'];
  a.equal(matchTargetCategory(p, candidates).path, candidates[1]);
  a.equal(
    matchTargetCategory(transfer({ sourceCategory: '箱包 > 双肩背包' }), ['包袋 > 双肩包']).path,
    '包袋 > 双肩包',
  );
  a.equal(
    matchTargetCategory(
      transfer({ title: '柳泽中音萨克斯', sourceCategory: '西洋乐器 > 萨克斯管' }),
      ['乐器 > 管乐器 > 萨克斯风'],
    ).path,
    '乐器 > 管乐器 > 萨克斯风',
  );
  for (const title of ['尤克里里', '旅行收纳包', '柳泽萨克斯', '卫衣', '蓝牙耳机']) {
    const q = transfer({ title, sourceCategory: '' });
    a.equal(
      matchTargetCategory(q, [
        '商品 > 其它',
        '商品 > ' + (title === '柳泽萨克斯' ? '萨克斯风' : title),
      ]).index,
      1,
    );
  }
  a.equal(matchCategoryLevel(p, ['办公', '文具', '文具袋'], []), '文具');
});
test('同名两条、禁用、超长、不相关、配件及相似词均不误配', () => {
  a.equal(matchTargetCategory(transfer(), ['甲 > 笔袋', '乙 > 笔袋']), undefined);
  a.equal(matchTargetCategory(transfer(), ['文具 > 笔袋', '文具 > 笔袋']), undefined);
  a.equal(matchTargetCategory(transfer(), ['乐器 > 长笛']), undefined);
  a.equal(matchTargetCategory(transfer(), ['超长'.repeat(400) + ' > 笔袋']), undefined);
  for (const [title, wrong] of [
    ['小号旅行包', '乐器 > 小号'],
    ['适用于萨克斯的哨片', '乐器 > 萨克斯风'],
    ['苹果手机壳', '数码 > 手机'],
    ['电动牙刷替换头', '洗护 > 电动牙刷'],
    ['耳机收纳包', '数码 > 耳机'],
    ['女童长裤', '男装 > 长裤'],
  ])
    a.equal(
      matchTargetCategory(transfer({ title, sourceCategory: '' }), [wrong]),
      undefined,
      title,
    );
});
test('仅复用同源类目且同店、同平台、带核验回执的唯一路径，历史不能授权不可用类目', async () => {
  const p = transfer();
  const t = {
    webDraftOnly: true,
    platform: 'jd',
    shopId: 'A',
    productSnapshot: p,
    categoryMatch: { path: '文教 > 笔袋', via: 'exact' },
    goodsId: '123',
    status: 'succeeded',
  };
  const current = { ...t, categoryMatch: undefined, goodsId: undefined, status: 'running' };
  for (const patch of [
    { status: 'uncertain' },
    { shopId: 'B' },
    { platform: 'taobao' },
    { goodsId: '' },
    { webDraftOnly: false },
    { productSnapshot: transfer({ sourceCategory: '旅行 > 旅行包' }) },
  ])
    a.equal(routeFromHistory(current, [{ ...t, ...patch }]), undefined);
  a.equal(routeFromHistory(current, [t]), t.categoryMatch.path);
  a.equal(
    routeFromHistory(current, [t, { ...t, categoryMatch: { path: '袋 > 笔袋' } }]),
    undefined,
  );
  const route = createCategoryRoute(current, [t], {
    guard() {},
    patch(v) {
      Object.assign(current, v);
    },
  });
  a.equal((await route.choose(['文教 > 笔袋', '收纳 > 笔袋'])).via, 'history');
  a.equal(await route.choose(['数码 > 手机']), undefined);
  a.equal(current.categoryMatch, undefined);
  route.confirm('文教 > 笔袋');
  a.equal(current.categoryMatch.path, '文教 > 笔袋');
});

test('只有证据相关的真实候选可由 Agent 补齐，越界、改名、代码和无关系路径作废', async () => {
  const p = transfer({ title: '家用厨房电子秤', sourceCategory: '烘焙 > 厨房秤' });
  const t = { webDraftOnly: true, productSnapshot: p, platform: 'pdd' };
  let next = {},
    calls = 0,
    observed;
  const route = (budget) =>
    createCategoryRoute(
      t,
      [],
      { guard() {}, patch() {} },
      async () => ({
        complete: async (messages, tools, signal) => {
          calls++;
          observed = JSON.parse(messages[1].content);
          a.equal(tools, undefined);
          a(signal instanceof AbortSignal);
          return { message: { content: JSON.stringify(next) } };
        },
      }),
      budget,
    );
  const paths = ['数码 > 手机', '家电 > 厨房电子秤'];
  for (next of [
    { index: -1 },
    { index: 55 },
    { index: 0 },
    { index: 1, script: 'eval()' },
    { path: paths[1] },
    { index: '1' },
  ])
    a.equal(await route().choose(paths), undefined);
  next = { index: 1 };
  const valid = route();
  a.deepEqual(await valid.choose(paths), { index: 1, via: 'agent', path: paths[1] });
  a.equal(observed.candidates.length, 1);
  a(!JSON.stringify(observed).includes('9208102'));
  a(!JSON.stringify(observed).includes('手机'));
  const asked = calls;
  a.equal(await route().choose(['其它 > 电脑']), undefined);
  a.equal((await route().choose(['食品 > 厨房秤'])).via, 'leaf');
  a.equal(calls, asked);
  a.throws(() => valid.confirm('数码 > 手机'), /不符/);
});
test('类目模型等待有限，迟到结果不给授权，禁用和手动设置时不调用', async () => {
  const p = transfer({ title: '家用厨房电子秤', sourceCategory: '烘焙 > 厨房秤' });
  const t = { webDraftOnly: true, productSnapshot: p, platform: 'pdd' };
  let calls = 0;
  const route = createCategoryRoute(
    t,
    [],
    { guard() {}, patch() {} },
    async () => ({
      complete: async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 180));
        return { message: { content: '{"index":0}' } };
      },
    }),
    15,
  );
  const before = Date.now();
  a.equal(await route.choose(['厨房电子秤']), undefined);
  a.equal(calls, 1);
  a(Date.now() - before < 150);
  p.category = '精确手填';
  a.equal(await route.choose(['厨房电子秤']), undefined);
  a.equal(calls, 1);
});

function routeFor(target, overrides = {}) {
  const task = {
    webDraftOnly: true,
    platform: target,
    shopId: target,
    productSnapshot: transfer(overrides, target),
  };
  const context = {
    guard() {},
    patch(v) {
      Object.assign(task, v);
    },
  };
  return { task, context, route: createCategoryRoute(task, [], context) };
}
test('拼多多不认来源编号，只从店铺的可选类目取唯一编号，重名或禁用拒绝', async () => {
  const {
    resolvePddTransferCategory,
  } = require('../dist-electron/electron/platforms/pdd-api-draft');
  const { route, task } = routeFor('pdd');
  const row = {
    optional: true,
    cat_id_1: 1,
    cat_name_1: '文具',
    cat_name_2: '笔袋',
    cat_id_2: 9292,
  };
  const run = (rows) => resolvePddTransferCategory({ cat_info_v2_lists: rows }, route);
  a.equal((await run([row, { ...row }])).id, 9292);
  a.equal(task.categoryMatch.path, '文具 > 笔袋');
  await a.rejects(run([{ ...row, optional: false }]), /类目/);
  await a.rejects(run([row, { ...row, cat_id_2: 9293 }]), /类目/);
});
test('抖店逐级只读匹配，完整校验父链、启用状态、叶子和编号', async () => {
  const {
    resolveDyTransferCategory,
  } = require('../dist-electron/electron/platforms/douyin-api-draft');
  const { route, task } = routeFor('douyin');
  const tables = {
    0: [{ id: 100, name: '文具', enable: 1, parent_cid: 0 }],
    100: [{ id: 203, name: '笔袋', enable: 1, is_leaf: true, parent_cid: 100 }],
    203: [],
  };
  const run = () => resolveDyTransferCategory(route, async (id) => tables[id]);
  a.deepEqual(await run(), { ids: ['100', '203'], leaf: '203', path: ['文具', '笔袋'] });
  a.equal(task.categoryMatch.path, '文具 > 笔袋');
  tables[100][0].enable = 0;
  await a.rejects(run(), /类目/);
  tables[100][0].enable = 1;
  tables[100][0].parent_cid = 999;
  await a.rejects(run(), /类目/);
  tables[100][0].parent_cid = 100;
  tables[203] = [{ id: 344, name: '子级' }];
  await a.rejects(run(), /类目/);
});
test('千牛只点唯一可选的目标候选，禁用项和重名项不会误选', async () => {
  const { chooseTaobaoTransfer } = require('../dist-electron/electron/platforms/taobao-publish');
  const { route } = routeFor('taobao');
  const item = { text: '文教 > 文具 > 笔袋', readonly: false };
  a.equal(await chooseTaobaoTransfer([{ ...item, readonly: true }, item], route), 1);
  a.equal(await chooseTaobaoTransfer([item, item], route), -1);
  a.equal(await chooseTaobaoTransfer([{ ...item, readonly: true }], route), -1);
});

test('来源只有“ 小号 ”时仍需乐器证据，尺寸词不能借历史或后缀认成铜管', () => {
  const size = transfer({ title: '小号旅行收纳包', sourceCategory: '小号' });
  const music = transfer({ title: '巴哈降B调小号', sourceCategory: '小号' });
  const leaf = '西洋乐器 > 铜管乐器 > 小号';
  a.equal(matchTargetCategory(size, [leaf]), undefined);
  a.equal(matchTargetCategory(size, [leaf], leaf), undefined);
  a.equal(matchTargetCategory(music, ['家用整理 > 小号']), undefined);
  a.equal(matchTargetCategory(music, [leaf]).path, leaf);
  a.equal(matchTargetCategory({ ...size, category: leaf }, [leaf]).path, leaf);
});

test('无来源类目时允许 Agent 只比对有明确商品名的候选，不能把易混整机、配件和推荐项发送过去', async () => {
  const { relatedCategoryPaths } = require('../dist-electron/src/category-match');
  const base = transfer({ sourceCategory: '', title: '304不锈钢保温杯大容量男女通用 500ml' });
  const options = ['汽车用品 > 车载支架', '杯壶 > 保温杯', '户外用品 > 运动水壶', '厨具 > 其他'];
  const t = { webDraftOnly: true, productSnapshot: base, platform: 'jd' };
  let seen = 0;
  const route = createCategoryRoute(
    t,
    [],
    {
      guard() {},
      patch(v) {
        Object.assign(t, v);
      },
    },
    async () => ({
      complete: async (messages) => {
        const input = JSON.parse(messages[1].content);
        seen++;
        a.deepEqual(input.candidates, [{ path: options[1], index: 1 }]);
        return { message: { content: '{"index":1}' } };
      },
    }),
  );
  a.deepEqual(await route.choose(options), { index: 1, path: options[1], via: 'agent' });
  route.confirm(options[1]);
  a.equal(t.categoryMatch.via, 'agent');
  a.equal(seen, 1);
  for (const title of [
    '适配304保温杯大容量替换盖',
    '保温杯大容量保护套',
    '通用保温杯大容量杯刷',
    '不锈钢保温杯收纳包',
    '保温杯专用吸管大容量',
    '巴哈小号背包',
    '运动水壶盖子',
  ]) {
    a.deepEqual(relatedCategoryPaths({ ...base, title }, options), [], title);
  }
});
test('没有来源路径的素材可用同店已核验的唯一品类导航，新标题与旧历史不符时不套用', () => {
  const p = transfer({ sourceCategory: '', title: '柳泽萨克斯' });
  const task = { webDraftOnly: true, platform: 'jd', shopId: 'shop', productSnapshot: p };
  const past = {
    ...task,
    goodsId: '12345',
    status: 'succeeded',
    categoryMatch: { path: '西洋乐器 > 管乐器 > 萨克斯风', via: 'title' },
    result: { goodsId: '12345', shopName: '琴行', verifiedAt: '2026-12-01T10:00:00Z' },
  };
  a.equal(routeFromHistory(task, [past]), past.categoryMatch.path);
  a.equal(routeFromHistory(task, [{ ...past, result: undefined }]), undefined);
  a.equal(routeFromHistory(task, [{ ...past, platform: 'taobao' }]), undefined);
  a.equal(
    routeFromHistory({ ...task, productSnapshot: { ...p, title: '萨克斯风哨片' } }, [past]),
    undefined,
  );
  a.equal(
    routeFromHistory(task, [past, { ...past, categoryMatch: { path: '其他 > 萨克斯风' } }]),
    undefined,
  );
});
