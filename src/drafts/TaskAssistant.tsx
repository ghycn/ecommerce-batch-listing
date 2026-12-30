import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Braces,
  ClipboardList,
  FolderOpen,
  RefreshCw,
  X,
} from 'lucide-react';
import type { Workspace } from '../types';
import { batchProgress, taskIsActive, taskStatusLabel } from '../task-progress';
import './task-assistant.css';

type Props = {
  data: Workspace;
  onClose: () => void;
  onOpen: (ids: string[]) => void;
  onRefresh: () => Promise<unknown>;
  onRecords: () => void;
  onAgent: () => void;
  onMaterials: () => void;
  disabled: boolean;
};

// 网页没有桌面助手的对话通道。这里只读本机任务，所有续办操作仍留在原进度弹窗。
export function TaskAssistant({
  data,
  onClose,
  onOpen,
  onRefresh,
  onRecords,
  onAgent,
  onMaterials,
  disabled,
}: Props) {
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const tasks = data.tasks.filter((t) => !t.clearedAt);
  const running = tasks.filter(taskIsActive);
  const pending = tasks.filter((t) => !taskIsActive(t) && t.status !== 'succeeded');
  const visible = [...running, ...pending].slice(0, 6);
  const report = data.webDraftReport;
  const last = report && batchProgress(tasks, report.taskIds);
  const active = !!data.webDraftActive || !!running.length;
  useEffect(() => {
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) onClose();
    };
    document.addEventListener('keydown', onEscape);
    return () => document.removeEventListener('keydown', onEscape);
  }, [onClose]);
  const update = async () => {
    setRefreshing(true);
    setError('');
    try {
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRefreshing(false);
    }
  };
  return (
    <aside aria-label="任务助手" className="copilot-drawer copilot-docked task-assistant">
      <header className="copilot-head">
        <div className="copilot-head-title">
          <div className="copilot-badge-icon">
            <Activity size={17} />
          </div>
          <div>
            <strong>任务助手</strong>
            <span>本机执行记录 · 只读查看</span>
          </div>
        </div>
        <div className="button-group">
          <button
            type="button"
            className="icon-button"
            aria-label="刷新任务状态"
            disabled={refreshing || active}
            onClick={() => void update()}
          >
            <RefreshCw size={15} className={refreshing ? 'spin' : ''} />
          </button>
          <button type="button" className="icon-button" aria-label="关闭任务助手" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
      </header>
      <div className="copilot-body">
        {(error || data.webDraftSyncError) && (
          <div role="alert" className="error-message">
            {error || data.webDraftSyncError}
          </div>
        )}
        <section className="assistant-summary">
          <strong role="status">
            {error || data.webDraftSyncError || disabled
              ? '正在等待本机状态'
              : running.length
                ? '正在处理 ' + running.length + ' 件商品'
                : active
                  ? '正在核对店铺或准备任务'
                  : '当前没有正在执行的商品任务'}
          </strong>
          <span>
            {pending.length ? '有 ' + pending.length + ' 条任务待处理' : '没有需要续办的任务'}
          </span>
          {last && report && (
            <div className="assistant-recent">
              <span>
                上一批 · {new Date(report.startedAt).toLocaleString('zh-CN', { hour12: false })}
              </span>
              <b>
                已保存 {last.completed} 件 · 跳过 {report.issues.length} 项
              </b>
              {last.tasks.length > 0 ? (
                <button
                  className="text-button"
                  onClick={() => onOpen(last.tasks.map((task) => task.id))}
                >
                  查看本批进度
                </button>
              ) : report.issues.length > 0 ? (
                <button className="text-button" onClick={onRecords}>
                  查看跳过原因
                </button>
              ) : null}
            </div>
          )}
        </section>
        {!!visible.length && (
          <section>
            <h3>正在执行与待处理</h3>
            {visible.map((task) => (
              <button key={task.id} className="assistant-task" onClick={() => onOpen([task.id])}>
                <span>
                  <b>{task.title || task.code}</b>
                  <small>
                    {task.shopName} · {taskStatusLabel(task)}
                    {task.runElapsedMs !== undefined
                      ? ' · ' + (task.runElapsedMs / 1000).toFixed(1) + ' 秒'
                      : ''}
                  </small>
                  {!!(task.error?.message || task.phase) && (
                    <small>{task.error?.message || task.phase}</small>
                  )}
                </span>
                <ArrowRight size={15} />
              </button>
            ))}
          </section>
        )}
        <section className="copilot-quick-list">
          <h3>常用操作</h3>
          <button className="copilot-quick-chip" onClick={onRecords}>
            <ClipboardList size={15} />
            查看执行记录
          </button>
          <button
            className="copilot-quick-chip"
            onClick={onMaterials}
            disabled={disabled || active || !!data.webDraftSyncError}
          >
            <FolderOpen size={15} />
            整理本地商品文件夹
          </button>
          <button className="copilot-quick-chip" onClick={onAgent}>
            <Braces size={15} />
            查看模型与脚本库
          </button>
        </section>
      </div>
    </aside>
  );
}
