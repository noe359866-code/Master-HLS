import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  decodeCineHDVidPayload,
  decodeDotBase64Link,
  decodeJuicyCodes,
  decryptAesCbc,
  decryptBysePlayback,
  decryptVoeF7Payload,
  evaluateJsConcatSubstrings,
  extractAnubisChallenge,
  resolveEmbed69Html,
  rot13,
  solveAnubisChallenge,
  solvePow,
  unpackAllDeanEdwards,
} from '../src/utils/crypto.js';

test('unpackAllDeanEdwards decodes packed JS without eval', () => {
  const packed = `eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('0 1="2://3.4/5.6";',7,7,'var|file|https|cdn|example|master|m3u8'.split('|'),0,{}))`;
  const unpacked = unpackAllDeanEdwards(packed);
  assert.equal(unpacked.length, 1);
  assert.match(unpacked[0], /https:\/\/cdn\.example\/master\.m3u8/);
});

test('decodeJuicyCodes extracts base64-encoded player config', () => {
  const inner = `jwplayer("v").setup({sources:[{file:"https://spark.9bg.net/abc/video.m3u8"}]});`;
  const b64 = Buffer.from(inner, 'utf8').toString('base64');
  const html = `<script>JuicyCodes.Run("${b64}");</script>`;
  const decoded = decodeJuicyCodes(html);
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0], inner);
});

test('resolveEmbed69Html solves PoW + AES-CBC and dot-base64 links', () => {
  const challenge = 'testchal';
  const salt = 'testsalt';
  const aesKey = solvePow(challenge, 2, salt);
  assert.ok(aesKey instanceof Buffer);
  assert.equal(aesKey.length, 32);

  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', aesKey, iv);
  const encrypted = Buffer.concat([
    iv,
    cipher.update('https://morencius.com/embed/abc123', 'utf8'),
    cipher.final(),
  ]).toString('base64');

  const dotPayload = Buffer.from(JSON.stringify({ link: 'https://voe.sx/e/xyz987' }), 'utf8').toString('base64url');
  const dotLink = `hdr.${dotPayload}.sig`;

  const html = `
    <script>
      const POW_CHALLENGE = '${challenge}';
      const POW_DIFFICULTY = 2;
      const POW_SALT = '${salt}';
      const dataLink = [
        {
          "video_language": "LAT",
          "sortedEmbeds": [
            { "servername": "vidhide", "link": "${encrypted}" },
            { "servername": "voe", "link": "${dotLink}" },
            { "servername": "download", "link": "https://mega.nz/file/ignored" }
          ]
        }
      ];
    </script>
  `;

  const servers = resolveEmbed69Html(html);
  assert.equal(servers.length, 2);
  assert.equal(servers[0].url, 'https://morencius.com/embed/abc123');
  assert.equal(servers[0].host, 'vidhide');
  assert.equal(servers[0].language, 'LAT');
  assert.equal(servers[1].url, 'https://voe.sx/e/xyz987');
  assert.equal(servers[1].host, 'voe');
});

test('resolveEmbed69Html decrypts modern LINK_CHALLENGE + LINK_SALT links and solves Anubis PoW', () => {
  const linkChallenge = 'modern_chal_2026';
  const linkSalt = 'modern_salt_2026';
  const key = crypto.createHash('sha256').update(`${linkChallenge}${linkSalt}`, 'utf8').digest();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([
    iv,
    cipher.update('`https://mivalyo.com/embed/modern123`', 'utf8'),
    cipher.final(),
  ]).toString('base64');

  const html = `
    <script>
      const LINK_CHALLENGE = '${linkChallenge}';
      const LINK_SALT = '${linkSalt}';
      let dataLink = [
        {
          "video_language": "ESP",
          "sortedEmbeds": [
            { "servername": "vidhide", "link": "${encrypted}" }
          ]
        }
      ];
    </script>
  `;

  const servers = resolveEmbed69Html(html);
  assert.equal(servers.length, 1);
  assert.equal(servers[0].url, 'https://mivalyo.com/embed/modern123');
  assert.equal(servers[0].language, 'ESP');

  const anubisHtml = `<script id="anubis_challenge">{"challenge":{"id":"ch-1","randomData":"seed42","difficulty":2}}</script>`;
  const extracted = extractAnubisChallenge(anubisHtml);
  assert.deepEqual(extracted, { id: 'ch-1', randomData: 'seed42', difficulty: 2 });
  const solved = solveAnubisChallenge(extracted.randomData, extracted.difficulty);
  assert.ok(solved);
  assert.ok(solved.hash.startsWith('00'));
});

test('decodeDotBase64Link handles malformed input gracefully', () => {
  assert.equal(decodeDotBase64Link('not-three-parts'), null);
  assert.equal(decryptAesCbc('invalid', Buffer.alloc(32)), null);
});

test('decryptVoeF7Payload decrypts obfuscated VOE JSON payload', () => {
  const payloadObj = { source: 'https://cdn.voe.sx/hls/master.m3u8', direct_access_url: 'https://cdn.voe.sx/video.mp4' };
  const b2 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64');
  const reversed = b2.split('').reverse().join('');
  let shifted = '';
  for (let i = 0; i < reversed.length; i++) {
    shifted += String.fromCharCode(reversed.charCodeAt(i) + 3);
  }
  const b1 = Buffer.from(shifted, 'utf8').toString('base64');
  // Insert replacement token and apply rot13 (rot13 is its own inverse)
  const withTok = `${b1.slice(0, 4)}@$${b1.slice(4)}`;
  const encoded = withTok.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });

  const decoded = decryptVoeF7Payload(encoded);
  assert.deepEqual(decoded, payloadObj);
});

test('decryptBysePlayback decrypts AES-256-GCM Filemoon/Byse playback JSON', () => {
  const p1 = crypto.randomBytes(16);
  const p2 = crypto.randomBytes(16);
  const key = Buffer.concat([p1, p2]);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = JSON.stringify({ sources: [{ url: 'https://cdn.byse.sx/hls/playlist.m3u8' }] });
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final(), cipher.getAuthTag()]);

  const url = decryptBysePlayback(
    iv.toString('base64url'),
    enc.toString('base64url'),
    [p1.toString('base64url'), p2.toString('base64url')],
  );
  assert.equal(url, 'https://cdn.byse.sx/hls/playlist.m3u8');
});

test('evaluateJsConcatSubstrings resolves Streamtape botlink expressions', () => {
  const expr = `'//streamtape.com/get_' + ('xxvideo?id=123'.substring(2))`;
  assert.equal(evaluateJsConcatSubstrings(expr), '//streamtape.com/get_video?id=123');
});

test('decodeCineHDVidPayload decodes base64 + rot13 intermediary vid payload', () => {
  const target = 'https://voe.sx/e/test12345';
  const encoded = Buffer.from(rot13(target), 'utf8').toString('base64');
  assert.equal(decodeCineHDVidPayload(encoded), target);
  assert.equal(decodeCineHDVidPayload('not-valid-url'), null);
});

test('resolveEmbed69Html extracts .ODDIV go_to_playerVast / go_to_player links and skips 1fichier/download', () => {
  const html = `
    <div class="ODDIV">
      <div class="OD_1 OD_LAT">
        <li onclick="go_to_playerVast('//streamwish.to/e/lat123', 1)">
          <span>streamwish</span><p>Stream Multicalidad</p>
        </li>
        <li onclick="go_to_player('/embed/vox-mirror')">
          <span>vox</span><p>Stream HD</p>
        </li>
        <li onclick="go_to_playerVast('https://1fichier.com/?xyz', 1)">
          <span>1fichier</span><p>Descarga Directa</p>
        </li>
      </div>
      <div class="OD_2 OD_ESP">
        <li onclick="go_to_playerVast('https://mivalyo.com/embed/esp456', 2)">
          <span>vidhide</span>
        </li>
      </div>
      <div class="OD_3 OD_SUB">
        <li onclick="go_to_playerVast('https://filemoon.sx/e/sub789', 3)">
          <span>filemoon</span>
        </li>
      </div>
    </div>
  `;

  const servers = resolveEmbed69Html(html, 'https://embed69.moe/f/tt0903747-1x01/');
  assert.deepEqual(servers, [
    { url: 'https://streamwish.to/e/lat123', host: 'streamwish', language: 'LAT' },
    { url: 'https://embed69.moe/embed/vox-mirror', host: 'vox', language: 'LAT' },
    { url: 'https://mivalyo.com/embed/esp456', host: 'vidhide', language: 'ESP' },
    { url: 'https://filemoon.sx/e/sub789', host: 'filemoon', language: 'SUB' },
  ]);
});

