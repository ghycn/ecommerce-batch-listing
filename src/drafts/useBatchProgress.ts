import { useEffect, useMemo, useRef, useState } from 'react';
import type { Workspace } from '../types';
import { batchProgress, taskIsActive } from '../task-progress';
import { webDrafts } from '../dev-mode';

const progressStorage = 'goods-execution-progress-v1';
function savedProgressIds(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(progressStorage) || '[]');
    return Array.isArray(ids) && ids.length <= 200 && ids.every((id) => typeof id === 'string')
      ? [...new Set(ids)]
      : [];
  } catch {
    return [];
  }
}

export function useBatchProgress(data: Workspace, loading: boolean, onOpen: () => void) {
  const [progressIds, setProgressIds] = useState(savedProgressIds);
  const [progressOpen, setProgressOpen] = useState(false);

  const restored = useRef(false);
  const waitingSince = useRef<string | null>(null);
  const active = useMemo(
    () => data.tasks.filter((t) => !t.clearedAt && taskIsActive(t)),
    [data.tasks],
  );
  const preparing = !!data.webDraftActive && !active.length && !data.webDraftSyncError;
  const running = preparing || !!data.webDraftSyncError || !!active.length;
  const runningShopIds = new Set(active.map((t) => t.shopId));
  const canLaunchAnotherShop =
    !running ||
    (!webDrafts &&
      data.shops.some((s) => Boolean(s.browserProfile?.profileId) && !runningShopIds.has(s.id)));
  const progress = useMemo(() => batchProgress(data.tasks, progressIds), [data.tasks, progressIds]);
  const openProgress = (ids: string[], mergeRunning = false) => {
    const nextIds =
      mergeRunning && running
        ? [
            ...new Set([
              ...progressIds.filter((id) =>
                data.tasks.some((t) => t.id === id && (taskIsActive(t) || t.status === 'prepared')),
              ),
              ...ids,
            ]),
          ]
        : ids;
    setProgressIds(nextIds);
    setProgressOpen(true);
    onOpen();
    try {
      localStorage.setItem(progressStorage, JSON.stringify(nextIds));
    } catch {
      /* In-memory progress remains available. */
    }
  };

  // 浏览器可能在核对店铺时刷新，此时尚无任务 ID。服务端建好本批后再打开，绝不补发启动。
  useEffect(() => {
    if (loading || restored.current || data.webDraftSyncError) return;
    const report = data.webDraftReport;
    if (preparing) {
      waitingSince.current ??= report?.startedAt ?? '';
      return;
    }
    restored.current = true;
    if (progress.active) {
      setProgressOpen(true);
      return;
    }
    if (!webDrafts) return;
    const liveIds = active.map((task) => task.id);
    const reportIsNew = waitingSince.current !== null && report?.startedAt !== waitingSince.current;
    const group = report?.taskIds ?? [];
    if (group.length && (reportIsNew || liveIds.some((id) => group.includes(id))))
      openProgress(group);
    else if (liveIds.length) openProgress(liveIds);
  }, [
    loading,
    preparing,
    data.webDraftSyncError,
    active,
    data.webDraftReport,
    progress.active,
    openProgress,
  ]);
  return {
    progress,
    progressIds,
    openProgress,
    progressOpen,
    setProgressOpen,
    canLaunchAnotherShop,
    running,
    preparing,
  };
}
