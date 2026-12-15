import { Worker } from 'node:worker_threads';
import { getRequestContext, remainingBudgetMs } from './context.js';

// A single worker is deliberately shared on the small Render instance. More
// challenges queue briefly; they never spin several million hashes on the HTTP
// event loop, and cannot create an unbounded number of worker threads.
const MAX_ACTIVE = 1;
const MAX_QUEUE = 12;
const DEFAULT_TIMEOUT_MS = 1800;
const queue = [];
let active = 0;

function pump() {
  while (active < MAX_ACTIVE && queue.length > 0) {
    const job = queue.shift();
    if (job.done) continue;
    active++;
    job.running = true;
    try {
      job.worker = new Worker(new URL('./pow-worker.js', import.meta.url), {
        workerData: { kind: job.kind, args: job.args },
      });
      job.worker.once('message', job.finish);
      job.worker.once('error', () => job.finish(null));
      job.worker.once('exit', () => job.finish(null));
    } catch {
      job.finish(null);
    }
  }
}

export function solveProofOfWork(kind, args, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const context = getRequestContext();
  const ms = Math.max(0, Math.min(timeoutMs, remainingBudgetMs()));
  if (ms <= 0 || context?.signal?.aborted || queue.length >= MAX_QUEUE) return Promise.resolve(null);
  // Never clone an unbounded player/challenge page into a worker.
  try {
    if (JSON.stringify(args).length > 4096) return Promise.resolve(null);
  } catch {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    const job = { kind, args, done: false, running: false, worker: null };
    const onAbort = () => job.finish(null);
    job.finish = (value) => {
      if (job.done) return;
      job.done = true;
      clearTimeout(timer);
      context?.signal?.removeEventListener('abort', onAbort);
      resolve(value);
      if (job.running) {
        // Wait for the previous CPU-bound worker to exit before starting the
        // next challenge (termination itself is asynchronous).
        Promise.resolve(job.worker?.terminate()).catch(() => {}).then(() => {
          active--;
          pump();
        });
      } else {
        const idx = queue.indexOf(job);
        if (idx >= 0) queue.splice(idx, 1);
        pump();
      }
    };
    const timer = setTimeout(onAbort, ms);
    context?.signal?.addEventListener('abort', onAbort, { once: true });
    queue.push(job);
    pump();
  });
}
