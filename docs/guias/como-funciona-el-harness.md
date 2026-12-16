# Cómo funciona el harness, en palabras simples

Recorrido completo de una consulta a un agente de Research Desk: qué hace el harness (`lib/agents/core/`), qué aporta cada agente, cómo se verifica que el modelo no invente datos y cómo se expone el agente como endpoint. Los ejemplos son de Market Data y, en la parte del endpoint, de Filings: los dos agentes funcionan igual.

## La idea en una frase

El **core** (el harness) sabe **cómo correr cualquier agente**: construirlo, ejecutar el loop, trazar y verificar. Cada **agente** le pasa **qué es** (su definición), **cómo se construye** (su fábrica) y **qué le preguntaron** (las options).

## Las tres cosas que cada agente le pasa al core

```ts
// lib/agents/market-data/run.ts
return runAgent(marketDataAgentDefinition, createMarketDataAgent, options);
//              └── definición            └── fábrica          └── la consulta
```

### 1. La definición: un objeto con todo lo propio del agente

```ts
// lib/agents/market-data/definition.ts
export const marketDataAgentDefinition = {
  id: "market-data-agent",
  limits: { maxSteps, maxOutputTokens, maxQuestionChars },
  getModel: getMarketDataModel,
  getSource: getMarketDataSource,
  buildInstructions: buildMarketDataInstructions,   // el prompt
  createTools: ...,                                   // las tools
  modelOutput: { schema: modelAnswerSchema, ... },   // lo que escribe el modelo
  finalize: verifySources,                            // la verificación propia
  answerSchema: marketDataAnswerSchema,               // la respuesta final
} satisfies AgentDefinition<...>;
```

- Es un **objeto**, no una función. **Una** de sus propiedades, `finalize`, es una función.
- `finalize: verifySources` es `clave: valor`: guarda la función **sin llamarla** (sin paréntesis). Igual que `<button onClick={handleClick}>` en React.
- En `lib/agents/core/definition.ts` está el **tipo** `AgentDefinition`: el **contrato** que dice qué propiedades tiene que tener toda definición. No ejecuta nada. El `satisfies` del final chequea que la definición lo cumpla.

### 2. La fábrica: construye un agente nuevo en cada consulta

```ts
// lib/agents/market-data/agent.ts
export function createMarketDataAgent(options) {
  return new ToolLoopAgent({
    ...createAgentSettings(marketDataAgentDefinition, options),   // modelo, prompt, límites
    tools: createAgentTools(marketDataAgentDefinition, options),  // las tools, envueltas con citable
  });
}
```

`createMarketDataAgent` **no es el agente**: lo **construye**. Cada consulta necesita su propio agente, con su fecha de referencia, su fuente y, en los tests, un modelo simulado.

### 3. Las options: los datos de esta consulta

| Campo | Qué es | De dónde sale |
|---|---|---|
| `question` | La pregunta del usuario | El body del POST |
| `correlationId` | El ID de la consulta, para logs y trazas | Lo crea el route |
| `referenceDate` | La fecha de "hoy" | Lo crea el route |
| `source` | La fuente de datos (live o fixtures) | Por defecto, `definition.getSource()` |
| `model`, `maxSteps` | Modelo y límite de pasos | Por defecto, los de la definición; los tests pasan otros |

## El recorrido de una consulta

```
POST /api/agents/market-data  { question }
  → route.ts: valida, crea correlationId y referenceDate
  → market-data/run.ts: runAgent(definición, fábrica, options)
  → core/run.ts:
      1. agent = createAgent(...)                      ← construir
      2. result = agent.stream({ prompt: question })   ← el loop ReAct
      3. toolResults → definition.finalize(...)        ← verificar
      4. answerSchema.parse(...)                       ← validar la respuesta
      5. completion: { answer, toolCalls, toolResults, stepCount, usage }
```

### El loop (paso 2)

`agent.stream` es el loop **ReAct** del AI SDK: el modelo piensa, pide una tool, el servidor la ejecuta, le devuelve el resultado, y se repite hasta que el modelo responde o se acaban los pasos.

### `core/run.ts` no sabe qué agente está corriendo

```ts
export async function runAgent(definition: AgentDefinition<...>, createAgent, options) {
  ...
  const verified = definition.finalize(modelOutput, toolResults);   // llama a "la que me pasaron"
```

Desde el core, `definition.finalize` es "alguna función que cumple el contrato". Cuál es lo decide **quién llama** a `runAgent`:

| Quién llama | Qué definición pasa | Qué ejecuta `definition.finalize` |
|---|---|---|
| Market Data | `marketDataAgentDefinition` | `verifySources` de Market Data |
| Filings | `filingsAgentDefinition` | La verificación de Filings |

Es como un componente `<Button>`: adentro, `props.onClick()` no sabe qué función es; lo decide quien lo usa.

## La verificación: el modelo propone, el servidor comprueba

### Por qué el modelo necesita el `toolCallId`

Cada llamada a una tool tiene un ID único (`call_abc123`). El modelo **cita cada dato** con el ID de la llamada de donde salió:

```ts
{ texto: "AMD facturó 13.377 M en el Q3 2026", dato: { valor: 13377000000, fuente: "call_abc123" } }
```

Se usa el ID y no el nombre de la tool porque una tool puede llamarse varias veces: en "compará AMD y SOFI" hay dos llamadas a `getFinancials`, y hay que saber de cuál salió cada número.

### `citable`: mostrarle el ID al modelo

Por defecto, el modelo no veía el ID como texto copiable. En Market Data **inventó** citas como `getQuote:AAPL` y la verificación descartó todo. `citable` (en `core/agent.ts`) envuelve cada tool para que el modelo reciba `{ toolCallId, result }`.

### Cómo le llega el resultado real a la verificación

El modelo **nunca toca** este camino. El AI SDK anota cada resultado de cada tool, con su ID, en el servidor:

```ts
// core/run.ts
const [output, steps, toolResults, usage] = await Promise.all([
  result.output,        // lo que DIJO el modelo, con sus citas
  result.steps,
  result.toolResults,   // lo que devolvieron DE VERDAD las tools, de todos los pasos
  result.usage,
]);
const verified = definition.finalize(modelOutput, toolResults);
```

### `toolResults` → `finalize` → verificación

1. **`toolResults`**: la lista real de resultados, con su `toolCallId`.
2. **`finalize`**: la verificación propia del agente. Recibe lo que dijo el modelo y lo que devolvieron las tools.
3. **Cita por cita:** ¿existe ese ID? ¿es del mismo ticker? ¿la celda citada tiene exactamente ese valor?
   - Todo coincide → el dato queda, con su fuente.
   - El ID no existe o el número no coincide → se descarta ("no verificado").
   - La celda existe pero está vacía → "no disponible": el modelo rellenó un número que la tool no tenía.

### Lo compartido y lo propio

```
run.ts
  └─ definition.finalize(...)  = verifySources       ← propio del agente
       ├─ indexSuccessfulResults(...)                ← core/verify.ts (compartido)
       ├─ verifyCitations({ read: ... })             ← core/verify.ts (compartido)
       └─ read / readField(...)                      ← propio: cómo leer una celda
```

`verify.ts` **no se ejecuta solo**: es una caja de herramientas. Lo compartido es indexar por ID, comparar números y armar la lista de no disponibles. Lo propio de cada agente es **cómo leer la celda citada**: un campo de Finnhub en Market Data, "la métrica X del período Y" en Filings.

Los resultados se vuelven a validar con zod **aunque los haya producido nuestro código**: el output de una tool es dato no confiable.

## Lo que ve el modelo vs lo que guarda el servidor

- **`toModelOutput`** (del AI SDK) decide **qué ve el modelo** de un resultado. **No cambia** `toolResults`: la verificación y la UI siguen usando el resultado original.
- En Filings, el resultado completo trae, por cada número, sus **fuentes** (los facts de la SEC, con `accn`). Son el 85 % del peso: 8 trimestres × 8 métricas pesan ~136 KB (~40.000 tokens).
- **`toModelView`** arma una vista **sin fuentes** (~21 KB, ~6.000 tokens), con los mismos valores. El modelo no necesita las fuentes para redactar; las necesitan la verificación, la UI y quien audite un número.
- El ahorro es mayor de lo que parece: en el loop, cada resultado **queda en la conversación** y se vuelve a mandar en cada paso siguiente.

### Cómo se conecta la vista: `modelViews` → `citableTools` → `citable`

La definición declara qué vista recibe el modelo de cada tool, por nombre:

```ts
// lib/agents/filings/definition.ts
export const filingsAgentDefinition = {
  ...
  createTools: (source, now) => createFilingsTools(source, { now }),
  modelViews: { getFinancials: toModelView },   // la vista de getFinancials
  ...
};
```

- Es opcional: en el **tipo** `AgentDefinition` figura como `modelViews?`. Cada clave es el nombre de una tool y cada valor, una función que recibe el resultado y devuelve lo que ve el modelo.
- Igual que `finalize`, guarda la función **sin llamarla**: `toModelView`, sin paréntesis.

El core la recibe al armar las tools de la consulta:

```ts
// lib/agents/core/agent.ts
export function createAgentTools(definition, { source, referenceDate }) {
  return citableTools(definition.createTools(source, () => referenceDate), definition.modelViews);
}
```

`citableTools` recorre las tools y envuelve cada una con `citable`, pasándole **su** vista si la tiene:

```ts
wrapped[key] = citable(tools[key], views[key]);   // views[key] puede ser undefined
```

Y `citable(tool, view?)` arma el texto que lee el modelo:

```ts
toModelOutput: ({ toolCallId, output }) => ({
  type: "text",
  value: JSON.stringify({ toolCallId, result: view ? view(output) : output }),
}),
```

- **Con vista** (Filings): el modelo recibe `{ toolCallId, result: toModelView(output) }`, sin las fuentes.
- **Sin vista**: recibe `{ toolCallId, result: output }`, el resultado entero.

| Agente | `modelViews` | Qué ve el modelo |
|---|---|---|
| Market Data | No declara ninguna | El mismo texto que antes: `{ toolCallId, result }` con el resultado entero |
| Filings | `{ getFinancials: toModelView }` | `{ toolCallId, result }` con la vista sin fuentes (~6 veces más chica) |

En los dos casos el `toolCallId` sigue ahí, así que el modelo puede citar igual. Y como solo cambia `toModelOutput`, `toolResults` sigue teniendo el resultado completo: `finalize` verifica contra las fuentes reales aunque el modelo nunca las haya visto.

## Lo que devuelve `completion`

```ts
return {
  answer,        // la respuesta verificada → el front (data-answer al final del stream)
  toolCalls,     // qué tools llamó y con qué input → evals de trayectoria
  toolResults,   // qué devolvió cada tool → evals
  stepCount,     // cuántas vueltas dio el loop → evals de trayectoria
  usage,         // tokens de todos los pasos → evals de costo
};
```

El front solo usa `answer`. El resto es para **evaluar cómo trabajó el agente**: resultado (`answer`), trayectoria (`toolCalls`, `stepCount`) y costo (`usage`).

## Cómo un agente se expone como endpoint

Hasta acá, `runAgent` devuelve `stream` y `completion` a quien lo llame. Para que el front (o el futuro router) le pueda preguntar a un agente por HTTP, cada agente tiene su endpoint: `POST /api/agents/<agente>`. Todos tienen **el mismo contrato**:

- **Request:** `{ "question": "..." }`, nada más.
- **Response:** un **stream** de eventos con los pasos del agente a medida que ocurren y, al final, la respuesta verificada.

### El archivo de la ruta es una línea

```ts
// app/api/agents/filings/route.ts
export const POST = createFilingsRoute();
```

Next mira la carpeta (`app/api/agents/filings/`) para saber la URL y el nombre del export (`POST`) para saber el método. Todo lo demás está en `lib/`:

```ts
// lib/agents/filings/route.ts
export function createFilingsRoute({ run = ..., scheduleAfterResponse } = {}) {
  return createAgentRoute<FilingsRun, FilingsUIMessage>({
    agentId: filingsAgentDefinition.id,                                // prefijo de los logs
    maxQuestionChars: filingsAgentDefinition.limits.maxQuestionChars,  // tope de la pregunta
    run,                                                               // por defecto, runFilingsAgent
    toUIStream: ({ run, referenceDate, errorText, logError }) =>
      toFilingsUIStream({ run, inputSchemas: createFilingsInputSchemas(() => referenceDate), errorText, logError }),
    scheduleAfterResponse,                                             // por defecto, `after` de Next
  });
}
```

- **`createAgentRoute`** (en `core/route.ts`) es el handler común: el mismo patrón que `runAgent`. El core sabe **cómo atender un request**, y el agente le pasa **cómo correr la consulta** (`run`) y **cómo convertirla en stream** (`toUIStream`).
- ¿Por qué una función en `lib/` y no todo en `app/`? Un archivo de ruta de Next solo puede exportar los métodos HTTP y su configuración, y el `after` de Next falla fuera de un request. Con la fábrica, los tests reemplazan `run` (para contar que un 400 nunca llegó al modelo) y `after`.

### El recorrido de un request

```
POST /api/agents/filings  { "question": "Ingresos de AMD del último trimestre" }
  → createAgentRoute:
      1. lee el JSON y lo valida con zod (.strict(), trim, tope de caracteres)
         └─ inválido → 400 { error: "La solicitud no es válida." }  (el modelo no se invoca)
      2. crea correlationId (va en el header x-correlation-id) y referenceDate
      3. agenda after(forceFlush): manda las trazas a Langfuse cuando termina la respuesta
      4. run(...) = runFilingsAgent(...)   → { stream, completion }
         └─ falta configuración (EnvError) → 500 genérico con la referencia
      5. toUIStream(...)                   → el stream de eventos que sale al cliente
```

- El 400 y el 500 son **respuestas normales** porque todavía no se envió nada.
- Un error **durante** la consulta (por ejemplo, el gateway del modelo se cae) llega como un evento `error` **dentro** del stream: el 200 ya salió.
- Al cliente siempre le llega el mismo texto: `No pudimos completar la consulta. Referencia: <correlationId>`. El detalle va solo al log del servidor, con ese mismo ID para encontrarlo.

### El stream: qué ve el cliente

Es un **UI message stream** del AI SDK: una respuesta `text/event-stream` donde cada línea `data:` es un evento (un *chunk*). Recortado, esto es lo que devolvió un `curl` real en modo fixtures:

```
data: {"type":"start"}
data: {"type":"start-step"}
data: {"type":"tool-input-start","toolCallId":"call_f78a…","toolName":"getFinancials"}
data: {"type":"tool-input-delta", …}                      ← el input, de a pedazos
data: {"type":"tool-input-available","toolCallId":"call_f78a…","toolName":"getFinancials",
       "input":{"ticker":"AMD","metrics":["revenue"],"periodType":"quarter","fiscalYear":null,"limit":1}}
data: {"type":"tool-output-available","toolCallId":"call_f78a…","output":{"ok":true,"data":{…}}}
data: {"type":"finish-step"}
data: {"type":"start-step"}
data: {"type":"finish-step"}                               ← el paso donde el modelo escribió la respuesta
data: {"type":"data-answer","data":{"summary":"…","dataPoints":[{"label":"Ingresos Q3 2026",
       "value":13377000000,"origin":"reported","source":{"provider":"fixture",…}}],…}}
data: {"type":"finish"}
data: [DONE]
```

- **La parte `tool-getFinancials`:** el cliente (`useChat`) junta los eventos `tool-input-*` y `tool-output-*` con el mismo `toolCallId` en **una parte** del mensaje, de tipo `tool-<nombre de la tool>`: acá, `tool-getFinancials`. Pasa por tres estados: input llegando, input listo (el paso "consultando…") y resultado. El tipo `FilingsUIMessage` (en `ui-message.ts`) describe esas partes para que el front las lea tipadas.
- **El resultado que viaja es el completo**, con los facts de la SEC. `toModelView` solo achica lo que lee el modelo: el cliente puede mostrar de dónde sale cada número.
- **`data-answer` al final:** es una parte de datos propia (`data-<nombre>`), con la respuesta **ya verificada** (`completion`). Sale después de que terminó el loop porque la verificación necesita todos los `toolResults`. Después viene `finish`.

Antes de salir, el stream pasa por un filtro común (`finishAgentUIStream`, en `core/ui-stream.ts`). Cada agente solo le pone sus tipos (`toFilingsUIStream`):

| Qué hace | Por qué |
|---|---|
| Quita los `text-*` | Son el JSON de la respuesta estructurada a medio escribir. La respuesta llega entera y verificada en `data-answer` |
| Reemplaza el `errorText` de `tool-input-error` y `tool-output-error` por `{ code, message }` | El texto del SDK trae los issues de zod. El modelo sí lo recibe, para corregirse; el cliente recibe un código de un conjunto cerrado (`INVALID_TICKER`, `INVALID_INPUT`, …) |
| No manda razonamiento ni `finish` automático | `finish` se escribe a mano, después de `data-answer` |
| Si `completion` falla, escribe un solo evento `error` genérico | Nunca dos errores por la misma falla, y nunca el detalle |

Para probarlo a mano con `next dev` corriendo:

```bash
curl -N -X POST http://localhost:3000/api/agents/filings \
  -H "content-type: application/json" \
  -d '{"question":"Ingresos de AMD del último trimestre"}'
```

`-N` desactiva el buffer de `curl` para ver los eventos a medida que llegan. La fuente sale de `FILINGS_SOURCE`: con `fixtures`, no se hace ningún pedido a la SEC.

### Probar un agente sin el endpoint: `scripts/try-filings-agent.ts`

El script llama a `runFilingsAgent` directo, sin HTTP ni stream de UI, e imprime cada paso a medida que llega: qué pidió el modelo, un resumen de lo que devolvió la tool (empresa, períodos, métricas, o el código de error) y, al final, la respuesta verificada con el origen y la fuente de cada dato. También dice si valida contra el esquema y cuántos tokens usó. Se corre con `npx tsx --conditions=react-server --env-file=.env.local scripts/try-filings-agent.ts "pregunta" ["otra pregunta" ...]`. La fuente sale de `FILINGS_SOURCE`, igual que en el endpoint, y una variable puesta en el shell le gana a `.env.local` (`FILINGS_SOURCE=live npx tsx ...` para preguntarle a la SEC de verdad). Con fixtures, la fecha de referencia es la de los datos (2026-12-09); en vivo, la de hoy. Si le pasás varias preguntas, corren en el mismo proceso y comparten la caché, como dos consultas a `next dev`. Al final de cada una imprime cuántos pedidos llegaron a la fuente: en la segunda pregunta por la misma empresa tiene que decir 0. Usa el modelo real, así que consume créditos del gateway.

## Piezas sueltas

- **`guard`**: envuelve el `execute` de cada tool. Si un bug lanza una excepción, la convierte en `{ ok: false, error: "UPSTREAM_UNAVAILABLE" }`, así el loop no se corta. En el log guarda solo el **nombre** del error, nunca el mensaje (podría tener datos sensibles). Es parecido a un Error Boundary de React.
- **`globalThis`**: el objeto global de JavaScript (`window` en el navegador). Lo que se guarda ahí vive mientras el proceso esté corriendo, aunque Next recargue los archivos. Ahí viven la caché de Filings y el limitador de la SEC, porque las tools se crean de nuevo en cada consulta.
- **`windowStart`**: el inicio de la ventana de historia, 1 de enero de (año actual − 4). Limita la historia, le dice al modelo hasta dónde llega y forma parte de la clave de la caché.
- **La descripción de una tool** es lo único que lee el modelo para decidir cómo usarla: qué cubre, qué no, cómo se llaman los períodos, qué significan los campos raros. Una buena descripción evita que el modelo adivine.
