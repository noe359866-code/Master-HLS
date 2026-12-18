import fs from 'node:fs';
import { chromium } from 'playwright-core';

/**
 * Browser-backed providers (Movy, FlyStream) launch a local Chromium. When the
 * executable is missing, the launch fails on every single call: those errors
 * mark each resolution as incomplete, the stream cache never warms up, and
 * every request pays the full provider budget again. Probe the exact fallback
 * chain each resolver uses at launch time so the orchestrator can skip a
 * provider whose launcher cannot work, and so /health can explain why.
 */

// Exactly the chain src/providers/movy.js resolves before chromium.launch().
function movyExecutable(env) {
  return env.MOVY_CHROMIUM_EXECUTABLE || env.CHROME_PATH
    || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined);
}

// Exactly the chain src/providers/flystream.js resolves before chromium.launch().
function flystreamExecutable(env) {
  return env.FLYSTREAM_CHROMIUM_EXECUTABLE || env.MOVY_CHROMIUM_EXECUTABLE || env.CHROME_PATH
    || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined);
}

function existsSafe(executable) {
  if (!executable) return false;
  try {
    return fs.existsSync(executable);
  } catch {
    return false;
  }
}

/**
 * `{ movy: { executable, available }, flyStream: { executable, available } }`.
 * On non-Linux hosts with no env override the resolvers hand `undefined` to
 * Playwright, which resolves its own default install path — probe that path so
 * the verdict matches what launch() would actually do.
 */
export function browserStatus(env = process.env) {
  const resolve = (executable) => {
    let resolved = executable;
    if (!resolved) {
      try {
        resolved = chromium.executablePath();
      } catch {
        resolved = null;
      }
    }
    return { executable: resolved || null, available: existsSafe(resolved) };
  };
  return {
    movy: resolve(movyExecutable(env)),
    flyStream: resolve(flystreamExecutable(env)),
  };
}

// Provider registry name → browserStatus() key.
export const BROWSER_PROVIDER_KEYS = Object.freeze({ Movy: 'movy', FlyStream: 'flyStream' });

export function isBrowserProvider(name) {
  return Object.hasOwn(BROWSER_PROVIDER_KEYS, name);
}
