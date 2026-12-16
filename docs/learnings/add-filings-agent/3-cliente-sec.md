# 3. Cliente de la SEC y caché

## Qué se hizo

Armé todo lo que trae datos de la SEC, sin normalizarlos todavía (eso es la sección 4):

- `lib/env.ts`: `MODEL_FILINGS`, `FILINGS_SOURCE` (`live` o `fixtures`) y `SEC_USER_AGENT`, que pasó a ser una variable secreta. `lib/llm/models.ts` suma `getFilingsModel()`.
- `lib/filings/source/`:
  - `types.ts`: el contrato de la fuente: `tickerMap()` y `companyFacts(cik)`.
  - `ticker-map.ts`: el parseo del mapa ticker → CIK y `lookupCompany`.
  - `sec.ts`: el cliente HTTP de la SEC.
  - `rate-limit.ts`: el limitador de 5 pedidos por segundo.
  - `cache.ts`: la caché con TTL, LRU y single-flight.
  - `fixtures.ts` y `index.ts`: la fuente sin red y la que elige entre las dos.
- `scripts/gen-sec-fixtures.mjs` y `evals/fixtures/sec/`: los datos reales recortados para tests y evals.

Una consulta va a seguir este camino (la herramienta que lo conecta llega en la sección 5):

```
ticker validado ──► mapa de tickers (caché 24 h) ──► ¿está? ─ no ─► NOT_FOUND, sin más pedidos
                                                      │ sí: CIK del mapa
                                                      ▼
                          caché de empresas (12 h, 50) ─ acierto ─► mismo resultado, mismo fetchedAt
                                                      │ falta o venció
                                                      ▼
                          limitador (turno cada 200 ms) ──► GET data.sec.gov/…/CIK##########.json
```

## Conceptos clave

### User-Agent y el límite de la SEC

El **User-Agent** es un header HTTP en el que el cliente dice quién es. Los navegadores mandan algo como "Mozilla/5.0…". La SEC pide a los programas que manden un nombre y un email de contacto, para poder avisar si un cliente se porta mal. Si no lo mandás, responde 403.

También pide **no pasar de 10 pedidos por segundo**. Por eso el cliente tiene un limitador. El User-Agent lleva un email, que es un dato personal, así que lo traté como una clave: está en `SECRET_ENV_VARS` (la máscara de Langfuse lo reemplaza si aparece), el log del cliente nunca incluye headers ni URLs, y un test comprueba que el valor no está en ningún log ni resultado.

### Token bucket (balde de fichas)

Es la forma más común de limitar la velocidad de algo. Imaginá un balde:

- Adentro hay **fichas**, hasta una capacidad máxima.
- El balde se **rellena solo**, a velocidad fija: acá 5 fichas por segundo, o sea una cada 200 ms.
- Cada pedido a la SEC **gasta una ficha**. Si no hay, espera a que llegue la próxima.

La capacidad dice cuántos pedidos pueden salir "de golpe" después de un rato sin uso. Elegí **capacidad 1**. Con capacidad 5, después de un rato quieto saldrían 5 juntos y, antes de que pase un segundo, 4 o 5 más del relleno: 9 o 10, el tope de la SEC. Con capacidad 1 nunca salen más de 5 en un segundo.

Dos detalles de la implementación:

- **El saldo puede quedar negativo.** Si llegan 12 pedidos juntos, cada uno "reserva" su ficha futura: el primero sale ya, el segundo espera 200 ms, el tercero 400 ms y así. Salen en fila, en vez de despertarse todos a la vez y pelearse por la misma ficha.
- **Si la espera supera el timeout (10 s), no reserva.** Devuelve `RATE_LIMITED` sin llamar a la SEC.

El balde es uno solo para todo el proceso (vive en `globalThis`, como el tracing). Así lo comparten todas las consultas, incluso si Next recarga el módulo en desarrollo.

### Caché con TTL y LRU

Una **caché** guarda el resultado de algo caro (bajar 3,7 MB de la SEC) para no repetirlo. Tiene que responder dos preguntas: cuándo deja de servir un dato y qué hacer cuando se llena.

- **TTL** (*time to live*, tiempo de vida): cada entrada vence un tiempo fijo después de guardarse. Las empresas duran 12 h y el mapa de tickers 24 h. Los filings cambian unas pocas veces por trimestre, y cada dato muestra su fecha de presentación, así que un dato de hasta 12 h está bien.
- **LRU** (*least recently used*, el usado hace más tiempo): como mucho hay 50 empresas. Si entra una más, sale la que se usó hace más tiempo. Lo implementé con un `Map` de JavaScript, que recuerda el orden en que se insertaron las claves. "Usar" una entrada es sacarla y volver a ponerla, así queda al final; la primera del `Map` es siempre la candidata a salir.

Además:

- **Solo se guardan éxitos.** Un 429 o un timeout no se cachean, así el próximo pedido reintenta.
- **Un acierto devuelve el resultado original**, con su `fetchedAt`. Así la procedencia dice cuándo se pidió el dato a la SEC, no cuándo se leyó de la caché.
- **Por empresa se va a guardar el dataset ya normalizado**, que pesa unos KB, y no el JSON crudo de varios MB. Por eso `cache.ts` es genérico: el valor lo define la herramienta en la sección 5.

### Single-flight

Es evitar pedidos duplicados **mientras** algo se está cargando. Sin esto, si dos consultas por AMD llegan casi juntas, las dos ven la caché vacía y las dos bajan los 3,7 MB.

Con single-flight, la caché guarda también las cargas en curso. La primera consulta empieza la carga y deja su promesa en `inFlight`. La segunda encuentra esa promesa y la espera en lugar de pedir de nuevo. Cuando termina, las dos reciben el mismo resultado y la promesa se borra de `inFlight`, también si falló.

### Por qué en memoria

Estaba decidido en el design (Decisión 6). No suma dependencias, se prueba fácil y alcanza mientras la app no esté desplegada. Lo malo: se pierde al reiniciar `next dev`, y en serverless cada instancia tendría la suya. Pasar a Postgres sería otra implementación de `TtlCache` con la misma interfaz.

### Fixtures recortados con señuelos

Un **fixture** es un dato fijo guardado en el repo para que los tests y las evals corran sin red y siempre con lo mismo. Los de la SEC son datos reales, recortados:

- solo las etiquetas que va a usar el mapa de métricas, más las que necesita la clasificación de bancos;
- solo facts que terminan desde el 2020-01-01: dos años antes de la ventana del agente (2022), así cada período tiene en los fixtures la misma base de crecimiento y los mismos operandos de derivación que en vivo;
- con la forma exacta de la SEC, así el modo fixtures pasa por el mismo parseo que el modo en vivo.

Un **señuelo** es un dato que está ahí para que el código lo ignore o no lo confunda. La tentación al recortar es dejar solo "lo que se usa", pero entonces las trampas de la exploración desaparecen y los tests que las prueban pasan sin probar nada. Un test de "los `DEF 14A` se ignoran" sobre un fixture sin `DEF 14A` siempre pasa, aunque el filtro no exista. Por eso el recorte conserva a propósito:

| Señuelo | Trampa que mantiene viva |
|---|---|
| `RevenueFromContractWithCustomerExcludingAssessedTax` de SOFI (163,4 M en el Q3 2026) | usar la etiqueta de ingresos de una empresa estándar en un banco da un número creíble y 9 veces más chico que los 1.385,1 M reales |
| `InterestIncomeExpenseNet` de AMD | AMD tiene intereses netos y no es un banco |
| `NetIncomeLossAvailableToCommonStockholdersBasic` de SOFI | un segundo "ingreso neto" que no es la ganancia neta |
| `NetIncomeLoss` de `DEF 14A` en SOFI y ELF | mismo período que el 10-K, presentado después: sin filtrar por formulario, "el más reciente" sería el `DEF 14A` |
| Ingresos de AMD del Q2 2025 en dos 10-Q, y trimestres de ELF en varios 10-K | los comparativos repetidos, con `fy` distinto en cada copia |

El script verifica la lista de señuelos después de recortar y falla si falta alguno, y `fixtures.test.ts` vuelve a verificarlos sobre los archivos del repo.

Pesos:

| Archivo | Recortado | Original |
|---|---:|---:|
| `company_tickers.json` | 0,3 KB (3 empresas) | 791 KB (10.338) |
| `companyfacts/CIK0000002488.json` (AMD) | 135,5 KB (831 facts) | 3,7 MB (24.249) |
| `companyfacts/CIK0001818874.json` (SOFI) | 140,5 KB (852 facts) | 1,8 MB (11.315) |
| `companyfacts/CIK0001600033.json` (ELF) | 189,6 KB (1.200 facts) | 2,2 MB (15.107) |

Cada fact va en una línea: así, si se regeneran los fixtures, el diff muestra qué dato cambió.

## Decisiones

- **El CIK es un tipo marcado** (`Cik`), como el `Ticker`. Solo sale de parsear el mapa de la SEC, y `companyFacts` solo acepta ese tipo. Así, que la URL lleve únicamente un CIK del mapa lo garantiza el compilador, no una convención.
- **El mapa vuelve parseado y companyfacts crudo.** El mapa decide qué CIK entra en una URL, así que su parseo vive en un solo lugar y lo usan las dos fuentes. companyfacts lo normaliza la sección 4, igual en vivo que con fixtures.
- **Un 404 del mapa no es `NOT_FOUND`.** En companyfacts, 404 quiere decir "empresa sin XBRL". En el mapa quiere decir que el archivo no está donde debería: es la fuente la que falla (`UPSTREAM_UNAVAILABLE`), no el ticker.
- **`BRK-B` → `BRK.B`.** La SEC escribe las clases de acciones con guion y la app con punto. En el mapa real hay 527 tickers con guion. Ninguno está repetido, y uno solo (`NE-WTA`, un warrant) no es un ticker válido para la app y se descarta.
- **`fetchedAt` se toma después de esperar el turno**, porque es el momento real del pedido.
- **Tiempo virtual en los tests.** El limitador y la caché reciben el reloj y la función de espera por parámetro. Los tests avanzan un reloj falso, así una ráfaga de 2,2 s se prueba en milisegundos y con tiempos exactos (0, 200, 400… ms).

## Problemas

- **El timeout no dejaba terminar un test.** `AbortSignal.timeout` usa un timer que no mantiene vivo el proceso, y el runner de tests cortaba antes de que venciera. En el test agregué un `setTimeout` normal mientras espera el corte.
- **El formateo del script dejaba los facts como texto.** Para escribir un fact por línea, reemplazaba cada fact por un marcador con el carácter `\u0000` y después lo volvía a poner. `JSON.stringify` escapa ese carácter, así que el reemplazo nunca encontraba el marcador. El chequeo de señuelos del script pasó igual, porque mira los datos en memoria, pero `fixtures.test.ts` falló al leer los archivos. Cambié el marcador por texto plano y el script ahora comprueba que el JSON escrito, parseado, sea idéntico a los datos recortados.
- **AMD no tiene facts de `DEF 14A`.** El script fallaba buscando ese señuelo en AMD. No era el recorte: companyfacts de AMD no trae ninguno. Al revisar SOFI y ELF encontré por qué importan: repiten la ganancia neta anual con el mismo `start`/`end` que el 10-K y una fecha de presentación posterior. Sin filtro por formulario, la deduplicación elegiría el `DEF 14A`. Hoy el valor coincide, pero la procedencia (documento y formulario) sería la equivocada. El chequeo quedó en SOFI y ELF, y verifica justamente eso.
- **Los datos se bajaron el 2026-12-10 y la fecha de referencia es el 2026-12-09.** El último filing incluido es del 2026-11-05, así que son los mismos datos que había el 9. `fetchedAt` de los fixtures es el momento real de la descarga.

## Para recordar

- Un limitador se juzga por el peor segundo, no por el promedio: con capacidad 5 y relleno de 5/s, el promedio es 5/s pero el peor segundo junta 9 o 10 pedidos.
- Un fixture recortado tiene que conservar las trampas que se quieren probar. Si no, el test pasa porque la trampa desapareció, no porque el código la esquiva.
