# Revisión profunda de proveedores — 19 de diciembre de 2026

Auditoría **estática** del código vigente (sin validación en vivo: la red del
sandbox no puede contactar los orígenes externos; el único contacto vivo de
esta sesión es la API de GitHub para contrastar contratos). Solo cuatro
proveedores están registrados y activos — MovieMaster, LaMovie, PelisJuanita
y CinemaOS (`PROVIDER_RESOLVERS` en `src/providers/index.js`) — así que la
revisión se centró en ellos y en su cadena compartida
(`cuevana3.js` «WP-API», `spanish-catalogs.js`, `videoapp.js`, `embeds.js`,
`extractors/hosts.js`, `utils/stream.js`, `utils/http.js`,
`utils/rate-limit.js`). Los contratos se contrastaron con implementaciones
públicas de referencia (MovieMasterExtractor de streamflix y `cinehaxplus.js`
de NuvioLatam para MovieMaster).

## Hallazgos corregidos en esta revisión

| # | Proveedor | Hallazgo | Corrección |
| --- | --- | --- | --- |
| 1 | MovieMaster | `PM_UI` solo se aceptaba con charset `[a-z0-9_-]`; las referencias aceptan cualquier valor entrecomillado (`[^"']+`) y los tokens reales pueden llevar `.`, `+` o `=` de padding. Un token válido rechazado desactivaba el proveedor en silencio. | Charset `A-Za-z0-9._~+-=` (≤512) sin `/` ni `..`; el token solo viaja como parámetro `URLSearchParams` a los orígenes configurados. |
| 2 | MovieMaster | `/servers` y `/video` se llamaban siempre en el origen API configurado, incluso si `PM_UI` lo había emitido el origen demo. Las referencias consultan el **origen emisor**. | Se usa primero el origen que sirvió la página del reproductor; un único reintento en el origen API si no devuelve servidores (nunca tras un 429). |
| 3 | MovieMaster | Inyección de anuncios conocida: algún servidor devuelve una playlist válida cuyos segmentos son un anuncio en una CDN publicitaria (p. ej. `tiktokcdn`). | Detección en la verificación compartida (ver #8); el proveedor ya no pre-descarga playlists. |
| 4 | LaMovie (WP-API) | La exploración de episodios cortaba en la primera página «corta» (`posts.length < postsPerPage`). Si el servidor capa su página por debajo de lo pedido (LaMovie pide 80), un episodio de la página 2 se perdía siempre. | Solo cortan una página vacía o un indicador explícito de paginación; el tope de páginas sigue acotando las peticiones. |
| 5 | LaMovie (WP-API) | `pickCuevanaPost` aceptaba cualquier título con puntuación > 0 (un solape de tokens de 0,55 ya puntuaba ~36). Sin el título real en el catálogo, un parecido entregaba sus embeds como si fueran la película pedida. | Mínimo 60 (subcadena/exacto), o ≥45 con año exacto. |
| 6 | LaMovie (WP-API) | Los embeds a resolver se elegían por rango de host (Vimeos > VOE > VideoApp…) y se cortaba a `maxEmbeds` (3 en LaMovie): tres embeds en inglés podían dejar fuera el único en latino sin ni intentarlo. | Selección round-robin por idioma (`selectCuevanaEmbeds`): el mejor embed de cada idioma entra siempre dentro del cupo. |
| 7 | LaMovie (WP-API) | Era el único proveedor activo que rechazaba la temporada 0 (especiales) antes de llamar a la API; PelisJuanita, MovieMaster y el fallback HTML la aceptan. | `season < 0` como mínimo, alineado con el resto. |
| 8 | Verificación (compartida) | Una playlist de anuncio verificaba como HLS válido y, en modo no estricto, se servía además como «no verificado». | `hlsPlaylistHasAdSegments` inspecciona solo las líneas URI (segmentos y `URI=`) de la playlist de medios o de la variante ya descargada; el orquestador **excluye** esos candidatos (no los degrada a no verificados), también al re-verificar caché. Sin descargas extra: se reutiliza la playlist que la verificación ya trae. |
| 9 | VideoApp | El predicado de «host oficial» solo cubría `.mov/.zip/videoapi.la`; los reproductores `.lat/.org/.site` que publican los catálogos nunca recibían el reintento con referer autorizado en la ruta PelisJuanita. | Mismo conjunto de hosts que ya reconocía `cuevana3.js`. |
| 10 | CinemaOS | Era el único proveedor sin ritmo por origen: hasta ~17 peticiones a ARM/MegaPlay por título, multiplicadas por usuario concurrente y sin gate. Además su `timeoutMs` podía superar el presupuesto restante (`Math.max(1000, …)` tras restar el margen). | Gate compartido por origen con `CINEMAOS_MIN_INTERVAL_MS` (def. 500 ms, 0–5000) y tope de timeout sin sobrepasar el presupuesto; se abandona si quedan <700 ms. |

## Hallazgos sin cambio de código (decisión documentada)

- **CinemaOS es solo anime, pero se ejecuta para todo.** El mapeo ARM exige
  filas `MOVIE` o `TV/ONA` con IDs MAL/AniList; para el catálogo general
  casi siempre devuelve cero tras una petición. Es inofensivo en latencia
  (corre en paralelo y está gateado desde esta revisión), pero explica su
  `ok=0` en las métricas de producción: no está roto, está fuera de su
  ámbito. Renombrarlo o limitarlo a anime sería una decisión de producto.
- **LaMovie sigue siendo el cuello de botella.** Su API es secuencial y
  con ritmo de 1 s; si la API no da embeds, el fallback HTML suma
  búsqueda (≤3,5 s × consultas), ficha/episodio (5 s) y embeds (6 s). Con
  la salida temprana del PR #41 ya no bloquea al resto, pero su respuesta
  completa rara vez llega dentro de presupuestos cortos. Sin contrato
  público más rápido conocido, no hay parche local duplicable.
- **`resolveCuevanaHtmlFallback` y `resolveCineCalidadStreams` no se
  ejecutan en producción.** LaMovie usa `resolveWpApiStreams` +
  `resolveLaMovieHtmlStreams` (código y rutas distintos); el fallback HTML
  interno de `cuevana3.js` solo lo ejercitan los resolvers no registrados
  Cuevana3/CineCalidad, vía tests. Es código vivo solo en tests: conviene
  retirarlo o reconectar a conciencia, no dejarlo a medias.
- **La búsqueda WP-API aborta tras el primer error de API** aunque queden
  variantes de título por probar. Es una decisión deliberada de presupuesto
  (si la API no responde, el fallback HTML de LaMovie cubre); se mantiene.

## Código muerto: 20 resolvers no registrados (5.526 líneas)

`animeav1.js`, `animeflv.js`, `animelatam.js`, `direct-providers.js`,
`dramafun.js`, `fanpelis.js`, `flixlatam.js`, `flystream.js`,
`ganovideo.js`, `latanime.js`, `movy.js`, `mp4hydra.js`, `pelis182.js`,
`sevenmovies.js`, `spanish-mirrors.js`, `spinflix.js`, `tungtube.js`,
`videoapi.js`, `vidrift.js` y `youplex.js` no los importa ninguna ruta en
vivo: no están en `PROVIDER_RESOLVERS`, no tienen flags en `config.js` ni
controles en la UI de configuración. Solo los ejercitan sus tests. Son
5.526 líneas que hay que mantener, revisar en cada cambio de contrato y que
confunden cualquier auditoría («¿por qué este proveedor devuelve cero?» →
porque nunca se ejecuta). **Recomendación:** eliminarlos junto con sus
tests en un PR dedicado (o moverlos a una carpeta `legacy/` fuera del
árbol `src/`), tras confirmar que no se piensa re-registrar ninguno. No se
borraron aquí para mantener esta revisión revisable.

## Límites de esta revisión

- Sin validación en vivo de ningún proveedor (red del sandbox sin salida
  TLS a los orígenes). Los únicos contratos contrastados externamente son
  los de MovieMaster (dos referencias independientes coinciden con el
  nuestro salvo en los dos puntos corregidos #1/#2).
- `extractors/hosts.js` (1.765 líneas) se revisó en su despacho y en los
  extractores Vimeos/VideoApp, que son los que usan los proveedores
  activos; VOE/StreamWish/Filemoon/Dood/etc. se cubren por sus fixtures
  locales, no por lectura completa en esta pasada.
- La suite completa pasa (345 tests tras esta revisión, incluidos 7 nuevos
  de regresión); `check:beamup` y `smoke:http` se re-ejecutan antes de
  fusionar.
