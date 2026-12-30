import type { Task, WebDraftStatus, Workspace } from '../types';
import { WebActionError } from './requests';

function mergeTasks(current: Task[], changed: Task[]) {
  if (!changed.length) return current;
  const remaining = new Map(changed.map((task) => [task.id, task]));
  const items = current.map((task) => {
    const next = remaining.get(task.id);
    if (!next) return task;
    remaining.delete(task.id);
    return (next.revision || 0) < (task.revision || 0) ? task : next;
  });
  // 已存在的任务创建时间不变。只有增加任务时才需要重新排序。
  if (remaining.size) items.push(...remaining.values());
  return remaining.size ? items.sort((a, b) => b.time.localeCompare(a.time)) : items;
}

export function mergeDraftStatus(workspace: Workspace, result: WebDraftStatus): Workspace {
  const tasks = result.incremental ? mergeTasks(workspace.tasks, result.tasks) : result.tasks;
  const report = result.incremental && result.keepReport ? workspace.webDraftReport : result.report;
  if (
    tasks === workspace.tasks &&
    report === workspace.webDraftReport &&
    !workspace.webDraftSyncError &&
    workspace.webDraftActive === result.active &&
    workspace.webDraftOnly === result.draftOnly &&
    workspace.autoMakeRoom === result.autoMakeRoom
  )
    return workspace;
  return {
    ...workspace,
    tasks,
    webDraftReport: report,
    autoMakeRoom: result.autoMakeRoom,
    webDraftOnly: result.draftOnly,
    webDraftActive: result.active,
    webDraftSyncError: undefined,
  };
}

// 进度查询可以重复。包括“已发出启动请求但响应丢失”在内的异常一律只补查状态。
export class DraftClient {
  private cursor?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private failures = 0;
  private recovering = false;
  private notify?: (ws: Workspace) => void;
  constructor(
    private post: (operation: string, payload?: unknown) => Promise<WebDraftStatus>,
    private read: () => Workspace,
    private commit: (ws: Workspace) => void,
    private interval = 1000,
  ) {}
  subscribe(listener: (ws: Workspace) => void) {
    this.notify = listener;
    if (this.read().webDraftActive || this.recovering) this.schedule();
    return () => {
      if (this.notify !== listener) return;
      this.notify = undefined;
      this.generation++;
      clearTimeout(this.timer);
    };
  }
  private schedule() {
    clearTimeout(this.timer);
    if (!this.notify) return;
    this.timer = setTimeout(
      async () => {
        const previous = this.read();
        try {
          const { workspace } = await this.request('status');
          if (workspace !== previous) this.notify?.(workspace);
        } catch {
          // request 已显示断线状态和安排下一次查询，不重新发送原动作。
        }
      },
      Math.min(5000, this.interval * 2 ** Math.min(3, this.failures)),
    );
  }
  async request(operation: string, data?: unknown) {
    const request = ++this.generation;
    clearTimeout(this.timer);
    const previous = this.read();
    const query =
      operation === 'status' && this.cursor
        ? { cursor: this.cursor, reportAt: previous.webDraftReport?.startedAt }
        : data;
    let fatal = false;
    try {
      const result = await this.post('draft-' + operation, query);
      if (result.fatal) {
        fatal = true;
        throw Error('发品任务记录写入失败，请先到商家后台核对');
      }
      if (request === this.generation) {
        const next = mergeDraftStatus(this.read(), result);
        this.commit(next);
        this.cursor = result.cursor;
        this.failures = 0;
        this.recovering = false;
        if (result.active) this.schedule();
      }
      return { workspace: this.read(), taskIds: result.taskIds };
    } catch (error) {
      if (request === this.generation) {
        const lostResponse = operation !== 'status' && !(error instanceof WebActionError);
        this.recovering =
          !fatal &&
          (this.recovering ||
            lostResponse ||
            !!previous.webDraftActive ||
            (operation === 'status' && !!this.cursor));
        if (fatal || this.recovering) {
          const current = this.read();
          const message = fatal
            ? '任务记录写入失败，已停止自动处理。请核对原草稿。'
            : '进度暂时无法同步，正在重新连接。请勿重复提交。';
          if (current.webDraftSyncError !== message) {
            const next = { ...current, webDraftSyncError: message };
            this.commit(next);
            this.notify?.(next);
          }
        }
        if (!fatal && (this.recovering || operation !== 'status')) {
          if (operation === 'status') this.failures++;
          this.schedule();
        }
      }
      throw error;
    }
  }
}
