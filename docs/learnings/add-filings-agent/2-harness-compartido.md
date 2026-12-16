# 2. Harness compartido y migración de Market Data

## Qué se hizo

Saqué de Market Data todo lo que no es propio de ese agente y lo llevé a un *harness* compartido en `lib/agents/core/`, para que el agente de Filings no tenga que copiar unas 450 líneas. Market Data quedó como una **definición** más algunos archivos cortos que la conectan. Fueron siete pasos, cada uno con su commit y con `npm test`, lint y tsc en verde:

1. `lib/tools/`: códigos de error de herramienta, ticker y reloj.
2. `core/definition.ts`, `core/agent.ts` y `core/prompt.ts`, más la definición de Market Data.
3. `core/run.ts` y `core/log.ts`: la consulta, el trace y los logs.
4. `core/verify.ts`: la verificación de las citas.
5. `core/ui-stream.ts`: el stream que recibe el navegador.
6. `core/route.ts` y `core/request.ts`: el endpoint HTTP.
7. `evals/core/`: el runner de evals y el guard de red, con `npm run eval -- market-data`.

## Qué es un harness

El modelo solo sabe una cosa: recibir texto (y la lista de herramientas) y devolver texto o un pedido de llamar a una herramienta. Todo lo que hace falta para que eso sea una función útil de la app queda afuera del modelo:

- armar el prompt con la fecha de hoy;
- ejecutar las herramientas que pide y devolverle los resultados;
- cortar si da demasiadas vueltas;
- comprobar que los números de la respuesta salen de verdad de alguna herramienta;
- registrar todo en un trace;
- mandar al navegador solo lo que corresponde, sin filtrar errores internos;
- validar el request HTTP.

Ese "todo lo de alrededor" es el **harness** (en inglés, el arnés con el que se ata y se guía a un caballo). Hasta ahora estaba escrito a mano adentro de Market Data. La idea del corte es que el harness sea el mismo para todos los agentes y que cada agente aporte solo lo que lo hace distinto: su prompt, sus herramientas, el esquema de su respuesta y cómo verificarla. Ese aporte es la **definición del agente** (`AgentDefinition`).

## Cómo viaja una consulta

```
navegador ── POST /api/agents/market-data { question }
   │
   ▼
core/route.ts  createAgentRoute
   │  valida el body con core/request.ts (si falla → 400, el modelo no corre)
   │  crea el correlationId (header x-correlation-id)
   │  agenda after(forceFlush) para exportar el trace al terminar
   ▼
core/run.ts  runAgent(definición, construir agente)
   │  abre el trace raíz (traceName, tags, correlationId)
   │  construye el agente:
   │     core/agent.ts  createAgentSettings  ◄── definición: modelo, prompt, límites, esquema
   │                    createAgentTools     ◄── definición: herramientas (+ citable)
   │     market-data/agent.ts  new ToolLoopAgent({...settings, tools})
   ▼
ToolLoopAgent (AI SDK)   loop: modelo → herramienta → modelo → … → objeto final
   │  core/agent.ts prepareStep: en el último paso saca las herramientas
   │  y agrega STEP_LIMIT_NOTICE (core/prompt.ts)
   │
   ├──► stream ─────────────────────────────┐
   │                                        ▼
   │                         core/ui-stream.ts  finishAgentUIStream
   │                            quita el texto del JSON a medio armar
   │                            redacta los errores de herramienta
   │                            espera completion y escribe data-answer + finish
   │                                        │
   └──► completion                          │
          definición.finalize ─► verificación de citas (core/verify.ts
          + lo propio del agente) ─► answerSchema + isPartial ──┘
                                            ▼
                                   navegador (UI message stream)

errores en cualquier punto → core/log.ts  [market-data-agent] request failed
                           → al cliente: "No pudimos completar la consulta. Referencia: <id>"
```

## Qué pieza hace qué

| Pieza | Qué hace | Qué pone el agente |
|---|---|---|
| `lib/tools/` | Errores tipados (`INVALID_TICKER`, `NOT_FOUND`…), ticker y reloj. No conoce agentes ni dominios | Nada |
| `core/definition.ts` | El contrato: qué tiene que aportar cada agente | Todo lo de la columna de la derecha |
| `core/prompt.ts` | La fecha de referencia formateada y el aviso de último paso | El texto de sus instrucciones |
| `core/agent.ts` | Settings comunes del `ToolLoopAgent`: límite de pasos, salida estructurada, último paso sin herramientas, telemetría. Hace citables las herramientas (el modelo ve el `toolCallId` de cada resultado) | Sus herramientas, modelo y límites |
| `core/run.ts` | Corre la consulta dentro de un trace de Langfuse, junta las llamadas y resultados, calcula `isPartial` y valida la respuesta final | `finalize` (su verificación) y `answerSchema` |
| `core/verify.ts` | El patrón de verificación: índice de resultados por `toolCallId`, mismo ticker, mismo número, `unavailable` sin duplicados | Cómo leer el número citado de su resultado |
| `core/ui-stream.ts` | Filtra y completa el stream hacia el navegador | Sus tres chunks ya tipados |
| `core/route.ts` y `request.ts` | Endpoint: body estricto, 400/500 genéricos, correlationId, flush del trace | El tope de caracteres y la conexión de su consulta |
| `core/log.ts` | Un formato de log por falla, con prefijo del agente | Su `id` |
| `evals/core/` | Loop de evals, tabla, totales, tokens y guard de red (`finnhub.io`, `sec.gov`) | Sus casos, checks y fixtures |

## Conceptos clave

- **Definición de agente:** un objeto con datos y funciones (sin clases ni herencia) que describe al agente. El harness la recibe como parámetro. Agregar Filings va a ser escribir otra definición, y el router del cambio siguiente va a poder registrar definiciones.
- **Genéricos de TypeScript:** `runAgent` funciona para cualquier agente porque sus tipos son parámetros (`TOOLS`, `MODEL_OUTPUT`, `ANSWER`). Así el compilador sigue sabiendo, por ejemplo, que la respuesta de Market Data tiene `dataPoints` con `field`, aunque el harness no lo sepa.
- **Guard de red:** en las evals se reemplaza `fetch` por uno que rechaza y cuenta cualquier request a las fuentes reales. Si una herramienta se escapara de los fixtures, la corrida falla en vez de gastar la cuota de Finnhub o pegarle a la SEC.

## Decisiones

- **Cada agente construye su `ToolLoopAgent`.** El plan era un `createAgent(definición)` que lo devolviera armado. No compiló: el tipo de los settings del SDK depende de las herramientas de una forma que TypeScript no resuelve cuando las herramientas son genéricas. Después de dos intentos frené y elegiste la opción de construirlo en cada agente: el harness arma todo menos las herramientas (`createAgentSettings`) y las herramientas por separado (`createAgentTools`), y el agente junta las dos en tres líneas. Las alternativas eran castear con `as` (lo que AGENTS.md pide evitar) o tipar las herramientas como genéricas sueltas (se pierde la inferencia del mensaje de UI).
- **Lo mismo en el stream de UI:** el harness no puede construir un chunk `data-answer` de un tipo genérico, así que el agente le pasa sus tres chunks ya armados.
- **Primero reexportaciones, después imports directos.** Durante la migración, los nombres viejos (`lib/market-data/errors.ts`, `toolErrorSchema` desde `schemas.ts`, `UNVERIFIED_REASON` desde `verify-sources.ts`, etc.) siguieron existiendo como reexportaciones, para mover el código sin tocar ningún test a la vez. Al cerrar la sección las quité: borré `lib/market-data/errors.ts` y `lib/agents/market-data/log.ts` y `request.ts`, que solo reexportaban o envolvían el core (los dos últimos ya no los importaba nadie después del paso 6), y apunté los imports a `lib/tools/` y `lib/agents/core/`. Así cada nombre tiene un solo lugar de dónde importarse. Quedan los alias que fijan los tipos de Market Data (`MarketDataRunResult = AgentRunResult<MarketDataAnswer>`, `CreateMarketDataAgentOptions`, …), porque ahí sí hay algo propio del agente.
- **El mapeo de inputs inválidos es del harness**, no de cada agente como decía el design: ya era genérico en `lib/tools/`. Actualicé la Decisión 2.
- **Runner en `evals/core/`**, al lado de `evals/market-data/`, y no en `lib/evals/`: es código de evals, no de la app.

**Costo:** para leer el flujo completo hay que mirar `core/` y la definición, y los tipos genéricos son más difíciles de leer que el código escrito a mano para un solo agente. Lo compensa que Filings no va a duplicar `run`, `ui-stream` ni `route`.

## Cómo probé que el comportamiento no cambió

- **Tests existentes sin tocar los esperados.** Entre la línea de base y el final, en los tests existentes solo cambiaron imports: 3 líneas por mover los casos de evals de carpeta y, al quitar las reexportaciones, los imports que ahora apuntan a `lib/tools/` y `lib/agents/core/`. Lo comprobé con el diff: ninguna línea que no sea de import cambió, y ningún valor esperado tampoco.
- **Tests nuevos que fijan lo que antes no estaba cubierto:**
  - la definición conserva nombres, límites y las instrucciones idénticas carácter por carácter (hash del texto);
  - el trace conserva nombre, tags y metadata, y el log de error su prefijo. Ese test lo corrí primero contra el código viejo y después contra el nuevo;
  - tests propios de `verifyCitations`, del route y del guard de red.
- **`next dev` con una consulta real desde la UI:** se ven los pasos y la respuesta como antes, sin errores en el servidor.
- **3 corridas de evals** comparadas con la línea de base (abajo).

| | Antes | Después |
|---|---|---|
| `market-data/agent.ts` | 118 líneas | 31 |
| `market-data/run.ts` | 177 | 26 |
| `market-data/verify-sources.ts` | 238 | 213 |
| `market-data/ui-stream.ts` | 167 | 65 |
| `market-data/log.ts` y `request.ts` | 43 + 20 | borrados |
| `lib/market-data/errors.ts` | 52 | borrado |
| `app/api/agents/market-data/route.ts` | 108 | 32 |
| `scripts/eval.ts` | 165 | 81 |
| `lib/agents/core/` | — | 9 archivos, ~1000 líneas |
| Tests (servidor + UI) | 252 + 18 | 268 + 18 |

`verify-sources.ts` casi no bajó porque lo propio de Market Data (campos por endpoint, variaciones entre fechas y marcadores) se queda en el agente, como estaba previsto.

## Evals: línea de base contra después

Las mismas condiciones que la línea de base: fuente de fixtures, fecha de referencia 2025-01-31 y el mismo modelo. Las 3 corridas de después usan el runner nuevo (`npm run eval -- market-data`).

| Caso | Línea de base | Después |
|---|---|---|
| close-on-date | 3/3 | 3/3 |
| yesterday-close | 3/3 | 3/3 |
| range-change | 3/3 | 3/3 |
| pe-ratio | 3/3 | 3/3 |
| margins | 3/3 | 3/3 |
| quote-plus-metric | 3/3 | 3/3 |
| compare-two-tickers | 3/3 | 3/3 |
| unknown-ticker | 3/3 | 3/3 |
| inverted-range | 3/3 | 3/3 |
| missing-metric | 3/3 | 3/3 |
| **Total por corrida** | 10/10 · 10/10 · 10/10 | 10/10 · 10/10 · 10/10 |

- Ningún caso bajó de 3/3, así que no hubo trace que comparar.
- Todos los casos siguen resolviéndose en 2 pasos.
- Los tokens por corrida quedaron en unos 50.000 (50.224, 50.178 y 50.067), igual que antes: el prompt y las herramientas que ve el modelo no cambiaron.
- Requests bloqueados por el guard: 0 a `finnhub.io` y 0 a `sec.gov` en las tres corridas.

## Problemas

- **`ToolLoopAgent` con herramientas genéricas** no tipaba (ver Decisiones). Lo resolví frenando a los dos intentos, como pide AGENTS.md.
- **La salida del modelo con tipo genérico:** el SDK la devuelve como un tipo que no se puede estrechar sin aserción. `runAgent` la vuelve a validar con el esquema de la definición. Revisé que el esquema de Market Data no tiene transformaciones, así que el resultado es idéntico.
- **Un test mío mal planteado:** en el test de `sameNumber` usé una diferencia de 1e-8 como si fuera "otro número", pero cae dentro de la tolerancia de punto flotante. El código estaba bien; cambié el ejemplo por una diferencia de redondeo real.

## Para recordar

- Un refactor sin cambio de comportamiento se prueba con algo que ya pasaba antes: tests sin tocar los esperados, un test nuevo corrido primero contra el código viejo y las evals comparadas por caso.
- Cuando el sistema de tipos se resiste a una abstracción genérica, a veces lo más sano es que cada caso concreto escriba tres líneas en vez de forzar la abstracción con aserciones.
