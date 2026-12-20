# Fanpelis — Addon de Stremio

Addon de Stremio **solo para resolver streams** de películas y series: el manifiesto anuncia exclusivamente `stream` (HLS, MP4, MKV y DASH), sin `catalog` ni `meta`, y esas rutas públicas devuelven 404. [Nuvio](https://catalog.nuvio.tv/manifest.json) y [Cinemeta](https://v3-cinemeta.strem.io/manifest.json) se consultan **solo internamente** para asociar IDs IMDb/TMDB a títulos, alias y episodios: no hace falta una clave TMDB personal. MovieMaster, LaMovie, PelisJuanita y CinemaOS (MegaPlay) son las únicas fuentes registradas y activas por defecto; la reproducción depende de esos upstreams y de tu red, por lo que una muestra no garantiza disponibilidad general.

## Marca

- **Nombre:** Fanpelis · **ID de Stremio:** `com.fanpelis.stremio`.
- **Logo:** `public/logo-small.png` (256 px, manifiesto de Stremio, navegación y favicon) y `public/logo.png` (original de alta resolución). Play azul Prime sobre negro, estilo Apple TV+.
- **Fondo:** `public/hero.jpg`, hero cinematográfico negro/navy con destellos azul Prime (`#00A8E1`).
- Los archivos se sirven en `/assets/*`. El manifiesto expone URLs absolutas y versionadas en `logo` y `background`. El cliente de Stremio decide en qué pantallas muestra el fondo.

## Fuentes de vídeo

MovieMaster, LaMovie, PelisJuanita, CinemaOS (MegaPlay), Pelis182, SpinFlix y AnimeFLV son las **únicas fuentes registradas y habilitadas por defecto**. Las siete pueden apagarse con sus flags `ENABLE_*`.

| Fuente | Resolución | Variables específicas | Límites upstream |
| --- | --- | --- | --- |
| **MovieMaster** | API por ID, con consulta secuencial de servidores de player | `MOVIEMASTER_DEMO_URL`, `MOVIEMASTER_API_URL`, `MOVIEMASTER_MAX_SERVER_LOOKUPS`, `MOVIEMASTER_MIN_INTERVAL_MS` | 4 servidores por defecto (máximo 8); mínimo 1 s entre consultas |
| **LaMovie** | API primero; fallback HTML limitado para búsqueda y selección exacta de episodio | `LAMOVIE_BASE_URL`, `LAMOVIE_API_URL`, `LAMOVIE_MIN_INTERVAL_MS` | Consultas/páginas/embeds acotados; mínimo 1 s entre peticiones |
| **PelisJuanita** | API de catálogo paginada y player asociado a la ficha/episodio exacto | `PELISJUANITA_BASE_URL`, `PELISJUANITA_MIN_INTERVAL_MS` | Hasta dos páginas de episodio; máximo 3 embeds; mínimo 1 s entre peticiones |
| **CinemaOS (MegaPlay)** | Adaptación GPLv3 del scraper MegaPlay de CinemaOS: ID anime → ARM → `megaplay.buzz`; descifrado AES local | `CINEMAOS_ARM_BASE_URL`, `CINEMAOS_MEGAPLAY_BASE_URL`, `CINEMAOS_MIN_INTERVAL_MS`, `ENABLE_CINEMAOS` | Solo anime (MAL/AniList/Kitsu o TMDB mapeado por ARM); SUB y DUB como HLS directo; sin descifrado remoto. Puede no devolver streams. |
| **Pelis182** | API JSON de catálogo (`/a/movie`, `/a/tv`) y página de player propia | `PELIS182_BASE_URL`, `PELIS182_MIN_INTERVAL_MS`, `ENABLE_PELIS182` | Búsqueda paginada por título; mínimo 1 s entre peticiones al propio origen. |
| **SpinFlix** | API JSON tipo catalogo (`/api/movie`, `/api/tv`) y mirrors de player | `SPINFLIX_API_URL`, `SPINFLIX_MIN_INTERVAL_MS`, `ENABLE_SPINFLIX` | Búsqueda por título en la API; mínimo 500 ms entre peticiones. |
| **AnimeFLV** | HTML de `animeflv` (búsqueda, ficha y embed) | `ANIMEFLV_BASE_URL`, `ANIMEFLV_MIN_INTERVAL_MS`, `ENABLE_ANIMEFLV` | Solo cuando los géneros del metadato indican animación; mínimo 1 s entre peticiones al propio origen. |

Los intervalos configurables se limitan a **0–5 segundos** y comparten una compuerta FIFO por origen. Los timeouts, topes de resultados, protección SSRF, validación de cada redirect y verificación de HLS/MP4/MKV se aplican además a las fuentes registradas. Sus resolvers usan HTTP; la reproducción final depende del CDN, del cliente y de la red y no se garantiza por título.

Los extractores compartidos de reproductores (incluidos Vimeos, VideoApp y otros embeds directos) son componentes de parsing, **no fuentes registradas adicionales**. Solo se invocan cuando una de las fuentes activas devuelve un player compatible. Sus flags/variables antiguas se ignoran y el registro fijo impide reactivarlos desde el entorno o la configuración del usuario.

El smoke externo de proveedores es manual (`workflow_dispatch`) para no contactar upstreams en cada push. En esta migración no se validó ningún proveedor en vivo. El máximo del addon es **15 resultados** (`MAX_STREAMS`) y **5 por fuente** (`MAX_STREAMS_PER_PROVIDER`).

### Filtro de audio por instalación

`/configure` permite elegir **Todos**, Latino, Castellano, Español sin especificar, Inglés, Dual, Multi, idiomas individuales (turco, ruso, francés, alemán, italiano, portugués, japonés, coreano, chino, árabe, hindi, neerlandés, polaco, sueco, danés, finés, noruego, checo, griego, hebreo, indonesio, tailandés, vietnamita, rumano, húngaro, ucraniano y persa), `Otros idiomas identificados` y `Audio no identificado`. `other` agrega audio identificado distinto de LAT/CAST/ESP/ENG y puede solaparse con los filtros individuales; una etiqueta fallback desconocida no cuenta como idioma identificado. La preferencia de URL es `audioLanguage`; el valor de despliegue es `AUDIO_LANGUAGE_FILTER` (por defecto `all`). Es independiente de `lang`/`METADATA_LANGUAGE`, que solo localiza títulos y metadatos. El filtro se aplica antes de los topes de 15 resultados/5 por proveedor y forma parte de la clave de caché, por lo que una búsqueda anterior con otro idioma no oculta ni reutiliza resultados.

Solo se etiqueta un audio cuando hay evidencia en campos de audio o en el nombre de release. Subtítulos, `contentLanguage`, códecs (HEVC/AAC/AV1), el título de la película o una pista HLS de subtítulos **no** se usan para inferirla. `Dual`/`Multi` pueden coincidir con cada idioma que declaran; `unknown` significa precisamente que no hay evidencia suficiente. Los alias históricos de proveedores se conservan para no romper instalaciones anteriores.

La atribución histórica de TungTube se conserva en [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Las etiquetas de idioma proceden de los metadatos que aporten el servidor o el player; cuando no hay evidencia suficiente se usa **No identificado**. Ninguna de las fuentes garantiza audio original, doblaje concreto ni una pista de idioma para cada título. CinemaOS asigna JPN a SUB y ENG a DUB. Los resolvers activos usan HTTP; Chromium no es requisito para ninguna de las fuentes registradas.

Los informes anteriores de proveedores se conservan como historial, pero describen configuraciones ya retiradas. Esta migración no realizó consultas en vivo. Los adaptadores históricos y sus variables antiguas no forman parte del registro ni pueden reactivarse desde `.env` o URLs personales.

## Hosts de video soportados

Los extractores convierten embeds de terceros en URLs directas `.m3u8`/`.mp4`/`.mkv`/`.mpd` que además deben pasar el **allowlist de hosts** (ver más abajo):

- **VidHide**, **StreamWish**, **VOE** (payload F7 + ALTCHA), **Filemoon/Byse** (AES-GCM), **MixDrop**, **MP4Upload**, **Doodstream**, **Streamtape**, **Paulinito** (JuicyCodes), **Vimeos** (HLS inline, formulario `#playback` POST de un solo uso limitado al mismo origen y grants `XVSPlaybackGuard` con `X-XVS-Playback` para manifiesto, variantes y segmentos).
- **Uqload**, **Vidmoly**, **LuluStream**, **Vidguard**, **Ok.ru** y **YourUpload** cuando aparezcan en embeds compatibles.
- **Dropload**, **SuperVideo**, **SaveFiles**, **Vidora**, **Fsst** y **StreamEmbed** como extractores compartidos para los embeds de las fuentes registradas; el dispatch compara hostnames exactos y no activa un extractor por una marca presente en la query.
- Extractor genérico para players empaquetados (Dean Edwards / base64 / JuicyCodes), etiquetas `<video>`/`<source>` y páginas "jump" con un nivel de iframe.
- **Subtítulos** `.srt`/`.vtt` extraídos de JWPlayer `tracks`, Playerjs y `<track>` en todos los hosts compatibles (se descartan thumbnails/sprites).

### Identificación interna separada de los proveedores de streams

Este addon no crea filas, pósters ni fichas de Stremio. Requiere un catálogo de **otro addon** instalado en el cliente para que Stremio le envíe IDs IMDb `tt...` o TMDB `tmdb:...` al endpoint `stream`. Acepta `tmdb:movie:<id>` para películas y `tmdb:tv:<id>`/`tmdb:series:<id>` para series; los episodios necesitan `:<temporada>:<episodio>`. Rechaza IDs de otros esquemas o episodios mal formados y responde `{ "streams": [] }`, sin adivinar ni reproducir un título distinto. Si el addon que aporta el catálogo usa IDs propios (p. ej. `kitsu:...`), hace falta definir una equivalencia segura antes de poder prometer compatibilidad. Nuvio y Cinemeta ayudan internamente a encontrar nombres localizados, originales, equivalencias de IDs y títulos de episodios; **no proporcionan vídeo**. Los scrapers de reproducción buscan después URLs finales por ID o por título.

Los adaptadores históricos validados no forman parte de `PROVIDER_RESOLVERS`. Sus variables antiguas no se leen y no pueden registrar ni reactivar una fuente por entorno, configuración personal o allowlist.

### Allowlist de hosts y formatos entregados

El addon consulta títulos en fuentes públicas internas, pero **solo entrega `hls` (`.m3u8`), `mp4` (`.mp4`), `mkv` (`.mkv`) y `dash` (`.mpd`)**. Cada candidato extraído pasa dos filtros antes de verificarse (`src/utils/allowlist.js` y `src/utils/allowlist-media.js`):

1. **Formato**: una primera barrera conserva la allowlist histórica de extensiones (`m3u8|mp4|mkv|mpd|m4v|mov|webm|m4a|aac`), pero no la convierte en una promesa de reproducción: el clasificador solo puede emitir `hls`, `mp4`, `mkv` o `dash`. No se ha añadido soporte para AVI, WebM u otros contenedores con este cambio. Se descartan imágenes, JSON de `/ajax`, páginas HTML/embed y descargas; en la verificación se rechazan respuestas con `Content-Disposition: attachment` o páginas HTML/JSON disfrazadas de vídeo. HLS/DASH requieren un manifiesto válido, los MP4 requieren un `Content-Type` de medios y MKV exige además la firma EBML en una sonda Range de solo 16 bytes. Que Stremio reciba un MKV no garantiza que todos sus clientes lo reproduzcan: también dependen de los códecs y del dispositivo.
2. **Host**: los orígenes de catálogos/players se documentan en `GET /health` (`mediaAllowlist`). Para los enlaces finales de vídeo, por defecto se aceptan los CDN rotativos de los extractores si pasan el filtro de formato y verificación. Con `STRICT_MEDIA_HOST_ALLOWLIST=1`, tanto el enlace inicial como **cada salto de redirección** y el destino final deben figurar en `MEDIA_HOST_RULES` + `MEDIA_HOST_ALLOWLIST` con el rol **`video`** (un host que solo tenga `catalog`/`player` no basta). Se bloquea el acceso saliente a loopback, IPs privadas y respuestas DNS privadas incluso en modo no estricto.

Hosts incluidos por defecto: `demo.moviemaster.lat`, `api.moviemaster.lat`, `lamovie.org` y `pelisjuanita.org`, más los hosts de players/CDNs compartidos usados por sus extractores (Vimeos, VideoApp, VidCloud y los embeds directos). La lista efectiva se publica en `GET /health` (`mediaAllowlist`) junto con `mediaFormats`; los hosts de player compartidos no son fuentes de catálogo registradas.

Para añadir tu propio CDN o espejo, usa `MEDIA_HOST_ALLOWLIST` (solo suma hosts; nunca quita los oficiales):

```bash
# host:roles separados por comas; los subdominios se aceptan siempre
MEDIA_HOST_ALLOWLIST=cdn.midominio.tv:video,.mirror.midominio.tv:catalog|player
```

Los manifiestos **DASH** se aceptan, pero si el `.mpd` declara una rendición HLS/MP4 (`.m3u8`/`.mp4` en sus `BaseURL`) se entrega esa y el addon la verifica como HLS; si el manifiesto es DASH puro se mantiene el `.mpd` (etiqueta `DASH`) marcado como `dashOnly`, ya que no todos los reproductores de Stremio lo soportan.

### Presupuesto y cachés

`RESPONSE_DEADLINE_MS` (6,5 s por defecto) es el **tope duro** de toda la respuesta: aunque `PROVIDER_TIMEOUT_MS` o el preset de la app pidan más, el servidor responde a los ~6,5 s solo con el contenido ya resuelto en ese plazo. `PROVIDER_TIMEOUT_MS` limita **toda** la resolución (metadatos, proveedores, verificación y revalidación). El **10 % final del presupuesto** (mínimo 250 ms) se reserva para la latencia de red y el proceso del cliente: la respuesta se entrega como máximo a los ~90 % del tiempo configurado, de modo que una app estricta (Nuvio, Wuplay) que corta justo en el límite todavía recibe el resultado. Cuando se agota el plazo de una fuente, esta se **excluye del resultado** (marcada como `timedOut` en los diagnósticos) sin descartar los enlaces que las demás fuentes ya entregaron: una fuente que no responde nunca vacía la respuesta completa. La respuesta tampoco espera a la más lenta si una fuente ya entregó candidatos: tras el primer proveedor con enlaces hay una ventana de gracia breve (1,2–4 s según el presupuesto) para que el resto añada los suyos, y las fuentes que solo llegarían tras ese margen (por ejemplo el fallback HTML de LaMovie) se cancelan y quedan fuera; así un cliente con corte corto (Nuvio, Wuplay, TV) recibe los enlaces rápidos en vez de agotar su tiempo esperando al más lento y mostrar cero. Las búsquedas PoW de Embed69/Anubis/VOE se ejecutan en un worker con cola y tiempo limitados: no bloquean el event loop. Las cachés en memoria (por proceso, no persistentes ni compartidas entre instancias) separan credenciales, idioma, región y orígenes (incluido el origen TMDB legado) mediante huellas SHA-256, sin poner la clave personal en la clave de caché. Los metadatos completos se guardan hasta 6 h; si falta una fuente consultada o falla su petición, los datos parciales expiran en **30 s**. Un stream positivo con metadatos parciales o **sin verificación** (`VERIFY_STREAMS=0`) también caduca en 30 s como máximo; los grants temporales de Vimeos tienen ese mismo límite de caché. Los enlaces verificados se comprueban **de nuevo en cada acierto** de la caché de streams: se entregan únicamente los que pasen la comprobación, se descartan los fallidos y, si se redujo la lista, se repite la búsqueda en la próxima petición. Una respuesta vacía con metadatos incompletos no se guarda; las respuestas vacías completas duran como máximo 30 s. Los errores reportados por proveedores, timeouts o verificaciones fallidas no se almacenan como resultados negativos. `/stream` responde con `Cache-Control: no-store` para que ningún proxy entregue un enlace firmado ya caducado. Si una fuente de metadatos falla, los proveedores que aceptan el ID directamente aún pueden resolver un stream; un alias ausente no garantiza que los buscadores por título encuentren resultados.

Solo para **pruebas locales**, `ALLOW_PRIVATE_NETWORK=1` permite servidores HTTP en red privada; **no actives esta opción en un despliegue público**, pues deshabilita la protección de salida de red.

## Características principales

- **Solo `stream` en Stremio** (`resources: ["stream"]`, `catalogs: []`): no expone catálogos ni fichas ni siquiera con una clave TMDB existente. Nuvio y Cinemeta solo ayudan internamente con títulos, IDs y episodios; Cinemeta **no garantiza español**.
- **Diseño cinematográfico**: web con lienzo negro, superficies de vidrio esmerilado, azul `#00A8E1` y muestra de calidades y etiquetas de los streams; no muestra filas de plataformas ni estrenos.
- **Configuración por usuario** (`/configure`): idioma y región usados internamente para identificar títulos, límites de resultados y tiempo de espera; genera su URL `/{config}/manifest.json`. Sin cuentas y sin datos guardados en el servidor.
- **Etiquetas limpias y diseñadas**: los streams se muestran sin nombres de proveedores ni hosts. Nombre = punto de calidad + resolución + nivel + formato (`🔵 1080p · FHD · HLS`); detalle = idioma con bandera + peso + título (`🇲🇽 Latino · 💾 ≈ 1.40 GB`). Solo el 4K añade el nombre de su fuente.
- **Directos HLS, MP4, MKV y DASH (con allowlist estricta opcional)**: descarta direcciones privadas, páginas HTML/iframe sin resolver, enlaces de Mega, AVI y otros formatos no admitidos; en modo estricto exige un host con rol `video`. Verifica que los playlists respondan con `#EXTM3U` (detectando la resolución máxima del master) y los MP4/MKV con `200/206`, rechazando páginas HTML/paywalls disfrazados de vídeo. MKV se comprueba además mediante su firma EBML con una lectura Range acotada. Fuera del modo estricto, también muestra candidatos de formato y host permitidos cuya verificación no confirmó disponibilidad, etiquetados como **No verificado**; no se deben interpretar como streams garantizados.
- **Sin proxy ni retransmisión**: entrega directamente las URLs finales `.m3u8` / `.mp4` / `.mkv` (o `.mpd` si el servidor solo ofrece DASH) a Stremio (con `behaviorHints.proxyHeaders` cuando algún servidor requiere `Referer`/`Origin`), evitando consumo de ancho de banda en Render. Muestra el **tamaño del vídeo** (`videoSize`) cuando el servidor lo informa.
- **Cancelación real por presupuesto**: cada proveedor corre con su propio `AbortSignal`; si agota su tiempo, las peticiones en vuelo se cancelan (sin trabajo "zombie") y la fuente se excluye del resultado sin descartar los enlaces que las demás ya entregaron. La búsqueda de metadatos y la verificación también tienen presupuesto propio.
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

> **Estado actual:** MovieMaster, LaMovie, PelisJuanita, CinemaOS (MegaPlay), Pelis182, SpinFlix y AnimeFLV son las únicas fuentes registradas y activas por defecto; las siete se pueden desactivar por separado. No se ha validado su disponibilidad en vivo desde Render. La respuesta se limita a 15 streams en total y 5 por fuente.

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
| `GET /stream/movie/{id}.json` | Streams HLS/MP4/MKV/DASH para película (`tt...` o `tmdb:...`) |
| `GET /stream/series/{id}:{s}:{e}.json` | Streams HLS/MP4/MKV/DASH para episodio (`tt...:1:1` o `tmdb:...:1:1`) |
| `GET /{config}/stream/{type}/{id}.json` | Los mismos streams con preferencias personales; admite URLs anteriores |
| `GET /catalog/*`, `GET /meta/*` | **404**, también bajo `/{config}/`; no hay catálogos ni fichas públicas |
| `POST /config-link` | Compatibilidad con enlaces cifrados antiguos con TMDB personal; requiere `CONFIG_SECRET` si hay clave, no se usa desde el configurador actual. Acepta JSON y `text/plain` con JSON para evitar preflight en proxies que interceptan `OPTIONS` |
| `GET /debug/{type}/{id}.json` | Diagnóstico administrativo: exige `DEBUG_TOKEN` por cabecera `X-Debug-Token`; sin token devuelve 404. `?nocache=1` solo tras autenticarse |
| `GET /health` | Healthcheck, `streamOnly`, `internalMetadataSources`, límites, métricas por proveedor y HTTP; **no** certifica disponibilidad de vídeo |

## Resolución interna sin clave TMDB

El addon **no publica** recursos `catalog` ni `meta`, independientemente de `TMDB_API_KEY`, `ENABLE_CATALOGS` heredado o de una URL personal anterior. Para explorar contenido, utiliza un catálogo de Stremio instalado por separado. Al pedir un stream con ID IMDb o TMDB, el servidor consulta internamente los metadatos públicos de [Nuvio](https://catalog.nuvio.tv/manifest.json) y [Cinemeta](https://v3-cinemeta.strem.io/manifest.json) para asociar «Interestelar»/«Interstellar», equivalencias de IDs y el nombre del episodio solicitado. La consulta de Nuvio por IMDb puede devolver una ficha vacía en títulos que sí cataloga; cuando Cinemeta acaba de aportar el TMDB id, el servidor reintenta la consulta localizada por ese `tmdb:` antes de seguir solo con el título en inglés. El idioma/región se envía a Nuvio mediante un segmento JSON codificado en la ruta (`es-MX`/`US` por defecto); Cinemeta puede responder en inglés. La traducción no está garantizada para todos los títulos.

MovieMaster, LaMovie, PelisJuanita y CinemaOS usan esos alias/IDs para buscar enlaces independientes. **Nuvio y Cinemeta no suministran vídeo**: recibir una ficha o un HTTP 200 no demuestra que exista un HLS/MP4/MKV reproducible. Una clave `TMDB_API_KEY` de despliegues anteriores, si existe, se usa solo para completar títulos y equivalencias internas. No hace falta añadirla, y nunca crea filas, fichas o nuevas rutas públicas.

> Los resultados de proveedores publicados en informes/Actions anteriores corresponden a registros retirados y no validan las fuentes actuales. Esta migración se probó con fixtures locales; no se hizo un sondeo live ni se verificó un despliegue en Beamup o Render.

## Licencia

Este proyecto se distribuye bajo la **GNU General Public License v3.0** (ver [LICENSE](LICENSE)). El código adaptado del scraper MegaPlay de CinemaOS TV App (GPL-3.0) obliga a distribuir el resultado bajo GPLv3. Las atribuciones y avisos de terceros están en [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Configuración por usuario (`/configure`)

Abre `https://tu-dominio/configure` y elige:

- **Idioma** (`es-MX` por defecto) y **región** (`US` por defecto) para los títulos y equivalencias consultados internamente en Nuvio.
- **Resultados**: máximo total y por proveedor, dentro de los límites del servidor.
- **App y tiempo de espera**: cualquier app responde con el tope duro de **6,5 s** (`RESPONSE_DEADLINE_MS`): solo se entrega el contenido resuelto en ese plazo. Puedes ajustar el tiempo por debajo de ese tope; viaja en la URL como `app` y `timeout`.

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
| `AUDIO_LANGUAGE_FILTER` | `all` | Filtro de idioma de audio aplicado a streams; independiente del idioma de metadatos |
| `NUVIO_BASE_URL` | `https://catalog.nuvio.tv` | Origen público de Nuvio; cambiar solo por el administrador |
| `CINEMETA_BASE_URL` | `https://v3-cinemeta.strem.io` | Respaldo interno de títulos/IDs IMDb; cambiar solo por el administrador |
| `TMDB_API_BASE` | `https://api.themoviedb.org/3` | Base TMDB solo si utilizas clave personal/proxy propio |
| `VERIFY_STREAMS` | `1` | Verificar que cada URL responde antes de entregarla; `STRICT_MEDIA_HOST_ALLOWLIST=1` fuerza la verificación aunque aquí figure `0` |
| `VERIFY_TIMEOUT_MS` | `5500` | Timeout por URL durante la verificación |
| `PROVIDER_TIMEOUT_MS` | `30000` | Presupuesto máximo de **toda** la respuesta (metadatos + proveedores + verificación + caché); `/configure` puede acortarlo. El 10 % final se reserva para que la respuesta llegue antes del corte del cliente |
| `PER_PROVIDER_TIMEOUT_MS` | `24000` | Límite individual de cada resolver; nunca puede superar el presupuesto global |
| `RESPONSE_DEADLINE_MS` | `6500` | Tope duro de **toda** la respuesta (metadatos + proveedores + verificación): vence sobre `PROVIDER_TIMEOUT_MS` y los presets de app; solo se entrega el contenido resuelto en ese plazo y el resto se cancela |
| `STREAM_CACHE_TTL_MS` | `1800000` | TTL máximo de streams positivos completos y verificados; resultados parciales, no verificados y vacíos válidos duran como máximo 30 s, y los enlaces verificados se revalidan antes de entregarse |
| `MAX_STREAMS` | `15` | Máximo de streams entregados a Stremio |
| `MAX_STREAMS_PER_PROVIDER` | `5` | Máximo de streams por proveedor |
| `HTTP_GLOBAL_CONCURRENCY` | `32` | Peticiones HTTP simultáneas globales |
| `HTTP_HOST_CONCURRENCY` | `6` | Peticiones HTTP simultáneas por host |
| `LOG_REQUESTS` | `1` | Log de una línea por cada resolución |
| `ENABLE_MOVIEMASTER` / `ENABLE_LAMOVIE` / `ENABLE_PELISJUANITA` / `ENABLE_CINEMAOS` / `ENABLE_PELIS182` / `ENABLE_SPINFLIX` / `ENABLE_ANIMEFLV` | `1` | Activa/desactiva las siete fuentes registradas; flags históricos se ignoran |
| `MOVIEMASTER_DEMO_URL` / `MOVIEMASTER_API_URL` | Orígenes oficiales | Orígenes del player/API MovieMaster |
| `MOVIEMASTER_MAX_SERVER_LOOKUPS` | `4` (máximo `8`) | Tope de servidores de MovieMaster consultados por título |
| `MOVIEMASTER_MIN_INTERVAL_MS` | `1000` | Cadencia upstream MovieMaster (se limita a 1000–5000 ms) |
| `LAMOVIE_BASE_URL` / `LAMOVIE_API_URL` | `https://lamovie.org` / vacío | Página de LaMovie y API; si la API queda vacía, usa `/wp-api/v1` en el origen base |
| `LAMOVIE_MIN_INTERVAL_MS` | `1000` | Cadencia upstream LaMovie (se limita a 1000–5000 ms) |
| `PELISJUANITA_BASE_URL` | `https://pelisjuanita.org` | Origen API/player PelisJuanita |
| `PELISJUANITA_MIN_INTERVAL_MS` | `1000` | Cadencia upstream PelisJuanita (se limita a 1000–5000 ms) |
| `CINEMAOS_ARM_BASE_URL` | `https://arm.haglund.dev/api/v2` | API de mapeo de IDs usada por CinemaOS/MegaPlay |
| `CINEMAOS_MEGAPLAY_BASE_URL` | `https://megaplay.buzz` | Origen MegaPlay para páginas y `getSources` |
| `CINEMAOS_MIN_INTERVAL_MS` | `500` | Cadencia upstream CinemaOS/MegaPlay (0–5000 ms) |
| `PELIS182_BASE_URL` | `https://pelis182.net` | Origen API/player Pelis182 |
| `PELIS182_MIN_INTERVAL_MS` | `1000` | Cadencia upstream Pelis182 (0–5000 ms) |
| `SPINFLIX_API_URL` | `https://lamoviebot.tvymas.workers.dev` | API de catálogo SpinFlix |
| `SPINFLIX_MIN_INTERVAL_MS` | `500` | Cadencia upstream SpinFlix (0–5000 ms) |
| `ANIMEFLV_BASE_URL` | `https://www4.animeflv.net` | Origen de catálogo AnimeFLV |
| `ANIMEFLV_MIN_INTERVAL_MS` | `1000` | Cadencia upstream AnimeFLV (0–5000 ms) |
| `STRICT_MEDIA_HOST_ALLOWLIST` | `0` | Exige rol `video` para cada URL de reproducción y redirect |
| `MEDIA_HOST_ALLOWLIST` | — | Añade hosts de CDN con formato `host:roles`, sin eliminar reglas oficiales |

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

Las pruebas usan HTML, JSON y servidores HTTP locales para comprobar extractores, presupuestos, límites de acceso, cachés de metadatos internos, rutas públicas ausentes y verificación HLS/MP4/MKV/DASH. **No comprueban la disponibilidad actual de los proveedores externos**; los probes en vivo son independientes y pueden fallar por bloqueo WAF/403. Para revisar tu instalación, consulta `/health` o usa `/debug` con el token administrativo y compara resultados, errores y tiempos de espera tras probar un título conocido.

### GitHub Actions

- **CI** ejecuta `npm ci`, `npm audit --audit-level=moderate`, `npm test`, el contrato Beamup y el smoke HTTP en Node 22 y 24; también prueba el Docker opcional en Node 22. El proyecto requiere Node ≥20.19: `css-what@^8.1.0` se fuerza en la cadena `cheerio-select`/`css-select` para corregir avisos moderados mientras esa cadena se actualiza; la prueba de selectores y la suite de scrapers detectan incompatibilidades. No necesita claves ni proveedores externos.
- **Diagnóstico de proveedores** (`provider-smoke.yml`) se ejecuta solo a demanda (`workflow_dispatch`). Consulta las tres fuentes registradas con muestras acotadas y verifica medios finales; después ejercita la resolución completa. Sus resultados son informativos, no cambian configuración y no garantizan disponibilidad en otras redes o títulos.
- Las auditorías y resultados de las revisiones anteriores se conservan en [`docs/auditoria-contratos-proveedores-2026-12-15.md`](docs/auditoria-contratos-proveedores-2026-12-15.md) y [`docs/revision-proveedores-2026-12-17.md`](docs/revision-proveedores-2026-12-17.md). Esos archivos están marcados como históricos: sus proveedores, flags, recomendaciones y resultados no describen el registro vigente.
