import { ALL_FORMATS, parseFormats } from './config.js';

/**
 * Configuración personal sin secretos: solo formatos, máximo de
 * resultados y si se verifican las URLs. Viaja en la ruta como
 * base64url(JSON), igual que en instalaciones anteriores pero sin
 * claves: no hay nada que cifrar y el enlace se puede compartir.
 */
export const DEFAULT_USER_CONFIG = Object.freeze({
  formats: [...ALL_FORMATS],
  maxStreams: 15,
  verify: true,
});

export function normalizeUserConfig(input, baseConfig = {}) {
  const raw = input && typeof input === 'object' ? input : {};
  const maxCap = Math.max(1, Number(baseConfig.maxStreams) || 15);
  const requested = Number.parseInt(String(raw.maxStreams ?? ''), 10);
  return {
    formats: parseFormats(raw.formats, DEFAULT_USER_CONFIG.formats),
    maxStreams: Number.isFinite(requested)
      ? Math.min(Math.max(1, requested), maxCap)
      : Math.min(DEFAULT_USER_CONFIG.maxStreams, maxCap),
    verify: raw.verify === undefined ? DEFAULT_USER_CONFIG.verify : Boolean(raw.verify),
  };
}

export function encodeUserConfig(userConfig) {
  return Buffer.from(JSON.stringify(userConfig), 'utf8').toString('base64url');
}

export function decodeUserConfig(segment, baseConfig = {}) {
  const defaults = normalizeUserConfig(null, baseConfig);
  const raw = String(segment || '').trim();
  if (!raw || raw.length > 1024) return defaults;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    return normalizeUserConfig(parsed, baseConfig);
  } catch {
    return defaults;
  }
}
