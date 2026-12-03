/**
 * Run an async worker over items with bounded concurrency, preserving order.
 * A rejecting worker does not cancel the rest: its slot becomes { rejected }.
 */
export async function mapLimit(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  const results = new Array(list.length);
  let index = 0;

  async function next() {
    while (index < list.length) {
      const i = index++;
      try {
        results[i] = { status: 'fulfilled', value: await worker(list[i], i) };
      } catch (err) {
        results[i] = { status: 'rejected', reason: err };
      }
    }
  }

  const workers = Array.from({ length: Math.max(1, Math.min(limit, list.length)) }, () => next());
  await Promise.all(workers);
  return results;
}

/** Flatten only fulfilled mapLimit results (assumes worker returns arrays). */
export function fulfilledValues(settled) {
  const out = [];
  for (const r of settled) {
    if (r?.status === 'fulfilled' && Array.isArray(r.value)) out.push(...r.value);
  }
  return out;
}
