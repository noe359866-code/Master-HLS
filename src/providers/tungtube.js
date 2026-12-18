import { getRequestContext, remainingBudgetMs } from '../utils/context.js';
import { buildApiHeaders, fetchJson, fetchText, getOrigin, resolveUrl } from '../utils/http.js';
import { classifyMediaUrl } from '../utils/stream.js';
import {
  audioLanguageCodes,
  audioLanguageEvidence,
  filterCandidatesByAudioLanguage,
  foldLanguageText,
  matchesAudioLanguage,
  languageLabelForCodes,
  subtitleLanguageCode,
} from '../utils/languages.js';
import {
  UNKNOWN_LANGUAGE,
  directMediaId,
  mediaCandidate,
  providerAllowUrl,
} from './media-candidate.js';

export const TUNG_TUBE_BASE = 'https://media.tung.download';
const UNSIGNED_DIRECT_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_LIST_ITEMS = 6;
const MAX_PLAY_ATTEMPTS = 4;
const MAX_PLAY_POLLS = 3;
const MAX_SUBTITLES = 14;
const MAX_SUBTITLE_PROBES = 6;

function normalizedBase(value) {
  return String(value || TUNG_TUBE_BASE).trim().replace(/\/+$/, '');
}

function mediaKind(target) {
  return target?.type === 'series' ? 'tv' : 'movie';
}

export function buildTungTubeStreamsUrl(media, baseUrl = TUNG_TUBE_BASE) {
  const target = directMediaId(media, { allowSeasonZero: true });
  if (!target) return null;
  try {
    const url = new URL(`${normalizedBase(baseUrl)}/api/streams/${mediaKind(target)}/${target.id}`);
    url.searchParams.set('hevc', '1');
    if (target.type === 'series') {
      url.searchParams.set('season', String(target.season));
      url.searchParams.set('episode', String(target.episode));
    }
    return url.href;
  } catch {
    return null;
  }
}

export function buildTungTubeTitleUrl(media, baseUrl = TUNG_TUBE_BASE) {
  const target = directMediaId(media, { allowSeasonZero: true });
  if (!target) return null;
  try {
    return `${normalizedBase(baseUrl)}/api/title/${mediaKind(target)}/${target.id}`;
  } catch {
    return null;
  }
}

function validItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.cached !== true && item.owned !== true) return false;
  const hash = String(item.info_hash || '');
  const magnet = String(item.magnet || item.magnet_uri || '');
  return /^[a-f0-9]{32,64}$/i.test(hash) && magnet.startsWith('magnet:?') && magnet.length <= 4096;
}

export function buildTungTubePlayBody(item, media) {
  const target = directMediaId(media, { allowSeasonZero: true });
  if (!target || !validItem(item)) return null;
  const body = {
    info_hash: String(item.info_hash).toLowerCase(),
    magnet: String(item.magnet || item.magnet_uri),
    label: String(item.title || item.name || '').slice(0, 500),
    direct: true,
    tmdb: Number(target.id),
    media: mediaKind(target),
    hevc: 1,
  };
  if (target.type === 'series') {
    body.season = target.season;
    body.episode = target.episode;
  }
  return body;
}

function qualityFromText(value) {
  const text = String(value || '').toLowerCase();
  if (/2160|\b4k\b|\buhd\b/.test(text)) return '4K';
  if (/1440|\b2k\b/.test(text)) return '1440p';
  if (/1080|full\s*hd|\bfhd\b/.test(text)) return '1080p';
  if (/720/.test(text)) return '720p';
  if (/480|\bsd\b/.test(text)) return '480p';
  return '';
}

function qualityRank(value) {
  const quality = qualityFromText(value);
  return ({ '4K': 5, '1440p': 4, '1080p': 3, '720p': 2, '480p': 1 })[quality] || 0;
}

/** Only prepared/owned items are eligible; magnets never become output streams. */
export function pickTungTubeCandidates(payload, { audioLanguage = 'all' } = {}) {
  const items = Array.isArray(payload?.items) ? payload.items.filter(validItem) : [];
  // Apply the requested audio policy before any candidate/attempt cap. The
  // served file is checked again after /api/play because a race can change it.
  const eligible = items.filter((item) => {
    if (String(audioLanguage).toLowerCase() === 'all') return true;
    const audio = detectTungTubeAudioLanguage(item, item.title || item.name || '');
    return matchesAudioLanguage(audio, audioLanguage);
  });
  return eligible.sort((a, b) => {
    const quality = qualityRank(b.quality || b.title) - qualityRank(a.quality || a.title);
    if (quality) return quality;
    const exact = Number(b.exact === true) - Number(a.exact === true);
    if (exact) return exact;
    const owned = Number(b.owned === true) - Number(a.owned === true);
    if (owned) return owned;
    const browser = Number(b.browser === true) - Number(a.browser === true);
    if (browser) return browser;
    const score = (Number(b.score) || 0) - (Number(a.score) || 0);
    if (score) return score;
    return (Number(b.seeders) || 0) - (Number(a.seeders) || 0);
  }).slice(0, MAX_LIST_ITEMS);
}

function titleValues(media, info) {
  const values = [];
  const push = (value) => {
    if (value && typeof value === 'object') value = value.title || value.name || value.text;
    if (typeof value === 'string' && value.trim() && value.length <= 300) values.push(value.trim());
  };
  push(media?.title);
  push(media?.originalTitle);
  for (const value of Array.isArray(media?.titles) ? media.titles : []) push(value);
  push(info?.title);
  push(info?.original_title);
  for (const value of Array.isArray(info?.alt_titles) ? info.alt_titles : []) push(value);
  return [...new Set(values.map((value) => foldLanguageText(value)).filter((value) => value.length >= 2))].slice(0, 16);
}

function yearOf(value) {
  const match = String(value ?? '').match(/(?:19|20)\d{2}/);
  return match ? Number(match[0]) : 0;
}

/** Three-valued title check: true, known mismatch (false), or unknown (null). */
export function tungTubeTitleMatch(file, media, info = null) {
  const normalizedFile = foldLanguageText(file);
  const titles = titleValues(media, info);
  if (!normalizedFile || !titles.length) return null;
  const padded = ` ${normalizedFile} `;
  const compact = normalizedFile.replace(/ /g, '');
  let matched = false;
  for (const title of titles) {
    if (padded.includes(` ${title} `)) { matched = true; break; }
    const joined = title.replace(/ /g, '');
    if (joined.length >= 4 && compact.includes(joined)) { matched = true; break; }
    const tokens = title.split(' ').filter((token) => !['the', 'a', 'an'].includes(token));
    if (tokens.length && tokens.filter((token) => padded.includes(` ${token} `) || compact.includes(token)).length / tokens.length >= 0.8) {
      matched = true;
      break;
    }
  }
  if (!matched) return false;
  const expectedYear = yearOf(media?.year) || yearOf(info?.year) || yearOf(info?.release_date);
  if (media?.type !== 'series' && expectedYear) {
    const titleYears = new Set(titles.flatMap((title) => title.split(' '))
      .filter((token) => /^(?:19|20)\d{2}$/.test(token)));
    for (const token of normalizedFile.split(' ')) {
      if (!/^(?:19|20)\d{2}$/.test(token) || titleYears.has(token)) continue;
      if (Math.abs(Number(token) - expectedYear) > 1) return false;
    }
  }
  return true;
}

/** Three-valued episode check, including ranges and Turkish release names. */
export function tungTubeEpisodeMatch(file, media) {
  const target = directMediaId(media, { allowSeasonZero: true });
  if (!target || target.type !== 'series') return true;
  const source = String(file || '');
  const exact = (season, episode) => Number(season) === target.season && Number(episode) === target.episode;

  // A hyphen/to denotes a range; adjacent E markers denote a multi-episode
  // file. Check ranges first so S01E01-E03 includes E02, while S01E01E03 does
  // not silently become a range containing E02.
  const range = source.match(/\bs(\d{1,2})[\s._-]*e(\d{1,3})[\s._-]*(?:-|–|—|to)[\s._-]*e?(\d{1,3})(?=$|[\s._-])/i);
  if (range) return Number(range[1]) === target.season
    && target.episode >= Number(range[2]) && target.episode <= Number(range[3]);
  const concatenated = source.match(/\bs(\d{1,2})[\s._]*e(\d{1,3})[\s._]*e(\d{1,3})(?=$|[\s._-])/i);
  if (concatenated) return Number(concatenated[1]) === target.season
    && [Number(concatenated[2]), Number(concatenated[3])].includes(target.episode);

  const pairs = [...source.matchAll(/\bs(\d{1,2})[\s._-]*e(\d{1,3})(?=$|[\s._-])/gi)];
  if (pairs.length) return pairs.some((match) => exact(match[1], match[2]));
  const numeric = source.match(/\b(\d{1,2})[\s._-]*x[\s._-]*(\d{2,3})(?=$|[\s._-])/i);
  if (numeric) return exact(numeric[1], numeric[2]);
  const turkishSeasonFirst = source.match(/\bsezon[\s._-]*(\d{1,2})[\s._-]*b[öo]l[üu]m[\s._-]*(\d{1,3})(?=$|[\s._-])/i);
  const turkishNumberFirst = source.match(/\b(\d{1,2})[\s._-]*sezon[\s._-]*(\d{1,3})[\s._-]*b[öo]l[üu]m(?=$|[\s._-])/i);
  const turkish = turkishSeasonFirst || turkishNumberFirst;
  if (turkish) return exact(turkish[1], turkish[2]);

  const seasonWord = source.match(/\bseason[\s._-]*(\d{1,2})\b/i);
  if (seasonWord && Number(seasonWord[1]) !== target.season) return false;
  const episodeWord = source.match(/(?:^|[\s._-])e(?:p|pisode)?[\s._-]*(\d{1,3})\b/i);
  if (episodeWord) return Number(episodeWord[1]) === target.episode;
  const seasonOnly = source.match(/\bs(\d{1,2})\b/i);
  if (seasonOnly) return Number(seasonOnly[1]) === target.season ? null : false;
  return null;
}

function mergeEvidence(...evidences) {
  return {
    codes: [...new Set(evidences.flatMap((evidence) => evidence?.codes || []))],
    dual: evidences.some((evidence) => evidence?.dual),
    multi: evidences.some((evidence) => evidence?.multi),
  };
}

function hasLanguageEvidence(evidence) {
  return Boolean(evidence && (evidence.codes.length || evidence.dual || evidence.multi));
}

/** Read language tags from release names without treating the movie title as audio. */
function releaseLanguageEvidence(value) {
  const source = String(value || '');
  if (!source) return { codes: [], dual: false, multi: false };
  const brackets = [...source.matchAll(/[\[\(]([^\]\)]{1,100})[\]\)]/g)].map((match) => match[1]).join(' ');
  const tagged = audioLanguageEvidence(brackets, { shortCodes: true, shortCodeText: true });
  const marker = source.match(/2160p|1440p|1080p|720p|480p|full\s*hd|fhd|web[\s._-]?dl|webrip|blu[\s._-]?ray|bdrip|brrip|remux|hdtv/i);
  const suffix = marker?.index != null ? source.slice(marker.index) : '';
  const fromSuffix = suffix ? audioLanguageEvidence(suffix, { shortCodes: true, shortCodeText: true }) : { codes: [], dual: false, multi: false };
  const foldedContext = foldLanguageText(`${brackets} ${suffix}`);
  const flags = {
    codes: [],
    dual: /\bdual\b/.test(foldedContext),
    multi: /\b(?:multi|multiaudio|multi audio|multilanguage|multi language)\b/.test(foldedContext),
  };
  return mergeEvidence(tagged, fromSuffix, flags);
}

function structuredLanguageEvidence(item) {
  const values = [
    item?.language, item?.lang, item?.audioLanguage, item?.audio_lang,
    item?.languages, item?.audioLanguages, item?.dub, item?.dubbed, item?.audio,
  ];
  return mergeEvidence(...values.filter((value) => typeof value === 'string' || Array.isArray(value))
    .map((value) => audioLanguageEvidence(Array.isArray(value) ? value.join(' ') : value, { shortCodes: true })));
}

/** Language metadata comes from audio/release fields, never from subtitle names. */
export function detectTungTubeAudioLanguage(item = {}, file = '') {
  const fromFile = releaseLanguageEvidence(file);
  const fromItemName = releaseLanguageEvidence(item?.title || item?.name || '');
  const structured = structuredLanguageEvidence(item);
  let evidence = hasLanguageEvidence(fromFile) ? fromFile
    : hasLanguageEvidence(fromItemName) ? fromItemName : structured;
  if ((evidence.dual || evidence.multi) && !evidence.codes.length && structured.codes.length) {
    evidence = { ...evidence, codes: structured.codes };
  }
  const multi = evidence.multi || evidence.codes.length > 2;
  const dual = !multi && (evidence.dual || evidence.codes.length === 2);
  const primary = multi ? 'MULTI' : dual ? 'DUAL' : evidence.codes[0] || '';
  const identified = Boolean(primary);
  return {
    language: identified ? primary : UNKNOWN_LANGUAGE,
    audioLanguages: evidence.codes,
    languageLabel: identified && (multi || dual || evidence.codes.length !== 1)
      ? languageLabelForCodes(evidence.codes, { multi, dual })
      : '',
  };
}

function languageFromCodes(codes, previous = {}) {
  const unique = [...new Set((codes || []).filter(Boolean))];
  const multi = previous.language === 'MULTI' || unique.length > 2;
  const dual = !multi && (previous.language === 'DUAL' || unique.length === 2);
  const primary = multi ? 'MULTI' : dual ? 'DUAL' : unique[0] || previous.language || UNKNOWN_LANGUAGE;
  const identified = Boolean(primary) && ![UNKNOWN_LANGUAGE, 'UNK'].includes(primary);
  return {
    language: primary,
    audioLanguages: unique,
    languageLabel: identified && (multi || dual || unique.length !== 1)
      ? languageLabelForCodes(unique, { multi, dual })
      : '',
  };
}

export function mergeTungTubeCandidates(candidates) {
  const list = (Array.isArray(candidates) ? candidates : []).filter(Boolean);
  const parents = list.map((_, index) => index);
  const find = (index) => {
    let root = index;
    while (parents[root] !== root) root = parents[root];
    while (parents[index] !== index) {
      const next = parents[index];
      parents[index] = root;
      index = next;
    }
    return root;
  };
  const union = (a, b) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parents[rootB] = rootA;
  };

  // URL and served-file identity are two edges in the same graph. Taking only
  // the first matching edge loses transitive bridges (A.url == C.url while
  // B.file == C.file), so compute the connected groups before merging fields.
  const byUrl = new Map();
  const byFile = new Map();
  list.forEach((candidate, index) => {
    if (candidate.url) {
      if (byUrl.has(candidate.url)) union(index, byUrl.get(candidate.url));
      else byUrl.set(candidate.url, index);
    }
    const fileKey = candidate.servedFileKey || '';
    if (fileKey) {
      if (byFile.has(fileKey)) union(index, byFile.get(fileKey));
      else byFile.set(fileKey, index);
    }
  });
  const groups = new Map();
  list.forEach((candidate, index) => {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(candidate);
  });

  return [...groups.values()].map((group) => {
    if (group.length === 1) return group[0];
    let merged = {};
    let fileKey = '';
    for (const candidate of group) {
      merged = { ...merged, ...candidate };
      fileKey = candidate.servedFileKey || fileKey;
    }
    const codes = [...new Set(group.flatMap((candidate) => audioLanguageCodes(candidate)))];
    const fallback = [...group].reverse().find((candidate) =>
      candidate.language && candidate.language !== UNKNOWN_LANGUAGE)?.language || UNKNOWN_LANGUAGE;
    const language = languageFromCodes(codes, {
      language: group.some((candidate) => candidate.language === 'MULTI') ? 'MULTI'
        : group.some((candidate) => candidate.language === 'DUAL') ? 'DUAL' : fallback,
    });
    merged = {
      ...merged,
      ...language,
      subtitles: mergeSubtitleTracks(...group.map((candidate) => candidate.subtitles)),
    };
    return tagServedFile(merged, fileKey);
  });
}

function responseFile(payload, baseUrl) {
  if (typeof payload?.file === 'string' && payload.file.trim()) return payload.file.trim().slice(0, 1000);
  try {
    const url = new URL(payload?.url || '', baseUrl);
    return decodeURIComponent(url.pathname.split('/').pop() || '').slice(0, 1000);
  } catch {
    return '';
  }
}

function servedFileKey(payload, file) {
  const identity = [payload?.torrent_id || '', file || '', payload?.size ?? payload?.file_id ?? '']
    .map((value) => String(value).trim()).join('|');
  return identity.replace(/^\|+|\|+$/g, '').slice(0, 1600);
}

function tagServedFile(candidate, key) {
  if (candidate && key) Object.defineProperty(candidate, 'servedFileKey', { value: key, enumerable: false });
  return candidate;
}

function responseFormat(payload, file, baseUrl = TUNG_TUBE_BASE) {
  const mime = String(payload?.mime || payload?.contentType || payload?.type || '').toLowerCase();
  const name = `${file} ${payload?.url || ''}`.toLowerCase();
  if (/\.mkv(?:$|[?#\s])|matroska|\bmkv\b/.test(`${name} ${mime}`)) return 'mkv';
  if (/\.mp4(?:$|[?#\s])|video\/mp4|\bmp4\b/.test(`${name} ${mime}`)) return 'mp4';
  if (/\.m3u8(?:$|[?#\s])|mpegurl|\bhls\b/.test(`${name} ${mime}`)) return 'hls';

  // Do not let this legacy hint parser reject an endpoint that the shared
  // classifier can identify by query/path. mediaCandidate repeats the final
  // classification after resolving the URL and remains authoritative.
  const url = resolveUrl(baseUrl, payload?.url);
  const urlFormat = classifyMediaUrl(url, mime);
  if (urlFormat) return urlFormat;
  const fileUrl = file ? resolveUrl(baseUrl, encodeURIComponent(file)) : '';
  return classifyMediaUrl(fileUrl, mime);
}

function subtitleTrack(rawUrl, subtitle, baseUrl) {
  const url = resolveUrl(baseUrl, rawUrl);
  if (!url) return null;
  return {
    url,
    lang: subtitleLanguageCode(subtitle?.lang || subtitle?.language || subtitle?.name || subtitle?.label || ''),
  };
}

function subtitleTracks(payload, baseUrl) {
  const torrentId = String(payload?.torrent_id || '').trim().slice(0, 128);
  return (Array.isArray(payload?.subtitles) ? payload.subtitles : []).slice(0, MAX_SUBTITLES).map((subtitle) => {
    if (!subtitle || typeof subtitle !== 'object') return null;
    const id = String(subtitle.id ?? '').trim().slice(0, 128);
    const rawUrl = typeof subtitle.url === 'string' && subtitle.url.trim()
      ? subtitle.url.trim()
      : torrentId && id ? `${normalizedBase(baseUrl)}/api/subtitle/${encodeURIComponent(torrentId)}/${encodeURIComponent(id)}` : '';
    return subtitleTrack(rawUrl, subtitle, baseUrl);
  }).filter(Boolean);
}

export function buildTungTubeSubtitleSearchUrl(media, file = '', baseUrl = TUNG_TUBE_BASE, info = null) {
  const target = directMediaId(media, { allowSeasonZero: true });
  const imdb = String(media?.imdbId || media?.imdb_id || info?.imdb_id || info?.imdbId || '').trim();
  if (!target || !/^tt\d{1,12}$/i.test(imdb)) return null;
  try {
    const url = new URL(`${normalizedBase(baseUrl)}/api/subs/search`);
    url.searchParams.set('imdb', imdb);
    if (target.type === 'series') {
      url.searchParams.set('season', String(target.season));
      url.searchParams.set('episode', String(target.episode));
    }
    if (file) url.searchParams.set('release', String(file).slice(0, 500));
    return url.href;
  } catch {
    return null;
  }
}

/** Parse the optional subtitle search response without using it as audio proof. */
export function parseTungTubeSubtitleSearch(payload, media, baseUrl = TUNG_TUBE_BASE) {
  const items = Array.isArray(payload) ? payload
    : Array.isArray(payload?.items) ? payload.items
      : Array.isArray(payload?.subtitles) ? payload.subtitles
        : Array.isArray(payload?.results) ? payload.results : [];
  const target = directMediaId(media, { allowSeasonZero: true });
  const tracks = [];
  const seen = new Set();
  for (const subtitle of items.slice(0, 40)) {
    if (!subtitle || typeof subtitle !== 'object') continue;
    const id = String(subtitle.id ?? '').trim().slice(0, 128);
    if (!id) continue;
    const name = String(subtitle.name || subtitle.title || '').slice(0, 300);
    if (target?.type === 'series' && /season\s*\d|\bcomplete\b|\bs\d{1,2}\s*complete\b|\bfull\s*season\b/i.test(name)) continue;
    const rawUrl = typeof subtitle.url === 'string' && subtitle.url.trim()
      ? subtitle.url.trim()
      : `${normalizedBase(baseUrl)}/api/subs/get/${encodeURIComponent(id)}`;
    const track = subtitleTrack(rawUrl, subtitle, baseUrl);
    if (track && !seen.has(track.url)) {
      seen.add(track.url);
      tracks.push(track);
    }
  }
  return tracks.slice(0, MAX_SUBTITLES);
}

function mergeSubtitleTracks(...groups) {
  const seen = new Set();
  const out = [];
  for (const track of groups.flatMap((group) => Array.isArray(group) ? group : [])) {
    if (!track?.url || seen.has(track.url)) continue;
    seen.add(track.url);
    out.push(track);
    if (out.length >= MAX_SUBTITLES) break;
  }
  return out;
}

async function verifiedSubtitleTracks(tracks, config, baseUrl, allowUrl) {
  const out = [];
  for (const track of tracks.slice(0, MAX_SUBTITLE_PROBES)) {
    const timeout = timeoutMs(config, 4000);
    if (!timeout || remainingBudgetMs() < 100) break;
    const response = await fetchText(track.url, {
      headers: buildApiHeaders({ Accept: 'text/vtt,text/plain,*/*', Referer: `${normalizedBase(baseUrl)}/` }),
      timeoutMs: timeout,
      retries: 0,
      maxBytes: 262_144,
      dedupe: false,
      acceptUrl: allowUrl,
    });
    const head = String(response.text || '').slice(0, 512);
    if (!response.ok || /text\/html|application\/json/i.test(response.contentType || '')
      || !/WEBVTT/i.test(head)) continue;
    out.push(track);
  }
  return out;
}

/** Convert one ready /api/play answer, rejecting known wrong files and unsafe formats. */
export function parseTungTubePlayResponse(payload, item, media, {
  baseUrl = TUNG_TUBE_BASE,
  info = null,
  actualItem = item,
  allowUrl,
  allowSubtitleUrl,
  searchSubtitles = [],
} = {}) {
  if (!payload || payload.state !== 'ready' || typeof payload.url !== 'string' || !payload.url.trim()) return null;
  const file = responseFile(payload, baseUrl);
  const format = responseFormat(payload, file, baseUrl);
  if (!format) return null;
  const episodeMatch = tungTubeEpisodeMatch(file, media);
  if (episodeMatch === false) return null;
  // Never present an unmarked season pack or an ambiguous race as the
  // requested episode. A positive SxxExx/1x02/Turkish marker is required.
  if (directMediaId(media)?.type === 'series' && episodeMatch !== true) return null;
  const titleMatch = tungTubeTitleMatch(file, media, info);
  if (titleMatch === false || (titleMatch === null && payload.raced)) return null;
  const audio = detectTungTubeAudioLanguage(actualItem || item, file);
  const candidate = mediaCandidate(payload.url, {
    baseUrl,
    provider: 'TungTube',
    host: 'TungTube',
    language: audio.language,
    audioLanguages: audio.audioLanguages,
    languageLabel: audio.languageLabel,
    quality: qualityFromText(file) || qualityFromText(actualItem?.quality) || qualityFromText(item?.quality) || qualityFromText(actualItem?.title),
    format,
    referer: `${normalizedBase(baseUrl)}/`,
    subtitles: mergeSubtitleTracks(subtitleTracks(payload, baseUrl), searchSubtitles),
    allowUrl,
    allowSubtitleUrl,
    unsignedCacheTtlMs: UNSIGNED_DIRECT_CACHE_TTL_MS,
  });
  return tagServedFile(candidate, servedFileKey(payload, file));
}

function timeoutMs(config, maximum) {
  const remaining = remainingBudgetMs();
  if (remaining <= 0) return 0;
  return Math.max(1, Math.min(maximum, config.providerTimeoutMs || maximum, remaining));
}

function waitForPoll(ms) {
  const context = getRequestContext();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      context?.signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    context?.signal?.addEventListener('abort', finish, { once: true });
  });
}

async function playWithPolling(playUrl, body, config, apiAllow) {
  for (let attempt = 0; attempt < MAX_PLAY_POLLS; attempt += 1) {
    const timeout = timeoutMs(config, 12_000);
    if (!timeout) return null;
    const response = await fetchJson(playUrl, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: buildApiHeaders({
        Referer: `${normalizedBase(config.tungtubeBaseUrl)}/`,
        Origin: getOrigin(normalizedBase(config.tungtubeBaseUrl)),
        'Content-Type': 'application/json',
      }),
      timeoutMs: timeout,
      retries: 0,
      maxBytes: 262_144,
      dedupe: false,
      acceptUrl: apiAllow,
    });
    if (!response.ok || !response.data || typeof response.data !== 'object') return null;
    const state = String(response.data.state || '').toLowerCase();
    if (state === 'ready') return response.data;
    if (!/prepar|queue|pending|processing|starting/.test(state)) return null;
    if (attempt < MAX_PLAY_POLLS - 1 && remainingBudgetMs() > 500) await waitForPoll(250);
  }
  return null;
}

export async function resolveTungTubeStreams(media, config = {}, { observe } = {}) {
  const target = directMediaId(media, { allowSeasonZero: true });
  if (!target) return [];
  const baseUrl = normalizedBase(config.tungtubeBaseUrl);
  const listUrl = buildTungTubeStreamsUrl(media, baseUrl);
  const titleUrl = buildTungTubeTitleUrl(media, baseUrl);
  const playUrl = `${baseUrl}/api/play`;
  const apiAllow = providerAllowUrl(config, baseUrl, ['api', 'catalog', 'player'], 'tungtube');
  const mediaAllow = providerAllowUrl(config, baseUrl, ['video'], 'tungtube');
  const subtitleAllow = providerAllowUrl(config, baseUrl, ['subtitle', 'video'], 'tungtube');
  if (!listUrl || !titleUrl || !apiAllow(listUrl) || !apiAllow(titleUrl) || !apiAllow(playUrl)) return [];

  const requestTimeout = timeoutMs(config, 8000);
  if (!requestTimeout) return [];
  const headers = buildApiHeaders({ Referer: `${baseUrl}/` });
  const [listResponse, titleResponse] = await Promise.all([
    fetchJson(listUrl, { headers, timeoutMs: requestTimeout, retries: 0, maxBytes: 1_000_000, acceptUrl: apiAllow }),
    fetchJson(titleUrl, { headers, timeoutMs: requestTimeout, retries: 0, maxBytes: 262_144, acceptUrl: apiAllow }),
  ]);
  if (!listResponse.ok) {
    observe?.({ stage: 'api', matched: false, entries: 0, format: 'json' });
    return [];
  }
  const items = pickTungTubeCandidates(listResponse.data, { audioLanguage: config.audioLanguage });
  if (!items.length) {
    observe?.({ stage: 'api', matched: false, entries: 0, format: 'json' });
    return [];
  }
  const info = titleResponse.ok && titleResponse.data && typeof titleResponse.data === 'object' ? titleResponse.data : null;
  const byHash = new Map((Array.isArray(listResponse.data?.items) ? listResponse.data.items : [])
    .filter((item) => item && typeof item.info_hash === 'string')
    .map((item) => [item.info_hash.toLowerCase(), item]));
  const candidates = [];
  const subtitleSearchCache = new Map();
  const searchSubtitles = async (file) => {
    const key = String(file || '').slice(0, 1000);
    if (subtitleSearchCache.has(key)) return subtitleSearchCache.get(key);
    const url = buildTungTubeSubtitleSearchUrl(media, key, baseUrl, info);
    if (!url || !apiAllow(url)) {
      subtitleSearchCache.set(key, []);
      return [];
    }
    const timeout = timeoutMs(config, 5000);
    if (!timeout) return [];
    const response = await fetchJson(url, {
      headers,
      timeoutMs: timeout,
      retries: 0,
      maxBytes: 262_144,
      dedupe: false,
      acceptUrl: apiAllow,
    });
    const tracks = response.ok ? parseTungTubeSubtitleSearch(response.data, media, baseUrl) : [];
    subtitleSearchCache.set(key, tracks);
    return tracks;
  };
  for (const item of items.slice(0, MAX_PLAY_ATTEMPTS)) {
    if (remainingBudgetMs() <= 100) break;
    const body = buildTungTubePlayBody(item, media);
    if (!body) continue;
    const payload = await playWithPolling(playUrl, body, { ...config, tungtubeBaseUrl: baseUrl }, apiAllow);
    if (!payload) continue;
    const actualItem = byHash.get(String(payload.raced || '').toLowerCase()) || item;
    const candidate = parseTungTubePlayResponse(payload, item, media, {
      baseUrl,
      info,
      actualItem,
      allowUrl: mediaAllow,
      allowSubtitleUrl: subtitleAllow,
    });
    if (candidate) {
      const foundSubtitles = await searchSubtitles(responseFile(payload, baseUrl));
      candidate.subtitles = mergeSubtitleTracks(candidate.subtitles, foundSubtitles);
      candidate.subtitles = await verifiedSubtitleTracks(candidate.subtitles, config, baseUrl, subtitleAllow);
      candidates.push(candidate);
    }
  }
  const streams = filterCandidatesByAudioLanguage(mergeTungTubeCandidates(candidates), config.audioLanguage);
  observe?.({ stage: 'play', matched: streams.length > 0, entries: streams.length, format: 'json' });
  return streams;
}
