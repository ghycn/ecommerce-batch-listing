const test = require('node:test');
const assert = require('node:assert/strict');
const api = () => require('../dist-electron/electron/draft-assistance');
const { setTimeout: delay } = require('node:timers/promises');

test('同件商品多个 AI 步骤共享等待上限，模型不理会取消也会释放，后续步骤不再排队', async () => {
  const { DraftAssistance, withAssistance, draftModelCall } = api();
  const budget = new DraftAssistance(undefined, 85);
  let count = 0,
    signal;
  const run = (fn) =>
    withAssistance(budget, () => draftModelCall(new AbortController().signal, fn));
  const value = await run(async () => {
    count++;
    await delay(7);
    return 5;
  });
  assert.equal(value, 5);
  await assert.rejects(
    run(async (s) => {
      signal = s;
      count++;
      return new Promise(() => {});
    }),
    /等待/,
  );
  assert(signal.aborted);
  await assert.rejects(
    run(async () => {
      count++;
      return 3;
    }),
    /等待/,
  );
  assert.equal(count, 2);
  const info = budget.snapshot();
  assert.equal(info.requests, 2);
  assert(info.waitMs >= 60 && info.limited);
});
test('并发店铺的等待互不占用，暂停一家取消该店候选请求，不改变桌面调用或本地规则', async () => {
  const { DraftAssistance, withAssistance, draftModelCall } = api();
  const pause = new AbortController(),
    one = new DraftAssistance(pause.signal, 250),
    two = new DraftAssistance(undefined, 250);
  const local = new AbortController();
  const a = assert.rejects(
    withAssistance(one, () => draftModelCall(local.signal, () => new Promise(() => {}))),
    (e) => e.name === 'AbortError',
  );
  const b = withAssistance(two, async () => {
    await delay(15);
    return draftModelCall(local.signal, async (signal) => {
      assert(!signal.aborted);
      return '本店';
    });
  });
  pause.abort();
  await a;
  assert.equal(await b, '本店');
  assert.equal(two.snapshot().requests, 1);
  assert(!two.snapshot().limited);
  assert(!local.signal.aborted);
  assert.equal(await draftModelCall(local.signal, async (s) => s), local.signal);
});
test('类目选择实际消耗同一预算，超时降级不采用迟到的 Agent 类目', async () => {
  const { DraftAssistance, withAssistance } = api();
  const { createCategoryRoute } = require('../dist-electron/electron/category-routing');
  const budget = new DraftAssistance(undefined, 35);
  const task = {
    webDraftOnly: true,
    productSnapshot: {
      category: '',
      title: '商务随行保温杯',
      transfer: { source: 'tmall', category: '水杯 > 真空保温杯', automatic: true },
    },
  };
  const logs = [];
  const route = createCategoryRoute(
    task,
    [],
    {
      guard() {},
      patch(p, m) {
        logs.push(m);
      },
    },
    async () => ({
      complete: async () => {
        await delay(95);
        return { message: { content: '{"index":0}' } };
      },
    }),
    1000,
  );
  const result = await withAssistance(budget, () => route.choose(['餐具 > 保温杯']));
  assert.equal(result, undefined);
  assert.equal(budget.snapshot().requests, 1);
  assert(budget.snapshot().limited);
  await delay(105);
  assert.throws(() => route.confirm('餐具 > 保温杯'), /不符/);
  assert(!logs.some((v) => v.includes('Agent 匹配目标类目')));
});
