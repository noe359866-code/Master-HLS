import * as cheerio from 'cheerio';
import { extractStreamsFromEmbed } from '../extractors/hosts.js';
import { buildApiHeaders, buildBrowserHeaders, fetchJson, fetchWithTimeout, resolveUrl } from '../utils/http.js';
import { classifyMediaUrl } from '../utils/stream.js';
import {
  extractFromMovieMasterPlayerText,
  extractMovieMasterPageEmbeds,
  isMovieMasterDomain,
  resolvePlayerUrl,
  searchDemoCatalog,
} from './moviemaster.js';

const BASE_URL = 'https://ultrapelishd.com';
const API_BASE_URL = 'https://api.moviemaster.lat';
const ENCRYPTED_PAPI = 'https://api-encrypted.moviemaster.lat';

export const DEFAULT_ULTRAPELISHD_COOKIES = [
  { name: 'mm_mk', value: '044109deae459b51144f6108a625787a' },
  { name: 'mm_in', value: '1' },
  {
    name: 'mm_member',
    value: '9ca026a29af11039f9e4585af6cc7f53c8090b54efce24b7fcd14b6d1765e131',
  },
  { name: 'mmz_g_other', value: '1' },
];

export function formatCookieHeader(cookieInput) {
  if (!cookieInput) {
    return DEFAULT_ULTRAPELISHD_COOKIES.map((c) => `${c.name}=${c.value}`).join('; ');
  }
  if (typeof cookieInput === 'string') {
    const trimmed = cookieInput.trim();
    if (trimmed.startsWith('[')) {
      try {
        return formatCookieHeader(JSON.parse(trimmed));
      } catch {
        return trimmed;
      }
    }
    return trimmed;
  }
  if (Array.isArray(cookieInput)) {
    return cookieInput
      .filter((c) => c && c.name && c.value !== undefined)
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
  }
  return '';
}

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeAudioLabel(raw) {
  const clean = normalizeText(String(raw || '').replace(/^lp-/, ''));
  if (!clean) return 'Latino';
  if (/\b(?:cast|esp|espanol)\b/.test(clean)) return 'Castellano';
  if (/\b(?:sub|vose)\b/.test(clean)) return 'Subtitulado';
  if (/\b(?:lat|latam|latino)\b/.test(clean)) return 'Latino';
  return 'Latino';
}

function parseCookiePairs(cookieStr) {
  const map = new Map();
  for (const part of String(cookieStr || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      map.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
    }
  }
  return map;
}

function formatCookieMap(map) {
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function solveImunifySplash(html) {
  const text = String(html || '');
  if (!text.includes('wsidchk')) return null;

  const actionPath =
    /["'](\/z[0-9a-f]{20,60})["']/i.exec(text)?.[1] ||
    /<form[^>]+action=["'](\/z[0-9a-f]{20,60})["']/i.exec(text)?.[1];
  const passId = /name=["']id["'][^>]*value=["']([0-9a-f]{32})["']/i.exec(text)?.[1];
  const pdata =
    /=\s*["'](https?%3A%2F%2F[^"']+)["']/i.exec(text)?.[1] ||
    /name=["']pdata["'][^>]*value=["']([^"']+)["']/i.exec(text)?.[1];
  const ts = /name=["']ts["'][^>]*value=["'](\d{9,12})["']/i.exec(text)?.[1];

  const groups = [...text.matchAll(/\+\(\(([^()]+)\)\)/g)].map((m) =>
    (m[1].match(/!\+\[\]|!!\[\]/g) || []).length,
  );
  if (!actionPath || !passId || !pdata || !ts || groups.length < 2) return null;

  return `${actionPath}?${new URLSearchParams({
    wsidchk: String(groups[0] + groups[1]),
    pdata,
    id: passId,
    ts,
    cttl: '0',
  }).toString()}`;
}

async function fetchSite(url, { baseOrigin, cookieMap, referer, accept, timeoutMs = 8000 }) {
  let cur = url;
  for (let hop = 0; hop < 4; hop++) {
    const isSameOrigin = (() => {
      try {
        return new URL(cur).origin === baseOrigin;
      } catch {
        return false;
      }
    })();

    const headers = buildBrowserHeaders({
      Referer: referer || `${baseOrigin}/`,
      ...(accept ? { Accept: accept } : {}),
      ...(isSameOrigin && cookieMap.size ? { Cookie: formatCookieMap(cookieMap) } : {}),
    });

    const res = await fetchWithTimeout(cur, {
      headers,
      redirect: 'manual',
      timeoutMs,
      retries: 0,
    });

    if (isSameOrigin && res.headers) {
      const setCookies =
        typeof res.headers.getSetCookie === 'function'
          ? res.headers.getSetCookie()
          : res.headers.get('set-cookie')
            ? [res.headers.get('set-cookie')]
            : [];
      for (const sc of setCookies) {
        const first = String(sc || '').split(';')[0];
        const eq = first.indexOf('=');
        if (eq > 0) {
          const k = first.slice(0, eq).trim();
          const v = first.slice(eq + 1).trim();
          if (k && v && v !== 'deleted' && !(k === 'mm_member' && cookieMap.has(k))) {
            cookieMap.set(k, v);
          }
        }
      }
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers?.get?.('location');
      const next = resolveUrl(cur, loc || '');
      if (!next) break;
      cur = next;
      continue;
    }

    const text = await res.text();
    const splash = isSameOrigin ? solveImunifySplash(text) : null;
    if (splash) {
      await fetchSite(`${baseOrigin}${splash}`, {
        baseOrigin,
        cookieMap,
        referer: cur,
        timeoutMs,
      });
      continue;
    }

    return { ok: res.ok, status: res.status, text, url: cur };
  }
  return { ok: false, status: 0, text: '', url: cur };
}

function parseSuggestCandidates(payload, baseUrl) {
  const list = Array.isArray(payload?.titles) ? payload.titles : [];
  return list
    .map((item) => {
      const url = resolveUrl(baseUrl, item?.url || '');
      if (!url) return null;
      const isMovie = /\/movie\//i.test(url);
      const isSeries = /\/series\//i.test(url);
      if (!isMovie && !isSeries) return null;
      const yearMatch = String(item?.year || '').match(/\b(19\d{2}|20\d{2})\b/);
      return {
        url,
        title: String(item?.title || '').trim(),
        year: yearMatch ? Number(yearMatch[1]) : null,
        type: item?.type === 'movie' || isMovie ? 'movie' : 'series',
      };
    })
    .filter(Boolean);
}

function scoreTitleMatch(candidate, media) {
  if (candidate.type !== media.type) return -1;
  const ct = normalizeText(candidate.title);
  const targets = [media.title, media.originalTitle, ...(Array.isArray(media.titles) ? media.titles : [])]
    .filter(Boolean)
    .map(normalizeText);

  let score = 0;
  for (const t of targets) {
    if (!t || !ct) continue;
    if (ct === t) score = Math.max(score, 100);
    else if (ct.includes(t) || t.includes(ct)) score = Math.max(score, 60);
  }
  if (score === 0) return 0;

  if (media.year && candidate.year) {
    const diff = Math.abs(Number(media.year) - candidate.year);
    if (diff === 0) score += 30;
    else if (diff >= 3) score -= 35;
  }
  return score;
}

function extractPlayerButtons(html) {
  const $ = cheerio.load(String(html || ''));
  let mpConfig = {};
  try {
    const raw = $('#mp-config').first().html();
    if (raw) mpConfig = JSON.parse(raw);
  } catch {
    mpConfig = {};
  }

  const gateUrl = String($('[data-uph-watch]').first().attr('data-uph-watch') || '').trim();
  const panelAudio = new Map();
  $('.dd-o.lng[data-panel]').each((_, el) => {
    const pid = String($(el).attr('data-panel') || '').trim();
    const label = normalizeAudioLabel($(el).find('.lng-c').text() || $(el).find('.dd-t').text() || pid);
    if (pid) panelAudio.set(pid, label);
  });

  const buttons = [];
  $('.dd-s[id]').each((_, panel) => {
    const pid = String($(panel).attr('id') || '').trim();
    const audio = panelAudio.get(pid) || normalizeAudioLabel(pid);
    $(panel)
      .find('button.srv[data-embed], .dd-o.srv[data-embed]')
      .each((__, srv) => {
        const $s = $(srv);
        const embed = String($s.attr('data-embed') || '').trim();
        if (!embed) return;
        buttons.push({
          key: embed,
          embed,
          sourceId: Number($s.attr('data-source') || 0) || 0,
          quality: $s.find('.q').first().text().trim(),
          audio,
        });
      });
  });

  return {
    gateUrl,
    apiBase: String(mpConfig.api || '/api/play/'),
    papi: String(mpConfig.papi || ENCRYPTED_PAPI).replace(/\/+$/, ''),
    passEndpoint: String(mpConfig.pass || '/api/player-pass'),
    buttons,
  };
}

export async function resolveUltraPelisHDStreams(media, config = {}) {
  const baseUrl = String(config.ultrapelisBaseUrl || BASE_URL).replace(/\/+$/, '');
  const apiBaseUrl = String(config.moviemasterApiUrl || API_BASE_URL).replace(/\/+$/, '');
  const timeoutMs = config.providerTimeoutMs || 15_000;
  const cookieHeader = formatCookieHeader(config.ultrapelisCookie);
  const cookieMap = parseCookiePairs(cookieHeader);
  const baseOrigin = new URL(baseUrl).origin;

  // 1. Search via /api/suggest?q=... first, then fallback to /search?q=...
  let best = null;
  const queries = [media.title, media.originalTitle].filter(Boolean);
  for (const q of queries.slice(0, 2)) {
    const sugRes = await fetchSite(`${baseUrl}/api/suggest?q=${encodeURIComponent(q)}`, {
      baseOrigin,
      cookieMap,
      accept: 'application/json',
      timeoutMs: Math.min(timeoutMs, 6000),
    });
    if (sugRes.ok && sugRes.text) {
      try {
        const candidates = parseSuggestCandidates(JSON.parse(sugRes.text), baseUrl)
          .map((c) => ({ ...c, score: scoreTitleMatch(c, media) }))
          .filter((c) => c.score >= 40)
          .sort((a, b) => b.score - a.score);
        if (candidates[0]) {
          best = candidates[0];
          break;
        }
      } catch {
        // Fallback to HTML search
      }
    }
  }

  if (!best) {
    const htmlCandidates = await searchDemoCatalog(media, {
      demoBaseUrl: baseUrl,
      timeoutMs: Math.min(timeoutMs, 7000),
      cookie: formatCookieMap(cookieMap),
    });
    best = htmlCandidates[0] || null;
  }

  if (!best) return [];

  let targetUrl = best.url;
  if (media.type === 'series') {
    targetUrl = `${best.url.replace(/\/+$/, '')}/season/${media.season}/episode/${media.episode}`;
  }

  const pageRes = await fetchSite(targetUrl, {
    baseOrigin,
    cookieMap,
    referer: `${baseUrl}/`,
    timeoutMs: 8000,
  });

  if (!pageRes.ok || !pageRes.text) return [];

  const collected = [];
  let model = extractPlayerButtons(pageRes.text);

  // 2. Unlock member-watch gate if present (/api/uph-member-watch/...)
  if (model.gateUrl && cookieMap.get('mm_member')) {
    const gateFullUrl = resolveUrl(baseUrl, model.gateUrl);
    if (gateFullUrl) {
      const gateRes = await fetchSite(gateFullUrl, {
        baseOrigin,
        cookieMap,
        referer: pageRes.url || targetUrl,
        accept: 'application/json',
        timeoutMs: 7000,
      });
      if (gateRes.ok && gateRes.text) {
        try {
          const gateJson = JSON.parse(gateRes.text);
          if (typeof gateJson?.html === 'string' && gateJson.html.includes('data-player')) {
            const unlocked = extractPlayerButtons(gateJson.html);
            if (unlocked.buttons.length) model = { ...model, ...unlocked };
          }
          if (gateJson?.sources && typeof gateJson.sources === 'object') {
            for (const btn of model.buttons) {
              const entry = gateJson.sources[btn.embed] || gateJson.sources[btn.key];
              if (entry?.html) btn.embed = String(entry.html).trim();
            }
            if (!model.buttons.length) {
              for (const [k, entry] of Object.entries(gateJson.sources)) {
                const html = typeof entry === 'string' ? entry : entry?.html;
                if (!html) continue;
                const srcMatch = /^watch-source-(\d+)$/i.exec(k);
                model.buttons.push({
                  key: k,
                  embed: String(html).trim(),
                  sourceId: srcMatch ? Number(srcMatch[1]) : 0,
                  quality: String(entry?.quality || ''),
                  audio: normalizeAudioLabel(entry?.lang || entry?.audio),
                });
              }
            }
          }
        } catch {
          // Ignore malformed gate JSON
        }
      }
    }
  }

  // 3. Resolve /api/play/<sourceId> and unlocked button embeds
  for (const btn of model.buttons.slice(0, 6)) {
    if (btn.sourceId > 0 && cookieMap.get('mm_member')) {
      const playUrl = resolveUrl(baseUrl, `${model.apiBase.replace(/\/+$/, '')}/${btn.sourceId}`);
      if (playUrl) {
        const playRes = await fetchSite(playUrl, {
          baseOrigin,
          cookieMap,
          referer: pageRes.url || targetUrl,
          accept: 'application/json',
          timeoutMs: 6000,
        });
        if (playRes.ok && playRes.text) {
          try {
            const pData = JSON.parse(playRes.text);
            if (pData?.ok && pData.hls && classifyMediaUrl(pData.hls) === 'hls') {
              collected.push({
                url: pData.hls,
                format: 'hls',
                provider: 'UltraPelisHD',
                host: 'UltraPelisHD',
                language: btn.audio || 'Latino',
                quality: btn.quality || '1080p',
                headers: { Referer: `${baseUrl}/`, Origin: baseOrigin },
              });
            }
            if (pData?.ok && pData.mp4 && typeof pData.mp4 === 'object') {
              for (const [qLabel, mp4Url] of Object.entries(pData.mp4)) {
                if (classifyMediaUrl(mp4Url) === 'mp4') {
                  collected.push({
                    url: mp4Url,
                    format: 'mp4',
                    provider: 'UltraPelisHD',
                    host: 'UltraPelisHD',
                    language: btn.audio || 'Latino',
                    quality: /\d{3,4}p/i.test(qLabel) ? qLabel : btn.quality || '1080p',
                    headers: { Referer: `${baseUrl}/`, Origin: baseOrigin },
                  });
                }
              }
            }
          } catch {
            // Ignore non-JSON
          }
        }
      }
    }

    if (btn.embed && btn.embed.startsWith('<')) {
      const $emb = cheerio.load(btn.embed);
      const vidSrc = $emb('video').attr('src') || $emb('video source[src]').attr('src');
      const vidFmt = classifyMediaUrl(vidSrc);
      if (vidSrc && vidFmt) {
        collected.push({
          url: vidSrc,
          format: vidFmt,
          provider: 'UltraPelisHD',
          host: 'UltraPelisHD',
          language: btn.audio || 'Latino',
          quality: btn.quality || '',
          headers: { Referer: `${baseUrl}/`, Origin: baseOrigin },
        });
      }

      const iframeSrc = $emb('iframe').attr('src');
      const dataPass = $emb('iframe').attr('data-pass') || model.passEndpoint;
      if (iframeSrc && iframeSrc.startsWith(`${model.papi}/embed/`)) {
        // Encrypted MovieMaster API (api-encrypted.moviemaster.lat)
        const u = new URL(iframeSrc);
        const parts = u.pathname.replace(/^\/embed\//, '').split('/');
        const [mType, mTmdb, mS, mE] = parts;
        if (mTmdb && (mType === 'movie' || mType === 'tv')) {
          const qs = `tmdb=${mTmdb}&type=${mType}${mType === 'tv' ? `&season=${mS}&episode=${mE}` : ''}`;
          let passToken = '';
          if (dataPass) {
            const passUrl = resolveUrl(baseUrl, dataPass);
            if (passUrl) {
              const pRes = await fetchSite(passUrl, {
                baseOrigin,
                cookieMap,
                referer: pageRes.url || targetUrl,
                accept: 'application/json',
                timeoutMs: 5000,
              });
              if (pRes.ok && pRes.text) {
                try {
                  passToken = String(JSON.parse(pRes.text)?.pass || '');
                } catch {
                  passToken = '';
                }
              }
            }
          }

          const srvUrl = `${model.papi}/servers?${qs}${passToken ? `&pass=${encodeURIComponent(passToken)}` : ''}`;
          const srvRes = await fetchJson(srvUrl, {
            headers: buildApiHeaders({ Referer: `${baseUrl}/`, Origin: baseOrigin }),
            timeoutMs: 6000,
            retries: 0,
          });
          const servers = Array.isArray(srvRes.ok ? srvRes.data?.servers : null) ? srvRes.data.servers : [];
          for (const srv of servers.filter((s) => s?.id && s.type !== 'iframe').slice(0, 4)) {
            const vidRes = await fetchJson(
              `${model.papi}/video?${qs}&noiframe=1&embed=${encodeURIComponent(srv.id)}&r=1`,
              {
                headers: buildApiHeaders({ Referer: `${baseUrl}/`, Origin: baseOrigin }),
                timeoutMs: 6000,
                retries: 0,
              },
            );
            const rawUrl = vidRes.ok ? vidRes.data?.url : '';
            const fmt = classifyMediaUrl(rawUrl, vidRes.data?.type);
            if (rawUrl && fmt) {
              collected.push({
                url: rawUrl,
                format: fmt,
                provider: 'UltraPelisHD',
                host: 'MovieMaster',
                language: normalizeAudioLabel(srv.lang || btn.audio),
                quality: '1080p',
                headers: { Referer: `${baseUrl}/`, Origin: baseOrigin },
              });
            }
          }
        }
      } else if (iframeSrc && !/youtube|youtu\.be/i.test(iframeSrc)) {
        const extStreams = await extractStreamsFromEmbed(iframeSrc, {
          referer: pageRes.url || targetUrl,
          language: btn.audio || 'Latino',
          timeoutMs: 8000,
        });
        for (const s of extStreams) {
          collected.push({
            ...s,
            provider: 'UltraPelisHD',
            language: s.language || btn.audio || 'Latino',
            quality: s.quality || btn.quality || '',
          });
        }
      }
    }
  }

  // 4. Fallback: generic MovieMaster page / iframe extraction on the page HTML
  if (collected.length === 0) {
    const inline = extractFromMovieMasterPlayerText(pageRes.text, pageRes.url || targetUrl);
    collected.push(...inline.directStreams.map((s) => ({ ...s, provider: 'UltraPelisHD' })));

    const pageEmbeds = extractMovieMasterPageEmbeds(pageRes.text, pageRes.url || targetUrl);
    for (const emb of inline.embedUrls) {
      if (!pageEmbeds.some((p) => p.url === emb.url)) pageEmbeds.push(emb);
    }

    const embedResults = await Promise.all(
      pageEmbeds.slice(0, 6).map(async (emb) => {
        const isInternalPlayer =
          isMovieMasterDomain(emb.url, baseUrl) || isMovieMasterDomain(emb.url, apiBaseUrl);
        if (isInternalPlayer) {
          return resolvePlayerUrl(emb.url, {
            referer: pageRes.url || targetUrl,
            langHint: emb.language,
            timeoutMs: 8000,
            cookie: formatCookieMap(cookieMap),
            providerName: 'UltraPelisHD',
          });
        }
        const res = await extractStreamsFromEmbed(emb.url, {
          referer: pageRes.url || targetUrl,
          language: emb.language,
          timeoutMs: 8000,
        });
        return res.map((s) => ({
          ...s,
          provider: 'UltraPelisHD',
          language: s.language || emb.language || 'Latino',
          quality: s.quality || emb.quality || '',
        }));
      }),
    );
    collected.push(...embedResults.flat());
  }

  return collected;
}
