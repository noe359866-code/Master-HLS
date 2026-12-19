import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getBaseConfig, parseStremioId } from '../src/config.js';
import { normalizeUserConfig } from '../src/userconfig.js';
import { createServer } from 'node:http';
import { resolveStreams, resetProviderMetrics, archiveProvider } from '../src/providers.js';

test('orquestador: solo directos HLS/MP4, deduplica y ordena por calidad', async () => {
  resetProviderMetrics();
  const config = { ...getBaseConfig({}), enableArchive: false, streamSources: [] };
  const target = parseStremioId('movie', 'tt0137523');
  const fake = {
    name: 'fake',
    async resolve() {
      return [
        { url: 'https://cdn.example.com/fight-club/index.m3u8', title: 'Fight Club' },
        { url: 'https://cdn.example.com/fight-club/movie-1080p.mp4', title: 'Fight Club 1080p' },
        { url: 'https://cdn.example.com/fight-club/movie-1080p.mp4', title: 'duplicado' },
        { url: 'https://example.com/embed/fight-club.html', title: 'página embed' },
        { url: 'magnet:?xt=urn:btih:abc', title: 'torrent' },
        { url: 'https://cdn.example.com/fight-club/movie.mkv', title: 'MKV excluido por config' },
      ];
    },
  };

  const userConfig = normalizeUserConfig({ formats: ['hls', 'mp4'], maxStreams: 15, verify: false }, config);
  const streams = await resolveStreams(target, userConfig, config, {
    providers: [fake],
    hints: { title: 'Fight Club', year: 1999 },
    verify: false,
  });

  assert.equal(streams.length, 2);
  assert.match(streams[0].name, /MP4/);
  assert.match(streams[0].name, /1080p/);
  assert.match(streams[1].name, /HLS/);
  assert.ok(streams.every((s) => /^https:\/\//.test(s.url)));
});

test('orquestador: un proveedor que falla no rompe a los demás', async () => {
  resetProviderMetrics();
  const config = { ...getBaseConfig({}), enableArchive: false, streamSources: [] };
  const target = parseStremioId('movie', 'tmdb:550');
  const failing = {
    name: 'failing',
    async resolve() {
      throw new Error('boom');
    },
  };
  const working = {
    name: 'working',
    async resolve() {
      return [{ url: 'https://cdn.example.com/a.webm', title: 'A' }];
    },
  };

  const userConfig = normalizeUserConfig({ formats: ['webm'], maxStreams: 5, verify: false }, config);
  const streams = await resolveStreams(target, userConfig, config, {
    providers: [failing, working],
    hints: null,
    verify: false,
  });
  assert.equal(streams.length, 1);
  assert.match(streams[0].name, /WebM/);
});

test('verificación real: HLS válido y MP4 válido pasan, HTML disfrazado no', async () => {
  resetProviderMetrics();
  const mediaServer = createServer((req, res) => {
    if (req.url === '/list.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      return res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow.m3u8\n');
    }
    if (req.url === '/movie.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      return res.end(Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]));
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<html>no es un video</html>');
  });
  await new Promise((resolve) => mediaServer.listen(0, '127.0.0.1', resolve));
  const port = mediaServer.address().port;

  try {
    const config = {
      ...getBaseConfig({}),
      enableArchive: false,
      streamSources: [],
      verifyStreams: true,
      allowPrivateNetwork: true,
    };
    const target = parseStremioId('movie', 'tt0111161');
    const fake = {
      name: 'local',
      async resolve() {
        return [
          { url: `http://127.0.0.1:${port}/list.m3u8`, title: 'Playlist' },
          { url: `http://127.0.0.1:${port}/movie.mp4`, title: 'Película 720p' },
          { url: `http://127.0.0.1:${port}/movie.mp4?fake=1`, title: 'HTML disfrazado' },
        ];
      },
    };
    // El tercer enlace apunta al MP4 real por extensión pero el servidor
    // solo sirve HTML en rutas desconocidas; usa una ruta inexistente:
    fake.resolve = async () => [
      { url: `http://127.0.0.1:${port}/list.m3u8`, title: 'Playlist' },
      { url: `http://127.0.0.1:${port}/movie.mp4`, title: 'Película 720p' },
      { url: `http://127.0.0.1:${port}/nope.mp4`, title: 'HTML disfrazado' },
    ];

    const userConfig = normalizeUserConfig({ formats: ['hls', 'mp4'], maxStreams: 15, verify: true }, config);
    const streams = await resolveStreams(target, userConfig, config, {
      providers: [fake],
      hints: null,
      verify: true,
    });
    assert.equal(streams.length, 2);
    assert.ok(streams.some((s) => /HLS/.test(s.name)));
    assert.ok(streams.some((s) => /MP4/.test(s.name)));
  } finally {
    mediaServer.closeAllConnections?.();
    await new Promise((resolve) => mediaServer.close(resolve));
  }
});

test('archiveProvider mapea archivos directos de Internet Archive', async () => {
  const config = getBaseConfig({});
  const target = parseStremioId('movie', 'tt0017925');
  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.includes('/advancedsearch.php')) {
      return {
        ok: true,
        json: async () => ({
          response: { docs: [{ identifier: 'the_general_1926', title: 'The General', year: '1926' }] },
        }),
      };
    }
    if (u.includes('/metadata/')) {
      return {
        ok: true,
        json: async () => ({
          metadata: { language: 'English' },
          files: [
            { name: 'the_general.mp4', size: '700000000' },
            { name: 'the_general_sample.mp4', size: '5000000' },
            { name: 'filmstrip.xml', size: '1000' },
          ],
        }),
      };
    }
    throw new Error(`URL inesperada: ${u}`);
  };

  const candidates = await archiveProvider(
    target,
    { title: 'The General', year: 1926 },
    config,
    { fetchImpl: fakeFetch, timeoutMs: 1000 },
  );
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].url, 'https://archive.org/download/the_general_1926/the_general.mp4');
  assert.equal(candidates[0].source, 'archive.org');
});
