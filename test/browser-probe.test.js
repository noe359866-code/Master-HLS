import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import {
  PROVIDER_RESOLVERS,
  clearStreamCache,
  resolveAllStreams,
} from '../src/providers/index.js';
import { browserStatus, isBrowserProvider } from '../src/utils/browser.js';

const ENV_KEYS = ['MOVY_CHROMIUM_EXECUTABLE', 'FLYSTREAM_CHROMIUM_EXECUTABLE', 'CHROME_PATH'];

function saveEnv() {
  const saved = {};
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  return saved;
}

function restoreEnv(saved) {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
}

function tempExecutable(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanpelis-browser-'));
  const file = path.join(dir, 'chromium');
  fs.writeFileSync(file, '');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return file;
}

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function baseTestConfig(metadataBase) {
  const config = {
    ...getBaseConfig({
      NUVIO_BASE_URL: metadataBase,
      CINEMETA_BASE_URL: metadataBase,
    }),
    tmdbApiKey: '',
    verifyStreams: false,
    logRequests: false,
    providerTimeoutMs: 6000,
  };
  // Only VideoApp (mocked, HTTP-only) plus the two browser providers may run.
  for (const key of Object.keys(config)) {
    if (key.startsWith('enable')) {
      config[key] = key === 'enableVideoApp' || key === 'enableMovy' || key === 'enableFlyStream';
    }
  }
  return config;
}

test('browserStatus mirrors the resolvers Chromium fallback chain', (t) => {
  const missing = '/definitely/not/a/chromium-binary';
  assert.deepEqual(
    browserStatus({ MOVY_CHROMIUM_EXECUTABLE: missing, FLYSTREAM_CHROMIUM_EXECUTABLE: missing }),
    {
      movy: { executable: missing, available: false },
      flyStream: { executable: missing, available: false },
    },
    'an explicit but absent executable is reported as unavailable',
  );

  // CHROME_PATH is the shared fallback both resolvers consult.
  assert.equal(browserStatus({ CHROME_PATH: missing }).movy.executable, missing);
  assert.equal(browserStatus({ CHROME_PATH: missing }).flyStream.executable, missing);

  // FlyStream prefers its own env var; Movy ignores it.
  const real = tempExecutable(t);
  const status = browserStatus({ FLYSTREAM_CHROMIUM_EXECUTABLE: real, MOVY_CHROMIUM_EXECUTABLE: missing });
  assert.equal(status.flyStream.executable, real);
  assert.equal(status.flyStream.available, true);
  assert.equal(status.movy.executable, missing);
  assert.equal(status.movy.available, false);

  if (process.platform === 'linux') {
    const noEnv = browserStatus({});
    assert.equal(noEnv.movy.executable, '/usr/bin/chromium', 'linux falls back to the system path');
    assert.equal(noEnv.flyStream.executable, '/usr/bin/chromium');
  }

  assert.equal(isBrowserProvider('Movy'), true);
  assert.equal(isBrowserProvider('FlyStream'), true);
  assert.equal(isBrowserProvider('SevenMovies'), false);
});

test('a missing Chromium skips browser providers without poisoning the stream cache', async (t) => {
  clearStreamCache();
  const saved = saveEnv();
  const missing = '/definitely/not/a/chromium-binary';
  process.env.MOVY_CHROMIUM_EXECUTABLE = missing;
  process.env.FLYSTREAM_CHROMIUM_EXECUTABLE = missing;
  delete process.env.CHROME_PATH;
  t.after(() => {
    restoreEnv(saved);
    clearStreamCache();
  });

  const metadataServer = await listen((_req, res) => res.writeHead(404).end());
  t.after(() => { metadataServer.closeAllConnections(); metadataServer.close(); });
  const metadata = `http://127.0.0.1:${metadataServer.address().port}`;

  const videoApp = PROVIDER_RESOLVERS.find(([name]) => name === 'VideoApp');
  const movy = PROVIDER_RESOLVERS.find(([name]) => name === 'Movy');
  const flyStream = PROVIDER_RESOLVERS.find(([name]) => name === 'FlyStream');
  const original = [videoApp[2], movy[2], flyStream[2]];
  let movyCalls = 0;
  let flyStreamCalls = 0;
  videoApp[2] = async () => [{
    url: 'https://cdn.example.com/quick.mp4',
    format: 'mp4',
    provider: 'VideoApp',
    language: 'LAT',
    audioLanguages: ['LAT'],
    quality: '1080p',
  }];
  // If the skip ever regresses, these counters catch the launch attempt
  // before it can hit the network or a missing browser binary.
  movy[2] = async () => { movyCalls += 1; return []; };
  flyStream[2] = async () => { flyStreamCalls += 1; return []; };
  t.after(() => {
    videoApp[2] = original[0];
    movy[2] = original[1];
    flyStream[2] = original[2];
  });

  const config = baseTestConfig(metadata);
  const result = await resolveAllStreams(parseStremioId('movie', 'tmdb:550'), config);

  assert.deepEqual(
    result.diagnostics.browserDisabled,
    ['Movy', 'FlyStream'],
    'the report must name every provider skipped for a missing browser',
  );
  assert.equal(movyCalls, 0, 'a provider whose browser is absent must never be launched');
  assert.equal(flyStreamCalls, 0, 'a provider whose browser is absent must never be launched');
  assert.equal(result.diagnostics.providers.Movy, undefined);
  assert.equal(result.diagnostics.providers.FlyStream, undefined);
  assert.equal(result.streams.length, 1, 'the HTTP provider still answers');

  // The regression this probe exists for: before the fix, Movy's launch error
  // marked every resolution incomplete, the cache never warmed, and each
  // request re-resolved for 15-30 s until the client gave up.
  const again = await resolveAllStreams(parseStremioId('movie', 'tmdb:550'), config);
  assert.equal(again.diagnostics.cacheHit, true, 'skipped browser providers must not poison the cache');
  assert.equal(again.streams.length, 1);
  assert.equal(movyCalls, 0);
  assert.equal(flyStreamCalls, 0);
});

test('browser providers run when their Chromium executable exists', async (t) => {
  clearStreamCache();
  const saved = saveEnv();
  const real = tempExecutable(t);
  process.env.MOVY_CHROMIUM_EXECUTABLE = real;
  process.env.FLYSTREAM_CHROMIUM_EXECUTABLE = real;
  delete process.env.CHROME_PATH;
  t.after(() => {
    restoreEnv(saved);
    clearStreamCache();
  });

  const metadataServer = await listen((_req, res) => res.writeHead(404).end());
  t.after(() => { metadataServer.closeAllConnections(); metadataServer.close(); });
  const metadata = `http://127.0.0.1:${metadataServer.address().port}`;

  const videoApp = PROVIDER_RESOLVERS.find(([name]) => name === 'VideoApp');
  const movy = PROVIDER_RESOLVERS.find(([name]) => name === 'Movy');
  const flyStream = PROVIDER_RESOLVERS.find(([name]) => name === 'FlyStream');
  const original = [videoApp[2], movy[2], flyStream[2]];
  let movyCalls = 0;
  let flyStreamCalls = 0;
  videoApp[2] = async () => [{
    url: 'https://cdn.example.com/quick.mp4',
    format: 'mp4',
    provider: 'VideoApp',
    language: 'LAT',
    audioLanguages: ['LAT'],
    quality: '1080p',
  }];
  movy[2] = async () => { movyCalls += 1; return []; };
  flyStream[2] = async () => { flyStreamCalls += 1; return []; };
  t.after(() => {
    videoApp[2] = original[0];
    movy[2] = original[1];
    flyStream[2] = original[2];
  });

  const config = baseTestConfig(metadata);
  const result = await resolveAllStreams(parseStremioId('movie', 'tmdb:550'), config);

  assert.equal(result.diagnostics.browserDisabled, undefined, 'available browsers are not reported as disabled');
  assert.equal(movyCalls, 1, 'an available browser provider must run');
  assert.equal(flyStreamCalls, 1, 'an available browser provider must run');
  assert.equal(result.diagnostics.providers.Movy.found, 0);
  assert.equal(result.diagnostics.providers.FlyStream.found, 0);
  assert.equal(result.streams.length, 1);
});
