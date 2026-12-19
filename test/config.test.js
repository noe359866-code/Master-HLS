import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getBaseConfig,
  getPublicBaseUrl,
  parseFormats,
  parseStremioId,
  parseStreamSources,
} from '../src/config.js';
import { decodeUserConfig, encodeUserConfig, normalizeUserConfig } from '../src/userconfig.js';

test('parseStremioId películas IMDb y TMDB', () => {
  assert.deepEqual(parseStremioId('movie', 'tt0137523').imdbId, 'tt0137523');
  assert.equal(parseStremioId('movie', 'tmdb:550').tmdbId, '550');
  assert.equal(parseStremioId('movie', 'tmdb:movie:550').tmdbId, '550');
  assert.equal(parseStremioId('movie', 'tt0137523:1:1'), null);
});

test('parseStremioId series exige temporada y episodio', () => {
  const t = parseStremioId('series', 'tt0903747:1:3');
  assert.equal(t.season, 1);
  assert.equal(t.episode, 3);
  assert.equal(t.canonicalId, 'tt0903747:1:3');
  assert.equal(parseStremioId('series', 'tmdb:1396:2:1').tmdbId, '1396');
  assert.equal(parseStremioId('series', 'tt0903747'), null);
  assert.equal(parseStremioId('series', 'tt0903747:1'), null);
  assert.equal(parseStremioId('movie', 'invalid'), null);
});

test('parseFormats valida y deduplica', () => {
  assert.deepEqual(parseFormats('hls,MP4,mp4,torrent'), ['hls', 'mp4']);
  assert.deepEqual(parseFormats(''), ['hls', 'mp4', 'mkv', 'dash', 'webm']);
  assert.deepEqual(parseFormats(['dash']), ['dash']);
});

test('parseStreamSources descarta entradas inválidas', () => {
  const sources = parseStreamSources(
    '[{"name":"a","baseUrl":"https://fuente.example.com/"},{"baseUrl":"bad"},42]',
  );
  assert.deepEqual(sources, [{ name: 'a', baseUrl: 'https://fuente.example.com' }]);
  assert.deepEqual(parseStreamSources('no-json'), []);
});

test('dominio Beamup: host público e interno se reconstruyen igual', () => {
  const config = getBaseConfig({});
  const hash = '0123456789ab';
  const internal = { headers: { host: `${hash}-fanpelis-stremio` }, socket: {} };
  const pub = { headers: { host: `${hash}-fanpelis-stremio.baby-beamup.club` }, socket: {} };
  const expected = `https://${hash}-fanpelis-stremio.baby-beamup.club`;
  assert.equal(getPublicBaseUrl(internal, config), expected);
  assert.equal(getPublicBaseUrl(pub, config), expected);
});

test('PUBLIC_URL tiene prioridad sobre el Host', () => {
  const config = getBaseConfig({ PUBLIC_URL: 'https://custom.example.com/' });
  const req = { headers: { host: '127.0.0.1:7000' }, socket: {} };
  assert.equal(getPublicBaseUrl(req, config), 'https://custom.example.com');
});

test('userconfig round-trip y límites', () => {
  const base = getBaseConfig({});
  const encoded = encodeUserConfig({ formats: ['hls', 'mp4'], maxStreams: 99, verify: false });
  const decoded = decodeUserConfig(encoded, base);
  assert.deepEqual(decoded.formats, ['hls', 'mp4']);
  assert.equal(decoded.maxStreams, 15);
  assert.equal(decoded.verify, false);
  assert.deepEqual(decodeUserConfig('basura!!!', base), normalizeUserConfig(null, base));
});
