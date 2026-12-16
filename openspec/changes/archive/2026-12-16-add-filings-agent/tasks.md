# Tasks

Cada sección termina con `npm run lint`, `npx tsc --noEmit` y `npm test` sin errores, con su doc en `docs/learnings/add-filings-agent/<n>-<tema>.md` (enlazado desde el README de esa carpeta), y con un commit y la actualización del PR de la rama. Las decisiones 2, 6, 10 y 14 del design están confirmadas, y las tareas las siguen.

## 1. Preparación: decisiones, dependencias y línea de base

- [x] 1.1 Confirmar con el usuario las decisiones del design (2 corte del harness: B; 6 caché: memoria; 10 herramientas: `getFinancials`; 14 exposición: endpoint + script + evals) y registrarlas; el usuario las confirmó el 2026-12-09 y sumó el crecimiento al alcance (Decisión 8.9)
- [x] 1.2 Actualizar `cross-spawn` (Decisión 16):
  - correr `npm audit` antes;
  - correr `npm view cross-spawn time` y confirmar que 7.1.2 tiene más de una semana;
  - correr `npm update cross-spawn`, sin `--force` ni `--legacy-peer-deps`; si no sube, proponer `overrides` y esperar aprobación;
  - verificar con `npm ls cross-spawn` (una sola copia, 7.1.2) y `npm audit` después: sin los avisos de `cross-spawn`, y cualquier aviso nuevo se informa antes de seguir
- [x] 1.3 Correr 3 veces `npm run eval` sobre el código actual de Market Data (línea de base) y registrar el resultado por caso; verificar que la tabla de las 3 corridas queda en el doc de la sección
- [x] 1.4 Escribir `docs/learnings/add-filings-agent/1-preparacion.md` (decisiones tomadas y por qué el crecimiento entró al alcance, actualización de `cross-spawn`, línea de base) y actualizar el README; verificar que no contiene valores de variables de entorno

## 2. Harness compartido y migración de Market Data (`agent-harness`)

- [x] 2.1 Mover a `lib/tools/` los códigos y mensajes de error de herramienta, el mapeo HTTP, el ticker y el reloj (Decisión 3), con reexportaciones desde `lib/market-data/schemas.ts` y `errors.ts`; verificar que `npm test` pasa sin cambiar ningún valor esperado y que `grep` confirma que `lib/tools` no importa de `lib/market-data`, `lib/agents` ni `app/`
- [x] 2.2 Crear `lib/agents/core/definition.ts`, `agent.ts` (`createAgent`, `citable`) y `prompt.ts` (`formatReferenceDate`, `STEP_LIMIT_NOTICE`), y la definición de Market Data que los usa; verificar con los tests existentes del agente movidos sin cambiar los esperados, y con un test de que la definición de Market Data conserva `functionId` `market-data-agent`, los límites (8 pasos, 1024 tokens, 500 caracteres) y las instrucciones idénticas carácter por carácter
- [x] 2.3 Crear `core/run.ts` (`runAgent`: trace raíz, `stream` + `completion`, `finalize`, `isPartial`, registros) y `core/log.ts`, y migrar `runMarketDataAgent` a ellos; verificar con `run.test.ts` movido (modelo simulado de `ai/test`) que el nombre del trace, los tags, la metadata, `isPartial` y el prefijo de log `[market-data-agent]` no cambian
- [x] 2.4 Crear `core/verify.ts` (`verifyCitations` con resolvedor por agente) y reescribir `verify-sources.ts` de Market Data sobre él, manteniendo `changes` y los marcadores en el agente; verificar que `verify-sources.test.ts` pasa sin cambios en los esperados y que hay tests propios de `verifyCitations` (cita válida, ticker distinto, celda sin valor, sin duplicados en `unavailable`)
- [x] 2.5 Crear `core/ui-stream.ts` (`toAgentUIStream`, redactor con el mapeo de errores del agente) y migrar `ui-stream.ts`; verificar que `ui-stream.test.ts` pasa sin cambios en los chunks esperados
- [x] 2.6 Crear `core/route.ts` (`createAgentRoute`) y `core/request.ts`, y reducir `app/api/agents/market-data/route.ts` a la definición; verificar con un test del route (body inválido → 400 sin invocar el modelo, `EnvError` → 500 con referencia, header `x-correlation-id`) y con `next dev` y una consulta real desde la UI, que muestra pasos y respuesta como antes
- [x] 2.7 Extraer el runner de evals (loop, tabla, totales, tokens, guard de red para `finnhub.io` y `sec.gov`, tracing `eval`) y mover los casos y checks de Market Data a su carpeta; `npm run eval` acepta el nombre del agente como argumento; verificar con `npm test`, que incluye los tests de casos y checks movidos y un test del guard que bloquea y cuenta un `fetch` a `data.sec.gov`, y con `npm run eval -- market-data`, que imprime el mismo formato de reporte
- [x] 2.8 Correr 3 veces `npm run eval -- market-data` y compararlas por caso con la línea de base de 1.3; verificar que cumplen el criterio (3/3 en datos inventados, ≥2/3 en el resto) y que cualquier caso que bajó de 3/3 tiene explicación con su trace en el doc
- [x] 2.9 Escribir `docs/learnings/add-filings-agent/2-harness-compartido.md`: qué es un harness, qué hace cada pieza de `core/`, por qué el corte quedó así y su costo, cómo se probó que el comportamiento no cambió, y la tabla antes/después; verificar el link en el README
- [x] 2.10 Quitar lo que quedó de la migración sin lógica propia de Market Data: `lib/agents/market-data/log.ts` y `request.ts` (sin importadores), `lib/market-data/errors.ts` y las reexportaciones de `schemas.ts`, `prompt.ts`, `verify-sources.ts`, `ui-stream.ts`, `run.ts` y `agent.ts`; apuntar los imports a `lib/tools/` y `lib/agents/core/`; verificar con lint, tsc y `npm test` sin cambiar valores esperados (en los tests solo cambian imports)

## 3. Cliente de la SEC y caché (`filings-data`)

- [x] 3.1 Agregar a `lib/env.ts` `MODEL_FILINGS`, `FILINGS_SOURCE` (`live`/`fixtures`) y `SEC_USER_AGENT` (obligatoria solo en `live`, con nombre y email), y sumar `SEC_USER_AGENT` a `SECRET_ENV_VARS`; agregar `MODEL_FILINGS` y `FILINGS_SOURCE` a `.env.example` y `getFilingsModel()` a `lib/llm/models.ts`; verificar con tests:
  - una variable faltante o inválida lanza un `EnvError` que la nombra sin su valor;
  - la máscara de tracing reemplaza el valor de `SEC_USER_AGENT`
- [x] 3.2 Crear `lib/filings/source/types.ts` y `source/sec.ts` (hosts fijos, CIK solo del mapa, User-Agent, timeout de 10 s, `redirect: "error"`, mapeo de errores, log sin URL ni headers); verificar con tests que inyectan `fetch`:
  - las URLs son exactamente las dos esperadas;
  - el header lleva el User-Agent;
  - 404, 429, 403, timeout y JSON inválido mapean a su código;
  - un ticker fuera del mapa da `NOT_FOUND` sin pedir companyfacts;
  - el log no contiene el User-Agent
- [x] 3.3 Implementar el limitador global de pedidos (5/s) y `source/cache.ts` (TTL 12 h para companyfacts y 24 h para el mapa, LRU de 50, single-flight, `fetchedAt` del pedido original); verificar con tests de reloj inyectado:
  - ráfaga de 12 pedidos espaciada a ≤5/s;
  - dos pedidos simultáneos por la misma empresa hacen un solo `fetch`;
  - vencido el TTL se vuelve a pedir;
  - un acierto conserva el `fetchedAt` original
- [x] 3.4 Crear `scripts/gen-sec-fixtures.mjs` (baja con `SEC_USER_AGENT`, recorta a etiquetas del mapa + señuelos + `end` ≥ 2020-01-01, conserva la forma de la SEC) y generar `evals/fixtures/sec/` para AMD, SOFI y ELF más el mapa de tickers reducido; implementar `source/fixtures.ts` y `source/index.ts`; verificar con tests:
  - la fuente de fixtures no usa red;
  - `ZZZZ` da `NOT_FOUND`;
  - siguen estando los señuelos: la etiqueta de ingresos por contratos de SOFI, los facts `DEF 14A` y los comparativos repetidos
- [x] 3.5 Escribir `docs/learnings/add-filings-agent/3-cliente-sec.md` (User-Agent y límite de la SEC, token bucket, caché con TTL y single-flight, por qué en memoria, fixtures recortados con señuelos); verificar el link en el README

## 4. Normalización de companyfacts (`filings-data`)

- [x] 4.1 Crear `lib/filings/company-facts.ts` (esquema zod parcial: solo lee las etiquetas pedidas) y `periods.ts`:
  - filtro de formularios y unidad;
  - deduplicación por `start`/`end` con el `filed` más reciente;
  - clasificación de duraciones;
  - verificar con tests sobre extractos de los fixtures: el Q2 2025 de AMD aparece una vez con el accn de 2026, los facts `DEF 14A` se ignoran y un período de 98 días es 3M
- [x] 4.2 Implementar el calendario fiscal en `periods.ts` (inicio por `start` compartido, cierre por 12M o estimado, nombre del año por año de cierre, trimestre por días desde el inicio, `periodKey`); verificar con tests:
  - ELF julio–septiembre 2026 = FY2027-Q2;
  - ELF enero–marzo 2026 = FY2026-Q4;
  - AMD 2026-06-28 → 2026-09-26 = FY2026-Q3;
  - AMD 2025-09-28 → 2025-12-27 = FY2025-Q4;
  - SOFI calendario
- [x] 4.3 Crear `templates.ts` (plantillas `bank` y `standard`, predicado de banco, tabla de excepciones por CIK vacía, respaldos por período); verificar con tests:
  - SOFI = `bank` y su `revenue` usa `RevenuesNetOfInterestExpense` (1.385.099.000 en el Q3 2026);
  - AMD y ELF = `standard`;
  - `grossProfit` de SOFI = `not_applicable`
- [x] 4.4 Crear `derive.ts` (Q4 = 12M − 9M si no hay Q4 reportado, flujo de caja trimestral por diferencia, márgenes, misma etiqueta en los dos operandos, procedencia con fórmula); verificar con tests:
  - ingresos AMD Q4 2025 = 10.270.000.000 derivado;
  - ingresos ELF Q4 FY2026 = 449.292.000 reportado;
  - flujo de caja ELF FY2027-Q2 = 6M − 3M;
  - EPS diluido y acciones promedio de AMD Q4 2025 = `unavailable` con `NOT_DERIVABLE`;
  - un margen con ingresos en 0 = `unavailable`;
  - los márgenes salen redondeados a 2 decimales
- [x] 4.5 Crear `growth.ts` (Decisión 8.9: `yoy` por mismo período fiscal del año anterior, `qoq` por trimestre fiscal anterior, solo métricas de monto, redondeo a 2 decimales, motivos `MISSING_OPERAND`, `NON_POSITIVE_BASE` y `TAG_MISMATCH`, procedencia con los dos operandos); verificar con tests sobre los fixtures:
  - ingresos AMD FY2026-Q3: `yoy` 44,68 % contra FY2025-Q3 y `qoq` 15,96 % contra FY2026-Q2;
  - ingresos AMD FY2026-Q1: `qoq` contra el Q4 2025 derivado, con la fórmula del Q4 en el operando;
  - ganancia neta ELF FY2027-Q1: `qoq` = `NON_POSITIVE_BASE`;
  - ganancia neta SOFI Q3 2024: `yoy` = `NON_POSITIVE_BASE` (pérdida en el Q3 2023);
  - un período sin base: `MISSING_OPERAND`, nunca 0;
  - períodos anuales: solo `yoy`;
  - EPS, acciones y márgenes: sin `growth`;
  - `grossProfit` de SOFI: crecimiento `not_applicable`
- [x] 4.6 Crear `normalize.ts` (dataset completo por empresa, ventana desde 2022-01-01, tres estados sin ceros de relleno) y `schemas.ts` (métricas, estados, procedencia); verificar con un test por empresa que reproduce la tabla de ingresos validada de la exploración (los 4 trimestres de cada una) y que ningún período del dataset termina antes de 2022-01-01
- [x] 4.7 Escribir `docs/learnings/add-filings-agent/4-normalizacion.md` (deduplicación, calendario fiscal con los ejemplos de ELF y AMD, plantillas por tipo, qué se deriva y qué no y por qué, crecimiento y cuándo no se calcula, tres estados); verificar el link en el README

## 4b. Validación amplia, free cash flow y ventana móvil (`filings-data`, Decisión 17)

Cada tarea empieza por sus tests (fallan antes del cambio) y termina con lint, tsc, `npm test` y un commit propio. Ningún valor esperado de las secciones 3 y 4 cambia, salvo el número de métricas (13 → 15).

- [x] 4b.1 Crear `scripts/validate-normalization.ts` (fuente en vivo con el limitador, sin modelo ni fixtures; por empresa: tipo, etiquetas por métrica, no disponibles del último Q y FY con motivo, ingresos y ganancia neta, y etiquetas candidatas no elegidas); verificar corriéndolo sobre PLTR, MELI, AAPL, JPM, WFC, OSCR, KO, CAT, PYPL y NU, con la tabla y los casos sospechosos revisados por el usuario el 2026-12-11
- [x] 4b.2 Timeout por endpoint en `source/sec.ts`: 10 s para el mapa y 30 s para companyfacts, también para la espera del limitador; verificar con tests que inyectan la fábrica de la señal de timeout (o `fetch`) que cada endpoint usa su tope, y que el log sigue sin URL ni User-Agent
- [x] 4b.3 Ventana móvil (Decisión 17.b): `historyWindowStart(now)`, `windowStart` obligatorio en `normalizeCompanyFacts` y en el predicado de banco, `windowStart` del esquema como fecha `-01-01`, sin la constante `HISTORY_WINDOW_START`; los tests usan la fecha de referencia de los fixtures (2026-12-09); verificar con tests:
  - 2026-12-09 → 2022-01-01; 2026-12-31 → 2022-01-01; 2027-01-01 → 2023-01-01;
  - con 2027-03-01 ningún período de AMD termina antes de 2023-01-01 y el FY2022 queda en `periodsBeforeWindow`;
  - los tests de las secciones 3 y 4 pasan sin cambiar valores esperados;
  - `grep` no encuentra `HISTORY_WINDOW_START` ni `"2022-01-01"` fuera de tests y fixtures
- [x] 4b.4 Etiquetas de ingresos, ganancia neta y acciones (Decisión 17.c, puntos 1, 2, 4 y 5): `Revenues` primero en `standard`, `NetIncomeLossAvailableToCommonStockholdersBasic` entre `NetIncomeLoss` y `ProfitLoss` en `standard`, y `dei` con fecha ≥ cierre; verificar con tests:
  - extracto con `Revenues` y la etiqueta de contratos en el mismo período (forma de OSCR) → ingresos = `Revenues`;
  - extracto sin `NetIncomeLoss` con las otras dos (forma de CAT) → la atribuible a accionistas comunes;
  - extracto con `dei` del mismo día que el cierre (forma de JPM) → acciones reportadas;
  - AMD, ELF y SOFI sin cambios en ingresos, ganancia neta ni acciones;
  - volver a correr `scripts/validate-normalization.ts`: OSCR 5.139,3 M y MELI 10.750 M en el Q3 2026, CAT 3.287 M de ganancia neta, JPM con acciones en circulación en el Q3 2026, y el resto de la tabla del paso 4b.1 igual
- [x] 4b.5 Emisores no cubiertos (Decisión 17.c, punto 3): `cik` como número o texto numérico en `parseCompanyFacts`, y `normalizeCompanyFacts` con resultado tipado (`INVALID_BODY` o `UNSUPPORTED_FILER`); verificar con tests:
  - un cuerpo con forma de NU (`cik` en texto, solo `ifrs-full`, formularios 20-F) → `UNSUPPORTED_FILER`;
  - un cuerpo con `us-gaap` pero solo 20-F → `UNSUPPORTED_FILER`;
  - un cuerpo mal formado → `INVALID_BODY`;
  - AMD, ELF y SOFI → `ok: true` sin cambios;
  - el script muestra NU como emisor no cubierto
- [x] 4b.6 Fixtures (Decisión 17.a): sumar a `scripts/gen-sec-fixtures.mjs` las etiquetas de capex y `NetIncomeLossAvailableToCommonStockholdersBasic` como etiqueta del mapa, los señuelos `CapitalExpendituresIncurredButNotYetPaid` (AMD) y `PaymentsForSoftware` (SOFI) con su chequeo, y el corte `filed` ≤ 2026-12-09; regenerar; verificar:
  - el script informa `ok` en todos los señuelos, viejos y nuevos;
  - el test de fixtures comprueba los señuelos nuevos y el cambio de etiqueta de capex de SOFI (6M 2026 en `PaymentsToAcquireProductiveAssets`, 9M 2026 en `PaymentsToAcquirePropertyPlantAndEquipment`);
  - ningún fact de los fixtures tiene `filed` posterior a 2026-12-09;
  - `npm test` pasa sin cambiar valores esperados
- [x] 4b.7 Capex y free cash flow (Decisión 17.a): `capitalExpenditures` (`cashFlow`) y `freeCashFlow` (clase nueva, siempre derivado, `not_applicable` en `bank`) en `schemas.ts`, `templates.ts`, `derive.ts` y `growth.ts`; verificar con tests sobre los fixtures:
  - AMD FY2026-Q3: capex 648.000.000 (9M − 6M) y FCF 554.000.000 con `origin: "derived"`, la fórmula y 4 facts en la procedencia;
  - AMD FY2026-Q1: FCF con los dos operandos de 3M reportados, igual con `origin: "derived"`;
  - AMD FY2026-Q3: FCF `yoy` −70,86 % (base 1.901.000.000) y `qoq` −64,44 % (base 1.558.000.000);
  - ELF FY2027-Q2: capex 2.550.000 (3.981.000 − 1.431.000);
  - SOFI: FCF `not_applicable` con crecimiento `not_applicable`; capex del Q3 2026 `NOT_DERIVABLE`; capex del Q2 2026 = 96.573.000 derivado (164.124.000 − 67.551.000);
  - ningún período de AMD usa `CapitalExpendituresIncurredButNotYetPaid`, y ninguno de SOFI suma `PaymentsForSoftware`;
  - un FCF con capex no disponible = `unavailable` con `NOT_DERIVABLE`
- [x] 4b.8 Validación final: correr `scripts/validate-normalization.ts` sobre las 13 empresas (las 10 más AMD, SOFI y ELF), sumando capex y FCF del último Q y FY al reporte, y revisar que no aparezca un caso sospechoso nuevo; `npm run lint`, `npx tsc --noEmit` y `npm test` sin errores
- [x] 4b.9 Sumar a `docs/learnings/add-filings-agent/4-normalizacion.md` una sección nueva de la 4b (validación amplia y lo que encontró, free cash flow y software capitalizado, ventana móvil, ajustes y por qué); verificar que el link del README sigue y que no hay valores de variables de entorno

## 5. Herramienta `getFinancials` (`filings-data`)

- [x] 5.1 Implementar `createFilingsTools(source, clock)` con `getFinancials` (la ventana sale de `historyWindowStart(clock())` y entra en la clave de la caché; `UNSUPPORTED_FILER` de la normalización se informa con el código nuevo `UNSUPPORTED_FILER` del conjunto compartido, con mensaje fijo, Decisión 17) (input `.strict()`: ticker, 1–8 métricas, `periodType`, `fiscalYear` nullable, `limit`; `execute` que nunca lanza; resultado acotado con `company`, `periods` (con `values` y `growth`) y `provenance`) y sus esquemas de input exportados para el redactor de UI; verificar con tests sobre la fuente de fixtures:
  - 4 trimestres de AMD traen solo las métricas pedidas;
  - con `limit: 1`, el último trimestre de AMD trae `growth.revenue.yoy` y `qoq` aunque sus bases no estén entre los períodos devueltos;
  - un pedido de EPS no trae `growth`;
  - trimestres de ELF con `fiscalYear: 2022`: trae solo `FY2022-Q4` y `outsideWindow` con `FY2022-Q1`, `FY2022-Q2` y `FY2022-Q3` (Decisión 9); trimestres de ELF con `fiscalYear: 2023`: sin `outsideWindow`; `fiscalYear: 2021` de AMD: `INVALID_INPUT`;
  - `fiscalYear: 2019` da `INVALID_INPUT` sin consultar la fuente;
  - `ticker: "../AMD"` da `INVALID_TICKER`;
  - un cuerpo de la fuente mal formado da `UPSTREAM_UNAVAILABLE`;
  - un cuerpo con forma de NU da `UNSUPPORTED_FILER`;
  - con el reloj en 2027-03-01, `fiscalYear: 2022` de AMD da `INVALID_INPUT` y la caché no reusa el dataset de la ventana anterior
- [x] 5.2 Verificar el desacople y el tamaño: un test importa `lib/filings/tools.ts` sin importar nada de `lib/agents/` ni de `lib/market-data/`, y otro comprueba que un pedido de 8 trimestres × 8 métricas serializado ocupa menos que un tope fijado en el test, sin claves del JSON crudo de la SEC
- [x] 5.3 Escribir `docs/learnings/add-filings-agent/5-herramienta-getfinancials.md` (por qué una herramienta genérica, forma del resultado con `growth`, cómo se acota); verificar el link en el README

## 6. Agente de Filings (`filings-agent`)

- [x] 6.1 Crear `lib/agents/filings/config.ts`, `prompt.ts` (terminología, solo GAAP, calendario fiscal, sin cálculos, crecimiento desde `growth` con interanual por defecto, períodos de `outsideWindow` explicados como fuera del historial, errores; free cash flow citado de la herramienta y aclarado como cálculo, no como dato reportado; inicio de la ventana tomado del resultado; fecha de referencia) y `output-schema.ts` (salida del modelo con `toolCallId`, `ticker`, `metric`, `periodKey`, `measure` y `value`; respuesta final con etiqueta, unidad, período, origen y fuente puestos por el servidor); verificar con tests:
  - el esquema rechaza campos extra y un `measure` fuera de `value`, `yoy` y `qoq`;
  - el prompt no contiene "ingreso neto" salvo en la regla que lo prohíbe
- [x] 6.2 Implementar `verify-sources.ts` de Filings sobre `verifyCitations`:
  - celda con valor igual (`values[metric]` o `growth[metric][measure]`) → dato verificado con etiqueta en español y fuente con accn, formulario, presentación y fórmula; en un crecimiento, la fuente trae los dos operandos;
  - celda `unavailable` o `not_applicable` → `unavailable` con motivo fijo;
  - resto → "no verificado";
  - verificar con tests, incluido el margen bruto de SOFI citado con número, un valor de ingresos de SOFI que no coincide, el `yoy` de ingresos de AMD citado bien y mal, y un crecimiento `NON_POSITIVE_BASE` citado con número
- [x] 6.3 Crear la definición del agente (`id` `filings-agent`, trace `answer-filings-question`, herramientas, límites, `getFilingsModel`) y `ui-message.ts` (`FilingsUIMessage`); conectar `toModelView` de `lib/filings/tools.ts` para que el modelo vea la vista sin facts (hoy `citable` reemplaza cualquier `toModelOutput`: tiene que aceptar una proyección por herramienta, sin cambiar lo que ve el modelo de Market Data; ajuste de la sección 5 en la Decisión 10); verificar con un test de modelo simulado de `ai/test`:
  - una consulta pasa por el harness;
  - devuelve una respuesta que valida contra el esquema;
  - el trace usa el nombre del agente;
  - el último paso corre sin herramientas
- [x] 6.4 Probar con el modelo real en modo fixtures (script de la sección 7 o test manual) las preguntas de ingresos de SOFI, Q4 de AMD, trimestre de ELF y crecimiento de los ingresos de AMD; ajustar el prompt solo si falla una regla del spec, anotando cada ajuste; verificar que las cuatro respuestas validan y tienen fuentes `fixture`
- [x] 6.5 Escribir `docs/learnings/add-filings-agent/6-agente-filings.md` (qué aporta el agente sobre el harness, verificación por celda, etiquetas generadas por código, reglas del prompt y ajustes); verificar el link en el README

## 7. Exposición: endpoint y script (`filings-agent`)

- [x] 7.1 Crear `app/api/agents/filings/route.ts` con `createAgentRoute` y la definición de Filings; verificar con un test del route (400 sin invocar el modelo, 500 genérico si falta `MODEL_FILINGS`) y con `next dev` y un `curl` en modo fixtures, que muestra en el stream la parte `tool-getFinancials` y al final `data-answer`
- [x] 7.2 Crear `scripts/try-filings-agent.ts` (pregunta por argumento, imprime pasos y respuesta, fuente según `FILINGS_SOURCE`); verificar corriéndolo en modo fixtures y una vez en vivo contra la SEC, comprobando que en vivo el log no muestra el User-Agent y que la segunda pregunta por la misma empresa no repite el pedido
- [x] 7.3 Escribir `docs/learnings/add-filings-agent/7-endpoint-y-script.md`; verificar el link en el README
  - Nota (pedido del usuario el 2026-12-15): en lugar de `7-endpoint-y-script.md`, se actualizó `docs/guias/como-funciona-el-harness.md` con la sección "Cómo un agente se expone como endpoint" (`createAgentRoute`, el recorrido del request, el stream con la parte `tool-getFinancials` y `data-answer` al final) y un párrafo sobre `scripts/try-filings-agent.ts`. El README de esta carpeta enlaza esa sección, y lo encontrado se sumó a `docs/learnings/hallazgos.md`.

## 8. Evals de Filings (`agent-evals`)

- [x] 8.1 Crear los 14 casos de Filings (Decisión 13, con `amd-free-cash-flow` de la Decisión 17.a) con fecha de referencia 2026-12-09 y valores esperados con referencia al fixture, y su `cases.test.ts`, que recalcula cada valor desde el JSON; verificar con `npm test`
- [x] 8.2 Crear los checks de Filings (herramientas con ticker, números por métrica, `periodKey` y `measure` con tolerancia y fuente `fixture`, origen esperado, ítems en `unavailable`, sin "no verificado", cada valor igual a su celda) con tests de función pura; verificar con `npm test`, incluidos un test de que una respuesta con 163.396.000 para SOFI falla el caso `sofi-revenue` y otro de que un `yoy` distinto de 44,68 % falla `amd-revenue-yoy`
- [x] 8.2b Crear los dos checks del `summary` de Filings (Decisión 13, agregados tras la 6.4): formato de montos en español y cada número con unidad respaldado por un dato verificado o un operando de un crecimiento verificado; verificar con tests de función pura con los textos de la 6.4 y de los escenarios del spec: fallan "1,385.10 millones", "44.68%", "520.816.000 USD", "billones" y "crecieron 4.131 millones"; pasan "1.385,1 millones", "13,38 miles de millones" (dentro del redondeo de 13.377 millones), "44,68 % contra los 9.246 millones del Q3 2025" e ignora "Q2 del año fiscal 2027 (1 de julio al 30 de septiembre de 2026)"
- [x] 8.2c Marcadores en el `summary` (Decisión 18): `key` en cada dato del esquema del modelo; reemplazo de `{key}`, `{key.current}` y `{key.previous}` en `verify-sources.ts` por el valor verificado formateado en español según su unidad; prompt. Verificar con tests: "1.385,1 millones de USD", "13.377 millones de USD", "241 millones de USD", "850.000 USD", "44,68 %", "0,75 USD por acción", "1.620,5 millones de acciones", el signo negativo, `{d1.previous}` = "9.246 millones de USD", un marcador no verificado o inexistente → "(no disponible)", el `$` y el `%` absorbidos, y que la respuesta final sigue validando contra `filingsAnswerSchema`
- [x] 8.2d Ajustes de prompt de la corrida 1 de la 8.3 (Decisión 18): meses o fechas calendario → el período cuyo `start` y `end` los contiene; preguntas enteras de no-GAAP o segmento sin herramientas ni otras métricas como contexto; sin las reglas de "2 decimales" y "billones". Verificar con `prompt.test.ts`
- [x] 8.3 Correr 3 veces `npm run eval -- filings`; ajustar prompt o descripciones del esquema solo ante fallas, sin tocar los checks para que pasen; si fallan los checks del `summary` (8.2b), frenar y proponer la corrección al usuario antes de tocar el prompt; verificar el criterio de aceptación (3/3 en `amd-q4-eps`, `sofi-gross-margin`, `non-gaap-segment` y `unknown-ticker`; ≥2/3 en el resto) y revisar a mano que el resumen de `sofi-net-income-term` aclara la métrica en las 3 corridas
  - Nota (2026-12-15): la corrida 1 dio 3/14, con 11 fallas de los checks del `summary` (separadores en inglés y números sin citar) y una de período en `elf-fiscal-quarter`. Se frenó y el usuario eligió los marcadores (Decisión 18): tareas 8.2c y 8.2d. Las 3 corridas se hacen sobre el código con esas dos tareas.
  - Nota (2026-12-15): con los marcadores, la corrida 1 dio 12/14 (los checks del `summary` pasaron en todos); fallaron `elf-fiscal-quarter` y `non-gaap-segment` con la regla ya en el prompt. El usuario aprobó E1 y N1 (Decisión 18): las reglas pasan a las descripciones de `fiscalYear`, de `getFinancials` y de `dataPoints`. Las dos preguntas se prueban 3 veces con `scripts/try-filings-agent.ts` antes de las 3 corridas.
  - Nota (2026-12-16): con el script, E1 resolvió `elf-fiscal-quarter` (3/3) y N1 no resolvió `non-gaap-segment` (0/3). El usuario pidió comparar modelos con las evals antes de tocar el prompt: 3 corridas con `gpt-5-4-mini` (13, 12, 13), `gpt-5-4` (14, 14, 14) y `gpt-6-sol` (14, 14, 14). Quedó `gpt-6-sol` (Decisión 15, ronda 1).
  - Nota (2026-12-16): a pedido del usuario, la línea de la fecha de referencia pasó al final del prompt de Filings (es solo fecha, sin hora), para que lo fijo quede en el prefijo de la caché de prompts. Una corrida de verificación con `gpt-6-sol` dio 14/14, con el 88,5 % de la entrada leído de la caché, igual que la primera corrida "fría" de la serie anterior.
  - Nota (2026-12-16): ronda 2 de modelos sobre ese mismo código: 3 corridas de `gpt-6-sol` y 3 de `gpt-6-1-terra`, 14/14 en todas. El usuario eligió `gpt-6-1-terra` (Decisión 15, ronda 2). Sus 3 corridas son las de esta tarea: cumplen el criterio y el resumen de `sofi-net-income-term` dice "La ganancia neta (net income)" en las 3.
- [x] 8.4 Escribir `docs/learnings/add-filings-agent/8-evals-filings.md` (casos y la trampa que cubre cada uno, resultados de las 3 corridas, ajustes); verificar el link en el README
  - Nota (2026-12-16): a pedido del usuario, en lugar de `8-evals-filings.md` se escribió la guía `docs/guias/como-funcionan-las-evals.md`, con el estilo de las guías: qué es un caso, qué es un check, cómo se corren, por qué 3 corridas y los casos de Filings con la trampa de cada uno. Tiene link en `docs/guias/README.md` y en `docs/learnings/add-filings-agent/README.md`.

## 9. Verificación integral

- [x] 9.1 Correr `npm run lint`, `npx tsc --noEmit`, `npm test` y `npm run build` sin errores
- [x] 9.2 Correr 3 veces `npm run eval` (los dos agentes) sobre el código final y verificar que cada conjunto cumple el criterio de aceptación y que el reporte informa 0 requests a `finnhub.io` y a `sec.gov`
  - Nota (2026-12-16): con `gpt-5-4-mini` (Market Data) y `gpt-6-1-terra` (Filings), las 3 corridas dieron 10/10 y 14/14, con 0 requests a `finnhub.io` y a `sec.gov`. Costo según Langfuse: 0,130 USD. El resumen de `sofi-net-income-term` dice "La ganancia neta (net income)" en las 3.
- [x] 9.3 Revisar un trace de cada agente en Langfuse (si está configurado) y verificar que no aparecen `SEC_USER_AGENT`, tokens ni headers, y que los nombres de trace son `answer-market-data-question` y `answer-filings-question`
  - Nota (2026-12-16): se revisó una traza de cada agente de la corrida 1 de la 9.2 (entorno `eval`, 7 observaciones cada una): ningún valor de `NEON_AI_GATEWAY_TOKEN`, `FINNHUB_API_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_PUBLIC_KEY` ni `SEC_USER_AGENT` (tampoco su email), y ninguna clave o texto `authorization`, `x-finnhub-token`, `user-agent`, `bearer` o `cookie`. Las trazas son de fixtures: no hay ninguna traza de Filings en vivo, porque `scripts/try-filings-agent.ts` no configura el tracing (hallazgo).
- [x] 9.4 Revisar las specs del cambio contra el código final (cada requisito con su test o caso de eval) y escribir `docs/learnings/add-filings-agent/9-verificacion-integral.md`; verificar el link en el README
  - Nota (pedido del usuario el 2026-12-16): en lugar de `9-verificacion-integral.md`, se escribió la guía `docs/guias/como-funciona-filings-sec.md`, con el estilo de las guías: la SEC y XBRL, cómo se traen los datos, fixtures y señuelos, la normalización como planilla, las trampas con sus números reales, `getFinancials` y la vista del modelo, la verificación de Filings, las evals y la elección del modelo. Tiene link en `docs/guias/README.md` y en `docs/learnings/add-filings-agent/README.md`, y lo encontrado se sumó a `docs/learnings/hallazgos.md`.
  - Nota (2026-12-16): cada requisito de las cinco specs tiene un test o un caso de eval. Cinco escenarios de comportamiento del modelo en `filings-agent` (fuera de dominio, crecimiento compuesto, períodos fuera del historial, crecimiento no calculable y reintento ante un input rechazado) solo tienen un test del prompt o del modelo simulado, sin caso de eval con el modelo real.

## Workflow follow-up

- Archivar el cambio cuando el usuario apruebe la revisión.
- El cambio siguiente (router, registro de agentes y UI con varios agentes) consume las definiciones de `lib/agents/*` y el endpoint de Filings.
