const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { createWebCategoryAgent } = require('../dist-electron/electron/web-category-agent');
const { WebAgentSettings } = require('../dist-electron/electron/web-agent');
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'web-attributes-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let count = 0,
    answer = { fieldAliases: { 面料: '材质' } };
  const config = { autoAdaptNewCategory: true, autoActivateVerified: true };
  const used = [];
  const make = (id = 'order:' + '1'.repeat(64), timeout = 300) =>
    createWebCategoryAgent(
      directory,
      id,
      config,
      async () => ({
        model: 'fake-test',
        async complete(messages, tools, signal) {
          assert(signal instanceof AbortSignal);
          count++;
          used.push(JSON.stringify(messages));
          if (typeof answer === 'function') return answer();
          return { message: { content: JSON.stringify(answer) } };
        },
      }),
      timeout,
    );
  const data = {
    platform: 'taobao',
    categoryKey: '笔袋',
    categoryPath: '文具 > 笔袋',
    schemaFields: [
      { name: '材质', id: 'p-333', controlType: 'select', required: true, options: ['帆布', '棉'] },
    ],
    product: { title: '商品', attributes: [{ name: '面料', value: '帆布' }] },
  };
  return { make, data, config, used, count: () => count, reply: (v) => (answer = v) };
}
test('网页版学习入口启用类目和读回验证后复用，本地脚本模式及明确禁用优先', () => {
  const store = { setting: () => undefined };
  const live = new WebAgentSettings(store, {}, 'drafts-with-ai');
  assert.equal(live.runtime.autoAdaptNewCategory, true);
  assert.equal(live.runtime.autoActivateVerified, true);
  assert(
    !new WebAgentSettings(store, { GOODS_WEB_AGENT: '0' }, 'drafts-with-ai').runtime
      .autoAdaptNewCategory,
  );
  assert(
    !new WebAgentSettings(store, { GOODS_WEB_CATEGORY_AGENT: '0' }, 'drafts-with-ai').runtime
      .autoAdaptNewCategory,
  );
  assert(!new WebAgentSettings(store, {}).runtime.autoAdaptNewCategory);
});
test('同店同模板通过回执才启用属性别名，后续只带入本件资料，换店不串规则', async (t) => {
  const f = fixture(t),
    agent = f.make();
  const first = await agent.resolveForCategory(f.data);
  assert.equal(first.attributes['材质'], '帆布');
  assert.equal(first.recipe.status, 'candidate');
  assert.equal(f.count(), 1);
  const pending = await agent.resolveForCategory(f.data);
  assert.equal(f.count(), 2);
  const promoted = agent.markVerified('taobao', '笔袋', pending.recipe);
  assert.equal(promoted.status, 'active');
  const next = await f
    .make()
    .resolveForCategory({ ...f.data, product: { attributes: [{ name: '面料', value: '棉' }] } });
  assert.equal(f.count(), 2);
  assert.equal(next.attributes['材质'], '棉');
  await f.make('order:' + '2'.repeat(64)).resolveForCategory(f.data);
  assert.equal(f.count(), 3);
});
test('原资料直接符合、没有来源证据、只缺合规编号时均为零次调用', async (t) => {
  const f = fixture(t),
    agent = f.make();
  for (const p of [{ material: '帆布' }, {}, { brand: '测试' }])
    await agent.resolveForCategory({ ...f.data, product: p });
  await agent.resolveForCategory({
    ...f.data,
    schemaFields: [{ id: 'q', name: '生产许可证', required: true, controlType: 'text' }],
  });
  assert.equal(f.count(), 0);
  f.config.pageScriptsOnly = true;
  await agent.resolveForCategory(f.data);
  assert.equal(f.count(), 0);
});
test('网页模型不得臆造品牌、资质、选项、属性默认值或可执行规则，凭据和测试价格不发给模型', async (t) => {
  const f = fixture(t),
    agent = f.make();
  f.reply({
    fieldAliases: { 面料: '材质', 名称: '品牌', 未知: '款式', 许可证: '材质' },
    optionAliases: { 材质: { 非法值: '帆布', 帆布: '未经核实的商品参数' } },
    safeDefaults: { 是否定制: '否' },
    extractors: [{ targetProp: '品牌', regex: '(品牌)', source: 'title' }],
  });
  const result = await agent.resolveForCategory({
    ...f.data,
    product: {
      title: '商品',
      brand: 'SECRET-BRAND',
      attributes: [
        { name: '面料', value: '帆布' },
        { name: '许可证', value: 'SECRET-001' },
        { name: '名称', value: 'example' },
      ],
      skus: [{ single: '1222.11', stock: '987654' }],
    },
    schemaFields: [
      ...f.data.schemaFields,
      { name: '品牌', id: 'b', required: true, controlType: 'text' },
      { name: '是否定制', id: 's', required: false, controlType: 'select', options: ['是', '否'] },
      { name: '款式', id: 'style', required: false, controlType: 'text' },
    ],
  });
  assert.deepEqual(result.recipe.fieldAliases, { 面料: '材质' });
  assert.deepEqual(result.recipe.optionAliases, {});
  assert.deepEqual(result.recipe.extractors, []);
  assert.deepEqual(result.recipe.safeDefaults, {});
  assert.doesNotMatch(f.used[0], /SECRET|1222\.11|987654/);
});
test('模型过慢中断本件等待，迟到回复不保存，短时间连续同类失败不重复询问', async (t) => {
  const f = fixture(t),
    agent = f.make(undefined, 30);
  f.reply(async () => {
    await new Promise((ok) => setTimeout(ok, 300));
    return { message: { content: '{"fieldAliases":{"面料":"材质"}}' } };
  });
  const then = Date.now();
  const one = await agent.resolveForCategory(f.data);
  await agent.resolveForCategory(f.data);
  assert(Date.now() - then < 250);
  assert.equal(f.count(), 1);
  assert(!one.recipe);
  assert(!agent.getStore().get('taobao', '笔袋'));
});

test('改版页面不复用不匹配的旧规则，不能用同一类目其他商品的属性值补空', async (t) => {
  const f = fixture(t),
    agent = f.make();
  const r = await agent.resolveForCategory(f.data);
  agent.markVerified('taobao', '笔袋', r.recipe);
  const next = await agent.resolveForCategory({ ...f.data, product: { title: '纯色笔袋' } });
  assert.equal(next.attributes['材质'], undefined);
  assert.equal(f.count(), 1);
  const changed = await agent.resolveForCategory({
    ...f.data,
    schemaFields: [{ ...f.data.schemaFields[0], options: ['尼龙', '丝绸'] }],
  });
  assert(!changed.recipe || !changed.appliedRules.length);
  assert(!changed.attributes['材质']);
});
