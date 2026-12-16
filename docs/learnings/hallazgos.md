# Hallazgos: trampas que no eran obvias

Trampas que encontré trabajando en el proyecto y que pueden volver a aparecer en otro cambio. Cada una dice qué pasa, cómo se nota y cómo se resuelve. El detalle está en el doc de la sección donde apareció.

## AI SDK

### El input inválido nunca llega a `execute`

- **Qué pasa:** el AI SDK valida el input con `inputSchema` antes de llamar a `execute`. Si no valida, la llamada termina en un `tool-error` y `execute` no corre.
- **Cómo se nota:** un test que llama a `execute` con un input inválido no prueba lo que pasa de verdad. Además, TypeScript no deja pasarle un input sin validar, porque el tipo es el de salida del esquema.
- **Cómo se resuelve:** probar el esquema con `safeParse` + `toolErrorFromInputIssues` (lo mismo que hace el redactor de la UI) y, de punta a punta, con un `MockLanguageModelV4` de `ai/test` que emite la llamada. Contar los pedidos a la fuente para comprobar que no hubo ninguno.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

### `tool.description` no siempre es un string

- **Qué pasa:** en esta versión el tipo es `string | (options) => string`.
- **Cómo se resuelve:** comprobar `typeof description === "string"` antes de usarla.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

### El harness manda al modelo todo el output de la herramienta

- **Qué pasa:** `citable` (en `lib/agents/core/agent.ts`) reemplaza el `toModelOutput` de cada herramienta por `{ toolCallId, result }` con el output completo.
- **Cómo se nota:** con los facts de la SEC, un pedido grande de `getFinancials` pesa unos 136 KB (unos 40.000 tokens).
- **Cómo se resuelve:** una proyección para el modelo (`toModelView`), separada del resultado completo que usa la verificación. Desde la sección 6, la definición de cada agente la declara en `modelViews` y `citable` la aplica; sin vista, el modelo recibe el output entero, como antes.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md) y [sección 6](add-filings-agent/6-agente-filings.md).

### Sin integración de telemetría, el AI SDK no emite spans en los tests

- **Qué pasa:** con un `NodeTracerProvider` en memoria y un modelo simulado, solo aparece la observación raíz del harness. El AI SDK no crea spans propios si no hay una integración de telemetría registrada.
- **Cómo se nota:** un test que busca el `functionId` del agente en los spans no encuentra ninguno.
- **Cómo se resuelve:** probar el trace con la observación raíz (nombre, tags y metadata) y el `functionId` en los settings del `ToolLoopAgent` (`createAgentSettings(...).telemetry`).
- **Dónde:** [add-filings-agent, sección 6](add-filings-agent/6-agente-filings.md).

### `toModelOutput` puede devolver una promesa

- **Qué pasa:** el tipo de retorno es `ToolResultOutput | PromiseLike<ToolResultOutput>`, y `ToolResultOutput` es una unión (`text`, `json`, `execution-denied`, …).
- **Cómo se nota:** `tsc` no deja leer `.type` ni `.value` directo en un test.
- **Cómo se resuelve:** hacer `await` del resultado y comprobar `type === "text"` antes de leer `value`.
- **Dónde:** [add-filings-agent, sección 6](add-filings-agent/6-agente-filings.md).

### El stream de UI lleva metadata del proveedor

- **Qué pasa:** los chunks `tool-input-*` que salen al cliente traen `providerMetadata` del gateway (por ejemplo, un `itemId` de OpenAI). El filtro de `core/ui-stream.ts` quita el texto y redacta los errores, pero no toca esa metadata.
- **Cómo se nota:** aparece en un `curl` al endpoint. Hoy no lleva claves ni datos del usuario.
- **Cómo se resuelve:** por ahora, nada. Si algún proveedor empieza a mandar algo sensible ahí, se filtra en `finishAgentUIStream`, que ya ve todos los chunks.
- **Dónde:** [guía del harness, endpoint](../guias/como-funciona-el-harness.md#cómo-un-agente-se-expone-como-endpoint).

## Agentes y prompts

### "Billones" no es "billions"

- **Qué pasa:** en español, "billones" es un millón de millones. Un modelo que escribe en español a partir de datos en inglés puede traducir "billions" por "billones" y multiplicar la cifra por mil.
- **Cómo se resuelve:** desde la 8.3, los números del resumen de Filings los escribe el servidor (marcadores `{d1}`), siempre en "millones". El check de formato del `summary` sigue rechazando "billones" como red de seguridad.
- **Dónde:** [add-filings-agent, sección 6](add-filings-agent/6-agente-filings.md).

### Una respuesta estructurada cortada por el tope de tokens falla entera

- **Qué pasa:** si el modelo llega a `maxOutputTokens` a mitad del JSON, no hay objeto válido y la consulta termina en error, no en una respuesta parcial.
- **Cómo se resuelve:** dimensionar el tope por el peor caso de la respuesta (en Filings, 36 datos citados entran en la mitad de 4096) y dejar lugar para el razonamiento del modelo.
- **Dónde:** [add-filings-agent, sección 6](add-filings-agent/6-agente-filings.md).

### El modelo mezcla el formato de números en español e inglés

- **Qué pasa:** aunque el prompt pide formato en español, el `summary` de Filings sale a veces con separadores en inglés: "13,377 millones" o "44.68%". En la misma corrida, otra respuesta escribió "13.377 millones" bien. Varía entre consultas.
- **Cómo se nota:** en las corridas del script (sección 7), con fixtures y en vivo. Los datos verificados no se ven afectados, porque los escribe el servidor.
- **Cómo se nota:** en la primera corrida de evals, 11 de 14 casos fallaron el check de formato del `summary`.
- **Cómo se resuelve:** el modelo ya no escribe los dígitos. Pone un marcador por dato (`{d1}`, `{d1.current}`), y el servidor lo reemplaza por el valor verificado, formateado en español (`formatSpanishValue`). Pedirlo mejor en el prompt no alcanzaba: era probabilístico.
- **Dónde:** [add-filings-agent, sección 6](add-filings-agent/6-agente-filings.md), [guía de evals](../guias/como-funcionan-las-evals.md) y la Decisión 18 del design.

### El modelo usa el año calendario como año fiscal

- **Qué pasa:** ante "julio a septiembre de 2026" de una empresa cuyo año fiscal cierra en marzo, el modelo pide `fiscalYear: 2026` y cita el Q2 de ese año fiscal (julio a septiembre de 2025).
- **Cómo se nota:** con la regla ya escrita en el prompt, `elf-fiscal-quarter` siguió fallando.
- **Cómo se resuelve:** la regla se escribe donde el modelo decide: en la descripción del parámetro `fiscalYear`, con el ejemplo de un año que cierra en marzo y la sugerencia de pedir con `null` y `limit` y elegir por `start` y `end`. Con eso pasó 3 de 3.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md) y la Decisión 18 del design.

### Un modelo chico agrega "contexto" que nadie pidió

- **Qué pasa:** ante una pregunta solo de métricas no-GAAP o por segmento, `gpt-5-4-mini` lista bien lo que no está, pero igual pide y cita los ingresos totales "como contexto".
- **Cómo se nota:** `non-gaap-segment` falló 0 de 3 después de tres redacciones (prompt, descripción de la herramienta, descripción de `dataPoints`).
- **Cómo se resuelve:** antes de una cuarta redacción, comparar modelos con las mismas evals, pasando `MODEL_FILINGS` en el shell. `gpt-5-4`, `gpt-6-sol` y `gpt-6-1-terra` pasaron 3 de 3 sin tocar el prompt.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md) y la Decisión 15 del design.

### Un check que pasa no garantiza el término

- **Qué pasa:** el prompt prohíbe "ingreso neto", pero en una corrida `gpt-6-sol` escribió "La ganancia neta (ingreso neto)": usó el término prohibido como aclaración.
- **Cómo se nota:** el check de `sofi-net-income-term` pasó, porque mira la cita (`netIncome`), no las palabras del resumen. Solo la revisión a mano de las 3 corridas lo encontró.
- **Cómo se resuelve:** por ahora, la revisión a mano que pide la 8.3. Un check determinista que busque "ingreso neto" en el `summary` lo atraparía siempre.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md) y la Decisión 15 del design.

### Un test del prompt no prueba que el modelo cumpla la regla

- **Qué pasa:** varios escenarios del spec de Filings son de comportamiento del modelo: no llamar herramientas fuera de dominio, no calcular un crecimiento compuesto, explicar los períodos anteriores al historial, listar un crecimiento sobre una pérdida, reintentar una sola vez un input rechazado. Para cada uno hay un test que comprueba que **la regla está escrita** en el prompt y, a veces, uno con modelo simulado que comprueba que el harness lo permite. Ninguno tiene un caso de eval con el modelo real.
- **Cómo se nota:** en la revisión de specs de la 9.4. `elf-fiscal-quarter` y `non-gaap-segment` mostraron que una regla escrita en el prompt puede no cumplirse 0 de 3 veces.
- **Cómo se resuelve:** si una regla importa, que tenga su caso de eval. Un test del prompt solo cuida que nadie la borre.
- **Dónde:** [guía de Filings](../guias/como-funciona-filings-sec.md) y la tarea 9.4 de `add-filings-agent`.

### Lo que cambia en el prompt va al final

- **Qué pasa:** la caché de prompts del proveedor reutiliza solo el **prefijo** idéntico. Una línea que cambia (la fecha de referencia) arriba de todo invalida todo lo que viene después.
- **Cómo se resuelve:** en Filings, la línea de la fecha va al final de las instrucciones y un test comprueba que todo lo anterior es igual para cualquier día. La fecha es solo día (sin hora), así que cambia una vez por día. En las evals no se nota, porque la fecha es fija.
- **Dónde:** `lib/agents/filings/prompt.ts`. Market Data todavía la tiene arriba.

## Herramientas y caché

### Una caché dentro de la herramienta dura una sola consulta

- **Qué pasa:** el harness crea las herramientas (`createTools`) en cada consulta.
- **Cómo se nota:** la segunda pregunta por la misma empresa vuelve a pedir companyfacts.
- **Cómo se resuelve:** la caché del proceso vive en `globalThis` con una clave `Symbol.for(...)`, como el limitador de la SEC, y se inyecta una propia en tests y evals.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

### No todo error es pasajero

- **Qué pasa:** "la empresa no presenta 10-K/10-Q" (NU) es un dato de la empresa, no una falla.
- **Cómo se resuelve:** se cachea como cualquier dato, mientras que 429, timeouts y cuerpos rotos no se cachean. Si la caché solo guarda resultados `ok`, el caso se representa como un `ok` con su propio estado.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

### Un código de error nuevo rompe la UI (a propósito)

- **Qué pasa:** `app/_components/market-data/client-schemas.ts` y `describe-step.ts` tienen mapas que cubren todos los `ToolErrorCode`.
- **Cómo se nota:** `npx tsc --noEmit` falla al sumar un código en `lib/tools/errors.ts`.
- **Cómo se resuelve:** agregar la entrada en los dos mapas, aunque ese agente nunca emita el código.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

## Datos de la SEC

### El número del año fiscal no alcanza para saber si cae en la ventana

- **Qué pasa:** el año fiscal se nombra por el año en que cierra. Con cierres a principios de enero, un "FY2021" puede terminar en 2022.
- **Cómo se resuelve:** el esquema solo rechaza lo imposible, y el caso dudoso se decide con el dataset, que conoce el cierre real de cada año.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

## Next.js

### Un route handler no se puede testear directo si usa `after`

- **Qué pasa:** un archivo `route.ts` de `app/` solo puede exportar los métodos HTTP y su configuración. Además, `after` de `next/server` lanza "`after` was called outside a request scope" si se llama fuera de un request, como en un test con `node:test`.
- **Cómo se nota:** un test que importa el `POST` de `app/api/.../route.ts` y le manda un `Request` falla antes de llegar al handler.
- **Cómo se resuelve:** el handler se arma con una fábrica en `lib/` (`createFilingsRoute`) que acepta `run` y `scheduleAfterResponse`. La ruta queda en `export const POST = createFilingsRoute()`, y los tests usan la fábrica con sus reemplazos.
- **Dónde:** [guía del harness, endpoint](../guias/como-funciona-el-harness.md#el-archivo-de-la-ruta-es-una-línea).

## Entorno

### `FILINGS_SOURCE` sin definir es `live`

- **Qué pasa:** el valor por defecto de `FILINGS_SOURCE` es `live`. Si `.env.local` no lo define, `next dev` le pregunta a la SEC en cada consulta al endpoint de Filings.
- **Cómo se resuelve:** para probar sin red, `FILINGS_SOURCE=fixtures` en `.env.local`. Para una corrida puntual en vivo, la variable del shell (ver el hallazgo siguiente).
- **Dónde:** [guía del harness, endpoint](../guias/como-funciona-el-harness.md#el-stream-qué-ve-el-cliente).

### `--env-file` no pisa las variables del shell

- **Qué pasa:** con `node --env-file=.env.local` (o `tsx`, que lo pasa), una variable que ya está en el entorno del proceso gana sobre la del archivo.
- **Cómo se nota:** `FILINGS_SOURCE=live npx tsx --env-file=.env.local ...` corre en vivo aunque `.env.local` diga `fixtures`.
- **Cómo se resuelve:** se usa a propósito para cambiar una variable en una sola corrida sin editar `.env.local`. Al revés, si una variable "no toma" el valor del archivo, revisar si está exportada en el shell.
- **Dónde:** [guía del harness, script](../guias/como-funciona-el-harness.md#probar-un-agente-sin-el-endpoint-scriptstry-filings-agentts).

### `tsx` con `await` de nivel superior

- **Qué pasa:** sin `"type": "module"` en `package.json`, un `.ts` suelto compila a CommonJS y falla con "Top-level await is currently not supported".
- **Cómo se resuelve:** usar la extensión `.mts` para scripts temporales, o envolver el código en una función `async`.
- **Dónde:** [add-filings-agent, sección 5](add-filings-agent/5-herramienta-getfinancials.md).

## Evals, gateway y Langfuse

### Langfuse Cloud ya no tiene `GET /api/public/traces`

- **Qué pasa:** el endpoint de traces devuelve 410 desde el 2026-11-16.
- **Cómo se resuelve:** usar `GET /api/public/v2/observations`, con `fields` (`core,basic,io,usage,model`), `fromStartTime`, `toStartTime` y `environment=eval`. La traza de una consulta es su observación raíz (`answer-filings-question`), y cada llamada al modelo es una observación `GENERATION` con su uso de tokens.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md).

### Una traza de eval no dice nada del User-Agent de la SEC

- **Qué pasa:** las evals usan fixtures, así que nunca se lee `SEC_USER_AGENT` ni sale un pedido a la SEC. Que no aparezca en sus trazas es trivial. Además, `scripts/try-filings-agent.ts` no configura el tracing (solo lo hacen `scripts/eval.ts` e `instrumentation.ts`), así que las consultas en vivo del script no llegan a Langfuse.
- **Cómo se nota:** en la 9.3 no había ninguna traza de Filings con `dataSource: sec`: todas eran del entorno `eval`.
- **Cómo se resuelve:** para revisar una traza en vivo, hacer la consulta por `next dev` con `FILINGS_SOURCE=live`. Lo que sí garantiza hoy que el User-Agent no se filtra son los tests de `sec.test.ts` (ni en el log ni en el resultado) y la máscara de `SECRET_ENV_VARS` en el tracing.
- **Dónde:** tarea 9.3 de `add-filings-agent`.

### La API de observaciones corta en `limit` sin avisar

- **Qué pasa:** `GET /api/public/v2/observations` devuelve como mucho `limit` resultados, del más nuevo al más viejo, y el resto queda en otra página.
- **Cómo se nota:** con `limit=100` y una ventana de una semana, las 100 raíces eran de las evals de ese día, y parecía que no había trazas de otros entornos.
- **Cómo se resuelve:** acotar la ventana (`fromStartTime`, `toStartTime`), filtrar por `environment` o seguir la paginación de `meta`. Para contar o sumar costos, verificar que el total de resultados sea menor que `limit`.
- **Dónde:** tarea 9.3 de `add-filings-agent`.

### El gateway nombra el modelo con el prefijo `system.ai.`

- **Qué pasa:** en Langfuse, las generaciones llegan como `system.ai.gpt-6-sol`, no como `gpt-6-sol`. Un modelo cargado con el patrón `(?i)^(gpt-6-sol)$` no coincide, y el costo queda en 0.
- **Cómo se nota:** la generación tiene uso de tokens pero `costDetails` vacío.
- **Cómo se resuelve:** un patrón que acepte el prefijo, como el que ya funciona para el mini: `(?i)^(system\.ai\.)?gpt-6-sol$`. Langfuse calcula el costo al recibir la generación: cambiar el modelo no corrige las anteriores.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md).

### Cada modelo informa tipos de uso distintos

- **Qué pasa:** `gpt-6-sol` informa `input`, `input_cached_tokens`, `input_cache_creation` (lo que escribe en la caché) y `output`, pero no `output_reasoning_tokens`. `gpt-5-4` y el mini no informan `input_cache_creation`.
- **Cómo se nota:** un precio sin `input_cache_creation` cobra 0 por cerca del 11 % de la entrada de una corrida.
- **Cómo se resuelve:** antes de cargar el precio, mirar qué claves trae `usageDetails` en una generación real del modelo y ponerle precio a cada una.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md).

### La caché de una corrida "fría" es más baja

- **Qué pasa:** la primera corrida después de un rato (o de cambiar el prompt) escribe la caché; las siguientes la leen.
- **Cómo se nota:** con `gpt-6-sol`, la primera de tres corridas seguidas leyó de la caché el 88,5 % de la entrada, y la segunda y la tercera, el 91,6 % y el 92,3 %.
- **Cómo se resuelve:** comparar una corrida fría con otra fría, no con el promedio de varias seguidas.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md).

### Un ID de modelo mal escrito falla en todos los casos, sin tokens

- **Qué pasa:** `MODEL_FILINGS` con un ID que el gateway no conoce pasa la validación de `lib/env.ts` (solo exige que no esté vacío). El gateway responde 400 `unknown model`.
- **Cómo se nota:** la corrida da 0/14 con 0 tokens, y cada caso dice `AI_NoOutputGeneratedError`. La causa real está más arriba en el log, en la etapa `model`.
- **Cómo se resuelve:** corregir el ID. Para confirmarlo, listar los modelos con `GET <gateway>/v1/models`.
- **Dónde:** [guía de evals](../guias/como-funcionan-las-evals.md).

## TypeScript y JavaScript

### Sin grupos con nombre en las regex

- **Qué pasa:** el `tsconfig` tiene `target: ES2017`, y los grupos con nombre (`(?<name>...)`) son de ES2018.
- **Cómo se nota:** `tsc` falla con TS1503.
- **Cómo se resuelve:** grupos posicionales. Los lookbehind (`(?<!...)`) sí andan, porque son del motor y no de la sintaxis que chequea `tsc`.
- **Dónde:** `evals/filings/summary-checks.ts`.

### Un mapa de conjuntos genéricos necesita funciones

- **Qué pasa:** `{ "market-data": suiteA, filings: suiteB }` tiene tipo `EvalSuite<A> | EvalSuite<B>`, y `runSuite(SUITES[agent])` no compila, porque TypeScript no infiere un genérico desde una unión.
- **Cómo se resuelve:** guardar funciones que ya llaman con su tipo: `{ filings: () => runSuite(filingsEvalSuite) }`.
- **Dónde:** `scripts/eval.ts`.

### `String.replace` interpreta `$` en el reemplazo

- **Qué pasa:** en el texto de reemplazo, `$&`, `` $` `` y `$'` insertan partes del texto original. Un reemplazo con código Markdown (comillas invertidas después de un `$`) corrompió un archivo.
- **Cómo se resuelve:** `split(a).join(b)` o una función como reemplazo (`replace(a, () => b)`), que no interpreta `$`.
- **Dónde:** edición de `design.md` en la 8.3.

### `Intl.NumberFormat("es-ES")` no agrupa los números de 4 cifras

- **Qué pasa:** en español, la convención es no separar los miles con 4 cifras (`1385`), y `Intl` la sigue.
- **Cómo se nota:** "1385,1 millones" en vez de "1.385,1 millones".
- **Cómo se resuelve:** `formatSpanishValue` agrupa a mano, siempre de a tres.
- **Dónde:** `lib/agents/filings/format.ts` y la Decisión 18 del design.
