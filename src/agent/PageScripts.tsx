import './page-scripts.css';
import { useEffect, useState } from 'react';
import { Braces, ChevronRight, LoaderCircle, RefreshCw, RotateCcw } from 'lucide-react';
import { AgentBackendPicker } from './AgentBackendPicker';
import { providerNames, type AgentBackend } from '../agent-backends';
import { Modal } from '../ui/Modal';
import { webDebug } from '../dev-mode';
import { sourceNames } from '../product-links';
import type { PageRuleInfo, PageScriptChange, PageScriptLibrary, PageScriptStep } from '../types';

const scopes = { link: '商品链接', shop: '店铺采集', fill: '商品填写', recovery: '异常恢复' };
const names = {
  title: '商品标题',
  outerId: '商家货号',
  main: '主图',
  detail: '详情图',
  sourceCategory: '来源类目',
  record: '商品详情',
  recovery: '原任务',
};
const operations = {
  dismiss_notice: '处理普通提示',
  wait_form_ready: '等待表单就绪',
  wait_uploads: '核对上传结果',
  readback: '核对原记录',
  readText: '读取文本',
  readRecord: '读取原记录',
  readImages: '读取图片组',
  fillOriginal: '填入任务原值',
};

function Steps({ steps }: { steps: PageScriptStep[] }) {
  return (
    <ol className="script-steps">
      {steps.map((step) => (
        <li key={step.field}>
          <span>
            {operations[step.op]} · {names[step.field]}
          </span>
          <code>{step.match}</code>
          {step.also?.map((pattern) => (
            <code key={pattern}>{pattern}</code>
          ))}
        </li>
      ))}
    </ol>
  );
}

export function PageScriptsDialog({
  onClose,
  onConfigure,
}: {
  onClose: () => void;
  onConfigure?: () => void;
}) {
  const [data, setData] = useState<PageScriptLibrary>();
  const [busy, setBusy] = useState(true);
  const [backend, setBackend] = useState<AgentBackend>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let alive = true;
    window.desktop
      .pageScripts()
      .then((v) => {
        if (alive) setData(v);
      })
      .catch((e) => {
        if (alive) setError(e.message);
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, []);
  async function saveBackend() {
    if (!window.desktop.selectWebAgent || !backend || busy) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const next = await window.desktop.selectWebAgent(backend);
      setData(next);
      setBackend(undefined);
      setNotice('已切换至 ' + providerNames[backend.provider] + '，下一次模型调用生效。');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function apply(rule?: PageRuleInfo, action?: PageScriptChange['action']) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const next =
        rule && action
          ? await window.desktop.updatePageScript({ id: rule.id, version: rule.version, action })
          : await window.desktop.pageScripts();
      setData(next);
      if (action === 'rollback')
        setNotice('已回滚并固定该版本。取消固定后，Agent 才能再次更新它。');
      else if (action === 'pin') setNotice('已固定当前版本。遇到无法处理的新页面时会保留原结果。');
      else if (action === 'disable') setNotice('已停用该扩展，内置脚本继续工作。');
      else if (action) setNotice('设置已生效。');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="扩展脚本"
      className="script-library"
      onClose={onClose}
      busy={busy}
      subtitle="先运行内置脚本，再复用本地扩展。只有缺失步骤才需要模型分析。"
      footer={
        <>
          <span className="footer-note">
            固定版本后仍会运行脚本，暂停自动更新。回滚后自动固定。
          </span>
          <div className="button-group">
            {!webDebug && onConfigure && (
              <button className="button" disabled={busy} onClick={onConfigure}>
                管理开关
              </button>
            )}
            <button className="button primary" disabled={busy} onClick={onClose}>
              完成
            </button>
          </div>
        </>
      }
    >
      <div className="modal-body">
        {data && (
          <>
            <div className="script-toolbar">
              <div className="script-modes">
                <span className={data.collect ? 'on' : ''}>
                  采集 {data.collect ? '已开' : '已关'}
                </span>
                <span className={data.locate ? 'on' : ''}>
                  自动定位 {data.locate ? '已开' : '已关'}
                </span>
                <span className={data.recovery ? 'on' : ''}>
                  恢复 {data.recovery ? '已开' : '已关'}
                </span>
                <span>
                  {!data.collect && !data.locate && !data.recovery
                    ? '仅内置脚本'
                    : data.localOnly
                      ? '仅本地脚本'
                      : '允许 Agent 更新'}
                </span>
              </div>
              <button className="text-button" disabled={busy} onClick={() => void apply()}>
                <RefreshCw size={13} /> 刷新
              </button>
            </div>
            <div className="script-stats" aria-label="本次运行的扩展脚本统计">
              <div>
                <span>本地复用</span>
                <strong>{data.stats.reused}</strong>
              </div>
              <div>
                <span>模型调用</span>
                <strong>{data.stats.modelCalls}</strong>
              </div>
              <div>
                <span>新增或更新</span>
                <strong>{data.stats.learned}</strong>
              </div>
              <div>
                <span>分析失败</span>
                <strong>{data.stats.errors}</strong>
              </div>
            </div>
            <p className="script-explanation">
              统计从本次启动算起。脚本只保存页面结构和操作步骤，不保存商品的具体值。
            </p>
            {data.draftLearning && (
              <section className="script-learning" aria-label="本店类目学习">
                <div className="script-explanation">
                  <strong>目标类目</strong>　
                  {data.draftLearning.categoryMatch && !data.localOnly
                    ? '可由 Agent 辅助选择'
                    : '本地匹配'}
                  {' · '}
                  <strong>属性映射</strong>　
                  {data.draftLearning.categoryMapping && !data.localOnly
                    ? '核验后复用'
                    : '仅用现有规则'}
                </div>
                <p className="script-explanation">
                  每件草稿的类目、属性、控件定位和自动恢复共用{' '}
                  {data.draftLearning.waitLimitMs / 1000}{' '}
                  秒模型等待时间。只有通过草稿回查的属性规则才能启用。
                </p>
                {data.draftLearning.shops.length > 0 && (
                  <details>
                    <summary>按店铺查看类目规则</summary>
                    {data.draftLearning.shops.map((v, i) => (
                      <p key={i} className="script-explanation">
                        {v.name} · {sourceNames[v.platform]}　已启用 {v.active} · 待核验{' '}
                        {v.candidate} · 已核验待启用 {v.verified}
                      </p>
                    ))}
                  </details>
                )}
              </section>
            )}
            {data.lastIssue && (
              <p className="script-note" role="status">
                上次页面适配提示 · {data.lastIssue}
              </p>
            )}
            {webDebug && data.webBackend && (
              <div className="agent-settings script-backend">
                <fieldset disabled={busy}>
                  <AgentBackendPicker
                    input={backend ?? data.webBackend}
                    change={(patch) => {
                      setBackend((prev) => ({ ...(prev ?? data.webBackend!), ...patch }));
                      setNotice('');
                      setError('');
                    }}
                  />
                  <div className="script-backend-save">
                    <span>生效中 · {providerNames[data.webBackend.provider]}</span>
                    <button
                      className="button"
                      type="button"
                      disabled={busy || !backend}
                      onClick={() => void saveBackend()}
                    >
                      保存调用方式
                    </button>
                  </div>
                </fieldset>
              </div>
            )}
            {webDebug && (
              <details className="script-web-help">
                <summary>网页模式如何开启</summary>
                <p>
                  用 <code>pnpm dev:web:drafts:ai</code>{' '}
                  启动真实草稿模式，开启采集、千牛与京麦字段定位、类目匹配和受限恢复。
                  首次未配置模型时默认使用
                  Codex，模型调用可能消耗账号额度。重启后会保留已选后端和已验证的脚本。
                </p>
                <p>
                  在服务端设置 GOODS_WEB_COLLECT_AGENT=1 开启采集扩展。另设 GOODS_WEB_CLI=1
                  并重启后，可在这里选择本机 CLI。兼容 API 的地址、模型和密钥仅在服务端通过
                  GOODS_WEB_AGENT_URL、GOODS_WEB_AGENT_MODEL 和 GOODS_WEB_AGENT_KEY 配置。
                  网页使用独立资料库。
                </p>
              </details>
            )}
          </>
        )}
        {busy && (
          <p className="script-note" role="status">
            <LoaderCircle className="spin" size={15} />
            正在读取脚本库…
          </p>
        )}
        {error && (
          <div className="error-message" role="alert">
            {error}{' '}
            <button className="text-button" disabled={busy} onClick={() => void apply()}>
              重新读取
            </button>
          </div>
        )}
        {notice && (
          <p className="script-note" role="status">
            {notice}
          </p>
        )}
        {data && !data.rules.length && (
          <div className="script-empty">
            <Braces size={29} aria-hidden="true" />
            <h3>还没有扩展脚本</h3>
            <p>
              启用后，当内置脚本找不到字段时，Agent
              会尝试定位。核验成功的步骤会出现在这里，下一次可直接复用。
            </p>
          </div>
        )}
        <div className="script-list">
          {data?.rules.map((rule) => {
            const running =
              rule.scope === 'recovery'
                ? data.recovery
                : rule.scope === 'fill'
                  ? data.locate
                  : data.collect;
            return (
              <article key={rule.id} className="script-entry">
                <div className="script-row">
                  <div>
                    <div className="script-title">
                      <strong>
                        {sourceNames[rule.platform]} · {scopes[rule.scope]}
                      </strong>
                      <span>v{rule.version}</span>
                      <span className={running && !rule.disabled ? 'on' : ''}>
                        {rule.disabled
                          ? '已停用'
                          : rule.status === 'invalid'
                            ? '待重新验证'
                            : !running
                              ? '总开关已关'
                              : rule.pinned
                                ? '版本固定'
                                : '运行中'}
                      </span>
                    </div>
                    <p>
                      {rule.host} · 已复用 {rule.hits} 次
                    </p>
                  </div>
                  <div className="button-group">
                    <button
                      className="text-button"
                      disabled={busy}
                      onClick={() => void apply(rule, rule.disabled ? 'enable' : 'disable')}
                    >
                      {rule.disabled ? '启用' : '停用'}
                    </button>
                    <button
                      className="text-button"
                      disabled={busy}
                      onClick={() => void apply(rule, rule.pinned ? 'unpin' : 'pin')}
                    >
                      {rule.pinned ? '取消固定' : '固定版本'}
                    </button>
                    {rule.history[0] && (
                      <button
                        className="text-button"
                        disabled={busy}
                        onClick={() => void apply(rule, 'rollback')}
                      >
                        <RotateCcw size={13} />
                        回滚至 v{rule.history[0].version}
                      </button>
                    )}
                  </div>
                </div>
                <details>
                  <summary>
                    <ChevronRight size={14} />
                    查看脚本 <span>{rule.steps.map((s) => names[s.field]).join('、')}</span>
                  </summary>
                  <Steps steps={rule.steps} />
                  {rule.history.map((v) => (
                    <details key={v.version}>
                      <summary>
                        <ChevronRight size={14} />
                        历史版本 v{v.version}
                      </summary>
                      <Steps steps={v.steps} />
                    </details>
                  ))}
                </details>
              </article>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
