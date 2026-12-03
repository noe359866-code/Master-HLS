import * as cheerio from 'cheerio';
import { fetchText } from '../src/utils/http.js';

const origin = 'https://www.frikiserie.com';
const paths = ['/series', '/lista-series/initial-d', '/lista-series/patlabor', '/ver-serie/los-caballeros-del-zodiaco-1986'];
const safe = (text) => String(text || '').replace(/[^\w./-]/g, '').slice(0, 70);
const host = (raw) => { try { return new URL(raw, origin).hostname; } catch { return '-'; } };
for (const path of paths) {
  const result = await fetchText(origin + path, { timeoutMs: 8000, retries: 0 });
  const $ = cheerio.load(result.text);
  const cards = $('a[href^="/lista-series/"],a[href^="/ver-serie/"],a[href*="frikiserie.com/lista-series/"]');
  const frames = $('iframe').map((_, node) => host($(node).attr('src') || $(node).attr('data-src'))).get();
  const scripts = $('script').map((_, node) => {
    const el = $(node);
    const src = el.attr('src');
    const text = el.html() || '';
    if (src) return host(src) === new URL(origin).hostname ? safe(new URL(src, origin).pathname) : host(src);
    const tokens = [...new Set(text.match(/(?:\/api\/[a-z0-9/-]+|\b(?:initialState|episodes|episode|temporada|season|capitulos|videoId|iframe|ok\.ru|supabase|fetch|videoUrl|playVideo|onclick)\b)/gi) || [])].slice(0, 14);
    const schema = [];
    if (el.attr('type') === 'application/json' || el.attr('type') === 'application/ld+json') {
      try {
        const data = JSON.parse(text);
        function visit(value, key, depth) {
          if (value === null || typeof value !== 'object' || depth > 3 || schema.length >= 12) return;
          if (Array.isArray(value)) {
            schema.push(`${key}[${value.length}]`);
            visit(value[0], `${key}[]`, depth + 1);
          } else {
            schema.push(`${key}{${Object.keys(value).slice(0, 15).map(safe).join(',')}}`);
            for (const child of Object.keys(value).slice(0, 15)) visit(value[child], safe(child), depth + 1);
          }
        }
        visit(data, 'root', 0);
      } catch { /* not JSON */ }
    }
    return `${safe(el.attr('id') || el.attr('type') || 'js')}:${text.length}(${tokens.join(',') || '-'};${schema.join(' ') || '-'})`;
  }).get();
  const clicks = $('button, [onclick], [role="button"]').toArray().slice(0, 80);
  const attrs = [...new Set(clicks.flatMap((node) => Object.keys(node.attribs || {}).filter((key) => /^data-|^onclick$/.test(key))))];
  const shape = clicks.filter((node) => node.attribs?.onclick).slice(0, 6).map((node) => safe(node.attribs.onclick.split('(')[0]));
  const forms = $('input[name]').map((_, el) => safe($(el).attr('name'))).get();
  console.log(`::notice::FrikiSeries ${path} HTTP ${result.status}; cards=${cards.length}; iframes=${frames.join(',') || '-'}; forms=${forms.join(',') || '-'}; attrs=${attrs.map(safe).join(',') || '-'}; clicks=${shape.join(',') || '-'}; scripts=${[...new Set(scripts)].slice(0, 20).join(' | ').slice(0, 1850)}`);
}

const page = await fetchText(origin + '/series', { timeoutMs: 8000, retries: 0 });
const $ = cheerio.load(page.text);
const state = JSON.parse($('#ng-state').text() || '{}');
const rows = Array.isArray(state['data-info']) ? state['data-info'] : [];
const typeCounts = new Map();
for (const row of rows) typeCounts.set(safe(row.tipo), (typeCounts.get(safe(row.tipo)) || 0) + 1);
const summaries = [];
for (const sample of ['initial-d', 'patlabor', 'cool-mccool', 'sherlock-holmes']) {
  const related = rows.filter((row) => String(row.slug || '').toLowerCase().includes(sample) || String(row.irAListaVideo || '').toLowerCase().includes(sample));
  const body = related.slice(0, 5).map((r) => {
    const shape = (v) => Array.isArray(v) ? `array(${v.length},${Object.keys(v[0] || {}).map(safe).join(',')})` : v && typeof v === 'object' ? `obj(${Object.keys(v).map(safe).join(',')})` : `${typeof v}(${typeof v === 'string' && /^https?:\/\//.test(v) ? host(v) : String(v ?? '').length})`;
    return `slug=${safe(r.slug)},tipo=${safe(r.tipo)},fecha=${safe(r.fecha)},total=${safe(r.totalCapitulos)},lista=${typeof r.irAListaVideo === 'boolean' ? r.irAListaVideo : safe(r.irAListaVideo)},video=${shape(r.video)},extras=${Object.keys(r).map(safe).join(',')}`;
  });
  summaries.push(`${sample} total=${related.length}: ${body.join(' | ') || '-'}`);
}
console.log(`::notice::FrikiSeries tipos: ${[...typeCounts].map(([type, count]) => `${type}:${count}`).join(',')}`);
for (const sample of summaries) console.log(`::notice::FrikiSeries filas ${sample}`);
