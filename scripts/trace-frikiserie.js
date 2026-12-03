import { fetchText } from '../src/utils/http.js';

const origin = 'https://www.frikiserie.com';
const url = `${origin}/assets/data/capitulos.json`;
const response = await fetchText(url, { timeoutMs: 8000, retries: 0, maxBytes: 25_000_000 });
const safe = (text) => String(text ?? '').replace(/[^\w./-]/g, '').slice(0, 70);
function report(message) { console.log(`::notice::FrikiSeries ${message}`); }
function format(value) {
  if (Array.isArray(value)) return `array(${value.length})`;
  if (value && typeof value === 'object') return `obj(${Object.keys(value).slice(0, 14).map(safe).join(',')})`;
  if (/^(?:https?:)?\/\//.test(String(value))) {
    try { return new URL(value, origin).hostname; } catch { return 'url'; }
  }
  return /^\d{1,4}$/.test(String(value)) || typeof value === 'boolean' ? String(value) : `${typeof value}(${String(value ?? '').length})`;
}
try {
  const data = JSON.parse(response.text);
  report(`capítulos HTTP ${response.status} bytes=${response.text.length}: ${format(data)}`);
  function show(value, label, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 2) return;
    if (Array.isArray(value)) {
      report(`${label}: ${value.length} elementos; primero ${format(value[0])}`);
      show(value[0], `${label}[0]`, depth + 1);
      for (const item of value.filter((entry) => /initial.d|patlabor/i.test(Object.values(entry || {}).filter((v) => typeof v === 'string' && !/^https?:/.test(v)).join(' '))).slice(0, 3)) show(item, `${label}[muestra]`, depth + 1);
    } else {
      report(`${label}: ${Object.entries(value).slice(0, 18).map(([k, v]) => `${safe(k)}=${format(v)}`).join(' | ')}`);
      for (const [k, v] of Object.entries(value).filter(([k, v]) => /initial.d|patlabor/i.test(k) || Array.isArray(v)).slice(0, 3)) show(v, `${label}.${safe(k)}`, depth + 1);
    }
  }
  show(data, 'raíz');
} catch {
  const beginning = response.text.slice(0, 1000);
  const keys = [...new Set([...beginning.matchAll(/"([a-zA-Z0-9_-]{1,45})"\s*:/g)].map((match) => safe(match[1])))];
  report(`capítulos HTTP ${response.status} bytes=${response.text.length} raíz=${beginning.trim().startsWith('[') ? 'array' : 'objeto'}; campos=${keys.join(',') || '-'}; sin JSON completo`);
}
