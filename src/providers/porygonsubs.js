/*
 * PorygonSubs (porygonsubs.com): resolutor de streams directos HLS/MP4 (sin catálogo).
 * Indexa su sitemap en caché y resuelve botones Livewire multi-idioma (SUB / LAT / CAS).
 *
 * Adaptado de https://github.com/Pigamer37/animeflv-stremio-addon
 * (routes/porygonsubs.js), MIT License — Copyright (c) 2024 Lucas Gómez (KB).
 */
import * as cheerio from 'cheerio';
import { fulfilledValues, mapLimit } from '../utils/async.js';
import { TtlCache } from '../utils/cache.js';
import { buildBrowserHeaders, fetchJson, fetchText, resolveUrl, withHttpResponse, readBodyCapped } from '../utils/http.js';
import { analyzeTitle, resolveServer, toCandidates } from './animeflv.js';

const DEFAULT_BASE_URL = 'https://porygonsubs.com';
const PROVIDER = 'PorygonSubs';
const UNSUPPORTED_SLUGS = new Set(['mega', 'kf', 'pdrain']);
const UNSUPPORTED_URL_RE = /mega\.nz|krakenfiles|mediafire|1fichier|uptobox|drive\.google|zippyshare|pdrain/i;

const sitemapCache = new TtlCache({ maxEntries: 8, defaultTtlMs: 30 * 60 * 1000 });

const FILLER_WORDS = new Set(['season', 'temporada', 'part', 'parte', 'movie', 'pelicula', 'gekijouban']);
const isYear = (word) => /^(?:19|20)\d{2}$/.test(word);
const REMAKE_YEAR_DIFF = 3;
const MAX_YEAR_DIFF = 10;

const LANG_MAP = {
  lat: 'Latino',
  cas: 'Castellano',
  sub: 'Subtitulado',
};

const POKEMON_IMDB_ID = 'tt0168366';
const DP = 'pokemon-diamante-y-perla';
const POKEMON_SEASONS = Object.freeze({
  1: ['pokemon-atrapalos-ya', 0],
  2: ['pokemon-liga-naranja', 0],
  3: ['pokemon-los-viajes-johto', 0],
  4: ['pokemon-los-campeones-de-la-liga-johto', 0],
  6: ['pokemon-fuerza-maxima', 0],
  7: ['pokemon-reto-maximo', 0],
  8: ['pokemon-batalla-avanzada', 0],
  9: ['pokemon-batalla-de-la-frontera', 0],
  10: [DP, 0],
  11: [DP, 51],
  12: [DP, 103],
  13: [DP, 155],
  14: ['pokemon-best-wishes', 0],
  15: ['pokemon-best-wishes-2', 0],
  16: ['pokemon-xy', 0],
  17: ['pokemon-xy-and-z', 0],
  18: ['pokemon-sun-and-moon', 0],
  19: ['pokemon-2019', 0],
  20: ['horizontes-pokemon', 0],
});

const IMDB_SLUGS = Object.freeze({
  tt26692417: 'horizontes-pokemon',
  tt29079338: 'pokemon-mezase-pokemon-master',
  tt1294022: 'pokemon-cronicas',
  tt3218680: 'pocket-monsters-the-origin',
  tt6071336: 'pokemon-generaciones',
  tt15356258: 'pokemon-evoluciones',
  tt11547516: 'pokemon-hakumei-no-tsubasa',
  tt19848562: 'pokemon-nieves-de-hisui',
  tt21970564: 'pocket-monsters-pokemon-especial-el-dios-arceus',
  tt3657074: 'pokemon-xy-la-mega-evolucion-mas-fuerte',
  tt12471116: 'poketoon',
  tt0190641: 'pokemon-la-pelicula-mewtwo-contraataca',
  tt0210234: 'pokemon-la-pelicula-2000-el-poder-de-uno',
  tt0235679: 'pokemon-pelicula-3-el-hechizo-de-los-unown',
  tt0287635: 'pokemon-por-siempre-celebi-la-voz-del-bosque',
  tt0347791: 'heroes-pokemon-latios-y-latias',
  tt0420076: 'pokemon-jirachi-y-los-deseos',
  tt0435286: 'pokemon-el-destino-de-deoxys-audio-latino',
  tt0875609: 'pokemon-lucario-y-el-misterio-de-mew-audio-latino',
  tt1000095: 'pokemon-pokemon-ranger-y-el-templo-del-mar',
  tt1226251: 'pokemon-el-surgimiento-de-darkrai',
  tt1160525: 'pokemon-giratina-y-el-guerrero-celestial',
  tt1468843: 'pokemon-arceus-y-la-joya-de-la-vida',
  tt1690470: 'pokemon-zoroark-el-maestro-de-ilusiones',
  tt1739212: 'pokemon-negro-victini-y-reshiram-pokemon-blanco-victini-y-zekrom',
  tt1961324: 'pokemon-negro-victini-y-reshiram-pokemon-blanco-victini-y-zekrom',
  tt2549540: 'pokemon-kyurem-contra-el-espadachin-mistico',
  tt8856470: 'pokemon-mewtwo-contraataca-evolucion',
  tt11819890: 'pokemon-koko',
  tt0142251: 'dragon-ball-la-leyenda-de-shen-long',
  tt0142249: 'dragon-ball-la-princesa-durmiente-del-castillo-embrujado',
  tt0142248: 'dragon-ball-una-aventura-mistica',
  tt0142250: 'dragon-ball-el-camino-hacia-el-poder',
});

function titleWords(title) {
  return String(title || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\bla pelicula\b/g, 'pelicula')
    .replace(/\b(\d+)(?:st|nd|rd|th)\b/g, '$1')
    .trim()
    .split(/\s+/)
    .filter((w) => w && !FILLER_WORDS.has(w))
    .map((w) => (/^\d+$/.test(w) ? String(Number(w)) : w))
    .sort();
}

export function parsePorygonSitemap(xml) {
  const paths = [];
  for (const m of String(xml || '').matchAll(/<loc>https?:\/\/[^/<]+\/([^<]+)<\/loc>/gi)) {
    paths.push(m[1].replace(/\/+$/, ''));
  }
  const epCounts = new Map();
  for (const p of paths) {
    const em = p.match(/^ver\/(.+)-(\d+)$/);
    if (em) epCounts.set(em[1], (epCounts.get(em[1]) || 0) + 1);
  }
  const out = [];
  for (const p of paths) {
    if (p.startsWith('ver/') || p.includes('/')) continue;
    const count = epCounts.get(p) || 0;
    if (count === 0) continue;
    out.push({
      slug: p,
      title: p.replace(/-+/g, ' '),
      type: count > 1 ? 'series' : 'movie',
    });
  }
  return out;
}

export function matchPorygonSeries(searchTerm, items, year = null) {
  const term = titleWords(searchTerm);
  if (!term.length) return null;
  const termKey = term.join(' ');
  const matches = items
    .map((item) => {
      const words = titleWords(item.title);
      const extraYear = words.find((w) => isYear(w) && !term.includes(w));
      return {
        item,
        extraYear,
        same: words.filter((w) => w !== extraYear).join(' ') === termKey,
      };
    })
    .filter((m) => m.same);

  if (!year && matches.some((m) => m.extraYear)) return null;
  return (
    (
      matches.find((m) => m.extraYear && Math.abs(Number(m.extraYear) - Number(year)) <= REMAKE_YEAR_DIFF) ||
      matches.find((m) => !m.extraYear)
    )?.item || null
  );
}

async function getSeriesList(baseUrl, type, timeoutMs) {
  let all = sitemapCache.get(baseUrl);
  if (!all) {
    const res = await fetchText(`${baseUrl}/sitemap.xml`, {
      headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }),
      timeoutMs,
      retries: 0,
    });
    if (!res.ok || !res.text) return [];
    all = parsePorygonSitemap(res.text);
    if (all.length > 0) sitemapCache.set(baseUrl, all);
  }
  return type ? all.filter((i) => i.type === type) : all;
}

function mapByImdb(meta) {
  const imdb = String(meta?.imdbId || '').toLowerCase();
  if (!imdb) return null;
  if (IMDB_SLUGS[imdb]) {
    return { slug: IMDB_SLUGS[imdb], episode: meta.type === 'series' ? meta.episode : 1, checkYear: null };
  }
  if (imdb === POKEMON_IMDB_ID && meta.type === 'series') {
    const entry = POKEMON_SEASONS[meta.season];
    if (!entry) return { slug: null, episode: 1, checkYear: null };
    return { slug: entry[0], episode: entry[1] + Number(meta.episode || 1), checkYear: null };
  }
  return null;
}

export function clearPorygonCache() {
  sitemapCache.clear();
}

export async function resolvePorygonSubsStreams(meta, config = {}) {
  const baseUrl = String(config.porygonsubsBaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const isSeries = meta?.type === 'series';
  if (!isSeries && meta?.type !== 'movie') return [];
  if (isSeries && (!Number.isInteger(meta.season) || !Number.isInteger(meta.episode) || meta.season < 1 || meta.episode < 1)) {
    return [];
  }

  const pageTimeoutMs = Math.min(config.providerTimeoutMs || 15_000, 8000);
  const embedTimeoutMs = Math.min(config.providerTimeoutMs || 15_000, 7000);

  let target = mapByImdb(meta);
  if (target && !target.slug) return [];

  if (!target) {
    const titles = [meta?.title, meta?.originalTitle, ...(Array.isArray(meta?.titles) ? meta.titles : [])].filter(Boolean);
    if (!titles.length) return [];
    const items = await getSeriesList(baseUrl, meta.type, pageTimeoutMs);
    if (!items.length) return [];

    for (const rawTitle of titles) {
      const cleaned = analyzeTitle(rawTitle);
      const base = cleaned.base || String(rawTitle).trim();
      if (!base || !/[a-z]/i.test(base)) continue;
      // Preserve trailing numbers that are part of the title (e.g. "Kaiju No. 8", "Mob Psycho 100").
      const candidateBases = [String(rawTitle).trim(), base];
      for (const b of candidateBases) {
        const searchTerm = isSeries && meta.season > 1 && b === base ? `${b} ${meta.season}` : b;
        const hit = matchPorygonSeries(searchTerm, items, meta.year);
        if (hit) {
          target = {
            slug: hit.slug,
            episode: isSeries ? meta.episode : 1,
            checkYear: isSeries && meta.season > 1 ? null : Number(meta.year) || null,
          };
          break;
        }
      }
      if (target) break;
    }
  }
  if (!target?.slug) return [];

  const epUrl = `${baseUrl}/ver/${target.slug}-${target.episode || 1}`;
  let html = '';
  let cookie = '';
  try {
    const page = await withHttpResponse(
      epUrl,
      { headers: buildBrowserHeaders({ Referer: `${baseUrl}/` }), timeoutMs: pageTimeoutMs, retries: 0 },
      async (res) => ({
        ok: res.ok && res.status === 200,
        cookie: (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; '),
        text: res.ok ? await readBodyCapped(res, 1_500_000) : '',
      }),
    );
    if (!page.ok || !page.text) return [];
    html = page.text;
    cookie = page.cookie;
  } catch {
    return [];
  }

  const $ = cheerio.load(html);
  const snapshotRaw = $('[wire\\:snapshot]')
    .map((_, el) => $(el).attr('wire:snapshot') || '')
    .get()
    .find((s) => s.includes('"embed"'));
  if (!snapshotRaw) return [];

  let initialEmbed = '';
  try {
    initialEmbed = String(JSON.parse(snapshotRaw)?.data?.embed || '').trim();
  } catch {
    return [];
  }

  const pageYear = Number(
    $('div.text-gray-500 > span')
      .map((_, el) => $(el).text().trim())
      .get()
      .find(isYear),
  );
  if (target.checkYear && pageYear && Math.abs(pageYear - target.checkYear) > MAX_YEAR_DIFF) {
    return [];
  }

  const buttons = $("[data-position^='btn-'][wire\\:click^='selecServer']")
    .map((_, el) => {
      const click = $(el).attr('wire:click') || '';
      const [, idioma, server] = click.match(/idioma:\s*(\d+),\s*slug:\s*'(\w+)'/) || [];
      const langKey = ($(el).attr('data-position') || '').split('-')[1] || 'sub';
      return {
        index: _,
        language: LANG_MAP[langKey] || 'Subtitulado',
        idioma: Number(idioma),
        server: String(server || '').toLowerCase(),
      };
    })
    .get()
    .filter((b) => b.server && !UNSUPPORTED_SLUGS.has(b.server));

  if (buttons.length === 0 && !initialEmbed) return [];

  const updateUri = resolveUrl(epUrl, $('[data-update-uri]').attr('data-update-uri') || '/livewire/update');
  const csrf = String($('[data-csrf]').attr('data-csrf') || '').trim();

  const serverItems = [];
  if (initialEmbed && /^https?:\/\//i.test(initialEmbed) && !UNSUPPORTED_URL_RE.test(initialEmbed)) {
    const firstLang = buttons[0]?.language || 'Subtitulado';
    serverItems.push({ name: 'Embed', code: initialEmbed, url: '', language: firstLang });
  }

  const extraButtons = buttons.filter((b) => b.index !== 0).slice(0, 5);
  if (extraButtons.length > 0 && updateUri && csrf) {
    const fetchedEmbeds = await mapLimit(extraButtons, 3, async (btn) => {
      const body = JSON.stringify({
        _token: csrf,
        components: [
          {
            snapshot: snapshotRaw,
            updates: {},
            calls: [{ path: '', method: 'selecServer', params: [{ idioma: btn.idioma, slug: btn.server }] }],
          },
        ],
      });
      const res = await fetchJson(updateUri, {
        method: 'POST',
        body,
        headers: {
          ...buildBrowserHeaders({ Referer: epUrl }),
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Livewire': '1',
          ...(cookie ? { Cookie: cookie } : {}),
        },
        timeoutMs: pageTimeoutMs,
        retries: 0,
        dedupe: false,
      });
      if (!res.ok || !res.data) return [];
      try {
        const snap = JSON.parse(res.data.components?.[0]?.snapshot || '{}');
        const embed = String(snap?.data?.embed || '').trim();
        if (!/^https?:\/\//i.test(embed) || UNSUPPORTED_URL_RE.test(embed)) return [];
        return [{ name: btn.server, code: embed, url: '', language: btn.language }];
      } catch {
        return [];
      }
    });
    serverItems.push(...fulfilledValues(fetchedEmbeds));
  }

  if (serverItems.length === 0) return [];
  const resolved = await mapLimit(serverItems.slice(0, 6), 3, (srv) =>
    resolveServer(srv, { referer: epUrl, timeoutMs: embedTimeoutMs }),
  );
  return toCandidates(fulfilledValues(resolved), PROVIDER);
}
