# Fanpelis — Addon de Stremio (solo HLS / MP4 / MKV / DASH / WebM)

Addon de Stremio **solo para streams**: el manifiesto anuncia exclusivamente el recurso
`stream`, sin `catalog` ni `meta`, y esas rutas devuelven 404. Reconstruye la idea del
proyecto anterior (Master-HLS), pero limpio y ligero: un solo servidor Node sin
dependencias, sin Chromium y sin proxy de vídeo.

## Mismo nombre y mismo dominio Beamup

- **Nombre:** Fanpelis · **ID de Stremio:** `com.fanpelis.stremio`
- **Proyecto Beamup:** `fanpelis-stremio` (ver [`beamup.json`](beamup.json))
- **Dominio Beamup:** `https://<hash>-fanpelis-stremio.baby-beamup.club`

El `<hash>` de 12 hex lo asigna Beamup al desplegar el proyecto `fanpelis-stremio`; es el
mismo esquema del addon anterior, así que al volver a publicar obtienes la misma URL pública:

```
https://<hash>-fanpelis-stremio.baby-beamup.club/manifest.json
https://<hash>-fanpelis-stremio.baby-beamup.club/configure
```

En Beamup no hace falta fijar `PUBLIC_URL`: el servidor detecta el host público
(`*.baby-beamup.club`) y también la etiqueta interna que reenvía su Nginx
(`<hash>-fanpelis-stremio`) y reconstruye el dominio HTTPS correcto en el manifiesto.

- **Logo:** `public/logo-small.png` · **Fondo:** `public/hero.jpg` (los del proyecto
  anterior, servidos en `/assets/*` con CORS).

## Solo formatos directos

| Formato | Extensión | Detección |
| :--- | :--- | :--- |
| HLS | `.m3u8` | Extension o `application/vnd.apple.mpegurl`; se exige `#EXTM3U` |
| MP4 | `.mp4` / `.m4v` | Extension o `video/mp4` |
| MKV | `.mkv` | Extension o `video/x-matroska` |
| DASH | `.mpd` | Extension o `application/dash+xml`; se exige `<MPD` |
| WebM | `.webm` | Extension o `video/webm` |

Todo lo demás se descarta: páginas embed (`.html`), magnets/torrents, hosts privados y
cualquier URL que responda HTML disfrazada de vídeo. Por defecto cada enlace se verifica
antes de entregarlo (`VERIFY_STREAMS=1`) y Stremio reproduce la URL final directamente:
este servidor nunca retransmite.

## Fuentes de streams

1. **Internet Archive** (`ENABLE_ARCHIVE=1`, por defecto) — busca el título resuelto
   internamente (Cinemeta/Nuvio, solo como metadatos internos) y devuelve archivos
   directos de obras de dominio público/CC alojadas en archive.org. En series exige que
   el archivo coincida con el `SxxExx` pedido.
2. **`STREAM_SOURCES`** — servicios propios tuyos que devuelvan JSON de streams directos.
   Ejemplo:
   ```json
   STREAM_SOURCES=[{"name":"mi-fuente","baseUrl":"https://fuente.example.com"}]
   ```
   El addon pide `GET {baseUrl}/stream/{type}/{id}.json?imdb=&tmdb=&season=&episode=&title=&year=`
   y acepta `[{url,…}]` o `{"streams":[{url,…}]}`. Cada item puede traer
   `url`, `title`, `language`, `quality`, `source`.

Si ninguna fuente tiene un enlace para un título comercial concreto, el addon devuelve
cero streams para ese título: no inventa enlaces ni usa embeds de terceros.

## Configuración (`/configure`)

Abre `https://tu-dominio/configure` y elige formatos (HLS, MP4, MKV, DASH, WebM), el
máximo de streams (1–15) y si se verifican las URLs. Se genera una URL personal:

```
https://tu-dominio/{config}/manifest.json
```

La `{config}` es base64url sin secretos (no lleva claves): los valores por defecto son
todos los formatos, 15 streams y verificación activada.

## Variables de entorno

| Variable | Por defecto | Descripción |
| :--- | :--- | :--- |
| `PORT` | `7000` | Puerto (Beamup/Render lo asignan solos) |
| `PUBLIC_URL` | — | Origen HTTPS fijo; en Beamup no es necesario |
| `MEDIA_FORMATS` | `hls,mp4,mkv,dash,webm` | Formatos permitidos en el despliegue |
| `VERIFY_STREAMS` | `1` | Verificar cada URL antes de entregarla |
| `VERIFY_TIMEOUT_MS` | `5500` | Timeout por verificación |
| `MAX_STREAMS` | `15` | Máximo total por título |
| `MAX_STREAMS_PER_PROVIDER` | `5` | Máximo por fuente |
| `PROVIDER_TIMEOUT_MS` | `15000` | Presupuesto total de resolución |
| `REQUESTS_PER_MINUTE` | `60` | Límite por IP (detrás de un proxy de confianza) |
| `MAX_ACTIVE_RESOLUTIONS` | `8` | Resoluciones simultáneas |
| `TRUST_PROXY_HOPS` | `0` | Saltos de proxy de confianza (`1` solo en Render) |
| `ENABLE_ARCHIVE` | `1` | Fuente Internet Archive |
| `STREAM_SOURCES` | — | JSON con tus fuentes (ver arriba) |
| `CINEMETA_BASE_URL` / `NUVIO_BASE_URL` | oficiales | Solo metadatos internos |
| `DEBUG_TOKEN` | — | Sin token, `/debug` devuelve 404 |
| `ALLOW_PRIVATE_NETWORK` | `0` | Solo desarrollo local |

Ver [`.env.example`](.env.example) con todos los valores comentados.

## Desarrollo local

```bash
npm test                      # node --test
node scripts/check-beamup.js --offline
PORT=7000 npm start           # http://127.0.0.1:7000
```

Rutas principales: `/` (landing con botón de instalación), `/manifest.json`,
`/{config}/manifest.json`, `/stream/{type}/{id}.json`, `/{config}/stream/{type}/{id}.json`,
`/configure`, `/health`.

## Despliegue en Beamup

El addon usa el flujo clásico de Beamup/Dokku: **buildpack de Node + `Procfile` + `CHECKS`**
(no necesita `apt.txt` ni Chromium porque no hay dependencias).

1. Publica el proyecto `fanpelis-stremio` en Beamup (o reutiliza el proyecto existente:
   al ser el mismo `projectName`, el dominio `<hash>-fanpelis-stremio.baby-beamup.club`
   se mantiene).
2. Empuja el código como hace el flujo de Dokku de Beamup:
   ```bash
   git remote add beamup dokku@a.baby-beamup.club:<hash>/fanpelis-stremio
   git push beamup HEAD:master
   ```
   Beamup construye con Node 22 (`.nvmrc`), arranca con `Procfile`
   (`web: node src/server.js`) y espera a que `/health` responda (`CHECKS`).
3. Verifica el despliegue real:
   ```bash
   node scripts/check-beamup.js https://<hash>-fanpelis-stremio.baby-beamup.club
   ```
4. Instala en Stremio: `stremio://<hash>-fanpelis-stremio.baby-beamup.club/manifest.json`
   o desde la landing `https://<hash>-fanpelis-stremio.baby-beamup.club/`.

Alternativas incluidas: `Dockerfile` (node:22-alpine, sin Chromium), `render.yaml` y
`app.json` (Heroku), todos con el nombre `fanpelis-stremio` y healthcheck en `/health`.

## Notas

- Los IDs aceptados son `tt…` / `tmdb:…` en películas y `tt…:S:E` / `tmdb:…:S:E` en series.
  Una serie sin episodio válido devuelve cero streams.
- `/catalog/*` y `/meta/*` responden siempre 404, también con URL personalizada.
- Usa solo fuentes sobre contenido que tengas derecho a distribuir/enlazar.
