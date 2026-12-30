import type {
  AgentConfigInput,
  Product,
  Shop,
  Task,
  WebDraftBatch as Batch,
  WebDraftReport,
} from '../src/types';
import { ensureTaobaoRoom, loadDraftBackup } from './platforms/taobao-room';
import { createCategoryRoute } from './category-routing';
import { draftConflict, verifyInParallel, transferKey } from './draft-planning';
import { AgentService } from './agent-service';
import { validateProduct, assertBatch, assertWebShop, assertWebTask } from './web/draft-guards';
import { planDraftBatch, type WorkItem } from './web/draft-plan';
import { readLearningSummary } from './web/learning-summary';
import type { Store } from './store';
import { buildTasks, TaskRunner } from './task-runner';
import type { OrderCollector } from './order-collector';
import type { PlatformRegistry } from './platforms/registry';

import { lastReport, roomPolicy, readDraftStatus } from './web/draft-status';
export class WebDrafts {
  private runner: TaskRunner;
  private preparing = false;
  private paused = new Set<string | undefined>();
  private isPaused(shopId: string) {
    return this.paused.has(undefined) || this.paused.has(shopId);
  }
  stop(shopId?: string) {
    // 店铺核对可能早于 TaskRunner 入队。把这段等待也纳入本次暂停范围。
    if (this.preparing) this.paused.add(shopId);
    this.runner.stop(shopId);
  }
  private fatal = false;
  constructor(
    private store: Store,
    private directory: string,
    private collector: Pick<OrderCollector, 'verifySession' | 'check'> &
      Partial<Pick<OrderCollector, 'directory'>>,
    private platforms: Pick<PlatformRegistry, 'forShop' | 'adapterFor'>,
    private config?: AgentConfigInput,
    sharedPages?: import('./page-agent').PageAgent,
    private draftOnly = false,
  ) {
    const agent = AgentService.forWeb(
      store,
      config ?? { baseUrl: '', model: '', apiKey: '' },
      (task, shop) => platforms.forShop(shop).inspectDiagnosis(task, shop),
      sharedPages,
    );
    this.runner = new TaskRunner(
      store,
      directory,
      (shop) => {
        assertWebShop(shop);
        const adapter = platforms.adapterFor(shop);
        return {
          execute: (task, target, context, _reuse, restart) => {
            assertWebTask(this.draftOnly, task, target);
            if (task.webDraftOnly && task.productSnapshot.transfer)
              context.categoryRoute = createCategoryRoute(
                task,
                store.all<Task>('tasks'),
                context,
                config?.autoLocate && !config.pageScriptsOnly
                  ? () => agent.modelClient()
                  : undefined,
              );
            if (
              task.webDraftOnly &&
              task.platform === 'taobao' &&
              store.setting<boolean>(roomPolicy)?.value === true
            ) {
              context.ensureTaobaoRoom = async (bridge) => {
                context.guard();
                if (task.shopId !== target.id || target.name !== task.shopName)
                  throw Error('原店铺身份已变化');
                const enabled = store.setting<boolean>(roomPolicy)?.value === true;
                if (!enabled) return;
                await ensureTaobaoRoom({
                  task,
                  directory,
                  enabled,
                  context,
                  bridge,
                  history: store.all<Task>('tasks'),
                });
              };
            }
            // 每件从已登记的商家首页开始，避免继承前一件商品的编辑页。
            return adapter.execute(task, target, context, false, restart);
          },
        };
      },
      () => {
        this.fatal = true;
      },
      config?.autoDiagnose
        ? async (task, shop, signal) => {
            assertWebTask(this.draftOnly, task, shop);
            if (
              task.webDraftOnly &&
              task.platform === 'taobao' &&
              (task.saveAttemptedAt ||
                task.draftCleanup ||
                task.error?.message.includes('千牛草稿箱'))
            )
              return false;
            return agent.recoverInLane(task, shop, signal, async () => {
              await collector.check(shop);
            });
          }
        : undefined,
      undefined,
      agent.pages,
    );
    this.runner.recover();
    agent.recover();
  }

  get busy() {
    return this.preparing || this.runner.isActive;
  }

  private products(data: Batch) {
    const saved = this.store.all<Product>('products');
    return data.products.map((item) => {
      const p = saved.find((p) => p.id === item.id);
      if (!p || p.savedAt !== item.savedAt) throw Error('商品资料已变化，请刷新后重新核对');
      return p;
    });
  }

  private plan(data: Batch) {
    return planDraftBatch(
      data,
      this.store,
      this.directory,
      this.collector.directory?.bind(this.collector),
    );
  }
  /** 只用于用户明确选择的「执行可用项」。入仓和严格模式保留原来的整批核验。 */
  private async startReady(data: Batch) {
    const startedAt = new Date().toISOString(),
      start = performance.now();
    const { items, plan } = await this.plan(data);
    const groups = new Map<string, WorkItem[]>();
    for (const item of items) {
      const id = item.entry.id,
        group = groups.get(id) || [];
      group.push(item);
      groups.set(id, group);
    }
    const verified = new Map<string, Shop>();
    const errors = new Map<string, string>();
    await verifyInParallel([...groups], async ([shopId, group]) => {
      if (this.isPaused(shopId)) return;
      const { entry } = group[0];
      try {
        const checked = await this.collector.verifySession(shopId, async (candidate) => {
          if (
            this.isPaused(shopId) ||
            candidate.platform !== entry.platform ||
            candidate.name !== entry.name
          )
            throw Error('店铺身份已变化，请刷新后再试');
          const identity = await this.platforms
            .forShop(candidate)
            .verifyLogin(candidate, 'check', () => {});
          return identity;
        });
        if (this.isPaused(shopId)) return;
        const shop = { ...checked, id: shopId };
        assertWebShop(shop);
        const previous = this.store.all<Shop>('shops').find((s) => s.id === shopId);
        if (
          shop.name !== entry.name ||
          shop.platform !== entry.platform ||
          (previous &&
            (previous.name !== shop.name ||
              previous.platform !== shop.platform ||
              previous.mallId !== shop.mallId ||
              previous.userId !== shop.userId ||
              previous.douyinShopId !== shop.douyinShopId))
        )
          throw Error('店铺身份已变化，请核对绑定');
        await this.collector.check(shop);
        verified.set(shopId, shop);
      } catch (error) {
        const message = (error as Error).message || '';
        errors.set(
          shopId,
          /解锁|锁定/.test(message)
            ? '请在店铺管理解锁指标看板连接'
            : /名称|身份|不一致|错店|绑定/.test(message)
              ? '店铺身份未通过核对，请检查名称与绑定'
              : '请核对店铺登录和浏览器连接',
        );
      }
    });
    const prepared: Task[] = [];
    const products = new Map(this.store.all<Product>('products').map((p) => [p.id, p]));
    const history = this.store.all<Task>('tasks');
    const shops = new Map(this.store.all<Shop>('shops').map((shop) => [shop.id, shop]));
    for (const [shopId, group] of groups) {
      const shop = verified.get(shopId);
      const ambiguous =
        shop &&
        [...verified.values()].some(
          (s) =>
            s.id !== shop.id &&
            s.platform === shop.platform &&
            (s.name === shop.name ||
              (!!s.mallId && s.mallId === shop.mallId) ||
              (!!s.douyinShopId && s.douyinShopId === shop.douyinShopId)),
        );
      const paused = this.isPaused(shopId);
      const ok = shop && !ambiguous && !paused;
      if (ok) {
        this.store.saveShop(shop, '');
        shops.set(shop.id, shop);
      }
      const assigned = new Map(group.map(({ product }) => [product.id, product]));
      for (const { product, selection, entry, defaults } of group) {
        const base = { shopId, shopName: entry.name, productId: product.id, code: product.code };
        if (!shop || !ok) {
          plan.issues.push({
            ...base,
            kind: paused ? 'paused' : 'session',
            reason: paused ? '已暂停，未建稿' : errors.get(shopId) || '店铺身份重复，请核对绑定',
          });
          continue;
        }
        try {
          if (products.get(product.id)?.savedAt !== product.savedAt)
            throw Error('核对期间资料有变更，请刷新后重试');
          const [task] = buildTasks(this.store, { ...selection, productIds: [product.id] }, true, {
            shops,
            products: assigned,
            history,
          });
          if (defaults) task.draftDefaults = defaults;
          task.webDraftOnly = true;
          assertWebTask(this.draftOnly, task, shop);
          const issue = draftConflict(history, shopId, task.productSnapshot);
          if (issue) plan.issues.push({ ...base, ...issue });
          else prepared.push(task);
        } catch (error) {
          plan.issues.push({
            ...base,
            kind: 'blocked',
            reason: (error as Error).message.slice(0, 240),
          });
        }
      }
    }
    const taskIds = prepared.map((t) => t.id);
    if (plan.defaults)
      plan.defaults = prepared.flatMap((t) => (t.draftDefaults ? [t.draftDefaults] : []));
    const report: WebDraftReport = {
      ...plan,
      ready: taskIds.length,
      taskIds,
      startedAt,
      preparedMs: Math.round(performance.now() - start),
    };
    if (prepared.length) this.store.saveTasks(prepared);
    this.store.saveSetting(lastReport, report, '');
    if (prepared.length) this.runner.start(taskIds);
    return this.snapshot(taskIds);
  }

  private async start(data: Batch, warehouse = false) {
    if (warehouse && this.draftOnly) throw Error('当前仅允许保存草稿，无法入仓或放入待售');
    assertBatch(data);
    const products = this.products(data);
    const shops: Shop[] = [];
    for (const { shopId } of data.selections) {
      if (this.isPaused(shopId)) continue;
      const verified = await this.collector.verifySession(shopId, async (candidate) => {
        for (const p of products) validateProduct(p, { ...candidate, id: shopId }, warehouse);
        const identity = await this.platforms
          .forShop(candidate)
          .verifyLogin(candidate, 'check', () => {});
        return identity;
      });
      if (this.isPaused(shopId)) continue;
      const shop = { ...verified, id: shopId };
      assertWebShop(shop);
      const previous = this.store.all<Shop>('shops').find((s) => s.id === shop.id);
      if (
        previous &&
        (previous.mallId !== shop.mallId ||
          previous.userId !== shop.userId ||
          previous.douyinShopId !== shop.douyinShopId ||
          previous.name !== shop.name ||
          previous.platform !== shop.platform)
      )
        throw Error('采集店铺身份已变化，已停止创建任务');
      if (
        shops.some(
          (s) =>
            s.platform === shop.platform &&
            (s.name === shop.name ||
              (s.mallId && s.mallId === shop.mallId) ||
              (s.douyinShopId && s.douyinShopId === shop.douyinShopId)),
        )
      )
        throw Error('目标店铺重复，请刷新后重新选择');
      shops.push(shop);
    }
    for (const shop of shops) if (!this.isPaused(shop.id)) await this.collector.check(shop);
    const selected = data.selections.filter((s) => !this.isPaused(s.shopId));
    if (!selected.length) throw Error('已暂停采集店铺的发品任务');
    this.products(data);
    for (const shop of shops) if (!this.isPaused(shop.id)) this.store.saveShop(shop, '');
    const productIds = products.map((p) => p.id);
    const tasks = selected.flatMap((s) => buildTasks(this.store, { ...s, productIds }, !warehouse));
    const history = this.store.all<Task>('tasks');
    const origins = new Set<string>();
    for (const task of tasks) {
      const key = transferKey(task.productSnapshot);
      if (key && origins.has(task.shopId + '|' + key)) throw Error('本批同店存在重复来源商品');
      if (key) origins.add(task.shopId + '|' + key);
      if (warehouse) {
        task.webWarehouseOnly = true;
        if (task.platform === 'jd' && task.productSnapshot.jd)
          task.productSnapshot.jd.shelfTime = '放入待售';
      } else task.webDraftOnly = true;
      assertWebTask(
        this.draftOnly,
        task,
        shops.find((s) => s.id === task.shopId)!,
      );
      const issue = draftConflict(history, task.shopId, task.productSnapshot, warehouse);
      if (issue) throw Error(`「${task.shopName}」商品 ${task.code} ${issue.reason}`);
    }
    this.store.saveTasks(tasks);
    const ids = tasks.map((t) => t.id);
    this.runner.start(ids);
    return ids;
  }

  private async resume(ids: string[], restart = false) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 200 || new Set(ids).size !== ids.length)
      throw Error('任务选择无效');
    const all = this.store.all<Task>('tasks');
    const shops = this.store.all<Shop>('shops');
    const checked = new Set<string>();
    for (const id of ids) {
      const task = all.find((t) => t.id === id);
      const shop = shops.find((s) => s.id === task?.shopId);
      if (!task || !shop) throw Error('找不到原任务');
      assertWebTask(this.draftOnly, task, shop);
      if (!task.saveAttemptedAt) {
        const issue = draftConflict(
          all,
          task.shopId,
          task.productSnapshot,
          !!task.webWarehouseOnly,
          task.id,
        );
        if (issue) throw Error(issue.reason);
      }
      if (task.saveAttemptedAt && (ids.length !== 1 || restart))
        throw Error('请单独核对原记录，不会再次保存');
      if (!checked.has(shop.id)) await this.collector.check(shop);
      checked.add(shop.id);
    }
    const enabled = ids.filter((id) => !this.isPaused(all.find((task) => task.id === id)!.shopId));
    if (!enabled.length) throw Error('已暂停发品任务');
    this.runner.start(enabled, restart);
  }

  /** 独立回查不经过建稿、登录导航或重试适配器。只允许补写原任务的核验回执。 */
  private async recheck(id: unknown) {
    const original =
      typeof id === 'string' ? this.store.all<Task>('tasks').find((t) => t.id === id) : undefined;
    if (
      !original ||
      original.platform !== 'taobao' ||
      !original.webDraftOnly ||
      original.webWarehouseOnly ||
      !original.saveAttemptedAt ||
      !['uncertain', 'succeeded'].includes(original.status) ||
      original.result ||
      original.clearedAt ||
      original.agentDiagnosis?.status === 'running'
    )
      throw Error('请选择需要核对的千牛草稿原任务');
    const shop = this.store.all<Shop>('shops').find((s) => s.id === original.shopId);
    if (
      !shop ||
      shop.name !== original.shopName ||
      original.shopSnapshot?.name !== shop.name ||
      original.shopSnapshot?.account !== shop.account
    )
      throw Error('原店铺身份已变化，请先核对绑定');
    assertWebTask(this.draftOnly, original, shop);
    await this.collector.check(shop);
    if (this.isPaused(shop.id)) throw Error('已暂停核对');
    const runtime = this.platforms.forShop(shop);
    if (!runtime.readDraftReceipt) throw Error('当前平台未提供只读核验');
    const now = performance.now(),
      startedAt = new Date().toISOString();
    const result = await runtime.readDraftReceipt(original, shop);
    const task = this.store.all<Task>('tasks').find((t) => t.id === id);
    if (
      !task ||
      task.revision !== original.revision ||
      task.saveAttemptedAt !== original.saveAttemptedAt ||
      this.isPaused(shop.id)
    )
      throw Error('原任务已变化或暂停，已丢弃回执，请重新核对');
    if (
      !result ||
      !/^\d{1,25}$/.test(result.goodsId) ||
      result.shopName !== task.shopName ||
      result.title !== task.productSnapshot.title ||
      (task.goodsId && task.goodsId !== result.goodsId) ||
      !Number.isFinite(Date.parse(result.verifiedAt))
    )
      throw Error('原工作页或草稿编号尚未核对成功，未改动店铺，请保留原页面后重试');
    const time = new Date().toISOString();
    task.timings = [
      ...(task.timings || []),
      {
        step: 'draft_list',
        attempt: task.attempt || 1,
        name: '只读核对原千牛草稿',
        startedAt,
        endedAt: time,
        durationMs: Math.round(performance.now() - now),
        status: 'done',
      },
    ];
    task.logs = [
      ...(task.logs || []),
      { time, message: '只读核对原草稿 ' + result.goodsId + '，没有再次提交' },
    ];
    Object.assign(task, {
      status: 'succeeded',
      error: undefined,
      phase: '已核对原千牛草稿',
      goodsId: result.goodsId,
      result,
    });
    this.store.updateTask(task);
    return this.snapshot([task.id]);
  }

  private snapshot(taskIds: string[] = [], query?: unknown) {
    return readDraftStatus(
      this.store,
      {
        taskIds,
        active: query !== undefined ? this.busy : this.runner.isActive,
        fatal: this.fatal,
        draftOnly: this.draftOnly,
      },
      query,
    );
  }

  learningSummary() {
    return readLearningSummary(this.store.all<Shop>('shops'), this.directory, this.config);
  }

  async request(operation: string, data: unknown) {
    if (operation === 'draft-status') return this.snapshot([], data ?? null);
    if (operation === 'draft-backup') {
      const task = this.store
        .all<Task>('tasks')
        .find(
          (t) => t.id === data && !!t.draftCleanup && t.webDraftOnly && t.platform === 'taobao',
        );
      if (!task) throw Error('未找到原任务的本机备份');
      try {
        return await loadDraftBackup(this.directory, task);
      } catch {
        throw Error('本机备份不存在或未通过完整性校验');
      }
    }
    if (operation === 'draft-plan') return (await this.plan(data as Batch)).plan;
    if (operation === 'draft-stop') {
      if (
        data !== null &&
        (typeof data !== 'string' || !/^(?:order|localpdd):[a-f0-9]{64}$/.test(data))
      )
        throw Error('暂停任务的店铺标识无效');
      this.stop(data ?? undefined);
      // 仍有店铺正在核对时继续同步，避免暂停一店后漏掉其他店的结果。
      return this.snapshot([], null);
    }
    if (this.fatal) throw Error('任务记录保存失败，请先在商家后台核对原记录');
    if (this.busy) throw Error('请等待当前批次结束');
    this.preparing = true;
    try {
      switch (operation) {
        case 'draft-recheck':
          return await this.recheck(data);
        case 'draft-set-auto-room':
          if (typeof data !== 'boolean') throw Error('请使用自动腾位开关');
          this.store.saveSetting(roomPolicy, data, '');
          return this.snapshot();
        case 'draft-start-ready':
          return await this.startReady(data as Batch);
        case 'draft-warehouse':
          return this.snapshot(await this.start(data as Batch, true));
        case 'draft-start':
          return this.snapshot(await this.start(data as Batch));
        case 'draft-resume':
          await this.resume(data as string[]);
          break;
        case 'draft-restart':
          await this.resume([data as string], true);
          break;
        case 'draft-update':
        case 'draft-confirm': {
          const task = this.store
            .all<Task>('tasks')
            .find((t) => t.id === data && (t.webDraftOnly || t.webWarehouseOnly));
          const shop = this.store.all<Shop>('shops').find((s) => s.id === task?.shopId);
          if (!task || !shop) throw Error('发品任务不存在');
          assertWebTask(this.draftOnly, task, shop);
          await this.collector.check(shop);
          if (this.isPaused(shop.id)) throw Error('已暂停发品任务');
          if (operation === 'draft-confirm') this.runner.confirmShop(task.id);
          else {
            const p = this.store
              .all<Product>('products')
              .find((p) => p.id === task.productSnapshot.id);
            if (!p) throw Error('商品资料不存在');
            validateProduct(p, shop, task.webWarehouseOnly);
            this.runner.updateProduct(task.id);
          }
          break;
        }
        case 'draft-clear':
        case 'draft-restore':
          this.runner.clearRecords(data as string[], operation === 'draft-clear');
          break;
        default:
          throw Error('无效的草稿操作');
      }
      return this.snapshot();
    } finally {
      this.paused.clear();
      this.preparing = false;
    }
  }
}
