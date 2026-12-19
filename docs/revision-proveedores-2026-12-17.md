# Revisión live de proveedores — 17 de diciembre de 2026

> **Archivo histórico, no estado vigente.** Esta revisión y sus recomendaciones describen la configuración del 17-12-2026. Desde la migración actual, solo MovieMaster, LaMovie y PelisJuanita están registradas y activas por defecto; las recomendaciones de mantener Pelis182 o AnimeAV1 activos ya no aplican. Consulta el [README vigente](../README.md). La migración actual no incluye validación en vivo.

## Método y límites

Se ejecutó el workflow [Proveedores en vivo, run 49957548101](https://github.com/noe359866-code/Master-HLS/actions/runs/49957548101), sobre el commit `31ca4de`, contra los **16 adaptadores conservados**. Usó tres muestras de películas y series (`Interstellar`, `Inception`, `Breaking Bad S1E1`) y una de anime (`Dan Da Dan S1E2`, para AnimeFLV y AnimeAV1). Para cada candidato, la prueba intentó verificar una respuesta HLS real; una ficha, iframe o URL candidata no cuenta como reproducción probada. Las condiciones de una red de GitHub Actions pueden diferir de las del usuario o de Beamup.

El diagnóstico distingue ahora `HLS verificado`, `cobertura parcial` y `sin HLS verificado`: no marca a un proveedor como completamente caído solo porque falle uno de los tipos de contenido de la muestra. Los adaptadores de anime y DramaFun se evalúan con muestras de serie; CineCalidad, con película. En esta ejecución, Pelis182 quedó como `cobertura parcial` (las dos películas pasan; la serie no encuentra candidatos) y AnimeAV1 como `HLS verificado`. **“Sin HLS verificado” no demuestra por sí solo que un resolver esté roto**: también puede deberse a un CDN temporal, región/IP, bloqueo, título no disponible o enlace firmado expirado.

La comparación de contratos contra implementaciones públicas está documentada en la [auditoría cruzada](auditoria-contratos-proveedores-2026-12-15.md). Es comparación estática del código público, no una prueba live de los sitios externos.

## Resultados por adaptador

| Proveedor | Estado en la muestra | Evidencia live resumida | Decisión |
| --- | --- | --- | --- |
| **Pelis182** | **Parcial** | *Interstellar* y *Inception*: 1/1 HLS verificado cada uno. *Breaking Bad S1E1*: sin candidatos. | Mantener activo para películas; no afirmar cobertura de series hasta encontrar una serie/episodio que pase la misma prueba. Su salida de «sin cobertura» anterior era demasiado amplia porque mezclaba películas exitosas con una serie fallida. |
| **SpinFlix** | Sin HLS verificado | El worker LaMovieBot devuelve fichas/candidatos; la traza incluye respuestas HTTP 400 en rutas de reproductor y respuestas JSON 200 sin fuentes reproducibles. | Mantener opt-in. Contrato histórico contrastado con el cliente Nero-Bot; la evidencia apunta a fallos en la fase del reproductor, no a una ausencia total de búsqueda. |
| **Cuevana3** | Sin HLS verificado | Las búsquedas y respuestas de reproductor tienen estructura reconocible; se extraen 2 candidatos por muestra de película/serie, pero ninguno pasó verificación HLS. | Mantener opt-in. No cambiar rutas basándose en el cliente Cuevana de otro dominio; falta una fuente final verificable. |
| **FanPelis** | Sin HLS verificado | API y episodios responden y se obtienen 2 candidatos por muestra, incluidos resultados de episodio; 0 HLS verificados. | Mantener opt-in. El contrato API está corroborado por clientes externos en la auditoría; el fallo actual está después de hallar reproductores. |
| **FlixLatam** | Sin HLS verificado | La ficha de películas/serie sí responde; Embed69 respondió HTTP 403 en esta pasada y no se pudo extraer/verificar un stream. | Mantener opt-in; no retirar solo por el resultado de un día porque Embed69 y los mirrors varían. Revalidar con otra red/título antes de tocar descifrado o Anubis. |
| **Youplex** | Sin candidatos observados | No surgieron candidatos para las tres muestras. Este resolver todavía no publica trazas por etapa, así que el smoke no permite separar una respuesta vacía, error HTTP o fallo de parseo. | Mantener opt-in y mejorar instrumentación antes de declarar causa raíz. Comparar con steveyout/youplex no garantiza que el backend público acepte tráfico de Actions. |
| **CineCalidad** | Sin HLS verificado | La API de búsqueda encuentra coincidencias; se obtienen 2 candidatos para cada película, pero ninguno pasa verificación. | Mantener opt-in. Los proyectos de referencia usan otros dominios/espejos; no migrar el dominio sin evidencia de que sea el mirror correcto. |
| **PelisJuanita** | Sin HLS verificado | La API encuentra título, ficha y episodios. El player asociado de VideoApp responde con página HTML, pero no se extrae un medio verificable. | Mantener opt-in; el catálogo funciona y el problema observable está en el reproductor, no en la búsqueda. |
| **LaMovie** | Sin HLS verificado | La API encuentra películas y episodio; entrega candidatos de reproductor, 0 HLS verificados. | Mantener opt-in. No trasplantar el endpoint del worker LaMovieBot: es distinto del frontend `lamovie.org`. |
| **VideoApp** | Sin HLS verificado | El player TMDB responde HTTP 200 y devuelve 1 candidato por muestra; 0 HLS verificados. Vimeos responde «Loading video» sin medios en la observación pública. | Mantener opt-in como proveedor independiente; el extractor Vimeos sí conserva sus pruebas locales, pero falta reproducción live. |
| **VideoAPI** | Sin HLS verificado | Mismo patrón de player HTTP 200, 1 candidato por muestra y 0 HLS verificados; sus páginas apuntan a Vimeos. | Mantener opt-in. Contrato de ruta y formulario Vimeos probado localmente; no se ha demostrado que los enlaces live sean reproducibles desde Actions. |
| **VidRift** | Bloqueado en la muestra | Tanto embed como `/api/boot` responden HTTP 403 para películas y serie. | Mantener opt-in; un 403 de datacenter no distingue bloqueo de red de cambio permanente del proveedor. |
| **GanoVideo** | Bloqueado en la muestra | Las búsquedas respondieron HTTP 403 para las tres muestras. | Mantener opt-in; no eliminar por bloqueo de la IP de Actions. |
| **DramaFun** | Sin resultados útiles | No se encontraron candidatos para las películas ni el capítulo de serie; la instrumentación no ofrece detalle suficiente para identificar si faltan títulos o rutas. | Mantener opt-in; revisar con una novela/título conocido por el sitio y añadir trazas antes de cambiar la extracción. |
| **AnimeFLV** | Sin resultados útiles | La muestra `Dan Da Dan S1E2` dio 0 candidatos, pero el adaptador no expone traza al smoke actual. | Mantener opt-in. No confundir «0 candidatos observados» con prueba de que el sitio esté caído; falta instrumentación y un título de control que se sepa indexado. |
| **AnimeAV1** | **HLS verificado** | `Dan Da Dan S1E2`: 7 candidatos; 2 streams HLS pasaron la verificación. | Mantener activo para anime; es la evidencia positiva más clara de esta corrida. |

### Adaptadores retirados

- **FlixHQ**: retirado en `a81dffd`. La búsqueda live en Chromium dio HTTP 200, pero solo una página genérica, 0 fichas y ninguna solicitud de datos adicional; los mirrors expiraron. No se alcanzaban AJAX ni reproductores.
- **PelisForte**: retirado en `5104fbc` porque el catálogo observado era principalmente enlaces de descarga, sin un contrato de streaming que el addon pudiera resolver.

## Recomendaciones

1. Mantener activos únicamente Pelis182 y AnimeAV1; Pelis182 está acreditado aquí para **películas**, y AnimeAV1 para **anime**. No interpretar eso como cobertura de series generales.
2. Mantener los demás adaptadores desactivados por defecto: la muestra actual no confirma HLS final para ellos. No eliminarlos aún cuando la traza muestra un sitio, catálogo, reproductor o protección que puede variar por red.
3. Priorizar nueva investigación en los adaptadores que sí llegan a reproductores (SpinFlix, Cuevana3, FanPelis, CineCalidad, PelisJuanita, LaMovie, VideoApp y VideoAPI). Distinguir respuesta HTML/JSON real de enlaces caducados o reproductores que requieren navegador antes de retocar parsers.
4. Añadir observabilidad por etapa a AnimeAV1, AnimeFLV, Pelis182, Youplex y LaMovie (o hacer que sus capas inferiores reenvíen `observe`). La ausencia de traza no debe ocultar si hubo error de transporte, cero fichas o fallo de extracción.
5. Revalidar con más de un título y, cuando sea posible, desde la red de despliegue. Un smoke en GitHub Actions no es sustituto de esa comprobación.
