import { useEffect, useState } from 'react';
import { RefreshCw, Terminal } from 'lucide-react';
import { webDebug } from '../dev-mode';
import type { AgentConfigInput } from '../types';
import {
  cliProviders,
  defaultCliProfile,
  isCli,
  providerNames,
  type CliInstallation,
  type CliProfile,
} from '../agent-backends';

type Backend = Pick<AgentConfigInput, 'provider' | 'cli'>;
const choices = ['api', ...cliProviders] as const;

export function AgentBackendPicker({
  input,
  change,
}: {
  input: Backend;
  change: (patch: Backend) => void;
}) {
  const provider = input.provider ?? 'api';
  const cli = isCli(provider) ? provider : undefined;
  const profile = cli ? (input.cli?.[cli] ?? defaultCliProfile) : defaultCliProfile;
  const [list, setList] = useState<CliInstallation[]>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const detect = !!cli;
  useEffect(() => {
    if (!detect) return;
    let live = true;
    setChecking(true);
    setError('');
    window.desktop
      .agentClis()
      .then((rows) => {
        if (live) setList(rows);
      })
      .catch((e) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setChecking(false);
      });
    return () => {
      live = false;
    };
  }, [detect, tick]);
  const row = list?.find((item) => item.provider === cli);
  const update = (patch: Partial<CliProfile>) => {
    if (cli) change({ cli: { ...input.cli, [cli]: { ...profile, ...patch } } });
  };
  return (
    <section className="agent-backends">
      <h3>调用方式</h3>
      <div className="backend-options" role="radiogroup" aria-label="Agent 后端">
        {choices.map((id) => (
          <label key={id} className={provider === id ? 'chosen' : ''}>
            <input
              type="radio"
              name="agent-backend"
              aria-label={providerNames[id]}
              checked={provider === id}
              onChange={() => change({ provider: id })}
            />
            <strong>{providerNames[id]}</strong>
            <span>{id === 'api' ? 'HTTP 接口' : id}</span>
          </label>
        ))}
      </div>
      {cli && (
        <>
          <div className="cli-detection">
            <Terminal size={15} aria-hidden="true" />
            <span title={row?.path} role="status">
              {checking
                ? '正在检测安装…'
                : error ||
                  (row?.installed
                    ? '已检测到 ' + cli + (row.version ? ' ' + row.version : '')
                    : row?.error || '未找到 ' + cli + '，请先在终端安装并登录。')}
            </span>
            <button
              type="button"
              className="text-button"
              disabled={checking}
              onClick={() => setTick((t) => t + 1)}
            >
              <RefreshCw size={13} className={checking ? 'spin' : ''} />
              重新检测
            </button>
          </div>
          <div className="cli-settings">
            <label>
              CLI 模型
              <input
                aria-label="CLI 模型"
                value={profile.model}
                autoComplete="off"
                maxLength={120}
                onChange={(e) => update({ model: e.target.value })}
                placeholder="留空使用 CLI 默认模型"
              />
            </label>
            <label>
              推理强度
              <select
                aria-label="推理强度"
                value={profile.effort}
                onChange={(e) => update({ effort: e.target.value as CliProfile['effort'] })}
              >
                <option value="default">CLI 默认</option>
                <option value="low">低</option>
                <option value="medium">中</option>
                <option value="high">高</option>
                <option value="max">最高（{cli === 'codex' ? 'xhigh' : 'max'}）</option>
              </select>
            </label>
          </div>
          <small>
            复用本机 {providerNames[cli]} 登录。检测安装只检查版本。
            {webDebug
              ? '调用模型可能使用云端额度。'
              : '验证连接会发送一条测试请求，可能使用云端额度。'}
            推理强度取决于所选模型。
          </small>
        </>
      )}
    </section>
  );
}
