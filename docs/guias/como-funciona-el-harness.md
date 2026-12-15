# Cómo funciona el harness, en palabras simples

Recorrido completo de una consulta a un agente de Research Desk: qué hace el harness (`lib/agents/core/`), qué aporta cada agente y cómo se verifica que el modelo no invente datos. Los ejemplos son de Market Data, y Filings funciona igual.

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

## Piezas sueltas

- **`guard`**: envuelve el `execute` de cada tool. Si un bug lanza una excepción, la convierte en `{ ok: false, error: "UPSTREAM_UNAVAILABLE" }`, así el loop no se corta. En el log guarda solo el **nombre** del error, nunca el mensaje (podría tener datos sensibles). Es parecido a un Error Boundary de React.
- **`globalThis`**: el objeto global de JavaScript (`window` en el navegador). Lo que se guarda ahí vive mientras el proceso esté corriendo, aunque Next recargue los archivos. Ahí viven la caché de Filings y el limitador de la SEC, porque las tools se crean de nuevo en cada consulta.
- **`windowStart`**: el inicio de la ventana de historia, 1 de enero de (año actual − 4). Limita la historia, le dice al modelo hasta dónde llega y forma parte de la clave de la caché.
- **La descripción de una tool** es lo único que lee el modelo para decidir cómo usarla: qué cubre, qué no, cómo se llaman los períodos, qué significan los campos raros. Una buena descripción evita que el modelo adivine.
