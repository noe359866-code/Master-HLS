# Avisos de terceros

## CinemaOS — MegaPlay (GPL-3.0)

`src/providers/cinemaos.js` adapta la lógica del scraper MegaPlay de CinemaOS TV App:

- Proyecto: `cinema-os/CinemaOS-TV-App`, rama `cinemaos`
- Archivo de referencia: `plugins/cinemaos/cinemaos-megaplay.js` (versión 1.1.2 según `plugins/cinemaos/manifest.json`)
- Commit consultado: `467c30e4e70a696c8e564a715c336e8faf38861f`
- Origen: https://github.com/cinema-os/CinemaOS-TV-App
- Licencia: GNU General Public License v3.0 (texto completo en [LICENSE](LICENSE))

Cambios respecto al original: el descifrado AES-256-CBC se hace localmente con `node:crypto` (no con `crypto-js` ni con el servicio remoto `enc-dec.app`); las peticiones usan los fetchers con presupuesto y las políticas de host de Master-HLS; el mapeo ARM, la selección de temporada y la salida se reescribieron para el contrato de resolvers; y solo se devuelven candidatos HLS directos que pasan la allowlist de medios. Esta adaptación no incluye los módulos Anikoto, AnimeWorld, KickAssAnime, AniZone ni Reanime de CinemaOS. La disponibilidad de MegaPlay y de sus datos no está garantizada, y no se han hecho pruebas live.

El resto del código de Master-HLS conserva la dedicación CC0 1.0 de su autor original; la distribución del proyecto en conjunto se realiza bajo GPLv3 por la adaptación de CinemaOS.

---

## TungTube — referencia de contrato

La integración `src/providers/tungtube.js` se contrastó con el adaptador público de:

- Proyecto: `justemir84/justiesel-84`
- Archivo de referencia: `providers/tungtube.js`
- Commit consultado: `9cddf92109a4cb56086d09c90f3c021490afec11`
- Origen: https://github.com/justemir84/justiesel-84
- Licencia declarada por ese repositorio: MIT, Copyright (c) 2026 justemir84.

Se tomaron como referencia los endpoints, nombres de campos y comportamiento del servicio (`/api/streams`, `/api/title`, `/api/play` y las rutas de subtítulos). El adaptador de este proyecto está escrito para su orquestador Node y no incorpora el código Nuvio/Hermes, sus presupuestos de 55 segundos, su salida MKV ni su clasificación de subtítulos como audio. La referencia no garantiza que el servicio siga disponible ni que sus respuestas actuales coincidan con ese commit; la validación live queda pendiente.

Se conserva a continuación el aviso MIT de la referencia, sin cambiar la licencia CC0 de este repositorio:

---

MIT License

Copyright (c) 2026 justemir84

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
