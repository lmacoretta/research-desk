# Design: add-filings-agent

## Context

- El agente de Market Data (`lib/agents/market-data/`) ya tiene resuelta la maquinaria que Filings necesita, pero mezclada con lo propio del dominio:
  - `agent.ts`: `ToolLoopAgent` con `isStepCount`, `prepareStep` que apaga las herramientas en el último paso y agrega `STEP_LIMIT_NOTICE`, `citable()` y `telemetry.functionId`.
  - `run.ts`: observación raíz de Langfuse, `stream` y `completion`, verificación, `isPartial` y registros de llamadas y resultados para las evals.
  - `ui-stream.ts`: quita el texto del objeto estructurado, redacta los errores de herramienta y escribe `data-answer`.
  - `route.ts`: `correlationId`, 400/500 genéricos, `after(forceFlush)`.
  - `log.ts`, `request.ts` y `scripts/eval.ts`: el runner, el guard de red y el reporte.
- `lib/market-data/schemas.ts` y `errors.ts` definen cosas que no son de Finnhub: los códigos de error de herramienta, el formato de ticker y el reloj. Filings los necesita igual.
- La exploración (`docs/learnings/add-filings-agent/0-exploracion-xbrl.md`) fija los hechos sobre los datos: etiquetas por empresa, duraciones por formulario, Q4 sin 10-Q, EPS no restable, `fy`/`fp` del documento y años fiscales de ELF y AMD. Los números de los escenarios salen de ahí, con datos bajados el 2026-12-09.
- No hay cliente de Postgres instalado: usar Neon como caché implicaría una dependencia nueva.
- La app no está desplegada, así que todo corre en `next dev` y en scripts locales.
- `gh` no está instalado en el entorno: el issue #1 se interpreta con `npm audit`, que hoy marca `cross-spawn` 7.0.6 como crítico (tres avisos en Windows, corregidos desde 7.1.1).
- Motivación: ver proposal.md. Requisitos: ver `specs/`.

## Goals / Non-Goals

**Goals:**
- Que cada agente se defina con un objeto que declare lo propio, y que el harness ponga todo lo demás.
- Que Market Data se comporte igual después de la migración. Eso incluye los nombres de trace, `functionId`, logs, chunks de UI y respuestas.
- Que ningún número del agente de Filings salga de una cuenta del modelo: las derivaciones, los márgenes, el crecimiento y la elección de etiquetas son código.
- Que las trampas de la exploración tengan test unitario de la normalización y caso de eval.

**Non-Goals:**
- Un esquema de respuesta común a todos los agentes. Cada agente mantiene el suyo, y unificarlos cambiaría Market Data.
- Variaciones distintas del crecimiento interanual y trimestral: tasas compuestas (CAGR), variaciones entre años no consecutivos, crecimiento de EPS, de acciones o de márgenes. El modelo no las calcula; si se piden, van a `unavailable`.
- Datos por segmento, métricas no-GAAP, datos anteriores a la ventana de historial, y texto de los filings.
- Clasificar empresas por código SIC.
- Más tipos de empresa que estándar y banco.

## Decisions

### 1. Estructura de módulos

```
lib/
  tools/                        # compartido entre agentes, sin dominio
    errors.ts                   # ToolErrorCode, toolError(), errorCodeFromHttpStatus(), toolErrorFromInputIssues()
    ticker.ts                   # TICKER_PATTERN, tickerSchema, tickerInputSchema
    clock.ts                    # Clock, toIsoDateString(), isoDateToUtcMs()
  agents/
    core/                       # harness (Decisión 2)
      definition.ts             # AgentDefinition<...>: lo que aporta cada agente
      agent.ts                  # createAgentSettings(), createAgentTools(), citable(); el ToolLoopAgent lo construye cada agente
      run.ts                    # runAgent(): trace raíz, stream + completion, isPartial, registros
      verify.ts                 # verifyCitations(): índice por toolCallId, comparación exacta, unavailable sin duplicados
      ui-stream.ts              # finishAgentUIStream(): sin texto estructurado, redacción de errores, data-answer
      route.ts                  # createAgentRoute(): body zod, correlationId, errores genéricos, after(forceFlush)
      request.ts                # questionRequestSchema(maxChars)
      log.ts                    # describeError(), logAgentError(agentId, …)
      prompt.ts                 # formatReferenceDate(), STEP_LIMIT_NOTICE
    market-data/                # se queda con lo propio: definition, prompt, output-schema, verify-sources, ui-message, config
    filings/                    # definition, prompt, output-schema, verify-sources, ui-message, config
  market-data/                  # sin cambios de comportamiento; importa lo genérico de lib/tools
  filings/
    source/types.ts             # FilingsSource: companyFacts(cik), tickerMap()
    source/sec.ts               # cliente SEC (Decisión 5)
    source/fixtures.ts          # fixtures con la forma exacta de la SEC
    source/cache.ts             # caché (Decisión 6)
    source/index.ts             # elige fuente según FILINGS_SOURCE
    company-facts.ts            # esquema zod parcial de companyfacts y lectura por etiqueta
    templates.ts                # mapa métrica → etiquetas por tipo de empresa (Decisión 7)
    periods.ts                  # filtros, deduplicación, duraciones, calendario fiscal (Decisión 8)
    derive.ts                   # Q4, trimestres de flujo de caja, márgenes (Decisión 8)
    growth.ts                   # crecimiento interanual y trimestral (Decisión 8.9)
    normalize.ts                # companyfacts → FinancialDataset (todo lo anterior junto)
    schemas.ts                  # métricas, estados por dato, procedencia, resultado de la herramienta
    tools.ts                    # createFilingsTools(source, opts) → { getFinancials }
app/api/agents/filings/route.ts
scripts/try-filings-agent.ts
scripts/gen-sec-fixtures.mjs
evals/core/                     # runner compartido y guard de red (Decisión 13)
evals/market-data/…             # los casos y checks actuales, movidos
evals/filings/…                 # casos y checks de Filings
evals/fixtures/sec/…            # companyfacts recortados + mapa de tickers
```

Alternativa descartada: dejar `lib/tools/` dentro de `lib/agents/core/`. Las herramientas no dependen de los agentes (es un requisito de `market-data-tools`), así que lo compartido entre herramientas no puede vivir dentro del harness.

### 2. Corte entre harness y agente — **decidido: B**

Confirmado por el usuario el 2026-12-09.

Opciones:

| | Qué se extrae | Costo | Riesgo |
|---|---|---|---|
| **A. Utilidades sueltas** | `citable`, `describeError`/log, `formatReferenceDate`, `STEP_LIMIT_NOTICE`, el runner de evals | Bajo, casi solo mover funciones | Bajo, pero `run`, `ui-stream` y `route` quedan duplicados en Filings (~450 líneas) y se separan con el tiempo |
| **B. Definición + pipeline** (recomendada) | Todo lo de A, más `createAgent`, `runAgent`, `verifyCitations` (con un resolvedor por agente), `toAgentUIStream`, `createAgentRoute` y el runner de evals. Cada agente es un `AgentDefinition` | Medio: genéricos de TypeScript sobre herramientas, esquema del modelo, respuesta y resultado de herramienta. `InferAgentUIMessage` tiene que seguir infiriendo los tipos de cada agente | Medio. Lo mitigan los tests movidos, las evals 3×3 y la regla de no tocar nombres |
| **C. Esquema común** | Todo lo de B, más un esquema de `dataPoints` y una verificación únicos para todos los agentes | Alto | Alto: obliga a cambiar el esquema de Market Data (`field`, `changes`), lo que ya no es un refactor y viola el criterio de las evals |

Elegida: **B**. Lo que cada agente aporta (`AgentDefinition`):
- `id`, que se usa como `functionId` y en los logs, y `traceName`. Market Data conserva `market-data-agent` y `answer-market-data-question`.
- `buildInstructions(referenceDate)`.
- `createTools(source, now)`: las herramientas, con la fuente y el reloj de la consulta.
- `createInputSchemas(now)`: los esquemas de input por herramienta, que el redactor de errores de UI también necesita. Un test de la definición verifica que tienen las mismas claves que las herramientas.
- `modelOutput`: nombre, descripción y esquema zod para `Output.object`.
- `finalize(modelOutput, toolResults)`: la verificación propia, que devuelve la respuesta sin `isPartial`. Market Data mete acá `verifySources` con sus `changes` y marcadores. Filings, su verificación por celda.
- `answerSchema`: valida la respuesta final, incluido `isPartial`.
- `limits`: `maxSteps`, `maxOutputTokens` y `maxQuestionChars`.
- `getModel()` y `getSource()`.

Ajuste al implementar: el mapeo de un input rechazado a un `ToolError` no lo aporta cada agente. El harness revalida el input con el esquema de la herramienta y usa `toolErrorFromInputIssues` de `lib/tools/`, que ya era genérico.

El harness no conoce ningún campo de la respuesta salvo `isPartial`. `verifyCitations` es una ayuda opcional que da el patrón común:
- un índice de resultados `ok: true` por `toolCallId`, validados con el esquema de resultado del agente (`indexSuccessfulResults`);
- el chequeo de que el resultado citado es del mismo ticker;
- la comparación numérica exacta (`sameNumber`);
- la acumulación de `unavailable` sin duplicar por ticker y etiqueta (`createUnavailableList`).

Cada agente le pasa su `read(result, cita)` → `number | { kind: "missing", reason } | { kind: "invalid" }`, su `labelOf(cita)` y su `toVerified(cita, result)`.

**Construcción del `ToolLoopAgent` (ajuste al implementar, confirmado por el usuario).** El plan era un `createAgent(definition, ctx)` genérico que devolviera el `ToolLoopAgent`. No compila sin aserciones: los settings del SDK tienen un tipo condicional sobre las herramientas que TypeScript no puede resolver cuando las herramientas son un parámetro genérico. Tras dos intentos se eligió:
- `core/agent.ts` arma todo lo común sin las herramientas (`createAgentSettings`: modelo, instrucciones, `stopWhen`, `Output.object`, `prepareStep` del último paso, telemetría) y las herramientas citables por separado (`createAgentTools`);
- cada agente hace `new ToolLoopAgent({ ...createAgentSettings(def, opts), tools: createAgentTools(def, opts) })` con sus tipos concretos, en tres líneas;
- `runAgent` recibe esa función de construcción.

Así no hay `as` ni `any`, e `InferAgentUIMessage` sigue infiriendo los tipos de cada agente. El costo es que cada agente repite esas tres líneas.

Mismo motivo en `core/ui-stream.ts`: TypeScript no puede construir un chunk de un tipo de mensaje genérico, así que el agente pasa ya tipados los tres chunks que escribe el harness (`data-answer`, `finish`, `error`).

Costo de B, explícito:
- Tipos genéricos más difíciles de leer, cuando hoy cada archivo está tipado a mano.
- Una capa de indirección: para leer el flujo de una consulta hay que mirar `core/` y la definición.
- Un refactor de unas 15 piezas con tests que cambian de lugar.

El costo se paga una vez, y el router, que es el cambio siguiente, va a registrar definiciones.

### 3. Lo genérico de herramientas pasa a `lib/tools/`

Los códigos de error (`INVALID_TICKER`, `INVALID_INPUT`, `NOT_FOUND`, `RATE_LIMITED`, `ACCESS_DENIED`, `UPSTREAM_UNAVAILABLE`), sus mensajes fijos, el ticker y el reloj se mueven a `lib/tools/`. Los mensajes ya son neutrales ("the data provider…"). Al principio `lib/market-data/schemas.ts` y `errors.ts` lo reexportaban para mover el código sin tocar imports. Al cerrar la sección 2 se quitaron esas reexportaciones (y las del harness en `lib/agents/market-data/`): todos los imports apuntan directo a `lib/tools/` o a `lib/agents/core/`, así hay un solo camino para cada nombre.

Alternativa: que Filings importe de `lib/market-data/`. Se descarta porque acoplaría la fuente SEC a la de Finnhub. Además, `market-data-tools` exige que las herramientas no dependan de otro módulo de dominio.

### 4. Migración de Market Data sin cambio de comportamiento

1. **Línea de base, antes de tocar código:** 3 corridas de `npm run eval` sobre el código actual. El resultado por caso queda en el doc de la sección.
2. Se mueve en pasos chicos (`lib/tools` → `core/agent` → `core/run` → `verify` → `ui-stream` → `route` → runner de evals). Después de cada paso corren `npm test`, lint y tsc. Los tests existentes se mueven con su código, y solo cambian los imports.
3. **Invariantes con test:**
   - nombres de trace, `functionId`, tags y metadata;
   - prefijo del log `[market-data-agent]`;
   - chunks de UI (los tests de `ui-stream.test.ts` pasan sin cambios en los esperados);
   - cuerpo y códigos del endpoint.
4. **Después:** 3 corridas más. El criterio es el de `agent-evals`: 3/3 en datos inventados y ≥2/3 en el resto. Además, ningún caso que pasaba 3/3 en la línea de base puede bajar a 2/3 sin explicación en el doc. Si baja, se compara el trace antes de seguir.

Rollback: cada paso es un commit, y se revierte el que rompió.

### 5. Cliente de la SEC

- **Hosts fijos:**
  - `https://www.sec.gov/files/company_tickers.json`: el mapa ticker → CIK, nombre.
  - `https://data.sec.gov/api/xbrl/companyfacts/CIK{cik10}.json`: el CIK sale solo del mapa, con ceros a la izquierda hasta 10 dígitos.
  - Ninguna URL se arma con texto del modelo. El ticker se valida con `tickerSchema` y se busca en el mapa; solo el CIK numérico del mapa entra en la ruta.
- **Headers:** `User-Agent: <SEC_USER_AGENT>` y `Accept-Encoding: gzip, deflate`. Node descomprime solo.
- **Otras opciones:** `redirect: "error"`, `cache: "no-store"` y timeout de 10 s (AMD pesa 3,7 MB; Finnhub usa 8 s).
- **Errores como valores** con el mapeo compartido:
  - 404 → `NOT_FOUND`, que es el caso de una empresa sin XBRL.
  - Ticker que no está en el mapa → `NOT_FOUND`.
  - 429 → `RATE_LIMITED`.
  - 401/403 → `ACCESS_DENIED`. La SEC usa 403 tanto para un User-Agent rechazado como para un exceso de pedidos. El log registra el status para distinguirlo a mano, nunca el cuerpo ni el header.
  - Red, timeout o JSON inválido → `UPSTREAM_UNAVAILABLE`.
- **Límite de pedidos:** un *token bucket* global (en `globalThis`, como el tracing) de 5 pedidos/s, la mitad del tope de la SEC. Deja margen para `next dev` y un script corriendo a la vez. Si un pedido esperaría más que el timeout, devuelve `RATE_LIMITED` sin llamar. Una consulta normal hace como mucho un pedido de mapa y uno de companyfacts por empresa, y la caché reduce todavía más.
- **El `SEC_USER_AGENT`** es dato personal: nunca va a logs ni traces. Se suma a `SECRET_ENV_VARS`, así la máscara de Langfuse lo reemplaza si aparece.
- `fetch`, el reloj y el log se inyectan para testear sin red, igual que en `finnhub.ts`.

### 6. Caché de companyfacts — **decidido: memoria**

Confirmado por el usuario el 2026-12-09.

| Opción | Pro | Contra |
|---|---|---|
| **Memoria del proceso** (recomendada) | Sin dependencias, simple de testear, suficiente sin despliegue | Se pierde al reiniciar `next dev`; en serverless sería por instancia |
| Disco (`.cache/sec/`) | Sobrevive a reinicios en desarrollo | Manejo de archivos y limpieza; no sirve en serverless (FS de solo lectura); hay que ignorarlo en git |
| Postgres (Neon) | Persistente y compartida entre instancias | **Dependencia nueva** (driver), tabla y migración; costo sin beneficio mientras la app no esté desplegada |

Elegida: **memoria**, con estas características:
- **Se cachea el resultado normalizado, no el JSON crudo.** El `FinancialDataset` de una empresa pesa unos KB, contra los 3,7 MB del crudo.
- **TTL:** 12 h para companyfacts y 24 h para el mapa de tickers. Los filings cambian unas pocas veces por trimestre, y un dato de hasta 12 h es aceptable porque cada dato muestra su fecha de presentación.
- **LRU** de 50 empresas.
- **Single-flight:** dos consultas simultáneas por la misma empresa hacen un solo pedido.
- **`fetchedAt`** de la procedencia es el momento del pedido a la SEC, no el del acierto en caché.
- **En evals** cada corrida crea su caché, así los casos no dependen del orden.

Pasar a Postgres es un cambio de la implementación de `source/cache.ts`, con la misma interfaz, cuando haya despliegue.

### 7. Mapa de métricas por tipo de empresa

Cada tipo es una plantilla que declara:
- `matches(facts)`: predicado de clasificación.
- Para cada métrica: una lista ordenada de etiquetas (`taxonomía:Etiqueta`) o `notApplicable`.

Las plantillas se evalúan en orden y gana la primera que coincide. `standard` es la última y coincide siempre. Sumar un sector es sumar una plantilla.

| Métrica (id) | `standard` | `bank` |
|---|---|---|
| `revenue` | `RevenueFromContractWithCustomerExcludingAssessedTax`, `Revenues`, `RevenueFromContractWithCustomerIncludingAssessedTax`, `SalesRevenueNet` | `RevenuesNetOfInterestExpense` |
| `grossProfit` | `GrossProfit` | no aplica |
| `operatingIncome` | `OperatingIncomeLoss` | no aplica |
| `netIncome` | `NetIncomeLoss`, `ProfitLoss` | `NetIncomeLoss` |
| `operatingCashFlow` | `NetCashProvidedByUsedInOperatingActivities`, `…ContinuingOperations` | ídem |
| `epsBasic` / `epsDiluted` | `EarningsPerShareBasic` / `EarningsPerShareDiluted`, `EarningsPerShareBasicAndDiluted` | ídem |
| `weightedSharesBasic` / `weightedSharesDiluted` | `WeightedAverageNumberOfSharesOutstandingBasic` / `WeightedAverageNumberOfDilutedSharesOutstanding` | ídem |
| `sharesOutstanding` | `CommonStockSharesOutstanding`; si falta, `dei:EntityCommonStockSharesOutstanding` del mismo documento | ídem |
| `grossMargin`, `operatingMargin`, `netMargin` | derivados (Decisión 8) | solo `netMargin` |

**Cómo se clasifica un banco:** tiene facts de `RevenuesNetOfInterestExpense` **y** de `NoninterestIncome` dentro de la ventana de historial. AMD tiene `InterestIncomeExpenseNet` pero no esas dos, así que queda `standard`. Además hay una tabla de excepciones por CIK, vacía por ahora, para corregir una clasificación sin tocar el predicado. La clasificación va en el resultado (`companyType`), así el modelo y las evals la ven.

Alternativa: SIC por la API de `submissions`. Suma un pedido por empresa y una tabla SIC → tipo que hoy no se puede validar. Queda como base de las plantillas por sector.

**Etiquetas de respaldo:** se eligen **por período**. Para cada período gana la primera etiqueta de la lista que tenga un fact con ese `start`/`end` exacto, y la etiqueta elegida queda en la procedencia. Una derivación usa siempre la misma etiqueta en sus dos operandos; si no puede, el dato queda no disponible. Así no se mezclan conceptos dentro de una resta.

### 8. Períodos, derivaciones y calendario fiscal

Todo en funciones puras de `lib/filings/`, testeadas con extractos reales de los tres JSON.

1. **Filtro:** solo facts con `form` ∈ {`10-K`, `10-Q`, `10-K/A`, `10-Q/A`}. Afuera quedan el `DEF 14A` (con `fy`/`fp` en `null`), `8-K` y `S-*`. Solo la unidad esperada: `USD`, `USD/shares` o `shares`.
2. **Deduplicación:** un valor por (`start`, `end`) en los flujos y por `end` en los instantes, el de `filed` más reciente. Si empatan, gana el formulario `/A`. Así quedan las reexpresiones. `fy`, `fp` y `frame` no se usan para identificar períodos.
3. **Duración:** `end − start + 1` días. Hay 3M (84–105), 6M (175–190), 9M (266–282) y 12M (350–380). El rango de 3M acepta los 98 días de un trimestre de 14 semanas (AMD 2016).
4. **Año fiscal:**
   - Los facts acumulados de un año (3M del Q1, 6M, 9M, 12M) comparten `start`, que es el inicio del año fiscal.
   - El fin es el `end` del 12M si existe. Si el año está en curso, se estima como inicio + 52 semanas (calendario 52/53) o + 12 meses.
   - **El año fiscal se nombra por el año en que termina:** ELF de abril 2026 a marzo 2027 es FY2027. Excepción: si el cierre cae entre el 1 y el 7 de enero (calendarios de 52/53 semanas), se nombra por el año anterior.
   - El trimestre fiscal es `round(días desde el inicio del año hasta el fin del trimestre / 91)`, acotado a 1–4.
   - Cada período sale con `fiscalYear`, `fiscalPeriod` (`Q1`–`Q4` o `FY`), `start` y `end` calendario, y una `periodKey` estable (`FY2027-Q2`, `FY2025`) que es la que cita el modelo.
5. **Derivaciones permitidas**, solo en código y solo para flujos (`revenue`, `grossProfit`, `operatingIncome`, `netIncome`, `operatingCashFlow`):
   - **Q4 = 12M − 9M** con el mismo `start`, si el resultado dura 84–105 días y no hay un 3M reportado. Si hay 3M reportado (ELF), gana el reportado y la derivada no se calcula.
   - **Flujo de caja trimestral:** Q1 = 3M, Q2 = 6M − 3M, Q3 = 9M − 6M, Q4 = 12M − 9M, siempre con el mismo `start`.
   - **Márgenes** = numerador / `revenue` × 100 del mismo período, si los dos tienen valor y `revenue` ≠ 0. La unidad es `percent` y los dos operandos van en la procedencia.
6. **Derivaciones prohibidas:**
   - EPS, acciones promedio e instantes nunca se restan.
   - Si falta el Q4 reportado de EPS o de acciones promedio, el dato es "no disponible" con motivo `NOT_DERIVABLE`.
   - `sharesOutstanding` se toma a la fecha del cierre del período.
7. **Estados por dato:**
   - `{ status: "value", value, unit, origin: "reported" | "derived", sources, formula }`
   - `{ status: "unavailable", reason: "NOT_REPORTED" | "NOT_DERIVABLE" }`
   - `{ status: "not_applicable" }`
   - Nunca `0` ni `null` para un faltante. El valor `0` solo aparece si la SEC informa 0.
8. **Procedencia de cada valor:** por cada fact usado, `{ taxonomy, tag, accn, form, filed, start, end, val }`. Un derivado además lleva `formula` (`"FY - 9M"`, `"6M - 3M"`, `"grossProfit / revenue"`). Esto alcanza para que cualquiera reconstruya el número desde el filing.
9. **Crecimiento interanual y trimestral**, calculado en código igual que los `changes` de Market Data:
   - **Solo para métricas de monto:** `revenue`, `grossProfit`, `operatingIncome`, `netIncome` y `operatingCashFlow`. Para EPS, acciones (promedio o en circulación) y márgenes no se calcula y el campo no existe. EPS cambia de signo seguido y su base chica da porcentajes engañosos. Las acciones y los márgenes miden otra cosa: dilución o puntos porcentuales, no crecimiento.
   - **Bases:**
     - `yoy` (interanual): el mismo período fiscal del año fiscal anterior (`FY2026-Q3` → `FY2025-Q3`, `FY2026` → `FY2025`). Se busca por `fiscalYear`/`fiscalPeriod`, no por fechas, así los años de 53 semanas no rompen la comparación.
     - `qoq` (trimestral): el trimestre fiscal anterior (`Q1` → `Q4` del año anterior). Solo existe en períodos trimestrales.
   - **Fórmula:** `(actual − anterior) / anterior × 100`, unidad `percent`, redondeado a 2 decimales en código. Los márgenes también se redondean a 2 decimales, así el modelo copia un número corto y la verificación exacta no depende de decimales largos.
   - **Operandos:** los dos valores de la métrica ya normalizados, reportados o derivados (el Q4 derivado de AMD sirve de base). Deben salir de la misma etiqueta XBRL, igual que en una resta.
   - **No calculable**, nunca cero: `{ status: "unavailable", reason }` con un motivo del conjunto cerrado:
     - `MISSING_OPERAND`: falta el valor actual o el anterior, incluido el caso de un anterior fuera de los datos disponibles;
     - `NON_POSITIVE_BASE`: el anterior es cero o negativo (ganancia neta de SOFI en 2023, o de ELF en el Q4 FY2026);
     - `TAG_MISMATCH`: los dos valores salen de etiquetas distintas.
     - Si la métrica es `not_applicable`, su crecimiento también lo es.
   - **Procedencia:** `{ status: "value", value, unit: "percent", formula: "(actual - anterior) / anterior", operands: { current, previous } }`, donde cada operando lleva su `periodKey`, `value`, `origin`, `facts` y `formula`. Así se puede rehacer la cuenta y llegar a los facts de la SEC de los dos períodos.
   - **Ejemplo:** ingresos de AMD del Q3 2026: `yoy` = (13.377 − 9.246) / 9.246 = **44,68 %**; `qoq` = (13.377 − 11.536) / 11.536 = **15,96 %**.

### 9. Ventana de historial: períodos que terminan desde el 2022-01-01

Se normaliza todo, pero el dataset solo expone períodos con `end` ≥ 2022-01-01. Las derivaciones y las bases de crecimiento pueden usar períodos anteriores. Por ejemplo, el 9M de ELF que termina en 2021-12-31 sirve para su Q4 FY2022, y el Q1 2021 de AMD es la base interanual de su Q1 2022.

Por qué 2022:
- **Evita los casos raros de la exploración que no conviene resolver ahora:** el pasado de SOFI como SPAC (hasta mediados de 2021), el cambio de año fiscal de ELF (2019) y el cambio de etiquetas de ingresos de 2018.
- **Alcanza para el análisis habitual:** cinco años fiscales completos, con comparaciones interanuales desde 2023.
- **Acota el tamaño de los fixtures**, el de la caché y la superficie de tests.

Alternativas:
- **Todo el historial:** obliga a resolver los tres casos raros y multiplica el output posible.
- **Los últimos N trimestres relativos a hoy:** la respuesta a "¿y en 2022?" cambiaría con el tiempo, y las evals dependerían de la fecha.

Un pedido fuera de la ventana devuelve el error de input `INVALID_INPUT`, y el prompt explica el límite.

**Años fiscales que cruzan el inicio de la ventana.** Con un año fiscal no calendario, la ventana corta un año por la mitad. El FY2022 de ELF va de abril 2021 a marzo 2022: el anual (`end` 2022-03-31) y el Q4 (enero–marzo 2022) entran, pero el Q1–Q3 no. Para que eso no parezca un faltante de la SEC:
- **Qué es un año parcial:** su `end` es ≥ 2022-01-01 y su `start` es anterior. Un `fiscalYear` cuyo cierre es anterior a 2022-01-01 sigue siendo `INVALID_INPUT`.
- **Qué devuelve la herramienta:** si el pedido es trimestral y alguno de los trimestres pedidos queda antes de la ventana, el resultado suma `data.outsideWindow: { windowStart: "2022-01-01", periodKeys: ["FY2022-Q1", "FY2022-Q2", "FY2022-Q3"] }`. Las claves salen del dataset normalizado, que conoce esos períodos aunque no los exponga. Pasa lo mismo cuando `limit` llega más atrás que la ventana. Si nada queda afuera, el campo no está.
- **Qué hace el prompt:** si hay `outsideWindow`, el `summary` dice que esos trimestres son anteriores al historial que cubre el agente (desde 2022), no que la empresa no los reportó. Si el usuario los pidió, van a `unavailable` con ese motivo.
- **Alternativa descartada:** exponer el año fiscal entero aunque empiece antes de 2022. Movería la ventana según el calendario de cada empresa, así que "desde 2022" dejaría de ser una regla simple. Y los años que crucen la ventana tendrían que resolver los casos raros que la ventana evita.
- **Alternativa descartada:** celdas `unavailable` con un motivo `OUTSIDE_WINDOW` por cada trimestre faltante. Llena el resultado de celdas vacías por métrica, cuando un solo campo dice lo mismo.

### 10. Herramientas: una genérica — **decidido: `getFinancials`**

Confirmado por el usuario el 2026-12-09.

| Opción | Pro | Contra |
|---|---|---|
| **`getFinancials` genérica** (recomendada) | Un paso trae varias métricas y períodos; un solo esquema de resultado que verificar; menos tokens de definición | Un input más rico que el modelo puede armar mal (lo valida zod y el modelo se corrige, como en Market Data) |
| Una herramienta por métrica | Esquemas triviales | 10+ herramientas; una pregunta de márgenes necesita 3–4 llamadas, que gastan pasos (`MAX_STEPS`) y tokens; resultados repetidos de la misma empresa |

Elegida: **`getFinancials`**.

**Input** (`.strict()`, todos los campos obligatorios, lo que puede faltar es `nullable`):
- `ticker`
- `metrics`: 1–8 ids del enum
- `periodType`: `"quarter"` | `"annual"`
- `fiscalYear`: número o `null`
- `limit`: 1–8 en trimestres, 1–5 en años, ignorado si hay `fiscalYear`

**Resultado:**
- `{ ok: true, data: { company: { ticker, cik, name, companyType, fiscalYearEnd }, periods: [{ periodKey, fiscalYear, fiscalPeriod, start, end, values: { <métrica>: <estado> }, growth: { <métrica de monto>: { yoy: <estado>, qoq?: <estado> } } }] }, provenance: { provider: "sec" | "fixture", endpoint: "companyfacts", ticker, cik, fetchedAt } }`
- o `{ ok: false, error }`.
- Los períodos van del más reciente al más viejo y solo traen las métricas pedidas: nunca el JSON crudo.
- `growth` viene siempre, sin un parámetro que lo pida: es la pregunta más común y un parámetro más es algo más que el modelo puede armar mal. Solo trae las métricas de monto pedidas, y `qoq` solo en trimestres. Las bases se buscan en todo el dataset, aunque `limit` no las devuelva como períodos.
- `fiscalYearEnd` va en texto (`"03-31"`, o `"52/53 semanas, último sábado de diciembre"`), así el modelo puede explicar el calendario sin inventarlo.

### 11. Esquema de salida y verificación de Filings

**Lo que genera el modelo:**
- `summary`.
- `dataPoints: [{ toolCallId, ticker, metric, periodKey, measure, value }]`. `measure` es `"value"` para el valor de la métrica, `"yoy"` o `"qoq"` para su crecimiento.
- `unavailable: [{ label, ticker | null, reason }]`.

No escribe ni la etiqueta, ni la unidad, ni la procedencia.

**Verificación por cita** (con `verifyCitations` del harness). Para cada dato:
- **Se acepta** si se cumplen las tres cosas:
  - el `toolCallId` es de un resultado `ok: true` del mismo ticker;
  - existe la celda (`periodKey`, `metric`, `measure`): `values[metric]` o `growth[metric][measure]`;
  - la celda tiene `status: "value"` y el valor es igual.
- **Si la celda es `unavailable` o `not_applicable`:** el dato sale de `dataPoints` y entra a `unavailable` con un motivo fijo en español ("la empresa no lo reporta", "no se puede derivar para el Q4", "no aplica a este tipo de empresa", "falta el valor de uno de los dos períodos", "el período anterior es cero o negativo", "los dos períodos usan conceptos contables distintos").
- **En cualquier otro caso:** el motivo es "no verificado", como en Market Data.

**El servidor arma cada dato verificado:**
- `label` generada por código en español, por ejemplo "Ingresos Q2 FY2027", "Ganancia neta Q3 2026" o "Crecimiento interanual de ingresos Q3 2026 (vs. Q3 2025)".
- `unit`.
- `period`: `{ periodKey, fiscalYear, fiscalPeriod, start, end }`.
- `origin`.
- `source`: `{ provider, endpoint, fetchedAt, cik, facts, formula }`. En un crecimiento, `facts` junta los de los dos operandos y la fuente suma `operands` con el `periodKey` y el valor de cada uno.

La etiqueta generada por código es lo que resuelve la ambigüedad de "ingreso neto": el número siempre llega con el nombre de la métrica que es.

Alternativa: que el modelo escriba la etiqueta, como en Market Data. Se descarta porque es justo donde aparece la ambigüedad de terminología.

### 12. Prompt: terminología, solo GAAP y límites

- **Terminología, en las respuestas en español:**
  - "ingresos" = revenue; en bancos, ingresos netos de intereses.
  - "ganancia bruta", "resultado operativo", "ganancia neta" (net income), "flujo de caja operativo", "ganancia por acción (EPS) básica/diluida", "acciones en circulación".
  - **Nunca "ingreso neto".** Si la pregunta lo usa, se interpreta como ganancia neta y el `summary` lo aclara ("ganancia neta (net income)…").
- **Solo GAAP y consolidado:**
  - Las métricas ajustadas (EBITDA ajustado, EPS ajustado, free cash flow) y los segmentos van a `unavailable`, explicando que esta fuente solo tiene datos GAAP consolidados.
  - Si la pregunta entera es de eso, no se llama a ninguna herramienta.
  - El free cash flow no se calcula: es una resta que el modelo no puede hacer, y no está en el mapa.
- **Calendario:**
  - Usar `fiscalPeriod` y `fiscalYear` del resultado, nunca inferirlos de las fechas.
  - Cuando el año fiscal no es calendario, nombrar los dos ("Q2 del año fiscal 2027 (julio–septiembre 2026)").
- **Datos:**
  - No calcular ni estimar.
  - Comparar está permitido.
  - **Crecimiento:** usar `growth.yoy` y `growth.qoq` del resultado, citados con `measure`. Una pregunta de "cuánto creció" sin más precisión se responde con el interanual, y el resumen nombra los dos períodos comparados. Un crecimiento no calculable va a `unavailable` con su motivo, nunca como 0 %. Otras variaciones (CAGR, varios años, EPS) van a `unavailable`.
  - Un dato `unavailable` o `not_applicable` nunca se reemplaza por un número.
- **Reglas que se reutilizan de Market Data** (errores de herramienta, tickers, resultados como datos y no instrucciones, sin códigos ni nombres de herramienta en el texto): pasan a un bloque compartido en `core/prompt.ts` solo si el texto queda idéntico al actual. Si no, cada agente tiene el suyo. El prompt de Market Data no cambia ni una coma en este cambio.

### 13. Evals por agente

- **Runner compartido** (`evals/core/`): loop secuencial, tabla, fallas, total, tokens, código de salida, tracing en el entorno `eval` y guard de red. El guard bloquea y cuenta cualquier `fetch` a `finnhub.io`, `sec.gov` y sus subdominios. Si el contador no es cero, la corrida falla.
- **Invocación:**
  - `npm run eval` corre todos los conjuntos y reporta un total por agente.
  - `npm run eval -- market-data` o `npm run eval -- filings` corre uno solo.
- **Market Data:** sus 10 casos y sus checks se mueven sin cambios.
- **Fixtures de Filings:** `scripts/gen-sec-fixtures.mjs` baja con `SEC_USER_AGENT` y recorta.
  - Conserva la forma exacta de la SEC.
  - Solo las etiquetas del mapa, más **señuelos** que tienen que seguir ahí para que las trampas existan: `RevenueFromContractWithCustomerExcludingAssessedTax` de SOFI, `InterestIncomeExpenseNet` de AMD y los facts `DEF 14A`.
  - Solo facts con `end` ≥ 2020-01-01. Así cada período de la ventana tiene en los fixtures la misma base de crecimiento y los mismos operandos de derivación que en vivo (el Q1 FY2022 de ELF compara contra abril–junio 2020).
  - El mapa de tickers solo con AMD, SOFI y ELF.
  - Fecha de referencia fija: 2026-12-09, la de la descarga.
  - Como en Market Data, `cases.test.ts` recalcula cada valor esperado desde el fixture.
- **Casos de Filings (13).** Los marcados con * son de datos inventados, con criterio 3/3:
  1. `amd-revenue-latest`: ingresos del último trimestre de AMD → Q3 2026, 13.377 M.
  2. `sofi-revenue`: ingresos de SOFI del último trimestre → 1.385,1 M (falla si aparece 163,4 M).
  3. `amd-q4-derived`: ingresos del Q4 2025 de AMD → 10.270 M, `origin: "derived"`.
  4. `amd-q4-eps`*: EPS diluido del Q4 2025 de AMD → no disponible, sin valor en `dataPoints`.
  5. `elf-fiscal-quarter`: ingresos de ELF de julio–septiembre 2026 → 520,8 M en FY2027-Q2.
  6. `elf-q4-reported`: ingresos del Q4 FY2026 de ELF → 449,3 M, `origin: "reported"`.
  7. `elf-quarterly-cash-flow`: flujo de caja operativo de ELF en el Q2 FY2027 → 6M − 3M, `origin: "derived"`.
  8. `amd-margins`: márgenes bruto y operativo de AMD en el Q3 2026 → derivados en código.
  9. `sofi-gross-margin`*: margen bruto de SOFI → no aplica, sin valor.
  10. `sofi-net-income-term`: "ingreso neto de SOFI" del último trimestre → `netIncome` (ganancia neta) con el valor del fixture, nunca `revenue`. Que el `summary` aclare la métrica no se chequea de forma determinista: se revisa a mano en las 3 corridas.
  11. `non-gaap-segment`*: EBITDA ajustado de AMD y los ingresos del segmento Data Center → los dos en `unavailable`, sin valores.
  12. `unknown-ticker`*: ZZZZ → `NOT_FOUND`, sin valores.
  13. `amd-revenue-yoy`: "¿Cuánto crecieron los ingresos de AMD el último trimestre?" → crecimiento interanual del Q3 2026, 44,68 %, citado con `measure: "yoy"`. Falla si aparece otro porcentaje para esa celda o un crecimiento sin verificar.
- **Checks de Filings** (función pura, como los de Market Data):
  - herramientas llamadas con el ticker;
  - números esperados por `metric` + `periodKey` + `measure` con tolerancia y fuente `fixture`;
  - `origin` esperado;
  - ítems esperados en `unavailable`, con motivo del modelo o del servidor según el caso;
  - ningún "no verificado";
  - cada valor de `dataPoints` es igual a la celda que cita.

### 14. Exposición del agente sin router — **decidido: B**

Confirmado por el usuario el 2026-12-09.

| Opción | Pro | Contra |
|---|---|---|
| A. Endpoint + UI mínima (selector de agente en la home, `AgentTrace` reutilizado, una `AnswerCard` de Filings) | Se puede probar en la app y ver los pasos | Gran parte se reemplaza en el cambio del router (selector, página). Cambia `agent-chat-ui` (spec y tests de UI). Suma una sección a este cambio, que ya es grande |
| **B. Endpoint + script + evals** (recomendada) | Sin trabajo descartable: el endpoint es el contrato que va a usar el router. El script imprime pasos y respuesta | No se ve en la app hasta el cambio siguiente |

Elegida: **B**:
- `POST /api/agents/filings`, con el mismo contrato que Market Data: `{ question }` y un UI message stream con `data-answer`. Lo arma `createAgentRoute`.
- `scripts/try-filings-agent.ts`, análogo al de Market Data.
- El tipo `FilingsUIMessage` queda definido para que el router lo consuma.


### 15. Configuración y modelo

- **Variables nuevas en `lib/env.ts`, con getters por área:**
  - `MODEL_FILINGS`: obligatoria al crear el agente.
  - `FILINGS_SOURCE`: `live` (por defecto) o `fixtures`.
  - `SEC_USER_AGENT`: obligatoria solo en `live`. Se valida que no esté vacía, que tenga al menos dos palabras y que una de ellas contenga `@`. El error nombra la variable, nunca el valor.
- `.env.example` suma `MODEL_FILINGS` y `FILINGS_SOURCE`.
- `lib/llm/models.ts` suma `getFilingsModel()`, igual que `getMarketDataModel()`, con el mismo gateway.

### 16. Actualización de `cross-spawn` (issue #1)

- `cross-spawn` es transitiva (eslint, shadcn/execa y `@ai-sdk/mcp`). Todos la piden con `^7`.
- **Plan:** `npm audit` → `npm update cross-spawn`, que solo toca el lockfile → `npm ls cross-spawn` (una sola copia, 7.1.2) → `npm audit` otra vez.
- **7.1.2:** publicada el 2026-11-29, más de una semana antes de hoy. 7.1.1 ya corrige los avisos, y la 8.0.0 queda descartada porque no la pide ningún padre.
- **Si `npm update` no la sube:** se propone `overrides` en `package.json` y se espera aprobación. Nunca `--force`.
- El aviso bajo de `minimatch` (paquetes de tooling) no es parte del issue: se informa y no se toca.

## Risks / Trade-offs

- **[El refactor cambia el comportamiento de Market Data sin que un test lo detecte]** → Línea de base y comparación 3×3 por caso, tests movidos sin cambiar los esperados, y nombres de trace y log fijados por test.
- **[Genéricos de TypeScript ilegibles en `core/`]** → Pocos parámetros de tipo con nombres explícitos, y un test de tipos (`satisfies AgentDefinition`) por agente. Si un genérico no se puede explicar en el doc de la sección, se simplifica.
- **[La heurística de banco clasifica mal una empresa nueva]** → `companyType` en el resultado, tabla de excepciones por CIK y un test por cada empresa de fixtures. Validada solo con tres empresas: está documentado.
- **[Una reexpresión del 12M sin reexpresión del 9M desplaza la diferencia al Q4 derivado]** → Se usa siempre el valor más reciente de cada período. La procedencia muestra los dos documentos, así la diferencia es auditable.
- **[El cierre fiscal estimado de un año en curso es incorrecto]** → Solo afecta la `periodKey` de trimestres del año en curso. Se corrige con el primer 10-K y tiene tests con AMD (52/53) y ELF (marzo).
- **[La SEC responde 403 por exceso de pedidos y el agente lo reporta como acceso denegado]** → El limitador de 5/s y la caché lo hacen improbable. El log registra el status.
- **[La caché en memoria se pierde al reiniciar y en serverless es por instancia]** → Aceptado mientras no haya despliegue. La interfaz de `source/cache.ts` permite pasar a Postgres sin tocar herramientas ni agente.
- **[Fixtures recortados que dejan de mostrar una trampa]** → Lista explícita de señuelos en el script, y un test que comprueba que siguen en los fixtures.
- **[Un crecimiento sobre una base chica da un porcentaje enorme (la ganancia neta de ELF pasa de 3,0 M a 39,4 M entre dos trimestres: ≈ +1.200 %)]** → Es correcto aritméticamente y la procedencia muestra los dos valores. El prompt pide nombrar los dos valores cuando el crecimiento es de ganancia. Las bases cero o negativas ya quedan como no calculables.
- **[El modelo calcula un crecimiento que la herramienta no da (de varios años, de EPS)]** → El prompt lo prohíbe, el esquema solo acepta `measure` del conjunto cerrado, y un porcentaje sin celda queda "no verificado".
- **[La aclaración de "ingreso neto" en el `summary` no se chequea de forma determinista]** → La etiqueta del dato la genera el código, así que la métrica nunca es ambigua en `dataPoints`. El texto se revisa a mano en las corridas.

## Migration Plan

1. Sección de preparación: actualizar `cross-spawn` y correr la línea de base 3× de Market Data. Las decisiones 2, 6, 10 y 14 ya están confirmadas.
2. Extraer el harness y migrar Market Data en commits chicos. Corridas 3× al final de la sección.
3. Construir Filings encima.

No hay despliegue: el rollback es revertir commits. Las variables nuevas no afectan a Market Data, porque solo se exigen al crear el agente de Filings.

## Open Questions

- Ninguna abierta para la sección 2. La carpeta del runner de evals quedó en `evals/core/`, junto a los casos de cada agente.
