import crypto from 'node:crypto';

const PACKER_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

function encodeBaseN(num, radix) {
  if (num === 0) return '0';
  let n = num;
  let out = '';
  while (n > 0) {
    out = PACKER_ALPHABET[n % radix] + out;
    n = Math.floor(n / radix);
  }
  return out;
}

/**
 * Unpack all Dean Edwards p,a,c,k,e,d/r blocks in a script/HTML string
 * purely by token substitution (never executes eval).
 */
export function unpackAllDeanEdwards(source) {
  const input = String(source || '');
  if (!input.includes('function(p,a,c,k,e,')) return [];

  const startRe = /function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)/g;
  const paramsRe =
    /\}\s*\(\s*(['"])([\s\S]*?)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])([\s\S]*?)\5\s*\.\s*split\s*\(\s*['"]\|['"]\s*\)/;

  const outputs = [];
  let match;
  while ((match = startRe.exec(input)) !== null) {
    const tail = input.slice(match.index);
    const params = paramsRe.exec(tail);
    if (!params) continue;

    const payload = params[2]
      .replace(/\\'/g, "'")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
    const radix = Number.parseInt(params[3], 10) || 36;
    const count = Number.parseInt(params[4], 10) || 0;
    const symtab = params[6].split('|');

    if (radix < 2 || radix > PACKER_ALPHABET.length || count <= 0 || count > 20000) {
      continue;
    }

    const dict = new Map();
    const limit = Math.min(count, symtab.length);
    for (let i = 0; i < limit; i++) {
      const token = encodeBaseN(i, radix);
      dict.set(token, symtab[i] || token);
    }

    const unpacked = payload.replace(/\b\w+\b/g, (tok) => (dict.has(tok) ? dict.get(tok) : tok));
    if (unpacked) outputs.push(unpacked);
  }
  return outputs;
}

/**
 * Decode JuicyCodes.Run("<base64>") blocks used by Paulinito player.
 */
export function decodeJuicyCodes(html) {
  const input = String(html || '');
  const re = /JuicyCodes\.Run\(\s*(['"])([A-Za-z0-9+/=\s_-]+)\1\s*\)/g;
  const decoded = [];
  let m;
  while ((m = re.exec(input)) !== null) {
    try {
      const raw = m[2].replace(/[^A-Za-z0-9+/=_-]/g, '').replace(/-/g, '+').replace(/_/g, '/');
      if (!raw) continue;
      const padded = raw.padEnd(Math.ceil(raw.length / 4) * 4, '=');
      const text = Buffer.from(padded, 'base64').toString('utf8');
      if (text) decoded.push(text);
    } catch {
      // Ignore malformed base64
    }
  }
  return decoded;
}

/**
 * Unescape JSON/HTML-encoded strings and join simple JS string concatenations.
 */
export function unescapeSource(raw) {
  let s = String(raw || '');
  for (let pass = 0; pass < 3; pass++) {
    const prev = s;
    s = s
      .replace(/\\u\{([0-9a-f]{1,6})\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})/gi, (m, br, u4, x2) => {
        try {
          return String.fromCodePoint(Number.parseInt(br ?? u4 ?? x2, 16));
        } catch {
          return m;
        }
      })
      .replace(/&#x([0-9a-f]{1,6});/gi, (m, hx) => {
        try {
          return String.fromCodePoint(Number.parseInt(hx, 16));
        } catch {
          return m;
        }
      })
      .replace(/&#(\d{1,7});/g, (m, dec) => {
        try {
          return String.fromCodePoint(Number.parseInt(dec, 10));
        } catch {
          return m;
        }
      })
      .replace(/&sol;/gi, '/')
      .replace(/&colon;/gi, ':')
      .replace(/&period;/gi, '.')
      .replace(/&quest;/gi, '?')
      .replace(/&equals;/gi, '=')
      .replace(/&num;/gi, '#')
      .replace(/&quot;/gi, '"')
      .replace(/&apos;/gi, "'")
      .replace(/&amp;/gi, '&')
      .replace(/\\\//g, '/')
      .replace(/\\(["'`])/g, '$1');
    if (s === prev) break;
  }
  return s.replace(/(["'`])\s*\+\s*(["'`])/g, '');
}

/**
 * Decode Base64 payloads embedded in HTML/JS that look like URLs or player configs.
 */
export function decodeBase64Payloads(raw, maxPayloads = 40) {
  const input = String(raw || '');
  const re = /(?:^|[^A-Za-z0-9+/_-])([A-Za-z0-9+/_-]{20,}={0,2})(?=$|[^A-Za-z0-9+/_-])/g;
  const results = [];
  const seen = new Set();
  let m;
  while ((m = re.exec(input)) !== null && results.length < maxPayloads) {
    const cand = m[1];
    if (cand.length > 65536 || seen.has(cand)) continue;
    seen.add(cand);
    try {
      const b64 = cand.replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, '=');
      const val = Buffer.from(padded, 'base64').toString('utf8');
      if (/(?:https?:|\/\/|\.m3u8|\.mp4|sources|file)/i.test(val)) {
        results.push(val);
      }
    } catch {
      // Ignore invalid base64
    }
  }
  return results;
}

/**
 * Solve Embed69 / FlixLatam Proof-of-Work challenge and return 32-byte AES key.
 */
export function solvePow(challenge, difficulty, salt) {
  const target = '0'.repeat(Math.max(0, difficulty));
  const maxIter = 5_000_000;
  for (let i = 0; i < maxIter; i++) {
    const h = crypto.createHash('sha256').update(`${challenge}${i}`).digest('hex');
    if (h.startsWith(target)) {
      return crypto.createHash('sha256').update(`${challenge}${i}${salt}`).digest();
    }
  }
  return null;
}

export function decryptAesCbc(encryptedB64, aesKey) {
  try {
    const raw = Buffer.from(encryptedB64, 'base64');
    if (raw.length <= 16) return null;
    const iv = raw.subarray(0, 16);
    const ct = raw.subarray(16);
    const decipher = crypto.createDecipheriv('aes-256-cbc', aesKey, iv);
    const out = Buffer.concat([decipher.update(ct), decipher.final()]);
    return out.toString('utf8');
  } catch {
    return null;
  }
}

export function decodeDotBase64Link(linkWithDots) {
  try {
    const parts = String(linkWithDots || '').split('.');
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, '=');
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded);
    if (parsed && typeof parsed.link === 'string' && parsed.link.startsWith('http')) {
      return parsed.link;
    }
    const m = decoded.match(/"link"\s*:\s*"([^"]+)"/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function extractBalancedJsonArray(text, startIdx) {
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return text.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

/**
 * Solve Anubis proof-of-work challenge (used by embed69.org):
 * finds the smallest nonce >= 0 such that SHA-256(randomData + nonce) has
 * `difficulty` leading hex zeros (each hex digit = 4 bits).
 */
export function solveAnubisChallenge(randomData, difficulty) {
  const diff = Number(difficulty);
  if (!randomData || !Number.isFinite(diff) || diff < 0 || diff > 7) return null;
  const fullBytes = Math.floor(diff / 2);
  const halfByte = diff % 2 !== 0;
  const maxIter = 5_000_000;

  for (let nonce = 0; nonce < maxIter; nonce++) {
    const digest = crypto.createHash('sha256').update(`${randomData}${nonce}`, 'utf8').digest();
    let valid = true;
    for (let i = 0; i < fullBytes; i++) {
      if (digest[i] !== 0) {
        valid = false;
        break;
      }
    }
    if (valid && halfByte && (digest[fullBytes] >> 4) !== 0) valid = false;
    if (valid) return { hash: digest.toString('hex'), nonce };
  }
  return null;
}

export function extractAnubisChallenge(html) {
  const m = String(html || '').match(/<script[^>]+id=["']anubis_challenge["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try {
    const parsed = JSON.parse(m[1]);
    const ch = parsed?.challenge || parsed;
    if (!ch?.randomData || ch.difficulty === undefined || !ch?.id) return null;
    return {
      id: String(ch.id),
      randomData: String(ch.randomData),
      difficulty: Number(ch.difficulty),
    };
  } catch {
    return null;
  }
}

function resolveEmbedCandidateUrl(rawUrl, baseUrl = '', allowRelative = false) {
  const clean = String(rawUrl || '').replace(/`/g, '').trim();
  if (!clean || /^(?:javascript:|about:|data:|mailto:|#)/i.test(clean)) return null;
  if (/^https?:\/\//i.test(clean)) return clean;
  if (clean.startsWith('//')) {
    try {
      return new URL(clean, baseUrl || 'https://embed69.org/').href;
    } catch {
      return `https:${clean}`;
    }
  }
  if (!allowRelative || !baseUrl) return null;
  try {
    const resolved = new URL(clean, baseUrl).href;
    return /^https?:\/\//i.test(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

function inferOdLanguage(prefixHtml, tagAttrs = '', extraArgs = '') {
  const attrLang = tagAttrs.match(/\bdata-lang(?:uage)?\s*=\s*['"]([^'"]+)['"]/i)?.[1] || '';
  const hint = `${attrLang} ${extraArgs}`;
  if (/sub|vose|ingl/i.test(hint)) return 'SUB';
  if (/cast|esp|spa/i.test(hint)) return 'ESP';
  if (/lat|mex/i.test(hint)) return 'LAT';

  const windowHtml = String(prefixHtml || '').slice(-2000);
  const odMatches = [...windowHtml.matchAll(/\bOD_(LAT|ESP|CAST|SUB|1|2|3)\b/gi)];
  if (odMatches.length > 0) {
    const last = odMatches[odMatches.length - 1][1].toUpperCase();
    if (last === 'SUB' || last === '3') return 'SUB';
    if (last === 'ESP' || last === 'CAST' || last === '2') return 'ESP';
    if (last === 'LAT' || last === '1') return 'LAT';
  }
  return 'LAT';
}

const SKIP_EMBED_SERVER_RE = /^(?:download|descargar|1fichier|mega|mediafire|uptobox)$/i;

/**
 * Parse Embed69 / Xupalace / FlixLatam player HTML and extract all embed server URLs.
 * Supports:
 *   1) Current Embed69 key derivation: SHA-256(LINK_CHALLENGE + LINK_SALT)
 *   2) Legacy PoW key derivation: SHA-256(POW_CHALLENGE + nonce + POW_SALT)
 *   3) Dot-base64 JWT-like payloads (a.<base64>.c)
 *   4) .ODDIV / onclick="go_to_playerVast('...')" & "go_to_player('...')" server lists
 */
export function resolveEmbed69Html(html, baseUrl = '') {
  const input = String(html || '');

  const aesKeys = [];
  const linkChallenge = input.match(/LINK_CHALLENGE\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const linkSalt = input.match(/LINK_SALT\s*=\s*['"]([^'"]+)['"]/)?.[1];
  if (linkChallenge && linkSalt) {
    aesKeys.push(crypto.createHash('sha256').update(`${linkChallenge}${linkSalt}`, 'utf8').digest());
  }

  const cMatch = input.match(/POW_CHALLENGE\s*=\s*['"]([^'"]+)['"]/);
  const dMatch = input.match(/POW_DIFFICULTY\s*=\s*(\d+)/);
  const sMatch = input.match(/POW_SALT\s*=\s*['"]([^'"]+)['"]/);
  if (cMatch && dMatch && sMatch) {
    const difficulty = Number.parseInt(dMatch[1], 10);
    if (Number.isFinite(difficulty) && difficulty >= 0 && difficulty <= 7) {
      const powKey = solvePow(cMatch[1], difficulty, sMatch[1]);
      if (powKey) aesKeys.push(powKey);
    }
  }

  let dataLink = [];
  const dlMatch = input.match(/dataLink\s*=\s*\[/);
  if (dlMatch) {
    const arrStart = dlMatch.index + dlMatch[0].length - 1;
    const rawArr = extractBalancedJsonArray(input, arrStart);
    if (rawArr) {
      try {
        dataLink = JSON.parse(rawArr);
      } catch {
        dataLink = [];
      }
    }
  }

  const servers = [];
  const seen = new Set();
  const pushServer = (url, host, language) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    servers.push({
      url,
      host: host || 'Unknown',
      language: language || 'LAT',
    });
  };

  // Case 1: `dataLink` array (AES-CBC / dot-base64 / direct URL)
  for (const item of dataLink) {
    const lang = String(item?.video_language || '').toUpperCase();
    const embeds = Array.isArray(item?.sortedEmbeds) ? item.sortedEmbeds : [];
    for (const embed of embeds) {
      const link = String(embed?.link || '').trim();
      const servername = String(embed?.servername || 'Unknown').trim();
      if (!link || SKIP_EMBED_SERVER_RE.test(servername)) continue;

      let resolved = resolveEmbedCandidateUrl(link, baseUrl, false);
      if (!resolved && link.split('.').length === 3) {
        resolved = resolveEmbedCandidateUrl(decodeDotBase64Link(link), baseUrl, false);
      }
      if (!resolved) {
        for (const key of aesKeys) {
          const plain = decryptAesCbc(link, key);
          if (plain) {
            const candidate = resolveEmbedCandidateUrl(plain, baseUrl, false);
            if (candidate) {
              resolved = candidate;
              break;
            }
          }
        }
      }

      if (resolved) {
        pushServer(resolved, servername, lang);
      }
    }
  }

  // Case 2: `.ODDIV` / `onclick="go_to_playerVast('...')"` or `go_to_player('...')`
  const onclickTagRe = /<([a-z0-9]+)\b([^>]*?\bonclick\s*=\s*(["'])([\s\S]*?)\3[^>]*)>([\s\S]*?)<\/\1>/gi;
  let tagMatch;
  while ((tagMatch = onclickTagRe.exec(input)) !== null) {
    const [, , tagAttrs, , onclickCode, innerHtml] = tagMatch;
    const fnMatch = onclickCode.match(/go_to_player(?:Vast)?\s*\(\s*['"]([^'"]+)['"]([^)]*)\)/i);
    if (!fnMatch) continue;

    const resolved = resolveEmbedCandidateUrl(fnMatch[1], baseUrl, true);
    if (!resolved) continue;

    const spanText = innerHtml
      .match(/<span\b[^>]*>([\s\S]*?)<\/span>/i)?.[1]
      ?.replace(/<[^>]+>/g, '')
      .trim();
    const attrServer = tagAttrs.match(/\bdata-(?:server|name)\s*=\s*['"]([^'"]+)['"]/i)?.[1]?.trim();
    let servername = spanText || attrServer || '';
    if (!servername) {
      try {
        servername = new URL(resolved).hostname.replace(/^www\./i, '').split('.')[0] || 'Unknown';
      } catch {
        servername = 'Unknown';
      }
    }
    if (SKIP_EMBED_SERVER_RE.test(servername)) continue;

    const lang = inferOdLanguage(input.slice(0, tagMatch.index), tagAttrs, fnMatch[2] || '');
    pushServer(resolved, servername, lang);
  }

  return servers;
}

export function rot13(input) {
  return String(input || '').replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

/**
 * Decode CineHDPlus intermediary hidden input `vid` (base64 -> rot13 -> http(s) URL).
 */
export function decodeCineHDVidPayload(rawVid) {
  const clean = String(rawVid || '').trim();
  if (!clean) return null;
  try {
    const b64 = clean.replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, '=');
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    const url = rot13(decoded).trim();
    return /^https?:\/\//i.test(url) ? url : null;
  } catch {
    return null;
  }
}

const VOE_REPL_TOKENS = ['@$', '^^', '~@', '%?', '*~', '!!', '#&'];

/**
 * Decrypt modern VOE F7 JSON payload embedded inside <script type="application/json">["..."]</script>
 */
export function decryptVoeF7Payload(encoded) {
  try {
    let step = rot13(encoded);
    for (const tok of VOE_REPL_TOKENS) {
      step = step.split(tok).join('_');
    }
    step = step.replace(/_/g, '');
    const b1 = Buffer.from(step, 'base64').toString('utf8');
    let shifted = '';
    for (let i = 0; i < b1.length; i++) {
      shifted += String.fromCharCode(b1.charCodeAt(i) - 3);
    }
    const reversed = shifted.split('').reverse().join('');
    const b2 = Buffer.from(reversed, 'base64').toString('utf8');
    return JSON.parse(b2);
  } catch {
    return null;
  }
}

export function extractVoeFromHtml(html) {
  const m = String(html || '').match(
    /<script[^>]+type=["']application\/json["'][^>]*>\s*\[\s*"([^"]+)"\s*\]\s*<\/script>/i,
  );
  if (!m) return null;
  return decryptVoeF7Payload(m[1]);
}

export function solveAltchaChallenge(challengeJson) {
  try {
    const node = typeof challengeJson === 'string' ? JSON.parse(challengeJson) : challengeJson;
    const algorithm = String(node?.algorithm || 'SHA-256');
    if (algorithm.toUpperCase() !== 'SHA-256') return null;
    const challenge = String(node?.challenge || '');
    const salt = String(node?.salt || '');
    const maxNumber = Math.min(Number(node?.maxnumber || 100000), 1_000_000);
    const signature = String(node?.signature || '');
    if (!challenge || !salt || !signature) return null;

    for (let n = 0; n <= maxNumber; n++) {
      const hex = crypto.createHash('sha256').update(`${salt}${n}`).digest('hex');
      if (hex === challenge) {
        const payload = { algorithm, challenge, number: n, salt, signature };
        return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Decrypt Byse / Filemoon AES-256-GCM playback payload.
 */
export function decryptBysePlayback(ivB64Url, payloadB64Url, keyParts) {
  try {
    if (!Array.isArray(keyParts) || keyParts.length < 2) return null;
    const decodeUrlB64 = (s) => {
      const fixed = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
      const padded = fixed.padEnd(Math.ceil(fixed.length / 4) * 4, '=');
      return Buffer.from(padded, 'base64');
    };

    const keyBytes = Buffer.concat([decodeUrlB64(keyParts[0]), decodeUrlB64(keyParts[1])]);
    const ivBytes = decodeUrlB64(ivB64Url);
    const fullBytes = decodeUrlB64(payloadB64Url);
    if (fullBytes.length <= 16) return null;

    // WebCrypto AES-GCM appends the 16-byte auth tag at the end of ciphertext
    const ciphertext = fullBytes.subarray(0, fullBytes.length - 16);
    const authTag = fullBytes.subarray(fullBytes.length - 16);

    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBytes, ivBytes);
    decipher.setAuthTag(authTag);
    let plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    if (plain.startsWith('\uFEFF')) plain = plain.slice(1);
    const root = JSON.parse(plain);
    const sources = Array.isArray(root?.sources) ? root.sources : [];
    const url = sources[0]?.url;
    return typeof url === 'string' && url.trim() ? url.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Evaluate simple JS string concatenation with .substring(a[, b]) used by Streamtape.
 */
export function evaluateJsConcatSubstrings(expr) {
  try {
    const parts = [];
    let cur = '';
    let quote = null;
    for (let i = 0; i < expr.length; i++) {
      const ch = expr[i];
      if (quote) {
        cur += ch;
        if (ch === quote && expr[i - 1] !== '\\') quote = null;
      } else if (ch === "'" || ch === '"') {
        quote = ch;
        cur += ch;
      } else if (ch === '+') {
        parts.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) parts.push(cur.trim());
    if (parts.length === 0) return null;

    let out = '';
    for (const part of parts) {
      const qIdx = part.search(/['"]/);
      if (qIdx < 0) return null;
      const q = part[qIdx];
      const qEnd = part.indexOf(q, qIdx + 1);
      if (qEnd < 0) return null;
      let val = part.slice(qIdx + 1, qEnd);
      const tail = part.slice(qEnd + 1);
      const subRe = /\.\s*substring\s*\(\s*(\d+)(?:\s*,\s*(\d+))?\s*\)/g;
      let sm;
      while ((sm = subRe.exec(tail)) !== null) {
        const start = Number.parseInt(sm[1], 10);
        const end = sm[2] !== undefined ? Number.parseInt(sm[2], 10) : undefined;
        if (start < 0 || start > val.length) return null;
        val = end !== undefined ? val.slice(start, Math.min(Math.max(end, start), val.length)) : val.slice(start);
      }
      out += val;
    }
    return out || null;
  } catch {
    return null;
  }
}
