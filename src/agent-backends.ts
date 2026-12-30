export const cliProviders = ['codex', 'claude', 'agy'] as const;
export type CliProvider = (typeof cliProviders)[number];
export type AgentProvider = 'api' | CliProvider;
export type CliEffort = 'default' | 'low' | 'medium' | 'high' | 'max';
export type CliProfile = { model: string; effort: CliEffort };
export type CliProfiles = Partial<Record<CliProvider, CliProfile>>;
export type AgentBackend = { provider: AgentProvider; cli: CliProfiles };
export type CliInstallation = {
  provider: CliProvider;
  installed: boolean;
  version?: string;
  path?: string;
  error?: string;
};
export const providerNames: Record<AgentProvider, string> = {
  api: '兼容 API',
  codex: 'Codex',
  claude: 'Claude Code',
  agy: 'Antigravity',
};
export const defaultCliProfile: CliProfile = { model: '', effort: 'default' };
export function isCli(value: unknown): value is CliProvider {
  return typeof value === 'string' && cliProviders.some((id) => id === value);
}
export function agentModelLabel(config: {
  provider?: AgentProvider;
  cli?: CliProfiles;
  model: string;
}) {
  const key = config.provider;
  if (!isCli(key)) return config.model;
  return providerNames[key] + ' · ' + (config.cli?.[key]?.model || 'CLI 默认模型');
}
