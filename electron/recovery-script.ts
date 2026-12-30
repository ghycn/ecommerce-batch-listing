import type { PageFacts } from './agent-service';
import type { RecoveryScript, Task } from '../src/types';
import { createHash } from 'node:crypto';

// 只有能由当前任务重新证明安全条件的动作才能复用。不得保存上一件商品的控件值或身份信息。
export function recoveryScript(t: Task, page?: PageFacts): RecoveryScript | undefined {
  const platform = t.platform ?? t.shopSnapshot?.platform;
  if (
    !platform ||
    !t.goodsId ||
    !t.error ||
    t.clearedAt ||
    t.autoRecoveryCount ||
    t.error.recovery === 'confirm_shop' ||
    t.error.recovery === 'restart_form'
  )
    return;
  let op: RecoveryScript['op'];
  if (t.saveAttemptedAt) {
    if (
      t.error.code !== 'save_uncertain' ||
      t.error.recovery !== 'readback' ||
      t.status !== 'uncertain' ||
      (platform === 'taobao' && t.webDraftOnly) ||
      ['pending-manual-check', 'list-found'].includes(t.goodsId)
    )
      return;
    op = 'readback';
  } else {
    if (
      platform !== 'pdd' ||
      t.executionMode ||
      !page?.available ||
      page.login ||
      page.errors?.length ||
      !page.fields?.length ||
      !['inspect_form', 'retry'].includes(t.error.recovery)
    )
      return;
    if (page.dialogs?.length) {
      const dialog = page.dialogs[0];
      if (
        page.dialogs.length !== 1 ||
        !['page_timeout', 'form_changed'].includes(t.error.code) ||
        !/通知|温馨提示|新功能|活动提醒|消息提醒/.test(dialog.title) ||
        !dialog.buttons.some((v) => /^(知道了|我知道了|关闭|稍后再说|暂不)$/.test(v))
      )
        return;
      op = 'dismiss_notice';
    } else if (t.error.code === 'upload_uncertain' && t.uploadSubmission?.goodsId === t.goodsId) {
      op = 'wait_uploads';
    } else if (t.error.code === 'page_timeout') {
      op = 'wait_form_ready';
    } else return;
  }
  const mode = t.webWarehouseOnly ? 'web-warehouse' : t.webDraftOnly ? 'web-draft' : 'desktop';
  const signature = [
    platform,
    mode,
    t.executionMode || 'form',
    t.error.code,
    t.error.recovery,
    t.checkpoint?.step || 'unknown',
    op,
  ];
  const id = createHash('sha256').update(JSON.stringify(signature)).digest('hex');
  return { id, op, match: signature.slice(1, -1).join(' · '), replayed: false };
}
