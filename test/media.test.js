import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectFormat, isAllowedStreamUrl, isPrivateHost, qualityFromText } from '../src/media.js';

test('detectFormat por extensión', () => {
  assert.equal(detectFormat('https://cdn.example.com/movie/index.m3u8?token=1'), 'hls');
  assert.equal(detectFormat('https://cdn.example.com/movie.mp4'), 'mp4');
  assert.equal(detectFormat('https://cdn.example.com/movie.m4v'), 'mp4');
  assert.equal(detectFormat('https://cdn.example.com/movie.mkv'), 'mkv');
  assert.equal(detectFormat('https://cdn.example.com/manifest.mpd'), 'dash');
  assert.equal(detectFormat('https://cdn.example.com/movie.webm'), 'webm');
  assert.equal(detectFormat('https://example.com/watch.html'), null);
});

test('detectFormat por content-type si la URL no trae extensión', () => {
  assert.equal(detectFormat('https://cdn.example.com/stream/123', 'application/vnd.apple.mpegurl'), 'hls');
  assert.equal(detectFormat('https://cdn.example.com/stream/123', 'application/dash+xml'), 'dash');
  assert.equal(detectFormat('https://cdn.example.com/stream/123', 'video/x-matroska'), 'mkv');
});

test('isAllowedStreamUrl rechaza magnets, torrents, embeds y privados', () => {
  assert.equal(isAllowedStreamUrl('https://cdn.example.com/a.mp4'), true);
  assert.equal(isAllowedStreamUrl('magnet:?xt=urn:btih:abc'), false);
  assert.equal(isAllowedStreamUrl('https://example.com/a.torrent'), false);
  assert.equal(isAllowedStreamUrl('http://127.0.0.1/a.mp4'), false);
  assert.equal(isAllowedStreamUrl('http://127.0.0.1/a.mp4', { allowPrivate: true }), true);
  assert.equal(isAllowedStreamUrl('https://user:pass@cdn.example.com/a.mp4'), false);
  assert.equal(isAllowedStreamUrl('no-es-url'), false);
});

test('isPrivateHost', () => {
  assert.equal(isPrivateHost('localhost'), true);
  assert.equal(isPrivateHost('192.168.1.5'), true);
  assert.equal(isPrivateHost('172.20.0.1'), true);
  assert.equal(isPrivateHost('8.8.8.8'), false);
  assert.equal(isPrivateHost('cdn.example.com'), false);
});

test('qualityFromText', () => {
  assert.match(qualityFromText('movie 1080p'), /1080p/);
  assert.match(qualityFromText('movie.UHD'), /2160p/);
  assert.equal(qualityFromText('movie'), '');
});
