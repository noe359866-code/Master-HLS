/**
 * Canonical audio-language metadata shared by providers, serialization and the
 * optional per-install filter. Subtitle languages are deliberately not included
 * in these lists: a VTT track is not evidence of the audio language.
 */

export const LANGUAGE_DEFINITIONS = Object.freeze({
  LAT: { label: 'Latino', flag: '🇲🇽' },
  CAST: { label: 'Castellano', flag: '🇪🇸' },
  ESP: { label: 'Español', flag: '🇪🇸' },
  ENG: { label: 'Inglés', flag: '🇺🇸' },
  DUAL: { label: 'Dual', flag: '🌐' },
  MULTI: { label: 'Multi', flag: '🌐' },
  TUR: { label: 'Turco', flag: '🇹🇷' },
  RUS: { label: 'Ruso', flag: '🇷🇺' },
  FRA: { label: 'Francés', flag: '🇫🇷' },
  DEU: { label: 'Alemán', flag: '🇩🇪' },
  ITA: { label: 'Italiano', flag: '🇮🇹' },
  POR: { label: 'Portugués', flag: '🇵🇹' },
  JPN: { label: 'Japonés', flag: '🇯🇵' },
  KOR: { label: 'Coreano', flag: '🇰🇷' },
  ZHO: { label: 'Chino', flag: '🇨🇳' },
  ARA: { label: 'Árabe', flag: '🇸🇦' },
  HIN: { label: 'Hindi', flag: '🇮🇳' },
  NLD: { label: 'Neerlandés', flag: '🇳🇱' },
  POL: { label: 'Polaco', flag: '🇵🇱' },
  SWE: { label: 'Sueco', flag: '🇸🇪' },
  DAN: { label: 'Danés', flag: '🇩🇰' },
  FIN: { label: 'Finés', flag: '🇫🇮' },
  NOR: { label: 'Noruego', flag: '🇳🇴' },
  CES: { label: 'Checo', flag: '🇨🇿' },
  ELL: { label: 'Griego', flag: '🇬🇷' },
  HEB: { label: 'Hebreo', flag: '🇮🇱' },
  IND: { label: 'Indonesio', flag: '🇮🇩' },
  THA: { label: 'Tailandés', flag: '🇹🇭' },
  VIE: { label: 'Vietnamita', flag: '🇻🇳' },
  RON: { label: 'Rumano', flag: '🇷🇴' },
  HUN: { label: 'Húngaro', flag: '🇭🇺' },
  UKR: { label: 'Ucraniano', flag: '🇺🇦' },
  FAS: { label: 'Persa', flag: '🇮🇷' },
  SUB: { label: 'Subtitulado', flag: '📝' },
  ORG: { label: 'Audio original', flag: '🎙' },
  UNK: { label: 'Audio N/D', flag: '🎧' },
});

const DEFINITIONS = [
  ['LAT', /\b(?:latino|latam|latin american|es 419|es mx)\b/, /\b(?:lat|mx)\b/],
  ['CAST', /\b(?:castellano|castillian|spain|espana|spanish spain|es es)\b/, /\b(?:cast|cas)\b/],
  ['ESP', /\b(?:spanish|espanol)\b/, /\b(?:es|spa|esp)\b/],
  ['ENG', /\b(?:english|ingles)\b/, /\b(?:en|eng)\b/],
  ['TUR', /\b(?:turkish|turco|turkce)\b/, /\b(?:tr|tur)\b/],
  ['RUS', /\b(?:russian|ruso)\b/, /\b(?:ru|rus)\b/],
  ['FRA', /\b(?:french|frances)\b/, /\b(?:fr|fra|fre)\b/],
  ['DEU', /\b(?:german|aleman)\b/, /\b(?:de|deu|ger)\b/],
  ['ITA', /\b(?:italian|italiano)\b/, /\b(?:it|ita)\b/],
  ['POR', /\b(?:portuguese|portugues)\b/, /\b(?:pt|por)\b/],
  ['JPN', /\b(?:japanese|japones)\b/, /\b(?:ja|jpn)\b/],
  ['KOR', /\b(?:korean|coreano)\b/, /\b(?:ko|kor)\b/],
  ['ZHO', /\b(?:chinese|chino)\b/, /\b(?:zh|zho|chi)\b/],
  ['ARA', /\b(?:arabic|arabe)\b/, /\b(?:ar|ara)\b/],
  ['HIN', /\b(?:hindi)\b/, /\b(?:hi|hin)\b/],
  ['NLD', /\b(?:dutch|neerlandes)\b/, /\b(?:nl|nld)\b/],
  ['POL', /\b(?:polish|polaco)\b/, /\b(?:pl|pol)\b/],
  ['SWE', /\b(?:swedish|sueco)\b/, /\b(?:sv|swe)\b/],
  ['DAN', /\b(?:danish|danes)\b/, /\b(?:da|dan)\b/],
  ['FIN', /\b(?:finnish|fines)\b/, /\b(?:fi|fin)\b/],
  ['NOR', /\b(?:norwegian|noruego)\b/, /\b(?:nor)\b/],
  ['CES', /\b(?:czech|checo)\b/, /\b(?:cs|ces)\b/],
  ['ELL', /\b(?:greek|griego)\b/, /\b(?:ell|gre)\b/],
  ['HEB', /\b(?:hebrew|hebreo)\b/, /\b(?:heb)\b/],
  ['IND', /\b(?:indonesian|indonesio)\b/, /\b(?:ind)\b/],
  ['THA', /\b(?:thai|tailandes)\b/, /\b(?:th|tha)\b/],
  ['VIE', /\b(?:vietnamese|vietnamita)\b/, /\b(?:vi|vie)\b/],
  ['RON', /\b(?:romanian|rumano)\b/, /\b(?:ro|ron)\b/],
  ['HUN', /\b(?:hungarian|hungaro)\b/, /\b(?:hu|hun)\b/],
  ['UKR', /\b(?:ukrainian|ucraniano)\b/, /\b(?:uk|ukr)\b/],
  ['FAS', /\b(?:persian|farsi|persa)\b/, /\b(?:fa|fas)\b/],
];

const LANGUAGE_NAME_TOKENS = new Set([
  'latino', 'latam', 'latin', 'american', 'castellano', 'castillian', 'spain', 'espana',
  'spanish', 'espanol', 'english', 'ingles', 'turkish', 'turco', 'turkce', 'russian', 'ruso',
  'french', 'frances', 'german', 'aleman', 'italian', 'italiano', 'portuguese', 'portugues',
  'japanese', 'japones', 'korean', 'coreano', 'chinese', 'chino', 'arabic', 'arabe', 'hindi',
  'dutch', 'neerlandes', 'polish', 'polaco', 'swedish', 'sueco', 'danish', 'danes', 'finnish',
  'fines', 'norwegian', 'noruego', 'czech', 'checo', 'greek', 'griego', 'hebrew', 'hebreo',
  'indonesian', 'indonesio', 'thai', 'tailandes', 'vietnamese', 'vietnamita', 'romanian', 'rumano',
  'hungarian', 'hungaro', 'ukrainian', 'ucraniano', 'persian', 'farsi', 'persa', 'audio',
  'original', 'dual', 'multi', 'multiaudio', 'multilanguage', 'language', 'idioma', 'idiomas',
  'sub', 'subtitulado', 'subtitulada', 'vose', 'vo', 'org', 'unk', 'und', 'no', 'identificado', 'sin',
]);

const LANGUAGE_TAG_TOKENS = new Set([
  'lat', 'mx', 'cast', 'cas', 'es', 'spa', 'esp', 'en', 'eng', 'us', 'gb',
  'tr', 'tur', 'ru', 'rus', 'fr', 'fra', 'fre', 'de', 'deu', 'ger', 'it', 'ita',
  'pt', 'por', 'ja', 'jpn', 'ko', 'kor', 'zh', 'zho', 'chi', 'ar', 'ara',
  'hi', 'hin', 'nl', 'nld', 'pl', 'pol', 'sv', 'swe', 'da', 'dan', 'fi', 'fin',
  'nor', 'cs', 'ces', 'ell', 'gre', 'heb', 'ind', 'th', 'tha', 'vi', 'vie',
  'ro', 'ron', 'hu', 'hun', 'uk', 'ukr', 'fa', 'fas', '419', 'dual', 'multi',
  'audio', 'original', 'vo', 'sub', 'und', 'org', 'unk',
]);

export const AUDIO_FILTER_OPTIONS = Object.freeze([
  { value: 'all', label: 'Todos los audios' },
  { value: 'lat', label: 'Latino' },
  { value: 'cast', label: 'Castellano' },
  { value: 'esp', label: 'Español sin especificar' },
  { value: 'eng', label: 'Inglés' },
  { value: 'dual', label: 'Dual (dos audios)' },
  { value: 'tur', label: 'Turco' },
  { value: 'rus', label: 'Ruso' },
  { value: 'multi', label: 'Multi-idioma (tres o más)' },
  { value: 'fra', label: 'Francés' },
  { value: 'deu', label: 'Alemán' },
  { value: 'ita', label: 'Italiano' },
  { value: 'por', label: 'Portugués' },
  { value: 'jpn', label: 'Japonés' },
  { value: 'kor', label: 'Coreano' },
  { value: 'zho', label: 'Chino' },
  { value: 'ara', label: 'Árabe' },
  { value: 'hin', label: 'Hindi' },
  { value: 'nld', label: 'Neerlandés' },
  { value: 'pol', label: 'Polaco' },
  { value: 'swe', label: 'Sueco' },
  { value: 'dan', label: 'Danés' },
  { value: 'fin', label: 'Finés' },
  { value: 'nor', label: 'Noruego' },
  { value: 'ces', label: 'Checo' },
  { value: 'ell', label: 'Griego' },
  { value: 'heb', label: 'Hebreo' },
  { value: 'ind', label: 'Indonesio' },
  { value: 'tha', label: 'Tailandés' },
  { value: 'vie', label: 'Vietnamita' },
  { value: 'ron', label: 'Rumano' },
  { value: 'hun', label: 'Húngaro' },
  { value: 'ukr', label: 'Ucraniano' },
  { value: 'fas', label: 'Persa' },
  { value: 'other', label: 'Otros idiomas identificados' },
  { value: 'unknown', label: 'Audio no identificado' },
]);

export const AUDIO_FILTER_VALUES = Object.freeze(AUDIO_FILTER_OPTIONS.map(({ value }) => value));
const FILTER_VALUES = new Set(AUDIO_FILTER_VALUES);
// `other` is an aggregate, not a hidden list of languages without a dedicated
// option. It overlaps the individual non-Spanish/English filters and never
// treats provider-specific fallback labels as identified audio.
const CORE_AUDIO_CODES = new Set(['LAT', 'CAST', 'ESP', 'ENG']);

export function foldLanguageText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[øØ]/g, 'o')
    .replace(/[łŁ]/g, 'l')
    .replace(/[đĐ]/g, 'd')
    .replace(/[ß]/g, 'ss')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function normalizeAudioFilter(value, fallback = 'all') {
  const normalized = String(value ?? '').trim().toLowerCase();
  return FILTER_VALUES.has(normalized) ? normalized : fallback;
}

export function isAudioFilter(value) {
  return FILTER_VALUES.has(String(value ?? '').trim().toLowerCase());
}

/** Extract only explicit language names/codes; never infer from a title alone. */
export function extractAudioLanguageCodes(value, { shortCodes = true, shortCodeText = false } = {}) {
  const folded = foldLanguageText(value);
  const text = ` ${folded} `;
  if (!folded) return [];
  const codes = [];
  // Short ISO codes are safe in a language tag or an explicit release-language
  // context. Scanning every word of an arbitrary title would turn "It" into
  // Italian, "No" into Norwegian, and similar false positives.
  const tagTokens = folded.split(' ').filter(Boolean);
  const onlyTags = tagTokens.length > 0 && tagTokens.every((token) => LANGUAGE_TAG_TOKENS.has(token));
  const languageContext = shortCodeText || onlyTags
    || (tagTokens.length > 0 && tagTokens.every((token) =>
      LANGUAGE_NAME_TOKENS.has(token) || LANGUAGE_TAG_TOKENS.has(token)));
  for (const [code, names, short] of DEFINITIONS) {
    // Regional Spanish tags are one language, not regional + generic Spanish.
    const shortText = code === 'ESP' ? text.replace(/\bes\s+(?:419|mx|es)\b/g, ' ') : text;
    const shortMatch = shortCodes && languageContext && short.test(shortText);
    if ((languageContext && names.test(text)) || shortMatch) {
      if (!codes.includes(code)) codes.push(code);
    }
  }
  // A regional description is one Spanish track, not an additional generic
  // Spanish track: "español latino" = LAT and "spanish spain" = CAST.
  if (codes.includes('LAT') && codes.includes('ESP')
    && /\b(?:espanol latino|latino espanol|spanish latin|latin spanish|es 419|es mx)\b/.test(folded)) {
    codes.splice(codes.indexOf('ESP'), 1);
  }
  if (codes.includes('CAST') && codes.includes('ESP')
    && /\b(?:espanol castellano|castellano espanol|spanish spain|es es)\b/.test(folded)) {
    codes.splice(codes.indexOf('ESP'), 1);
  }
  return codes;
}

export function audioLanguageEvidence(value, { shortCodes = true, shortCodeText = false } = {}) {
  const text = foldLanguageText(value);
  return {
    codes: extractAudioLanguageCodes(value, { shortCodes, shortCodeText }),
    dual: /\bdual\b/.test(text),
    multi: /\b(?:multi|multiaudio|multi audio|multilanguage|multi language)\b/.test(text),
  };
}

function definitionLabel(code) {
  const definition = LANGUAGE_DEFINITIONS[code];
  return definition ? `${definition.flag} ${definition.label}` : '';
}

/** Return the same {code, label} shape used by the legacy stream serializer. */
export function normalizeLanguageValue(rawLang = '', { legacyAliases = false } = {}) {
  const raw = String(rawLang ?? '').trim();
  const folded = foldLanguageText(raw);
  // ESP is the internal canonical code for unspecified Spanish. Lowercase
  // `esp` was historically used by a few providers for Castilian; retain that
  // legacy reading while allowing the new canonical code to round-trip.
  if (raw === 'ESP' && !legacyAliases) return { code: 'ESP', label: definitionLabel('ESP') };
  if (legacyAliases && (raw === 'ESP' || folded === 'esp')) return { code: 'CAST', label: definitionLabel('CAST') };
  if (/^(?:vo|jap|orig|original)$/.test(folded)) {
    return { code: 'SUB', label: definitionLabel('SUB') };
  }
  if (folded === 'unk') return { code: 'UNK', label: definitionLabel('UNK') };
  if (folded === 'dual') return { code: 'DUAL', label: definitionLabel('DUAL') };
  if (folded === 'multi') return { code: 'MULTI', label: definitionLabel('MULTI') };
  if (folded === 'org') return { code: 'ORG', label: definitionLabel('ORG') };
  if (!folded || /^(?:no identificado|unknown|und|n d|sin idioma)$/.test(folded)) {
    return { code: 'UNK', label: definitionLabel('UNK') };
  }
  if (/\b(?:audio original|original audio|idioma original|vo original)\b/.test(folded)) {
    return { code: 'ORG', label: definitionLabel('ORG') };
  }
  if (/\b(?:sub|subtitulado|subtitulada|vose|subtitles?)\b/.test(folded)) {
    return { code: 'SUB', label: definitionLabel('SUB') };
  }

  const evidence = audioLanguageEvidence(raw);
  const explicitMulti = evidence.multi;
  const explicitDual = evidence.dual && !explicitMulti;
  if (explicitMulti || evidence.codes.length > 2) {
    return { code: 'MULTI', label: definitionLabel('MULTI') };
  }
  if (explicitDual || evidence.codes.length === 2) {
    return { code: 'DUAL', label: definitionLabel('DUAL') };
  }
  if (evidence.codes.length === 1) {
    const code = evidence.codes[0];
    return { code, label: definitionLabel(code) };
  }
  if (explicitDual) return { code: 'DUAL', label: definitionLabel('DUAL') };

  // Preserve the old fallback for provider-specific labels instead of
  // silently turning an unknown language into Spanish or English.
  return {
    code: String(rawLang || '').trim().toLowerCase().toUpperCase().slice(0, 8),
    label: `🎧 ${raw}`,
  };
}

export function languageLabelForCodes(codes, { multi = false, dual = false } = {}) {
  const unique = [...new Set((Array.isArray(codes) ? codes : [])
    .map((code) => String(code || '').toUpperCase())
    .filter((code) => LANGUAGE_DEFINITIONS[code]
      && !['DUAL', 'MULTI', 'SUB', 'ORG', 'UNK'].includes(code)))];
  if (!unique.length) {
    if (multi) return definitionLabel('MULTI');
    if (dual) return definitionLabel('DUAL');
    return definitionLabel('UNK');
  }
  if (unique.length === 1 && !multi && !dual) return definitionLabel(unique[0]);
  const names = unique.map((code) => LANGUAGE_DEFINITIONS[code].label);
  if (multi || unique.length > 2) return `🌐 Multi · ${names.join(' + ')}`;
  return `🌐 Dual · ${names.join(' + ')}`;
}

/** Normalize a candidate without erasing the legacy ESP alias used by old providers. */
export function normalizeCandidateLanguage(candidate = {}) {
  const canonical = Array.isArray(candidate.audioLanguages) || candidate.audioLanguageCanonical === true;
  return normalizeLanguageValue(candidate.language, { legacyAliases: !canonical });
}

/** Codes used by the filter, including tracks within a dual/multi file. */
export function audioLanguageCodes(candidate = {}) {
  if (Array.isArray(candidate.audioLanguages) && candidate.audioLanguages.length) {
    return [...new Set(candidate.audioLanguages
      .map((code) => String(code || '').toUpperCase())
      .filter((code) => LANGUAGE_DEFINITIONS[code]))];
  }
  const code = normalizeCandidateLanguage(candidate).code;
  // Provider-specific fallback labels (for example `TEMPLATE`) are not
  // evidence of a known language. Keep them displayable by the legacy
  // serializer, but treat them as unknown to the audio filter.
  return LANGUAGE_DEFINITIONS[code] ? [code] : [];
}

export function matchesAudioLanguage(candidate, filter = 'all') {
  const selected = normalizeAudioFilter(filter);
  if (selected === 'all') return true;
  const codes = audioLanguageCodes(candidate);
  const primary = normalizeCandidateLanguage(candidate).code;
  if (selected === 'unknown') return primary === 'UNK' || codes.length === 0 || codes.every((code) => code === 'UNK');
  if (selected === 'dual') {
    return primary === 'DUAL' || codes.includes('DUAL')
      || codes.filter((code) => !['DUAL', 'MULTI', 'UNK', 'SUB', 'ORG'].includes(code)).length === 2;
  }
  if (selected === 'multi') {
    return primary === 'MULTI' || codes.includes('MULTI')
      || codes.filter((code) => !['DUAL', 'MULTI', 'UNK', 'SUB', 'ORG'].includes(code)).length > 2;
  }
  if (selected === 'other') {
    return codes.some((code) => !CORE_AUDIO_CODES.has(code)
      && !['DUAL', 'MULTI', 'UNK', 'SUB', 'ORG'].includes(code));
  }
  const wanted = selected.toUpperCase();
  return primary === wanted || codes.includes(wanted);
}

export function filterCandidatesByAudioLanguage(candidates, filter = 'all') {
  const selected = normalizeAudioFilter(filter);
  if (selected === 'all') return Array.isArray(candidates) ? candidates : [];
  return (Array.isArray(candidates) ? candidates : []).filter((candidate) => matchesAudioLanguage(candidate, selected));
}

/** ISO-639-2 labels for Stremio subtitle tracks, not for audio filtering. */
export function subtitleLanguageCode(value) {
  const code = normalizeLanguageValue(value).code;
  const map = {
    LAT: 'spa', CAST: 'spa', ESP: 'spa', ENG: 'eng', TUR: 'tur', RUS: 'rus',
    FRA: 'fra', DEU: 'deu', ITA: 'ita', POR: 'por', JPN: 'jpn', KOR: 'kor',
    ZHO: 'zho', ARA: 'ara', HIN: 'hin', NLD: 'nld', POL: 'pol', SWE: 'swe',
    DAN: 'dan', FIN: 'fin', NOR: 'nor', CES: 'ces', ELL: 'ell', HEB: 'heb',
    IND: 'ind', THA: 'tha', VIE: 'vie', RON: 'ron', HUN: 'hun', UKR: 'ukr', FAS: 'fas',
  };
  return map[code] || 'und';
}
