# Design

## Context

- El repo es el scaffold de `create-next-app` con Next.js 16.4 (App Router, `cacheComponents: true`), React 19.3, TypeScript `strict` y alias `@/*` a la raíz. No hay `lib/`, route handlers ni dependencias de AI, zod u observabilidad instaladas.
- `.env.local` ya define `NEON_AI_GATEWAY_BASE_URL`, `NEON_AI_GATEWAY_TOKEN`, `FINNHUB_API_KEY`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` y `MODEL_MARKET_DATA`.
- Node local: v22.23. Es el mínimo que exigen AI SDK 7 y `@langfuse/vercel-ai-sdk` (`>=22`). Node 22 terminó su mantenimiento en abril de 2026, así que para producción conviene Node 24 LTS.
- La versión vigente del AI SDK es la **7** (`ai@7.0.183`, la instalada). Respecto de la 6 cambia nombres que este diseño usa: `system` → `instructions`, `stepCountIs` → `isStepCount`, `experimental_telemetry` → `telemetry`, la telemetría OTel salió del paquete `ai`, y los helpers `result.toUIMessageStream*()` quedaron deprecados en favor de helpers sin estado (`toUIMessageStream({ stream })`). Al implementar, cada API se verifica contra `node_modules/ai/docs/` (skill `ai-sdk`), no de memoria.
- El Neon AI Gateway informa precios por token en `/v1/models`, en el campo `pricing` (`prompt`, `completion` e `input_cache_read`, en USD por token). Verificado el 2026-11-26 para `gpt-5-4-nano`: 0.0000002 / 0.00000125 / 0.00000002. Langfuse no lee esos precios del gateway: hay que cargarlos como definición de modelo (Decisión 9). models.dev queda como respaldo si algún modelo viene con `pricing: null`.
- Motivación: ver proposal.md (Why). Requisitos: ver `specs/`.

## Goals / Non-Goals

**Goals:**
- Que las herramientas y la fuente de datos sean un módulo que otros agentes importen tal cual.
- Que un solo núcleo del agente sirva al route handler (streaming) y al script de evals (sin HTTP).
- Que la procedencia de cada dato la ponga el servidor, no el modelo.

**Non-Goals:**
- Conversación multi-turno: cada consulta es una sola pregunta sin historial.
- Caché de respuestas de Finnhub.
- Reintentos automáticos ante errores de Finnhub (el modelo decide con el error tipado).
- Un framework de agentes externo (Mastra u otro): alcanza con `ToolLoopAgent`, que es la abstracción de agente del propio AI SDK.

## Decisions

### 1. Estructura de módulos

```
lib/
  env.ts                         # lectura y validación zod de env (server-only)
  llm/models.ts                  # resuelve el modelo de cada agente desde su variable de entorno
  market-data/
    schemas.ts                   # ticker, fechas, formas de resultado, códigos de error
    errors.ts                    # tipo ToolError y mapeo HTTP → código
    source/types.ts              # interfaz MarketDataSource
    source/finnhub.ts            # implementación en vivo
    source/fixtures.ts           # implementación desde evals/fixtures
    source/index.ts              # elige la fuente según MARKET_DATA_SOURCE
    tools.ts                     # createMarketDataTools(source) → { getQuote, getHistoricalPrices, getKeyMetrics }
  agents/market-data/
    config.ts                    # MAX_STEPS, MAX_OUTPUT_TOKENS, MAX_QUESTION_CHARS
    prompt.ts                    # instructions del agente (incluye la fecha de referencia)
    output-schema.ts             # esquema zod de la respuesta final
    agent.ts                     # createMarketDataAgent({ source, referenceDate }) → ToolLoopAgent
    run.ts                       # runMarketDataAgent({ question, correlationId, source? }): agente + traza raíz + verificación
    ui-message.ts                # MarketDataUIMessage (InferAgentUIMessage + parte data-answer)
    verify-sources.ts            # cruza dataPoints con las llamadas reales
  observability/tracing.ts       # LangfuseSpanProcessor (máscara) + registerTelemetry; lo usan instrumentation.ts y scripts/eval.ts
components/
  ui/                            # primitivas de shadcn (button, textarea, collapsible, trace), generadas por el CLI
  utils.ts                       # cn() de shadcn; fuera de lib/ porque lib/ es solo servidor
app/
  api/agents/market-data/route.ts
  page.tsx                       # renderiza MarketDataDesk (reemplaza la página por defecto)
  _components/
    section.tsx                  # contenedor de sección: encabezado (ícono + MAYÚSCULAS gris) y tarjeta blanca
    agent-trace/                 # AgentTrace reutilizable: grupos de pasos por agente; no conoce herramientas
    market-data/                 # MarketDataDesk (useChat), QuestionForm, AnswerCard,
                                 # describe-step.ts (mapa de textos por herramienta), client-schemas.ts
instrumentation.ts
evals/
  fixtures/finnhub/{quote,candle,metric}/<TICKER>.json
  cases.ts                       # 10 preguntas + checks
scripts/eval.ts
```

Todo lo que está bajo `lib/` empieza con `import "server-only"`. **Alternativa descartada:** poner las herramientas dentro de la carpeta del agente; eso las acopla y contradice `market-data-tools`.

### 2. Fuente de datos detrás de una interfaz

`MarketDataSource` expone `quote(ticker)`, `candles(ticker, from, to)` y `metrics(ticker)` y devuelve **la respuesta cruda con forma de Finnhub**. Las herramientas validan esa forma con zod, la normalizan y agregan la procedencia. Los fixtures guardan JSON con la misma forma que Finnhub, así que el modo eval pasa por el mismo parseo y la misma validación que el modo en vivo. La fuente se elige con `MARKET_DATA_SOURCE=live|fixtures` (por defecto `live`), y `runMarketDataAgent` acepta una fuente inyectada para las evals.

**Alternativa descartada:** que los fixtures guarden el resultado ya normalizado. Es más simple, pero las evals dejarían de cubrir el parseo de Finnhub.

### 3. Cliente de Finnhub

- Base fija `https://finnhub.io/api/v1`; las rutas son constantes (`/quote`, `/stock/candle`, `/stock/metric`). Los parámetros van con `URLSearchParams` solo después de validarlos, así que ningún input del usuario toca el host ni la ruta.
- La clave va en el header `X-Finnhub-Token`, **nunca en la query string**, para que no aparezca en URLs registradas por spans o logs.
- Timeout de 8 s con `AbortSignal.timeout`. Mapeo de errores: 429 → `RATE_LIMITED`, 401/403 → `ACCESS_DENIED`, 5xx/red/timeout/cuerpo inválido → `UPSTREAM_UNAVAILABLE`.
- `NOT_FOUND`: en quote, `c === 0 && t === 0`; en candle, `s === "no_data"`; en metric, `metric` vacío.
- Velas: resolución `D`; `from`/`to` se convierten a timestamps unix en UTC.
- Métricas: `peTTM`, `grossMarginTTM`, `operatingMarginTTM`, `netProfitMarginTTM`, `revenueGrowthTTMYoy` y `epsGrowthTTMYoy` (con su período). Si falta un campo, va `null`.

### 4. Herramientas como `tool()` del AI SDK con errores como valor

`createMarketDataTools(source)` devuelve las tres herramientas, con `inputSchema` zod `.strict()` y ticker `^[A-Z]{1,5}(\.[A-Z]{1,2})?$`. `execute` nunca lanza: devuelve `{ ok: true, data, provenance }` o `{ ok: false, error: { code, message } }`. Así el modelo ve el error y puede seguir, y la UI distingue el error de herramienta (resultado `ok: false`, tarjeta `error`) del error del sistema.

**Input inválido: sin revalidación en `execute`.** Si el modelo manda un input que falla `inputSchema`, el AI SDK no llama a `execute`: marca la llamada como inválida (`invalid: true`, `dynamic: true`) y le devuelve al modelo un `tool-error` con el mensaje de validación. Ese mensaje solo contiene el input que mandó el propio modelo y los issues de zod, sin datos sensibles, y lo ayuda a corregirse en el paso siguiente. Por eso `execute` no revalida.

Hacia el cliente, el SDK emite ese caso como chunks `tool-input-error` y `tool-output-error` con `errorText`. El endpoint (Decisión 7) reemplaza ese `errorText` antes de enviarlo. Para eso valida el `input` del chunk con el `inputSchema` de la herramienta y lo mapea con `toolErrorFromInputIssues`: `INVALID_TICKER` si el problema está en el ticker, `INVALID_INPUT` si no. El `errorText` pasa a ser `JSON.stringify({ code, message })`, con el mensaje fijo de `toolError`. El `tool-output-error` con el mismo `toolCallId` recibe el mismo texto, y cualquier otro `tool-output-error` recibe `UPSTREAM_UNAVAILABLE`. La UI (Decisión 8) muestra el paso en estado `error`; el código y el mensaje se ven al expandirlo.

**Alternativa descartada:** lanzar excepciones y dejar que el SDK las serialice; el mensaje crudo podría filtrar detalles internos al modelo y al cliente.

### 5. Loop del agente: `ToolLoopAgent` con `stopWhen` y salida estructurada

El skill `ai-sdk` recomienda usar la abstracción de agente del SDK (`ToolLoopAgent`) en lugar de armar el loop a mano con `streamText`. `ToolLoopAgent` acepta las mismas opciones que `streamText`/`generateText` y expone `agent.stream()` (route handler) y `agent.generate()` (evals), así que sigue habiendo un solo núcleo.

- `agent.ts` exporta una fábrica, porque la fuente y la fecha de referencia cambian por invocación: `createMarketDataAgent({ source, referenceDate })` → `new ToolLoopAgent({ model, instructions, tools: createMarketDataTools(source), stopWhen: isStepCount(MAX_STEPS), maxOutputTokens, output: Output.object({ schema }), prepareStep, telemetry: { functionId: "market-data-agent" } })`. La pregunta entra como `prompt` en `stream()`/`generate()`.
- En AI SDK 7 el system prompt se pasa como `instructions` (ya no `system`), y el helper de límite es `isStepCount` (ya no `stepCountIs`).
- Límites en `agents/market-data/config.ts`: `MAX_STEPS = 8`, `MAX_OUTPUT_TOKENS = 1024`, `MAX_QUESTION_CHARS = 500`. El default de `ToolLoopAgent` es 20 pasos, así que `stopWhen` se fija explícitamente.
- **La salida estructurada cuenta como un paso.** Según la documentación del SDK, generar el objeto final consume un paso del loop; por eso `MAX_STEPS = 8` deja hasta 7 pasos con herramientas más el de la respuesta.
- **Respuesta parcial al llegar al límite:** con `prepareStep`, en el último paso permitido (`stepNumber === MAX_STEPS - 1`) se fija `activeTools: []` para forzar la respuesta final. Si eso ocurrió, el servidor marca `isPartial: true`. En ese paso, `prepareStep` también agrega a las `instructions` un aviso (`STEP_LIMIT_NOTICE`) para que el modelo sepa por qué ya no tiene herramientas. El criterio es "se usaron todos los pasos": si el modelo ya tenía todo y respondió justo en el paso forzado, la respuesta igual sale como parcial (falso positivo aceptado; con 8 pasos es raro).
- **Un solo camino de ejecución:** `runMarketDataAgent` usa `agent.stream()` y devuelve `{ stream, completion }`. El route handler reenvía `stream`; las evals solo esperan `completion` (las promesas del resultado consumen el stream por su cuenta). Así no hace falta un camino aparte con `agent.generate()`.
- **Tipos de UI:** `ui-message.ts` define `MarketDataUIMessage` a partir de `InferAgentUIMessage<typeof agent>` más la parte `data-answer`, y el cliente lo usa en `useChat<MarketDataUIMessage>()` para tener tipadas las partes `tool-*`.
- **Fecha de referencia:** las `instructions` incluyen la fecha actual (o una fija en modo eval) para que el modelo resuelva "ayer" y "el último mes" sin adivinar.
- **Textos para el usuario:** `summary` y cada `reason` de `unavailable` van en el idioma de la pregunta y en términos del usuario, sin nombres de herramientas, códigos de error ni nombres de campos (por ejemplo, "solo hay métricas TTM"). La UI los muestra tal cual, así que un `reason` en otro idioma o con `NOT_FOUND` llega a la pantalla. El motivo fijo que agrega el servidor (`"no verificado"`, Decisión 6) no pasa por el modelo y queda en español.
- **Números en el texto:** el `summary` redondea para lectura (2 decimales en precios y ratios). En `dataPoints`, `value` sigue siendo el número exacto de la herramienta; el redondeo para mostrarlo lo hace la UI (`format.ts`).
- **Alternativa considerada:** una herramienta final `submitAnswer` con el esquema como input y `toolChoice: "required"`. Queda como plan B si `Output.object` combinado con tools no se comporta bien con los modelos del gateway; las specs no cambian.

### 6. Procedencia verificada por el servidor

El esquema que ve el modelo pide, en cada `dataPoint`, `label`, `value`, `unit`, `ticker` y `toolCallId`. Al terminar, `verify-sources.ts` recorre los resultados de herramientas de **todos** los pasos (en AI SDK 7, `result.toolResults` ya acumula todos los pasos; `finalStep` es solo el último) y, para cada `dataPoint`:

- si `toolCallId` corresponde a un resultado `ok: true` de esa consulta, completa `source` (`provider`, `endpoint`, `fetchedAt`) **desde el resultado real**;
- si no, lo saca de `dataPoints` y lo agrega a `unavailable` con el motivo "no verificado".

El modelo nunca escribe la procedencia, así que no la puede inventar.

**Ajustes de la implementación (tarea 3.3):**
- **El modelo tiene que ver el `toolCallId`.** En la primera prueba con `gpt-5-4-nano`, el ID de la llamada no le llegaba al modelo como texto: inventó citas como `getQuote:AAPL` y todos los datos quedaron como "no verificado". `agent.ts` envuelve cada herramienta con `toModelOutput`, que le muestra al modelo `{ toolCallId, result }`. Solo cambia lo que lee el modelo: `toolResults`, el stream hacia la UI y la verificación usan el resultado original. Vive en el agente y no en `lib/market-data`, porque la cita es una necesidad de este agente.
- **El ticker también se verifica.** Un dato se acepta solo si su `ticker` coincide con el de la procedencia del resultado citado. Si no, un precio de MSFT citado con una llamada de AAPL saldría con una fuente válida pero equivocada.

**Ajustes tras las evals (tareas 7.5–7.7).** La primera corrida de evals mostró dos datos que la verificación dejaba pasar: un valor de relleno (−1 o 0) para una métrica que vino en `null`, citando la llamada real, y una variación porcentual mal calculada por el modelo.

- **Cada dato nombra su campo de origen.** El `dataPoint` del modelo suma `field` y `date`. `field` es un enum con las rutas válidas de cada herramienta:
  - `getQuote` (endpoint `quote`): `price`, `change`, `changePercent`, `open`, `high`, `low`, `previousClose`.
  - `getKeyMetrics` (`metric`): `metrics.peRatio`, `metrics.grossMargin`, `metrics.operatingMargin`, `metrics.netMargin`, `metrics.revenueGrowth`, `metrics.epsGrowth` (apunta al `value` de la métrica).
  - `getHistoricalPrices` (`candle`): `candles.open`, `candles.high`, `candles.low`, `candles.close`, `candles.volume`, con `date` = la fecha de la vela.

  `date` es `"YYYY-MM-DD"` para los campos de velas y `null` para el resto: una vela no se identifica solo con la ruta. Un enum, y no un string con patrón, porque el esquema ya limita las rutas en el JSON Schema que ve el modelo (y no usa patrones; ver la Decisión 5).
- **Se verifica el campo exacto, no "el valor en algún lugar".** Un dato se acepta solo si `field` corresponde al endpoint del resultado citado (según su procedencia) y ese campo de ese resultado tiene exactamente `value`, con margen solo para el error de punto flotante, no de redondeo. Buscar el valor en cualquier parte del resultado deja pasar coincidencias: en la eval, −13.27 % coincidía con la variación entre otros dos cierres, y un margen bruto etiquetado como P/E pasaría.
- **Campo en `null`: no disponible.** Si el campo citado vino en `null`, el dato se descarta y va a `unavailable` con el motivo fijo "el proveedor no informa este dato" (no "no verificado": la cita es correcta, el dato no existe). Cualquier otra falla (campo de otro endpoint, fecha sin vela, valor distinto) va como "no verificado". En los dos casos, si el modelo ya listó en `unavailable` un ítem con el mismo ticker y etiqueta, no se agrega un segundo y queda el motivo del modelo.
- **Omitir en lugar de rellenar.** `value` sigue siendo `number` obligatorio: `dataPoints` es una lista y omitir el dato ya es posible. No se vuelve `nullable`, porque un `null` en `dataPoints` duplicaría `unavailable` y le daría al modelo un lugar para el dato faltante. La descripción de `dataPoints` y de `value` en el esquema y el prompt dicen que un dato faltante o en `null` no va en `dataPoints`. El prompt suma "Never put in `dataPoints` a value you did not obtain from a tool".
- **Variaciones calculadas por el servidor.** `modelAnswerSchema` suma `changes: [{ key, label, ticker, kind: "percent" | "absolute", from: { toolCallId, date }, to: { toolCallId, date } }]`. El modelo cita los dos cierres y nunca escribe el número. `verify-sources.ts` busca en cada resultado citado (exitoso, endpoint `candle`, mismo ticker) el cierre de esa fecha y calcula `(to − from) / from × 100` (`percent`) o `to − from` (`USD`), sin redondear (redondea la UI). El resultado entra en `dataPoints` como un dato verificado más, con la etiqueta del modelo, el `toolCallId` y la fuente del cierre `to`, `field` = `computed.percentChange` o `computed.absoluteChange` y `date` = la fecha de `to`. Si la cita no es válida, la fecha no tiene vela, el ticker no coincide o `from` es 0, la variación va a `unavailable` como "no verificado".
- **Marcadores en el resumen.** El modelo no escribe el número calculado ni en `summary`: pone `{key}` (por ejemplo `{c1}`) y el servidor lo reemplaza por el valor con 2 decimales y `%` o `$`. Un marcador sin variación verificada se reemplaza por "(no disponible)".
- **Prompt:** se quita el permiso de calcular la variación entre dos cierres y se reemplaza por usar `changes`. Sigue permitido comparar valores ("cuál es mayor").
- **La respuesta final** suma `field` y `date` en cada dato; el resto de la forma, el stream y la UI no cambian.
- **Evals:** no cambian ni las expectativas ni las tolerancias; `range-change` sigue esperando −13.19 ±0.05. El check de "número en el resultado citado" de `evals/checks.ts` queda como red independiente (más laxa) de la verificación del servidor.

**Ajustes tras la segunda ronda de evals (tarea 7.9).** Tres corridas dieron 10/10, 8/10 y 8/10, con fallas nuevas: cierres citados sin fecha, "ZZZZ" descartado sin consultar y `price` reportado como cierre de ayer.

- **El esquema exige la fecha de las velas.** `dataPoint` es una unión de dos formas: campo de cotización o métricas con `date: null`, o campo `candles.*` con `date: string`. En JSON Schema es un `anyOf`. Una regla condicional (`if`/`then`) no sirve: el modo estricto de la salida estructurada no la admite, y sí admite `anyOf` dentro de objetos. La ruta de Responses que usa el gateway para OpenAI manda `strict: true` (default de `strictJsonSchema` en `@ai-sdk/openai` 3.0.147), así que el modelo no puede generar un campo de vela sin fecha. Si un modelo no respetara el esquema, zod rechaza la salida y la consulta termina con el error genérico. La comprobación de `readField` para una vela sin fecha queda como defensa.
- **Prompt:** "el cierre de ayer es `previousClose`, nunca `price`"; "nunca decidas por tu cuenta que un ticker no existe: si cumple el formato, llamá a la herramienta"; "los campos de velas necesitan la fecha".
- **Prompt más corto, sin perder reglas.** Cada cosa se dice una vez: lo que describe un campo (rutas de `field`, forma de `changes`, `label`, `unavailable`) vive en las `describe()` del esquema, que el modelo también recibe, y el prompt se queda con las reglas de comportamiento. Se unieron reglas repetidas (sin códigos de error en el motivo aparecía tres veces). Instrucciones: de 6 048 a 3 888 caracteres; esquema: de 2 739 a 3 782 (la unión repite los campos comunes); total, −13 %.

### 7. Endpoint y protocolo de streaming

- `POST /api/agents/market-data`. El cuerpo `{ question }` se valida con zod `.strict()`, con un tope de 500 caracteres (`trim`, no vacío). Si falla, responde 400 genérico.
- Se genera un `correlationId` (`crypto.randomUUID()`) que va en el header `x-correlation-id`, en los metadatos del trace y en los logs.
- La respuesta es un UI message stream del AI SDK: `createUIMessageStream<MarketDataUIMessage>({ execute, onError })` + `createUIMessageStreamResponse`. Dentro de `execute`, el stream del agente se convierte con el helper sin estado `toUIMessageStream({ stream: result.stream })` y se mezcla con `writer.merge(…)`; los métodos `result.toUIMessageStream()`/`toUIMessageStreamResponse()` están deprecados en AI SDK 7 y no se usan. Las partes `tool-*` se transmiten tal cual (estados `input-available`, `output-available`, `output-error`), y la respuesta final se emite con `writer.write({ type: "data-answer", … })` **después** de validarla y verificarla. Las partes de texto del objeto estructurado en curso se filtran antes del merge y no se reenvían.
- Antes del merge, los chunks `tool-input-error` y `tool-output-error` pasan por el reemplazo de `errorText` de la Decisión 4: el cliente nunca recibe el texto original del SDK, solo `{ code, message }` con un código del conjunto cerrado.
- No se usa `createAgentUIStreamResponse`: entrega el stream del agente directo y no deja intercalar la verificación de fuentes antes de la parte final.
- `onError` devuelve siempre `"No pudimos completar la consulta. Referencia: <correlationId>"`, y el error real va a `console.error` con el `correlationId`.
- Si falta `MODEL_MARKET_DATA` o alguna variable de Neon o Finnhub, `lib/env.ts` lanza al resolverla. El handler lo captura, responde 500 genérico y lo registra.
- `lib/llm/models.ts` crea el provider con `createNeon({ baseURL, apiKey })` a partir de `getNeonGatewayEnv()` y `getMarketDataModelId()` de `lib/env.ts`, en lugar de la instancia `neon` por defecto, que lee `process.env` por su cuenta. Así hay una sola fuente de configuración, y una variable faltante sale como `EnvError` (con el nombre, sin el valor) antes de cualquier request. `lib/env.ts` valida por sección y al usarla, no al importarla, así que las evals en modo fixtures no exigen `FINNHUB_API_KEY`.
- `@neon/ai-sdk-provider` rechaza con `APICallError` y pone en `error.message` el motivo textual del gateway. Ese texto nunca llega al cliente: queda solo en el log del servidor.

**Ajustes de la implementación (sección 4):**
- **La conversión vive en `lib/agents/market-data/ui-stream.ts`** (`toMarketDataUIStream` y `createToolErrorRedactor`), no en el route: así se testea con un modelo simulado, sin HTTP. El route valida, crea el `correlationId`, llama a `runMarketDataAgent` y hace `writer.merge(toMarketDataUIStream(…))`.
- **Orden de `data-answer`:** `toUIMessageStream` va con `sendFinish: false`; un `TransformStream` filtra las partes de texto, reemplaza los `errorText` y, en `flush` (cuando el stream del agente ya terminó), espera `completion` y escribe `data-answer` y después `finish`. También va `sendReasoning: false`, porque la UI no muestra razonamiento.
- **Los esquemas para el reemplazo** salen de `createMarketDataInputSchemas(now)` en `lib/market-data/tools.ts`, con el mismo reloj que las herramientas, para que una regla como "no futuro" dé el mismo resultado.
- **Un solo registro por falla:** `ToolLoopAgent` imprime los errores del stream si no tiene `onError`, sin `correlationId`. `run.ts` le pasa `onError` con el `correlationId` (las evals tampoco leen el stream, y `completion` rechaza con un `NoOutputGeneratedError` sin `cause`, así que ese log es el único con el detalle). El stream de UI solo pone el texto genérico para esos errores y registra una vez las fallas que no pasaron por el stream (por ejemplo, una respuesta final que no valida).
- **`redactToolErrors: false`:** con un `onError` propio, `toUIMessageStream` reemplazaría el `errorText` de los errores de herramienta con ese `onError`. Se desactiva para que lo reemplace `createToolErrorRedactor` con el código tipado.

### 8. UI

**Librerías.** shadcn/ui con estilo `radix-nova`, color base `neutral`, variables CSS e `iconLibrary: "hugeicons"`. Los componentes se copian a `components/ui/` y pasan a ser código propio. Íconos: solo los gratuitos de Hugeicons (`@hugeicons/react` + `@hugeicons/core-free-icons`, estilo Stroke Rounded), con `<HugeiconsIcon icon={…} />` e imports estáticos. No se usan lucide ni AI Elements.

**Datos.** `MarketDataDesk` (cliente) usa `useChat<MarketDataUIMessage>()` de `@ai-sdk/react` con `DefaultChatTransport` (el tipo se importa con `import type`, así que no arrastra código de servidor al cliente). Su `prepareSendMessagesRequest` envía solo `{ question }`, con el texto del último mensaje del usuario. Cada consulta empieza de cero (`setMessages([])` antes de `sendMessage`), por el Non-Goal de multi-turno. Las opciones se verificaron en `node_modules/ai/docs/07-reference/02-ai-sdk-ui/01-use-chat.mdx` y `ai/src/ui/ui-messages.ts`.

**Flujo.** Una columna centrada (`max-w-3xl`):
1. Formulario con textarea, contador `n/500` y botón "Analizar" (naranja). Con `status` en `submitted`/`streaming`, el botón dice "Analizando…" y está deshabilitado.
2. En curso: la tarea en vivo, con un título en presente generado por código a partir de los tickers de las llamadas ("Consultando datos de AAPL…"; antes de la primera llamada, "Analizando la pregunta…"). Debajo, un paso por llamada, en orden de llegada.
3. Cuando llega `data-answer`, el progreso se reemplaza por `AnswerCard`, con los pasos colapsados al pie: "Cómo se obtuvo · N pasos · X s". La duración se mide en el cliente, del envío a la respuesta.
4. Con `status === "error"`, el progreso se reemplaza por el mensaje genérico con la referencia (se extrae `Referencia: <uuid>` de `error.message`; si no aparece, va solo el genérico) y el botón se rehabilita. `error.message` nunca se muestra crudo.

**Pasos.** `AgentTrace` se arma sobre el `Trace` de shadcn y recibe `TraceGroup[]` (`{ id, title, steps }`, un grupo por agente). Cada `TraceStep` tiene `status` (`pending` | `ok` | `error`), `text` y `detail` (`toolName`, `input`, `output` o `error`). El punto de estado es gris, verde o rojo. Al expandir un paso se ven el nombre real de la herramienta, los parámetros y el resultado crudo (`JSON.stringify(…, null, 2)` en un `<pre>` monoespaciado gris).

**Texto de cada paso.** `describe-step.ts` arma el texto con un mapa por herramienta, nunca con texto del modelo:

| Herramienta | En curso | Ok | `NOT_FOUND` |
|---|---|---|---|
| getQuote | Consultando el precio de AAPL… | Precio de AAPL: $236.10 | No hay datos de precio para ZZZZ |
| getHistoricalPrices | Consultando precios de AAPL del 2026-10-01 al 2026-10-31… | Precios de AAPL: 22 cierres del 2026-10-01 al 2026-10-31 | No hay precios históricos de ZZZZ en ese rango |
| getKeyMetrics | Consultando métricas de AAPL… | Métricas de AAPL: 5 de 6 disponibles | No hay métricas para ZZZZ |

- **Otros códigos:** "No se pudo consultar el precio de AAPL: <motivo>", con un motivo fijo por código.
- **Estados:** `input-*` es pendiente; `output-available` con `ok: true` es ok; `ok: false` y `output-error` son error.
- **`dynamic-tool` en `output-error`** (input inválido, Decisión 4): el `errorText` se valida con el `toolErrorSchema` de `client-schemas.ts`; si no valida, se usa un motivo genérico. Los códigos se declaran con `satisfies { [K in ToolErrorCode]: K }` (con `import type`), así que si el servidor agrega un código y el cliente no, falla la compilación.

**Respuesta final.** `AnswerCard` muestra el resumen y debajo una grilla de métricas: valor grande en `tabular-nums` formateado por `unit`, su etiqueta y la fuente en gris chico ("Finnhub · metric · 14:32"). Si hay datos no disponibles, cierra con una línea "No disponible: …". Si la respuesta es parcial, un aviso discreto.

**Estética** (referencia: dashboard claro):
- Solo modo claro, fondo `neutral-100`.
- Cada sección es un contenedor gris con encabezado chico (ícono + MAYÚSCULAS) y una tarjeta blanca de borde fino adentro, sin sombras fuertes.
- Naranja solo en el botón principal; verde para ok y variaciones positivas; rojo para errores.
- Los colores son tokens en `globals.css`, para ajustarlos después.

**Render seguro.** Solo nodos de texto de React: nada de `dangerouslySetInnerHTML`, renderer de markdown, ni links o imágenes armados desde contenido del modelo o de las herramientas.

### 9. Tracing con Langfuse (integración para AI SDK 7)

Para AI SDK 7, Langfuse recomienda su integración `@langfuse/vercel-ai-sdk` registrada con `registerTelemetry`, más `LangfuseSpanProcessor` para exportar. El esquema anterior (`experimental_telemetry: { isEnabled: true }` + spans OTel emitidos por `ai`) es el "legacy setup" de AI SDK 6 y no aplica.

- `lib/observability/tracing.ts` exporta `setupTracing()`: crea un `LangfuseSpanProcessor` (con `mask`), lo registra en un `NodeTracerProvider` y llama a `registerTelemetry(new LangfuseVercelAiSdkIntegration())`. Devuelve el procesador para poder hacer `forceFlush()`. Se usa `NodeTracerProvider` (la variante que la guía de Langfuse muestra para Next.js, sin restricción de versión) en lugar de `NodeSDK`, cuya guía pide `@opentelemetry/sdk-node` `<0.300.0`.
- `instrumentation.ts` → `register()`: si `NEXT_RUNTIME === "nodejs"` y están las tres variables de Langfuse, llama a `setupTracing()`. Si faltan, emite un `console.warn` y no registra nada; sin integración registrada, AI SDK 7 no emite telemetría.
- **Telemetría del agente:** con la integración registrada, AI SDK 7 emite telemetría por defecto (opt-out). El agente solo fija `telemetry: { functionId: "market-data-agent" }`; no hace falta `isEnabled: true`. Cada llamada al modelo aparece como `generation` (modelo y tokens) y cada herramienta como `tool` (argumentos, resultado y duración), anidadas bajo la ejecución del agente.
- **Traza raíz:** `run.ts` abre una observación raíz con `startActiveObservation("answer-market-data-question", …)` de `@langfuse/tracing` y ejecuta el agente dentro de `propagateAttributes({ traceName: "answer-market-data-question", metadata: { correlationId, dataSource }, tags: ["market-data-agent"] })`. La observación raíz tiene como **input solo la pregunta** y como **output la respuesta verificada** (no los argumentos crudos de la función), y se cierra cuando termina la verificación, no cuando vuelve `stream()`. Nombres estables, en verbo y sin el ID del modelo, según la guía de buenas prácticas de Langfuse.
- **Sin `sessionId`:** cada consulta es de un solo turno y sin historial (Non-Goals), así que no se agrupa en sesiones; el `correlationId` va en metadata.
- **Entorno:** `LANGFUSE_TRACING_ENVIRONMENT` (`development`/`production`; las evals usan `eval`) para que las trazas de prueba no se mezclen con las reales.
- **Filtro:** se usa el filtro por defecto de `LangfuseSpanProcessor` (exporta spans de Langfuse y de GenAI/LLM). Los spans HTTP automáticos de Next.js quedan afuera, así que no salen URLs ni headers. Pasar `shouldExportSpan` reemplazaría ese filtro, así que no se define uno propio.
- **Máscara:** el `mask` del `LangfuseSpanProcessor` se aplica al input, el output y la metadata de cada observación. Reemplaza por `[REDACTED]` los valores de las claves configuradas y los patrones `Bearer …` y `nt_live_…`. Es una segunda barrera por si algo se filtra en un argumento.
- **Flush:** en el route handler, `after(() => spanProcessor.forceFlush())` de `next/server`, para no demorar la respuesta. El procesador exporta en lote y sus errores no se propagan.
- **Costo:** el gateway informa precios en `/v1/models`, pero Langfuse no los toma de ahí. Langfuse calcula el costo cruzando el nombre del modelo de la generation con sus definiciones de modelo. Para los IDs que no conozca, se carga una vez una definición con los precios de `/v1/models` de la branch (models.dev como respaldo). Se carga desde **Project Settings > Models** o con `langfuse-cli` (API de modelos); es configuración, no código. **Alternativa descartada:** calcular el costo en código con una tabla de precios propia; duplica datos que cambian y Langfuse ya lo resuelve.

### 10. Evals

- `evals/fixtures/finnhub/…`: JSON estáticos con forma de Finnhub para AAPL, MSFT y NVDA (quote, candle de un mes fijo, metric). Ningún fixture para `ZZZZ`.
- `evals/cases.ts`: 10 casos `{ id, question, expect: { toolsCalled, numbers: [{ label, value, tolerance }], unavailable?, isPartial? } }`. Incluyen al menos: cierre en una fecha, variación porcentual en un rango, P/E, márgenes, combinación de quote + metric, comparación entre dos tickers, ticker inexistente y rango invertido.
- `scripts/eval.ts` llama a `runMarketDataAgent` con la fuente de fixtures y una fecha de referencia fija (espera `completion`, sin leer el stream; ver Decisión 5), consume el resultado completo y aplica checks deterministas sobre la respuesta verificada y la lista de llamadas a herramientas. Imprime una tabla, el total `N/10` y los tokens, y termina con `process.exitCode = 1` si algo falla.
- Script npm: `"eval": "tsx --conditions=react-server --env-file=.env.local scripts/eval.ts"`. `--conditions=react-server` hace que `import "server-only"` no lance fuera de Next, y `--env-file` evita sumar `dotenv`.
- Tracing en evals: `instrumentation.ts` no corre fuera de Next, así que el script llama a `setupTracing()` si están las variables de Langfuse, con `LANGFUSE_TRACING_ENVIRONMENT=eval`, y hace `await spanProcessor.forceFlush()` antes de salir. Sin el flush, un script corto termina antes de exportar y las trazas se pierden.
- Las evals usan el modelo real vía gateway: consumen créditos y tienen algo de variabilidad. Los checks se apoyan en valores numéricos y en herramientas llamadas, no en el texto del resumen.
- **Criterio de aceptación (tarea 7.9).** Una corrida sola no alcanza para aceptar un cambio del agente: se corren 3 seguidas sobre el mismo código. Los casos de datos inventados tienen que pasar 3 de 3, y el resto, al menos 2 de 3. Son de datos inventados los casos cuya respuesta correcta exige no presentar un dato que no existe: hoy, `unknown-ticker` y `missing-metric`. `range-change` ya no lo es: el modelo no escribe la variación (la calcula el servidor), así que, si falla, falta un dato pero no hay uno inventado. Por qué la asimetría: un dato inventado llega al usuario como verdadero, y una falla esporádica en otro caso (por ejemplo, no traer un cierre) se ve como un faltante. El criterio se aplica a mano sobre las tres tablas; automatizarlo (una marca por caso y un modo `--runs 3` en el script) queda como mejora posible.

### 11. Tests unitarios sin runner nuevo

Los tests unitarios (validación, mapeo de errores, parseo de Finnhub, verificación de fuentes, checks de evals) usan `node:test` + `node:assert` ejecutados con `tsx`. Para Finnhub, los tests inyectan un `fetch` falso en el cliente, sin red. De la UI, el render seguro se testea con `renderToStaticMarkup` (de `react-dom/server`, ya instalado); el flujo de streaming se verifica en el navegador.

El script se divide en dos, porque con `--conditions=react-server` `react-dom/server` lanza "not supported in React Server Components":
- `test:server`: `tsx --conditions=react-server --test "lib/**/*.test.ts" "evals/**/*.test.ts"` (la condición hace que `import "server-only"` no lance fuera de Next).
- `test:ui`: `tsx --test "app/**/*.test.ts" "app/**/*.test.tsx"`, sin la condición. Los módulos de cliente no importan `server-only` (los tipos de `lib/` entran solo con `import type`).
- `test`: corre los dos en secuencia. **Alternativa descartada:** `vitest`, que sería una dependencia más sin ganancia real a este tamaño.

### 12. Dependencias — APROBADAS

Aprobada por el usuario e instalada en la tarea 1.2 con `--save-exact`.

| Paquete | Versión instalada | Tipo | Para qué | Alternativa sin el paquete |
|---|---|---|---|---|
| `ai` | 7.0.183 | runtime | `ToolLoopAgent`, `tool`, `Output`, `isStepCount`, `registerTelemetry`, UI message stream | — (es el stack definido) |
| `@neon/ai-sdk-provider` | 1.6.0 | runtime | provider del gateway; se instancia con `createNeon` y la config validada de `lib/env.ts`, y enruta por dialecto. Soporta `ai@^6 \|\| ^7` | `@ai-sdk/openai` con `createOpenAI` con `apiKey` = `NEON_AI_GATEWAY_TOKEN` y `baseURL` = `NEON_AI_GATEWAY_BASE_URL` + `/openai/v1` |
| `@ai-sdk/react` | 4.0.188 | runtime | `useChat` y el parseo del stream en el cliente (depende de `ai@7.0.183` exacta) | parsear el stream SSE a mano (más código y más frágil) |
| `zod` | 4.6.7 | runtime | esquemas de inputs, herramientas, Finnhub y salida | — (pedido explícito) |
| `server-only` | 0.0.1 | runtime | hace fallar el build si se importa código de servidor desde el cliente | ninguna equivalente |
| `@langfuse/otel` | 6.1.1 | runtime | `LangfuseSpanProcessor` (filtro por defecto, `mask`, `forceFlush`) | SDK con instrumentación manual de cada paso |
| `@langfuse/vercel-ai-sdk` | 6.1.1 | runtime | `LangfuseVercelAiSdkIntegration` para `registerTelemetry` de AI SDK 7 (requiere `ai >=7 <8` y Node ≥ 22) | `@ai-sdk/otel` genérico, con menos mapeo al modelo de datos de Langfuse |
| `@langfuse/tracing` | 6.1.1 | runtime | `startActiveObservation` y `propagateAttributes` para la traza raíz (nombre, input/output, metadata) | trazas sin input/output legibles en la raíz |
| `@opentelemetry/sdk-trace-node` | 2.12.1 | runtime | `NodeTracerProvider` que recibe los spans | `@vercel/otel` v2+ con `registerOTel` |
| `@opentelemetry/resources` | 2.12.1 | runtime | `resource` del proveedor con `service.name = research-desk` (agregado en la tarea 6.3) | `service.name` queda como `unknown_service:<ruta de node>` |
| `@opentelemetry/api` | 1.9.1 | runtime | peer de los paquetes de Langfuse (`^1.9.0`) y del SDK de OTel 2.x (`<1.10.0`); 1.10.0 rompe la resolución. Se instala explícita | — |
| `tsx` | 4.23.15 | dev | correr `scripts/eval.ts` y los tests `node:test` con alias `@/` y `--conditions` | type stripping nativo de Node 22, que exige extensiones `.ts` en imports y no resuelve `@/` |

Notas de la instalación (2026-11-26):
- Se tomaron las `latest` de ese día. `ai` y `@ai-sdk/react` subieron de patch respecto del diseño (7.0.181 → 7.0.183 y 4.0.186 → 4.0.188), porque `@ai-sdk/react` fija `ai` en versión exacta y con la versión vieja habría quedado una segunda copia de `ai`.
- `@opentelemetry/api` bajó a 1.9.1: con 1.10.0, `npm install` falla por el peer `<1.10.0` de `@opentelemetry/core` y `@opentelemetry/sdk-trace-node` 2.x.
- npm instaló solos los peers de `@langfuse/otel`: `@opentelemetry/core` y `@opentelemetry/sdk-trace-base` 2.12.1, y `@opentelemetry/exporter-trace-otlp-http` 0.223.2. `@ai-sdk/otel` llega como dependencia de `@langfuse/vercel-ai-sdk`.
- `npm audit`: 0 vulnerabilidades. `npm ls`: sin errores de peers, una sola copia de `ai`, `zod` y `@opentelemetry/api`.

Notas de la actualización de OpenTelemetry (2026-12-01, aprobada por el usuario):
- `@opentelemetry/sdk-trace-node` pasó de 2.12.0 a 2.12.1, y se agregó `@opentelemetry/resources` 2.12.1. `sdk-trace-node` fija `core`, `sdk-trace-base` y `context-async-hooks` con versión exacta; `@langfuse/otel` los pide como peers con rango (`^2.0.1`), que npm resuelve a la última patch. Con todo en 2.12.1, `npm ls` y `node_modules` muestran una sola copia de cada paquete `@opentelemetry/*` (fuera de la copia de `api` que Next trae compilada).
- Al actualizar cualquiera de estos paquetes, mantener `sdk-trace-node` y `resources` en la misma patch que resuelven los peers de `@langfuse/otel`, y verificar con `npm ls`.
- `npm audit` informa una vulnerabilidad crítica en `cross-spawn` 7.0.6 que no viene de este cambio: llega por `eslint`, `shadcn` y `@ai-sdk/mcp`. Quedó como riesgo aceptado (ver Risks y la tarea 8.3).

**UI — aprobada (tarea 5.1).** Se aprobó también `cn`, después de confirmar con `npm view cn repository maintainers` que el repositorio es `shadcn-ui/cn` (si no, iban `clsx` + `tailwind-merge`). No incluye `lucide-react`.

| Paquete | Versión | Tipo | Para qué |
|---|---|---|---|
| `@hugeicons/react` | 1.1.10 | runtime | componente `HugeiconsIcon` (peer `react >=16`) |
| `@hugeicons/core-free-icons` | 4.4.0 | runtime | íconos gratuitos, con import estático por ícono |
| `radix-ui` | 1.8.1 | runtime | primitivas accesibles: el `Collapsible` de Trace y el `Slot` del Button |
| `class-variance-authority` | 0.7.1 | runtime | variantes del Button |
| `cn` | 0.5.2 | runtime | el `cn()` que usa shadcn ahora; reemplaza a `clsx` + `tailwind-merge` |
| `tw-animate-css` | 1.4.0 | dev | animación de abrir y cerrar del Collapsible |
| `shadcn` | 4.23.1 | dev | el CLI y `shadcn/tailwind.css` (utilidad `shimmer` del Trace) |

## Risks / Trade-offs

- **Velas de Finnhub en plan gratuito** → `/stock/candle` devuelve 403 en el plan gratuito (confirmado en vivo el 2026-12-02, tarea 8.2). Mitigación: `ACCESS_DENIED` tipado, que el agente reporta como dato no disponible; las evals usan fixtures y no dependen de esto. Ver Open Questions.
- **Rate limit de Finnhub (60 req/min en el plan gratuito)** → con 8 pasos por consulta, unas pocas consultas simultáneas pueden agotarlo. Mitigación: `RATE_LIMITED` tipado y sin reintentos automáticos.
- **`Output.object` + tools varía entre modelos** → algunos modelos pueden terminar sin objeto válido. Según `@neon/ai-sdk-provider`, salida estructurada y tools en varios pasos están verificadas con modelos de OpenAI (incluido Codex), Meta, Alibaba y Zhipu; **Gemini no las soporta** por el gateway, y Claude no figura en esa lista. Mitigación: elegir `MODEL_MARKET_DATA` de una familia verificada y que figure con `enabled: true` en `/v1/models`; validación y error genérico (ya en la spec), y plan B con una herramienta `submitAnswer` (Decisión 5).
- **Opciones de llamada que el gateway descarta** → según el modelo, el provider descarta `temperature`, `topP` o las penalties y lo informa en `result.warnings`. Mitigación: el agente no depende de esas opciones (solo `maxOutputTokens`); las advertencias se registran en el log del servidor.
- **AI SDK 7 es solo ESM y exige Node ≥ 22** → Next.js y `tsx` cargan ESM sin cambios; el `package.json` declara `"engines": { "node": ">=22" }`.
- **Endpoint público sin auth ni rate limit propio** → cualquiera que llegue a la URL consume créditos del gateway y cuota de Finnhub. Mitigación en este cambio: límites de pasos, tokens y largo de la pregunta. Auth y rate limiting quedan fuera de alcance; no conviene desplegarlo público así.
- **Costo en Langfuse depende de las definiciones de modelo** → si el ID de `MODEL_MARKET_DATA` no matchea ninguna definición, el trace muestra tokens pero costo vacío. Mitigación: cargar la definición en Langfuse al elegir el modelo (tarea explícita). Cargadas: `neon-gateway/gpt-5-4-nano` (6.4) y `neon-gateway/gpt-5-4-mini` (7.10).
- **SDK de OTel duplicado y deprecado** → `@opentelemetry/sdk-trace-node@2.12.0` traía `core`/`sdk-trace-base` 2.12.0, y los peers de `@langfuse/otel` resolvieron 2.12.1. Además, npm marca `sdk-trace-node` como deprecado en favor de `@opentelemetry/sdk-trace`. Resuelto (2026-12-01): con `sdk-trace-node` en 2.12.1 queda una sola copia de cada paquete. Riesgo que sigue: una versión nueva de los peers puede volver a duplicarlos si no se actualizan juntos (ver las notas de la actualización de OpenTelemetry). La deprecación sigue pendiente: migrar a `@opentelemetry/sdk-trace` requiere aprobación, porque es otra dependencia.
- **`cross-spawn` 7.0.6 con una vulnerabilidad crítica (riesgo conocido y aceptado, 2026-12-01)** → `npm audit` informa GHSA-ghv9-86vm-4v8m (CVE-2026-137199): inyección de comandos solo en Windows, al pasar argumentos no confiables a un `.bat`/`.cmd`. Se corrige en 7.1.0, y 7.1.1 y 7.1.2 corrigen otro aviso (GHSA-w3gc-668g-rf8f) y una regresión. Llega por tres caminos, ninguno de este cambio: `eslint` y `shadcn` (devDependencies; `shadcn` llega vía `execa`) y `@ai-sdk/react` → `@ai-sdk/mcp`. Por qué el riesgo es bajo:
  - Solo lo ejecutan herramientas de desarrollo (`eslint`, el CLI de `shadcn`), con argumentos que escribimos nosotros, no entradas de usuarios ni del modelo.
  - No se usa en runtime: `@ai-sdk/react` solo importa tipos de `@ai-sdk/mcp`, y en `@ai-sdk/mcp` solo lo usa el subpath `mcp-stdio`, que no importamos. El build de producción no lo contiene.

  Mitigación: no se actualiza todavía. Las 7.1.x se publicaron entre el 28 y el 29 de noviembre de 2026, ya hubo dos correcciones en un día y no tienen provenance. Se espera al menos una semana sin reportes antes de `npm update cross-spawn` (tarea 8.3). Los rangos de todos los paquetes que lo traen aceptan 7.1.x, así que no hacen falta `overrides` ni `npm audit fix --force`. No se usa 8.x, que pide Node ≥ 22.13, es solo ESM y no la pide ningún paquete.

  **Decisión (2026-12-02, tarea 8.3, decisión del usuario):** este change se archiva con el riesgo aceptado y `cross-spawn` en 7.0.6. La actualización a 7.1.x se hace en el próximo change (el segundo agente), con un issue de GitHub como recordatorio. Al 2026-12-02, 7.1.2 lleva 3 días publicada y 8.0.0 salió el mismo 2026-11-29; la semana sin reportes se cumple a partir del 2026-12-06. Los criterios y verificaciones de la tarea 8.3 siguen siendo los que se aplican en ese change.
- **Trace es un componente reciente de shadcn** → su API puede cambiar en el registry. Mitigación: el código queda copiado en `components/ui/` y no depende de actualizaciones.
- **Evals con modelo real** → cuestan créditos y pueden variar. Mitigación: checks numéricos con tolerancia y fecha de referencia fija.
- **`cacheComponents` activo** → el route handler es `POST`, así que no se prerenderiza. La página de chat es un componente cliente sin datos de servidor, así que no aplican restricciones de prerender.

## Migration Plan

No hay datos ni APIs previas. El despliegue consiste en aprobar dependencias, instalar y hacer merge. Rollback: revertir el commit. Las variables de entorno nuevas (`MARKET_DATA_SOURCE`) tienen valor por defecto.

## Open Questions

- ~~¿El plan de Finnhub tiene acceso a `/stock/candle`?~~ **Respondida (2026-12-02, tarea 8.2): no.** Con el plan gratuito, Finnhub responde 403 y `getHistoricalPrices` devuelve `ACCESS_DENIED` en vivo; el agente lo reporta como dato no disponible, sin inventar cierres. Queda así hasta cambiar de plan o de proveedor para históricos. No cambia specs ni tareas; las evals siguen cubriendo los históricos con fixtures.
- ~~¿Qué modelo va en `MODEL_MARKET_DATA` en producción?~~ **Cerrada (2026-12-02, tarea 7.10): `gpt-5-4-mini`.** Ver la decisión abajo.

### Decisión: modelo del agente de market data (`gpt-5-4-mini`)

`MODEL_MARKET_DATA` pasa de `gpt-5-4-nano` a `gpt-5-4-mini` (`.env.example` actualizado). Los dos son de la familia OpenAI, con salida estructurada y tools en varios pasos verificadas por el provider, y figuran con `enabled: true` en `/v1/models`. Se compararon con el mismo código (prompt y esquema de la 7.9), con 3 corridas seguidas de `npm run eval` cada uno:

| | `gpt-5-4-nano` | `gpt-5-4-mini` |
|---|---|---|
| Aciertos por corrida | 9/10 · 9/10 · 9/10 | 10/10 · 10/10 · 10/10 |
| `unknown-ticker` (datos inventados) | 0/3: responde sin consultar y dice que "ZZZZ" no tiene formato válido | 3/3 |
| Resto de los casos | 3/3 cada uno | 3/3 cada uno |
| Criterio de aceptación (spec de `agent-evals`) | No cumple | Cumple |
| Costo por corrida (Langfuse, con caché) | USD 0.0067 | USD 0.0172 (≈ 2.6×) |
| Tiempo por corrida (10 casos) | ≈ 26 s | ≈ 28 s |
| Precio por token (entrada / salida / caché) | 0.0000002 / 0.00000125 / 0.00000002 | 0.00000075 / 0.0000045 / 0.000000075 |

**Motivo.** Nano falla de forma sistemática el único caso de datos inventados que no se resuelve en el servidor: decide por su cuenta que un ticker válido no existe y le da al usuario un motivo falso, a veces como si hubiera consultado ("el proveedor no devolvió una cotización"). No es un problema del prompt: un A/B con nano (mismo arnés, solo cambia el texto) dio 1/5 con el prompt de la 7.8 y 3/5 con el actual, y la regla explícita "si cumple el formato, llamá a la herramienta" no alcanzó. Mini cumple el criterio con un costo de unos 2 centavos de dólar por corrida de evals y una latencia parecida. Con unos 5 000 tokens de entrada por consulta, cada consulta cuesta del orden de USD 0.002 con mini.

**Alternativa descartada:** seguir con nano y forzar desde el servidor (reemplazar el motivo cuando el modelo responde sin llamar a ninguna herramienta). No hace que el modelo consulte, solo tapa el motivo falso, y agrega una regla en el servidor que depende de detectar tickers en texto libre. No se implementa.

**Cambios de modelo a futuro.** Antes de cambiar `MODEL_MARKET_DATA` (a otro modelo o a otra versión), el control previo son las evals: 3 corridas seguidas de `npm run eval` con el modelo nuevo, evaluadas con el criterio de aceptación, y la definición de precio cargada en Langfuse (Decisión 9, tarea 6.4). Si el modelo nuevo no cumple, se reabre esta decisión; la protección en el servidor queda como opción, no como requisito.
