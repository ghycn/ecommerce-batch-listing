import { useState } from 'react';
import { Modal } from '../ui/Modal';
import type { Task, Workspace } from '../types';
import { taskStatusLabel } from '../task-progress';
import { DraftDetails } from './DraftReview';

export function ArchivedRecord({
  task,
  disabled,
  onClose,
  onRestore,
}: {
  task: Task;
  disabled: boolean;
  onClose: () => void;
  onRestore: (data: Workspace) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const restore = async () => {
    if (disabled || busy) return;
    setBusy(true);
    try {
      const data = await window.desktop.restoreTaskRecords([task.id]);
      if (!data.tasks.some((row) => row.id === task.id && !row.clearedAt))
        throw Error('原记录尚未恢复，请刷新后重试');
      onRestore(data);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const number = task.result?.goodsId || task.goodsId;
  return (
    <Modal
      title="已清理的原任务"
      subtitle={task.shopName + ' · ' + taskStatusLabel(task)}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">仅恢复本机记录，不会重新建稿。</span>
          <button
            className="button primary"
            disabled={busy || disabled}
            onClick={() => void restore()}
          >
            {busy ? '正在恢复…' : '恢复这条记录并查看'}
          </button>
        </>
      }
    >
      <div className="modal-body">
        <h3>{task.title || task.code}</h3>
        <p>
          商品编码 {task.code}
          {number && ' · 后台编号 ' + number}
        </p>
        <p>创建于 {new Date(task.time).toLocaleString('zh-CN')}</p>
        {task.error?.message && <p>{task.error.message}</p>}
        <DraftDetails task={task} />
        {error && (
          <div className="error-message" role="alert">
            {error}
          </div>
        )}
      </div>
    </Modal>
  );
}
