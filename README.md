# Master HLS Resolver — addon de Stremio

Addon **stream-only**: no publica catálogos. Recibe IDs de IMDb desde Stremio, consulta una API de resolución que tú configures y devuelve únicamente streams directos HLS (`.m3u8`) o MP4 (`.mp4`). No descarga ni retransmite video.

No hay extractores implementados para Flixlatam, Unlimplay o Pelis182. Para integrar esas fuentes hace falta una API oficial/autorizada y su documentación. No se extraen reproductores de páginas ni se evaden controles de acceso.

## Ejecutar localmente

Requiere Node.js 20 o superior; no hay dependencias externas.

```bash
npm ci
npm test
RESOLVER_API_URL="https://tu-api-autorizada.example/resolve" npm start
```

Si la API requiere autenticación, configura `RESOLVER_API_TOKEN` en el entorno; se envía como `Authorization: Bearer ...`. No pongas tokens en Git. El servidor escucha en `0.0.0.0` y usa `PORT` (por defecto `10000`).

Sin `RESOLVER_API_URL`, el manifiesto y el health check funcionan, pero las respuestas de streams estarán vacías.

## Contrato de la API de resolución

El addon hace una petición GET al valor de `RESOLVER_API_URL` y agrega estos parámetros:

- Película: `type=movie&imdb_id=tt1234567`
- Episodio: `type=series&imdb_id=tt1234567&season=1&episode=2`

La API debe responder JSON con una lista `streams`:

```json
{
  "streams": [
    { "url": "https://media.example.org/video.m3u8?token=...", "title": "HLS principal" },
    { "url": "https://media.example.org/video.mp4", "title": "MP4" }
  ]
}
```

Se descartan URLs que no sean HTTP(S) o cuya ruta no termine en `.m3u8`/`.mp4`; también se eliminan duplicados y se limita la respuesta a 50 elementos. La API debe devolver **URLs directas reproducibles por Stremio**, no una página HTML ni una URL de reproductor. El addon no envía cookies ni cabeceras de referer y no hace de proxy del video.

## Despliegue en Render

El repositorio incluye `render.yaml` como Blueprint:

1. Sube este branch a GitHub y en Render elige **New → Blueprint** para conectar el repositorio.
2. Crea el servicio desde `render.yaml`.
3. En **Environment**, define `RESOLVER_API_URL` y, si aplica, `RESOLVER_API_TOKEN`.
4. Comprueba `https://TU-SERVICIO.onrender.com/health` y abre `/manifest.json`.
5. Instala el addon usando `https://TU-SERVICIO.onrender.com/manifest.json`.

`PUBLIC_URL` es opcional; configúralo si deseas fijar el origen público del manifiesto.

## Endpoints

- `GET /manifest.json` — manifiesto Stremio sin catálogos.
- `GET /stream/movie/{imdbId}.json` — resuelve películas.
- `GET /stream/series/{imdbId}:{season}:{episode}.json` — resuelve episodios.
- `GET /health` — health check de Render.
