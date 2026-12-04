# Fanpelis — Addon de Stremio

Addon de Stremio para películas, series y anime: **catálogos TMDB** con posters, **streams directos HLS (`.m3u8`) y MP4 (`.mp4`)**. Configuración por usuario y diseño **Apple TV+ × Prime Video**, listo para desplegar en **Render.com**.

## Marca

- **Nombre:** Fanpelis · **ID de Stremio:** `com.fanpelis.stremio`.
- **Logo:** `public/logo-small.png` (256 px, manifiesto de Stremio, navegación y favicon) y `public/logo.png` (original de alta resolución). Play azul Prime sobre negro, estilo Apple TV+.
- **Fondo:** `public/hero.jpg`, hero cinematográfico negro/navy con destellos azul Prime (`#00A8E1`).
- Los archivos se sirven en `/assets/*`. El manifiesto expone URLs absolutas y versionadas en `logo` y `background`. El cliente de Stremio decide en qué pantallas muestra el fondo.

## Proveedores integrados

1. **FlixLatam** (`flixlatam.com`): resolución directa por IMDb ID (`/vidurl/{imdb}/`, `/vidurl/{imdb}-{s}x{e}/` y `embed69.org/f/...`), soporte completo del reproductor **Embed69** actual (clave `SHA-256(LINK_CHALLENGE + LINK_SALT)` + reto **Anubis**, además del PoW clásico y enlaces dot-base64), normalización de episodios antiguos (`xupalace.org/embed.php?customid=...`) y búsqueda de respaldo en `/search?s=` para películas, series y `/anime/` con slugs con hash.
2. **Pelis182** (`pelis182.net`): búsqueda por título/año/temporada (incluyendo series multitemporada y fichas `- Todas las Temporadas`) y extracción de `paulinito.com` / `ok.ru` (JWPlayer + `JuicyCodes`) con subtítulos `.srt`/`.vtt`.
3. **CineHDPlus** (`cinehdplus.org`): búsqueda rápida por API WordPress (`/wp-json/api_v1/buscar/`) y HTML, detección de episodios (`/episodio-...-{s}x{e}/`), resolución completa de redirecciones 302 hacia blogs puente externos (`api.cinehdplus.org/ir/goto.php`, formularios y payload `vid` base64+rot13) y extracción HLS/MP4.
4. **MovieMaster** (`api.moviemaster.lat` / `demo.moviemaster.lat`): reconstruido conforme a `api.moviemaster.lat/docs`. Resuelve el embed oficial por ID numérico de TMDB (`/e/movie/{tmdb}` y `/e/tv/{tmdb}/{temporada}/{capítulo}` con cabeceras de `<iframe>`) ejecutando el handshake `window.PM_UI` → `/servers?...&ui={pmUi}` → `/video?...&embed={id}&noiframe=1&r=1` (ordenando audio `LAT` → `ESP` → `SUB` y preservando `User-Agent`/`Referer` en `proxyHeaders`), además de extraer embeds externos y usar `demo.moviemaster.lat` como respaldo cuando falta `tmdbId`. *(Nota: según la documentación oficial de MovieMaster, los enlaces directos internos expiran rápido y van atados a la IP/conexión solicitante; funcionan de forma óptima ejecutando el addon en la misma red/máquina que Stremio, mientras que los servidores externos funcionan también desde despliegues remotos).*
5. **SpinFlix** (`spinoff.link/pelis/#/`): búsqueda, verificación por IMDb/TMDB y resolución HLS (`.m3u8` + subtítulos `.vtt`) vía LaMovieBot y Vimeos.
6. **Cuevana3** (`cuevanas3.pro`): búsqueda en API `/wp-api/v1` (por título localizado y `original_title`), paginación de episodios, resolución de `player.php` inline o con saltos intermedios y extracción de visores HLS/MP4.
7. **FanPelis** (`fanpelis.to`): búsqueda WordPress (`/?s=` → `/search/<q>/`), películas (`/peliculas/…`), series (`/series/…`) y anime (`/animes/…`) con navegación al episodio (`/episodio/…-temporada-{s}-episodio-{e}` y espejos `-2`); resuelve los visores embebidos (Vimeos, VOE, VideoApp, …) a HLS/MP4.
8. **PelisForte** (`www2.pelisforte.se`): adaptador conservado pero **desactivado por defecto** (`ENABLE_PELISFORTE=1` o `PELISFORTE_BASE_URL` para activarlo), ya que actualmente el sitio publica solo descargas comprimidas (`mp4.nu/download.php` → 1fichier/Pixeldrain) sin reproductor online.
9. **Area-Documental** (`www.area-documental.com`): búsqueda `resultados.php?buscar=` y reproductor `player.php?titulo=` → `/video/{slug}/` (Video.js/JWPlayer con pistas de subtítulos). Documentales en castellano; se filtra por coincidencia de título.
10. **DocumaniaTV** (`www.documaniatv.com`): búsqueda `search.php?keywords=` con respaldo automático al índice XML `sitemap-index.xml` / `uploads/sitemap-1.xml`, y reproductor vía `ajax.php` o ficha `-video_{id}.html`. Documentales en castellano.
11. **Movienerds** (`movienerds.site`): catálogo por TMDB ID con **audio original (inglés) + subtítulos**. Resuelve directo por ID: película `/watch/movie/{tmdb}` y serie `/watch/tv/{tmdb}?season={s}&episode={e}`; extrae el reproductor multi-servidor del HTML servido. Streams etiquetados como `SUB`. **Deshabilitado por defecto**: el sitio actual es una SPA React client-side (el HTML servido es un cascarón vacío sin reproductor), por lo que este scraper no obtiene streams; requiere reescribirse contra su API scraper backend. Reactivable con `ENABLE_MOVIENERDS=1` o un mirror `MOVIENERDS_BASE_URL` que sí renderice el player en el HTML.

12. **CineCalidad** (`cinecalidad.org` / `www.cinecalidad.am`): usa la nueva API JSON `/wp-api/v1` de `cinecalidad.org` (películas, series y anime con Vimeos/VideoApp) con respaldo HTML a `www.cinecalidad.am` (`/ver-pelicula/`, `/ver-serie/`). **PelisJuanita** (`pelisjuanita.org`): API pública de catálogo (`/api/rest/v1`) y reproductor `videoapp.mov`/Vimeos; HLS verificado en vivo para películas y episodios exactos (`ENABLE_PELISJUANITA=0` la desactiva).
13. **LaMovie** (`lamovie.org`): el frontend carga su catálogo por JavaScript y consulta `/wp-api/v1` en su propio dominio. Usa el mismo cliente JSON que Cuevana3 con configuración independiente (`LAMOVIE_BASE_URL` y, opcionalmente, `LAMOVIE_API_URL`), con respaldo HTML si hace falta. No consulta el worker LaMovieBot de SpinFlix.
14. **VideoApp** (`videoapp.mov`): reproductor directo por ID de TMDB (`/e/movie/{id}` o `/e/tv/{id}/{temporada}/{episodio}`) enviando `Origin` y `Referer` autorizados conforme a `videoapi.la/api`. Fuente independiente de PelisJuanita; devuelve solo HLS/MP4 extraídos. `ENABLE_VIDEOAPP=0` la desactiva; `VIDEOAPP_BASE_URL` permite cambiar el dominio.
15. **FrikiSeries** (`www.frikiserie.com`): series retro y anime en español latino. Cruza el catálogo público con el índice de capítulos y exige la temporada y el número exactos; no usa compilaciones. `ENABLE_FRIKISERIE=0` desactiva la fuente y `FRIKISERIE_BASE_URL` permite cambiar el dominio.
16. **AnimeFLV** (`www4.animeflv.net`): adaptador conservado pero **desactivado por defecto** tras el cierre del sitio original en 2026 (`ENABLE_ANIMEFLV=1` o `ANIMEFLV_BASE_URL` lo reactivan para espejos compatibles).
17. **AnimeAV1** (`animeav1.com`): resolución directa de streams SUB y DUB (Latino) desde el bloque SvelteKit del episodio exacto `/media/{slug}/{episodio}`, sin catálogo. `ENABLE_ANIMEAV1=0` (`ANIMEAV1_BASE_URL`).
18. **Henaojara** (`ww1.henaojara.net`): resolución de streams anime en Latino, Castellano y Subtitulado validando el episodio exacto en `var eps` y descifrando el endpoint `/hj`, sin catálogo. `ENABLE_HENAOJARA=0` (`HENAOJARA_BASE_URL`).
19. **TioAnime** (`tioanime.com`): resolución de streams anime validando el episodio en `var episodes` y extrayendo los servidores de `var videos`, sin catálogo. `ENABLE_TIOANIME=0` (`TIOANIME_BASE_URL`).
20. **Latanime** (`latanime.org`): resolución de streams anime combinando automáticamente las fichas en Latino, Castellano y Subtitulado de la temporada exacta (`a.play-video[data-player]` en Base64), sin catálogo. `ENABLE_LATANIME=0` (`LATANIME_BASE_URL`).
21. **PorygonSubs** (`porygonsubs.com`): resolución de streams anime multi-idioma (Latino, Castellano y Subtitulado) mediante índice en caché de su sitemap y botones Livewire (`selecServer`), sin catálogo. `ENABLE_PORYGONSUBS=0` (`PORYGONSUBS_BASE_URL`).
22. **Youplex** (`www.youplex.site` / `api.youplex.site`): fuente **4K con audio original (`SUB`)** basada en el proyecto open-source [steveyout/youplex](https://github.com/steveyout/youplex). Resuelve por TMDB ID contra su backend scraper `api.youplex.site/scrape` replicando la ruta del navegador: firma HMAC (`_ts`/`_sig`) y descifrado de la respuesta (`_enc=1`) con el secret público que viaja en el bundle cliente. Solo expone sources 4K (o masters HLS adaptativos que pueden llevar variante 2160p) con subtítulos, etiquetados `SUB`. **Deshabilitada por defecto**: el backend `api.youplex.site` está tras un WAF que devuelve **403 a clientes datacenter/no-navegador** incluso con firma válida y headers de navegador (confirmado con el workflow «Youplex en vivo» desde un runner de GitHub Actions); solo resuelve desde un egress residencial/navegador. Reactivable con `ENABLE_YOUPLEX=1` si se enruta por un proxy residencial/HTTPS; `YOUPLEX_BASE_URL` / `YOUPLEX_API_URL` cambian los dominios y `YOUPLEX_SCRAPER_SECRET` sobreescribe el secret. El sondeo en vivo vive en `scripts/probe-youplex.js`.
23. **MovieBox** (`moviebox.ph` / `h5-api.aoneroom.com`): fuente **4K con audio original (`SUB`)** basada en las APIs JSON de app móvil de MovieBox (aoneroom), replicando el contrato de [steveyout/MovieBox-API](https://github.com/steveyout/MovieBox-API) y el extractor `invokeMoviebox` de CineStream. A diferencia de Youplex, **no tiene WAF de navegador y sí resuelve desde datacenter**: el workflow «MovieBox en vivo» (`scripts/probe-moviebox.js`) obtuvo **2160p (4K)** para *Dune Part Two* desde un runner de GitHub Actions. Flujo: token Bearer (`get-latest-app-pkgs` → header `x-user`), dominio de play (`get-domain`), búsqueda por título (`subject/search` con `subjectType`), `detailPath` (`web/post/list/subject`) y streams por resolución desde `subject/download` (calidad original, hasta 4K) + `subject/play` (adaptativo). Expone MP4 por resolución con subtítulos multi-idioma, etiquetados `SUB`; el 4K disponible sube al tope del orden. **Doblajes al español**: MovieBox trae pistas de audio por idioma (`detail.subject.dubs`, type 0), cada una un subject propio; el proveedor superficiea **Español Latino (`esla` → `LAT`)** y **Castellano (`es` → `CAST`)** junto al original, usando el `detailPath` propio de cada doblaje en el referer (el BFF lo valida). Confirmado en vivo desde GitHub Actions: *John Wick 4* y *Breaking Bad* con doblaje LAT y CAST (hasta 720p; el 4K vive en el audio original). La prioridad de idioma del addon pone el español primero. **Activada por defecto** (`ENABLE_MOVIEBOX=0` la apaga; `MOVIEBOX_SPANISH=0` deja solo el original); `MOVIEBOX_H5_API_URL` / `MOVIEBOX_DETAIL_API_URL` cambian los dominios. La disponibilidad de 4K y de doblaje depende del título. Sondeo de doblajes en `scripts/probe-moviebox-es.js`.
24. **PoseidonHD** (`www.poseidonhd2.co`): catálogo Next.js de películas y series en **Español Latino, Castellano y Subtitulado** (motor de la familia Cuevana3/Pelisplus). Búsqueda en `/search?q=` con **matching exacto por TMDB ID** (cada ficha lleva el id en la URL: `/pelicula/{tmdb}/{slug}` y `/serie/{tmdb}/{slug}`); las páginas embeden `__NEXT_DATA__` con `thisMovie.videos` / `episode.videos` agrupados por idioma (`latino`/`spanish`/`english`). Cada video apunta a `player.poseidonhd2.co/player.php`, que expone `var url = '<embed real>'` (StreamWish/VOE/VidHide/Filemoon/Streamtape/Dood…), resuelto con los mismos extractores de host que Cuevana3; los episodios se navegan como `/serie/{tmdb}/{slug}/temporada/{s}/episodio/{e}`. **Activada por defecto** (`ENABLE_POSEIDON=0` la apaga; `POSEIDON_BASE_URL` cambia el dominio). El sondeo en vivo (`scripts/probe-poseidon.js` + `scripts/probe-poseidon-chain.js`) confirma desde un runner la cadena búsqueda→ficha→player→`var url`; los hosts de video finales sirven un reto JS anti-bot a las ASN de datacenter conocidas (p. ej. los runners de GitHub Actions en Azure), por lo que el paso final de extracción se valida en el egress del despliegue (igual que Cuevana3).

> Los proveedores anime (16–21) están adaptados únicamente para resolución de streams directos HLS/MP4 a partir de [animeflv-stremio-addon](https://github.com/Pigamer37/animeflv-stremio-addon), MIT © 2024 Lucas Gómez (KB).

> Los proveedores nuevos comparten `src/utils/embeds.js` (detección de iframes/hosts, filtrado de anuncios y descargas, puntuación de título y resolución de página). Los documentales se limitan a tipo `movie` y audio `CAST`.

## Hosts de video soportados

Los extractores convierten embeds de terceros en URLs directas `.m3u8`/`.mp4`:

- **VidHide**, **StreamWish**, **VOE** (payload F7 + ALTCHA), **Filemoon/Byse** (AES-GCM), **MixDrop**, **MP4Upload**, **Doodstream**, **Streamtape**, **Paulinito** (JuicyCodes), **Vimeos**.
- **Uqload**, **Vidmoly**, **LuluStream**, **Vidguard**, **Ok.ru** y **YourUpload** (AnimeFLV).
- Extractor genérico para players empaquetados (Dean Edwards / base64 / JuicyCodes), etiquetas `<video>`/`<source>` y páginas "jump" con un nivel de iframe.
- **Subtítulos** `.srt`/`.vtt` extraídos de JWPlayer `tracks`, Playerjs y `<track>` en todos los hosts compatibles (se descartan thumbnails/sprites).

## Características principales

- **Catálogos TMDB** (`resources: ["stream", "catalog", "meta"]` con `TMDB_API_KEY`): 27 catálogos con posters y fichas completas — plataformas (Netflix, Disney+, Prime Video, Max, Apple TV+, Paramount+, Crunchyroll), géneros (Acción, Drama), Estrenos, En cines, Tendencia, Populares y búsqueda, para películas y series. Las series incluyen lista de episodios (`videos`).
- **Diseño Apple TV+ × Prime Video**: web con lienzo negro cinematográfico, superficies de vidrio esmerilado (glassmorphism), azul Prime `#00A8E1`, tipografía estilo SF, nav superior difuminada, filas horizontales de plataformas tipo canales y una fila de **posters reales de Estrenos** (solo aparece si tu catálogo TMDB devuelve datos; sin contenido de relleno).
- **Configuración por usuario** (`/configure`): cada usuario elige catálogos, idioma, región y límites de resultados, y obtiene su propia URL de instalación `/{config}/manifest.json`. Sin cuentas y sin datos guardados en el servidor.
- **Etiquetas limpias y diseñadas**: los streams se muestran sin nombres de proveedores ni hosts. Nombre = punto de calidad + resolución + formato (`🔵 1080p · HLS`); detalle = idioma con bandera + tamaño + título (`🇲🇽 Latino · 💾 1.40 GB`).
- **Directos solo HLS y MP4**: descarta páginas HTML/iframe sin resolver, enlaces de Mega, MKV, etc. Verifica que los playlists respondan con `#EXTM3U` (detectando la resolución máxima del master) y los MP4 con `200/206`, rechazando páginas HTML/paywalls disfrazados de vídeo.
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

Los enlaces de instalación anteriores siguen funcionando. Se conservan los límites y los catálogos configurados; las opciones antiguas de P2P se ignoran y solo se ofrecen enlaces directos HLS/MP4.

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
- **Proveedores en vivo** prueba *Interstellar (2014)*, *Inception (2010)* y *Breaking Bad S1E1* en CineCalidad, PelisJuanita, LaMovie y VideoApp. Informa por separado el estado HTTP, la coincidencia de búsqueda, la ficha/episodio y la verificación de hasta tres candidatos por muestra. No copia enlaces de reproducción al log. El diagnóstico exige al menos una película por proveedor y un episodio para PelisJuanita, LaMovie y VideoApp; la muestra de series es informativa para CineCalidad. FrikiSeries se prueba aparte con *Initial D* S1E2/S1E10 y *Patlabor* S1E1. El resultado no invalida la suite local de **CI**. Arranca al modificar el workflow, el script o el adaptador; también se puede ejecutar manualmente una vez disponible en la rama principal. La ejecución manual admite inspeccionar el frontend en Chromium.
