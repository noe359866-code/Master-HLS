import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMovyUrl, candidateFromMovyUrl } from '../src/providers/movy.js';
import { getBaseConfig } from '../src/config.js';
import { enabledProviderNames } from '../src/providers/index.js';
import { buildManifest } from '../src/server.js';

test('Movy builds safe TMDB movie and episode playback URLs', () => {
  assert.equal(buildMovyUrl({ type: 'movie', tmdbId: '157336' }), 'https://www.movy.sx/movie/157336?play=true');
  assert.equal(buildMovyUrl({ type: 'series', tmdbId: '1396', season: 1, episode: 1 }), 'https://www.movy.sx/tv/1396/1/1?play=true');
  assert.equal(buildMovyUrl({ type: 'series', tmdbId: '1396', season: 1 }), null);
  assert.equal(buildMovyUrl({ type: 'movie', tmdbId: '1/../admin' }), null);
});

test('Movy accepts direct media and ignores initialization or subtitle files', () => {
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

test('only MovieMaster, LaMovie, PelisJuanita and CinemaOS are active by default', () => {
  const config = getBaseConfig({});
  assert.equal(config.enableMovieMaster, true);
  assert.equal(config.enableLaMovie, true);
  assert.equal(config.enablePelisJuanita, true);
  assert.deepEqual(enabledProviderNames(config), ['MovieMaster', 'LaMovie', 'PelisJuanita', 'CinemaOS']);
  assert.deepEqual(enabledProviderNames(getBaseConfig({
    ENABLE_MOVIEMASTER: '0', ENABLE_LAMOVIE: '0', ENABLE_PELISJUANITA: '0', ENABLE_CINEMAOS: '0',
    ENABLE_MOVY: '1', ENABLE_7MOVIES: '1', ENABLE_TUNG_TUBE: '1',
  })), []);
  for (const key of ['enableMovy', 'enableSevenMovies', 'enableTungTube', 'enableCineCalidad']) {
    assert.equal(Object.hasOwn(config, key), false, `${key} must not be exposed in config`);
  }
  const manifest = buildManifest(config);
  assert.match(manifest.description, /4 fuentes de vídeo/);
  const off = buildManifest({ ...config, enableMovieMaster: false, enableLaMovie: false, enablePelisJuanita: false, enableCinemaOS: false });
  assert.match(off.description, /0 fuentes de vídeo/);
});
