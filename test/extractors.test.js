import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { extractMediaUrlsFromText, extractStreamsFromEmbed } from '../src/extractors/hosts.js';
import { classifyMediaUrl } from '../src/utils/stream.js';

test('classifyMediaUrl accepts direct HLS, MP4 and MKV but rejects other destinations', () => {
  assert.equal(classifyMediaUrl('https://cdn.example.com/hls/master.m3u8?token=abc'), 'hls');
  assert.equal(classifyMediaUrl('https://cdn.example.com/video/movie.mp4?e=123'), 'mp4');
  assert.equal(classifyMediaUrl('https://cdn.example.com/video/movie.mkv?e=123'), 'mkv');
  assert.equal(classifyMediaUrl('https://cdn.example.com/stream', 'application/x-mpegURL'), 'hls');
  assert.equal(classifyMediaUrl('https://cdn.example.com/stream', 'video/x-matroska'), 'mkv');
  assert.equal(classifyMediaUrl('https://streamtape.com/get_video?id=abc&stream=1'), 'mp4');

  // Must reject non-media destinations and unsupported containers.
  assert.equal(classifyMediaUrl('https://mega.nz/file/abc'), null);
  assert.equal(classifyMediaUrl('https://cdn.example.com/movie.avi'), null);
  assert.equal(classifyMediaUrl('https://morencius.com/embed/abc.html'), null);
  assert.equal(classifyMediaUrl('https://paulinito.com/player/xyz/'), null);
  assert.equal(classifyMediaUrl('https://cdn.example.com/thumb/thumbnail.vtt'), null);
  assert.equal(classifyMediaUrl('https://cdn.example.com/Big_Buck_Bunny.mp4'), null);
});

test('extractMediaUrlsFromText discovers structured and quoted MKV sources', () => {
  const results = extractMediaUrlsFromText(`
    <script type="application/json">{"sources":[{"file":"/movie.mkv","type":"video/x-matroska"}]}</script>
    <script>const backup = "https://cdn.example.com/backup.mkv?token=1";</script>
    <script>const ignored = "https://cdn.example.com/movie.avi";</script>
  `, 'https://player.example.com/embed/1');
  assert.equal(results.length, 2);
  assert.ok(results.every((result) => result.format === 'mkv'));
  assert.deepEqual(new Set(results.map((result) => result.url)), new Set([
    'https://player.example.com/movie.mkv',
    'https://cdn.example.com/backup.mkv?token=1',
  ]));
});

test('extractMediaUrlsFromText reads nested JSON sources, relative HLS, escaped URLs and HTML media attributes', () => {
  const html = `
    <script type="application/json">
      {"player":{"sources":[
        {"src":"/watch/master.txt?sig=abc","type":"application/vnd.apple.mpegurl","label":"1080p"},
        {"file":"https:\\/\\/cdn.example.test\\/movie.mp4?token=a\\u0026b=2","type":"video/mp4","quality":"720p"}
      ]}}
    </script>
    <video><source src="/assets/embed.mp4" type="video/mp4" label="480p"></video>
    <script>const poster = "https://user:password@cdn.example.test/private.mp4";</script>
  `;
  const results = extractMediaUrlsFromText(html, 'https://player.example.test/embed/1');
  assert.deepEqual(results.map(({ url, format, quality }) => ({ url, format, quality })), [
    { url: 'https://player.example.test/watch/master.txt?sig=abc', format: 'hls', quality: '1080p' },
    { url: 'https://cdn.example.test/movie.mp4?token=a&b=2', format: 'mp4', quality: '720p' },
    { url: 'https://player.example.test/assets/embed.mp4', format: 'mp4', quality: '480p' },
  ]);
});

test('extractMediaUrlsFromText finds HLS and MP4 from packed JS and ignores non-media', () => {
  const html = `
    <script>
      var poster = "https://image.tmdb.org/t/p/w500/abc.jpg";
      var subs = "https://cdn.example.com/sub.srt";
      var playerConfig = {
        file: "https://cdn.example.com/live/master.m3u8?t=999",
        backup: "https://cdn.example.com/backup/video.mp4"
      };
    </script>
  `;
  const results = extractMediaUrlsFromText(html, 'https://example.com/');
  assert.equal(results.length, 2);
  assert.equal(results[0].format, 'hls');
  assert.equal(results[0].url, 'https://cdn.example.com/live/master.m3u8?t=999');
  assert.equal(results[1].format, 'mp4');
  assert.equal(results[1].url, 'https://cdn.example.com/backup/video.mp4');
});

test('extractStreamsFromEmbed resolves Paulinito JuicyCodes player with subtitles', async (t) => {
  const jwHtml = `
    <script>
    jwplayer("video_player").setup({
      sources: [{"file":"https://spark.9bg.net/F1OVoiq44j/WvFb4065jaj/video.m3u8","label":"HD","type":"application/x-mpegURL"}],
      tracks: [
        {"file":"https://spark.9bg.net/sub/es.srt","label":"SUB-1","kind":"captions"},
        {"file":"https://spark.9bg.net/thumb/thumbnail.vtt","kind":"thumbnails"}
      ]
    });
    </script>
  `;
  const b64 = Buffer.from(jwHtml, 'utf8').toString('base64');

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<script>JuicyCodes.Run("${b64}");</script>`);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  const streams = await extractStreamsFromEmbed(`http://127.0.0.1:${port}/player/x4KVpo/`, {
    host: 'Paulinito',
    language: 'LAT',
    referer: 'https://pelis182.net/',
  });

  assert.equal(streams.length, 1);
  assert.equal(streams[0].format, 'hls');
  assert.equal(streams[0].url, 'https://spark.9bg.net/F1OVoiq44j/WvFb4065jaj/video.m3u8');
  assert.equal(streams[0].subtitles.length, 1);
  assert.equal(streams[0].subtitles[0].url, 'https://spark.9bg.net/sub/es.srt');
});
