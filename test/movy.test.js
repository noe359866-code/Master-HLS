import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMovyUrl, candidateFromMovyUrl } from '../src/providers/movy.js';
import { getBaseConfig } from '../src/config.js';
import { buildManifest } from '../src/server.js';

test('Movy builds safe TMDB movie and episode playback URLs', () => {
  assert.equal(buildMovyUrl({ type: 'movie', tmdbId: '157336' }), 'https://www.movy.sx/movie/157336?play=true');
  assert.equal(buildMovyUrl({ type: 'series', tmdbId: '1396', season: 1, episode: 1 }), 'https://www.movy.sx/tv/1396/1/1?play=true');
  assert.equal(buildMovyUrl({ type: 'series', tmdbId: '1396', season: 1 }), null);
  assert.equal(buildMovyUrl({ type: 'movie', tmdbId: '1/../admin' }), null);
});

test('Movy accepts only direct HLS/MP4 media and ignores initialization or subtitle files', () => {
  const hls = candidateFromMovyUrl('https://moon.goldenkite.top/vd/abc/index-s1080p-v1-a1.m3u8?s=1');
  assert.equal(hls.format, 'hls');
  assert.equal(hls.provider, 'Movy');
  assert.equal(hls.quality, '1080p');
  assert.equal(hls.language, 'Audio original');
  assert.equal(candidateFromMovyUrl('https://moon.goldenkite.top/vd/abc/init-s1080p-v1-a1.mp4'), null);
  assert.equal(candidateFromMovyUrl('https://moon.goldenkite.top/vd/abc/seg-1-s1080p-v1-a1.m4s'), null);
  assert.equal(candidateFromMovyUrl('https://moon.goldenkite.top/subs/eng.vtt'), null);
  assert.equal(candidateFromMovyUrl('http://127.0.0.1/video.mp4'), null);
  assert.equal(candidateFromMovyUrl('https://moon.goldenkite.top/embed.html'), null);
});

test('core original-language sources and StreamFlix Spanish catalogs are enabled; legacy sources stay retired', () => {
  const config = getBaseConfig({});
  assert.equal(config.enableMovy, true);
  assert.equal(config.enableSevenMovies, true);
  assert.equal(config.enableFlyStream, true);
  assert.equal(config.enableAnimeLatam, true);
  assert.equal(config.enableAnimeFLV, true);
  assert.equal(config.enableFlixLatam, true);
  assert.equal(config.enableLatanime, true);
  for (const key of Object.keys(config)) {
    if (key.startsWith('enable') && !['enableMovy', 'enableSevenMovies', 'enableFlyStream', 'enableAnimeLatam', 'enableAnimeFLV', 'enableFlixLatam', 'enableLatanime'].includes(key)) {
      assert.equal(config[key], false);
    }
  }
  assert.equal(getBaseConfig({ ENABLE_ANIMELATAM: '0' }).enableAnimeLatam, false);
  assert.equal(getBaseConfig({ ENABLE_ANIMEFLV: '0' }).enableAnimeFLV, false);
  assert.equal(getBaseConfig({ ENABLE_FLIXLATAM: '0' }).enableFlixLatam, false);
  assert.equal(getBaseConfig({ ENABLE_LATANIME: '0' }).enableLatanime, false);
  assert.equal(getBaseConfig({ ENABLE_PELIS182: '1' }).enablePelis182, false);
  assert.equal(getBaseConfig({ ENABLE_FLYSTREAM: '0' }).enableFlyStream, false);
  const manifest = buildManifest(config);
  assert.match(manifest.description, /7 fuentes de vídeo/);
  const off = buildManifest({ ...config, enableMovy: false, enableSevenMovies: false, enableFlyStream: false, enableAnimeLatam: false, enableAnimeFLV: false, enableFlixLatam: false, enableLatanime: false });
  assert.match(off.description, /0 fuentes de vídeo/);
});
