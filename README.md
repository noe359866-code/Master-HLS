# Fanpelis — Addon de Stremio

Addon de Stremio para películas, series y anime: **catálogos y fichas sin clave personal TMDB mediante [Nuvio](https://catalog.nuvio.tv/manifest.json), con [Cinemeta](https://v3-cinemeta.strem.io/manifest.json) de respaldo**, y búsqueda de streams directos HLS (`.m3u8`), MP4 (`.mp4`) y DASH (`.mpd`) en proveedores independientes. Configuración por usuario y diseño **Apple TV+ × Prime Video**, preparado para Beamup o Render.com. Ver un título en un catálogo **no garantiza** que sus streams existan o se reproduzcan en tu red.

## Marca

- **Nombre:** Fanpelis · **ID de Stremio:** `com.fanpelis.stremio`.
- **Logo:** `public/logo-small.png` (256 px, manifiesto de Stremio, navegación y favicon) y `public/logo.png` (original de alta resolución). Play azul Prime sobre negro, estilo Apple TV+.
- **Fondo:** `public/hero.jpg`, hero cinematográfico negro/navy con destellos azul Prime (`#00A8E1`).
- Los archivos se sirven en `/assets/*`. El manifiesto expone URLs absolutas y versionadas en `logo` y `background`. El cliente de Stremio decide en qué pantallas muestra el fondo.

## Proveedores integrados

> **Conjunto por defecto curado por carga, no por disponibilidad garantizada.** Para no saturar el plan gratis de Render, quedan habilitados **Pelis182, SpinFlix, Cuevana3, FanPelis, FlixLatam y AnimeAV1**. En el [sondeo real del 15-12-2026 tras corregir contratos](https://github.com/noe359866-code/Master-HLS/actions/runs/49676649962), solo Pelis182 y AnimeAV1 entregaron streams verificados para las muestras elegidas; FanPelis, SpinFlix y Cuevana3 hallaron candidatos que **no pasaron la verificación**. Los otros cuatro siguen habilitados, pero no se debe afirmar que funcionen hoy. Se detallan las pruebas y límites en la [auditoría cruzada de contratos](docs/auditoria-contratos-proveedores-2026-12-15.md). El resto sigue disponible con `ENABLE_*=1` (ver `.env.example`).

1. **Pelis182** (`pelis182.net`): búsqueda por título/año/temporada (incluyendo series multitemporada y fichas `- Todas las Temporadas`) y extracción de `paulinito.com` / `ok.ru` (JWPlayer + `JuicyCodes`) con subtítulos `.srt`/`.vtt`.
2. **SpinFlix** (`spinoff.link/pelis/#/`): búsqueda, verificación por IMDb/TMDB y resolución HLS (`.m3u8` + subtítulos `.vtt`) vía LaMovieBot (`/streamurl?embed_url=…`, respaldo `url=…`) y Vimeos.
3. **Cuevana3** (`cuevanas3.pro`): búsqueda en API `/wp-api/v1` (por título localizado y `original_title`), paginación de episodios, resolución de `player.php` inline o con saltos intermedios y extracción de visores HLS/MP4.
4. **FanPelis** (`fanpelis.to`): API `/api/rest/search` → `/episodes?post_id=…` → `/player?post_id=…` con respaldo HTML de búsqueda WordPress (`/?s=` → `/search/<q>/`), películas (`/peliculas/…`), series (`/series/…`) y anime (`/animes/…`). Selecciona el episodio por temporada/número (también espejos `-2`) y resuelve sus visores (Vimeos, VOE, VideoApp, …) a HLS/MP4.
5. **PelisForte** (`www2.pelisforte.se`): adaptador conservado pero **desactivado por defecto** (`ENABLE_PELISFORTE=1` o `PELISFORTE_BASE_URL` para activarlo), ya que actualmente el sitio publica solo descargas comprimidas (`mp4.nu/download.php` → 1fichier/Pixeldrain) sin reproductor online.
6. **FlixLatam** (`flixlatam.com` / `embed69.org`): búsqueda de películas y series en Latino, Castellano y Subtitulado; prioriza Embed69 (con soporte Anubis PoW + descifrado AES-CBC de `dataLink`) con respaldo a `/vidurl/` y búsqueda HTML DooPlay. En el último sondeo interpretó servidores pero no produjo un stream verificado; Embed69 también respondió 403 de forma intermitente. `ENABLE_FLIXLATAM=0` la desactiva; `FLIXLATAM_BASE_URL` cambia el dominio.

7. **CineCalidad** (`cinecalidad.org` / `www.cinecalidad.am`): usa la nueva API JSON `/wp-api/v1` de `cinecalidad.org` (películas, series y anime con Vimeos/VideoApp) con respaldo HTML a `www.cinecalidad.am` (`/ver-pelicula/`, `/ver-serie/`). **PelisJuanita** (`pelisjuanita.org`): API pública de catálogo (`/api/rest/v1`) y reproductor `videoapp.mov`/Vimeos. **Desactivados por defecto**: las búsquedas y fichas responden, pero en las muestras del último sondeo no salió ningún HLS/MP4 verificado de sus reproductores. Esto no demuestra que fallen todos los títulos ni todas las redes; se reactivan con `ENABLE_CINECALIDAD=1` / `ENABLE_PELISJUANITA=1`.
8. **LaMovie** (`lamovie.org`): el frontend carga su catálogo por JavaScript y consulta `/wp-api/v1` en su propio dominio. Usa el mismo cliente JSON que Cuevana3 con configuración independiente (`LAMOVIE_BASE_URL` y, opcionalmente, `LAMOVIE_API_URL`), con respaldo HTML si hace falta. No consulta el worker LaMovieBot de SpinFlix. **Desactivado por defecto** (`ENABLE_LAMOVIE=1`).
9. **VideoApp** (`videoapp.mov`): reproductor directo por ID de TMDB (`/e/movie/{id}` o `/e/tv/{id}/{temporada}/{episodio}`) enviando `Origin` y `Referer` autorizados conforme a `videoapi.la/api`. Fuente independiente de PelisJuanita; devuelve solo HLS/MP4 extraídos. `ENABLE_VIDEOAPP=0` la desactiva; `VIDEOAPP_BASE_URL` permite cambiar el dominio. **Desactivado por defecto** (`ENABLE_VIDEOAPP=1`).
10. **AnimeFLV** (`www4.animeflv.net`): adaptador conservado pero **desactivado por defecto** tras el cierre del sitio original en 2026 (`ENABLE_ANIMEFLV=1` o `ANIMEFLV_BASE_URL` lo reactivan para espejos compatibles).
11. **AnimeAV1** (`animeav1.com`): resolución directa de streams SUB y DUB (Latino) desde `embeds` y los enlaces reproducibles de `downloads` en el bloque SvelteKit del episodio exacto `/media/{slug}/{episodio}`, sin catálogo propio. `ENABLE_ANIMEAV1=0` (`ANIMEAV1_BASE_URL`).
12. **Youplex** (`www.youplex.site` / `api.youplex.site`): fuente **4K con audio original (`SUB`)** basada en el proyecto open-source [steveyout/youplex](https://github.com/steveyout/youplex). Resuelve por TMDB ID contra su backend scraper `api.youplex.site/scrape` replicando la ruta del navegador: firma HMAC (`_ts`/`_sig`) y descifrado de la respuesta (`_enc=1`) con el secret público que viaja en el bundle cliente. Solo expone sources 4K (o masters HLS adaptativos que pueden llevar variante 2160p) con subtítulos, etiquetados `SUB`. **Deshabilitada por defecto**: el backend `api.youplex.site` está tras un WAF que devuelve **403 a clientes datacenter/no-navegador** incluso con firma válida y headers de navegador (confirmado con el workflow «Youplex en vivo» desde un runner de GitHub Actions); solo resuelve desde un egress residencial/navegador. Reactivable con `ENABLE_YOUPLEX=1` si se enruta por un proxy residencial/HTTPS; `YOUPLEX_BASE_URL` / `YOUPLEX_API_URL` cambian los dominios y `YOUPLEX_SCRAPER_SECRET` sobreescribe el secret. El sondeo en vivo vive en `scripts/probe-youplex.js`.

13. **VideoAPI** (`videoapi.la`): reproductor público por **TMDB ID** (`/e/movie/{id}`, `/e/tv/{id}/{temporada}/{episodio}`, también `anime`/`novel`/`wwe`) con el mismo contrato de `<iframe>` que VideoApp (su generador público devuelve embeds `videoapp.zip`). El addon pide la página del reproductor con `Referer`/`Origin` de su propio dominio —la API valida ambos— y resuelve el HLS/MP4 inline (JWPlayer/VideoJS, `packed` o base64) o el iframe Vimeos, incluido su formulario POST de reproducción de un solo uso; la URL final sigue requiriendo verificación. No requiere clave propia: sus hosts están en el allowlist compartido. **Desactivado por defecto** (`ENABLE_VIDEOAPI=1`); `VIDEOAPI_BASE_URL` cambia el dominio.
14. **VidRift** (`vidrift.net` / `embed.vidrift.net`): embed público **sin clave ni registro** por TMDB ID (`/embed/movie/{id}`, `/embed/tv/{id}/{temporada}/{episodio}`). Lee `var embedMeta` de la página (manifiestos `orionStreams` precalentados con sus `rungs` de calidad y los espejos `evion/vexon/bigbang/selfhost`), recurre a `/api/boot/...` cuando la página no trae streams y, si hace falta, al endpoint con token `/api/source/...?token=…&provider=…`. **Deshabilitada por defecto**: `embed.vidrift.net` devuelve **403** a clientes de datacenter (confirmado por el probe en vivo). Reactivable con `ENABLE_VIDRIFT=1`; `VIDRIFT_BASE_URL` cambia el origen del player.
15. **FlixHQ** (`flixhqz.com`) · *solo streams, desactivado por defecto*: no tiene ruta por TMDB, así que su único punto de entrada es el buscador del sitio (`?s=`), que **el addon no usa para listar catálogo**: únicamente para localizar el reproductor de un título identificado previamente por Nuvio/Cinemeta o TMDB opcional. Flujo interno: `?s=` → ficha `/movie/<slug>-<id>/` o `/tv/<slug>-<id>/` → `/ajax/movie/episodes/<id>` (película) o `/ajax/v2/tv/seasons/<id>` → `/ajax/v2/season/episodes/<season-id>` → `/ajax/v2/episode/servers/<episode-id>` → `/ajax/get_link/<server-id>` (o `/ajax/episode/sources/…`), y el embed se resuelve con los extractores compartidos (VidCloud/UpCloud/MegaCloud/MixDrop/StreamTape…). Los espejos reordenan las rutas `/ajax/*`, así que **está desactivado por defecto** y solo se activa con `ENABLE_FLIXHQ=1` (un `FLIXHQ_BASE_URL` ya no lo enciende).
16. **GanoVideo** (`ganovideo.com`) · *solo streams, desactivado por defecto*: WordPress en español (`/peliculas/<slug>-<año>/`, `/series/<slug>/`) con hojas de *Fuentes de vídeo* que saltan a `/play/...`; el addon busca por `/?s=`, elige la ficha por título/año, resuelve el episodio `temporada N capitulo M` en series y entrega el reproductor a `src/utils/embeds.js`. **Desactivado por defecto** (sin ruta por TMDB y Cloudflare intermitente): solo `ENABLE_GANOVIDEO=1` lo activa.
17. **DramaFun** (`dah.dramafuntv.com`) · *solo streams, desactivado por defecto*: novelas turcas dobladas/subtituladas al español. Índice `/moslslat.php` → ficha `view-serie.php?name=<slug>` → capítulos `watch.php?vid=<id>` ("Serie Capítulo N"), resueltos con los extractores compartidos. Su numeración es por capítulo y no por temporada/episodio de TMDB, así que el mapeo es heurístico (título + traducción entre paréntesis, luego número de capítulo) y el proveedor **está desactivado por defecto**: solo `ENABLE_DRAMAFUN=1`.

> Los proveedores anime (10–11) están adaptados únicamente para resolución de streams directos HLS/MP4 a partir de [animeflv-stremio-addon](https://github.com/Pigamer37/animeflv-stremio-addon), MIT © 2024 Lucas Gómez (KB).

> Los proveedores nuevos comparten `src/utils/embeds.js` (detección de iframes/hosts, filtrado de anuncios y descargas, puntuación de título y resolución de página). Los documentales (CiberDocumentales, DocumentalesOnline) se limitan a tipo `movie` y audio `CAST`.

## Hosts de video soportados

Los extractores convierten embeds de terceros en URLs directas `.m3u8`/`.mp4`/`.mpd` que además deben pasar el **allowlist de hosts** (ver más abajo):

- **VidHide**, **StreamWish**, **VOE** (payload F7 + ALTCHA), **Filemoon/Byse** (AES-GCM), **MixDrop**, **MP4Upload**, **Doodstream**, **Streamtape**, **Paulinito** (JuicyCodes), **Vimeos** (HLS inline o formulario `#playback` POST de un solo uso, limitado al mismo origen).
- **Uqload**, **Vidmoly**, **LuluStream**, **Vidguard**, **Ok.ru** y **YourUpload** (AnimeFLV).
- Extractor genérico para players empaquetados (Dean Edwards / base64 / JuicyCodes), etiquetas `<video>`/`<source>` y páginas "jump" con un nivel de iframe.
- **Subtítulos** `.srt`/`.vtt` extraídos de JWPlayer `tracks`, Playerjs y `<track>` en todos los hosts compatibles (se descartan thumbnails/sprites).

### Fuentes de catálogo separadas de los proveedores de streams

Este addon **no publica como catálogo las webs de los proveedores de reproducción**. Las filas `mh-estrenos`, `mh-netflix`, `mh-buscar`, etc., salen de Nuvio sin clave o, opcionalmente, de TMDB; Cinemeta respalda búsqueda y fichas IMDb. Los scrapers de vídeo no aportan filas ni pósters: reciben metadatos/IDs y buscan las URLs finales de streams por separado.

Por eso los cinco proveedores nuevos se dividen en dos grupos:

- **Con reproductor por TMDB ID (optativos, apagados por defecto)**: **VideoAPI** (`/e/movie/{tmdb}`, `/e/tv/{tmdb}/{s}/{e}`) y **VidRift** (`/embed/movie/{tmdb}`). No tocan ningún buscador; se activan con `ENABLE_VIDEOAPI=1` / `ENABLE_VIDRIFT=1` si funcionan desde tu red.
- **Solo por buscador del sitio (apagados por defecto)**: **FlixHQ**, **GanoVideo** y **DramaFun**. No exponen ruta por TMDB, así que su catálogo sería la única forma de encontrarlos; quedan en el registro pero **`ENABLE_FLIXHQ`/`ENABLE_GANOVIDEO`/`ENABLE_DRAMAFUN` empiezan en 0** y un `*_BASE_URL` ya no los activa (solo cambia el dominio de un proveedor ya encendido).

### Allowlist de hosts y formatos entregados

El addon consulta las fuentes públicas de catálogo, pero **solo entrega `hls` (`.m3u8`), `mp4` (`.mp4`) y `dash` (`.mpd`)**. Cada candidato extraído pasa dos filtros antes de verificarse (`src/utils/allowlist.js` y `src/utils/allowlist-media.js`):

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

`PROVIDER_TIMEOUT_MS` limita **toda** la resolución (metadatos, proveedores, verificación y revalidación). Las búsquedas PoW de Embed69/Anubis/VOE se ejecutan en un worker con cola y tiempo limitados: no bloquean el event loop. Las cachés TMDB, catálogo y streams separan credenciales y orígenes mediante huellas SHA-256, sin poner la clave personal en la clave de caché. Un resultado de verificación caducado se comprueba de nuevo en cada acierto de la caché de streams; si el enlace ya no funciona, se descarta y se vuelve a buscar. Los resultados incompletos por timeout o verificación fallida no se guardan como negativos prolongados. `/stream` responde con `Cache-Control: no-store` para que ningún proxy entregue un enlace firmado ya caducado.

Solo para **pruebas locales**, `ALLOW_PRIVATE_NETWORK=1` permite servidores HTTP en red privada; **no actives esta opción en un despliegue público**, pues deshabilita la protección de salida de red.

## Características principales

- **Catálogos sin clave personal TMDB** (`resources: ["stream", "catalog", "meta"]`): 18 filas de Nuvio para películas y series con IMDb `tt...`, novedades, tendencias, populares, búsqueda, Netflix, Disney+, Prime Video, acción y drama. Nuvio también aporta fichas y episodios localizados si existen; Cinemeta respalda búsqueda y fichas IMDb, aunque **no garantiza español**. Opcionalmente, una clave TMDB personal mantiene los 27 catálogos previos, incluidas plataformas no ofrecidas por Nuvio y «En cines».
- **Diseño Apple TV+ × Prime Video**: web con lienzo negro cinematográfico, superficies de vidrio esmerilado (glassmorphism), azul Prime `#00A8E1`, tipografía estilo SF, nav superior difuminada, filas horizontales de las plataformas disponibles y una fila de **posters reales de novedades** (solo aparece si la fuente devuelve datos; sin relleno).
- **Configuración por usuario** (`/configure`): cada usuario elige catálogos, idioma, región y límites de resultados, y obtiene su propia URL de instalación `/{config}/manifest.json`. Sin cuentas y sin datos guardados en el servidor.
- **Etiquetas limpias y diseñadas**: los streams se muestran sin nombres de proveedores ni hosts. Nombre = punto de calidad + resolución + nivel + formato (`🔵 1080p · FHD · HLS`); detalle = idioma con bandera + peso + título (`🇲🇽 Latino · 💾 ≈ 1.40 GB`). Solo el 4K añade el nombre de su fuente.
- **Directos solo HLS, MP4 y DASH (con allowlist estricta opcional)**: descarta direcciones privadas, páginas HTML/iframe sin resolver, enlaces de Mega, MKV, etc.; en modo estricto exige un host con rol `video`. Verifica que los playlists respondan con `#EXTM3U` (detectando la resolución máxima del master) y los MP4 con `200/206`, rechazando páginas HTML/paywalls disfrazados de vídeo.
- **Sin proxy ni retransmisión**: entrega directamente las URLs finales `.m3u8` / `.mp4` (o `.mpd` si el servidor solo ofrece DASH) a Stremio (con `behaviorHints.proxyHeaders` cuando algún servidor requiere `Referer`/`Origin`), evitando consumo de ancho de banda en Render. Muestra el **tamaño del vídeo** (`videoSize`) cuando el servidor lo informa.
- **Cancelación real por presupuesto**: cada proveedor corre con su propio `AbortSignal`; si agota su tiempo, las peticiones en vuelo se cancelan (sin trabajo "zombie"). La búsqueda de metadatos y la verificación también tienen presupuesto propio.
- **HTTP endurecido**: lecturas en streaming con límite de bytes y timeout desde la cola hasta el cuerpo. Las lecturas idénticas comparten petición solo dentro del mismo presupuesto. Hay límites de concurrencia global y por host, y reintentos con espera progresiva y `Retry-After` acotado.
- **Lista de streams acotada**: máximo configurable por proveedor y total, ordenado por idioma (LAT > DUAL > CAST > SUB) y calidad (4K > 1440p > 1080p > … > CAM), para no inundar Stremio de duplicados.
- **Caché por capas**: metadatos (6 h) y streams resueltos (30 min; cada acierto se revalida). La caché auxiliar de verificación (5 min; 45 s para enlaces muertos) no se usa para entregar un stream sin una comprobación fresca.
- **Observabilidad**: métricas por proveedor (aciertos/vacíos/errores/timeouts, tiempo medio, último error) en `/health` y panel de estado en la portada; logs de una línea por resolución; apagado elegante en SIGTERM.
- **Títulos para proveedores sin clave**: Nuvio configurado con `CATALOG_LANGUAGE`/`CATALOG_REGION` proporciona el alias localizado, Cinemeta añade el nombre original y, cuando lo publica, el ID de TMDB. Esto mejora las búsquedas por nombre, pero no soluciona extractores o CDNs caídos. TMDB v3/v4 sigue disponible opcionalmente para más catálogos y fichas.

## Despliegue en Beamup

[Beamup](https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/deploying/beamup.md) aloja addons Stremio mediante SSH y Git. El proyecto ya usa el `PORT` que suministra el host y escucha en `0.0.0.0`; `package.json` ofrece `npm start` para el buildpack Node de Beamup. Usa un **nombre de proyecto en minúsculas sin `docker`** (por ejemplo, `fanpelis-stremio`): según la [documentación de Beamup](https://github.com/Stremio/stremio-beamup-cli#good-to-know), los proyectos con `docker` en el nombre pueden elegir un buildpack diferente. El `Dockerfile` sigue disponible para Render u otros hosts. No habilites a ciegas todos los proveedores: la selección por defecto limita carga, pero solo Pelis182 y AnimeAV1 verificaron vídeo en las muestras del último sondeo externo.

**Requisitos para ponerlo en línea:** una clave SSH pública registrada en la cuenta GitHub que desplegará el addon, su clave privada accesible **solo** en tu máquina o en el secreto `BEAMUP_SSH_PRIVATE_KEY` de GitHub Actions y acceso al host `a.baby-beamup.club`. Nunca subas la clave privada, `CONFIG_SECRET` ni `TMDB_API_KEY` al repositorio, ni los pegues en un chat. Este repositorio no contiene todavía un `beamup.json`: deja que el cliente lo cree en el primer despliegue; añadirlo a mano antes puede impedir que configure el remoto.

### Primer despliegue desde tu equipo

1. Añade **tu propia clave SSH pública** a [GitHub → Settings → SSH and GPG keys](https://github.com/settings/keys). Instala `beamup-cli` según la [guía oficial](https://github.com/Stremio/stremio-beamup-cli) y usa tu nombre de usuario GitHub (el dueño del proyecto Beamup). No es necesario compartir claves con este agente.
2. Desde un clon con los cambios **confirmados** de este proyecto:

   ```bash
   npm install -g beamup-cli
   beamup config a.baby-beamup.club TU_USUARIO_GITHUB
   beamup init fanpelis-stremio   # solo la primera vez; reutiliza tu proyecto si ya existe
   beamup deploy
   ```

   Beamup genera una dirección de la forma `https://<hash>-fanpelis-stremio.baby-beamup.club`. **No la consideres publicada solo porque el CLI la imprima:** algunas versiones informan de la dirección incluso si falló el push. Beamup despliega el **commit**, no los cambios sin confirmar, y su remoto de despliegue usa `HEAD:master` (no es `main` de GitHub).
3. Comprueba la URL real que imprimió el despliegue, **sin** añadirle `/manifest.json` al argumento:

   ```bash
   node scripts/check-beamup.js 'https://<hash>-fanpelis-stremio.baby-beamup.club'
   ```

   Solo si `/health`, `/manifest.json`, las imágenes y `/configure` responden por HTTPS y corresponden a esta versión, el verificador imprime el enlace público `…/manifest.json` para instalar en Stremio. Si falla, revisa `beamup logs`. Si el manifiesto señala a HTTP o a otro host, configura `PUBLIC_URL` con la dirección HTTPS real mediante `beamup secrets` y vuelve a comprobar.
4. **No configures ninguna clave para Nuvio/Cinemeta**: `/health` indica `catalogSource: "nuvio-cinemeta"` y `/manifest.json` anuncia 18 filas cuando `ENABLE_CATALOGS=1`. `CONFIG_SECRET` solo hace falta si vas a generar enlaces con una clave TMDB **personal** (mínimo 32 caracteres aleatorios, estable entre despliegues); la propia `TMDB_API_KEY` del servidor también es opcional y activa las 27 filas TMDB. Si optas por ellas, guarda ambos secretos fuera de Git: cambiando `CONFIG_SECRET` se invalidan las URLs personales cifradas. El CLI puede pasar valores en argumentos: ejecútalo solo en un equipo de confianza y sin traza de shell.

### Despliegue manual desde GitHub Actions

Tras llevar [`.github/workflows/deploy-beamup.yml`](.github/workflows/deploy-beamup.yml) a la rama predeterminada de GitHub, añade la **misma clave pública** a tu cuenta GitHub y guarda la **privada** exclusivamente como secreto de Actions `BEAMUP_SSH_PRIVATE_KEY` (Settings → Secrets and variables → Actions). En Actions → **Publicar en Beamup** → Run workflow elige la revisión que quieras publicar y el nombre del proyecto. El flujo ejecuta auditoría y pruebas, usa la [acción oficial de Stremio fijada a un commit](https://github.com/Stremio/beamup-deploy-action) para desplegar y solo muestra la URL de instalación en el resumen **después** de verificar el servicio. Es deliberadamente manual: un push o PR normal nunca publica ni reemplaza un addon. La acción oficial descubre la clave del host mediante `ssh-keyscan` (no fija su huella); si tu política exige verificar la huella por un canal independiente, usa un despliegue desde un equipo donde hayas comprobado `known_hosts` antes de conectar.

**Estado de esta rama:** el alojamiento Beamup **no se ha publicado** desde este entorno: aquí no hay clave SSH disponible, la integración de GitHub no permite consultar/gestionar secretos de Actions (403) y la red del sandbox no admite conexiones al host de Beamup. No hay enlace público que podamos dar por verificado todavía. El diagnóstico anterior en GitHub Actions tampoco prueba el egreso de Beamup ni que todas las fuentes reproduzcan en él.

## Alternativa: despliegue en Render.com

> **Plan gratis:** el `render.yaml` por defecto despliega el conjunto curado (Pelis182, SpinFlix, Cuevana3, FanPelis, FlixLatam y AnimeAV1). Si quieres reactivar alguno de los proveedores apagados (CineCalidad, PelisJuanita, LaMovie, VideoApp, VideoAPI, VidRift), añade su variable `ENABLE_*=1` en las **Environment** del servicio en Render y vuelve a desplegar.

### Opción A: Blueprint (`render.yaml`)
1. Sube este repositorio a GitHub.
2. En **Render Dashboard** → **New +** → **Blueprint** → selecciona tu repositorio.
3. Render detectará `render.yaml`. **No solicita `TMDB_API_KEY` ni `CONFIG_SECRET`**: Nuvio/Cinemeta funcionan sin ellos. Si en el futuro decides usar TMDB personal, añade esas variables manualmente en Environment (y conserva `CONFIG_SECRET` entre despliegues para enlaces cifrados).
4. Al terminar el build, comprueba `/health`, `/manifest.json` y una ficha antes de instalar `https://<tu-servicio>.onrender.com/manifest.json` en Stremio. Esto no certifica los streams de proveedores externos.

### Opción B: Web Service manual en Render
- **Runtime:** `Node`
- **Build Command:** `npm ci --omit=dev`
- **Start Command:** `npm start`
- **Health Check Path:** `/health`
- **Variables de entorno:** ninguna clave obligatoria; `TMDB_API_KEY` y `CONFIG_SECRET` solo si optas por TMDB y enlaces personales cifrados.

### Si el logo o el fondo no aparecen

Abre el `manifest.json` de tu instalación y prueba las URLs de `logo` y `background` directamente en el navegador: ambas deben devolver una imagen sin iniciar sesión. Si apuntan a `localhost`, a un dominio interno o a HTTP en un despliegue público, configura `PUBLIC_URL=https://tu-servicio.onrender.com` (o tu dominio HTTPS) y vuelve a desplegar. En Docker se debe reconstruir la imagen para incluir `public/`. Si tu cliente aún muestra datos antiguos, actualiza o reinstala el addon con el mismo enlace.

## Instalación en Stremio

1. Abre `https://<tu-dominio-publico>/configure` en tu navegador (Beamup o Render).
2. Sin introducir TMDB, elige idioma, región, catálogos, app y límites. Si **opcionalmente** utilizas una clave TMDB propia, primero configura `CONFIG_SECRET` estable en el host.
3. Pulsa **Instalar en Stremio** con tu URL personal, o cópiala y pégala en **Stremio → Addons → Install**.
4. ¿Quieres la configuración por defecto del servidor? Instala `https://<tu-dominio-publico>/manifest.json` **después de comprobar** `/health` y el manifiesto. Una URL calculada de Beamup no demuestra que el addon se haya desplegado.

## Endpoints

| Ruta | Descripción |
| :--- | :--- |
| `GET /` | Consola web de instalación, estado de los scrapers y pruebas |
| `GET /manifest.json` | Manifiesto oficial de Stremio (config por defecto del servidor) |
| `GET /configure` | **Configurador por usuario**: catálogos, idioma, región, reproducción y límites; genera tu URL personal |
| `POST /config-link` | Genera un enlace cifrado para una configuración con clave personal TMDB (requiere `CONFIG_SECRET`; cuerpo JSON, respuesta sin caché) |
| `GET /{config}/manifest.json` | Manifiesto con la configuración del usuario (generado en `/configure`) |
| `GET /{config}/stream\|catalog\|meta/...` | Mismos recursos, aplicando la configuración del usuario |
| `GET /stream/movie/{id}.json` | Streams HLS/MP4/DASH para película (`tt...` o `tmdb:...`) |
| `GET /stream/series/{id}:{s}:{e}.json` | Streams HLS/MP4/DASH para episodio (`tt...:1:1` o `tmdb:...:1:1`) |
| `GET /catalog/{type}/{id}.json` | Catálogo Nuvio sin clave o TMDB opcional (pósters + metadatos) |
| `GET /catalog/{type}/{id}/{extra}.json` | Paginación/búsqueda (p. ej. `skip=20`, `search=Interestelar`) |
| `GET /meta/{type}/{id}.json` | Ficha Nuvio con respaldo Cinemeta para `tt...`; `tmdb:...` también en Nuvio cuando resuelve el ID. Con clave opcional, ficha TMDB; series incluyen episodios cuando la fuente los aporta |
| `GET /debug/{type}/{id}.json` | Diagnóstico administrativo: exige `DEBUG_TOKEN` por cabecera `X-Debug-Token`; si no está configurado devuelve 404. `?nocache=1` solo sirve tras autenticarse |
| `GET /health` | Healthcheck + `catalogSource`/`catalogCount` configurados, límites, métricas por proveedor y estadísticas HTTP; **no** mide disponibilidad de Nuvio ni de vídeo |

## Catálogos y fichas sin clave TMDB

Con `ENABLE_CATALOGS=1` (por defecto), **no tienes que registrar ni añadir TMDB**: el manifiesto anuncia `catalog` y `meta` junto a `stream`, con **18 filas** (9 de películas + 9 de series) que corresponden a catálogos reales de [Nuvio](https://catalog.nuvio.tv/manifest.json): Novedades y próximos estrenos / Novedades y regresos, Tendencias, Populares, Netflix, Disney+, Prime Video, Acción, Drama y Buscar. Los filtros de género usan el catálogo «Critically Acclaimed» de Nuvio; «En cines», Apple TV+, Max, Paramount+ y Crunchyroll **no se anuncian sin clave**, porque Nuvio no los ofrece como esas filas. En plataformas se muestra la selección regional del catálogo, **no** una garantía de licencias actuales ni de reproducción.

La configuración de idioma/región se envía a Nuvio como **segmento JSON codificado en la ruta** (por defecto `es-MX`/`US`). Se comprobó que Nuvio devolvía «Interestelar», sinopsis y episodios en español para títulos concretos; el idioma o la traducción de *todos* los títulos **no están garantizados**. La búsqueda usa Nuvio y, si no obtiene filas válidas, consulta [Cinemeta](https://v3-cinemeta.strem.io/manifest.json); las fichas `tt...` usan Nuvio y recurren a Cinemeta si falla o si no trae episodios de serie. Cinemeta puede devolver texto **en inglés**. No se suplanta una fila de plataforma por una lista general cuando Nuvio falla.

Los ítems sin clave conservan los IDs IMDb `tt...` cuando existen; algunas filas pueden incluir `tmdb:...`. Las fichas incluyen póster, sinopsis y los episodios que la fuente publica; un ID legado `tmdb:...` solo se convierte a IMDb si Nuvio ofrece una equivalencia válida. Para encontrar streams, el resolutor combina el título localizado de Nuvio con el original de Cinemeta y pasa esos alias a proveedores **independientes**. Nuvio y Cinemeta son fuentes de **catálogos/metadatos, no de vídeo**: un HTTP 200, una ficha o un episodio listado no verifica un HLS/MP4 reproducible. Los resultados dependen del título, el proveedor, el reproductor, el CDN y la red.

**TMDB personal sigue siendo opcional.** Si añades `TMDB_API_KEY` v3 o v4, se mantiene el comportamiento anterior: **27 filas** (14 películas + 13 series) con los `mh-*` estables, incluidas En cines, Apple TV+, Max, Paramount+ y Crunchyroll; las fichas usan TMDB y los IDs del catálogo son `tmdb:...`. Datos de plataformas TMDB/JustWatch. Este addon no está avalado ni certificado por TMDB. Nuvio usa TMDB internamente, pero **este proyecto no exige una clave personal** para consumir sus recursos públicos.

> Histórico: el sondeo anterior a esta integración (15-12-2026) resolvió solo el inglés «Interstellar» mediante Cinemeta y entregó **0 streams**. Las pruebas con servidores locales muestran el alias «Interestelar» y un HLS simulado/verificado; el [sondeo externo de esta revisión](https://github.com/noe359866-code/Master-HLS/actions/runs/49685214574) resolvió el título localizado sin clave y entregó **1 enlace verificado para esa muestra**. No garantiza todos los títulos/redes ni un despliegue en Beamup: todavía no hay URL Beamup verificada.

## Configuración por usuario (`/configure`)

Cada usuario configura su propio addon sin tocar el servidor: abre `https://tu-dominio/configure` y elige:

- **TMDB API Key propia**: no hace falta para Nuvio/Cinemeta. Solo si la añades, viaja **cifrada y autenticada** con AES-256-GCM en enlaces nuevos (requiere un `CONFIG_SECRET` estable).
- **Idioma** de textos (es-MX por defecto) y **región** de plataformas (US por defecto), aplicados a Nuvio o, con clave, a TMDB.
- **Tipos** (películas/series) y **filas**: sin clave, hasta 18 filas de Nuvio; En cines, Apple TV+, Max, Paramount+ y Crunchyroll solo con TMDB. Las opciones sin fuente se deshabilitan en el configurador; los IDs `mh-*` y las selecciones de instalaciones antiguas se conservan.
- **Selección rápida de catálogos**: Esenciales, Todos o Ninguno. Puedes ajustar cada grupo y ver el número de filas disponibles según el tipo y la fuente; sin clave, la opción En cines no cuenta como una fila activa.
- **Resultados**: máximo total y por fuente, dentro de los límites `MAX_STREAMS` y `MAX_STREAMS_PER_PROVIDER` del servidor.
- **App y tiempo de espera**: eliges dónde vas a reproducir (Stremio, Nuvio, Wuplay u Otras apps) y el addon ajusta el **presupuesto total de resolución** a lo que esa app aguanta antes de mostrar «sin resultados» (18 s, 12 s, 10 s y 15 s respectivamente). Puedes afinar el tiempo con el contador en segundos; nunca supera `PROVIDER_TIMEOUT_MS` del servidor. La selección viaja en tu URL como `app` y `timeout` (segundos).

La página genera una URL personal `https://tu-dominio/{config}/manifest.json` para Stremio (Addons → pegar URL → Install). Si introduces una clave, el navegador envía la configuración por `POST /config-link` y recibe un **segmento cifrado**, nunca una URL base64 legible con la clave. Se requiere HTTPS en producción, además de `CONFIG_SECRET` (mínimo 32 caracteres aleatorios, **persistente** entre despliegues): sin él, el servidor devuelve 503 en vez de publicar la clave. No hay almacenamiento persistente de configuraciones; cada instalación depende de su URL y del secreto del servidor. Si pierdes o cambias el secreto, los enlaces cifrados dejan de abrir. Trata el enlace como una contraseña: quien lo tenga puede usar tu cuota de TMDB aunque no pueda leer la clave sin el secreto.

Los enlaces antiguos en base64 siguen funcionando para no romper instalaciones existentes, **pero sus claves continúan siendo legibles**: rota la clave TMDB si compartiste uno y genera un enlace nuevo. Al reabrir `/{config}/configure` se precargan las preferencias, **no** la clave; deberás volver a introducirla al crear un enlace nuevo. Las opciones antiguas de P2P se ignoran y solo se entregan enlaces directos HLS/MP4/DASH.

## Configuración (variables de entorno)

| Variable | Por defecto | Descripción |
| :--- | :--- | :--- |
| `PUBLIC_URL` | — | URL HTTPS pública; sobrescribe el origen autodetectado para el manifiesto y sus imágenes |
| `CONFIG_SECRET` | — | Secreto aleatorio de al menos 32 caracteres, estable entre deploys; obligatorio para generar enlaces con TMDB personal. Ejemplo: `openssl rand -hex 32` (no subirlo a Git) |
| `DEBUG_TOKEN` | — | Token administrativo. Sin token `/debug` permanece deshabilitado (404); enviarlo solo en cabecera `X-Debug-Token`, nunca en la URL |
| `REQUESTS_PER_MINUTE` | `60` | Límite de resoluciones de streams/debug por cliente y minuto |
| `MAX_ACTIVE_RESOLUTIONS` | `8` | Número máximo de resoluciones simultáneas en el proceso |
| `TRUST_PROXY_HOPS` | `0` | Número de saltos de proxy **de confianza** para el IP del cliente; el blueprint Render fija `1` |
| `ALLOW_PRIVATE_NETWORK` | `0` | Solo entorno local; `1` permite salidas a loopback/IPs privadas y NO debe usarse en un servidor público |
| `TMDB_API_KEY` | — | **Opcional**: API Key v3 o Read Access Token v4 personal; activa las 27 filas TMDB en lugar de las 18 Nuvio |
| `ENABLE_CATALOGS` | `1` | Activa `catalog`/`meta` sin clave (Nuvio/Cinemeta) o con clave personal (TMDB); `0` deja solo streams |
| `CATALOG_LANGUAGE` | `es-MX` | Idioma solicitado a Nuvio (y a TMDB, si se usa); la traducción depende de la fuente |
| `CATALOG_REGION` | `US` | Región solicitada para las filas de plataformas |
| `NUVIO_BASE_URL` | `https://catalog.nuvio.tv` | Origen público de Nuvio; cambiar solo por el administrador |
| `CINEMETA_BASE_URL` | `https://v3-cinemeta.strem.io` | Respaldo de fichas IMDb y búsqueda; cambiar solo por el administrador |
| `TMDB_API_BASE` | `https://api.themoviedb.org/3` | Base TMDB solo si utilizas clave personal/proxy propio |
| `VERIFY_STREAMS` | `1` | Verificar que cada URL responde antes de entregarla; `STRICT_MEDIA_HOST_ALLOWLIST=1` fuerza la verificación aunque aquí figure `0` |
| `VERIFY_TIMEOUT_MS` | `5500` | Timeout por URL durante la verificación |
| `PROVIDER_TIMEOUT_MS` | `18000` | Presupuesto máximo de **toda** la respuesta (Nuvio/Cinemeta o TMDB + proveedores + verificación + caché); `/configure` puede acortarlo |
| `STREAM_CACHE_TTL_MS` | `1800000` | TTL de la caché de streams; los enlaces verificados se revalidan antes de entregarse |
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
```

Las pruebas usan HTML, JSON y servidores HTTP locales para comprobar extractores, presupuestos, límites de acceso, cachés, catálogos y verificación HLS/MP4/DASH. **No comprueban la disponibilidad actual de los proveedores externos**; los probes en vivo son independientes y pueden fallar por bloqueo WAF/403. Para revisar tu instalación, consulta `/health` o usa `/debug` con el token administrativo y compara resultados, errores y tiempos de espera tras probar un título conocido.

### GitHub Actions

- **CI** ejecuta `npm ci`, `npm audit --audit-level=moderate` y `npm test` en Node 22 y 24. El proyecto requiere Node ≥20.19: `css-what@^8.1.0` se fuerza en la cadena `cheerio-select`/`css-select` para corregir avisos moderados mientras esa cadena se actualiza; la prueba de selectores y la suite de scrapers detectan incompatibilidades. No necesita claves ni proveedores externos.
- **Proveedores en vivo** comprueba las seis fuentes habilitadas (película/episodio; AnimeAV1 usa *Dan Da Dan S1E2*), más CineCalidad, PelisJuanita, LaMovie, VideoApp y VideoAPI con *Interstellar*, *Inception* y *Breaking Bad S1E1*. Incluye FlixLatam en ambos grupos. Mide búsqueda/ficha/player y **verifica hasta tres URLs de CDN por muestra**, inspecciona la estructura de VideoApp/VideoAPI/Embed69 sin imprimir URLs firmadas y ensaya una resolución completa de IMDb *Interstellar* sin clave TMDB (Nuvio configurado y Cinemeta → proveedores concurrentes → verificación → streams). Fallará si una fuente exigida no entrega vídeo en esas muestras: no confundir una respuesta HTTP 200 del catálogo con un stream funcional. Arranca con cambios en el workflow, script o proveedor; el disparo manual requiere permisos de GitHub Actions. **CI** local no reemplaza esta prueba y un fallo desde el runner no demuestra que toda red o título fallen.

**Resultado desde GitHub Actions, 15-12-2026:** [sondeo de fuentes, reproductores y ruta completa](https://github.com/noe359866-code/Master-HLS/actions/runs/49671538001). En las muestras del conjunto por defecto, **Pelis182** verificó 1/1 stream para *Interstellar* **cuando recibió también `Interestelar`** (no para *Breaking Bad S1E1*) y **AnimeAV1** verificó 2/7 candidatos para *Dan Da Dan S1E2*. **SpinFlix, Cuevana3 y FanPelis** devolvieron JSON 200 con búsqueda y reproductores/embeds, pero **0 candidatos finales**; eso localiza el problema después del catálogo, no prueba por sí solo si el extractor o el host de vídeo cambió. **FlixLatam** obtuvo HTML 200 de Embed69 e interpretó nueve servidores, pero las subpáginas le dieron «Loading»/«Redirecting» sin vídeo directo; en otra ejecución Embed69 respondió 403 (restricción intermitente). **CineCalidad, PelisJuanita, LaMovie, VideoApp y VideoAPI** no verificaron ninguno de los títulos probados; VideoApp y VideoAPI alcanzaron HTML 200 cuyo iframe `vimeos.net` también respondió 200 con «Loading video» pero sin HLS/MP4 estático. Además, la **resolución completa sin clave TMDB entregó 0 streams antes de integrar Nuvio**: Cinemeta dio solo un título inglés y Pelis182 tampoco encontró candidatos al recibir exactamente esos metadatos; los seis resolutores terminaron sin timeout. Son resultados históricos acotados a **ese runner, esos títulos y la configuración anterior**, no una verificación del despliegue Render ni de todos los reproductores. La nueva comprobación con Nuvio figura a continuación; estos resultados históricos no certifican disponibilidad externa actual.

**Sondeo de esta revisión:** [CI Node 22/24 correcto](https://github.com/noe359866-code/Master-HLS/actions/runs/49685223703). En el [sondeo externo del PR](https://github.com/noe359866-code/Master-HLS/actions/runs/49685214574), la ruta completa sin clave personal TMDB informó `titulo=español`, dos alias, seis candidatos, **uno verificado y entregado** para IMDb *Interstellar*; Pelis182 encontró el enlace. **El job general falló**, porque SpinFlix, Cuevana3, FanPelis y FlixLatam no verificaron sus muestras (otros proveedores optativos tampoco). Es un resultado acotado al runner y a ese título, no demuestra que esos reproductores funcionen en todas las redes ni que Beamup ya esté desplegado.
