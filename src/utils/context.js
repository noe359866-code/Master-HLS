import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request context propagated implicitly through every async call chain
 * (providers -> extractors -> http). Lets us enforce a real deadline and
 * cancel in-flight fetches when a provider times out, without threading
 * a signal parameter through dozens of functions.
 */
const storage = new AsyncLocalStorage();

export function getRequestContext() {
  return storage.getStore() || null;
}

export function runWithRequestContext(context, fn) {
  return storage.run(context, fn);
}

export function remainingBudgetMs() {
  const ctx = getRequestContext();
  if (!ctx?.deadlineAt) return Number.POSITIVE_INFINITY;
  return Math.max(0, ctx.deadlineAt - Date.now());
}

/**
 * Run fn inside a fresh budget: an AbortSignal that fires after `ms`
 * plus a hard deadline that caps every nested fetch timeout.
 */
export async function withBudget(ms, fn) {
  const controller = new AbortController();
  const deadlineAt = Date.now() + ms;
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await runWithRequestContext({ signal: controller.signal, deadlineAt }, fn);
  } finally {
    clearTimeout(timer);
  }
}
