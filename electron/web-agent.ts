import type { AgentConfigInput } from '../src/types';
import { isCli, type AgentBackend } from '../src/agent-backends';
import { providerOf, validateProfiles, detectAgentClis } from './agent-cli';
import type { Store } from './store';

const key = 'web-agent-backend';

// 运行开关与 API 凭据由启动进程提供。网页端只在本次启动明确授权后才能选择已知的本机 CLI。
export class WebAgentSettings {
  readonly enabled: boolean;
  readonly realDrafts: boolean;
  readonly draftOnly: boolean;
  readonly runtime: AgentConfigInput;
  constructor(
    private store: Store,
    env: NodeJS.ProcessEnv,
    mode: 'default' | 'drafts-with-ai' = 'default',
  ) {
    // 只有明确使用草稿学习启动入口才提供这些默认值。显式关闭优先，不修改启动进程的环境。
    const learning = mode === 'drafts-with-ai';
    if (learning) {
      env = {
        GOODS_WEB_DRAFTS: '1',
        GOODS_WEB_CLI: '1',
        GOODS_WEB_COLLECT_AGENT: '1',
        GOODS_WEB_LOCATE: '1',
        GOODS_WEB_AGENT: '1',
        GOODS_WEB_CATEGORY_AGENT: '1',
        ...env,
      };
    }
    const startup = env.GOODS_WEB_AGENT_PROVIDER || undefined;
    const requested = providerOf(startup);
    this.enabled = env.GOODS_WEB_CLI === '1' || isCli(requested);
    const saved = this.enabled ? store.setting<AgentBackend>(key)?.value : undefined;
    const fallback = learning && this.enabled && !env.GOODS_WEB_AGENT_URL ? 'codex' : 'api';
    const provider = providerOf(startup ?? saved?.provider ?? fallback);
    const cli = validateProfiles(saved?.cli);
    if (isCli(requested) && (env.GOODS_WEB_AGENT_MODEL || env.GOODS_WEB_AGENT_EFFORT)) {
      const profile = validateProfiles({
        [requested]: {
          model: env.GOODS_WEB_AGENT_MODEL ?? cli[requested]?.model,
          effort: env.GOODS_WEB_AGENT_EFFORT ?? cli[requested]?.effort,
        },
      });
      Object.assign(cli, profile);
    }
    const realDrafts = env.GOODS_WEB_DRAFTS === '1';
    this.realDrafts = realDrafts;
    this.draftOnly = realDrafts && (learning || env.GOODS_WEB_DRAFT_ONLY === '1');
    const taskAgent = realDrafts && env.GOODS_WEB_AGENT === '1';
    this.runtime = {
      provider,
      cli,
      baseUrl: env.GOODS_WEB_AGENT_URL || '',
      model: requested === 'api' ? env.GOODS_WEB_AGENT_MODEL || '' : '',
      apiKey: env.GOODS_WEB_AGENT_KEY || '',
      autoAdaptNewCategory: taskAgent && env.GOODS_WEB_CATEGORY_AGENT === '1',
      autoActivateVerified: taskAgent && env.GOODS_WEB_CATEGORY_AGENT === '1',
      autoCollect: env.GOODS_WEB_COLLECT_AGENT === '1',
      autoLocate: realDrafts && env.GOODS_WEB_LOCATE === '1',
      pageScriptsOnly: env.GOODS_WEB_SCRIPTS_ONLY === '1',
      autoDiagnose: taskAgent,
      autoReadPage: taskAgent,
      autoRecover: taskAgent,
    };
  }
  selection(): AgentBackend | undefined {
    if (!this.enabled) return undefined;
    return { provider: providerOf(this.runtime.provider), cli: validateProfiles(this.runtime.cli) };
  }
  select(data: unknown) {
    if (
      !this.enabled ||
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      !Object.hasOwn(data, 'provider') ||
      Object.keys(data).some((k) => k !== 'provider' && k !== 'cli')
    )
      throw Error('请选择支持的 Agent 后端');
    const { provider, cli } = data as AgentBackend;
    const selection = {
      provider: providerOf(provider),
      cli: { ...this.runtime.cli, ...validateProfiles(cli) },
    };
    this.store.saveSetting(key, selection, '');
    // 采集与真实草稿共用同一个运行配置实例，下一次调用即可生效。
    Object.assign(this.runtime, selection);
  }
  async installations() {
    if (!this.enabled) throw Error('未开启本机 CLI');
    const results = await detectAgentClis();
    return results.map(({ provider, installed, version, error }) => ({
      provider,
      installed,
      version,
      error,
    }));
  }
}
