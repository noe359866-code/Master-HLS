# Fanpelis — Addon de Stremio

Addon de Stremio para películas, series y anime: **catálogos TMDB** con posters, **streams directos HLS (`.m3u8`) y MP4 (`.mp4`)** y fuentes **P2P solo en 1080p–4K** (español, preferencia REMUX). Configuración por usuario y diseño **Apple TV+ × Prime Video**, listo para desplegar en **Render.com**.

## Marca

- **Nombre:** Fanpelis · **ID de Stremio:** `com.fanpelis.stremio`.
- **Logo:** `public/logo.png` (alta resolución, usado en el manifest de Stremio) y `public/logo-small.png` (256px, nav y favicon). Play azul Prime sobre negro, estilo Apple TV+.
- **Fondo:** `public/hero.jpg`, hero cinematográfico negro/navy con destellos azul Prime (`#00A8E1`).
- Los assets se sirven en `/assets/*`; el manifest expone `logo` y `background` con URLs absolutas para que Stremio los muestre al instalar.

## Proveedores integrados

1. **FlixLatam** (`flixlatam.com`): resolución por IMDb ID (`/vidurl/{imdb}/` y `/vidurl/{imdb}-{s}x{e}/`), Embed69 (PoW + AES-CBC y enlaces codificados) y búsqueda por título como respaldo.
2. **UnLimPlay** (`unlimplay.com`): soporte tanto para **API v1** (`/api/v1/movie|tv/...` si configuras `UNLIMPLAY_API_KEY`) como para extracción automática desde el embed público (`/f/embed/...`).
3. **Pelis182** (`pelis182.net`): búsqueda por título/año/temporada (incluyendo series multitemporada) y extracción de `paulinito.com` (JWPlayer + `JuicyCodes`) con subtítulos `.srt`/`.vtt`.
4. **CineHDPlus** (`cinehdplus.org`): búsqueda rápida por API WordPress (`/wp-json/api_v1/buscar/`) y HTML, detección de episodios (`/episodio-...-{s}x{e}/`), resolución de intermediarios `api.cinehdplus.org/ir/` (`goto.php`, formularios y payload `vid` base64+rot13) y extracción HLS/MP4.
5. **MovieMaster** (`demo.moviemaster.lat` / `api.moviemaster.lat`): resolución directa por TMDB ID vía player (`/e/movie/{tmdb}` y `/e/tv/{tmdb}/{s}/{e}` con cabeceras de iframe) y búsqueda en catálogo (`demo.moviemaster.lat/search`) para audio LAT, ESP y SUB. **No requiere inicio de sesión** (catálogo público que sustituye al antiguo UltraPelisHD). Búsqueda por título mejorada (slug + coincidencia difusa, sin falsos positivos) y navegación real de **temporadas/episodios** (localiza el enlace canónico `/season/{s}/episode/{e}` en la página de la serie).
6. **SpinFlix** (`spinoff.link/pelis/#/`): búsqueda, verificación por IMDb/TMDB y resolución HLS (`.m3u8` + subtítulos `.vtt`) vía LaMovieBot y Vimeos.
7. **Cuevana3** (`cuevana3.gs` → `cuevanas3.pro`): búsqueda en API `/wp-api/v1`, paginación de episodios, resolución de saltos intermedios y extracción de visores HLS/MP4.
8. **FanPelis** (`fanpelis.to`): búsqueda WordPress (`/?s=` → `/search/<q>/`), películas (`/peliculas/…`) y series con navegación al episodio (`/episodio/…-temporada-{s}-episodio-{e}`); resuelve los visores embebidos (Vimeos, VOE, videoapp, …) a HLS/MP4.
9. **PelisForte** (`www2.pelisforte.se`): búsqueda renderizada en servidor (`/?s=`) y ficha `/pelicula/<slug>-<año>-<id>`; extrae el reproductor de streaming y **descarta los enlaces de descarga** (1fichier, Pixeldrain, Evoload, Uptobox, Megaup, `mp4.nu/download.php`). Solo películas.
10. **Area-Documental** (`www.area-documental.com`): búsqueda `resultados.php?buscar=` y reproductor `player.php?titulo=` (JWPlayer con pistas de subtítulos). Documentales en castellano; se filtra por coincidencia de título.
11. **DocumaniaTV** (`www.documaniatv.com`): búsqueda `search.php?keywords=` y reproductor propio vía AJAX (`ajax.php?p=video&do=getplayer&vid={id}`), con respaldo a la ficha `-video_{id}.html`. Documentales en castellano.
12. **Movienerds** (`movienerds.site`): catálogo por TMDB ID con **audio original (inglés) + subtítulos**. Resuelve directo por ID: película `/watch/movie/{tmdb}` y serie `/watch/tv/{tmdb}?season={s}&episode={e}`; extrae el reproductor multi-servidor del HTML servido. Streams etiquetados como `SUB`.

13. **CineCalidad** (`www.cinecalidad.am`): búsqueda por título localizado en `/?s=` y fichas `/ver-pelicula/`; verificado en vivo para películas. **PelisJuanita** (`pelisjuanita.org`): API pública de catálogo (`/api/rest/v1`) y reproductor Videoapp/Vimeos; HLS verificado en vivo para películas y un episodio exacto. Se puede desactivar con `ENABLE_PELISJUANITA=0`.
14. **LaMovie** (`lamovie.org`): el frontend carga su catálogo por JavaScript y consulta `/wp-api/v1` en su propio dominio. Usa el mismo cliente JSON que Cuevana3 con configuración independiente (`LAMOVIE_BASE_URL` y, opcionalmente, `LAMOVIE_API_URL`), con respaldo HTML si hace falta. No consulta el worker LaMovieBot de SpinFlix.

> Los proveedores nuevos comparten `src/utils/embeds.js` (detección de iframes/hosts, filtrado de anuncios y descargas, puntuación de título y resolución de página). Los documentales se limitan a tipo `movie` y audio `CAST`.

## Hosts de video soportados

Los extractores convierten embeds de terceros en URLs directas `.m3u8`/`.mp4`:

- **VidHide**, **StreamWish**, **VOE** (payload F7 + ALTCHA), **Filemoon/Byse** (AES-GCM), **MixDrop**, **MP4Upload**, **Doodstream**, **Streamtape**, **Paulinito** (JuicyCodes), **Vimeos**.
- **Uqload**, **Vidmoly**, **LuluStream**, **Vidguard** y **Ok.ru** (nuevos).
- Extractor genérico para players empaquetados (Dean Edwards / base64 / JuicyCodes), etiquetas `<video>`/`<source>` y páginas "jump" con un nivel de iframe.
- **Subtítulos** `.srt`/`.vtt` extraídos de JWPlayer `tracks`, Playerjs y `<track>` en todos los hosts compatibles (se descartan thumbnails/sprites).

## Características principales

- **Catálogos TMDB** (`resources: ["stream", "catalog", "meta"]` con `TMDB_API_KEY`): 27 catálogos con posters y fichas completas — plataformas (Netflix, Disney+, Prime Video, Max, Apple TV+, Paramount+, Crunchyroll), géneros (Acción, Drama), Estrenos, En cines, Tendencia, Populares y búsqueda, para películas y series. Las series incluyen lista de episodios (`videos`).
- **Diseño Apple TV+ × Prime Video**: web con lienzo negro cinematográfico, superficies de vidrio esmerilado (glassmorphism), azul Prime `#00A8E1`, tipografía estilo SF, nav superior difuminada, filas horizontales de plataformas tipo canales y una fila de **posters reales de Estrenos** (solo aparece si tu catálogo TMDB devuelve datos; sin contenido de relleno).
- **Configuración por usuario** (`/configure`): cada usuario elige catálogos, idioma, región, tipo de enlaces y límite de resultados, y obtiene su propia URL de instalación `/{config}/manifest.json`. Sin cuentas y sin datos guardados en el servidor.
- **P2P solo 1080p–4K**: Torrentio por defecto (sin cuenta) + MediaFusion/Comet opcionales. Filtro duro por resolución (nada de 720p, CAM ni resolución desconocida), orden por calidad/seeders y dedupe por infoHash. Reproducción con el motor torrent de Stremio.
- **Etiquetas limpias y diseñadas**: los streams se muestran sin nombres de proveedores ni hosts. Nombre = punto de calidad + resolución + formato (`🔵 1080p · HLS`); detalle = idioma con bandera + tamaño + título (`🇲🇽 Latino · 💾 1.40 GB`).
- **Directos solo HLS y MP4** (más P2P con infoHash): descarta páginas HTML/iframe sin resolver, enlaces de Mega, MKV, etc. Verifica que los playlists respondan con `#EXTM3U` (detectando la resolución máxima del master) y los MP4 con `200/206`, rechazando páginas HTML/paywalls disfrazados de vídeo.
- **Sin proxy ni retransmisión**: entrega directamente las URLs finales `.m3u8` / `.mp4` a Stremio (con `behaviorHints.proxyHeaders` cuando algún servidor requiere `Referer`/`Origin`), evitando consumo de ancho de banda en Render. Muestra el **tamaño del vídeo** (`videoSize`) cuando el servidor lo informa.
- **Cancelación real por presupuesto**: cada proveedor corre con su propio `AbortSignal`; si agota su tiempo, las peticiones en vuelo se cancelan (sin trabajo "zombie"). La búsqueda de metadatos y la verificación también tienen presupuesto propio.
- **HTTP endurecido**: lecturas en streaming con límite de bytes y timeout desde la cola hasta el cuerpo. Las lecturas idénticas comparten petición solo dentro del mismo presupuesto. Hay límites de concurrencia global y por host, y reintentos con espera progresiva y `Retry-After` acotado.
- **Lista de streams acotada**: máximo configurable por proveedor y total, ordenado por idioma (LAT > DUAL > CAST > SUB) y calidad (4K > 1440p > 1080p > … > CAM), para no inundar Stremio de duplicados.
- **Caché por capas**: metadatos (6 h), streams resueltos (30 min) y verificación de URLs (5 min; 45 s para enlaces muertos).
- **Observabilidad**: métricas por proveedor (aciertos/vacíos/errores/timeouts, tiempo medio, último error) en `/health` y panel de estado en la portada; logs de una línea por resolución; apagado elegante en SIGTERM.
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

1. Abre `https://<tu-servicio>.onrender.com/configure` en tu navegador.
2. Elige tu TMDB API Key (o usa la del servidor), idioma, región, catálogos, tipo de enlaces y límite de resultados.
3. Pulsa **Instalar en Stremio** con tu URL personal, o cópiala y pégala en **Stremio → Addons → Install**.
4. ¿Quieres la configuración por defecto del servidor? Instala directamente `https://<tu-servicio>.onrender.com/manifest.json`.

## Endpoints

| Ruta | Descripción |
| :--- | :--- |
| `GET /` | Consola web de instalación, estado de los scrapers y pruebas |
| `GET /manifest.json` | Manifiesto oficial de Stremio (config por defecto del servidor) |
| `GET /configure` | **Configurador por usuario**: catálogos, idioma, región, reproducción y límites; genera tu URL personal |
| `GET /{config}/manifest.json` | Manifiesto con la configuración del usuario (generado en `/configure`) |
| `GET /{config}/stream\|catalog\|meta/...` | Mismos recursos, aplicando la configuración del usuario |
| `GET /stream/movie/{id}.json` | Streams HLS/MP4 para película (`tt...` o `tmdb:...`) |
| `GET /stream/series/{id}:{s}:{e}.json` | Streams HLS/MP4 para episodio (`tt...:1:1` o `tmdb:...:1:1`) |
| `GET /catalog/{type}/{id}.json` | Catálogo TMDB (posters + metadatos). Acepta `skip` y `search` como extra |
| `GET /catalog/{type}/{id}/{extra}.json` | Igual, con extra (p. ej. `skip=20`, `search=matrix`) |
| `GET /meta/{type}/{id}.json` | Ficha completa TMDB de un ítem `tmdb:...` (series incluyen episodios) |
| `GET /debug/{type}/{id}.json` | Diagnóstico detallado por proveedor y tiempos (`?nocache=1` fuerza re-resolución) |
| `GET /health` | Healthcheck + límites, métricas por proveedor y estadísticas HTTP |

## Catálogos TMDB

Con `TMDB_API_KEY` configurada, el manifiesto añade los recursos `catalog` y `meta` y **27 catálogos** (14 de películas + 13 de series):

- **Por plataforma** (región `CATALOG_REGION`, por defecto `US`): Netflix, Disney+, Prime Video, Max, Apple TV+, Paramount+, Crunchyroll.
- **Por género**: Acción, Drama.
- **Descubrimiento**: Estrenos (lanzamientos recientes), En cines (solo películas), Tendencia, Populares.
- **Búsqueda**: catálogo `🔎 Buscar` (extra `search`) para la búsqueda global de Stremio.

Cada ítem del catálogo usa IDs `tmdb:...`; al abrirlo, Stremio pide la ficha a `/meta` (poster, fondo, logo, sinopsis, reparto, dirección, tráilers y, en series, la lista de episodios) y los streams a `/stream`. El texto usa `CATALOG_LANGUAGE` (por defecto `es-MX`, español latino). Sin clave TMDB, el addon sigue entregando streams y los catálogos quedan ocultos.

> Datos de plataformas proporcionados por TMDB/JustWatch. Este addon usa la API de TMDB pero no está avalado ni certificado por TMDB.

## Configuración por usuario (`/configure`)

Cada usuario configura su propio addon sin tocar el servidor: abre `https://tu-dominio/configure` y elige:

- **TMDB API Key propia** (opcional si el servidor ya tiene una; viaja en tu URL, base64 sin cifrar).
- **Idioma** de textos (es-MX por defecto) y **región** de plataformas (US por defecto).
- **Tipos** (películas/series) y **catálogos exactos**: estrenos, en cines, tendencia, populares, acción, drama, una fila por plataforma (Netflix, Disney+, Prime Video, Max, Apple TV+, Paramount+, Crunchyroll) y búsqueda.
- **Reproducción**: solo directos (HLS/MP4), solo P2P o ambos. No necesitas pegar ninguna URL de Torrentio.
- **Resultados**: máximo total y por fuente, dentro de los límites `MAX_STREAMS` y `MAX_STREAMS_PER_PROVIDER` del servidor. P2P cuenta como una fuente.
- **P2P avanzado**: resolución mínima (1080p+ o solo 4K), prioridad de idioma, perfil REMUX y filtro de audio en español. MediaFusion y Comet siguen siendo opcionales.

La página genera una URL personal `https://tu-dominio/{config}/manifest.json` que se instala en Stremio (Addons → pegar URL → Install). Nada se guarda en el servidor: toda la configuración vive en la URL. Reabrir `/{config}/configure` precarga tus elecciones para editarlas.

## P2P (torrents) — solo 1080p a 4K

Fuentes torrent reales reproducidas por el **motor P2P de Stremio** (sin debrid y sin proxy del addon):

| Fuente | Cuenta | Notas |
| --- | --- | --- |
| **Torrentio** (por defecto) | No | 20+ indexers públicos (1337x, YTS, EZTV, TPB…); pre-filtro de calidades bajas y orden por calidad/size |
| **MediaFusion** (opcional) | Config propia | Fuerte cobertura en español; activa el modo P2P en su `/configure` y pega tu manifest |
| **Comet** (opcional) | Config propia | Jackett/Prowlarr/Zilean + CometNet; activa *direct torrent* en su `/configure` y pega tu manifest |

**Configurado como tu Torrentio en español**: por defecto `language=spanish,latino` (prioridad latino + castellano), orden por calidad/tamaño y **preferencia REMUX > BluRay > WEB-DL** a igual resolución, luego seeders. Etiquetas con chips de release (`REMUX · DV · HDR10 · x265`). Opciones por usuario en `/configure`: idioma (latino/castellano/inglés/todos), perfil (**Preferir REMUX**, **Solo REMUX** o todos), **solo audio en español** (filtro duro). Todo esto sin pedir una URL personal de Torrentio. Los enlaces de instalación antiguos conservan sus preferencias, pero ya no usan la URL personal de Torrentio que se hubiera guardado en ellos.

**Filtro duro aplicado siempre** (aunque la fuente etiquete mal): solo 1080p, 1440p y 4K con `infoHash` válido; fuera quedan 720p o menos, resolución desconocida, CAM/TS/screener y cualquier URL que no sea P2P (las configs con debrid no producen streams P2P). Dedupe por infoHash entre fuentes.

> ⚠ **Aviso**: el P2P expone tu IP al swarm (como cualquier torrent). Usa VPN si tu legislación lo requiere y úsalo solo con contenido que tengas derecho a ver. La fluidez depende de los seeders: un 4K con pocos seeders puede tardar en arrancar (los servicios debrid existen para eso, pero este addon no los usa).

## Configuración (variables de entorno)

| Variable | Por defecto | Descripción |
| :--- | :--- | :--- |
| `TMDB_API_KEY` | — | API Key v3 o Read Access Token v4 de TMDB (necesaria para catálogos y metadatos) |
| `ENABLE_CATALOGS` | `1` | Activa los catálogos TMDB (requiere `TMDB_API_KEY`) |
| `CATALOG_LANGUAGE` | `es-MX` | Idioma de títulos/sinopsis de los catálogos |
| `CATALOG_REGION` | `US` | Región para las plataformas (watch-providers) |
| `TMDB_API_BASE` | `https://api.themoviedb.org/3` | Base de la API TMDB (solo para proxy propio) |
| `ENABLE_P2P` | `1` | Fuentes P2P (torrent) con filtro duro **1080p–4K** |
| `P2P_MIN_QUALITY` | `1080` | Piso de calidad P2P: `1080` o `2160` (solo 4K). Nunca baja de 1080 |
| `P2P_TORRENTIO` | `1` | Usa Torrentio (público, sin cuenta) como fuente P2P |
| `P2P_LANGUAGE` | `es` | Prioridad de idioma en Torrentio: `es` (latino+castellano), `lat`, `cast`, `en`, `all` |
| `P2P_PROFILE` | `prefer` | Perfil de release: `prefer` (REMUX/BluRay primero), `remux` (solo REMUX), `all` |
| `P2P_SPANISH_ONLY` | `0` | Filtro duro: solo releases con audio en español (LAT/CAST/DUAL) |
| `TORRENTIO_CONFIG_URL` | — | Sobrescritura opcional del administrador para Torrentio (no disponible en el configurador personal) |
| `TORRENTIO_BASE_URL` | `https://torrentio.strem.fun` | Instancia de Torrentio |
| `MEDIAFUSION_URL` | — | URL de tu manifest de MediaFusion (opcional, modo P2P activado allí) |
| `COMET_URL` | — | URL de tu manifest de Comet (opcional, modo P2P activado allí) |
| `UNLIMPLAY_API_KEY` | — | API key opcional de UnLimPlay v1 |
| `VERIFY_STREAMS` | `1` | Verificar que cada URL responde antes de entregarla |
| `VERIFY_TIMEOUT_MS` | `5500` | Timeout por URL durante la verificación |
| `PROVIDER_TIMEOUT_MS` | `18000` | Presupuesto máximo por proveedor (cancela lo pendiente) |
| `STREAM_CACHE_TTL_MS` | `1800000` | TTL de la caché de streams resueltos |
| `MAX_STREAMS` | `15` | Máximo de streams entregados a Stremio |
| `MAX_STREAMS_PER_PROVIDER` | `5` | Máximo de streams por proveedor |
| `HTTP_GLOBAL_CONCURRENCY` | `32` | Peticiones HTTP simultáneas globales |
| `HTTP_HOST_CONCURRENCY` | `6` | Peticiones HTTP simultáneas por host |
| `LOG_REQUESTS` | `1` | Log de una línea por cada resolución |
| `ENABLE_*` | `1` | Activa/desactiva cada proveedor (`ENABLE_FLIXLATAM`, `ENABLE_CUEVANA3`, `ENABLE_FANPELIS`, `ENABLE_PELISFORTE`, `ENABLE_AREADOCUMENTAL`, `ENABLE_DOCUMANIATV`, `ENABLE_CINECALIDAD`, `ENABLE_PELISJUANITA`, `ENABLE_LAMOVIE`, …) |
| `*_BASE_URL` / `*_API_URL` | dominios oficiales | Sobrescribe el dominio de cada proveedor si cambia (`FANPELIS_BASE_URL`, `PELISFORTE_BASE_URL`, `AREADOCUMENTAL_BASE_URL`, `DOCUMANIATV_BASE_URL`, `MOVIEMASTER_BASE_URL`, …) |

## Desarrollo local y pruebas

```bash
npm install
cp .env.example .env
# Edita .env con tu TMDB_API_KEY
npm start
```

Ejecutar las pruebas unitarias y de integración (sin red externa):

```bash
npm test
```

Las pruebas usan HTML, JSON y servidores HTTP locales para comprobar los extractores, la selección de episodios y la verificación HLS/MP4. No comprueban la disponibilidad actual de los proveedores. Para revisar una instalación, consulta `/health` y compara los contadores de resultados vacíos, errores y tiempos de espera tras probar un título conocido.

### GitHub Actions

- **CI** ejecuta `npm ci` y `npm test` en Node 22 y 24 al enviar cambios y en los pull requests. No necesita claves ni proveedores externos.
- **Proveedores en vivo** prueba *Interstellar (2014)*, *Inception (2010)* y *Breaking Bad S1E1* en CineCalidad, PelisJuanita y LaMovie. Informa por separado el estado HTTP, la coincidencia de búsqueda, la ficha/episodio y la verificación de hasta tres candidatos por muestra. No copia enlaces de reproducción al log. El diagnóstico exige al menos una película por proveedor y un episodio para PelisJuanita y LaMovie; la muestra de series es informativa para CineCalidad. El resultado no invalida la suite local de **CI**. Arranca al modificar el workflow, el script o el adaptador; también se puede ejecutar manualmente una vez disponible en la rama principal. La ejecución manual admite inspeccionar el frontend en Chromium.
