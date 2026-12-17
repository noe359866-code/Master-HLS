import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  normalizeFlixLatamPlayerUrl,
  parseFlixLatamSearch,
  extractFlixLatamEpisodeUrl,
  extractFlixLatamPlayerIframes,
  resolveFlixLatamStreams,
} from '../src/providers/flixlatam.js';
import { resolveEmbed69Html, solveAnubisChallenge } from '../src/utils/crypto.js';
import { normalizeLanguage } from '../src/utils/stream.js';

const BASE = 'https://flixlatam.com';

test('normalizeFlixLatamPlayerUrl maps legacy customid to embed69 and resolves relatives', () => {
  assert.equal(
    normalizeFlixLatamPlayerUrl('https://xupalace.org/embed.php?customid=tt1375666', BASE),
    'https://embed69.org/f/tt1375666/',
  );
  assert.equal(normalizeFlixLatamPlayerUrl('/vidurl/tt1375666/', BASE), 'https://flixlatam.com/vidurl/tt1375666/');
  assert.equal(
    normalizeFlixLatamPlayerUrl('https://embed69.org/f/tt0133093/', BASE),
    'https://embed69.org/f/tt0133093/',
  );
});

test('resolveEmbed69Html reads dataLink direct embeds and keeps the audio language', async () => {
  const html = `<script>var dataLink = [
    {"video_language":"LAT","sortedEmbeds":[{"link":"https://morencius.com/e/abc","servername":"vidhide"}]},
    {"video_language":"ESP","sortedEmbeds":[{"link":"https://voe.sx/e/xyz","servername":"voe"}]}
  ];</script>`;
  const servers = await resolveEmbed69Html(html, 'https://embed69.org/f/tt1/');
  assert.equal(servers.length, 2);
  assert.equal(servers[0].url, 'https://morencius.com/e/abc');
  assert.equal(servers[0].language, 'LAT');
  assert.equal(servers[1].url, 'https://voe.sx/e/xyz');
  assert.equal(servers[1].language, 'ESP');
  // The internal ESP code is normalized to CAST for the user-facing label.
  assert.equal(normalizeLanguage(servers[1].language).code, 'CAST');
  assert.equal(normalizeLanguage(servers[0].language).code, 'LAT');
});

test('resolveEmbed69Html decrypts AES-CBC links with SHA-256(LINK_CHALLENGE + LINK_SALT)', async () => {
  const challenge = 'challenge-abc';
  const salt = 'salt-xyz';
  const key = crypto.createHash('sha256').update(`${challenge}${salt}`, 'utf8').digest();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const target = 'https://morencius.com/e/encrypted';
  const enc = Buffer.concat([iv, cipher.update(target, 'utf8'), cipher.final()]).toString('base64');
  const html = `<script>LINK_CHALLENGE='${challenge}';LINK_SALT='${salt}';var dataLink=[
    {"video_language":"LAT","sortedEmbeds":[{"link":"${enc}","servername":"vidhide"}]}
  ];</script>`;
  const servers = await resolveEmbed69Html(html, 'https://embed69.org/f/tt2/');
  assert.equal(servers.length, 1);
  assert.equal(servers[0].url, target);
});

test('resolveEmbed69Html decodes dot-base64 links', async () => {
  const payload = Buffer.from(JSON.stringify({ link: 'https://voe.sx/e/dotbased' }), 'utf8').toString('base64url');
  const link = `prefix.${payload}.suffix`;
  const html = `<script>var dataLink=[
    {"video_language":"ESP","sortedEmbeds":[{"link":"${link}","servername":"voe"}]}
  ];</script>`;
  const servers = await resolveEmbed69Html(html, 'https://embed69.org/f/tt3/');
  assert.equal(servers.length, 1);
  assert.equal(servers[0].url, 'https://voe.sx/e/dotbased');
});

test('resolveEmbed69Html infers OD language from go_to_player onclick buttons', async () => {
  const html = `<div>OD_LAT</div><a onclick="go_to_player('https://morencius.com/e/lat')" data-server="Vidhide"><span>Vidhide</span></a>
    <div>OD_SUB</div><a onclick="go_to_player('https://voe.sx/e/sub')" data-server="VOE"><span>VOE</span></a>`;
  const servers = await resolveEmbed69Html(html, 'https://embed69.org/f/tt4/');
  const byUrl = Object.fromEntries(servers.map((s) => [s.url, s.language]));
  assert.equal(byUrl['https://morencius.com/e/lat'], 'LAT');
  assert.equal(byUrl['https://voe.sx/e/sub'], 'SUB');
});

test('solveAnubisChallenge finds a nonce with the required leading hex zeros', () => {
  const randomData = 'anubis-random-data';
  const solved = solveAnubisChallenge(randomData, 2);
  assert.ok(solved, 'should solve a difficulty-2 challenge');
  const hash = crypto.createHash('sha256').update(`${randomData}${solved.nonce}`).digest('hex');
  assert.equal(hash, solved.hash);
  assert.ok(hash.startsWith('00'), 'hash must have 2 leading hex zeros');
});

test('parseFlixLatamSearch extracts movie cards with hash slugs and year', () => {
  const html = `
    <article><a href="/pelicula/inception-Kb044Y"><h3>Inception</h3></a><span>2010</span></article>
    <article><a href="/pelicula/matrix-Ab12Cd"><h3>Matrix</h3></a><span>1999</span></article>
    <article><a href="/serie/breaking-bad-Zz99Yy"><h3>Breaking Bad</h3></a><span>2008</span></article>`;
  const movies = parseFlixLatamSearch(html, BASE, 'movie');
  assert.equal(movies.length, 2);
  assert.equal(movies[0].slug, 'inception-Kb044Y');
  assert.equal(movies[0].title, 'Inception');
  assert.equal(movies[0].year, 2010);
  const series = parseFlixLatamSearch(html, BASE, 'series');
  assert.equal(series.length, 1);
  assert.equal(series[0].slug, 'breaking-bad-Zz99Yy');
});

test('extractFlixLatamEpisodeUrl finds the exact DooPlay season/episode link', () => {
  const html = `<div id="seasons"><div class="se-c"><div class="se-q"><span class="se-t">1</span></div>
    <div class="se-a"><ul class="episodios">
      <li><div class="numerando">1 - 1</div><div class="episodiotitle"><a href="/episodio/breaking-bad-s1e1">Pilot</a></div></li>
      <li><div class="numerando">1 - 2</div><div class="episodiotitle"><a href="/episodio/breaking-bad-s1e2">Cat's in the Bag</a></div></li>
    </ul></div></div></div>`;
  const url = extractFlixLatamEpisodeUrl(html, 'https://flixlatam.com/serie/breaking-bad', 1, 2);
  assert.equal(url, 'https://flixlatam.com/episodio/breaking-bad-s1e2');
  // Wrong episode → null.
  assert.equal(extractFlixLatamEpisodeUrl(html, 'https://flixlatam.com/serie/breaking-bad', 2, 1), null);
});

test('extractFlixLatamPlayerIframes prefers lazy player URLs over placeholder iframe src values', () => {
  const html = `<div class="pframe"><iframe src="about:blank" data-src="https://embed69.org/f/tt0133093/" loading="lazy"></iframe></div>`;
  assert.deepEqual(
    extractFlixLatamPlayerIframes(html, 'https://flixlatam.com/pelicula/matrix'),
    ['https://embed69.org/f/tt0133093/'],
  );
});

test('extractFlixLatamPlayerIframes normalizes pframe players and skips related-title frames', () => {
  const html = `
    <div class="pframe"><iframe src="https://xupalace.org/embed.php?customid=tt1375666"></iframe></div>
    <div id="single_relacionados"><iframe src="https://embed69.org/f/tt9999999/"></iframe></div>`;
  const frames = extractFlixLatamPlayerIframes(html, 'https://flixlatam.com/pelicula/inception');
  assert.deepEqual(frames, ['https://embed69.org/f/tt1375666/']);
});

test('resolveFlixLatamStreams prioritizes live embed69 mirror and falls back to /vidurl/ when embed69 misses', async (t) => {
  const dataLinkHtml = `<html><script>var dataLink=[
    {"video_language":"LAT","sortedEmbeds":[{"link":"https://cdn.test/inception/master.m3u8","servername":"FlixLatam"}]}
  ];</script></html>`;
  const requests = [];
  t.mock.method(globalThis, 'fetch', (url) => {
    const u = new URL(url);
    requests.push(`${u.host}${u.pathname}`);
    if (u.host === 'embed69.org') {
      return Promise.resolve(new Response(dataLinkHtml, { status: 200, headers: { 'content-type': 'text/html' } }));
    }
    return Promise.resolve(new Response('', { status: 404 }));
  });

  const streams = await resolveFlixLatamStreams(
    { type: 'movie', imdbId: 'tt1375666', title: 'Inception', originalTitle: 'Inception', year: 2010 },
    { flixlatamBaseUrl: BASE, providerTimeoutMs: 12_000 },
  );
  assert.equal(streams.length, 1);
  assert.equal(streams[0].provider, 'FlixLatam');
  assert.equal(streams[0].url, 'https://cdn.test/inception/master.m3u8');
  assert.equal(streams[0].format, 'hls');
  assert.equal(normalizeLanguage(streams[0].language).code, 'LAT');
  assert.equal(requests[0], 'embed69.org/f/tt1375666/');

  // When embed69 returns 404, fallback to /vidurl/ still works
  const fallbackReqs = [];
  t.mock.method(globalThis, 'fetch', (url) => {
    const u = new URL(url);
    fallbackReqs.push(`${u.host}${u.pathname}`);
    if (u.pathname.startsWith('/vidurl/')) {
      return Promise.resolve(new Response(dataLinkHtml, { status: 200, headers: { 'content-type': 'text/html' } }));
    }
    return Promise.resolve(new Response('', { status: 404 }));
  });
  const fbStreams = await resolveFlixLatamStreams(
    { type: 'movie', imdbId: 'tt1375666', title: 'Inception', originalTitle: 'Inception', year: 2010 },
    { flixlatamBaseUrl: BASE, providerTimeoutMs: 12_000 },
  );
  assert.equal(fbStreams.length, 1);
  assert.ok(fallbackReqs.some((r) => r.includes('/vidurl/tt1375666')));
});

test('resolveFlixLatamStreams rejects incomplete series episodes', async () => {
  assert.deepEqual(await resolveFlixLatamStreams({ type: 'series', imdbId: 'tt0903747', title: 'Breaking Bad', season: 1 }, {}), []);
});
