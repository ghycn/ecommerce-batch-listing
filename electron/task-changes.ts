import { randomUUID } from 'node:crypto';

// 只记最近变更过的任务编号。游标属于当前进程，重启或错过太多更新时回到完整快照。
export class TaskChanges {
  private readonly session = randomUUID();
  private readonly latest = new Map<string, number>();
  private version = 0;
  private discarded = 0;

  record(id: string) {
    this.latest.delete(id);
    this.latest.set(id, ++this.version);
    if (this.latest.size > 512) {
      const oldest = this.latest.entries().next().value!;
      this.discarded = oldest[1];
      this.latest.delete(oldest[0]);
    }
  }

  since(cursor?: string) {
    const current = this.session + '.' + this.version;
    const previous = cursor?.startsWith(this.session + '.')
      ? Number(cursor.slice(this.session.length + 1))
      : -1;
    if (!Number.isSafeInteger(previous) || previous < this.discarded || previous > this.version)
      return { cursor: current, ids: undefined };
    const ids: string[] = [];
    if (previous !== this.version) {
      for (const [id, revision] of this.latest) if (revision > previous) ids.push(id);
    }
    return { cursor: current, ids };
  }
}
