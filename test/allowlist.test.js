import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { getBaseConfig } from '../src/config.js';
import {
  allowedHostsFor,
  buildMediaHostRules,
  findHostRule,
  firstAllowlistedUrl,
  isAllowlistedHost,
} from '../src/utils/allowlist.js';
import {
  classifyContentType,
  BLOCKED_CONTENT_TYPE_RE,
  MEDIA_EXTENSION_ALLOWLIST,
} from '../src/utils/allowlist-media.js';
import { allowlistCandidate } from '../src/providers/index.js';
import {
  classifyMediaUrl,
  clearVerifyCache,
  parseDashMaxHeight,
  parseDashVariants,
  pickPlayableFromDash,
  verifyCandidateStream,
} from '../src/utils/stream.js';
import './helpers/hosts.js';

const HTML = { 'Content-Type': 'text/html; charset=utf-8' };
const DASH_MIME = { 'Content-Type': 'application/dash+xml' };

/* ------------------------------ media formats ----------------------------- */

test('classifyMediaUrl accepts HLS, MP4, MKV and DASH but only media extensions', () => {
  assert.equal(classifyMediaUrl('https://cdn.site/a/master.m3u8?token=1'), 'hls');
  assert.equal(classifyMediaUrl('https://cdn.site/a/movie.mp4'), 'mp4');
  assert.equal(classifyMediaUrl('https://cdn.site/a/movie.mkv'), 'mkv');
  assert.equal(classifyMediaUrl('https://cdn.site/a/stream', 'video/x-matroska'), 'mkv');
  assert.equal(classifyMediaUrl('https://cdn.site/a/stream?format=mkv'), 'mkv');
  assert.equal(classifyMediaUrl('https://cdn.site/a/mkv/stream'), 'mkv');
  assert.equal(classifyMediaUrl('https://cdn.site/a/manifest.mpd'), 'dash');
  assert.equal(classifyMediaUrl('https://cdn.site/a/stream', 'application/dash+xml'), 'dash');
  assert.equal(classifyMediaUrl('https://cdn.site/a/stream', 'application/x-mpegURL'), 'hls');
  assert.equal(classifyMediaUrl('https://cdn.site/a/movie.mkv', 'video/mp4'), 'mkv',
    'the final MKV path wins over a contradictory provider MIME');
  assert.equal(classifyMediaUrl('https://cdn.site/a/movie.mp4', 'video/x-matroska'), 'mp4',
    'an MP4 path is not reclassified by a contradictory MIME');
  assert.equal(classifyMediaUrl('https://cdn.site/a/movie.mp4?format=mkv'), 'mp4');
  assert.equal(classifyMediaUrl('https://cdn.site/a/movie.mkv?format=hls'), 'mkv');

  // Extension allowlist: everything else is rejected even with a media hint.
  for (const url of [
    'https://cdn.site/a/poster.jpg',
    'https://cdn.site/a/thumb.webp',
    'https://cdn.site/a/backup.zip',
    'https://cdn.site/a/movie.avi',
    'https://cdn.site/a/subs.vtt',
    'https://cdn.site/ajax/servers',
    'https://cdn.site/play/index.html',
  ]) {
    assert.equal(classifyMediaUrl(url), null, `${url} must not classify as media`);
  }
  assert.match('movie.m3u8', MEDIA_EXTENSION_ALLOWLIST);
  assert.match('movie.mkv', MEDIA_EXTENSION_ALLOWLIST);
});

test('classifyContentType separates playable media from HTML/JSON answers', () => {
  assert.equal(classifyContentType('application/vnd.apple.mpegurl'), 'hls');
  assert.equal(classifyContentType('application/x-mpegURL; charset=utf-8'), 'hls');
  assert.equal(classifyContentType('application/dash+xml'), 'dash');
  assert.equal(classifyContentType('video/mp4'), 'mp4');
  assert.equal(classifyContentType('video/x-matroska'), 'mkv');
  assert.equal(classifyContentType('application/x-matroska; charset=binary'), 'mkv');
  assert.equal(classifyContentType('video/webm'), 'video');
  assert.equal(classifyContentType('text/html; charset=utf-8'), 'blocked');
  assert.equal(classifyContentType('application/json'), 'blocked');
  assert.equal(classifyContentType(''), '');
  assert.match('text/html', BLOCKED_CONTENT_TYPE_RE);
});

/* -------------------------------- allowlist ------------------------------- */

test('the default allowlist covers the three registered sources and their shared players', () => {
  for (const id of ['moviemaster', 'lamovie', 'pelisjuanita']) {
    const catalog = allowedHostsFor(id, ['catalog']);
    assert.ok(catalog.length > 0, `${id} must expose at least one catalog host`);
  }
  assert.equal(findHostRule('https://api.moviemaster.lat/movie/550')?.rule, 'moviemaster');
  assert.equal(findHostRule('https://lamovie.org/?s=Interstellar')?.rule, 'lamovie');
  assert.equal(findHostRule('https://pelisjuanita.org/api/rest/v1/search')?.rule, 'pelisjuanita');
  assert.equal(findHostRule('https://cdn.vimeos.net/hls/master.m3u8')?.rule, 'vimeos');
  assert.equal(findHostRule('https://videoapi.la/e/tv/1399/1/1')?.rule, 'videoapp');
  // Historical resolver domains are no longer part of the default allowlist.
  assert.equal(findHostRule('https://embed.vidrift.net/embed/movie/1'), null);
  assert.equal(findHostRule('https://dah.dramafuntv.com/watch.php?vid=1'), null);
  assert.equal(findHostRule('https://unknown-host.example/a/master.m3u8'), null);
});

test('allowlistCandidate drops non-media URLs and unknown hosts', () => {
  const rules = buildMediaHostRules({});
  assert.deepEqual(
    allowlistCandidate({ url: 'https://api.moviemaster.lat/a/master.m3u8' }, { rules }).ok,
    true,
  );
  assert.deepEqual(allowlistCandidate({ url: 'https://evil.example/a.mp4' }, { rules }), {
    ok: false,
    reason: 'host',
  });
  assert.deepEqual(allowlistCandidate({ url: 'https://videoapi.la/e/movie/550' }, { rules }), {
    ok: false,
    reason: 'formato',
  });
});

test('MEDIA_HOST_ALLOWLIST extends the allowlist but never removes official rules', () => {
  const rules = buildMediaHostRules({ mediaHostAllowlist: 'cdn.mirror.tv:video, .mirror.io:catalog|player' });
  assert.equal(isAllowlistedHost('https://a.cdn.mirror.tv/x.mp4', ['video'], { rules }), true);
  assert.equal(isAllowlistedHost('https://mirror.io/p/e/1.m3u8', ['player'], { rules }), true);
  assert.equal(isAllowlistedHost('https://mirror.io/p/e/1.m3u8', ['video'], { rules }), false);
  // Official hosts are still there.
  assert.equal(isAllowlistedHost('https://api.moviemaster.lat/x/master.m3u8', ['video'], { rules }), true);
  // Garbage entries are ignored, not trusted.
  const junk = buildMediaHostRules({ mediaHostAllowlist: '<script>, http://evil/x, not a host!' });
  assert.equal(junk.length, buildMediaHostRules({}).length);
});

test('firstAllowlistedUrl only returns trusted origins', () => {
  const rules = buildMediaHostRules({});
  assert.equal(
    firstAllowlistedUrl(['https://evil.example/ajax/1', 'https://lamovie.org/ajax/1'], ['catalog'], { rules }),
    'https://lamovie.org/ajax/1',
  );
  assert.equal(firstAllowlistedUrl(['https://evil.example/ajax/1'], ['catalog'], { rules }), '');
});

/* ---------------------------------- DASH --------------------------------- */

const MPD_WITH_HLS = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static">
  <Period>
    <AdaptationSet mimeType="video/mp4">
      <Representation id="v1" bandwidth="4200000" width="1920" height="1080" codecs="avc1.640028"/>
    </AdaptationSet>
    <BaseURL>/a/fallback.m3u8</BaseURL>
  </Period>
</MPD>`;

const MPD_DASH_ONLY = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static">
  <Period>
    <AdaptationSet mimeType="video/mp4" maxHeight="1080">
      <Representation id="v1" bandwidth="4200000" width="1920" height="1080" codecs="avc1.640028">
        <SegmentTemplate media="seg-$Number$.m4s" initialization="init.mp4"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

test('DASH manifests are parsed for their height and playable variants', () => {
  assert.equal(parseDashMaxHeight(MPD_DASH_ONLY), 1080);
  assert.equal(parseDashMaxHeight('<MPD></MPD>'), 0);
  const variants = parseDashVariants(MPD_DASH_ONLY);
  assert.ok(variants.some((variant) => variant.representation && variant.height === 1080));
  assert.deepEqual(pickPlayableFromDash(MPD_WITH_HLS, 'https://cdn.site/a/manifest.mpd'), {
    url: 'https://cdn.site/a/fallback.m3u8',
    format: 'hls',
  });
  assert.equal(pickPlayableFromDash(MPD_DASH_ONLY, 'https://cdn.site/a/manifest.mpd'), null);
});

test('verification downgrades a DASH manifest to its HLS rendition', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/manifest.mpd') {
      res.writeHead(200, DASH_MIME);
      res.end(MPD_WITH_HLS);
      return;
    }
    if (req.url === '/a/fallback.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4200000,RESOLUTION=1920x1080\nmedia.m3u8\n');
      return;
    }
    if (req.url === '/fallback-media.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXTINF:10,\nseg.ts\n#EXT-X-ENDLIST\n');
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  clearVerifyCache();

  const verified = await verifyCandidateStream({ url: `${base}/manifest.mpd`, provider: 'Fixture' }, 4000, { bypassCache: true });
  assert.equal(verified.format, 'hls');
  assert.equal(verified.finalUrl, `${base}/a/fallback.m3u8`);
  assert.equal(verified.detectedHeight, 1080);
  assert.equal(verified.verified, true);
  const cached = await verifyCandidateStream({ url: `${base}/manifest.mpd`, provider: 'Fixture' }, 4000);
  assert.equal(cached.format, 'hls', 'the verification cache must keep the playable format, not stale DASH');
  assert.equal(cached.finalUrl, `${base}/a/fallback.m3u8`);
});

test('verification keeps a DASH-only manifest but flags it', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/manifest.mpd') {
      res.writeHead(200, DASH_MIME);
      res.end(MPD_DASH_ONLY);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  clearVerifyCache();

  const verified = await verifyCandidateStream({ url: `${base}/manifest.mpd` }, 4000, { bypassCache: true });
  assert.equal(verified.format, 'dash');
  assert.equal(verified.dashOnly, true);
  assert.equal(verified.detectedHeight, 1080);
});

test('an HTML answer dressed as a manifest is rejected', async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, HTML);
    res.end('<html><body>blocked</body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  clearVerifyCache();
  const verified = await verifyCandidateStream({ url: `${base}/manifest.mpd` }, 3000, { bypassCache: true });
  assert.equal(verified, null);
});

test('/health reports the media formats and the official allowlist', async (t) => {
  const { createApp } = await import('../src/server.js');
  const app = createApp({ baseConfig: { ...getBaseConfig({}), tmdbApiKey: '', logRequests: false } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const health = await (await fetch(`${base}/health`)).json();
  assert.deepEqual(health.mediaFormats, ['hls', 'mp4', 'mkv', 'dash->hls|mp4']);
  const ids = health.mediaAllowlist.map((rule) => rule.id);
  assert.deepEqual(ids, [
    'moviemaster', 'lamovie', 'pelisjuanita', 'pelis182', 'spinflix', 'animeflv', 'cinemaos',
    'shared-direct-embed', 'videoapp', 'vimeos', 'vidcloud',
  ]);
  for (const id of ['moviemaster', 'lamovie', 'pelisjuanita']) {
    assert.ok(ids.includes(id), `allowlist must expose ${id}`);
  }
  for (const retired of ['videoapi', 'vidrift', 'ganovideo', 'dramafun', 'movy', 'sevenmovies', 'flystream', 'tungtube']) {
    assert.equal(ids.includes(retired), false, `retired source ${retired} must not appear in the default allowlist`);
  }
  const vimeos = health.mediaAllowlist.find((rule) => rule.id === 'vimeos');
  assert.ok(vimeos.hosts.some((host) => host.host === 'vimeos.net' && host.roles.includes('video')));
  assert.deepEqual(health.providers, {
    movieMaster: true, laMovie: true, pelisJuanita: true, cinemaOS: true,
    pelis182: true, spinFlix: true, animeFLV: true,
  });
});
