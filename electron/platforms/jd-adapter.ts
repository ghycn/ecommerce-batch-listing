import path from 'node:path';
import { jdDraftFacts, openJdDraftRow, readJdList } from './jd-form';
import { validateLocalImageFiles } from '../importer';
import { BrowserBridge } from '../browser-bridge';
import { ExecutionError, type ExecutionContext } from '../execution';
import { JD_TRUSTED_ORIGINS, JD_WORKBENCH, JdLogin } from './jd-login';
import { jdShopIdentityMessage } from './jd-identity';
import {
  JD_DRAFT_LIST,
  JD_ITEM_EDIT,
  JD_WAITING_LIST,
  JdPublish,
  buildJdSkuPlan,
  jdCategorySegments,
  jdListingSettings,
  normalizeJdPublishUrl,
  type JdPublishDeps,
} from './jd-publish';
import type { BackendCheck, Shop, ShopLoginEvent, Task, TaskStep } from '../../src/types';
import type { PageFacts, PageRecovery, RecoveryResult } from '../agent-service';
import type { CategoryAttributeAgent } from '../category-attribute-agent';
import type { VerifiedIdentity } from './registry';

const stages: Record<string, TaskStep> = {
  连接浏览器并打开京麦后台: 'connect',
  复用已连接浏览器: 'connect',
  登录与核对店铺: 'login',
  打开京麦工作台: 'login',
  打开京麦登录页: 'login',
  等待人工登录: 'login',
  核对京麦后台店铺: 'login',
  读回京东商品: 'draft_list',
};

export class JdAdapter {
  private bridge = new BrowserBridge(JD_WORKBENCH, JD_TRUSTED_ORIGINS);
  private context!: ExecutionContext;
  private task!: Task;
  constructor(
    private directory: string,
    private decrypt: (shop: Shop) => Promise<string>,
    private categoryAgent?: CategoryAttributeAgent,
  ) {}

  private guard() {
    this.context.guard();
  }
  private patch(_t: Task, values: Partial<Task>, message?: string) {
    this.context.patch(values, message);
  }
  private timed<T>(_t: Task, name: string, work: () => Promise<T>) {
    return this.context.step(name, work, stages[name]);
  }
  private check(key: string, passed: boolean, message: string) {
    this.setCheck(key, passed ? 'passed' : 'failed', message);
    if (!passed) throw new ExecutionError('form_changed', message, 'inspect_form', true);
  }
  private setCheck(key: string, status: 'passed' | 'failed' | 'not_applicable', message: string) {
    this.context.patch({
      backendChecks: (this.task.backendChecks || []).map((c) =>
        c.key === key
          ? ({
              ...c,
              label: key === 'images' ? '主图、规格图、白底图与详情图' : c.label,
              status,
              message,
              stage: 'form',
              checkedAt: new Date().toISOString(),
            } satisfies BackendCheck)
          : c,
      ),
    });
  }

  async verifyLogin(
    shop: Shop,
    mode: 'relogin' | 'check',
    onEvent: (event: ShopLoginEvent) => void,
  ): Promise<VerifiedIdentity | undefined> {
    if (mode === 'relogin' || shop.browserProfile?.provider === 'order-collector') {
      const startedAt = new Date().toISOString();
      const start = performance.now();
      onEvent({ name: '连接浏览器并打开京麦后台', startedAt, status: 'running' });
      try {
        await this.bridge.connect(shop.browserProfile);
        onEvent({
          name: '连接浏览器并打开京麦后台',
          startedAt,
          status: 'done',
          durationMs: Math.round(performance.now() - start),
        });
      } catch (error) {
        onEvent({
          name: '连接浏览器并打开京麦后台',
          startedAt,
          status: 'failed',
          durationMs: Math.round(performance.now() - start),
        });
        throw error;
      }
    }
    return await new JdLogin(this.bridge, this.decrypt, onEvent).run(shop, mode);
  }

  private publishDeps(): JdPublishDeps {
    return {
      bridge: this.bridge,
      directory: this.directory,
      patch: (values, message) => this.patch(this.task, values, message),
      step: (name, work, stage) => this.context.step(name, work, stage),
      guard: () => this.guard(),
      check: (key, status, message) => this.setCheck(key, status, message),
      categoryAgent: this.categoryAgent,
    };
  }

  private async readWaiting(t: Task, expectedId?: string) {
    await this.bridge.navigate(JD_WAITING_LIST);
    const product = t.productSnapshot;
    return this.bridge.wait(
      async () => {
        const rows = await this.bridge.eval<ReturnType<typeof readJdList>>(
          `(${readJdList.toString()})('ForsaleWare')`,
        );
        const hits = rows.filter(
          (row) =>
            row.id &&
            row.title === product.title.trim() &&
            (expectedId
              ? row.id === expectedId
              : row.code === (product.outerId || product.code).trim()),
        );
        if (hits.length > 1)
          throw new ExecutionError(
            'save_uncertain',
            '存在多个同名同货号商品，请人工核对',
            'readback',
          );
        return hits[0];
      },
      20000,
      '京麦已下架列表未读到匹配商品，请人工核对',
    );
  }

  private async readDraft(t: Task, expectedId?: string) {
    const product = t.productSnapshot;
    const saved = normalizeJdPublishUrl(t.formUrl);
    if (expectedId && saved && new URL(saved).searchParams.get('draftId') === expectedId) {
      await this.bridge.navigate(saved);
    } else {
      if (!t.saveAttemptedAt)
        throw new ExecutionError('save_uncertain', '缺少京麦草稿保存时间，请人工核对', 'readback');
      // 新建页保存成功后可能仍有离开确认，独立打开草稿箱以免卡住原页面。
      await this.bridge.navigate(JD_DRAFT_LIST, { newTab: true });
      const draftTabs = async () => {
        const { tabs } = await this.bridge.call<{ tabs: Array<{ tabId: number; url: string }> }>(
          'list_tabs',
          {},
        );
        return tabs.filter((tab) =>
          tab.url?.startsWith('https://wares-jdm.jd.com/popPublish/?draftId='),
        );
      };
      const existingTabs = new Set((await draftTabs()).map((tab) => tab.tabId));
      // 京麦通过 window.open 打开草稿。只有已定位的「编辑」使用用户手势，普通 eval 会被拦截。
      const expression = `(${openJdDraftRow.toString()})(${JSON.stringify(product.title.trim())},${JSON.stringify(t.saveAttemptedAt)},${JSON.stringify(product.brand?.trim() || '')})`;
      const opened = await this.bridge.wait(
        async () => {
          const result = await this.bridge.call<{
            result?: { value?: ReturnType<typeof openJdDraftRow> };
            exceptionDetails?: unknown;
          }>('cdp', {
            method: 'Runtime.evaluate',
            params: { expression, userGesture: true, returnByValue: true },
          });
          if (result.exceptionDetails || !result.result)
            throw new ExecutionError('save_uncertain', '无法核对草稿编辑入口', 'readback');
          return result.result.value;
        },
        16000,
        '京麦草稿箱没有匹配本次保存时间和标题的记录，请人工核对',
      );
      if (opened === 'ambiguous')
        throw new ExecutionError(
          'save_uncertain',
          '本次保存时间内有多条同名草稿，请人工核对',
          'readback',
        );
      await this.bridge.wait(
        async () => {
          const fresh = (await draftTabs()).filter((tab) => !existingTabs.has(tab.tabId));
          if (fresh.length !== 1) return false;
          const id = new URL(fresh[0].url).searchParams.get('draftId');
          if (!id || !/^\d+$/.test(id) || (expectedId && expectedId !== id)) return false;
          return this.bridge.focusTab(fresh[0].url);
        },
        12000,
        '京麦未打开草稿编辑页，请核对原草稿',
      );
    }
    const facts = await this.bridge.wait(
      async () => {
        const current = await this.bridge.eval<ReturnType<typeof jdDraftFacts>>(
          `(${jdDraftFacts.toString()})()`,
        );
        if (
          !current ||
          (product.category && !current.category) ||
          // 京麦先渲染品牌编号，随后异步替换为“品牌名[编号]”。
          (product.brand &&
            (!current.brand ||
              (/^-?\d+$/.test(current.brand) && current.brand !== product.brand.trim()))) ||
          current.main !== product.main.length ||
          current.detail !== product.detail.length
        )
          return false;
        return current;
      },
      18000,
      '未能在京麦草稿编辑页核对类目、品牌、标题、货号和图片数量',
    );
    if (
      (expectedId && facts.id !== expectedId) ||
      facts.title !== product.title.trim() ||
      facts.code !== (product.outerId || product.code).trim()
    )
      throw new ExecutionError(
        'save_uncertain',
        '京麦草稿编号、标题或货号与本次任务不一致，请人工核对',
        'readback',
      );
    if (product.category) {
      const expected = jdCategorySegments(product.category);
      const actual = jdCategorySegments(facts.category);
      this.check(
        'category',
        expected.length > 0 &&
          expected.every((v, i) => actual[actual.length - expected.length + i] === v),
        `京麦草稿类目「${facts.category}」，资料类目「${product.category}」`,
      );
    }
    if (product.brand)
      this.check(
        'brand',
        facts.brand === product.brand.trim(),
        `京麦草稿品牌「${facts.brand}」，资料品牌「${product.brand}」`,
      );
    this.patch(t, { goodsId: facts.id, formUrl: facts.formUrl }, `已定位京麦草稿 ${facts.id}`);
    await new JdPublish(this.publishDeps()).verifyListing(
      buildJdSkuPlan(product),
      t.jdImageManifest,
    );
    const specCount = t.jdImageManifest?.filter((item) => item.kind === 'spec').length;
    const whiteCount = t.jdImageManifest?.filter((item) => item.kind === 'white').length;
    const whiteSummary = whiteCount ? `、白底图覆盖 ${whiteCount} 个 SKU` : '';
    this.setCheck(
      'images',
      'passed',
      specCount === undefined
        ? `草稿已读回主图 ${facts.main} 张、详情图 ${facts.detail} 张`
        : `草稿已逐张核对主图 ${facts.main} 张、规格图 ${specCount} 张、详情图 ${facts.detail} 张${whiteSummary}，图片顺序和规格对应一致`,
    );
    return {
      id: facts.id,
      text: `京麦草稿 ${facts.id} 已核对标题、货号、图片数量及 ${product.skus.length} 个 SKU`,
    };
  }

  /** 已提交过的任务只做读回，绝不重复提交。 */
  private async readback(t: Task, expectedId?: string) {
    const draft = jdListingSettings(t.productSnapshot).shelfTime === '保存草稿';
    const row = draft ? await this.readDraft(t, expectedId) : await this.readWaiting(t, expectedId);
    const goodsId = row.id;
    this.patch(
      t,
      {
        goodsId,
        status: 'succeeded',
        result: {
          goodsId,
          status: draft ? '草稿已核对' : '待售已核对',
          shopName: t.shopName,
          title: t.title,
          verifiedAt: new Date().toISOString(),
        },
        phase: draft ? '草稿已读回' : '待售已读回',
        message: row.text.slice(0, 200),
      },
      `京麦列表已确认：${row.text.slice(0, 120)}`,
    );
    this.setCheck('qualification', 'not_applicable', '本任务仅保存至草稿/待售，未执行最终上架审核');
  }

  async execute(t: Task, shop: Shop, context: ExecutionContext, reuseTab = false, restart = false) {
    this.context = context;
    this.task = t;
    this.guard();
    const loginCheckOnly = t.loginCheckOnly === true;
    if (loginCheckOnly) {
      this.patch(t, { loginCheckOnly: undefined });
      if (t.goodsId || t.saveAttemptedAt || restart)
        throw new ExecutionError(
          'login_required',
          '只核对登录的恢复状态已变化，请核对原任务后继续',
          'retry',
        );
    }
    await this.timed(t, reuseTab ? '复用已连接浏览器' : '连接浏览器并打开京麦后台', async () => {
      if (reuseTab && this.bridge.sameProfile(shop.browserProfile)) {
        try {
          const host = await this.bridge.eval<string>('location.hostname');
          if (typeof host === 'string' && /(^|\.)jd\.com$/.test(host)) return;
        } catch {}
      }
      await this.bridge.connect(shop.browserProfile);
    });
    await this.timed(t, '登录与核对店铺', async () => {
      await new JdLogin(
        this.bridge,
        this.decrypt,
        (event) => {
          if (event.status === 'running') this.patch(t, { phase: event.name }, event.name);
        },
        () => this.guard(),
      ).run(shop, loginCheckOnly ? 'check' : 'reuse');
      this.check('identity', true, jdShopIdentityMessage(shop));
    });
    if (loginCheckOnly) return;

    if (t.saveAttemptedAt || t.goodsId) {
      if (!t.goodsId && jdListingSettings(t.productSnapshot).shelfTime !== '保存草稿')
        throw new ExecutionError(
          'save_uncertain',
          '任务已标记为提交过但缺少商品编号，请人工核对京麦草稿箱/待售列表后再决定是否重跑',
          'readback',
        );
      await this.timed(t, '读回京东商品', async () => await this.readback(t, t.goodsId));
      return;
    }
    if (restart && t.previousGoodsIds?.length)
      this.patch(t, { previousGoodsIds: [], message: '按运营确认重新填写' }, '重新开始填写');

    await context.step(
      '检查本机图片资源',
      async () => {
        try {
          await validateLocalImageFiles(t.productSnapshot, path.join(this.directory, 'assets'));
        } catch (error) {
          throw new ExecutionError('invalid_product', (error as Error).message, 'edit_product');
        }
      },
      'resources',
    );

    const publish = new JdPublish(this.publishDeps());
    const saved = await publish.run(t, shop);
    await this.timed(t, '读回京东商品', async () => await this.readback(t, saved.goodsId));
  }

  /** 只读诊断：任务已绑定商品且当前页是该商品编辑页时回读表单事实。 */
  async inspectDiagnosis(t: Task, shop: Shop): Promise<PageFacts> {
    if (
      !t.shopSnapshot ||
      t.shopSnapshot.name !== shop.name ||
      t.shopSnapshot.account !== shop.account
    )
      return { available: false, reason: '当前店铺配置与任务不一致，未读取页面' };
    if (!t.goodsId) {
      if (t.error?.code === 'login_required' || t.checkpoint?.step === 'login')
        return { available: false, reason: '登录异常，请在店铺管理处重新登录并核对身份' };
      return { available: false, reason: '任务尚未提交保存草稿，没有可读回的商品页' };
    }
    return this.bridge.eval<PageFacts>(
      `(() => {
        const params = new URL(location.href).searchParams;
        const id = params.get('draftId') || params.get('productId') || params.get('wareId') || params.get('id');
        if (!/(^|\\.)jd\\.com$/.test(location.hostname) || id !== ${JSON.stringify(t.goodsId)})
          return { available: false, reason: '当前页面不是该商品的填写页' };
        const shown = (e) => { if (!e) return false; const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
        const text = (e) => (e?.innerText || e?.textContent || '').replace(/\\s+/g, ' ').trim();
        const fields = [];
        const errors = [];
        for (const root of document.querySelectorAll('.el-form-item,.ant-form-item,.jad-form-item,[class*="form-item"]')) {
          if (!shown(root)) continue;
          const label = text(root.querySelector('label,.el-form-item__label,.ant-form-item-label'));
          if (!label) continue;
          const input = [...root.querySelectorAll('input,textarea')].find((e) => shown(e) && !['checkbox','radio','file','hidden'].includes(e.type));
          fields.push({ name: label.slice(0, 60), value: (input ? input.value : '').slice(0, 200) });
          const err = text(root.querySelector('.el-form-item__error,.ant-form-item-explain-error,[class*="error"]'));
          if (err) errors.push(label + '：' + err.slice(0, 160));
        }
        return { available: true, fields: fields.slice(0, 80), errors, dialogs: [], capturedAt: new Date().toISOString() };
      })()`,
    );
  }

  async recoverPage(_t: Task, _shop: Shop, action: PageRecovery): Promise<RecoveryResult> {
    if (!this.task?.goodsId) return { ok: false, message: '该任务还没有商品编号，无法恢复页面' };
    const savedUrl = normalizeJdPublishUrl(this.task.formUrl);
    const formUrl = savedUrl || `${JD_ITEM_EDIT}?wareId=${encodeURIComponent(this.task.goodsId)}`;
    if (
      action === 'wait_form_ready' ||
      action === 'restore_original_form' ||
      action === 'dismiss_notice'
    ) {
      await this.bridge.navigate(formUrl);
      return {
        ok: true,
        message: `已返回商品 ${this.task.goodsId} 的京麦填写页`,
        formState: 'opened',
      };
    }
    return {
      ok: false,
      message: `京东流程暂不支持恢复动作「${action}」；未执行任何页面操作`,
    };
  }
}
