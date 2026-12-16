import { pathToFileURL } from 'node:url';
import * as cheerio from 'cheerio';
import { extractMediaUrlsFromText } from '../src/extractors/hosts.js';
import { fetchEmbed69Page } from '../src/providers/flixlatam.js';
import { resolveEmbed69Html } from '../src/utils/crypto.js';
import { extractEmbedCandidates } from '../src/utils/embeds.js';
import { withBudget } from '../src/utils/context.js';
import { buildBrowserHeaders, fetchText } from '../src/utils/http.js';
import { classifyMediaUrl } from '../src/utils/stream.js';
import { describePage } from './smoke-providers.js';

// Read-only, bounded follow-up for an embed which returned HTML but no stream.
// Do not log raw HTML, paths, query strings, redirects, tokens or media URLs.
const samples = [
  ['VideoApp', 'https://videoapp.mov/e/movie/157336', 'https://pelisjuanita.org/'],
  ['VideoAPI', 'https://videoapi.la/e/movie/157336', 'https://videoapi.la/'],
  ['Embed69', 'https://embed69.org/f/tt0816692/', 'https://flixlatam.com/'],
];

function hostOf(raw, base) {
  try {
    const url = new URL(raw, base);
    if (!['https:', 'http:'].includes(url.protocol)) return '';
    return /^[a-z0-9.-]{1,110}$/i.test(url.hostname) ? url.hostname.toLowerCase() : 'otro-host';
  } catch {
    return '';
  }
}

function hostsOf(urls, base) {
  return [...new Set(urls.map((url) => hostOf(url, base)).filter(Boolean))].slice(0, 5);
}

/** Only structural facts, never the embedded URLs (which can be signed). */
export function describePlayer(html, url) {
  const text = String(html || '').slice(0, 300_000);
  const $ = cheerio.load(text);
  const frames = $('iframe').toArray().flatMap((el) =>
    ['data-src', 'data-lazy-src', 'src'].map((attr) => $(el).attr(attr)).filter(Boolean));
  const candidates = extractEmbedCandidates(text, url, { scanSameOrigin: false });
  return {
    inline: extractMediaUrlsFromText(text, url).length,
    frames: frames.length,
    frameHosts: hostsOf(frames, url),
    embeddable: candidates.length,
    embedHosts: hostsOf(candidates, url),
    dataLink: /\bdataLink\s*=\s*\[/.test(text),
    sortedEmbeds: (text.match(/\bsortedEmbeds\s*["']?\s*:/g) || []).length,
    goToPlayer: /go_to_player(?:Vast)?\s*\(/i.test(text),
    playbackForm: $('form#playback').length > 0,
    redirectScript: /(?:window|top|self|document)?\.?location(?:\.(?:href|replace|assign))?\s*[=(]/i.test(text),
    mediaConfig: /(?:sources|tracks|playlist|m3u8|hlsManifestUrl)\s*[:=]/i.test(text),
    scriptCount: $('script').length,
  };
}

function annotate(message) {
  const safe = message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(process.env.GITHUB_ACTIONS ? `::notice::${safe}` : message);
}

async function inspect([name, url, referer]) {
  return withBudget(24_000, async () => {
    const response = name === 'Embed69'
      ? await fetchEmbed69Page(url, { referer, timeoutMs: 8500 })
      : await fetchText(url, {
        headers: buildBrowserHeaders({ Referer: referer, Origin: new URL(referer).origin }),
        timeoutMs: 8500, retries: 0, maxBytes: 1_000_000,
      });
    const finalUrl = response.url || url;
    const page = describePage(response, url);
    if (!response.ok || !response.text) return `${name}: HTTP ${page.status} ${page.kind} host=${page.host}`;
    const shape = describePlayer(response.text, finalUrl);
    const parsed = name === 'Embed69' ? await resolveEmbed69Html(response.text, finalUrl) : [];
    const links = [
      ...extractEmbedCandidates(response.text.slice(0, 300_000), finalUrl, { scanSameOrigin: false }),
      ...parsed.map((server) => server.url),
    ];
    const targets = [...new Set(links)].filter((link) => !classifyMediaUrl(link)).slice(0, 2);
    const downstream = await Promise.all(targets.map(async (link) => {
      const res = await fetchText(link, {
        headers: buildBrowserHeaders({ Referer: `${new URL(finalUrl).origin}/` }),
        timeoutMs: 4500, retries: 0, maxBytes: 300_000,
      });
      const detail = describePage(res, link);
      const nested = res.ok && res.text ? describePlayer(res.text, res.url || link) : null;
      return `${hostOf(link)}:${detail.status}/${detail.kind}/titulo=${detail.title || '-'}` +
        `/media=${nested?.inline ?? 0}/iframes=${nested?.frames ?? 0}` +
        `/hosts=${nested?.frameHosts.join(',') || '-'}/scripts=${nested?.scriptCount ?? 0}`;
    }));
    return `${name}: HTTP ${page.status} ${page.kind} host=${page.host}; ` +
      `iframes=${shape.frames} hosts=${shape.frameHosts.join(',') || '-'}; ` +
      `embeds=${shape.embeddable} hosts=${shape.embedHosts.join(',') || '-'}; ` +
      `inline=${shape.inline} scripts=${shape.scriptCount} dataLink=${shape.dataLink} ` +
      `sortedEmbeds=${shape.sortedEmbeds} go_to_player=${shape.goToPlayer} ` +
      `playbackForm=${shape.playbackForm} redirectScript=${shape.redirectScript} mediaConfig=${shape.mediaConfig}; ` +
      `servidores-interpretados=${parsed.length} hosts=${hostsOf(parsed.map((server) => server.url), finalUrl).join(',') || '-'}; ` +
      `subpáginas=${downstream.join(',') || '-'}`;
  }, { enforce: true }).catch(() => `${name}: diagnóstico sin completar (timeout/error)`);
}

export async function main() {
  // One annotation per player, even if the sibling smoke step failed.
  const results = await Promise.all(samples.map(inspect));
  for (const line of results) annotate(line);
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
