import { parentPort, workerData } from 'node:worker_threads';
import { solveAltchaChallenge, solveAnubisChallenge, solvePow } from './crypto.js';

let result = null;
try {
  const { kind, args } = workerData;
  if (kind === 'anubis') result = solveAnubisChallenge(...args);
  if (kind === 'embed69') result = solvePow(...args)?.toString('base64') || null;
  if (kind === 'altcha') result = solveAltchaChallenge(...args);
} catch {
  result = null;
}
parentPort.postMessage(result);
