import { AsyncLocalStorage } from 'node:async_hooks';

// 同一件网页草稿的类目、属性、字段定位及自动诊断共享等待时间，浏览器操作不扣减。
export const DRAFT_MODEL_WAIT_MS = 10000;
const current = new AsyncLocalStorage<DraftAssistance>();
export class DraftAssistance {
  private spent = 0;
  private requests = 0;
  private limited = false;
  constructor(
    private cancellation?: AbortSignal,
    private limit = DRAFT_MODEL_WAIT_MS,
  ) {}
  snapshot() {
    return { waitMs: Math.round(this.spent), requests: this.requests, limited: this.limited };
  }
  async run<T>(provided: AbortSignal, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.cancellation?.throwIfAborted();
    provided.throwIfAborted();
    const remaining = this.limit - this.spent;
    const error = () => Error('本件商品的 AI 等待已达上限，请检查未匹配项');
    if (this.limited || remaining < 1) {
      this.limited = true;
      throw error();
    }
    const local = new AbortController();
    const signal = AbortSignal.any(
      this.cancellation ? [this.cancellation, provided, local.signal] : [provided, local.signal],
    );
    const started = performance.now();
    this.requests++;
    const timeout = setTimeout(() => {
      this.limited = true;
      local.abort(error());
    }, Math.ceil(remaining));
    let cancel!: () => void;
    try {
      const aborted = new Promise<never>((_ok, reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
      });
      const output = await Promise.race([aborted, call(signal)]);
      signal.throwIfAborted();
      if (performance.now() - started > remaining) {
        this.limited = true;
        throw error();
      }
      return output;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      this.spent += performance.now() - started;
    }
  }
}
export function withAssistance<T>(budget: DraftAssistance | undefined, work: () => Promise<T>) {
  return budget ? current.run(budget, work) : work();
}
export function draftModelCall<T>(
  signal: AbortSignal,
  call: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const budget = current.getStore();
  return budget ? budget.run(signal, call) : call(signal);
}
