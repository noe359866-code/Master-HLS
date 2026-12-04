# Fanpelis — Addon de Stremio

Addon de Stremio para películas, series y anime: **catálogos TMDB** con posters, **streams directos HLS (`.m3u8`), MP4 (`.mp4`) y DASH (`.mpd`)**. Configuración por usuario y diseño **Apple TV+ × Prime Video**, listo para desplegar en **Render.com**.

## Marca

- **Nombre:** Fanpelis · **ID de Stremio:** `com.fanpelis.stremio`.
- **Logo:** `public/logo-small.png` (256 px, manifiesto de Stremio, navegación y favicon) y `public/logo.png` (original de alta resolución). Play azul Prime sobre negro, estilo Apple TV+.
- **Fondo:** `public/hero.jpg`, hero cinematográfico negro/navy con destellos azul Prime (`#00A8E1`).
- Los archivos se sirven en `/assets/*`. El manifiesto expone URLs absolutas y versionadas en `logo` y `background`. El cliente de Stremio decide en qué pantallas muestra el fondo.

## Proveedores integrados

1. **Pelis182** (`pelis182.net`): búsqueda por título/año/temporada (incluyendo series multitemporada y fichas `- Todas las Temporadas`) y extracción de `paulinito.com` / `ok.ru` (JWPlayer + `JuicyCodes`) con subtítulos `.srt`/`.vtt`.
2. **MovieMaster** (`api.moviemaster.lat` / `demo.moviemaster.lat`): reconstruido conforme a `api.moviemaster.lat/docs`. Resuelve el embed oficial por ID numérico de TMDB (`/e/movie/{tmdb}` y `/e/tv/{tmdb}/{temporada}/{capítulo}` con cabeceras de `<iframe>`) ejecutando el handshake `window.PM_UI` → `/servers?...&ui={pmUi}` → `/video?...&embed={id}&noiframe=1&r=1` (ordenando audio `LAT` → `ESP` → `SUB` y preservando `User-Agent`/`Referer` en `proxyHeaders`), además de extraer embeds externos y usar `demo.moviemaster.lat` como respaldo cuando falta `tmdbId`. *(Nota: según la documentación oficial de MovieMaster, los enlaces directos internos expiran rápido y van atados a la IP/conexión solicitante; funcionan de forma óptima ejecutando el addon en la misma red/máquina que Stremio, mientras que los servidores externos funcionan también desde despliegues remotos).*
3. **SpinFlix** (`spinoff.link/pelis/#/`): búsqueda, verificación por IMDb/TMDB y resolución HLS (`.m3u8` + subtítulos `.vtt`) vía LaMovieBot y Vimeos.
4. **Cuevana3** (`cuevanas3.pro`): búsqueda en API `/wp-api/v1` (por título localizado y `original_title`), paginación de episodios, resolución de `player.php` inline o con saltos intermedios y extracción de visores HLS/MP4.
5. **FanPelis** (`fanpelis.to`): búsqueda WordPress (`/?s=` → `/search/<q>/`), películas (`/peliculas/…`), series (`/series/…`) y anime (`/animes/…`) con navegación al episodio (`/episodio/…-temporada-{s}-episodio-{e}` y espejos `-2`); resuelve los visores embebidos (Vimeos, VOE, VideoApp, …) a HLS/MP4.
6. **PelisForte** (`www2.pelisforte.se`): adaptador conservado pero **desactivado por defecto** (`ENABLE_PELISFORTE=1` o `PELISFORTE_BASE_URL` para activarlo), ya que actualmente el sitio publica solo descargas comprimidas (`mp4.nu/download.php` → 1fichier/Pixeldrain) sin reproductor online.
7. **Movienerds** (`movienerds.site`): catálogo por TMDB ID con **audio original (inglés) + subtítulos**. Resuelve directo por ID: película `/watch/movie/{tmdb}` y serie `/watch/tv/{tmdb}?season={s}&episode={e}`; extrae el reproductor multi-servidor del HTML servido. Streams etiquetados como `SUB`. **Deshabilitado por defecto**: el sitio actual es una SPA React client-side (el HTML servido es un cascarón vacío sin reproductor), por lo que este scraper no obtiene streams; requiere reescribirse contra su API scraper backend. Reactivable con `ENABLE_MOVIENERDS=1` o un mirror `MOVIENERDS_BASE_URL` que sí renderice el player en el HTML.

8. **CineCalidad** (`cinecalidad.org` / `www.cinecalidad.am`): usa la nueva API JSON `/wp-api/v1` de `cinecalidad.org` (películas, series y anime con Vimeos/VideoApp) con respaldo HTML a `www.cinecalidad.am` (`/ver-pelicula/`, `/ver-serie/`). **PelisJuanita** (`pelisjuanita.org`): API pública de catálogo (`/api/rest/v1`) y reproductor `videoapp.mov`/Vimeos; HLS verificado en vivo para películas y episodios exactos (`ENABLE_PELISJUANITA=0` la desactiva).
9. **LaMovie** (`lamovie.org`): el frontend carga su catálogo por JavaScript y consulta `/wp-api/v1` en su propio dominio. Usa el mismo cliente JSON que Cuevana3 con configuración independiente (`LAMOVIE_BASE_URL` y, opcionalmente, `LAMOVIE_API_URL`), con respaldo HTML si hace falta. No consulta el worker LaMovieBot de SpinFlix.
10. **VideoApp** (`videoapp.mov`): reproductor directo por ID de TMDB (`/e/movie/{id}` o `/e/tv/{id}/{temporada}/{episodio}`) enviando `Origin` y `Referer` autorizados conforme a `videoapi.la/api`. Fuente independiente de PelisJuanita; devuelve solo HLS/MP4 extraídos. `ENABLE_VIDEOAPP=0` la desactiva; `VIDEOAPP_BASE_URL` permite cambiar el dominio.
11. **AnimeFLV** (`www4.animeflv.net`): adaptador conservado pero **desactivado por defecto** tras el cierre del sitio original en 2026 (`ENABLE_ANIMEFLV=1` o `ANIMEFLV_BASE_URL` lo reactivan para espejos compatibles).
12. **AnimeAV1** (`animeav1.com`): resolución directa de streams SUB y DUB (Latino) desde el bloque SvelteKit del episodio exacto `/media/{slug}/{episodio}`, sin catálogo. `ENABLE_ANIMEAV1=0` (`ANIMEAV1_BASE_URL`).
13. **Henaojara** (`ww1.henaojara.net`): resolución de streams anime en Latino, Castellano y Subtitulado validando el episodio exacto en `var eps` y descifrando el endpoint `/hj`, sin catálogo. `ENABLE_HENAOJARA=0` (`HENAOJARA_BASE_URL`).
14. **CiberDocumentales** (`www.ciberdocumentales.com`): agregador WordPress de **documentales en castellano** (historia, naturaleza, ciencia, sociedad…). Búsqueda `/?s=` → ficha `/{slug}/` → reproductor, resuelto con `src/utils/embeds.js`. Solo tipo `movie`, audio `CAST`. **Desactivado por defecto**: el probe en vivo (`scripts/probe-documentaries.js`, GitHub Actions) confirmó que el sitio es alcanzable desde datacenter pero **embebe sus vídeos en YouTube** (`iframes=[youtube.com]`, sin media inline), que este addon no extrae. Reactivable con `ENABLE_CIBERDOCUMENTALES=1` si se añade un extractor de YouTube; `CIBERDOCUMENTALES_BASE_URL` cambia el dominio.
15. **DocumentalesOnline** (`www.documentales-online.com`): agregador WordPress con **+10.000 documentales** en español por categorías. Mismo flujo y fábrica compartida (`src/providers/documentaries.js`) que CiberDocumentales. Solo tipo `movie`, audio `CAST`. **Desactivado por defecto** por el mismo motivo (vídeos en YouTube, confirmado por el probe). `ENABLE_DOCUMENTALESONLINE=1` (`DOCUMENTALESONLINE_BASE_URL`).
16. **Youplex** (`www.youplex.site` / `api.youplex.site`): fuente **4K con audio original (`SUB`)** basada en el proyecto open-source [steveyout/youplex](https://github.com/steveyout/youplex). Resuelve por TMDB ID contra su backend scraper `api.youplex.site/scrape` replicando la ruta del navegador: firma HMAC (`_ts`/`_sig`) y descifrado de la respuesta (`_enc=1`) con el secret público que viaja en el bundle cliente. Solo expone sources 4K (o masters HLS adaptativos que pueden llevar variante 2160p) con subtítulos, etiquetados `SUB`. **Deshabilitada por defecto**: el backend `api.youplex.site` está tras un WAF que devuelve **403 a clientes datacenter/no-navegador** incluso con firma válida y headers de navegador (confirmado con el workflow «Youplex en vivo» desde un runner de GitHub Actions); solo resuelve desde un egress residencial/navegador. Reactivable con `ENABLE_YOUPLEX=1` si se enruta por un proxy residencial/HTTPS; `YOUPLEX_BASE_URL` / `YOUPLEX_API_URL` cambian los dominios y `YOUPLEX_SCRAPER_SECRET` sobreescribe el secret. El sondeo en vivo vive en `scripts/probe-youplex.js`.

17. **VideoAPI** (`videoapi.la`): reproductor público por **TMDB ID** (`/e/movie/{id}`, `/e/tv/{id}/{temporada}/{episodio}`, también `anime`/`novel`/`wwe`) con el mismo contrato de `<iframe>` que VideoApp (su generador público devuelve embeds `videoapp.zip`). El addon pide la página del reproductor con `Referer`/`Origin` de su propio dominio —la API valida ambos— y extrae el HLS/MP4 inline (JWPlayer/VideoJS, `packed` o base64) o sus iframes. No requiere clave propia: sus hosts están en el allowlist compartido. `ENABLE_VIDEOAPI=0` la desactiva; `VIDEOAPI_BASE_URL` cambia el dominio.
18. **VidRift** (`vidrift.net` / `embed.vidrift.net`): embed público **sin clave ni registro** por TMDB ID (`/embed/movie/{id}`, `/embed/tv/{id}/{temporada}/{episodio}`). Lee `var embedMeta` de la página (manifiestos `orionStreams` precalentados con sus `rungs` de calidad y los espejos `evion/vexon/bigbang/selfhost`), recurre a `/api/boot/...` cuando la página no trae streams y, si hace falta, al endpoint con token `/api/source/...?token=…&provider=…`. Añade subtítulos desde `subtitleListUrl` y conserva la altura medida de cada rendición. `ENABLE_VIDRIFT=0` la desactiva; `VIDRIFT_BASE_URL` cambia el origen del player.
19. **FlixHQ** (`flixhqz.com`) · *solo streams, desactivado por defecto*: no tiene ruta por TMDB, así que su único punto de entrada es el buscador del sitio (`?s=`), que **el addon no usa para listar catálogo**: únicamente para localizar el reproductor de un título que TMDB ya resolvió. Flujo interno: `?s=` → ficha `/movie/<slug>-<id>/` o `/tv/<slug>-<id>/` → `/ajax/movie/episodes/<id>` (película) o `/ajax/v2/tv/seasons/<id>` → `/ajax/v2/season/episodes/<season-id>` → `/ajax/v2/episode/servers/<episode-id>` → `/ajax/get_link/<server-id>` (o `/ajax/episode/sources/…`), y el embed se resuelve con los extractores compartidos (VidCloud/UpCloud/MegaCloud/MixDrop/StreamTape…). Los espejos reordenan las rutas `/ajax/*`, así que **está desactivado por defecto** y solo se activa con `ENABLE_FLIXHQ=1` (un `FLIXHQ_BASE_URL` ya no lo enciende).
20. **GanoVideo** (`ganovideo.com`) · *solo streams, desactivado por defecto*: WordPress en español (`/peliculas/<slug>-<año>/`, `/series/<slug>/`) con hojas de *Fuentes de vídeo* que saltan a `/play/...`; el addon busca por `/?s=`, elige la ficha por título/año, resuelve el episodio `temporada N capitulo M` en series y entrega el reproductor a `src/utils/embeds.js`. **Desactivado por defecto** (sin ruta por TMDB y Cloudflare intermitente): solo `ENABLE_GANOVIDEO=1` lo activa.
21. **DramaFun** (`dah.dramafuntv.com`) · *solo streams, desactivado por defecto*: novelas turcas dobladas/subtituladas al español. Índice `/moslslat.php` → ficha `view-serie.php?name=<slug>` → capítulos `watch.php?vid=<id>` ("Serie Capítulo N"), resueltos con los extractores compartidos. Su numeración es por capítulo y no por temporada/episodio de TMDB, así que el mapeo es heurístico (título + traducción entre paréntesis, luego número de capítulo) y el proveedor **está desactivado por defecto**: solo `ENABLE_DRAMAFUN=1`.

> Los proveedores anime (11–13) están adaptados únicamente para resolución de streams directos HLS/MP4 a partir de [animeflv-stremio-addon](https://github.com/Pigamer37/animeflv-stremio-addon), MIT © 2024 Lucas Gómez (KB).

> Los proveedores nuevos comparten `src/utils/embeds.js` (detección de iframes/hosts, filtrado de anuncios y descargas, puntuación de título y resolución de página). Los documentales (CiberDocumentales, DocumentalesOnline) se limitan a tipo `movie` y audio `CAST`.

## Hosts de video soportados

Los extractores convierten embeds de terceros en URLs directas `.m3u8`/`.mp4`/`.mpd` que además deben pasar el **allowlist de hosts** (ver más abajo):

- **VidHide**, **StreamWish**, **VOE** (payload F7 + ALTCHA), **Filemoon/Byse** (AES-GCM), **MixDrop**, **MP4Upload**, **Doodstream**, **Streamtape**, **Paulinito** (JuicyCodes), **Vimeos**.
- **Uqload**, **Vidmoly**, **LuluStream**, **Vidguard**, **Ok.ru** y **YourUpload** (AnimeFLV).
- Extractor genérico para players empaquetados (Dean Edwards / base64 / JuicyCodes), etiquetas `<video>`/`<source>` y páginas "jump" con un nivel de iframe.
- **Subtítulos** `.srt`/`.vtt` extraídos de JWPlayer `tracks`, Playerjs y `<track>` en todos los hosts compatibles (se descartan thumbnails/sprites).

### Las webs solo resuelven streams (los catálogos son de TMDB)

Este addon **no publica el catálogo de ninguna web**: los catálogos del manifest son siempre TMDB (`mh-estrenos`, `mh-netflix`, `mh-buscar`, …) y el `meta` también sale de TMDB. Ningún scraper aporta filas, posters ni fichas; su única función es, dado un título que TMDB ya identificó (por TMDB/IMDb ID), devolver la URL directa del stream.

Por eso los cinco proveedores nuevos se dividen en dos grupos:

- **Con reproductor por TMDB ID (activos por defecto)**: **VideoAPI** (`/e/movie/{tmdb}`, `/e/tv/{tmdb}/{s}/{e}`) y **VidRift** (`/embed/movie/{tmdb}`). No tocan ningún buscador.
- **Solo por buscador del sitio (apagados por defecto)**: **FlixHQ**, **GanoVideo** y **DramaFun**. No exponen ruta por TMDB, así que su catálogo sería la única forma de encontrarlos; quedan en el registro pero **`ENABLE_FLIXHQ`/`ENABLE_GANOVIDEO`/`ENABLE_DRAMAFUN` empiezan en 0** y un `*_BASE_URL` ya no los activa (solo cambia el dominio de un proveedor ya encendido).

### Allowlist de hosts y formatos entregados

El addon hace scraping de los catálogos, pero **solo entrega `hls` (`.m3u8`), `mp4` (`.mp4`) y `dash` (`.mpd`)**. Cada candidato extraído pasa dos filtros antes de verificarse (`src/utils/allowlist.js` y `src/utils/allowlist-media.js`):

1. **Formato**: la extensión final de la ruta debe estar en `m3u8|mp4|mpd|m4v|mov|webm|m4a|aac`. Se descarta todo lo demás (`.mkv`, `.avi`, `.flv`, `.ts`, `.m4s`, imágenes, JSON de `/ajax`, páginas HTML/embed, descargas). En la verificación también se rechazan respuestas `text/html`, `application/json` o con `Content-Disposition: attachment` disfrazadas de vídeo, y las respuestas sin `Content-Type` de vídeo/playlist.
2. **Host**: el origen figura en el allowlist para el *scraping* de catálogos/orígenes (`FlixHQ`, `GanoVideo`, `DramaFun`) y la lista efectiva se publica en `GET /health` (`mediaAllowlist`) junto con `mediaFormats`. Para las URLs finales de vídeo, por defecto se aceptan todos los CDNs rotativos de proveedores y extractores (`SpinFlix`, `Cuevana3`, `MovieMaster`, `Pelis182`, `FanPelis`, `CineCalidad`, `PelisJuanita`, `LaMovie`, `AnimeAV1`, `Henaojara`, `VideoApp`, `VideoAPI`, `VidRift`, …) siempre que pasen el filtro de formato y verificación; si deseas restringir los streams finales exclusivamente a `MEDIA_HOST_RULES` + `MEDIA_HOST_ALLOWLIST`, activa `STRICT_MEDIA_HOST_ALLOWLIST=1`.

Hosts incluidos por defecto: `videoapi.la`/`videoapp.zip`/`videoapp.mov` (VideoAPI), `vidrift.net`/`vidrift.in` y sus relays (`milkyway.cymru`, `hscow.com`, `wetki450sit.com`, `hakunaymatata.com`, Orion), `flixhqz.com` (+ espejos `flixhq.to`/`.ru`/`.click`), `ganovideo.com`/`ganoapp.com` y `dah.dramafuntv.com`. La lista efectiva se publica en `GET /health` (`mediaAllowlist`) junto con `mediaFormats`.

Para añadir tu propio CDN o espejo, usa `MEDIA_HOST_ALLOWLIST` (solo suma hosts; nunca quita los oficiales):

```bash
# host:roles separados por comas; los subdominios se aceptan siempre
MEDIA_HOST_ALLOWLIST=cdn.midominio.tv:video,.mirror.midominio.tv:catalog|player
```

Los manifiestos **DASH** se aceptan, pero si el `.mpd` declara una rendición HLS/MP4 (`.m3u8`/`.mp4` en sus `BaseURL`) se entrega esa y el addon la verifica como HLS; si el manifiesto es DASH puro se mantiene el `.mpd` (etiqueta `DASH`) marcado como `dashOnly`, ya que no todos los reproductores de Stremio lo soportan.

## Características principales

- **Catálogos TMDB** (`resources: ["stream", "catalog", "meta"]` con `TMDB_API_KEY`): 27 catálogos con posters y fichas completas — plataformas (Netflix, Disney+, Prime Video, Max, Apple TV+, Paramount+, Crunchyroll), géneros (Acción, Drama), Estrenos, En cines, Tendencia, Populares y búsqueda, para películas y series. Las series incluyen lista de episodios (`videos`).
- **Diseño Apple TV+ × Prime Video**: web con lienzo negro cinematográfico, superficies de vidrio esmerilado (glassmorphism), azul Prime `#00A8E1`, tipografía estilo SF, nav superior difuminada, filas horizontales de plataformas tipo canales y una fila de **posters reales de Estrenos** (solo aparece si tu catálogo TMDB devuelve datos; sin contenido de relleno).
- **Configuración por usuario** (`/configure`): cada usuario elige catálogos, idioma, región y límites de resultados, y obtiene su propia URL de instalación `/{config}/manifest.json`. Sin cuentas y sin datos guardados en el servidor.
- **Etiquetas limpias y diseñadas**: los streams se muestran sin nombres de proveedores ni hosts. Nombre = punto de calidad + resolución + nivel + formato (`🔵 1080p · FHD · HLS`); detalle = idioma con bandera + peso + título (`🇲🇽 Latino · 💾 ≈ 1.40 GB`). Solo el 4K añade el nombre de su fuente.
- **Directos solo HLS, MP4 y DASH (con allowlist de hosts)**: descarta hosts no listados, páginas HTML/iframe sin resolver, enlaces de Mega, MKV, etc. Verifica que los playlists respondan con `#EXTM3U` (detectando la resolución máxima del master) y los MP4 con `200/206`, rechazando páginas HTML/paywalls disfrazados de vídeo.
- **Sin proxy ni retransmisión**: entrega directamente las URLs finales `.m3u8` / `.mp4` (o `.mpd` si el servidor solo ofrece DASH) a Stremio (con `behaviorHints.proxyHeaders` cuando algún servidor requiere `Referer`/`Origin`), evitando consumo de ancho de banda en Render. Muestra el **tamaño del vídeo** (`videoSize`) cuando el servidor lo informa.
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

### Si el logo o el fondo no aparecen

Abre el `manifest.json` de tu instalación y prueba las URLs de `logo` y `background` directamente en el navegador: ambas deben devolver una imagen sin iniciar sesión. Si apuntan a `localhost`, a un dominio interno o a HTTP en un despliegue público, configura `PUBLIC_URL=https://tu-servicio.onrender.com` (o tu dominio HTTPS) y vuelve a desplegar. En Docker se debe reconstruir la imagen para incluir `public/`. Si tu cliente aún muestra datos antiguos, actualiza o reinstala el addon con el mismo enlace.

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
| `GET /stream/movie/{id}.json` | Streams HLS/MP4/DASH para película (`tt...` o `tmdb:...`) |
| `GET /stream/series/{id}:{s}:{e}.json` | Streams HLS/MP4/DASH para episodio (`tt...:1:1` o `tmdb:...:1:1`) |
| `GET /catalog/{type}/{id}.json` | Catálogo TMDB (posters + metadatos). Acepta `skip` y `search` como extra |
| `GET /catalog/{type}/{id}/{extra}.json` | Igual, con extra (p. ej. `skip=20`, `search=matrix`) |
| `GET /meta/{type}/{id}.json` | Ficha completa TMDB de un ítem `tmdb:...` (series incluyen episodios) |
| `GET /debug/{type}/{id}.json` | Diagnóstico detallado por proveedor y tiempos (`?nocache=1` fuerza re-resolución) |
| `GET /health` | Healthcheck + límites, métricas por proveedor y estadísticas HTTP |

## Catálogos TMDB

Con `TMDB_API_KEY` configurada, el manifiesto añade los recursos `catalog` y `meta` y **27 catálogos** (14 de películas + 13 de series):

- **Por plataforma** (región `CATALOG_REGION`, por defecto `US`): Netflix, Disney+, Prime Video, Max, Apple TV+, Paramount+, Crunchyroll.
- **Por género**: Acción, Drama.
- **Descubrir**: Estrenos (lanzamientos recientes), En cines (solo películas), Tendencias, Populares. En Stremio estas filas salen primero, seguidas de Plataformas, Géneros y Búsqueda.
- **Búsqueda**: catálogo `Buscar` (extra `search`) para la búsqueda global de Stremio.

Cada ítem del catálogo usa IDs `tmdb:...`; al abrirlo, Stremio pide la ficha a `/meta` (poster, fondo, logo, sinopsis, reparto, dirección, tráilers y, en series, la lista de episodios) y los streams a `/stream`. El texto usa `CATALOG_LANGUAGE` (por defecto `es-MX`, español latino). Sin clave TMDB, el addon sigue entregando streams y los catálogos quedan ocultos.

> Datos de plataformas proporcionados por TMDB/JustWatch. Este addon usa la API de TMDB pero no está avalado ni certificado por TMDB.

## Configuración por usuario (`/configure`)

Cada usuario configura su propio addon sin tocar el servidor: abre `https://tu-dominio/configure` y elige:

- **TMDB API Key propia** (opcional si el servidor ya tiene una; viaja en tu URL, base64 sin cifrar).
- **Idioma** de textos (es-MX por defecto) y **región** de plataformas (US por defecto).
- **Tipos** (películas/series) y **catálogos exactos**: estrenos, en cines, tendencias, populares, acción, drama, una fila por plataforma (Netflix, Disney+, Prime Video, Max, Apple TV+, Paramount+, Crunchyroll) y búsqueda.
- **Selección rápida de catálogos**: Esenciales (Estrenos, En cines, Tendencias y Buscar), Todos o Ninguno. Puedes ajustar cada grupo y ver cuántos catálogos quedan activos por tipo. Las instalaciones existentes conservan los mismos IDs y selecciones.
- **Resultados**: máximo total y por fuente, dentro de los límites `MAX_STREAMS` y `MAX_STREAMS_PER_PROVIDER` del servidor.

La página genera una URL personal `https://tu-dominio/{config}/manifest.json` que se instala en Stremio (Addons → pegar URL → Install). Nada se guarda en el servidor: toda la configuración vive en la URL. Reabrir `/{config}/configure` precarga tus elecciones para editarlas.

Los enlaces de instalación anteriores siguen funcionando. Se conservan los límites y los catálogos configurados; las opciones antiguas de P2P se ignoran y solo se ofrecen enlaces directos HLS/MP4/DASH de hosts permitidos.

## Configuración (variables de entorno)

| Variable | Por defecto | Descripción |
| :--- | :--- | :--- |
| `PUBLIC_URL` | — | URL HTTPS pública; sobrescribe el origen autodetectado para el manifiesto y sus imágenes |
| `TMDB_API_KEY` | — | API Key v3 o Read Access Token v4 de TMDB (necesaria para catálogos y metadatos) |
| `ENABLE_CATALOGS` | `1` | Activa los catálogos TMDB (requiere `TMDB_API_KEY`) |
| `CATALOG_LANGUAGE` | `es-MX` | Idioma de títulos/sinopsis de los catálogos |
| `CATALOG_REGION` | `US` | Región para las plataformas (watch-providers) |
| `TMDB_API_BASE` | `https://api.themoviedb.org/3` | Base de la API TMDB (solo para proxy propio) |
| `VERIFY_STREAMS` | `1` | Verificar que cada URL responde antes de entregarla |
| `VERIFY_TIMEOUT_MS` | `5500` | Timeout por URL durante la verificación |
| `PROVIDER_TIMEOUT_MS` | `18000` | Presupuesto máximo por proveedor (cancela lo pendiente) |
| `STREAM_CACHE_TTL_MS` | `1800000` | TTL de la caché de streams resueltos |
| `MAX_STREAMS` | `15` | Máximo de streams entregados a Stremio |
| `MAX_STREAMS_PER_PROVIDER` | `5` | Máximo de streams por proveedor |
| `HTTP_GLOBAL_CONCURRENCY` | `32` | Peticiones HTTP simultáneas globales |
| `HTTP_HOST_CONCURRENCY` | `6` | Peticiones HTTP simultáneas por host |
| `LOG_REQUESTS` | `1` | Log de una línea por cada resolución |
| `ENABLE_*` | `1` | Activa/desactiva cada proveedor (`ENABLE_CUEVANA3`, `ENABLE_FANPELIS`, `ENABLE_PELISFORTE`, `ENABLE_MOVIEMASTER`, `ENABLE_CINECALIDAD`, `ENABLE_PELISJUANITA`, `ENABLE_LAMOVIE`, …) |
| `*_BASE_URL` / `*_API_URL` | dominios oficiales | Sobrescribe el dominio de cada proveedor si cambia (`FANPELIS_BASE_URL`, `PELISFORTE_BASE_URL`, `MOVIEMASTER_BASE_URL`, `CINECALIDAD_BASE_URL`, `LAMOVIE_BASE_URL`, …) |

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

Las pruebas usan HTML, JSON y servidores HTTP locales para comprobar los extractores, el allowlist de hosts/formato, la selección de episodios y la verificación HLS/MP4/DASH. No comprueban la disponibilidad actual de los proveedores. Para revisar una instalación, consulta `/health` y compara los contadores de resultados vacíos, errores y tiempos de espera tras probar un título conocido.

### GitHub Actions

- **CI** ejecuta `npm ci` y `npm test` en Node 22 y 24 al enviar cambios y en los pull requests. No necesita claves ni proveedores externos.
- **Proveedores en vivo** prueba *Interstellar (2014)*, *Inception (2010)* y *Breaking Bad S1E1* en CineCalidad, PelisJuanita, LaMovie, VideoApp, VideoAPI y VidRift. Informa por separado el estado HTTP, la coincidencia de búsqueda, la ficha/episodio y la verificación de hasta tres candidatos por muestra. No copia enlaces de reproducción al log. El diagnóstico exige al menos una película por proveedor y un episodio para PelisJuanita, LaMovie, VideoApp, VideoAPI y VidRift; la muestra de series es informativa para CineCalidad. El resultado no invalida la suite local de **CI**. Arranca al modificar el workflow, el script o el adaptador; también se puede ejecutar manualmente una vez disponible en la rama principal. La ejecución manual admite inspeccionar el frontend en Chromium.
