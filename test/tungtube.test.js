import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  buildTungTubePlayBody,
  buildTungTubeStreamsUrl,
  buildTungTubeSubtitleSearchUrl,
  buildTungTubeTitleUrl,
  detectTungTubeAudioLanguage,
  mergeTungTubeCandidates,
  parseTungTubePlayResponse,
  parseTungTubeSubtitleSearch,
  pickTungTubeCandidates,
  resolveTungTubeStreams,
  tungTubeEpisodeMatch,
  tungTubeTitleMatch,
} from '../src/providers/tungtube.js';
import { getBaseConfig } from '../src/config.js';
import {
  extractAudioLanguageCodes,
  filterCandidatesByAudioLanguage,
  matchesAudioLanguage,
  normalizeLanguageValue,
} from '../src/utils/languages.js';
import { normalizeLanguage } from '../src/utils/stream.js';
import { enabledProviderNames } from '../src/providers/index.js';
import './helpers/hosts.js';

const MOVIE = { type: 'movie', tmdbId: '550', imdbId: 'tt0133093', title: 'Fixture', originalTitle: 'Fixture', year: 2024 };
const SERIES = { type: 'series', tmdbId: '550', imdbId: 'tt0903747', title: 'Fixture', originalTitle: 'Fixture', season: 1, episode: 2, year: 2024 };
const hash = (number) => Number(number).toString(16).padStart(40, '0');
const item = (number, title, extra = {}) => ({
  info_hash: hash(number),
  magnet: `magnet:?xt=urn:btih:${hash(number)}`,
  cached: true,
  exact: true,
  quality: '1080p',
  title,
  ...extra,
});
const allowAll = () => true;

async function fixture(t, handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    handler(req, res, requests);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { base: `http://127.0.0.1:${server.address().port}`, requests };
}

async function requestBody(req) {
  let value = '';
  for await (const chunk of req) value += chunk;
  return value;
}

test('TungTube routes preserve TMDB movie/series IDs and exact season/episode', () => {
  assert.equal(
    buildTungTubeStreamsUrl(MOVIE),
    'https://media.tung.download/api/streams/movie/550?hevc=1',
  );
  assert.equal(
    buildTungTubeStreamsUrl(SERIES),
    'https://media.tung.download/api/streams/tv/550?hevc=1&season=1&episode=2',
  );
  assert.equal(buildTungTubeTitleUrl(SERIES), 'https://media.tung.download/api/title/tv/550');
  assert.equal(buildTungTubeStreamsUrl({ ...SERIES, season: 0, episode: 1 }),
    'https://media.tung.download/api/streams/tv/550?hevc=1&season=0&episode=1');
  assert.equal(buildTungTubeStreamsUrl({ ...SERIES, episode: 0 }), null);
  assert.equal(buildTungTubeStreamsUrl({ ...MOVIE, tmdbId: '../550' }), null);

  const body = buildTungTubePlayBody(item(1, 'Fixture.S01E02.1080p.WEB-DL.TUR.mp4'), SERIES);
  assert.deepEqual(body, {
    info_hash: hash(1),
    magnet: `magnet:?xt=urn:btih:${hash(1)}`,
    label: 'Fixture.S01E02.1080p.WEB-DL.TUR.mp4',
    direct: true,
    tmdb: 550,
    media: 'tv',
    hevc: 1,
    season: 1,
    episode: 2,
  });
  assert.equal(buildTungTubePlayBody({ ...item(1, 'Fixture'), cached: false, owned: false }, MOVIE), null);
  assert.equal(buildTungTubePlayBody({ ...item(1, 'Fixture'), magnet: 'https://attacker.example/' }, MOVIE), null);
});

test('TungTube candidate selection is bounded only after audio filtering', () => {
  const items = Array.from({ length: 9 }, (_, index) => item(index + 1,
    `Fixture.2024.1080p.WEB-DL.${index < 7 ? 'ENG' : 'TUR'}.mp4`, { quality: index === 8 ? '720p' : '1080p' }));
  items.push(item(20, 'Fixture.2024.1080p.WEB-DL.TUR.mp4', { cached: false, owned: false }));
  items.push({ ...item(21, 'Fixture.2024.1080p.WEB-DL.TUR.mp4'), info_hash: 'not-a-hash' });
  const selected = pickTungTubeCandidates({ items }, { audioLanguage: 'tur' });
  assert.equal(selected.length, 2);
  assert.ok(selected.every((candidate) => candidate.title.includes('.TUR.')));
  assert.ok(selected.every((candidate) => candidate.cached === true || candidate.owned === true));
  assert.equal(pickTungTubeCandidates({ items }, { audioLanguage: 'all' }).length, 6);
});

test('audio language evidence distinguishes regional Spanish, dual and other languages', () => {
  const cases = [
    ['Fixture.2024.1080p.WEB-DL.LAT.mp4', 'LAT', ['LAT']],
    ['Fixture.2024.1080p.WEB-DL.CAST.mp4', 'CAST', ['CAST']],
    ['Fixture.2024.1080p.WEB-DL.ESP.mp4', 'ESP', ['ESP']],
    ['Fixture.2024.1080p.WEB-DL.ENG.mp4', 'ENG', ['ENG']],
    ['Fixture.2024.1080p.WEB-DL.TUR.mp4', 'TUR', ['TUR']],
    ['Fixture.2024.1080p.WEB-DL.RUS.mp4', 'RUS', ['RUS']],
    ['Fixture.2024.1080p.WEB-DL.FRA.mp4', 'FRA', ['FRA']],
    ['Fixture.2024.1080p.WEB-DL.LAT.ENG.mp4', 'DUAL', ['LAT', 'ENG']],
    ['Fixture.2024.1080p.WEB-DL.LAT.ENG.TUR.mp4', 'MULTI', ['LAT', 'ENG', 'TUR']],
  ];
  for (const [file, language, codes] of cases) {
    const detected = detectTungTubeAudioLanguage({ title: file }, file);
    assert.equal(detected.language, language, file);
    assert.deepEqual(detected.audioLanguages, codes, file);
  }
  assert.equal(detectTungTubeAudioLanguage({ title: 'The Italian Job.2024.1080p.WEB-DL.mp4' }, 'The Italian Job.2024.1080p.WEB-DL.mp4').language, 'No identificado');
  assert.equal(detectTungTubeAudioLanguage({ title: 'Dual.2024.1080p.WEB-DL.mp4' }, 'Dual.2024.1080p.WEB-DL.mp4').language, 'No identificado');
  assert.equal(detectTungTubeAudioLanguage({ contentLanguage: ['en'], subtitles: [{ lang: 'tr' }], title: 'Fixture.2024.1080p.WEB-DL.mp4' }, 'Fixture.2024.1080p.WEB-DL.mp4').language, 'No identificado');
  assert.equal(detectTungTubeAudioLanguage({ title: 'Fixture.2024.1080p.WEB-DL.HEVC.AAC.mp4' }, 'Fixture.2024.1080p.WEB-DL.HEVC.AAC.mp4').language, 'No identificado');
  assert.deepEqual(extractAudioLanguageCodes('The Italian Job'), []);
  assert.deepEqual(extractAudioLanguageCodes('en-US'), ['ENG']);
  assert.deepEqual(extractAudioLanguageCodes('es-419'), ['LAT']);
  assert.deepEqual(extractAudioLanguageCodes('Español Latino'), ['LAT']);

  assert.equal(normalizeLanguageValue('ESP').code, 'ESP');
  assert.equal(normalizeLanguage('ESP').code, 'CAST');
  assert.equal(normalizeLanguage('VO').code, 'SUB');
  assert.equal(normalizeLanguage('JAP').code, 'SUB');
  assert.equal(normalizeLanguage('original').code, 'SUB');
  assert.equal(normalizeLanguageValue('TUR').code, 'TUR');
  assert.equal(normalizeLanguageValue('RUS').code, 'RUS');

  const dual = { language: 'DUAL', audioLanguages: ['LAT', 'ENG'] };
  assert.equal(matchesAudioLanguage(dual, 'lat'), true);
  assert.equal(matchesAudioLanguage(dual, 'eng'), true);
  assert.equal(matchesAudioLanguage(dual, 'tur'), false);
  assert.equal(matchesAudioLanguage({ language: 'No identificado', audioLanguages: [] }, 'unknown'), true);
  assert.equal(matchesAudioLanguage({ language: 'No identificado', audioLanguages: [] }, 'lat'), false);
  assert.equal(matchesAudioLanguage({ language: 'TEMPLATE' }, 'unknown'), true);
  assert.equal(matchesAudioLanguage({ language: 'TEMPLATE' }, 'other'), false);
  assert.equal(matchesAudioLanguage({ language: 'NLD', audioLanguages: ['NLD'] }, 'nld'), true);
  assert.equal(matchesAudioLanguage({ language: 'NLD', audioLanguages: ['NLD'] }, 'other'), true);
  assert.equal(matchesAudioLanguage({ language: 'TUR', audioLanguages: ['TUR'] }, 'other'), true,
    'other is an aggregate and may overlap a dedicated language filter');
  assert.equal(matchesAudioLanguage({ language: 'ENG', audioLanguages: ['ENG'] }, 'other'), false);
  assert.equal(matchesAudioLanguage({ language: 'DUAL', audioLanguages: ['LAT', 'ENG'] }, 'other'), false);
  assert.equal(matchesAudioLanguage({ language: 'MULTI', audioLanguages: ['LAT', 'ENG', 'TUR'] }, 'other'), true);
  assert.equal(matchesAudioLanguage({ language: 'ESP' }, 'cast'), true,
    'legacy provider ESP retains its Castilian meaning');
  assert.equal(matchesAudioLanguage({ language: 'ESP', audioLanguages: ['ESP'] }, 'esp'), true,
    'canonical TungTube ESP remains unspecified Spanish');
  assert.equal(matchesAudioLanguage({ language: 'ESP', audioLanguages: ['ESP'] }, 'cast'), false);
  assert.deepEqual(filterCandidatesByAudioLanguage([dual, { language: 'TUR', audioLanguages: ['TUR'] }], 'tur').map((x) => x.language), ['TUR']);
});

test('TungTube title and episode checks reject known wrong files and ambiguous episodes', () => {
  assert.equal(tungTubeTitleMatch('Fixture.2024.1080p.mp4', MOVIE), true);
  assert.equal(tungTubeTitleMatch('Other.2024.1080p.mp4', MOVIE), false);
  assert.equal(tungTubeTitleMatch('Fixture.2020.1080p.mp4', MOVIE), false);
  assert.equal(tungTubeTitleMatch('Fixture.2023.1080p.mp4', MOVIE), true);
  assert.equal(tungTubeEpisodeMatch('Fixture.S01E02.1080p.mp4', SERIES), true);
  assert.equal(tungTubeEpisodeMatch('Fixture.S01E01.1080p.mp4', SERIES), false);
  assert.equal(tungTubeEpisodeMatch('Fixture.S02E02.1080p.mp4', SERIES), false);
  assert.equal(tungTubeEpisodeMatch('Fixture.S01E01E02.1080p.mp4', SERIES), true);
  assert.equal(tungTubeEpisodeMatch('Fixture.S01E01E03.1080p.mp4', SERIES), false);
  assert.equal(tungTubeEpisodeMatch('Fixture.S01E01-E03.1080p.mp4', SERIES), true);
  assert.equal(tungTubeEpisodeMatch('Fixture.S01E03-E04.1080p.mp4', SERIES), false);
  assert.equal(tungTubeEpisodeMatch('Fixture.1x02.1080p.mp4', SERIES), true);
  assert.equal(tungTubeEpisodeMatch('Fixture.1.Sezon.2.Bölüm.1080p.mp4', SERIES), true);
  assert.equal(tungTubeEpisodeMatch('Fixture.sezon-1-bolum-2.1080p.mp4', SERIES), true);
  assert.equal(tungTubeEpisodeMatch('Fixture.S01.1080p.mp4', SERIES), null);
});

test('TungTube play parser accepts only safe direct formats and verifies the served file', () => {
  const requested = item(1, 'Fixture.S01E02.1080p.WEB-DL.ENG.mp4');
  const actual = item(2, 'Fixture.S01E02.1080p.WEB-DL.TUR.mp4');
  const payload = {
    state: 'ready',
    url: 'https://v.tung.download/fixture/Fixture.S01E02.1080p.WEB-DL.TUR.mp4',
    file: 'Fixture.S01E02.1080p.WEB-DL.TUR.mp4',
    mime: 'video/mp4',
    raced: hash(2),
    torrent_id: 'torrent-1',
    subtitles: [{ id: 'subtitle-1', name: 'Turkish' }],
  };
  const candidate = parseTungTubePlayResponse(payload, requested, SERIES, {
    actualItem: actual,
    allowUrl: allowAll,
    allowSubtitleUrl: allowAll,
  });
  assert.ok(candidate);
  assert.equal(candidate.format, 'mp4');
  assert.equal(candidate.language, 'TUR');
  assert.deepEqual(candidate.audioLanguages, ['TUR']);
  assert.equal(candidate.subtitles[0].lang, 'tur');
  assert.equal(JSON.stringify(candidate).includes('magnet:'), false);
  assert.equal(JSON.stringify(candidate).includes(hash(1)), false);
  for (const key of ['state', 'file', 'mime', 'raced', 'torrent_id', 'size', 'info_hash', 'magnet']) {
    assert.equal(Object.hasOwn(candidate, key), false, `raw play field ${key} must not survive candidate construction`);
  }

  assert.equal(parseTungTubePlayResponse({ ...payload, file: 'Fixture.S01E01.1080p.WEB-DL.TUR.mp4', url: 'https://v.tung.download/Fixture.S01E01.1080p.WEB-DL.TUR.mp4' }, requested, SERIES, { actualItem: actual, allowUrl: allowAll }), null);
  assert.equal(parseTungTubePlayResponse({ ...payload, file: 'Fixture.S01.1080p.WEB-DL.TUR.mp4' }, requested, SERIES, { actualItem: actual, allowUrl: allowAll }), null);
  assert.equal(parseTungTubePlayResponse({ ...payload, file: 'Other.S01E02.1080p.WEB-DL.TUR.mp4' }, requested, SERIES, { actualItem: actual, allowUrl: allowAll }), null);
  const mkv = parseTungTubePlayResponse({ ...payload, file: 'Fixture.S01E02.1080p.WEB-DL.TUR.mkv', url: 'https://v.tung.download/Fixture.S01E02.1080p.WEB-DL.TUR.mkv', mime: 'video/x-matroska' }, requested, SERIES, { actualItem: actual, allowUrl: allowAll });
  assert.equal(mkv.format, 'mkv');
  const mkvWithContradictoryMime = parseTungTubePlayResponse({ ...payload, file: 'Fixture.S01E02.1080p.WEB-DL.TUR.mkv', url: 'https://v.tung.download/Fixture.S01E02.1080p.WEB-DL.TUR.mkv', mime: 'video/mp4' }, requested, SERIES, { actualItem: actual, allowUrl: allowAll });
  assert.equal(mkvWithContradictoryMime.format, 'mkv');
  const extensionlessMkv = parseTungTubePlayResponse({ ...payload, file: 'Fixture.S01E02.1080p.WEB-DL.TUR', url: 'https://v.tung.download/play/fixture', mime: 'video/x-matroska' }, requested, SERIES, { actualItem: actual, allowUrl: allowAll });
  assert.equal(extensionlessMkv.format, 'mkv');
  const queryMkv = parseTungTubePlayResponse({ ...payload, file: 'Fixture.S01E02.1080p.WEB-DL.TUR', url: 'https://v.tung.download/play/fixture?format=mkv', mime: '' }, requested, SERIES, { actualItem: actual, allowUrl: allowAll });
  assert.equal(queryMkv.format, 'mkv', 'the legacy hint parser must not block shared MKV query classification');
  const queryAvi = parseTungTubePlayResponse({ ...payload, file: 'Fixture.S01E02.1080p.WEB-DL.TUR', url: 'https://v.tung.download/play/fixture?format=avi', mime: '' }, requested, SERIES, { actualItem: actual, allowUrl: allowAll });
  assert.equal(queryAvi, null, 'MKV support must not open TungTube to other containers');
  assert.equal(parseTungTubePlayResponse({ ...payload, state: 'processing' }, requested, SERIES, { actualItem: actual, allowUrl: allowAll }), null);

  const hls = parseTungTubePlayResponse({
    ...payload,
    url: 'https://v.tung.download/Fixture.S01E02.1080p.WEB-DL.TUR.m3u8',
    file: 'Fixture.S01E02.1080p.WEB-DL.TUR.m3u8',
    mime: 'application/vnd.apple.mpegurl',
    raced: '',
    subtitles: [],
  }, requested, SERIES, { actualItem: actual, allowUrl: allowAll });
  assert.equal(hls.format, 'hls');
  const contradictoryMime = parseTungTubePlayResponse({
    ...payload,
    url: 'https://v.tung.download/Fixture.S01E02.1080p.WEB-DL.TUR.m3u8',
    file: 'Fixture.S01E02.1080p.WEB-DL.TUR.m3u8',
    mime: 'video/mp4',
    raced: '',
    subtitles: [],
  }, requested, SERIES, { actualItem: actual, allowUrl: allowAll });
  assert.equal(contradictoryMime.format, 'hls',
    'final URL classification is authoritative when the API MIME conflicts with the served file');
});

test('TungTube deduplicates transitive URL/file bridges without serializing served-file identity', () => {
  const makeCandidate = (url, file, language, subtitle, torrentId = 'torrent-shared') => {
    const requested = item(1, file);
    const candidate = parseTungTubePlayResponse({
      state: 'ready',
      url,
      file,
      mime: 'video/mp4',
      torrent_id: torrentId,
      size: 1000,
      subtitles: [{ id: subtitle, url: `https://media.tung.download/api/subs/get/${subtitle}`, lang: language }],
      magnet: 'magnet:?xt=urn:btih:must-not-leak',
      raced: hash(99),
    }, requested, MOVIE, { actualItem: requested, allowUrl: allowAll, allowSubtitleUrl: allowAll });
    assert.ok(candidate);
    return candidate;
  };
  const fileA = 'Fixture.2024.1080p.WEB-DL.ENG.mp4';
  const fileB = 'Fixture.2024.1080p.WEB-DL.TUR.mp4';
  const a = makeCandidate('https://v.tung.download/a.mp4', fileA, 'eng', 'a');
  const b = makeCandidate('https://v.tung.download/b.mp4', fileB, 'tur', 'b');
  // The bridge shares A's URL and B's served-file identity. Merging only the
  // first match would incorrectly leave B as a second output candidate.
  const bridge = makeCandidate('https://v.tung.download/a.mp4', fileB, 'tur', 'bridge');
  const identity = Object.getOwnPropertyDescriptor(a, 'servedFileKey');
  assert.equal(identity.enumerable, false);
  assert.equal(Object.keys(a).includes('servedFileKey'), false);
  assert.equal(JSON.stringify(a).includes('servedFileKey'), false);
  assert.equal(JSON.stringify(a).includes('torrent-shared'), false);
  assert.equal(JSON.stringify(a).includes('must-not-leak'), false);
  assert.equal({ ...a }.servedFileKey, undefined, 'a plain spread does not silently disclose the internal key');

  const merged = mergeTungTubeCandidates([a, b, bridge]);
  assert.equal(merged.length, 1, 'URL and file matches must form one transitive group');
  assert.equal(merged[0].servedFileKey, bridge.servedFileKey, 'the merge restores the non-enumerable identity');
  assert.deepEqual(new Set(merged[0].subtitles.map((track) => track.url)), new Set([
    'https://media.tung.download/api/subs/get/a',
    'https://media.tung.download/api/subs/get/b',
    'https://media.tung.download/api/subs/get/bridge',
  ]));
  assert.equal(JSON.stringify(merged).includes('torrent-shared'), false);

  const otherTorrent = makeCandidate('https://v.tung.download/other.mp4', fileA, 'eng', 'other', 'torrent-other');
  assert.equal(mergeTungTubeCandidates([a, otherTorrent]).length, 2,
    'the same filename under a different torrent is not automatically the same served file');
});

test('TungTube subtitle search keeps IMDb/episode scope separate from audio', () => {
  const url = buildTungTubeSubtitleSearchUrl(SERIES, 'Fixture.S01E02.1080p.WEB-DL.TUR.mp4');
  const parsed = new URL(url);
  assert.equal(parsed.pathname, '/api/subs/search');
  assert.equal(parsed.searchParams.get('imdb'), 'tt0903747');
  assert.equal(parsed.searchParams.get('season'), '1');
  assert.equal(parsed.searchParams.get('episode'), '2');
  assert.equal(parsed.searchParams.get('release'), 'Fixture.S01E02.1080p.WEB-DL.TUR.mp4');
  assert.equal(buildTungTubeSubtitleSearchUrl({ ...SERIES, imdbId: 'not-imdb' }), null);

  const tracks = parseTungTubeSubtitleSearch([
    { id: 'one', lang: 'Turkish', name: 'Fixture S01E02 Turkish' },
    { id: 'two', lang: 'English', name: 'Fixture S01E02 English' },
    { id: 'pack', lang: 'English', name: 'Fixture Season 1 Complete' },
    { id: 'one', lang: 'Turkish', name: 'duplicate' },
  ], SERIES);
  assert.deepEqual(tracks.map((track) => track.url), [
    'https://media.tung.download/api/subs/get/one',
    'https://media.tung.download/api/subs/get/two',
  ]);
  assert.deepEqual(tracks.map((track) => track.lang), ['tur', 'eng']);
  assert.equal(detectTungTubeAudioLanguage({ title: 'Fixture.S01E02.1080p.WEB-DL.mp4', subtitles: tracks }, 'Fixture.S01E02.1080p.WEB-DL.mp4').language, 'No identificado');
});

test('TungTube resolver performs bounded same-origin play and never emits torrent credentials', async (t) => {
  const requested = item(1, 'Fixture.S01E02.1080p.WEB-DL.ENG.mp4');
  const turkish = item(2, 'Fixture.S01E02.1080p.WEB-DL.TUR.mp4', { quality: '720p' });
  let playBody = null;
  const server = await fixture(t, async (req, res) => {
    if (req.url.startsWith('/api/streams/tv/550')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ items: [requested, turkish] }));
      return;
    }
    if (req.url.startsWith('/api/title/tv/550')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ title: 'Fixture', year: 2024 }));
      return;
    }
    if (req.url === '/api/play' && req.method === 'POST') {
      playBody = JSON.parse(await requestBody(req));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        state: 'ready',
        url: 'https://v.tung.download/Fixture.S01E02.1080p.WEB-DL.TUR.mp4',
        file: 'Fixture.S01E02.1080p.WEB-DL.TUR.mp4',
        mime: 'video/mp4',
      }));
      return;
    }
    res.writeHead(404).end();
  });
  const config = {
    ...getBaseConfig({}),
    tungtubeBaseUrl: server.base,
    providerTimeoutMs: 5000,
    audioLanguage: 'tur',
    verifyStreams: false,
    mediaHostAllowlist: 'v.tung.download:video',
  };
  const streams = await resolveTungTubeStreams(SERIES, config);
  assert.equal(streams.length, 1);
  assert.equal(streams[0].language, 'TUR');
  assert.equal(playBody.season, 1);
  assert.equal(playBody.episode, 2);
  assert.equal(playBody.tmdb, 550);
  assert.equal(playBody.media, 'tv');
  assert.equal(JSON.stringify(streams).includes('magnet:'), false);
  assert.equal(JSON.stringify(streams).includes(hash(1)), false);
  assert.equal(server.requests.filter((request) => request.url === '/api/play').length, 1,
    'the English candidate must be filtered before the play-attempt cap');
});

test('TungTube applies the subtitle role to tracks discovered after play', async (t) => {
  const file = 'Fixture.2024.1080p.WEB-DL.TUR.mp4';
  const requested = item(1, file);
  let base = '';
  let subtitleHits = 0;
  const server = await fixture(t, async (req, res) => {
    const url = new URL(req.url, base);
    if (url.pathname === '/api/streams/movie/550') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ items: [requested] }));
      return;
    }
    if (url.pathname === '/api/title/movie/550') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ title: 'Fixture', year: 2024 }));
      return;
    }
    if (url.pathname === '/api/play' && req.method === 'POST') {
      await requestBody(req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        state: 'ready',
        url: `https://v.tung.download/${file}`,
        file,
        mime: 'video/mp4',
        torrent_id: 'torrent-1',
        subtitles: [],
      }));
      return;
    }
    if (url.pathname === '/api/subs/search') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ id: 'es', url: `${base}/subs/es.vtt`, lang: 'spa' }]));
      return;
    }
    if (url.pathname === '/subs/es.vtt') {
      subtitleHits += 1;
      res.writeHead(200, { 'Content-Type': 'text/vtt' });
      res.end('WEBVTT\n\n00:00.000 --> 00:01.000\nFixture\n');
      return;
    }
    res.writeHead(404).end();
  });
  base = server.base.replace('127.0.0.1', 'localhost');
  const config = {
    ...getBaseConfig({}),
    tungtubeBaseUrl: base,
    providerTimeoutMs: 5000,
    audioLanguage: 'tur',
    strictMediaHostAllowlist: true,
    mediaHostAllowlist: 'localhost:api,v.tung.download:video',
    verifyStreams: false,
  };
  const restricted = await resolveTungTubeStreams(MOVIE, config);
  assert.equal(restricted.length, 1, 'rejecting a subtitle host must not reject the video');
  assert.deepEqual(restricted[0].subtitles, []);
  assert.equal(subtitleHits, 0, 'a denied subtitle URL must not be contacted');

  const separated = await resolveTungTubeStreams(MOVIE, {
    ...config,
    mediaHostAllowlist: 'localhost:api|subtitle,v.tung.download:video',
  });
  assert.equal(separated.length, 1);
  assert.deepEqual(separated[0].subtitles.map((track) => track.url), [`${base}/subs/es.vtt`]);
  assert.equal(subtitleHits, 1, 'the subtitle role admits the VTT without granting it a video role');
});

test('TungTube is not exposed or registered as an addon provider', () => {
  const config = getBaseConfig({ ENABLE_TUNG_TUBE: '1' });
  assert.equal(Object.hasOwn(config, 'enableTungTube'), false);
  assert.deepEqual(enabledProviderNames(config), ['MovieMaster', 'LaMovie', 'PelisJuanita', 'CinemaOS']);
  assert.equal(enabledProviderNames({ ...config, enableTungTube: true }).includes('TungTube'), false);
});
