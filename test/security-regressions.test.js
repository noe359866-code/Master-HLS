import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import { resolveMediaMetadata } from '../src/tmdb.js';
import { allowlistCandidate, clearStreamCache, resolveAllStreams } from '../src/providers/index.js';
import { buildMediaHostRules, resetMediaHosts } from '../src/utils/allowlist.js';
import { BudgetExceededError, getRequestContext, withBudget } from '../src/utils/context.js';
import { isBlockedIp, assertOutboundUrl } from '../src/utils/outbound.js';
import { solveAltchaChallengeAsync, solveAnubisChallengeAsync } from '../src/utils/crypto.js';
import { clearVerifyCache, verifyCandidateStream } from '../src/utils/stream.js';
import { registerFixtureHosts } from './helpers/hosts.js';

async function listen(t, handler, host = '127.0.0.1') {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, host, resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

function movieMasterOnly(base, overrides = {}) {
  const config = {
    ...getBaseConfig({ NUVIO_BASE_URL: base, CINEMETA_BASE_URL: base }),
    movieMasterDemoUrl: base,
    movieMasterApiUrl: base,
    movieMasterMinIntervalMs: 1000,
    movieMasterMaxServerLookups: 4,
    verifyStreams: false,
    logRequests: false,
    ...overrides,
  };
  for (const key of Object.keys(config)) {
    if (key.startsWith('enable')) config[key] = key === 'enableMovieMaster';
  }
  return config;
}

function serveMovieMaster(req, res, base, { servers = [{ id: 'one', lang: 'LAT' }], video = {} } = {}) {
  const url = new URL(req.url, base);
  if (url.pathname.startsWith('/e/')) {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<script>window.PM_UI="security-fixture"</script>');
    return true;
  }
  if (url.pathname === '/servers') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ servers }));
    return true;
  }
  if (url.pathname === '/video') {
    const payload = typeof video === 'function' ? video(url.searchParams.get('embed')) : video;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
    return true;
  }
  return false;
}

test('nested budgets inherit the deadline and can race an uncooperative task', async () => {
  let childSignal;
  const started = Date.now();
  await assert.rejects(
    withBudget(120, () => withBudget(900, () => {
      childSignal = getRequestContext().signal;
      return new Promise(() => {}); // deliberately ignores the signal
    }, { enforce: true }), { enforce: true }),
    BudgetExceededError,
  );
  assert.equal(childSignal.aborted, true);
  assert.ok(Date.now() - started < 450);
});

test('Anubis proof-of-work is cancelled without blocking the HTTP event loop', async () => {
  const started = Date.now();
  const solving = withBudget(240, () => solveAnubisChallengeAsync('very-hard-fixture', 7));
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.ok(Date.now() - started < 200, 'the timer must run while the worker hashes');
  assert.equal(await solving, null);
  assert.ok(Date.now() - started < 700, 'cancellation must stop the worker promptly');
});

test('VOE Altcha and Anubis worker paths still produce valid solutions', async () => {
  const salt = 'fixture-salt-';
  const challenge = createHash('sha256').update(`${salt}2`).digest('hex');
  const encoded = await solveAltchaChallengeAsync({ algorithm: 'SHA-256', salt, challenge, maxnumber: 10, signature: 'test-sig' });
  assert.equal(JSON.parse(Buffer.from(encoded, 'base64').toString()).number, 2);
  const result = await solveAnubisChallengeAsync('fixture-seed', 1);
  assert.ok(result?.hash.startsWith('0'));
});

test('outbound URLs reject private IPs and redirect hops before a connection', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '100.100.100.200', '::1', '::ffff:127.0.0.1']) {
    assert.equal(isBlockedIp(address), true);
    const host = address.includes(':') ? `[${address}]` : address;
    assert.throws(() => assertOutboundUrl(`http://${host}/`, { allowPrivate: false }), /Blocked private outbound address/);
  }
  assert.equal(isBlockedIp('8.8.8.8'), false);
  assert.equal(isBlockedIp('2606:4700::1111'), false);
  assert.throws(() => assertOutboundUrl('http://localhost/private', { allowPrivate: false }));

  // node --test permits local fixtures, so run this one isolated child without
  // the fixture exception and stub fetch to see if a private hop was contacted.
  const script = `
    import { fetchText } from './src/utils/http.js';
    const requested = [];
    globalThis.fetch = async (url) => {
      requested.push(url);
      return new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/latest/meta-data/' } });
    };
    const result = await fetchText('https://public.example/start', { retries: 0 });
    console.log(JSON.stringify({ requested, result }));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 3000,
    env: { ...process.env, NODE_TEST_CONTEXT: '', ALLOW_PRIVATE_NETWORK: '' },
  });
  assert.equal(child.status, 0, child.stderr);
  const { requested, result } = JSON.parse(child.stdout.trim());
  assert.deepEqual(requested, ['https://public.example/start']);
  assert.match(result.error, /private outbound address/i);
});

test('strict media allowlist requires video role, not just a catalog/player host', () => {
  const rules = buildMediaHostRules({ mediaHostAllowlist: 'catalog-only.fixture.test:catalog|player' });
  const candidate = { url: 'https://catalog-only.fixture.test/movie.mp4' };
  assert.equal(allowlistCandidate(candidate, { rules, strictHosts: true }).ok, false);
  assert.equal(allowlistCandidate(candidate, { rules, strictHosts: false }).ok, true);
});

test('strict verification checks every redirect before fetching the target host', async (t) => {
  resetMediaHosts();
  t.after(registerFixtureHosts);
  clearVerifyCache();
  clearStreamCache();
  let finalHits = 0;
  let originHits = 0;
  let base = '';
  base = await listen(t, (req, res) => {
    const url = new URL(req.url, base || 'http://fixture.test');
    if (url.pathname === '/e/movie/770') originHits++;
    if (serveMovieMaster(req, res, base || 'http://fixture.test', {
      video: () => ({ url: `${base}/redirect.mp4`, type: 'video/mp4' }),
    })) return;
    if (url.pathname === '/redirect.mp4') {
      res.writeHead(302, { Location: `http://localhost:${new URL(base).port}/final.mp4` }).end();
    } else if (url.pathname === '/final.mp4') {
      finalHits++;
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '24000' }).end();
    } else res.writeHead(404).end();
  }, '::');
  const target = parseStremioId('movie', 'tmdb:770');
  const restricted = movieMasterOnly(base, {
    verifyStreams: true,
    strictMediaHostAllowlist: true,
    mediaHostAllowlist: '127.0.0.1:catalog|player|api|video,localhost:catalog|player',
  });
  const blocked = await resolveAllStreams(target, restricted);
  assert.equal(blocked.diagnostics.providers.MovieMaster.found, 1);
  assert.deepEqual(blocked.streams, []);
  assert.equal(finalHits, 0, 'must not contact a redirect target with only a player role');

  const permitted = await resolveAllStreams(target, { ...restricted, mediaHostAllowlist: '127.0.0.1:catalog|player|api|video,localhost:video' });
  assert.equal(permitted.streams.length, 1);
  assert.match(permitted.streams[0].url, /\/final\.mp4$/);
  assert.equal(finalHits, 1);
  assert.equal(originHits, 2);
});

test('verification cache is separated by authorization headers, not only URL', async (t) => {
  clearVerifyCache();
  let hits = 0;
  const base = await listen(t, (req, res) => {
    hits++;
    if (req.headers.authorization === 'Bearer user-A') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '24000' }).end();
    } else res.writeHead(403).end();
  });
  const a = { url: `${base}/film.mp4`, headers: { Authorization: 'Bearer user-A' } };
  const b = { url: a.url, headers: { Authorization: 'Bearer user-B' } };
  assert.equal((await verifyCandidateStream(a))?.verified, true);
  assert.equal(await verifyCandidateStream(b), null);
  assert.ok(hits >= 2);
});

test('verification propagates only an explicit boolean private-fixture permission', async (t) => {
  clearVerifyCache();
  let hits = 0;
  const base = await listen(t, (req, res) => {
    hits += 1;
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '24000' }).end();
  });
  const candidate = { url: `${base}/private-fixture.mp4`, format: 'mp4' };
  assert.equal(await verifyCandidateStream(candidate, 1000, { allowPrivate: false }), null);
  assert.equal(hits, 0);
  assert.equal(await verifyCandidateStream(candidate, 1000, { allowPrivate: 'true' }), null);
  assert.equal(hits, 0);
  clearVerifyCache();
  assert.equal((await verifyCandidateStream(candidate, 1000, { allowPrivate: true }))?.verified, true);
  assert.equal(hits, 1);
});

test('verification cache isolates private-network mode even for the same public URL', async (t) => {
  clearVerifyCache();
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  let hits = 0;
  globalThis.fetch = async () => {
    hits += 1;
    return new Response(null, { status: 200, headers: { 'Content-Type': 'video/mp4', 'Content-Length': '24000' } });
  };
  const candidate = { url: 'https://cdn.example/cache-policy.mp4', format: 'mp4' };
  assert.equal((await verifyCandidateStream(candidate, 1000, { allowPrivate: true, cachePolicy: 'fixture' }))?.verified, true);
  assert.equal((await verifyCandidateStream(candidate, 1000, { allowPrivate: false, cachePolicy: 'fixture' }))?.verified, true);
  assert.equal(hits, 2, 'a private-mode verification must not satisfy a restrictive lookup');
  assert.equal((await verifyCandidateStream(candidate, 1000, { allowPrivate: false, cachePolicy: 'fixture' }))?.verified, true);
  assert.equal(hits, 2, 'each isolated policy retains its own reusable entry');
});

test('verification cache separates explicit authorization policies and does not share unscoped callbacks', async (t) => {
  clearVerifyCache();
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  let hits = 0;
  globalThis.fetch = async () => {
    hits += 1;
    return new Response(null, { status: 200, headers: { 'Content-Type': 'video/mp4', 'Content-Length': '24000' } });
  };
  const candidate = { url: 'https://cdn.example/authorized-policy.mp4', format: 'mp4' };
  const allowA = () => true;
  const allowB = () => true;
  assert.equal((await verifyCandidateStream(candidate, 1000, { allowUrl: allowA, cachePolicy: 'tenant-A' }))?.verified, true);
  assert.equal((await verifyCandidateStream(candidate, 1000, { allowUrl: allowB, cachePolicy: 'tenant-B' }))?.verified, true);
  assert.equal(hits, 2, 'one authorization context must not reuse another context’s facts');
  assert.equal((await verifyCandidateStream(candidate, 1000, { allowUrl: allowA, cachePolicy: 'tenant-A' }))?.verified, true);
  assert.equal(hits, 2);

  clearVerifyCache();
  assert.equal((await verifyCandidateStream(candidate, 1000, { allowUrl: allowA }))?.verified, true);
  assert.equal((await verifyCandidateStream(candidate, 1000, { allowUrl: allowB }))?.verified, true);
  assert.equal(hits, 4, 'an unlabelled callback is not safe as a shared cache namespace');
});

test('verification blocks an expired final redirect before contact and never caches it as healthy', async (t) => {
  clearVerifyCache();
  const now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  let startHits = 0;
  let finalHits = 0;
  let base = '';
  base = await listen(t, (req, res) => {
    if (req.url.startsWith('/start.mp4')) {
      startHits += 1;
      const expired = Math.floor(now / 1000) - 1;
      res.writeHead(302, { Location: `${base}/final.mp4?expires=${expired}` }).end();
      return;
    }
    finalHits += 1;
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '24000' }).end();
  });
  const candidate = {
    url: `${base}/start.mp4?expires=${Math.floor(now / 1000) + 3600}`,
    format: 'mp4',
  };
  assert.equal(await verifyCandidateStream(candidate, 5500, { allowPrivate: true }), null);
  assert.equal(await verifyCandidateStream(candidate, 5500, { allowPrivate: true }), null);
  assert.equal(finalHits, 0, 'the expired redirect target must not be contacted');
  assert.equal(startHits, 2, 'no healthy verification may be reused for the expired final URL');
});

test('internal metadata cache isolates optional TMDB keys and API origins', async (t) => {
  const hits = [];
  const serve = (origin) => (req, res) => {
    const url = new URL(req.url, 'http://test');
    hits.push(`${origin}:${url.searchParams.get('api_key')}:${url.pathname}`);
    const title = `${origin}-${url.searchParams.get('api_key')}`;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 881, title, release_date: '2020-01-01' }));
  };
  const a = await listen(t, serve('one'));
  const b = await listen(t, serve('two'));
  const target = parseStremioId('movie', 'tmdb:881');
  assert.equal((await resolveMediaMetadata(target, 'user-A', a)).title, 'one-user-A');
  assert.equal((await resolveMediaMetadata(target, 'user-B', a)).title, 'one-user-B');
  assert.equal((await resolveMediaMetadata(target, 'user-A', b)).title, 'two-user-A');
  const before = hits.length;
  assert.equal((await resolveMediaMetadata(target, 'user-A', a)).title, 'one-user-A');
  assert.equal(hits.length, before, 'same credentials and origin should reuse the metadata cache');
  assert.equal(hits.length, 3);
});

test('stream cache isolates the TMDB key and the provider origin', async (t) => {
  clearStreamCache();
  let firstHits = 0;
  let secondHits = 0;
  let firstBase = '';
  let secondBase = '';
  firstBase = await listen(t, (req, res) => {
    const url = new URL(req.url, firstBase || 'http://fixture.test');
    if (url.pathname === '/e/movie/882') firstHits++;
    if (serveMovieMaster(req, res, firstBase || 'http://fixture.test', {
      video: () => ({ url: `${firstBase}/first.mp4`, type: 'video/mp4' }),
    })) return;
    res.writeHead(404).end();
  });
  secondBase = await listen(t, (req, res) => {
    const url = new URL(req.url, secondBase || 'http://fixture.test');
    if (url.pathname === '/e/movie/882') secondHits++;
    if (serveMovieMaster(req, res, secondBase || 'http://fixture.test', {
      video: () => ({ url: `${secondBase}/second.mp4`, type: 'video/mp4' }),
    })) return;
    res.writeHead(404).end();
  });
  const previousFetch = globalThis.fetch;
  const tmdbKeys = [];
  globalThis.fetch = (url, options) => {
    if (!String(url).startsWith('https://api.themoviedb.org/')) return previousFetch(url, options);
    const key = new URL(url).searchParams.get('api_key');
    tmdbKeys.push(key);
    return Promise.resolve(new Response(JSON.stringify({ id: 882, title: `Title ${key}`, release_date: '2020-01-01' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }));
  };
  t.after(() => { globalThis.fetch = previousFetch; });
  const target = parseStremioId('movie', 'tmdb:882');
  const config = (base, key) => movieMasterOnly(base, {
    tmdbApiKey: key,
    nuvioBase: 'https://catalog.nuvio.tv',
    cinemetaBase: 'https://v3-cinemeta.strem.io',
  });
  const a = await resolveAllStreams(target, config(firstBase, 'user-A'));
  const b = await resolveAllStreams(target, config(firstBase, 'user-B'));
  const c = await resolveAllStreams(target, config(secondBase, 'user-A'));
  const cached = await resolveAllStreams(target, config(firstBase, 'user-A'));
  assert.equal(a.meta.title, 'Title user-A');
  assert.equal(b.meta.title, 'Title user-B');
  assert.match(c.streams[0].url, /second\.mp4/);
  assert.equal(cached.diagnostics.cacheHit, true);
  assert.equal(firstHits, 2);
  assert.equal(secondHits, 1);
  assert.deepEqual(tmdbKeys, ['user-A', 'user-B']);
});

test('signed HLS links are rechecked on a stream-cache hit; expired ones are never delivered', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  let providerHits = 0;
  let mediaHits = 0;
  let base = '';
  base = await listen(t, (req, res) => {
    const url = new URL(req.url, base || 'http://fixture.test');
    if (url.pathname === '/e/movie/883') providerHits++;
    if (serveMovieMaster(req, res, base || 'http://fixture.test', {
      video: () => ({ url: `${base}/signed.m3u8?token=short-lived`, type: 'application/vnd.apple.mpegurl' }),
    })) return;
    if (url.pathname === '/signed.m3u8') {
      mediaHits++;
      if (mediaHits > 1) res.writeHead(403).end();
      else res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
        .end('#EXTM3U\n#EXTINF:10,\nsegment.ts\n#EXT-X-ENDLIST\n');
    } else res.writeHead(404).end();
  });
  const config = movieMasterOnly(base, { verifyStreams: true });
  const target = parseStremioId('movie', 'tmdb:883');
  const initial = await resolveAllStreams(target, config);
  assert.equal(initial.streams.length, 1);
  assert.equal(initial.candidates[0].verified, true);
  const expired = await resolveAllStreams(target, config);
  assert.deepEqual(expired.streams, []);
  assert.equal(expired.diagnostics.cacheHit, false);
  assert.equal(providerHits, 2, 'should attempt to re-scrape when a signed URL dies');
  assert.equal(mediaHits, 2, 'the expired cached URL is not probed again during the same request');
});

test('a stream-cache miss does not reuse a still-cached positive verification of an expired URL', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  let alive = true;
  let mediaHits = 0;
  let base = '';
  base = await listen(t, (req, res) => {
    const url = new URL(req.url, base || 'http://fixture.test');
    if (serveMovieMaster(req, res, base || 'http://fixture.test', {
      video: () => ({ url: `${base}/signed.m3u8`, type: 'application/vnd.apple.mpegurl' }),
    })) return;
    if (url.pathname === '/signed.m3u8') {
      mediaHits++;
      if (alive) res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
        .end('#EXTM3U\n#EXTINF:10,\nsegment.ts\n');
      else res.writeHead(403).end();
    } else res.writeHead(404).end();
  });
  const config = movieMasterOnly(base, { verifyStreams: true });
  const target = parseStremioId('movie', 'tmdb:885');
  assert.equal((await resolveAllStreams(target, config)).streams.length, 1);
  alive = false;
  const differentConfig = { ...config, maxStreams: 1 }; // different stream-cache key
  const again = await resolveAllStreams(target, differentConfig);
  assert.equal(again.diagnostics.cacheHit, false);
  assert.equal(again.streams.length, 1, 'an allowlisted provider candidate remains visible after a failed probe');
  assert.match(again.streams[0].title, /⚠ No verificado/);
  assert.equal(again.candidates[0].verified, false);
  assert.equal(mediaHits, 2, 'verification must probe the link again on a cache miss');
});

test('stream cache separates the TMDB API origin used by an older personal key', async (t) => {
  clearStreamCache();
  const hits = { first: 0, second: 0, provider: 0 };
  const tmdb = (name) => (req, res) => {
    hits[name]++;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 886, title: `Title from ${name}`, release_date: '2020-01-01' }));
  };
  const first = await listen(t, tmdb('first'));
  const second = await listen(t, tmdb('second'));
  let providerBase = '';
  providerBase = await listen(t, (req, res) => {
    const url = new URL(req.url, providerBase || 'http://fixture.test');
    if (url.pathname === '/e/movie/886') hits.provider++;
    if (serveMovieMaster(req, res, providerBase || 'http://fixture.test', {
      video: () => ({ url: `${providerBase}/origin-fixture.mp4`, type: 'video/mp4' }),
    })) return;
    res.writeHead(404).end();
  });
  const target = parseStremioId('movie', 'tmdb:886');
  const config = movieMasterOnly(providerBase, { tmdbApiKey: 'legacy-key', tmdbApiBase: first });
  const a = await resolveAllStreams(target, config);
  const b = await resolveAllStreams(target, { ...config, tmdbApiBase: second });
  assert.equal(a.meta.title, 'Title from first');
  assert.equal(b.meta.title, 'Title from second');
  assert.equal(b.diagnostics.cacheHit, false);
  assert.equal((await resolveAllStreams(target, config)).diagnostics.cacheHit, true);
  assert.deepEqual(hits, { first: 1, second: 1, provider: 2 });
});

test('rechecking a cache hit keeps healthy streams and evicts an expired sibling', async (t) => {
  clearStreamCache();
  clearVerifyCache();
  let providerHits = 0;
  let dead = false;
  let base = '';
  base = await listen(t, (req, res) => {
    const url = new URL(req.url, base || 'http://fixture.test');
    if (url.pathname === '/e/movie/887') providerHits++;
    if (serveMovieMaster(req, res, base || 'http://fixture.test', {
      video: () => ({ sources: [
        { url: `${base}/dead.m3u8`, type: 'application/vnd.apple.mpegurl' },
        { url: `${base}/good.m3u8`, type: 'application/vnd.apple.mpegurl' },
      ] }),
    })) return;
    if (url.pathname === '/dead.m3u8' && dead) return res.writeHead(403).end();
    if (url.pathname.endsWith('.m3u8')) {
      return res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
        .end('#EXTM3U\n#EXTINF:10,\nsegment.ts\n');
    }
    res.writeHead(404).end();
  });
  const config = movieMasterOnly(base, { verifyStreams: true });
  const target = parseStremioId('movie', 'tmdb:887');
  const first = await resolveAllStreams(target, config);
  assert.equal(first.streams.length, 2);
  dead = true;
  const second = await resolveAllStreams(target, config);
  assert.equal(second.diagnostics.cacheHit, true);
  assert.equal(second.diagnostics.cachePruned, true);
  assert.deepEqual(second.streams.map(({ url }) => url), [`${base}/good.m3u8`]);
  assert.equal(providerHits, 1, 'the verified surviving URL can be returned immediately');
  const third = await resolveAllStreams(target, config);
  assert.equal(third.diagnostics.cacheHit, false, 'the pruned cache must re-scrape next time');
  assert.deepEqual(third.streams.map(({ url }) => url).sort(), [`${base}/dead.m3u8`, `${base}/good.m3u8`].sort());
  assert.equal(third.streams.find(({ url }) => url.endsWith('/dead.m3u8')).title.includes('⚠ No verificado'), true);
  assert.equal(providerHits, 2);
});

test('MP4 download attachments and missing media types cannot masquerade as streams', async (t) => {
  clearVerifyCache();
  const base = await listen(t, (req, res) => {
    if (req.url === '/download.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '24000', 'Content-Disposition': 'attachment; filename="movie.mp4"' }).end();
    } else {
      res.writeHead(200, { 'Content-Length': '24000' }).end();
    }
  });
  assert.equal(await verifyCandidateStream({ url: `${base}/download.mp4` }), null);
  assert.equal(await verifyCandidateStream({ url: `${base}/missing-type.mp4` }), null);
});
