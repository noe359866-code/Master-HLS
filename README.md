# Fanpelis — Addon de Stremio

Addon de Stremio **solo para resolver streams** de películas, series y anime: el manifiesto anuncia exclusivamente `stream` (HLS, MP4 y DASH), sin `catalog` ni `meta`, y esas rutas públicas devuelven 404. [Nuvio](https://catalog.nuvio.tv/manifest.json) y [Cinemeta](https://v3-cinemeta.strem.io/manifest.json) se consultan **solo internamente** para asociar IDs IMDb/TMDB a títulos, alias y episodios: no hace falta una clave TMDB personal. La reproducción depende de proveedores de vídeo independientes y de tu red; un título localizado o un enlace verificado en una muestra no garantiza disponibilidad general. Preparado para Beamup o Render.com.

## Marca

- **Nombre:** Fanpelis · **ID de Stremio:** `com.fanpelis.stremio`.
- **Logo:** `public/logo-small.png` (256 px, manifiesto de Stremio, navegación y favicon) y `public/logo.png` (original de alta resolución). Play azul Prime sobre negro, estilo Apple TV+.
- **Fondo:** `public/hero.jpg`, hero cinematográfico negro/navy con destellos azul Prime (`#00A8E1`).
- Los archivos se sirven en `/assets/*`. El manifiesto expone URLs absolutas y versionadas en `logo` y `background`. El cliente de Stremio decide en qué pantallas muestra el fondo.

## Proveedores integrados

> De los 18 resolvers, **solo Pelis182 y AnimeAV1 quedan habilitados por defecto**: son los únicos que entregaron un stream reproducible verificado en las muestras live conocidas. Los otros 16 quedan desactivados hasta demostrar que entregan HLS/MP4 reproducible; sus flags `ENABLE_<PROVEEDOR>=1` permiten reactivarlos. Esto no prueba que sean permanentemente inservibles: los sitios bloquean por IP, cambian espejos y varían por título/red. El workflow [Proveedores en vivo](.github/workflows/provider-smoke.yml) ejecuta `scripts/smoke-providers.js --general` para probar explícitamente **los 18**, incluidos los desactivados, en película/serie y anime, y verifica el manifiesto final en vez de contar una búsqueda o iframe como éxito. Es diagnóstico: no habilita fuentes automáticamente ni convierte una muestra en garantía de catálogo. Ver la [auditoría cruzada de contratos](docs/auditoria-contratos-proveedores-2026-12-15.md). La respuesta se limita a **15 streams en total y 5 por proveedor** (`MAX_STREAMS`, `MAX_STREAMS_PER_PROVIDER`).

1. **Pelis182** (`pelis182.net`): búsqueda por título/año/temporada (incluyendo series multitemporada y fichas `- Todas las Temporadas`) y extracción de `paulinito.com` / `ok.ru` (JWPlayer + `JuicyCodes`) con subtítulos `.srt`/`.vtt`.
2. **SpinFlix** (`spinoff.link/pelis/#/`): búsqueda, verificación por IMDb/TMDB y resolución HLS (`.m3u8` + subtítulos `.vtt`) vía LaMovieBot (`/streamurl?embed_url=…`, respaldo `url=…`) y Vimeos.
3. **Cuevana3** (`cuevanas3.pro`): búsqueda en API `/wp-api/v1` (por título localizado y `original_title`), paginación de episodios, resolución de `player.php` inline o con saltos intermedios y extracción de visores HLS/MP4.
4. **FanPelis** (`fanpelis.to`): API `/api/rest/search` → `/episodes?post_id=…` → `/player?post_id=…` con respaldo HTML de búsqueda WordPress (`/?s=` → `/search/<q>/`), películas (`/peliculas/…`), series (`/series/…`) y anime (`/animes/…`). Selecciona el episodio por temporada/número (también espejos `-2`) y resuelve sus visores (Vimeos, VOE, VideoApp, …) a HLS/MP4.
5. **PelisForte** (`www2.pelisforte.se`): adaptador opt-in; el sitio ha publicado principalmente descargas comprimidas (`mp4.nu/download.php` → 1fichier/Pixeldrain) sin reproductor online. `ENABLE_PELISFORTE=1` lo activa; `PELISFORTE_BASE_URL` cambia el dominio.
6. **FlixLatam** (`flixlatam.com` / `embed69.org`): búsqueda de películas y series en Latino, Castellano y Subtitulado; prioriza Embed69 (con soporte Anubis PoW + descifrado AES-CBC de `dataLink`) con respaldo a `/vidurl/` y búsqueda HTML DooPlay. En el último sondeo interpretó servidores pero no produjo un stream verificado; Embed69 también respondió 403 de forma intermitente. Queda opt-in tras no verificar un HLS en el último smoke; `ENABLE_FLIXLATAM=1` la activa y `FLIXLATAM_BASE_URL` cambia el dominio.

7. **CineCalidad** (`cinecalidad.org` / `www.cinecalidad.am`): usa la nueva API JSON `/wp-api/v1` de `cinecalidad.org` (películas, series y anime con Vimeos/VideoApp) con respaldo HTML a `www.cinecalidad.am` (`/ver-pelicula/`, `/ver-serie/`). **PelisJuanita** (`pelisjuanita.org`): API pública de catálogo (`/api/rest/v1`) y reproductor `videoapp.mov`/Vimeos. Ambos quedan opt-in: en las muestras live sus reproductores no dieron HLS/MP4 verificado, lo cual no demuestra que fallen todos los títulos ni todas las redes. Se pueden reactivar con `ENABLE_CINECALIDAD=1` / `ENABLE_PELISJUANITA=1`.
8. **LaMovie** (`lamovie.org`): el frontend carga su catálogo por JavaScript y consulta `/wp-api/v1` en su propio dominio. Usa el mismo cliente JSON que Cuevana3 con configuración independiente (`LAMOVIE_BASE_URL` y, opcionalmente, `LAMOVIE_API_URL`), con respaldo HTML si hace falta. No consulta el worker LaMovieBot de SpinFlix. Queda opt-in porque la muestra live no verificó HLS; activar con `ENABLE_LAMOVIE=1`.
9. **VideoApp** (`videoapp.mov`): reproductor directo por ID de TMDB (`/e/movie/{id}` o `/e/tv/{id}/{temporada}/{episodio}`) enviando `Origin` y `Referer` autorizados conforme a `videoapi.la/api`. Fuente independiente de PelisJuanita; devuelve solo HLS/MP4 extraídos. La ruta standalone queda opt-in tras no verificar HLS en la muestra; el extractor `resolveVideoAppPlayer` sigue disponible como dependencia de otros resolvers. `ENABLE_VIDEOAPP=1` activa la ruta y `VIDEOAPP_BASE_URL` cambia el dominio.
10. **AnimeFLV** (`www4.animeflv.net`): adaptador opt-in; el smoke reciente terminó en timeout y no confirmó HLS. `ENABLE_ANIMEFLV=1` lo reactiva y `ANIMEFLV_BASE_URL` permite usar un espejo compatible.
11. **AnimeAV1** (`animeav1.com`): resolución directa de streams SUB y DUB (Latino) desde `embeds` y los enlaces reproducibles de `downloads` en el bloque SvelteKit del episodio exacto `/media/{slug}/{episodio}`, sin catálogo propio. `ENABLE_ANIMEAV1=0` (`ANIMEAV1_BASE_URL`).
12. **Youplex** (`www.youplex.site` / `api.youplex.site`): fuente **4K con audio original (`SUB`)** basada en el proyecto open-source [steveyout/youplex](https://github.com/steveyout/youplex). Resuelve por TMDB ID contra su backend scraper `api.youplex.site/scrape` replicando la ruta del navegador: firma HMAC (`_ts`/`_sig`) y descifrado de la respuesta (`_enc=1`) con el secret público que viaja en el bundle cliente. Solo expone sources 4K (o masters HLS adaptativos que pueden llevar variante 2160p) con subtítulos, etiquetados `SUB`. Queda opt-in: el último sondeo recibió **HTTP 403** del backend desde Actions, por lo que no se verificó ningún HLS. `ENABLE_YOUPLEX=1` lo reactiva; `YOUPLEX_BASE_URL` / `YOUPLEX_API_URL` cambian los dominios y `YOUPLEX_SCRAPER_SECRET` sobreescribe el secret. El sondeo en vivo vive en `scripts/probe-youplex.js`.

13. **VideoAPI** (`videoapi.la`): reproductor público por **TMDB ID** (`/e/movie/{id}`, `/e/tv/{id}/{temporada}/{episodio}`, también `anime`/`novel`/`wwe`) con el mismo contrato de `<iframe>` que VideoApp (su generador público devuelve embeds `videoapp.zip`). El addon pide la página del reproductor con `Referer`/`Origin` de su propio dominio —la API valida ambos— y resuelve el HLS/MP4 inline (JWPlayer/VideoJS, `packed` o base64) o el iframe Vimeos, incluido su formulario POST de reproducción de un solo uso; la URL final sigue requiriendo verificación. No requiere clave propia: sus hosts están en el allowlist compartido. Opt-in tras no obtener HLS verificado en la muestra live; `ENABLE_VIDEOAPI=1` lo activa y `VIDEOAPI_BASE_URL` cambia el dominio.
14. **VidRift** (`vidrift.net` / `embed.vidrift.net`): embed público **sin clave ni registro** por TMDB ID (`/embed/movie/{id}`, `/embed/tv/{id}/{temporada}/{episodio}`). Lee `var embedMeta` de la página (manifiestos `orionStreams` precalentados con sus `rungs` de calidad y los espejos `evion/vexon/bigbang/selfhost`), recurre a `/api/boot/...` cuando la página no trae streams y, si hace falta, al endpoint con token `/api/source/...?token=…&provider=…`. Opt-in hasta obtener una muestra live con HLS verificado; `embed.vidrift.net` puede devolver **403** a clientes de datacenter. Reactivar con `ENABLE_VIDRIFT=1`; `VIDRIFT_BASE_URL` cambia el origen del player.
15. **FlixHQ** (`flixhqz.com`) · *solo streams*: no tiene ruta por TMDB, así que su único punto de entrada es el buscador del sitio (`?s=`), que **el addon no usa para listar catálogo**: únicamente para localizar el reproductor de un título identificado previamente por Nuvio/Cinemeta o TMDB opcional. Flujo interno: `?s=` → ficha `/movie/<slug>-<id>/` o `/tv/<slug>-<id>/` → `/ajax/movie/episodes/<id>` (película) o `/ajax/v2/tv/seasons/<id>` → `/ajax/v2/season/episodes/<season-id>` → `/ajax/v2/episode/servers/<episode-id>` → `/ajax/get_link/<server-id>` (o `/ajax/episode/sources/…`), y el embed se resuelve con los extractores compartidos (VidCloud/UpCloud/MegaCloud/MixDrop/StreamTape…). Los espejos pueden reordenar las rutas `/ajax/*`; queda opt-in hasta confirmar HLS live, con `ENABLE_FLIXHQ=1`.
16. **GanoVideo** (`ganovideo.com`) · *solo streams*: WordPress en español (`/peliculas/<slug>-<año>/`, `/series/<slug>/`) con hojas de *Fuentes de vídeo* que saltan a `/play/...`; el addon busca por `/?s=`, elige la ficha por título/año, resuelve el episodio `temporada N capitulo M` en series y entrega el reproductor a `src/utils/embeds.js`. No tiene ruta por TMDB y Cloudflare puede ser intermitente; queda opt-in hasta confirmar HLS live con `ENABLE_GANOVIDEO=1`.
17. **DramaFun** (`dah.dramafuntv.com`) · *solo streams*: novelas turcas dobladas/subtituladas al español. Índice `/moslslat.php` → ficha `view-serie.php?name=<slug>` → capítulos `watch.php?vid=<id>` ("Serie Capítulo N"), resueltos con los extractores compartidos. Su numeración es por capítulo y no por temporada/episodio de TMDB, así que el mapeo es heurístico (título + traducción entre paréntesis, luego número de capítulo). Opt-in hasta confirmar HLS live; activar con `ENABLE_DRAMAFUN=1`.

> Los proveedores anime (10–11) están adaptados únicamente para resolución de streams directos HLS/MP4 a partir de [animeflv-stremio-addon](https://github.com/Pigamer37/animeflv-stremio-addon), MIT © 2024 Lucas Gómez (KB).

> Los proveedores nuevos comparten `src/utils/embeds.js` (detección de iframes/hosts, filtrado de anuncios y descargas, puntuación de título y resolución de página). Los documentales (CiberDocumentales, DocumentalesOnline) se limitan a tipo `movie` y audio `CAST`.

## Hosts de video soportados

Los extractores convierten embeds de terceros en URLs directas `.m3u8`/`.mp4`/`.mpd` que además deben pasar el **allowlist de hosts** (ver más abajo):

- **VidHide**, **StreamWish**, **VOE** (payload F7 + ALTCHA), **Filemoon/Byse** (AES-GCM), **MixDrop**, **MP4Upload**, **Doodstream**, **Streamtape**, **Paulinito** (JuicyCodes), **Vimeos** (HLS inline o formulario `#playback` POST de un solo uso, limitado al mismo origen).
- **Uqload**, **Vidmoly**, **LuluStream**, **Vidguard**, **Ok.ru** y **YourUpload** (AnimeFLV).
- Extractor genérico para players empaquetados (Dean Edwards / base64 / JuicyCodes), etiquetas `<video>`/`<source>` y páginas "jump" con un nivel de iframe.
- **Subtítulos** `.srt`/`.vtt` extraídos de JWPlayer `tracks`, Playerjs y `<track>` en todos los hosts compatibles (se descartan thumbnails/sprites).

### Identificación interna separada de los proveedores de streams

Este addon no crea filas, pósters ni fichas de Stremio. Requiere un catálogo de **otro addon** instalado en el cliente para que Stremio le envíe IDs IMDb `tt...` o TMDB `tmdb:...` al endpoint `stream`. Acepta `tmdb:movie:<id>` para películas y `tmdb:tv:<id>`/`tmdb:series:<id>` para series; los episodios necesitan `:<temporada>:<episodio>`. Rechaza IDs de otros esquemas o episodios mal formados y responde `{ "streams": [] }`, sin adivinar ni reproducir un título distinto. Si el addon que aporta el catálogo usa IDs propios (p. ej. `kitsu:...`), hace falta definir una equivalencia segura antes de poder prometer compatibilidad. Nuvio y Cinemeta ayudan internamente a encontrar nombres localizados, originales, equivalencias de IDs y títulos de episodios; **no proporcionan vídeo**. Los scrapers de reproducción buscan después URLs finales por ID o por título.

- **Con reproductor por TMDB ID**: **VideoAPI** (`/e/movie/{tmdb}`, `/e/tv/{tmdb}/{s}/{e}`) y **VidRift** (`/embed/movie/{tmdb}`). Opt-in hasta entregar HLS verificado; `ENABLE_VIDEOAPI=1` / `ENABLE_VIDRIFT=1` los activa.
- **Solo por buscador del sitio**: **FlixHQ**, **GanoVideo** y **DramaFun**. Consultan sus buscadores únicamente para localizar un reproductor del título solicitado, nunca para ofrecer catálogos en Stremio. Opt-in hasta que se verifique HLS en vivo; se reactivan con `ENABLE_FLIXHQ=1`, `ENABLE_GANOVIDEO=1` y `ENABLE_DRAMAFUN=1`.

### Allowlist de hosts y formatos entregados

El addon consulta títulos en fuentes públicas internas, pero **solo entrega `hls` (`.m3u8`), `mp4` (`.mp4`) y `dash` (`.mpd`)**. Cada candidato extraído pasa dos filtros antes de verificarse (`src/utils/allowlist.js` y `src/utils/allowlist-media.js`):

1. **Formato**: la extensión final de la ruta debe estar en `m3u8|mp4|mpd|m4v|mov|webm|m4a|aac`. Se descarta todo lo demás (`.mkv`, `.avi`, `.flv`, `.ts`, `.m4s`, imágenes, JSON de `/ajax`, páginas HTML/embed, descargas). En la verificación se rechazan respuestas con `Content-Disposition: attachment` o páginas HTML/JSON disfrazadas de vídeo. HLS/DASH requieren un manifiesto válido y los MP4 requieren un `Content-Type` de medios.
2. **Host**: los orígenes de catálogos/players se documentan en `GET /health` (`mediaAllowlist`). Para los enlaces finales de vídeo, por defecto se aceptan los CDN rotativos de los extractores si pasan el filtro de formato y verificación. Con `STRICT_MEDIA_HOST_ALLOWLIST=1`, tanto el enlace inicial como **cada salto de redirección** y el destino final deben figurar en `MEDIA_HOST_RULES` + `MEDIA_HOST_ALLOWLIST` con el rol **`video`** (un host que solo tenga `catalog`/`player` no basta). Se bloquea el acceso saliente a loopback, IPs privadas y respuestas DNS privadas incluso en modo no estricto.

Hosts incluidos por defecto: `videoapi.la`/`videoapp.zip`/`videoapp.mov` (VideoAPI), `vidrift.net`/`vidrift.in` y sus relays (`milkyway.cymru`, `hscow.com`, `wetki450sit.com`, `hakunaymatata.com`, Orion), `flixhqz.com` (+ espejos `flixhq.to`/`.ru`/`.click`), `ganovideo.com`/`ganoapp.com` y `dah.dramafuntv.com`. La lista efectiva se publica en `GET /health` (`mediaAllowlist`) junto con `mediaFormats`.

Para añadir tu propio CDN o espejo, usa `MEDIA_HOST_ALLOWLIST` (solo suma hosts; nunca quita los oficiales):

```bash
# host:roles separados por comas; los subdominios se aceptan siempre
MEDIA_HOST_ALLOWLIST=cdn.midominio.tv:video,.mirror.midominio.tv:catalog|player
```

Los manifiestos **DASH** se aceptan, pero si el `.mpd` declara una rendición HLS/MP4 (`.m3u8`/`.mp4` en sus `BaseURL`) se entrega esa y el addon la verifica como HLS; si el manifiesto es DASH puro se mantiene el `.mpd` (etiqueta `DASH`) marcado como `dashOnly`, ya que no todos los reproductores de Stremio lo soportan.

### Presupuesto y cachés

`PROVIDER_TIMEOUT_MS` limita **toda** la resolución (metadatos, proveedores, verificación y revalidación). Las búsquedas PoW de Embed69/Anubis/VOE se ejecutan en un worker con cola y tiempo limitados: no bloquean el event loop. Las cachés en memoria (por proceso, no persistentes ni compartidas entre instancias) separan credenciales, idioma, región y orígenes (incluido el origen TMDB legado) mediante huellas SHA-256, sin poner la clave personal en la clave de caché. Los metadatos completos se guardan hasta 6 h; si falta una fuente consultada o falla su petición, los datos parciales expiran en **30 s**. Un stream positivo con metadatos parciales o **sin verificación** (`VERIFY_STREAMS=0`) también caduca en 30 s como máximo. Los enlaces verificados se comprueban **de nuevo en cada acierto** de la caché de streams: se entregan únicamente los que pasen la comprobación, se descartan los fallidos y, si se redujo la lista, se repite la búsqueda en la próxima petición. Una respuesta vacía con metadatos incompletos no se guarda; las respuestas vacías completas duran como máximo 30 s. Los errores reportados por proveedores, timeouts o verificaciones fallidas no se almacenan como resultados negativos. `/stream` responde con `Cache-Control: no-store` para que ningún proxy entregue un enlace firmado ya caducado. Si una fuente de metadatos falla, los proveedores que aceptan el ID directamente aún pueden resolver un stream; un alias ausente no garantiza que los buscadores por título encuentren resultados.

Solo para **pruebas locales**, `ALLOW_PRIVATE_NETWORK=1` permite servidores HTTP en red privada; **no actives esta opción en un despliegue público**, pues deshabilita la protección de salida de red.

## Características principales

- **Solo `stream` en Stremio** (`resources: ["stream"]`, `catalogs: []`): no expone catálogos ni fichas ni siquiera con una clave TMDB existente. Nuvio y Cinemeta solo ayudan internamente con títulos, IDs y episodios; Cinemeta **no garantiza español**.
- **Diseño cinematográfico**: web con lienzo negro, superficies de vidrio esmerilado, azul `#00A8E1` y muestra de calidades y etiquetas de los streams; no muestra filas de plataformas ni estrenos.
- **Configuración por usuario** (`/configure`): idioma y región usados internamente para identificar títulos, límites de resultados y tiempo de espera; genera su URL `/{config}/manifest.json`. Sin cuentas y sin datos guardados en el servidor.
- **Etiquetas limpias y diseñadas**: los streams se muestran sin nombres de proveedores ni hosts. Nombre = punto de calidad + resolución + nivel + formato (`🔵 1080p · FHD · HLS`); detalle = idioma con bandera + peso + título (`🇲🇽 Latino · 💾 ≈ 1.40 GB`). Solo el 4K añade el nombre de su fuente.
- **Directos solo HLS, MP4 y DASH (con allowlist estricta opcional)**: descarta direcciones privadas, páginas HTML/iframe sin resolver, enlaces de Mega, MKV, etc.; en modo estricto exige un host con rol `video`. Verifica que los playlists respondan con `#EXTM3U` (detectando la resolución máxima del master) y los MP4 con `200/206`, rechazando páginas HTML/paywalls disfrazados de vídeo. Fuera del modo estricto, también muestra candidatos de formato y host permitidos cuya verificación no confirmó disponibilidad, etiquetados como **No verificado**; no se deben interpretar como streams garantizados.
- **Sin proxy ni retransmisión**: entrega directamente las URLs finales `.m3u8` / `.mp4` (o `.mpd` si el servidor solo ofrece DASH) a Stremio (con `behaviorHints.proxyHeaders` cuando algún servidor requiere `Referer`/`Origin`), evitando consumo de ancho de banda en Render. Muestra el **tamaño del vídeo** (`videoSize`) cuando el servidor lo informa.
- **Cancelación real por presupuesto**: cada proveedor corre con su propio `AbortSignal`; si agota su tiempo, las peticiones en vuelo se cancelan (sin trabajo "zombie"). La búsqueda de metadatos y la verificación también tienen presupuesto propio.
- **HTTP endurecido**: lecturas en streaming con límite de bytes y timeout desde la cola hasta el cuerpo. Las lecturas idénticas comparten petición solo dentro del mismo presupuesto. Hay límites de concurrencia global y por host, y reintentos con espera progresiva y `Retry-After` acotado.
- **Lista de streams acotada**: máximo configurable por proveedor y total, ordenado por idioma (LAT > DUAL > CAST > SUB) y calidad (4K > 1440p > 1080p > … > CAM), para no inundar Stremio de duplicados.
- **Caché por capas**: metadatos completos (6 h) y streams positivos completos (hasta 30 min; cada acierto se revalida). Los resultados parciales o no verificados se acortan a 30 s; las respuestas vacías por error no se cachean. La caché auxiliar de verificación (5 min; 45 s para enlaces muertos) no se usa para entregar un stream sin una comprobación fresca.
- **Observabilidad**: métricas por proveedor (aciertos/vacíos/errores/timeouts, tiempo medio, último error) en `/health` y panel de estado en la portada; logs de una línea por resolución; apagado elegante en SIGTERM.
- **Búsqueda de títulos en varios idiomas**: los proveedores reciben alias localizados y el título original. Sin clave TMDB, Nuvio aporta el título del idioma/región elegidos y Cinemeta suele añadir el original. Con clave TMDB, se usan las traducciones disponibles (primero el idioma configurado y luego otros idiomas) para buscar en más catálogos; la lista se limita para proteger el tiempo de respuesta. Esto mejora las búsquedas por nombre, pero no soluciona extractores o CDNs caídos. La clave TMDB sigue usándose **solo para metadatos internos**.

## Despliegue en Beamup

[Beamup](https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/deploying/beamup.md) aloja addons Stremio mediante SSH y Git. Fanpelis usa el mismo camino que Magnetar: **buildpack de Node/Herokuish, no Docker**. No hay `Dockerfile` en la raíz: Beamup lo elegiría antes que el buildpack. El proyecto por defecto es **`fanpelis-stremio`** (`beamup.json`), sin `docker` en el nombre; el [servidor de Beamup](https://github.com/Stremio/stremio-beamup/blob/master/swarm-syncer/beamup-sync-swarm) usa nombres con esa palabra para el modo Docker. `Procfile` arranca `node src/server.js` directamente, `CHECKS` comprueba `/health` antes de conmutar tráfico, `app.json` declara `heroku/nodejs` y `.nvmrc` fija Node 22 para GitHub Actions. El proceso escucha en `0.0.0.0` y usa el `PORT` de Beamup; recibe `SIGTERM` sin que `npm` intercepte la señal. `npm start` sigue disponible para uso local. Render también usa Node, no Docker.

El proyecto Docker anterior **`fanpelis-stremio-docker` es distinto**: cambiar el nombre crea otro servicio y otra URL, no renombra ni redirige automáticamente el antiguo. No se borra ni se migra sin confirmación. Si tenías una instalación de Stremio en la URL antigua, conserva esa URL hasta comprobar la nueva y luego reinstala; los secretos de Beamup también pertenecen a cada proyecto y no se copian automáticamente. El origen nuevo esperado es `https://<hash>-fanpelis-stremio.baby-beamup.club`; no se considera publicado hasta que el workflow verifique HTTPS y el manifiesto. `CONFIG_SECRET` es opcional, pero si usas enlaces cifrados anteriores conserva el mismo valor en el nuevo proyecto; `TMDB_API_KEY` no es necesaria.

### GitHub Actions (recomendado)

1. Configura **una sola vez** el secreto `BEAMUP_GH_TOKEN` en **este repositorio**: Settings → Secrets and variables → Actions → New repository secret. Usa un PAT fine-grained de la cuenta dueña con permiso de cuenta **Git SSH keys → Read and write**, o un PAT clásico con `admin:public_key`. El `GITHUB_TOKEN` automático no puede gestionar claves SSH de la cuenta; los secretos de `streamflix-web123` no se comparten con este repositorio. **Nunca pegues el token en el chat ni lo subas al repositorio.**
2. Tras fusionar los cambios en `main`, [Publicar en Beamup](.github/workflows/deploy-beamup.yml) se ejecuta automáticamente en los pushes a `main` que cambian código/configuración; ignora documentación, pruebas, audio y `docker/`. También puedes abrir **Actions → Publicar en Beamup → Run workflow** desde `main`. El input opcional `project_name` sobrescribe `beamup.json`; si lo usas, elige un nombre sin `docker`. `url` es opcional y solo acepta el origen oficial que corresponde al proyecto y al dueño del repositorio. También puedes fijar las variables de Actions `BEAMUP_PROJECT` y `BEAMUP_URL` con las mismas reglas.
3. El workflow instala dependencias de desarrollo, ejecuta el contrato offline y el linter oficial de Stremio, auditoría, pruebas y `scripts/http-smoke.js`; después genera una clave Ed25519 temporal, registra su parte pública, sincroniza Beamup con la clave de control de `beamup-cli@1.3.2` y empuja `HEAD:master` con `--force`. Si Git dice `Everything up-to-date`, el helper crea un commit vacío **solo en el runner** con el mismo árbol probado, sin empujarlo a GitHub ni modificar `main`.
4. La verificación espera a `/health` y `/manifest.json` por HTTPS y luego comprueba el manifiesto, versión, imágenes, `/configure` y ausencia de catálogos/fichas públicos. Solo publica el enlace del manifiesto y del configurador en el resumen si todo pasa y la clave se revoca. Si falla HTTPS tras un push exitoso, intenta obtener las últimas 80 líneas del servicio por SSH antes de revocar la clave. Si cancelas el job antes de la limpieza, revisa GitHub → Settings → SSH and GPG keys por claves `beamup-ci Master-HLS run …` y elimínalas manualmente; una ejecución posterior intenta revocar las de este repositorio con más de 24 horas.

El verificador usa una query nueva para `/health` en cada intento, hasta **18 intentos** con **12 segundos por solicitud** y pausas de 5 a 20 segundos; distingue DNS, TLS, timeouts y respuestas HTTP (`502`, `503`, `504` o redirecciones). No sigue redirecciones ni desactiva TLS. El endpoint de salud usa `Cache-Control: no-store` y `X-Accel-Expires: 0`; el manifiesto público limita la caché del borde a 60 segundos para no quedar congelado dos horas. **Re-run jobs** reutiliza el SHA anterior: para usar cambios nuevos abre **Run workflow** desde `main` o espera al push automático; el workflow también rechaza un SHA que ya no es el último de `main`.

### Si el panel muestra `unknown` o `Failing`

El [panel oficial](https://github.com/Stremio/beamup-panel/blob/main/server/getGeneralUsage.js) calcula `failing` a partir de las réplicas de Docker Swarm: `0/N` o menos réplicas activas que las esperadas. No es un resultado de GitHub Actions ni una prueba de reproducción. La [página de uso del proyecto](https://github.com/Stremio/beamup-panel/blob/main/src/pages/ProjectUsage/ProjectUsage.js) muestra `unknown` cuando su último registro no contiene `status` (por ejemplo, historial vacío); la [portada](https://github.com/Stremio/beamup-panel/blob/main/src/pages/Home/Home.js) cuenta como `Failing` cualquier proyecto cuyo estado no sea exactamente `running`. El panel toma muestras periódicas; no borres el proyecto basándote solo en `unknown`.

1. Abre **See Logs** en el panel (o `beamup logs` con tu propia clave) y busca el arranque de Node, errores del buildpack/puerto, reinicios o `0/1` réplicas. Un push Git exitoso no demuestra que el servicio esté listo.
2. Comprueba `/health` y `/manifest.json` por HTTPS; `/health` debe devolver `ok: true`, `addon: "Fanpelis"` y la versión esperada. El manifiesto anuncia solo `stream`; `/catalog/*` y `/meta/*` devuelven 404 por diseño.
3. Si falla el workflow, abre **Actions → Publicar en Beamup → Run workflow** desde `main`; el flujo obtiene diagnóstico DNS/TLS y logs SSH si falla HTTPS. No se considera publicado hasta que la verificación completa pase.

El [Nginx de Beamup](https://github.com/Stremio/stremio-beamup/blob/master/swarm-syncer/beamup-sync-swarm) usa por defecto el nombre interno del servicio como `Host` y no configura la sobrescritura de `X-Forwarded-For`. El addon reconstruye el dominio HTTPS de Beamup a partir de ese `Host`; deja `TRUST_PROXY_HOPS=0` en Beamup salvo que verifiques cómo se sobrescriben los encabezados. Con `0`, la limitación de peticiones puede agrupar a los usuarios detrás del mismo proxy; activar `1` a ciegas permitiría a un cliente falsificar su IP. Render sí configura un salto de confianza en `render.yaml`. `PUBLIC_URL` sobrescribe la detección para dominios personalizados.

### Alternativa opcional: despliegue desde tu equipo

1. Añade **tu propia clave SSH pública** a [GitHub → Settings → SSH and GPG keys](https://github.com/settings/keys). Instala `beamup-cli` según la [guía oficial](https://github.com/Stremio/stremio-beamup-cli). No es necesario compartir claves con este agente.
2. Desde un clon con los cambios **confirmados** de este proyecto:

   ```bash
   npm install -g beamup-cli
   beamup config a.baby-beamup.club TU_USUARIO_GITHUB
   beamup deploy   # usa fanpelis-stremio de beamup.json
   ```

   Beamup usa el remoto `HEAD:master`, no `main` de GitHub. Si no quieres que el CLI actualice `lastCommit` en `beamup.json`, no confirmes ese cambio generado localmente; el workflow de Actions no necesita escribirlo. El CLI puede imprimir una URL incluso si el push falla: comprueba siempre la respuesta real.
3. Verifica el origen público oficial, **sin** añadir `/manifest.json` al argumento:

   ```bash
   npm run check:beamup
   node scripts/check-beamup.js 'https://<hash>-fanpelis-stremio.baby-beamup.club'
   ```

   Solo si salud, manifiesto, imágenes y configuración responden por HTTPS y corresponden a esta versión, el verificador imprime el enlace público de Stremio. Si falla, revisa `beamup logs` y, desde tu red, `curl -v --max-time 15 'https://<hash>-fanpelis-stremio.baby-beamup.club/health'`. El checker acepta únicamente orígenes oficiales `*.baby-beamup.club`; si usas un dominio propio, verifica ese dominio por separado.

### Docker opcional local (no usado por Beamup)

```bash
docker build -f docker/Dockerfile -t fanpelis .
docker run --rm -p 7000:7000 fanpelis
```

El archivo se conserva fuera de la raíz para que Dokku use el buildpack. No lo muevas a la raíz si quieres mantener el mismo despliegue que Magnetar.

## Alternativa: despliegue en Render.com

> **Límites de resultados:** por defecto se consultan Pelis182 y AnimeAV1, los dos proveedores que entregaron HLS verificado en las muestras live. Los otros 16 resolvers permanecen opt-in mediante `ENABLE_<PROVEEDOR>=1` para revalidación; su falta de activación no significa que se hayan borrado sus implementaciones. La respuesta se limita a 15 streams en total y 5 por proveedor.

### Opción A: Blueprint (`render.yaml`)
1. Sube este repositorio a GitHub.
2. En **Render Dashboard** → **New +** → **Blueprint** → selecciona tu repositorio.
3. Render detectará `render.yaml`. **No solicita `TMDB_API_KEY` ni `CONFIG_SECRET`**: Nuvio/Cinemeta identifican títulos sin ellos. Si mantienes enlaces cifrados existentes, conserva el mismo `CONFIG_SECRET` en Environment.
4. Al terminar el build, comprueba `/health`, `/manifest.json` y que `/catalog/movie/mh-netflix.json` y `/meta/movie/tt0816692.json` respondan 404 antes de instalar `https://<tu-servicio>.onrender.com/manifest.json` en Stremio. Esto no certifica los streams de proveedores externos.

### Opción B: Web Service manual en Render
- **Runtime:** `Node`
- **Build Command:** `npm ci --omit=dev`
- **Start Command:** `node src/server.js` (directo para recibir `SIGTERM`; `npm start` sigue disponible localmente)
- **Health Check Path:** `/health`
- **Variables de entorno:** ninguna clave obligatoria; `TMDB_API_KEY` y `CONFIG_SECRET` solo si optas por TMDB y enlaces personales cifrados.

### Si el logo o el fondo no aparecen

Abre el `manifest.json` de tu instalación y prueba las URLs de `logo` y `background` directamente en el navegador: ambas deben devolver una imagen sin iniciar sesión. Si apuntan a `localhost`, a un dominio interno o a HTTP en un despliegue público, configura `PUBLIC_URL=https://tu-servicio.onrender.com` (o tu dominio HTTPS) y vuelve a desplegar. Si usas el Docker opcional, reconstruye la imagen para incluir `public/`. Si tu cliente aún muestra datos antiguos, actualiza o reinstala el addon con el mismo enlace.

## Instalación en Stremio

1. Abre `https://<tu-dominio-publico>/configure` en tu navegador (Beamup o Render).
2. Elige idioma y región para identificar títulos internamente, app de reproducción, tiempo de espera y límites de streams. **No introduzcas una clave TMDB**: el configurador no la pide ni ofrece catálogos.
3. Pulsa **Instalar en Stremio** con tu URL personal, o cópiala y pégala en **Stremio → Addons → Install**.
4. ¿Quieres la configuración por defecto del servidor? Instala `https://<tu-dominio-publico>/manifest.json` **después de comprobar** `/health` y el manifiesto. Una URL calculada de Beamup no demuestra que el addon se haya desplegado.

## Endpoints

| Ruta | Descripción |
| :--- | :--- |
| `GET /` | Consola web de instalación, estado de los scrapers y pruebas |
| `GET /manifest.json` | Manifiesto Stremio: solo `stream` para películas y series; `catalogs: []` |
| `GET /configure` | Configurador: idioma y región para búsqueda interna, app, tiempo y límites; genera tu URL |
| `GET /{config}/manifest.json` | Manifiesto personal; sigue anunciando solo `stream` |
| `GET /stream/movie/{id}.json` | Streams HLS/MP4/DASH para película (`tt...` o `tmdb:...`) |
| `GET /stream/series/{id}:{s}:{e}.json` | Streams HLS/MP4/DASH para episodio (`tt...:1:1` o `tmdb:...:1:1`) |
| `GET /{config}/stream/{type}/{id}.json` | Los mismos streams con preferencias personales; admite URLs anteriores |
| `GET /catalog/*`, `GET /meta/*` | **404**, también bajo `/{config}/`; no hay catálogos ni fichas públicas |
| `POST /config-link` | Compatibilidad con enlaces cifrados antiguos con TMDB personal; requiere `CONFIG_SECRET` si hay clave, no se usa desde el configurador actual. Acepta JSON y `text/plain` con JSON para evitar preflight en proxies que interceptan `OPTIONS` |
| `GET /debug/{type}/{id}.json` | Diagnóstico administrativo: exige `DEBUG_TOKEN` por cabecera `X-Debug-Token`; sin token devuelve 404. `?nocache=1` solo tras autenticarse |
| `GET /health` | Healthcheck, `streamOnly`, `internalMetadataSources`, límites, métricas por proveedor y HTTP; **no** certifica disponibilidad de vídeo |

## Resolución interna sin clave TMDB

El addon **no publica** recursos `catalog` ni `meta`, independientemente de `TMDB_API_KEY`, `ENABLE_CATALOGS` heredado o de una URL personal anterior. Para explorar contenido, utiliza un catálogo de Stremio instalado por separado. Al pedir un stream con ID IMDb o TMDB, el servidor consulta internamente los metadatos públicos de [Nuvio](https://catalog.nuvio.tv/manifest.json) y [Cinemeta](https://v3-cinemeta.strem.io/manifest.json) para asociar «Interestelar»/«Interstellar», equivalencias de IDs y el nombre del episodio solicitado. El idioma/región se envía a Nuvio mediante un segmento JSON codificado en la ruta (`es-MX`/`US` por defecto); Cinemeta puede responder en inglés. La traducción no está garantizada para todos los títulos.

Los proveedores de vídeo usan esos alias/IDs para buscar enlaces independientes. **Nuvio y Cinemeta no suministran vídeo**: recibir una ficha o un HTTP 200 no demuestra que exista un HLS/MP4 reproducible. Una clave `TMDB_API_KEY` de despliegues anteriores, si existe, se usa solo para completar títulos y equivalencias internas. No hace falta añadirla, y nunca crea filas, fichas o nuevas rutas públicas.

> Histórico: el sondeo anterior a esta integración (15-12-2026) resolvió solo el inglés «Interstellar» mediante Cinemeta y entregó **0 streams**. Las pruebas con servidores locales muestran el alias «Interestelar» y un HLS simulado/verificado; el [sondeo externo de esta revisión](https://github.com/noe359866-code/Master-HLS/actions/runs/49685214574) resolvió el título localizado sin clave y entregó **1 enlace verificado para esa muestra**. No garantiza todos los títulos/redes ni un despliegue en Beamup: todavía no hay URL Beamup verificada.

## Configuración por usuario (`/configure`)

Abre `https://tu-dominio/configure` y elige:

- **Idioma** (`es-MX` por defecto) y **región** (`US` por defecto) para los títulos y equivalencias consultados internamente en Nuvio.
- **Resultados**: máximo total y por proveedor, dentro de los límites del servidor.
- **App y tiempo de espera**: Stremio (18 s), Nuvio (12 s), Wuplay (10 s) u Otras apps (15 s). Puedes ajustar el tiempo sin superar `PROVIDER_TIMEOUT_MS`; viaja en la URL como `app` y `timeout`.

El configurador genera `https://tu-dominio/{config}/manifest.json` sin credenciales personales. Las URLs antiguas en base64 o cifradas siguen funcionando para **streams**, respetando idioma, región, límites y clave TMDB anterior si existe; `types` y `cats` antiguos se ignoran y **no** reactivan catálogos/fichas. La página nunca vuelve a mostrar una clave al reabrir `/{config}/configure`. Si posees una URL antigua en base64 con clave TMDB, recuerda que esa clave es legible para cualquiera que tenga el enlace: rótala si lo compartiste. Para preservar URLs cifradas previas, conserva su `CONFIG_SECRET` estable (mínimo 32 caracteres); sin él, esas URLs dejan de abrir. El endpoint `POST /config-link` sigue disponible para compatibilidad con clientes anteriores, pero el configurador no pide claves nuevas. Las antiguas opciones de P2P también se ignoran.

## Configuración (variables de entorno)

| Variable | Por defecto | Descripción |
| :--- | :--- | :--- |
| `PUBLIC_URL` | — | URL HTTPS pública; sobrescribe el origen autodetectado para el manifiesto y sus imágenes |
| `CONFIG_SECRET` | — | Solo para conservar enlaces personales cifrados anteriores o crear otros por `POST /config-link`; estable entre despliegues. No requerido por el instalador actual |
| `DEBUG_TOKEN` | — | Token administrativo. Sin token `/debug` permanece deshabilitado (404); enviarlo solo en cabecera `X-Debug-Token`, nunca en la URL |
| `REQUESTS_PER_MINUTE` | `60` | Límite de resoluciones de streams/debug por cliente y minuto |
| `MAX_ACTIVE_RESOLUTIONS` | `8` | Número máximo de resoluciones simultáneas en el proceso |
| `TRUST_PROXY_HOPS` | `0` | Saltos de proxy **de confianza** para IP, host y protocolo; Render fija `1`. Beamup se reconoce por su `Host` interno y mantiene `0` salvo que verifiques cómo se sobrescriben los encabezados |
| `ALLOW_PRIVATE_NETWORK` | `0` | Solo entorno local; `1` permite salidas a loopback/IPs privadas y NO debe usarse en un servidor público |
| `TMDB_API_KEY` | — | Opcional/legado: solo metadatos internos para streams; no publica filas ni fichas |
| `METADATA_LANGUAGE` | `es-MX` | Idioma de títulos internos solicitado a Nuvio; `CATALOG_LANGUAGE` antiguo sirve de respaldo |
| `METADATA_REGION` | `US` | Región de títulos internos en Nuvio; `CATALOG_REGION` antiguo sirve de respaldo |
| `NUVIO_BASE_URL` | `https://catalog.nuvio.tv` | Origen público de Nuvio; cambiar solo por el administrador |
| `CINEMETA_BASE_URL` | `https://v3-cinemeta.strem.io` | Respaldo interno de títulos/IDs IMDb; cambiar solo por el administrador |
| `TMDB_API_BASE` | `https://api.themoviedb.org/3` | Base TMDB solo si utilizas clave personal/proxy propio |
| `VERIFY_STREAMS` | `1` | Verificar que cada URL responde antes de entregarla; `STRICT_MEDIA_HOST_ALLOWLIST=1` fuerza la verificación aunque aquí figure `0` |
| `VERIFY_TIMEOUT_MS` | `5500` | Timeout por URL durante la verificación |
| `PROVIDER_TIMEOUT_MS` | `18000` | Presupuesto máximo de **toda** la respuesta (Nuvio/Cinemeta o TMDB + proveedores + verificación + caché); `/configure` puede acortarlo |
| `PER_PROVIDER_TIMEOUT_MS` | `7000` | Límite individual de tiempo para cada proveedor; nunca puede superar el presupuesto global |
| `STREAM_CACHE_TTL_MS` | `1800000` | TTL máximo de streams positivos completos y verificados; resultados parciales, no verificados y vacíos válidos duran como máximo 30 s, y los enlaces verificados se revalidan antes de entregarse |
| `MAX_STREAMS` | `15` | Máximo de streams entregados a Stremio |
| `MAX_STREAMS_PER_PROVIDER` | `5` | Máximo de streams por proveedor |
| `HTTP_GLOBAL_CONCURRENCY` | `32` | Peticiones HTTP simultáneas globales |
| `HTTP_HOST_CONCURRENCY` | `6` | Peticiones HTTP simultáneas por host |
| `LOG_REQUESTS` | `1` | Log de una línea por cada resolución |
| `ENABLE_*` | `1` | Activa/desactiva cada proveedor (`ENABLE_CUEVANA3`, `ENABLE_FANPELIS`, `ENABLE_PELISFORTE`, `ENABLE_CINECALIDAD`, `ENABLE_PELISJUANITA`, `ENABLE_LAMOVIE`, …) |
| `*_BASE_URL` / `*_API_URL` | dominios oficiales | Sobrescribe el dominio de cada proveedor si cambia (`FANPELIS_BASE_URL`, `PELISFORTE_BASE_URL`, `CINECALIDAD_BASE_URL`, `LAMOVIE_BASE_URL`, …) |

## Desarrollo local y pruebas

```bash
npm ci
cp .env.example .env
# Puedes dejar TMDB_API_KEY y CONFIG_SECRET sin definir
node --env-file=.env src/server.js   # npm start usa las variables exportadas por tu entorno
```

Ejecutar las pruebas unitarias y de integración (sin red externa):

```bash
npm test
npm run check:beamup   # contrato de buildpack y linter oficial, sin red
npm run smoke:http     # arranque real en un puerto local y SIGTERM
```

Las pruebas usan HTML, JSON y servidores HTTP locales para comprobar extractores, presupuestos, límites de acceso, cachés de metadatos internos, rutas públicas ausentes y verificación HLS/MP4/DASH. **No comprueban la disponibilidad actual de los proveedores externos**; los probes en vivo son independientes y pueden fallar por bloqueo WAF/403. Para revisar tu instalación, consulta `/health` o usa `/debug` con el token administrativo y compara resultados, errores y tiempos de espera tras probar un título conocido.

### GitHub Actions

- **CI** ejecuta `npm ci`, `npm audit --audit-level=moderate`, `npm test`, el contrato Beamup y el smoke HTTP en Node 22 y 24; también prueba el Docker opcional en Node 22. El proyecto requiere Node ≥20.19: `css-what@^8.1.0` se fuerza en la cadena `cheerio-select`/`css-select` para corregir avisos moderados mientras esa cadena se actualiza; la prueba de selectores y la suite de scrapers detectan incompatibilidades. No necesita claves ni proveedores externos.
- **Proveedores en vivo** comprueba las seis fuentes habilitadas (película/episodio; AnimeAV1 usa *Dan Da Dan S1E2*), más CineCalidad, PelisJuanita, LaMovie, VideoApp y VideoAPI con *Interstellar*, *Inception* y *Breaking Bad S1E1*. Incluye FlixLatam en ambos grupos. Mide búsqueda/ficha/player y **verifica hasta tres URLs de CDN por muestra**, inspecciona la estructura de VideoApp/VideoAPI/Embed69 sin imprimir URLs firmadas y ensaya una resolución completa de IMDb *Interstellar* sin clave TMDB (Nuvio configurado y Cinemeta → proveedores concurrentes → verificación → streams). Fallará si una fuente exigida no entrega vídeo en esas muestras: no confundir una respuesta HTTP 200 del catálogo con un stream funcional. Arranca con cambios en el workflow, script o proveedor; el disparo manual requiere permisos de GitHub Actions. **CI** local no reemplaza esta prueba y un fallo desde el runner no demuestra que toda red o título fallen.

**Resultado desde GitHub Actions, 15-12-2026:** [sondeo de fuentes, reproductores y ruta completa](https://github.com/noe359866-code/Master-HLS/actions/runs/49671538001). En las muestras del conjunto por defecto, **Pelis182** verificó 1/1 stream para *Interstellar* **cuando recibió también `Interestelar`** (no para *Breaking Bad S1E1*) y **AnimeAV1** verificó 2/7 candidatos para *Dan Da Dan S1E2*. **SpinFlix, Cuevana3 y FanPelis** devolvieron JSON 200 con búsqueda y reproductores/embeds, pero **0 candidatos finales**; eso localiza el problema después del catálogo, no prueba por sí solo si el extractor o el host de vídeo cambió. **FlixLatam** obtuvo HTML 200 de Embed69 e interpretó nueve servidores, pero las subpáginas le dieron «Loading»/«Redirecting» sin vídeo directo; en otra ejecución Embed69 respondió 403 (restricción intermitente). **CineCalidad, PelisJuanita, LaMovie, VideoApp y VideoAPI** no verificaron ninguno de los títulos probados; VideoApp y VideoAPI alcanzaron HTML 200 cuyo iframe `vimeos.net` también respondió 200 con «Loading video» pero sin HLS/MP4 estático. Además, la **resolución completa sin clave TMDB entregó 0 streams antes de integrar Nuvio**: Cinemeta dio solo un título inglés y Pelis182 tampoco encontró candidatos al recibir exactamente esos metadatos; los seis resolutores terminaron sin timeout. Son resultados históricos acotados a **ese runner, esos títulos y la configuración anterior**, no una verificación del despliegue Render ni de todos los reproductores. La nueva comprobación con Nuvio figura a continuación; estos resultados históricos no certifican disponibilidad externa actual.

**Sondeo anterior (v0.13.0):** [CI Node 22/24 correcto para esa revisión](https://github.com/noe359866-code/Master-HLS/actions/runs/49685223703). En el [sondeo externo del PR de esa versión](https://github.com/noe359866-code/Master-HLS/actions/runs/49685214574), la ruta completa sin clave personal TMDB informó `titulo=español`, dos alias, seis candidatos, **uno verificado y entregado** para IMDb *Interstellar*; Pelis182 encontró el enlace. **El job general falló**, porque SpinFlix, Cuevana3, FanPelis y FlixLatam no verificaron sus muestras (otros proveedores optativos tampoco). Es un resultado acotado al runner y a ese título, no demuestra que esos reproductores funcionen en todas las redes ni que Beamup ya esté desplegado.
