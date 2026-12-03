import * as cheerio from 'cheerio';
import { mapLimit, fulfilledValues } from '../src/utils/async.js';
import { buildApiHeaders, buildBrowserHeaders, fetchJson, fetchText, resolveUrl } from '../src/utils/http.js';

// Inspect HTML and public entry scripts without executing website code. Asset
// requests stay on LaMovie's origin; the known SpinFlix API probe is separate.
const pageUrl = 'https://lamovie.org/';
const apiUrl = 'https://lamoviebot.tvymas.workers.dev';
const page = await fetchText(pageUrl, { timeoutMs: 6000, retries: 0, maxBytes: 512_000 });
const $ = cheerio.load(page.text || '');
const assets = new Set();
const final = new URL(page.url || pageUrl);
$('script[src], link[rel="modulepreload"][href]').each((_, el) => {
  const href = resolveUrl(final.href, $(el).attr('src') || $(el).attr('href'));
  if (!href) return;
  const asset = new URL(href);
  if (asset.origin === final.origin && final.origin === new URL(pageUrl).origin && /\.(?:m?js)$/i.test(asset.pathname)) assets.add(href);
});

const downloaded = fulfilledValues(await mapLimit([...assets].slice(0, 4), 2, async (url) => {
  const res = await fetchText(url, { headers: buildBrowserHeaders({ Referer: final.href }), timeoutMs: 7000, retries: 0, maxBytes: 2_000_000 });
  return [res];
}));
const source = [page.text, ...downloaded.filter((res) => res.ok).map((res) => res.text)].join('\n');
const hosts = [...new Set((source.match(/https?:\/\/[a-z0-9.-]+(?=[:/"'`\s])/gi) || [])
  .map((value) => new URL(value).hostname).filter((host) => /lamovie|spinoff|workers\.dev|supabase|tmdb|themoviedb/i.test(host)))].slice(0, 12);
const hints = ['/search', '/buscar', '/pelicula', '/serie', '/streamurl', 'embeds', 'fetch', 'axios'].filter((key) => source.includes(key));
const state = ['__NEXT_DATA__', '__NUXT__', 'id="root"', 'id="app"'].filter((key) => page.text.includes(key));
function report(message) {
  const safe = message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(process.env.GITHUB_ACTIONS ? `::notice::${safe}` : safe);
}
report(`LaMovie: HTTP ${page.status}; host final=${final.host}; raíz=${final.pathname === '/'}; assets=${downloaded.filter((res) => res.ok).length}/${assets.size}; estado=${state.join(',') || '-'}; hosts=${hosts.join(',') || '-'}; pistas=${hints.join(',') || '-'}`);

for (const referer of ['https://spinoff.link/', pageUrl]) {
  const res = await fetchJson(`${apiUrl}/search?q=Interstellar&page=1`, { headers: buildApiHeaders({ Referer: referer }), timeoutMs: 7000, retries: 0 });
  const items = res.data?.results || res.data?.items;
  const matched = Array.isArray(items) && items.some((item) => /^interstellar$/i.test(item?.title || '') || item?.imdb_id === 'tt0816692');
  report(`LaMovieBot: referer=${new URL(referer).host}; HTTP ${res.status}; JSON=${res.ok}; resultados=${Array.isArray(items) ? items.length : 0}; Interstellar=${matched}`);
}
