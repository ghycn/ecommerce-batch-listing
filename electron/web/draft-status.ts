import type { Store } from '../store';
import type { Task, WebDraftReport, WebDraftStatus } from '../../src/types';

export const lastReport = 'web-draft-report-v1';
export const roomPolicy = 'web-taobao-auto-room-v1';

function publicTask(task: Task): Task {
  const {
    formUrl,
    evidence,
    apiDraft,
    shopSnapshot,
    uploadManifest,
    uploadSubmission,
    skuImageManifest,
    ...visible
  } = task;
  return visible;
}

export function readDraftStatus(
  store: Store,
  control: Pick<WebDraftStatus, 'taskIds' | 'active' | 'fatal' | 'draftOnly'>,
  input: unknown = null,
): WebDraftStatus {
  const query = input as { cursor: string; reportAt?: string } | null;
  if (
    query !== null &&
    (!query ||
      Object.keys(query).some((k) => k !== 'cursor' && k !== 'reportAt') ||
      typeof query.cursor !== 'string' ||
      !/^[a-f0-9-]{36}\.\d{1,16}$/.test(query.cursor) ||
      (query.reportAt !== undefined &&
        (typeof query.reportAt !== 'string' || query.reportAt.length > 40)))
  )
    throw Error('无效的进度查询，请刷新网页');
  const { cursor, incremental, tasks } = store.readTasksSince(query?.cursor);
  const report = store.setting<WebDraftReport>(lastReport)?.value;
  const keepReport = incremental && !!report && query?.reportAt === report.startedAt;
  return {
    ...control,
    cursor,
    incremental,
    tasks: tasks
      .filter((t) => t.webDraftOnly || t.webWarehouseOnly)
      .sort((a, b) => b.time.localeCompare(a.time))
      .map(publicTask),
    ...(keepReport ? { keepReport: true } : { report }),
    autoMakeRoom: store.setting<boolean>(roomPolicy)?.value === true,
  };
}
