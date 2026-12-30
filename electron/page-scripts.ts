import { draftModelCall } from './draft-assistance';
import { createHash } from 'node:crypto';
import type { SourcePlatform } from '../src/product-links';
import type {
  PageRuleInfo,
  PageScriptStep,
  PageScriptLibrary,
  PageScriptChange,
  RecoveryScript,
  Task,
} from '../src/types';
import type { Store } from './store';
import { CliUnavailable } from './cli-process';
import { platformMeta } from '../src/platforms';

export type Scope = PageRuleInfo['scope'];
export type Field = PageScriptStep['field'];
export type Candidate = { id: number; field: Field; shape: string };
type Selection = Partial<Record<Field, number>>;
type Request = { scope: Scope; platform: SourcePlatform; fields: Field[]; candidates: Candidate[] };
type Pending = { controller: AbortController; subscribers: number; reply: Promise<unknown> };
const RULES = 'page-agent-scripts-v1';
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function operation(scope: Scope, field: Field): PageScriptStep['op'] {
  if (scope === 'fill') return 'fillOriginal';
  if (field === 'record') return 'readRecord';
  if (field === 'main' || field === 'detail') return 'readImages';
  return 'readText';
}

/** 解释本地声明式脚本。模型只能选择本次扫描的候选编号，不接受代码、任意选择器或值。 */
export class PageScriptEngine {
  private generation = 0;
  private retryAt = 0;
  private lastIssue?: string;
  private readonly pending = new Map<string, Pending>();
  private readonly misses = new Map<string, number>();
  private readonly revisions = new Map<string, number>();
  private readonly hits = new Map<string, number>();
  private readonly stats = { modelCalls: 0, reused: 0, learned: 0, errors: 0 };
  constructor(
    private store: Store,
    private allowed: (scope: Scope) => boolean,
    private ask: (request: Request, signal: AbortSignal) => Promise<unknown>,
    private localOnly: () => boolean = () => false,
    private timeout: () => number = () => 12000,
  ) {}
  // 换后端后马上允许新模型处理。迟到的旧结果不能写入新配置。
  resetModel() {
    this.generation++;
    this.retryAt = 0;
    this.lastIssue = undefined;
    this.misses.clear();
    for (const job of this.pending.values()) job.controller.abort();
    this.pending.clear();
  }
  noteDiagnosisCall() {
    this.stats.modelCalls++;
  }
  enabled(scope: Scope) {
    return this.allowed(scope);
  }
  rules(): PageRuleInfo[] {
    const records = this.store.setting<PageRuleInfo[]>(RULES)?.value || [];
    if (!Array.isArray(records)) return [];
    return records.map((r) => ({ ...r, hits: r.hits + (this.hits.get(r.id) || 0) }));
  }
  library(): PageScriptLibrary {
    return {
      rules: this.rules(),
      stats: { ...this.stats },
      ...(this.lastIssue ? { lastIssue: this.lastIssue } : {}),
      collect: this.enabled('link'),
      locate: this.enabled('fill'),
      recovery: this.enabled('recovery'),
      localOnly: this.localOnly(),
    };
  }
  private persist(rules: PageRuleInfo[]) {
    this.store.saveSetting(RULES, rules, '');
    this.hits.clear();
  }
  // sql.js 的每次写入都会导出整个工作区。命中时只做内存计数，脚本变更或正常退出时再落盘。
  flush() {
    if (this.hits.size) this.persist(this.rules());
  }
  private change(id: string, update: (rule: PageRuleInfo) => void) {
    const rules = this.rules(),
      rule = rules.find((r) => r.id === id);
    if (!rule) throw Error('页面脚本不存在');
    update(rule);
    rule.updatedAt = new Date().toISOString();
    this.persist(rules);
    this.revisions.set(id, (this.revisions.get(id) || 0) + 1);
    this.misses.clear();
    return rules;
  }
  setEnabled(id: string, enabled: boolean) {
    if (typeof enabled !== 'boolean') throw Error('脚本状态无效');
    return this.change(id, (r) => {
      r.disabled = !enabled;
    });
  }
  rollback(id: string) {
    return this.change(id, (r) => {
      const prior = r.history.shift();
      if (!prior) throw Error('已无更早版本');
      r.steps = prior.steps;
      r.version = prior.version;
      r.pinned = true;
    });
  }
  unpin(id: string) {
    return this.change(id, (r) => {
      r.pinned = false;
    });
  }
  manage(input: PageScriptChange) {
    if (
      !input ||
      typeof input.id !== 'string' ||
      !Number.isSafeInteger(input.version) ||
      Object.keys(input).some((k) => !['id', 'action', 'version'].includes(k))
    )
      throw Error('页面脚本参数无效');
    const { id, version, action } = input;
    if (this.rules().find((r) => r.id === id)?.version !== version)
      throw Error('脚本已变更，请刷新后再操作');
    switch (action) {
      case 'enable':
      case 'disable':
        this.setEnabled(id, action === 'enable');
        break;
      case 'rollback':
        this.rollback(id);
        break;
      case 'pin':
        this.change(id, (r) => {
          r.pinned = true;
        });
        break;
      case 'unpin':
        this.unpin(id);
        break;
      default:
        throw Error('不支持的脚本操作');
    }
    return this.library();
  }
  invalidateRecovery(script: RecoveryScript) {
    if (this.canReplay(script))
      this.change(script.id, (rule) => {
        rule.status = 'invalid';
      });
  }
  canReplay(script: RecoveryScript) {
    if (!this.enabled('recovery')) return false;
    const rule = this.rules().find((r) => r.id === script.id);
    return (
      !!rule &&
      rule.scope === 'recovery' &&
      !rule.disabled &&
      rule.status === 'active' &&
      rule.steps.length === 1 &&
      rule.steps[0].op === script.op &&
      rule.steps[0].match === script.match
    );
  }
  // 模型只给建议。原任务真正恢复成功以后才能生成复用脚本。
  recordRecovery(original: Task, retry: Task) {
    const diagnosis = retry.agentDiagnosis,
      script = diagnosis?.script;
    const platform = original.platform ?? original.shopSnapshot?.platform;
    if (
      !script ||
      !platform ||
      !this.enabled('recovery') ||
      original.id !== retry.id ||
      original.shopId !== retry.shopId ||
      diagnosis.trigger !== 'automatic' ||
      retry.autoRecoveryCount !== 1 ||
      diagnosis.status !== 'done' ||
      retry.attempt !== (original.attempt || 0) + 1 ||
      original.goodsId !== retry.goodsId ||
      (script.op === 'readback'
        ? diagnosis.automaticAction !== 'readback' || !original.saveAttemptedAt
        : diagnosis.automaticAction !== 'resume' ||
          diagnosis.operations?.length !== 1 ||
          !diagnosis.operations[0].ok ||
          diagnosis.operations[0].name !== script.op)
    )
      return;
    const { id, op, match } = script;
    const success = retry.status === 'succeeded';
    const rules = this.rules();
    const old = rules.find((r) => r.id === id);
    if (old?.disabled) return;
    if (script.replayed) {
      if (!old) return;
      if (!success) {
        old.status = 'invalid';
        this.persist(rules);
        return;
      }
      this.hits.set(id, (this.hits.get(id) || 0) + 1);
      this.stats.reused++;
      return;
    }
    if (!success || old?.pinned || old?.status === 'active' || this.localOnly()) return;
    const recipe: PageRuleInfo = {
      id,
      scope: 'recovery',
      platform,
      host: new URL(platformMeta(platform).portal).hostname,
      status: 'active',
      hits: old?.hits || 0,
      steps: [{ field: 'recovery', op, match }],
      disabled: false,
      pinned: false,
      version: (old?.version || 0) + 1,
      updatedAt: new Date().toISOString(),
      history: [],
    };
    this.persist([recipe, ...rules.filter((r) => r.id !== id)].slice(0, 120));
    this.stats.learned++;
  }
  // 相同结构的并发请求只共享无商品值的模型判断。暂停一个窗口不会取消其他订阅者。
  private async propose(key: string, request: Request, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted();
    let job = this.pending.get(key);
    if (!job || job.controller.signal.aborted) {
      const controller = new AbortController();
      const deadline = AbortSignal.any([controller.signal, AbortSignal.timeout(this.timeout())]);
      // 外部模型实现可能不响应 abort。截止后立即释放本地等待，忽略迟到结果。
      const reply = new Promise<unknown>((resolve, reject) => {
        const abort = () => reject(deadline.reason);
        deadline.addEventListener('abort', abort, { once: true });
        Promise.resolve()
          .then(() => this.ask(request, deadline))
          .then(resolve, reject)
          .finally(() => deadline.removeEventListener('abort', abort));
      });
      const fresh = { controller, subscribers: 0, reply };
      this.stats.modelCalls++;
      this.pending.set(key, fresh);
      const release = () => {
        if (this.pending.get(key) === fresh) this.pending.delete(key);
      };
      void reply.then(release, release);
      job = fresh;
    }
    const shared = job;
    shared.subscribers++;
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        shared.reply
          .then(resolve, reject)
          .finally(() => signal.removeEventListener('abort', abort));
      });
    } finally {
      shared.subscribers--;
      if (!shared.subscribers && this.pending.get(key) === shared) shared.controller.abort();
    }
  }
  private defer(key: string) {
    if (this.misses.size >= 100) this.misses.clear();
    this.misses.set(key, Date.now() + 60000);
  }
  protected async plan(
    scope: Scope,
    platform: SourcePlatform,
    host: string,
    candidates: Candidate[],
    signal: AbortSignal,
  ) {
    if (!candidates.length || !this.enabled(scope)) return;
    const id = hash([scope, platform, host]);
    const prior = this.rules().find((r) => r.id === id);
    if (prior?.disabled) return;
    const revision = this.revisions.get(id);
    const generation = this.generation;
    const unchanged = () =>
      generation === this.generation && this.revisions.get(id) === revision && this.enabled(scope);
    const selection: Selection = {};
    for (const step of prior?.steps || []) {
      const shapes = [step.match, ...(step.also || [])];
      const matches = candidates.filter(
        (c) =>
          c.field === step.field &&
          shapes.includes(c.shape) &&
          operation(scope, c.field) === step.op,
      );
      if (matches.length === 1) selection[step.field] = matches[0].id;
    }
    const missing = [...new Set(candidates.map((c) => c.field))].filter(
      (field) => selection[field] === undefined,
    );
    const request: Request = {
      scope,
      platform,
      fields: missing,
      candidates: candidates.filter((c) => missing.includes(c.field)),
    };
    const key = hash([id, request, prior?.version]);
    let edits: PageScriptStep[] = [];
    if (
      missing.length &&
      !this.localOnly() &&
      !prior?.pinned &&
      this.retryAt <= Date.now() &&
      (this.misses.get(key) || 0) < Date.now()
    ) {
      try {
        const proposal = await draftModelCall(signal, (local) => this.propose(key, request, local));
        signal.throwIfAborted();
        if (!unchanged() || this.localOnly()) return;
        if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal))
          throw Error('脚本格式无效');
        const validated: PageScriptStep[] = [];
        for (const [field, index] of Object.entries(proposal)) {
          const candidate = request.candidates.find((c) => c.id === index && c.field === field);
          if (
            !candidate ||
            request.candidates.filter((c) => c.field === field && c.shape === candidate.shape)
              .length !== 1
          )
            throw Error('候选控件不唯一或编号无效');
          validated.push({
            field: candidate.field,
            op: operation(scope, candidate.field),
            match: candidate.shape,
          });
        }
        edits = validated;
        if (this.retryAt <= Date.now()) this.lastIssue = undefined;
        for (const edit of edits) selection[edit.field] = (proposal as Selection)[edit.field];
        if (!edits.length) this.defer(key);
      } catch (error) {
        signal.throwIfAborted();
        if (!unchanged()) return;
        if ((this.misses.get(key) || 0) < Date.now()) this.stats.errors++;
        if (error instanceof CliUnavailable) {
          this.retryAt = Date.now() + 60000;
          this.lastIssue =
            error.message + '。接下来一分钟仅复用已有页面脚本，重新保存模型设置可立即重试。';
        } else if (this.retryAt <= Date.now()) {
          this.lastIssue =
            '未获得可验证的页面步骤，请检查模型连接和输出格式。同一页面结构稍后可重试。';
        }
        this.defer(key);
      }
    }
    if (!Object.keys(selection).length || !unchanged()) return;
    const cached = !edits.length;
    const recordHit = () => {
      this.hits.set(id, (this.hits.get(id) || 0) + 1);
      this.stats.reused++;
    };
    const commit = () => {
      signal.throwIfAborted();
      if (!unchanged()) return;
      if (cached) {
        recordHit();
        return;
      }
      if (this.localOnly()) return;
      // 同一站点的多店会同时完成验证。以最新版本合并成功步骤，不用旧快照覆盖另一家店。
      const rules = this.rules();
      const old = rules.find((r) => r.id === id);
      if (old?.disabled || old?.pinned) return;
      const updates = edits.filter(
        (edit) =>
          !old?.steps.some(
            (step) =>
              step.field === edit.field && [step.match, ...(step.also || [])].includes(edit.match),
          ),
      );
      if (!updates.length) {
        recordHit();
        return;
      }
      const steps = (old?.steps || []).filter(
        (step) => !updates.some((e) => e.field === step.field),
      );
      for (const edit of updates) {
        const last = old?.steps.find((s) => s.field === edit.field);
        const also = last ? [last.match, ...(last.also || [])].slice(0, 4) : undefined;
        steps.push({ ...edit, also });
      }
      const history = old
        ? [{ version: old.version, steps: old.steps }, ...old.history].slice(0, 5)
        : [];
      const rule: PageRuleInfo = {
        id,
        scope,
        platform,
        host,
        steps,
        history,
        status: 'active',
        version: (old?.version || 0) + 1,
        disabled: false,
        pinned: false,
        hits: old?.hits || 0,
        updatedAt: new Date().toISOString(),
      };
      this.persist([rule, ...rules.filter((r) => r.id !== id)].slice(0, 120));
      this.stats.learned++;
    };
    return { selection, cached, commit, unchanged };
  }
}
