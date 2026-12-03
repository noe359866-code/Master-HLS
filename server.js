import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MANIFEST = Object.freeze({
  id: "org.masterhls.stream-resolver",
  version: "2.0.0",
  name: "Master HLS Resolver",
  description: "Resuelve streams directos HLS y MP4 para IDs de IMDb.",
  resources: ["stream"],
  types: ["movie", "series"],
  idPrefixes: ["tt"],
  catalogs: [],
});

function cleanText(value, maxLength = 160) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function normalizeHttpUrl(value) {
  if (typeof value !== "string" || value.length > 4096) return undefined;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      return undefined;
    }
    return url;
  } catch {
    return undefined;
  }
}

/** Only return directly playable HTTP(S) HLS or MP4 URLs. */
export function inspectMediaUrl(value) {
  const url = normalizeHttpUrl(value);
  if (!url) return undefined;

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname).toLowerCase();
  } catch {
    return undefined;
  }

  const format = pathname.endsWith(".m3u8")
    ? "HLS"
    : pathname.endsWith(".mp4")
      ? "MP4"
      : undefined;
  return format ? { url: url.toString(), format } : undefined;
}

/** Parse Stremio/Cinemeta IDs: IMDb IDs for movies and IMDb:season:episode for series. */
export function parseStremioContentId(type, id) {
  if (typeof id !== "string" || id.length > 80) return undefined;
  if (type === "movie" && /^tt\d{5,12}$/.test(id)) {
    return { imdbId: id };
  }
  if (type === "series") {
    const match = id.match(/^(tt\d{5,12}):(\d{1,3}):(\d{1,3})$/);
    if (!match) return undefined;
    const season = Number(match[2]);
    const episode = Number(match[3]);
    if (season < 1 || episode < 1) return undefined;
    return { imdbId: match[1], season, episode };
  }
  return undefined;
}

function normalizeResolverApiUrl(value) {
  const url = normalizeHttpUrl(value);
  return url?.toString();
}

function normalizeResolverStreams(payload) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.streams)) return [];
  const streams = [];
  const seen = new Set();

  for (const entry of payload.streams.slice(0, 50)) {
    const rawUrl = typeof entry === "string" ? entry : entry?.url;
    const media = inspectMediaUrl(rawUrl);
    if (!media || seen.has(media.url)) continue;
    seen.add(media.url);

    const label = typeof entry === "object" && entry !== null
      ? cleanText(entry.title ?? entry.name ?? entry.label)
      : "";
    streams.push({
      name: "Master HLS",
      title: label ? `${label} · ${media.format}` : media.format,
      url: media.url,
    });
  }

  return streams;
}

async function resolveWithApi(apiUrl, token, type, identity) {
  if (!apiUrl) return [];
  const url = new URL(apiUrl);
  url.searchParams.set("type", type);
  url.searchParams.set("imdb_id", identity.imdbId);
  if (identity.season !== undefined) url.searchParams.set("season", String(identity.season));
  if (identity.episode !== undefined) url.searchParams.set("episode", String(identity.episode));

  const headers = { accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;

  try {
    const response = await fetch(url, {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return [];
    const body = await response.text();
    if (body.length > 1_000_000) return [];
    return normalizeResolverStreams(JSON.parse(body));
  } catch {
    // Never log resolver URLs, tokens, or upstream response bodies.
    console.warn("Resolver API request failed or timed out.");
    return [];
  }
}

function setCommonHeaders(response) {
  response.setHeader("access-control-allow-origin", "*");
  response.setHeader("access-control-allow-methods", "GET, HEAD, OPTIONS");
  response.setHeader("access-control-allow-headers", "Content-Type");
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("referrer-policy", "no-referrer");
  response.setHeader("cache-control", "no-store");
}

function sendJson(request, response, status, data) {
  setCommonHeaders(response);
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(request.method === "HEAD" ? undefined : JSON.stringify(data));
}

function getPublicOrigin(request, publicUrl) {
  const configuredUrl = normalizeHttpUrl(publicUrl);
  if (configuredUrl) return configuredUrl.origin;

  const forwardedHost = request.headers["x-forwarded-host"];
  const host = String(forwardedHost || request.headers.host || "localhost").split(",")[0].trim();
  const forwardedProto = request.headers["x-forwarded-proto"];
  const requestedProtocol = String(forwardedProto || (request.socket.encrypted ? "https" : "http"))
    .split(",")[0]
    .trim()
    .replace(/:$/, "");
  const protocol = ["http", "https"].includes(requestedProtocol) ? requestedProtocol : "http";
  try {
    return new URL(`${protocol}://${host}`).origin;
  } catch {
    return `http://localhost:${process.env.PORT || 10000}`;
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function landingPage(origin, resolverConfigured) {
  const manifestUrl = `${origin}/manifest.json`;
  const installUrl = `stremio://${manifestUrl.replace(/^https?:\/\//, "")}`;
  const status = resolverConfigured
    ? "API de resolución configurada"
    : "Falta configurar RESOLVER_API_URL";
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark">
  <title>Master HLS Resolver · Stremio</title>
  <style>
    :root { color-scheme: dark; font-family: Inter, ui-sans-serif, system-ui, sans-serif; background: #0b1020; color: #eef2ff; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 28px; background: radial-gradient(ellipse at 18% 8%, #26376d 0, transparent 42%), #0b1020; }
    main { width: min(680px, 100%); padding: clamp(26px, 6vw, 52px); border: 1px solid #283451; border-radius: 24px; background: rgba(15, 23, 42, .9); box-shadow: 0 24px 90px #02061780; }
    .eyebrow { color: #8ea8ff; font-size: .78rem; font-weight: 750; letter-spacing: .14em; text-transform: uppercase; }
    h1 { margin: 12px 0; font-size: clamp(2rem, 6vw, 3.25rem); letter-spacing: -.055em; }
    p { color: #b7c2da; line-height: 1.7; }
    .status { display: inline-block; margin: 12px 0 18px; border: 1px solid #354568; border-radius: 999px; color: #dce5ff; padding: 8px 13px; font-size: .9rem; }
    a.button { display: inline-block; margin: 6px 0 14px; padding: 13px 18px; border-radius: 12px; background: #7892ff; color: #071126; font-weight: 800; text-decoration: none; }
    code { overflow-wrap: anywhere; color: #b9c8ff; }
    .note { margin-top: 22px; padding: 14px 16px; border-left: 3px solid #7892ff; background: #111b32; border-radius: 0 10px 10px 0; font-size: .92rem; }
    .muted { font-size: .9rem; }
  </style>
</head>
<body>
  <main>
    <div class="eyebrow">Addon de Stremio · solo streams</div>
    <h1>Master HLS Resolver</h1>
    <p>No publica catálogos. Recibe IDs de IMDb desde Stremio, consulta la API de resolución configurada y devuelve únicamente URLs directas HLS (.m3u8) o MP4 (.mp4).</p>
    <div class="status">${escapeHtml(status)}</div><br>
    <a class="button" href="${escapeHtml(installUrl)}">Instalar en Stremio</a>
    <p class="muted">Manifiesto: <code>${escapeHtml(manifestUrl)}</code></p>
    <div class="note">Configura <code>RESOLVER_API_URL</code> con una API oficial/autorizada. El contrato de la API está documentado en README.md; no se extraen reproductores de páginas ni se evaden controles de acceso.</div>
  </main>
</body>
</html>`;
}

export function createAddonServer({
  resolverApiUrl = process.env.RESOLVER_API_URL,
  resolverApiToken = process.env.RESOLVER_API_TOKEN,
  publicUrl = process.env.PUBLIC_URL,
} = {}) {
  const apiUrl = normalizeResolverApiUrl(resolverApiUrl);
  const token = typeof resolverApiToken === "string" ? resolverApiToken.trim() : "";

  return createServer(async (request, response) => {
    if (request.method === "OPTIONS") {
      setCommonHeaders(response);
      response.writeHead(204);
      response.end();
      return;
    }
    if (!["GET", "HEAD"].includes(request.method)) {
      sendJson(request, response, 405, { error: "Método no permitido" });
      return;
    }

    let requestUrl;
    try {
      requestUrl = new URL(request.url || "/", "http://localhost");
    } catch {
      sendJson(request, response, 400, { error: "URL de solicitud inválida" });
      return;
    }

    if (requestUrl.pathname === "/manifest.json") {
      sendJson(request, response, 200, MANIFEST);
      return;
    }
    if (requestUrl.pathname === "/health") {
      sendJson(request, response, 200, { ok: true, resolverConfigured: Boolean(apiUrl) });
      return;
    }
    if (requestUrl.pathname === "/") {
      const html = landingPage(getPublicOrigin(request, publicUrl), Boolean(apiUrl));
      setCommonHeaders(response);
      response.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(request.method === "HEAD" ? undefined : html);
      return;
    }

    const match = requestUrl.pathname.match(/^\/stream\/(movie|series)\/([^/]+)\.json$/);
    if (match) {
      const [, type, encodedId] = match;
      let id = "";
      try {
        id = decodeURIComponent(encodedId);
      } catch {
        // Malformed IDs produce an empty stream list.
      }
      const identity = parseStremioContentId(type, id);
      const streams = identity && apiUrl
        ? await resolveWithApi(apiUrl, token, type, identity)
        : [];
      sendJson(request, response, 200, { streams });
      return;
    }

    sendJson(request, response, 404, { error: "Ruta no encontrada" });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number.parseInt(process.env.PORT || "10000", 10);
  const host = process.env.HOST || "0.0.0.0";
  const server = createAddonServer();
  server.listen(port, host, () => {
    console.log(`Master HLS Resolver escuchando en http://${host}:${port}`);
  });
}
