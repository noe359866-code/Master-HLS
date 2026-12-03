# Master HLS — Addon de Stremio (Solo Streams HLS & MP4)

Addon de Stremio enfocado **únicamente en resolver streams directos reproducibles en formato HLS (`.m3u8`) y MP4 (`.mp4`)** para películas, series y anime, listo para desplegar en **Render.com**.

## Proveedores integrados

1. **FlixLatam** (`flixlatam.com`): resolución por IMDb ID (`/vidurl/{imdb}/` y `/vidurl/{imdb}-{s}x{e}/`), Embed69 (PoW + AES-CBC y enlaces codificados) y búsqueda por título como respaldo.
2. **UnLimPlay** (`unlimplay.com`): soporte tanto para **API v1** (`/api/v1/movie|tv/...` si configuras `UNLIMPLAY_API_KEY`) como para extracción automática desde el embed público (`/f/embed/...`).
3. **Pelis182** (`pelis182.net`): búsqueda por título/año/temporada (incluyendo series multitemporada) y extracción de `paulinito.com` (JWPlayer + `JuicyCodes`) con subtítulos `.srt`/`.vtt`.
4. **CineHDPlus** (`cinehdplus.org`): búsqueda rápida por API WordPress (`/wp-json/api_v1/buscar/`) y HTML, detección de episodios (`/episodio-...-{s}x{e}/`), resolución de intermediarios `api.cinehdplus.org/ir/` (`goto.php`, formularios y payload `vid` base64+rot13) y extracción HLS/MP4.
5. **MovieMaster** (`demo.moviemaster.lat` / `api.moviemaster.lat`): resolución directa por TMDB ID vía player (`/e/movie/{tmdb}` y `/e/tv/{tmdb}/{s}/{e}` con cabeceras de iframe) y búsqueda en catálogo (`demo.moviemaster.lat/search`) para audio LAT, ESP y SUB.
6. **UltraPelisHD** (`ultrapelishd.com`): catálogo MovieMaster autenticado con sesión de miembro para extraer streams HLS/MP4 de películas y episodios en audio LAT, ESP y SUB.
7. **SpinFlix** (`spinoff.link/pelis/#/`): búsqueda, verificación por IMDb/TMDB y resolución HLS (`.m3u8` + subtítulos `.vtt`) vía LaMovieBot y Vimeos.
8. **Cuevana3** (`cuevana3.gs` → `cuevanas3.pro`): búsqueda en API `/wp-api/v1`, paginación de episodios, resolución de saltos intermedios y extracción de visores HLS/MP4.

## Características principales

- **Solo resolución de streams** (`resources: ["stream"]`, sin catálogos duplicados).
- **Solo HLS y MP4**: descarta páginas HTML/iframe sin resolver, enlaces de Mega, MKV, etc., y verifica que los playlists respondan con `#EXTM3U` y los MP4 con `200/206`.
- **Sin proxy ni retransmisión**: entrega directamente las URLs finales `.m3u8` / `.mp4` a Stremio (con `behaviorHints.proxyHeaders` cuando algún servidor requiere `Referer`/`Origin`), evitando consumo de ancho de banda en Render.
- **Integración con TMDB API**: acepta tanto API Key v3 como Read Access Token v4 (`TMDB_API_KEY`) para mapear entre IMDb (`tt...`) y TMDB (`tmdb:...`) y obtener títulos en español latino, España y título original. Incluye respaldo de Cinemeta para IDs `tt...`.

## Despliegue en Render.com

### Opción A: Blueprint (`render.yaml`)
1. Sube este repositorio a GitHub.
2. En **Render Dashboard** → **New +** → **Blueprint** → selecciona tu repositorio.
3. Render detectará `render.yaml` automáticamente y solo te pedirá **`TMDB_API_KEY`** (todo lo demás ya viene listo desde código).
4. Al terminar el build, instala directamente `https://<tu-servicio>.onrender.com/manifest.json` en Stremio.

### Opción B: Web Service manual en Render
- **Runtime:** `Node`
- **Build Command:** `npm ci --omit=dev`
- **Start Command:** `npm start`
- **Health Check Path:** `/health`
- **Variable de entorno:** `TMDB_API_KEY` (tu API Key v3 o Token v4 de TMDB).

## Instalación en Stremio

1. Abre `https://<tu-servicio>.onrender.com/` en tu navegador y pulsa **Instalar en Stremio**, o copia:
   ```
   https://<tu-servicio>.onrender.com/manifest.json
   ```
2. En **Stremio** → **Addons** → pega la URL en el buscador y pulsa **Instalar**. No requiere configuración en Stremio.

## Endpoints

| Ruta | Descripción |
| :--- | :--- |
| `GET /` | Consola web de instalación, configuración opcional y pruebas |
| `GET /manifest.json` | Manifiesto oficial de Stremio |
| `GET /stream/movie/{id}.json` | Streams HLS/MP4 para película (`tt...` o `tmdb:...`) |
| `GET /stream/series/{id}:{s}:{e}.json` | Streams HLS/MP4 para episodio (`tt...:1:1` o `tmdb:...:1:1`) |
| `GET /debug/{type}/{id}.json` | Diagnóstico detallado por proveedor y tiempos |
| `GET /health` | Healthcheck para Render |

## Desarrollo local y pruebas

```bash
npm install
cp .env.example .env
# Edita .env con tu TMDB_API_KEY
npm start
```

Ejecutar pruebas unitarias y de integración:

```bash
npm test
```
