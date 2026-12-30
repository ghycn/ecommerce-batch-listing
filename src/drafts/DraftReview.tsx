import { useEffect, useState } from 'react';
import type {
  Product,
  WebDraftBatch,
  WebDraftIssue,
  WebDraftPlan,
  WebDraftReport,
  Task,
} from '../types';
import { autoCategory } from '../category-match';
import { draftElapsed } from '../task-progress';
import './draft-review.css';

type PlanState = { key: string; plan?: WebDraftPlan; error?: string };
// 只有资料版本或选店规则变化才查一次本地记录。Network 顺序不能改变当前按钮状态。
export function useDraftPlan(input: WebDraftBatch | undefined, reload: number) {
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<PlanState>();
  const key = input ? JSON.stringify([reload, retry, input]) : '';
  useEffect(() => {
    if (!key) {
      setState(undefined);
      return;
    }
    let active = true;
    const timer = setTimeout(async () => {
      try {
        if (!window.desktop.planWebDrafts) throw Error('服务暂未提供草稿预检，请刷新后重试');
        const plan = await window.desktop.planWebDrafts(JSON.parse(key)[2]);
        if (active) setState({ key, plan });
      } catch (e) {
        if (active) setState({ key, error: (e as Error).message });
      }
    }, 160);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key]);
  const current = state?.key === key ? state : undefined;
  return {
    pending: !!key && !current,
    error: current?.error,
    plan: current?.plan,
    retry: () => setRetry((v) => v + 1),
  };
}
type OpenIssue = (issue: WebDraftIssue) => void;
const issueLabel = {
  unselected: '选择此平台',
  session: '核对登录',
  blocked: '编辑资料',
  duplicate: '查看记录',
  verify: '核对原记录',
  resume: '继续原任务',
  paused: '重新选店',
};

export function DraftReview({
  plan,
  products,
  onIssue,
  busy,
  report,
  tasks,
}: {
  plan: WebDraftPlan;
  products: Product[];
  onIssue: OpenIssue;
  busy?: boolean;
  report?: WebDraftReport;
  tasks?: Task[];
}) {
  const skipped = plan.issues.length;
  const saved = tasks?.filter((t) => t.status === 'succeeded') || [];
  const verified = saved.filter((t) => t.goodsId || t.result?.goodsId).length;
  const attention =
    tasks?.filter((t) => ['uncertain', 'failed', 'awaiting_user'].includes(t.status)).length || 0;
  const automatic = products.filter(autoCategory).length;
  const summary = report
    ? '本批建任务 ' +
      plan.ready +
      ' 项 · 已保存 ' +
      saved.length +
      ' · 已核对编号 ' +
      verified +
      (attention ? ' · 待处理 ' + attention : '') +
      ' · 跳过 ' +
      skipped
    : '草稿预检 · ' +
      plan.total +
      ' 项中可执行 ' +
      plan.ready +
      ' 项' +
      (skipped ? ' · 跳过 ' + skipped + ' 项' : '');
  return (
    <section
      className={'draft-review' + (skipped ? ' needs-review' : '')}
      aria-label={report ? '上次批次结果' : '草稿预检'}
    >
      <div className="draft-review-head" role="status">
        <strong>{summary}</strong>
        {report ? (
          <span>
            {new Date(report.startedAt).toLocaleString('zh-CN', { hour12: false })} · 预检与登录{' '}
            {(report.preparedMs / 1000).toFixed(2)} 秒
          </span>
        ) : automatic ? (
          <span>{automatic} 件将按目标店铺匹配类目</span>
        ) : null}
      </div>
      {!!plan.defaults?.length && (
        <details className="draft-delivery" open={plan.defaults.length <= 3}>
          <summary>{plan.defaults.length} 项沿用本店已核验物流设置</summary>
          <ul>
            {plan.defaults.map((d) => (
              <li key={d.shopId + d.productId}>
                <div>
                  <b>
                    {d.shopName} · {d.code}
                  </b>
                  <span>{[d.origin, d.freight].filter(Boolean).join(' · ')}</span>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
      {skipped > 0 && (
        <ul>
          {plan.issues.map((issue) => {
            const product = products.find((p) => p.id === issue.productId);
            const canFix = issue.taskId || issue.kind === 'session' || product;
            return (
              <li key={issue.shopId + issue.productId}>
                <div>
                  <b>
                    {issue.shopName} · {product?.title || issue.code}
                  </b>
                  <span>{issue.reason}</span>
                </div>
                {canFix && (
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy}
                    onClick={() => onIssue(issue)}
                  >
                    {issueLabel[issue.kind]}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
export function DraftDetails({ task }: { task: Task }) {
  const [backupError, setBackupError] = useState('');
  if (!task.webDraftOnly) return null;
  const cleanup = task.draftCleanup;
  const downloadBackup = async () => {
    try {
      setBackupError('');
      const backup = await window.desktop.draftBackup!(task.id);
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = '千牛草稿-' + cleanup?.id + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) {
      setBackupError((e as Error).message);
    }
  };
  const timing = draftElapsed(task);
  const parts = [
    task.draftAssistance?.requests
      ? 'AI 等待 ' +
        (task.draftAssistance.waitMs / 1000).toFixed(2) +
        ' 秒' +
        (task.draftAssistance.limited ? '（已达上限）' : '')
      : '',
    timing.saveMs > 0 ? '保存 ' + (timing.saveMs / 1000).toFixed(2) + ' 秒' : '',
    timing.verifyMs > 0 ? '回查 ' + (timing.verifyMs / 1000).toFixed(2) + ' 秒' : '',
    (task.attempt || 0) > 1
      ? '共 ' + task.attempt + ' 次尝试，步骤合计 ' + (timing.stepsMs / 1000).toFixed(2) + ' 秒'
      : '',
  ].filter(Boolean);
  const p = task.productSnapshot;
  const route = task.categoryMatch;
  const label =
    route &&
    {
      history: '复用本店记录',
      exact: '按路径匹配',
      leaf: '按末级匹配',
      alias: '按同义词匹配',
      title: '按商品名匹配',
      agent: 'Agent 匹配',
    }[route.via];
  return (
    <div className="draft-details">
      {task.draftDefaults && (
        <span>
          沿用本店设置　
          {[task.draftDefaults.origin, task.draftDefaults.freight].filter(Boolean).join(' · ')}
        </span>
      )}
      {cleanup && (
        <span>
          原草稿 {cleanup.id} · {cleanup.name} ·{' '}
          {cleanup.state === 'removed'
            ? '已备份并腾位'
            : cleanup.state === 'backed_up'
              ? '已备份'
              : '清理结果待核对'}
          　
          <button className="text-button" type="button" onClick={downloadBackup}>
            下载资料备份
          </button>
        </span>
      )}
      {backupError && <span role="alert">{backupError}</span>}
      {route ? (
        <span>
          目标类目　{route.path}（{label}）
        </span>
      ) : p.transfer?.category ? (
        <span>来源类目　{p.transfer.category}</span>
      ) : null}
      {parts.length > 0 && <span>{parts.join(' · ')}</span>}
      {task.status === 'succeeded' && !task.goodsId && !task.result?.goodsId && (
        <span>平台已提示保存，草稿编号待核对</span>
      )}
    </div>
  );
}
