import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  buildRgShowsApiUrl,
  buildVidZeeApiUrl,
  buildVixSrcUrl,
  parseRgShowsPayload,
  parseVidZeePayload,
  parseVixSrcPage,
  resolveRgShowsStreams,
  resolveVidZeeStreams,
  resolveVixSrcStreams,
} from '../src/providers/direct-providers.js';
import {
  mp4HydraAttempts,
  mp4HydraFormBody,
  parseMp4HydraPayload,
  resolveMP4HydraStreams,
  selectMp4HydraItems,
} from '../src/providers/mp4hydra.js';
import {
  parseCineHDPlusCards,
  parseCineHDPlusDetail,
  parseVerHdLinkMirrors,
  pickCineHDPlusCard,
  resolveCineHDPlusStreams,
  resolveVerHdLinkStreams,
} from '../src/providers/spanish-mirrors.js';
import { mediaCandidate, providerAllowUrl } from '../src/providers/media-candidate.js';
import {
  exactHostRule,
  extractStreamsFromEmbed,
  parseFsstMedia,
  parseStreamEmbedMedia,
} from '../src/extractors/hosts.js';
import { getBaseConfig } from '../src/config.js';
import { buildManifest } from '../src/server.js';
import { enabledProviderNames } from '../src/providers/index.js';
import {
  SIGNED_URL_SAFETY_MARGIN_MS,
  isSignedUrlExpired,
  signedUrlCacheTtlMs,
  signedUrlExpiryMs,
} from '../src/utils/signed-url.js';
import { allowlistCandidate } from '../src/providers/index.js';
import { resolvePageStreams } from '../src/utils/embeds.js';
import { toStremioStream } from '../src/utils/stream.js';
import './helpers/hosts.js';

const HTML = { 'Content-Type': 'text/html; charset=utf-8' };
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const allowAll = () => true;

async function fixture(t, handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { base: `http://127.0.0.1:${server.address().port}`, requests };
}

async function body(req) {
  let value = '';
  for await (const chunk of req) value += chunk;
  return value;
}

test('signed URL helpers distinguish absolute expiry, duration and unknown formats', () => {
  const now = 1_800_000_000_000;
  const seconds = now / 1000;
  const absolute = `https://cdn.example/master.m3u8?expires=${seconds + 60}`;
  const duration = `https://cdn.example/master.m3u8?s=${seconds}&e=60`;
  assert.equal(signedUrlExpiryMs(absolute), now + 60_000);
  assert.equal(signedUrlExpiryMs(duration), now + 60_000);
  assert.equal(signedUrlExpiryMs(`https://cdn.example/master.m3u8?e=${seconds + 60}`), null);
  assert.equal(isSignedUrlExpired(absolute, now), false);
  assert.equal(isSignedUrlExpired(absolute, now + 45_000, SIGNED_URL_SAFETY_MARGIN_MS), true);
  assert.equal(signedUrlCacheTtlMs(absolute, 300_000, now), 45_000);
  assert.equal(signedUrlCacheTtlMs(duration, 300_000, now + 50_000), 0);
  assert.equal(signedUrlCacheTtlMs('https://cdn.example/master.m3u8?token=x', 300_000, now), 300_000);
  assert.equal(signedUrlExpiryMs('https://cdn.example/master.m3u8?expires=111'), 111_000);
  assert.equal(isSignedUrlExpired('https://cdn.example/master.m3u8?expires=111', now), true);
  assert.equal(signedUrlExpiryMs('https://cdn.example/master.m3u8?expires=946684800000'), 946_684_800_000);
  assert.equal(isSignedUrlExpired('https://cdn.example/master.m3u8?expires=946684800000', now), true);
});

test('expired candidates are rejected before allowlisting and Stremio serialization', () => {
  const expired = `https://cdn.example/master.m3u8?expires=${Math.floor(Date.now() / 1000) - 10}`;
  assert.equal(allowlistCandidate({ url: expired, format: 'hls' }).reason, 'expiracion');
  assert.equal(toStremioStream({ url: expired, format: 'hls' }), null);
  assert.equal(mediaCandidate('https://unknown-host.invalid/movie.mp4', { provider: 'Fixture' }), null);
  assert.equal(mediaCandidate('https://user:pass@cdn.example/movie.mp4', { provider: 'Fixture', allowUrl: allowAll }), null);
  assert.equal(toStremioStream({ url: 'https://user:pass@cdn.example/movie.mp4', format: 'mp4' }), null);
  assert.equal(toStremioStream({
    url: 'https://cdn.example/movie.mp4',
    finalUrl: 'https://attacker.example/movie.mp4',
    format: 'mp4',
  }, { allowUrl: (url) => new URL(url).hostname === 'cdn.example' }), null);
  assert.equal(allowlistCandidate({
    url: 'https://cdn.vidrift.net/movie.mp4',
    finalUrl: 'https://user:pass@cdn.vidrift.net/movie.mp4',
    format: 'mp4',
  }, { strictHosts: false }).reason, 'host');
  const withSubtitles = toStremioStream({
    url: 'https://cdn.example/movie.mp4',
    format: 'mp4',
    subtitles: [
      { url: 'https://cdn.example/spanish.vtt', lang: 'spa' },
      { url: 'https://attacker.example/stolen.vtt', lang: 'eng' },
      { url: 'https://cdn.example/expired.vtt?expires=111', lang: 'spa' },
    ],
  }, { allowUrl: (url) => new URL(url).hostname === 'cdn.example' });
  assert.deepEqual(withSubtitles.subtitles.map((subtitle) => subtitle.url), ['https://cdn.example/spanish.vtt']);
});

test('mediaCandidate consumes independent media and subtitle URL policies', () => {
  const allowUrl = (url) => new URL(url).pathname === '/movie.mp4';
  const allowSubtitleUrl = (url) => new URL(url).pathname === '/subs/es.vtt';
  const options = {
    provider: 'Fixture',
    allowUrl,
    allowSubtitleUrl,
    subtitles: [
      { url: 'https://cdn.example/subs/es.vtt', lang: 'spa' },
      { url: 'https://cdn.example/subs/blocked.vtt', lang: 'eng' },
    ],
  };
  const separated = mediaCandidate('https://cdn.example/movie.mp4', options);
  assert.ok(separated, 'the video policy must not reject the movie because it rejects VTT URLs');
  assert.deepEqual(separated.subtitles.map((subtitle) => subtitle.url), ['https://cdn.example/subs/es.vtt']);
  const legacy = mediaCandidate('https://cdn.example/movie.mp4', { ...options, allowSubtitleUrl: undefined });
  assert.equal(legacy.subtitles.length, 0, 'omitting the separate policy retains the legacy allowUrl fallback');
  const serialized = toStremioStream(separated, { allowUrl, allowSubtitleUrl });
  assert.deepEqual(serialized.subtitles.map((subtitle) => subtitle.url), ['https://cdn.example/subs/es.vtt']);
});

test('custom provider bases do not implicitly gain video role in strict mode', () => {
  const base = 'https://catalog.strict-example.test';
  const strict = { strictMediaHostAllowlist: true };
  assert.equal(providerAllowUrl(strict, base, ['catalog'])(base), true);
  assert.equal(providerAllowUrl(strict, base, ['video'])(`${base}/movie.mp4`), false);
  assert.equal(providerAllowUrl({ ...strict, mediaHostAllowlist: 'catalog.strict-example.test:video' }, base, ['video'])(`${base}/movie.mp4`), true);
  assert.equal(providerAllowUrl({}, base, ['video'])(`${base}/movie.mp4`), true);
  assert.equal(providerAllowUrl(strict, 'https://player.vidzee.wtf', ['video'])('https://player.vidzee.wtf/master.m3u8'), true);
});

test('VixSrc builds exact TMDB routes and preserves signed playlist parameters', () => {
  assert.equal(buildVixSrcUrl({ type: 'movie', tmdbId: '550' }), 'https://vixsrc.to/movie/550');
  assert.equal(buildVixSrcUrl({ type: 'series', tmdbId: '1399', season: 2, episode: 5 }), 'https://vixsrc.to/tv/1399/2/5');
  assert.equal(buildVixSrcUrl({ type: 'series', tmdbId: '1399', season: 2 }), null);
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const html = `<script>window.masterPlaylist = {params: {token: 'abcdef123456', expires: '${expires}'}, url: 'https://vixsrc.to/playlist/42?ub=1'};</script>`;
  const [stream] = parseVixSrcPage(html, 'https://vixsrc.to/movie/550', { allowUrl: allowAll });
  const url = new URL(stream.url);
  assert.equal(url.pathname, '/playlist/42.m3u8');
  assert.equal(url.searchParams.get('ub'), '1');
  assert.equal(url.searchParams.get('token'), 'abcdef123456');
  assert.equal(url.searchParams.get('expires'), String(expires));
  assert.equal(url.searchParams.get('h'), '1');
  assert.equal(url.searchParams.has('lang'), false);
  assert.equal(stream.language, 'No identificado');
  assert.deepEqual(parseVixSrcPage(html.replace('abcdef123456', ''), 'https://vixsrc.to/movie/550', { allowUrl: allowAll }), []);
  assert.deepEqual(parseVixSrcPage(html.replace(String(expires), '1'), 'https://vixsrc.to/movie/550', { allowUrl: allowAll }), []);
  assert.deepEqual(parseVixSrcPage(html, 'https://vixsrc.to/movie/550', { allowUrl: () => false }), []);
});

test('VixSrc uses the same injected clock for signature and candidate expiry', () => {
  const now = 1_700_000_000_000;
  const expires = now / 1000 + 60;
  const html = `<script>window.masterPlaylist = {params: {token: 'abcdef123456', expires: '${expires}'}, url: 'https://vixsrc.to/playlist/42'};</script>`;
  const streams = parseVixSrcPage(html, 'https://vixsrc.to/movie/550', { now, allowUrl: allowAll });
  assert.equal(streams.length, 1);
  assert.equal(new URL(streams[0].url).searchParams.get('expires'), String(expires));
  assert.deepEqual(parseVixSrcPage(html, 'https://vixsrc.to/movie/550', { now: now + 61_000, allowUrl: allowAll }), []);
});

test('VixSrc resolver fetches only its configured origin and returns direct HLS', async (t) => {
  const expires = Math.floor(Date.now() / 1000) + 3600;
  let base;
  const server = await fixture(t, (req, res) => {
    if (req.url === '/movie/550') {
      res.writeHead(200, HTML);
      res.end(`<script>window.masterPlaylist={params:{token:'abcdef123456',expires:'${expires}'},url:'${base}/playlist/42?ub=1'};</script>`);
      return;
    }
    res.writeHead(404).end();
  });
  base = server.base;
  const streams = await resolveVixSrcStreams({ type: 'movie', tmdbId: '550' }, { vixsrcBaseUrl: base });
  assert.equal(streams.length, 1);
  assert.equal(new URL(streams[0].url).pathname, '/playlist/42.m3u8');
  assert.equal(streams[0].headers.Referer, `${base}/movie/550`);
  assert.equal(server.requests.length, 1);
});

test('RgShows and VidZee preserve IDs, formats and explicit language evidence', () => {
  assert.equal(buildRgShowsApiUrl({ type: 'series', tmdbId: '1399', season: 1, episode: 2 }), 'https://api.rgshows.ru/main/tv/1399/1/2');
  const rg = parseRgShowsPayload({ stream: { url: 'https://khdiamondcdn.asia/gs/abc?q=.mp4' } }, { allowUrl: allowAll });
  assert.equal(rg[0].format, 'mp4');
  assert.equal(rg[0].headers.Referer, 'https://www.rgshows.ru/');
  assert.equal(rg[0].headers.Origin, 'https://www.rgshows.ru');
  const hls = parseRgShowsPayload({ stream: { url: 'https://cdn.example/master.txt' } }, { allowUrl: allowAll });
  assert.equal(hls[0].format, 'hls');
  assert.deepEqual(parseRgShowsPayload({ stream: { url: 'https://player.vidzee.wtf/api/movie.mp4' } }, { allowUrl: allowAll }), []);

  const api = new URL(buildVidZeeApiUrl({ type: 'series', tmdbId: '1399', season: 2, episode: 3 }, 'https://player.vidzee.wtf', 4));
  assert.equal(api.searchParams.get('id'), '1399');
  assert.equal(api.searchParams.get('sr'), '4');
  assert.equal(api.searchParams.get('ss'), '2');
  assert.equal(api.searchParams.get('ep'), '3');
  assert.equal(buildVidZeeApiUrl({ type: 'series', tmdbId: '1399', season: 0, episode: 3 }), null);
  const vz = parseVidZeePayload({ url: [{ link: 'https://cdn.example/movie.m3u8', name: '720p', language: 'Latino' }] }, { allowUrl: allowAll });
  assert.equal(vz.length, 1);
  assert.equal(vz[0].quality, '720p');
  assert.equal(vz[0].language, 'Latino');
  assert.equal(parseVidZeePayload({ link: 'https://cdn.example/not-media.html' }, { allowUrl: allowAll }).length, 0);
});

test('RgShows and VidZee resolvers use bounded JSON requests with exact episode queries', async (t) => {
  const rgServer = await fixture(t, (req, res) => {
    if (req.url === '/main/tv/1399/2/3') {
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({ stream: { url: `${rgServer.base}/movie.mp4?q=.mp4` } }));
      return;
    }
    res.writeHead(404).end();
  });
  const rg = await resolveRgShowsStreams({ type: 'series', tmdbId: '1399', season: 2, episode: 3 }, { rgshowsBaseUrl: rgServer.base });
  assert.equal(rg.length, 1);
  assert.equal(rg[0].format, 'mp4');
  assert.equal(rgServer.requests[0].headers.referer, 'https://www.rgshows.ru/');

  const vzServer = await fixture(t, (req, res) => {
    const url = new URL(req.url, 'http://fixture');
    if (url.pathname === '/api/server') {
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({ url: [{ link: `${vzServer.base}/hls/${url.searchParams.get('sr')}.m3u8`, name: '720p' }] }));
      return;
    }
    res.writeHead(404).end();
  });
  const vz = await resolveVidZeeStreams({ type: 'series', tmdbId: '1399', season: 2, episode: 3 }, { vidzeeBaseUrl: vzServer.base });
  assert.equal(vz.length, 3);
  assert.deepEqual(vzServer.requests.map((r) => new URL(r.url, 'http://fixture').searchParams.get('ep')), ['3', '3', '3']);
});

test('MP4Hydra uses bounded localized slugs and never accepts the wrong movie or episode', () => {
  const movie = { type: 'movie', tmdbId: '157336', title: 'Interstellar', originalTitle: 'Interstellar', year: 2014 };
  const attempts = mp4HydraAttempts(movie);
  assert.equal(attempts[0].slug, 'interstellar-2014');
  assert.ok(attempts.some((attempt) => attempt.slug === 'interstellar'));
  assert.ok(attempts.length <= 6);
  const form = mp4HydraFormBody(movie, attempts[0], 'boundary');
  assert.match(form, /name="v"\r\n\r\n8/);
  assert.match(form, /"s":"interstellar-2014"/);
  assert.match(form, /"t":"movie"/);

  const payload = {
    title: 'Interstellar',
    playlist: [{ title: 'Interstellar', src: '/interstellar.mp4', quality: '1080p', subs: [{ label: 'spa', src: '/subs/es.vtt' }] }],
    servers: { Beta: 'https://cdn.example/', 'Beta#3': 'https://cdn.example/' },
  };
  const streams = parseMp4HydraPayload(payload, movie, { allowUrl: allowAll });
  assert.equal(streams.length, 1, 'identical Beta URLs are deduplicated');
  assert.equal(streams[0].url, 'https://cdn.example/interstellar.mp4');
  assert.equal(streams[0].subtitles[0].url, 'https://cdn.example/subs/es.vtt');
  assert.deepEqual(selectMp4HydraItems({ ...payload, title: 'Another movie' }, movie), []);

  const series = { type: 'series', tmdbId: '1396', title: 'Breaking Bad', season: 1, episode: 2 };
  const seriesPayload = { title: 'Breaking Bad', playlist: [
    { title: 'S01E01', show_title: 'Breaking Bad', src: '/one.mp4' },
    { title: 'S01E02', show_title: 'Breaking Bad', src: '/two.mp4' },
  ], servers: { Beta: 'https://cdn.example/' } };
  assert.deepEqual(selectMp4HydraItems(seriesPayload, series).map((item) => item.src), ['/two.mp4']);
  assert.deepEqual(selectMp4HydraItems(seriesPayload, { ...series, episode: 3 }), []);
});

test('MP4Hydra resolver sends multipart form data and validates the response title', async (t) => {
  let base;
  const server = await fixture(t, async (req, res) => {
    if (req.url === '/info2?v=8' && req.method === 'POST') {
      const text = await body(req);
      assert.match(req.headers['content-type'], /^multipart\/form-data; boundary=/);
      assert.match(text, /"t":"movie"/);
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({ title: 'Interstellar', playlist: [{ title: 'Interstellar', src: '/movie.mp4' }], servers: { Beta: base } }));
      return;
    }
    res.writeHead(404).end();
  });
  base = server.base;
  const streams = await resolveMP4HydraStreams({ type: 'movie', tmdbId: '157336', title: 'Interstellar', year: 2014 }, { mp4hydraBaseUrl: base });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, `${base}/movie.mp4`);
  assert.equal(server.requests.length, 1);
});

test('CineHDPlus selects a matching card and only the requested episode mirrors', () => {
  const search = `<h3 class="card__title"><a href="https://cinehdplus.gratis/peliculas/1-other.html">Other</a></h3>
    <h3 class="card__title"><a href="https://cinehdplus.gratis/peliculas/2-babylon-5.html">Babylon 5</a></h3>`;
  const cards = parseCineHDPlusCards(search);
  assert.equal(pickCineHDPlusCard(cards, { type: 'series', title: 'Babylon 5' }).title, 'Babylon 5');
  const detail = `<meta property="og:title" content="Babylon 5"><ul class="details__langs"><li>Latino</li></ul>
    <a data-num="1x1" data-link="https://supervideo.tv/embed-one.html"></a><div class="mirrors"><a data-link="https://dropload.io/embed-one.html"></a></div>
    <a data-num="1x2" data-link="https://supervideo.tv/embed-two.html"></a><div class="mirrors"><a data-link="https://dropload.io/embed-two.html"></a></div>`;
  const parsed = parseCineHDPlusDetail(detail, { type: 'series', title: 'Babylon 5', season: 1, episode: 1 });
  assert.equal(parsed.titleMatches, true);
  assert.equal(parsed.language, 'Latino');
  assert.deepEqual(parsed.embeds.map((embed) => embed.url), [
    'https://supervideo.tv/embed-one.html',
    'https://dropload.io/embed-one.html',
  ]);
  assert.equal(parseCineHDPlusDetail(detail, { type: 'series', title: 'Different', season: 1, episode: 1 }).titleMatches, false);
});

test('CineHDPlus resolver does not substitute a neighboring episode', async (t) => {
  let catalog;
  let player;
  const playerServer = await fixture(t, (req, res) => res.writeHead(404).end());
  player = playerServer.base;
  const catalogServer = await fixture(t, (req, res) => {
    if (req.url.startsWith('/series/?')) {
      res.writeHead(200, HTML);
      res.end(`<h3 class="card__title"><a href="${catalog}/peliculas/2-babylon-5.html">Babylon 5</a></h3>`);
      return;
    }
    if (req.url === '/peliculas/2-babylon-5.html') {
      res.writeHead(200, HTML);
      res.end(`<meta property="og:title" content="Babylon 5"><a data-num="1x1"></a><div class="mirrors"><a data-link="${player}/one.m3u8"></a></div><a data-num="1x2"></a><div class="mirrors"><a data-link="${player}/two.m3u8"></a></div>`);
      return;
    }
    res.writeHead(404).end();
  });
  catalog = catalogServer.base;
  const streams = await resolveCineHDPlusStreams({ type: 'series', tmdbId: '3137', title: 'Babylon 5', season: 1, episode: 2 }, { cinehdplusBaseUrl: catalog });
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, `${player}/two.m3u8`);
  assert.equal(streams[0].language, 'No identificado');
});

test('VerHdLink parses protocol-relative mirrors by language and excludes internal fullhd', () => {
  const html = `<ul class="_player-mirrors latino active"><li data-link="//supervideo.cc/e/latino"></li><li class="fullhd" data-link="https://verhdlink.cam/fullhd/index.php?code=tt0120338"></li></ul>
    <ul class="_player-mirrors castellano"><li data-link="//dropload.io/embed-castellano.html"></li></ul>
    <ul class="_player-mirrors subtitulado"><li data-link="https://streamtape.com/e/sub"></li></ul>`;
  const mirrors = parseVerHdLinkMirrors(html);
  assert.deepEqual(mirrors.map((mirror) => mirror.language), ['Latino', 'Castellano', 'Subtitulado']);
  assert.equal(mirrors[0].url, 'https://supervideo.cc/e/latino');
  assert.equal(mirrors.some((mirror) => mirror.url.includes('fullhd')), false);
});

test('shared extractors parse Fsst qualities and StreamEmbed JSON without evaluating templates', () => {
  const fsst = parseFsstMedia('<script>file:"[360p]https://cdn.example/360.mp4/,[720p]https://cdn.example/720.mp4/,[1080p]https://cdn.example/1080.mp4/"</script>', 'https://fsst.online/embed/1/');
  assert.deepEqual(fsst.map((item) => item.quality), ['360p', '720p', '1080p']);
  assert.ok(fsst.every((item) => item.format === 'mp4'));
  const video = { id: '11782', uid: '3', status: '1', md5: '30b4a92517ace5825f5944c8a794ad3e', quality: '["720p","480p"]' };
  const embed = parseStreamEmbedMedia(`<script>var video = ${JSON.stringify(video)};</script>`, 'https://watch.gxplayer.xyz/watch?v=MEKI92PU');
  assert.equal(embed.length, 1);
  assert.equal(embed[0].url, 'https://watch.gxplayer.xyz/m3u8/3/30b4a92517ace5825f5944c8a794ad3e/master.txt?s=1&id=11782&cache=1');
  assert.equal(embed[0].quality, '720p');
  assert.deepEqual(parseStreamEmbedMedia('<script>var video = {"uid":"${uid}","id":"1","status":"1","md5":"30b4a92517ace5825f5944c8a794ad3e"};</script>', 'https://watch.gxplayer.xyz/watch?v=x'), []);
});

test('new extractor dispatch uses exact hosts and local aliases only', () => {
  assert.equal(exactHostRule('https://dropload.io/embed-abc.html')?.name, 'Dropload');
  assert.equal(exactHostRule('https://evil.example/?next=dropload.io'), null);
  assert.equal(exactHostRule('https://evil.example/embed-abc.html', 'Dropload'), null);
  assert.equal(exactHostRule('http://127.0.0.1/embed-abc.html', 'Dropload')?.name, 'Dropload');
  assert.equal(exactHostRule('https://watch.gxplayer.xyz/watch?v=x')?.name, 'StreamEmbed');
});

test('embed allowlist covers redirects, nested frames, final media and subtitles', async (t) => {
  let blockedHits = 0;
  const blocked = await fixture(t, (req, res) => {
    blockedHits += 1;
    res.writeHead(200, HTML);
    res.end('<html><body>blocked</body></html>');
  });
  let allowed;
  allowed = await fixture(t, (req, res) => {
    if (req.url === '/start') {
      res.writeHead(200, HTML);
      res.end(`<iframe src="${allowed.base}/wrapper"></iframe>`);
    } else if (req.url === '/wrapper') {
      res.writeHead(200, HTML);
      res.end(`<script>window.location = "${blocked.base}/frame";</script>`);
    } else if (req.url === '/redirect') {
      res.writeHead(302, { Location: `${blocked.base}/landing` }).end();
    } else if (req.url === '/media') {
      res.writeHead(200, HTML);
      res.end(`<video src="${allowed.base}/movie.mp4"></video>
        <track kind="captions" src="${allowed.base}/spanish.vtt" srclang="es">
        <track kind="captions" src="${blocked.base}/stolen.vtt" srclang="en">`);
    } else {
      res.writeHead(404).end();
    }
  });
  const allowUrl = (url) => {
    try { return new URL(url).origin === allowed.base; } catch { return false; }
  };

  assert.deepEqual(await extractStreamsFromEmbed(`${allowed.base}/start`, { allowUrl }), []);
  assert.deepEqual(await extractStreamsFromEmbed(`${allowed.base}/redirect`, { allowUrl }), []);
  assert.equal(blockedHits, 0, 'neither an HTTP redirect nor a nested frame may contact the blocked origin');

  const streams = await extractStreamsFromEmbed(`${allowed.base}/media`, { allowUrl });
  assert.equal(streams.length, 1);
  assert.deepEqual(streams[0].subtitles.map((subtitle) => subtitle.url), [`${allowed.base}/spanish.vtt`]);

  const before = blockedHits;
  const pageStreams = await resolvePageStreams(
    `<iframe src="${blocked.base}/frame"></iframe><video src="${allowed.base}/inline.mp4"></video>`,
    `${allowed.base}/page`,
    { provider: 'Fixture', allowUrl, maxEmbeds: 1 },
  );
  assert.equal(pageStreams.length, 1);
  assert.equal(pageStreams[0].url, `${allowed.base}/inline.mp4`);
  assert.equal(blockedHits, before);
});

test('Dropload and StreamEmbed resolve local fixtures with bounded direct output', async (t) => {
  let base;
  const server = await fixture(t, (req, res) => {
    if (req.url === '/abc.html') {
      res.writeHead(200, HTML);
      const issued = Math.floor(Date.now() / 1000);
      res.end(`<script>sources:[{file:"${base}/hls/master.m3u8?s=${issued}&e=3600"}]; 1920x1080,</script>`);
      return;
    }
    if (req.url === '/watch') {
      res.writeHead(200, HTML);
      res.end(`<script>var video = ${JSON.stringify({ id: '1', uid: '2', status: '1', md5: '30b4a92517ace5825f5944c8a794ad3e', quality: '["720p"]' })};</script>`);
      return;
    }
    res.writeHead(404).end();
  });
  base = server.base;
  const drop = await extractStreamsFromEmbed(`${base}/embed-abc.html`, { host: 'Dropload' });
  assert.equal(drop.length, 1);
  assert.equal(drop[0].host, 'Dropload');
  assert.equal(drop[0].format, 'hls');
  assert.equal(drop[0].quality, '1080p');
  const embedded = await extractStreamsFromEmbed(`${base}/watch`, { host: 'StreamEmbed' });
  assert.equal(embedded.length, 1);
  assert.equal(embedded[0].format, 'hls');
  assert.equal(new URL(embedded[0].url).pathname, '/m3u8/2/30b4a92517ace5825f5944c8a794ad3e/master.txt');
  const before = server.requests.length;
  assert.deepEqual(await extractStreamsFromEmbed(`${base}/embed-abc.html`, { host: 'Dropload', allowUrl: () => false }), []);
  assert.equal(server.requests.length, before);
});

test('StreamEmbed rejects pending status, incompatible type and unavailable pages', async (t) => {
  const baseVideo = { id: '1', uid: '2', status: '1', md5: '30b4a92517ace5825f5944c8a794ad3e', type: 'hls' };
  assert.deepEqual(parseStreamEmbedMedia(`var video = ${JSON.stringify({ ...baseVideo, status: '0' })};`, 'https://watch.gxplayer.xyz/watch?v=x'), []);
  assert.deepEqual(parseStreamEmbedMedia(`var video = ${JSON.stringify({ ...baseVideo, type: 'mp4' })};`, 'https://watch.gxplayer.xyz/watch?v=x'), []);
  let base;
  const server = await fixture(t, (req, res) => {
    res.writeHead(200, HTML);
    res.end('<html>Video is not ready.</html>');
  });
  base = server.base;
  assert.deepEqual(await extractStreamsFromEmbed(`${base}/watch`, { host: 'StreamEmbed' }), []);
  assert.equal(server.requests.length, 1);
});

test('unavailable direct extractors are rejected before playback URL extraction', async (t) => {
  const cases = [
    ['Dropload', 'Video is processing now.'],
    ['SuperVideo', 'Video is processing now.'],
    ['SaveFiles', 'The file was deleted by its owner'],
    ['Vidora', 'Video is not ready yet.'],
    ['Fsst', 'The file expired'],
  ];
  for (const [host, message] of cases) {
    const server = await fixture(t, (req, res) => {
      res.writeHead(200, HTML);
      res.end(`<html><body>${message}</body><script>var player = { file: "https://cdn.example.com/playlist.m3u8" };</script></html>`);
    });
    assert.deepEqual(await extractStreamsFromEmbed(`${server.base}/embed/1`, { host }), [], host);
  }
});

test('new resolvers fail closed for malformed or credentialed base URLs', async () => {
  const media = { type: 'movie', tmdbId: '550', title: 'Interstellar', year: 2014 };
  assert.deepEqual(await resolveVixSrcStreams(media, { vixsrcBaseUrl: 'https://user:pass@vixsrc.to' }), []);
  assert.deepEqual(await resolveRgShowsStreams(media, { rgshowsBaseUrl: 'not a url' }), []);
  assert.deepEqual(await resolveVidZeeStreams(media, { vidzeeBaseUrl: 'https://player.vidzee.wtf/?token=secret' }), []);
  assert.deepEqual(await resolveMP4HydraStreams(media, { mp4hydraBaseUrl: 'https://user:pass@mp4hydra.org' }), []);
  assert.deepEqual(mp4HydraAttempts({ ...media, tmdbId: '' }), []);
  assert.deepEqual(mp4HydraAttempts({ type: 'series', tmdbId: '1399', title: 'Show', season: 0, episode: 1 }), []);
});

test('VerHdLink caps the total number of mirrors while retaining language labels', async (t) => {
  let catalog;
  let player;
  const playerServer = await fixture(t, (req, res) => res.writeHead(404).end());
  player = playerServer.base;
  const catalogServer = await fixture(t, (req, res) => {
    const links = Array.from({ length: 10 }, (_, index) =>
      `<li data-link="${player}/movie-${index}.m3u8"></li>`).join('');
    res.writeHead(200, HTML);
    res.end(`<ul class="_player-mirrors latino">${links}</ul><ul class="_player-mirrors castellano"><li data-link="${player}/castellano.m3u8"></li></ul>`);
  });
  catalog = catalogServer.base;
  const streams = await resolveVerHdLinkStreams({ type: 'movie', imdbId: 'tt0120338' }, { verhdlinkBaseUrl: catalog });
  assert.equal(streams.length, 3, 'two Latino mirrors plus one Castellano mirror');
  assert.ok(streams.some((stream) => stream.language === 'Castellano'));
  assert.ok(streams.every((stream) => stream.url.startsWith(player)));
});

test('new providers are opt-in and the manifest uses the resolver registry', () => {
  const config = getBaseConfig({});
  for (const key of ['enableVixSrc', 'enableRgShows', 'enableVidZee', 'enableMP4Hydra', 'enableCineHDPlus', 'enableVerHdLink']) {
    assert.equal(config[key], false, key);
  }
  assert.equal(enabledProviderNames(config).length, 7);
  assert.match(buildManifest(config).description, /7 fuentes de vídeo/);
  const enabled = { ...config, enableVixSrc: true, enableVerHdLink: true };
  assert.ok(enabledProviderNames(enabled).includes('VixSrc'));
  assert.ok(enabledProviderNames(enabled).includes('VerHdLink'));
  assert.match(buildManifest(enabled).description, /9 fuentes de vídeo/);
  assert.equal(getBaseConfig({ ENABLE_VIXSRC: '1', ENABLE_VERHDLINK: 'yes' }).enableVixSrc, true);
  assert.equal(getBaseConfig({ ENABLE_VIXSRC: '1', ENABLE_VERHDLINK: 'yes' }).enableVerHdLink, true);
});
