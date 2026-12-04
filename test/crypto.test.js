import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  decodeJuicyCodes,
  decryptBysePlayback,
  decryptVoeF7Payload,
  evaluateJsConcatSubstrings,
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
