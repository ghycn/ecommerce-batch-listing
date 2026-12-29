import path from 'node:path';
import { validateLocalImageFiles } from '../importer';
import { BrowserBridge } from '../browser-bridge';
import { ExecutionError, type ExecutionContext } from '../execution';
import { JD_LOGIN_URL, JD_WORKBENCH, JdLogin } from './jd-login';
import { jdShopIdentityMessage } from './jd-identity';
import {
  JD_DRAFT_LIST,
  JD_ITEM_EDIT,
  JD_WAITING_LIST,
  JdPublish,
  jdListingSettings,
  normalizeJdPublishUrl,
  type JdPublishDeps,
} from './jd-publish';
import type { BackendCheck, Shop, ShopLoginEvent, Task, TaskStep } from '../../src/types';
import type { PageFacts, PageRecovery, RecoveryResult } from '../agent-service';
import type { CategoryAttributeAgent } from '../category-attribute-agent';
import type { VerifiedIdentity } from './registry';

const JD_TRUSTED_ORIGINS = [
  JD_LOGIN_URL,
  'https://passport.jd.com',
  'https://shop.jd.com',
  'https://ware.shop.jd.com',
  'https://item.shop.jd.com',
  'https://vender.shop.jd.com',
  'https://vc.jd.com',
  'https://ssa.jd.com',
];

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
    if (mode === 'relogin') {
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

  /** 已提交过的任务只做读回，绝不重复提交。 */
  private async readback(t: Task, goodsId: string) {
    const settings = jdListingSettings(t.productSnapshot);
    const listBase = settings.shelfTime === '保存草稿' ? JD_DRAFT_LIST : JD_WAITING_LIST;
    const sep = listBase.includes('?') ? '&' : '?';
    const listUrl = `${listBase}${sep}wareId=${encodeURIComponent(goodsId)}`;
    await this.bridge.navigate(listUrl);
    const row = await this.bridge.wait(
      async () =>
        this.bridge
          .eval<{ found: boolean; text: string; empty: boolean }>(
            `(() => {
              const text = document.body?.innerText || '';
              const rows = [...document.querySelectorAll('table tbody tr,[role="row"],[class*="ware-item"],[class*="goods-row"]')].filter((e) => e.getClientRects().length);
              const hit = rows
                .map((e) => (e.innerText || '').replace(/\\s+/g, ' ').trim())
                .filter((v) => v.includes(${JSON.stringify(goodsId)}));
              return { found: hit.length > 0, text: hit[0] || '', empty: /暂无数据|没有找到|共\\s*0\\s*条/.test(text) };
            })()`,
            5000,
          )
          .then((state) => (state.found || state.empty ? state : false)),
      30000,
      `未能在京麦商品列表读到商品 ${goodsId}`,
    );
    if (!row.found) {
      throw new ExecutionError(
        'save_uncertain',
        `京麦列表中找不到商品 ${goodsId}，请人工核对该商品是否已保存`,
        'readback',
      );
    }
    this.patch(
      t,
      {
        goodsId,
        status: 'succeeded',
        result: {
          goodsId,
          status: settings.shelfTime === '保存草稿' ? '草稿已核对' : '待售已核对',
          shopName: t.shopName,
          title: t.title,
          verifiedAt: new Date().toISOString(),
        },
        phase: '草稿已读回',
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
      if (!t.goodsId)
        throw new ExecutionError(
          'save_uncertain',
          '任务已标记为提交过但缺少商品编号，请人工核对京麦草稿箱/待售列表后再决定是否重跑',
          'readback',
        );
      await this.timed(t, '读回京东商品', async () => await this.readback(t, t.goodsId!));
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
        const id = params.get('wareId') || params.get('id');
        if (!/(^|\\.)jd\\.com$/.test(location.hostname) || (id && id !== ${JSON.stringify(t.goodsId)}))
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
