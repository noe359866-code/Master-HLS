/**
 * Time budgets per client app.
 *
 * Every Stremio-compatible client waits a different amount of time for a
 * stream response before it gives up and shows "no streams". Stremio itself is
 * patient; forks and third-party apps (Nuvio, Wuplay, …) usually cut the
 * request earlier. Instead of forcing one global `PROVIDER_TIMEOUT_MS` on
 * everyone, the configurator lets each user pick the app they play from and
 * derives the provider budget (and the matching verification budget) from it,
 * always clamped to the server's `PROVIDER_TIMEOUT_MS` and to the hard
 * response cap (`RESPONSE_DEADLINE_MS`, 6.5 s by default): the addon answers
 * within 6.5 s with only the content resolved inside that window.
 */

export const CLIENT_APPS = [
  {
    id: 'stremio',
    label: 'Stremio',
    caption: 'Escritorio, móvil, TV y web',
    timeoutMs: 6_500,
    note: 'Respuesta acotada a 6,5 s: solo se entrega el contenido resuelto en ese tiempo.',
  },
  {
    id: 'nuvio',
    label: 'Nuvio',
    caption: 'Cliente compatible con addons de Stremio',
    timeoutMs: 6_500,
    note: 'Respuesta acotada a 6,5 s: solo se entrega el contenido resuelto en ese tiempo.',
  },
  {
    id: 'wuplay',
    label: 'Wuplay',
    caption: 'Reproductor compatible con addons de Stremio',
    timeoutMs: 6_500,
    note: 'Respuesta acotada a 6,5 s: solo se entrega el contenido resuelto en ese tiempo.',
  },
  {
    id: 'otras',
    label: 'Otras apps',
    caption: 'Cualquier otro cliente compatible',
    timeoutMs: 6_500,
    note: 'Respuesta acotada a 6,5 s: solo se entrega el contenido resuelto en ese tiempo.',
  },
];

export const CLIENT_APP_IDS = CLIENT_APPS.map((app) => app.id);
export const DEFAULT_CLIENT_APP = 'stremio';
export const TIMEOUT_MIN_MS = 5_000;
export const TIMEOUT_MAX_MS = 30_000;

/** Look up an app preset by id; unknown ids return null. */
export function getClientApp(id) {
  return CLIENT_APPS.find((app) => app.id === id) || null;
}

/**
 * Verification budget that still fits inside a shorter provider budget: the
 * link check must never outlive the time the client is willing to wait.
 */
export function verifyBudgetFor(timeoutMs, fallbackMs = 5_500) {
  return Math.max(1_500, Math.min(fallbackMs, Math.round(timeoutMs * 0.32)));
}

/** Presets as plain data for the configurator and `/health`. */
export function getClientAppPresets() {
  return CLIENT_APPS.map(({ id, label, caption, timeoutMs, note }) => ({
    id,
    label,
    caption,
    timeoutMs,
    timeoutSec: Math.round(timeoutMs / 1000),
    note,
  }));
}
