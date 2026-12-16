import { AsyncLocalStorage } from 'node:async_hooks';

/** An abortable deadline propagated through providers, extractors and HTTP. */
const storage = new AsyncLocalStorage();

export function getRequestContext() {
  return storage.getStore() || null;
}

export function runWithRequestContext(context, fn) {
  return storage.run(context, fn);
}

export function remainingBudgetMs() {
  const ctx = getRequestContext();
  if (ctx?.signal?.aborted) return 0;
  if (ctx?.deadlineAt == null) return Number.POSITIVE_INFINITY;
  return Math.max(0, ctx.deadlineAt - Date.now());
}

export class BudgetExceededError extends Error {
  constructor() {
    super('Request budget exceeded');
    this.name = 'BudgetExceededError';
  }
}

/**
 * Nested budgets inherit the shortest deadline and abort with their parent.
 * By default the work handles cancellation itself (e.g. fetchText returns an
 * {ok: false} result). `enforce` also races an uncooperative promise so the
 * caller can return on time; in-flight HTTP/PoW is cancelled by the signal.
 */
export async function withBudget(ms, fn, { enforce = false } = {}) {
  const parent = getRequestContext();
  const controller = new AbortController();
  const deadlineAt = Math.min(Date.now() + Math.max(0, ms), parent?.deadlineAt ?? Infinity);
  const abort = () => controller.abort();
  if (parent?.signal?.aborted) abort();
  else parent?.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, Math.max(0, deadlineAt - Date.now()));
  const context = { signal: controller.signal, deadlineAt };
  let onAbort;
  try {
    if (!enforce) return await runWithRequestContext(context, fn);
    const expired = new Promise((_, reject) => {
      onAbort = () => reject(new BudgetExceededError());
      if (controller.signal.aborted) onAbort();
      else controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([runWithRequestContext(context, fn), expired]);
  } finally {
    clearTimeout(timer);
    parent?.signal?.removeEventListener('abort', abort);
    if (onAbort) controller.signal.removeEventListener('abort', onAbort);
  }
}
