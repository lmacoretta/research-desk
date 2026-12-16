# Cómo funciona el tracing (Langfuse y OpenTelemetry), en palabras simples

Qué queda registrado de cada consulta a un agente, quién lo registra, cómo se evita que viaje un secreto y cómo se calcula el costo. El recorrido de la consulta en sí (el loop, la verificación, el endpoint) está en [Cómo funciona el harness](como-funciona-el-harness.md); acá va solo lo que la observa.

## La idea en una frase

Cada consulta deja en Langfuse un **árbol de pasos** (qué pidió el modelo, qué devolvió cada herramienta, cuántos tokens y cuánto costó), y eso pasa **sin frenar al usuario** y **sin que salga ningún secreto**. Si Langfuse no está configurado o se cae, la app funciona igual.

## 1. Span, trace y observación

Tres palabras que aparecen en todo el código:

- **Span** (OpenTelemetry): una operación con inicio, fin y atributos. "Llamar al modelo", "ejecutar `getQuote`", "un paso del loop". Cada span puede tener un **padre**: el paso es hijo del agente, y la llamada al modelo es hija del paso.
- **Trace**: el árbol entero de spans que comparten un `traceId`. Acá, uno por consulta.
- **Observación** (Langfuse): así llama Langfuse a cada span que recibe. Le pone un **tipo** según el atributo `gen_ai.operation.name` que trae el span: `invoke_agent` es un *agent*, `chat` una *generation* (tiene modelo, tokens y costo), `execute_tool` una *tool* y `agent_step` un *span* común.

¿Cómo sabe un span quién es su padre, si nadie se lo pasa? Por **contexto**: `NodeTracerProvider.register()` instala un *context manager* basado en `AsyncLocalStorage`, una API de Node que guarda "qué span está activo" a través de los `await`. Cuando el AI SDK abre un span dentro de la observación raíz, el contexto le dice que esa raíz es su padre.

Un trace de Market Data, tal como lo describe el README:

```
answer-market-data-question            ← observación raíz (input: la pregunta, output: la respuesta verificada)
└─ invoke_agent market-data-agent      ← agent
   ├─ step 1
   │  ├─ chat market-data-agent        ← generation: modelo, tokens, costo
   │  └─ (getQuote)                    ← tool, una por llamada a herramienta
   └─ step 2
      └─ chat market-data-agent        ← la respuesta final
```

## 2. Quién emite los spans

Hay dos fuentes:

- **El AI SDK** emite los spans del agente, los pasos, las llamadas al modelo y las herramientas. Pero en AI SDK 7 **no emite nada por su cuenta**: hay que registrarle una *integración* de telemetría. La de Langfuse es `LangfuseVercelAiSdkIntegration`.
- **El harness** abre la observación raíz de cada consulta con `startActiveObservation` de `@langfuse/tracing` (ver [la sección 7](#7-el-trace-de-una-consulta)).

Sin la integración registrada, esas llamadas no hacen nada. Por eso el tracing puede faltar sin que nada se rompa.

## 3. `setupTracing` e `instrumentation.ts`

Next ejecuta `instrumentation.ts` una vez, al arrancar el servidor:

```ts
// instrumentation.ts
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const { setupTracing } = await import("@/lib/observability/tracing");
  const result = setupTracing();

  if (!result.enabled) {
    console.warn("[tracing] Langfuse tracing disabled", {
      problems: result.problems.map(
        ({ variable, reason }) => `${variable} (${reason})`,
      ),
    });
  }
}
```

- **Solo en `nodejs`:** el procesador y el proveedor usan APIs de Node. El `import` es dinámico para que el bundle de Edge no los arrastre.
- **Si falta configuración, avisa y sigue.** El aviso nombra la variable, nunca su valor.

`setupTracing` arma tres piezas, en este orden:

```ts
// lib/observability/tracing.ts (recortado)
const mask = createMask(getSecretValues(source));
const spanProcessor = new LangfuseSpanProcessor({
  publicKey: langfuse.env.publicKey,
  secretKey: langfuse.env.secretKey,
  baseUrl: langfuse.env.baseUrl,
  environment:
    environment ??
    langfuse.env.environment ??
    (source.NODE_ENV === "production" ? "production" : "development"),
  mask,
});

const tracerProvider = new NodeTracerProvider({
  resource: createTracingResource(),
  spanProcessors: [createAgentSpanNameProcessor(), spanProcessor],
});
tracerProvider.register();

registerTelemetry(new LangfuseVercelAiSdkIntegration());
```

1. **El procesador de Langfuse**, que recibe los spans terminados, les aplica la máscara y los manda en lote.
2. **El proveedor**, que crea los spans y se los pasa a los procesadores. `register()` lo deja como proveedor global.
3. **La integración** que hace emitir al AI SDK.

**Entra:** las variables de Langfuse (`LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` y, opcional, `LANGFUSE_TRACING_ENVIRONMENT`), leídas con `getLangfuseEnv` de `lib/env.ts`. **Sale:** `{ enabled: true, spanProcessor }` o `{ enabled: false, problems }`. Nunca lanza: a diferencia del resto de la configuración, Langfuse es opcional.

### El Resource: el nombre del servicio

Cada span lleva atributos del proceso, el **Resource**. Sin configurarlo, `service.name` salía como `unknown_service:<ruta de node>`: `NodeTracerProvider` no lee `OTEL_SERVICE_NAME`. Y si se le pasa un `resource`, **reemplaza** al de por defecto en vez de sumarse. Por eso se parte del default y se le agrega el nombre:

```ts
export const SERVICE_NAME = "research-desk";

export function createTracingResource(): Resource {
  return defaultResource().merge(
    resourceFromAttributes({ "service.name": SERVICE_NAME }),
  );
}
```

El nombre está fijo en el código: no es un secreto, no es un modelo y no cambia entre entornos. El entorno va aparte, en `environment`.

## 4. Estado en `globalThis`

Next compila `instrumentation.ts` y cada route en **bundles distintos**. El mismo archivo `tracing.ts` puede evaluarse dos veces, y cada evaluación tiene sus propias variables de módulo. Un `let configured = false` no alcanzaría: cada copia tendría el suyo.

El problema real es `registerTelemetry`: guarda las integraciones en `globalThis` y hace `push` sin fijarse si ya está. Dos llamadas duplicarían **cada span**.

La solución es guardar el estado en `globalThis`, que sí es uno solo por proceso, con una clave que no choca con nada:

```ts
const TRACING_STATE = Symbol.for("research-desk.observability.tracing");

const globalStore = globalThis as typeof globalThis & {
  [TRACING_STATE]?: TracingState;
};

export function setupTracing({ environment, source = process.env } = {}) {
  const existing = globalStore[TRACING_STATE];
  if (existing) {
    return { enabled: true, spanProcessor: existing.spanProcessor };
  }
  // … arma todo …
  globalStore[TRACING_STATE] = { spanProcessor, mask };
  return { enabled: true, spanProcessor };
}
```

`Symbol.for(nombre)` devuelve **el mismo símbolo** en cualquier bundle que lo pida con ese nombre. Así `setupTracing` es **idempotente** (llamarla de nuevo no cambia nada) y `forceFlush`, que corre desde el bundle del route, encuentra el procesador que creó `instrumentation.ts`.

Por la misma razón, el route no importa el procesador desde `instrumentation.ts`, como hacen algunos ejemplos: crearía otra instancia.

## 5. Los SpanProcessor

Un **SpanProcessor** es un objeto con dos ganchos: `onStart` (cuando nace un span) y `onEnd` (cuando termina). El proveedor los llama **en el orden del array**. Hay dos.

### El de Langfuse: filtrar, enmascarar y exportar

`LangfuseSpanProcessor` usa su **filtro por defecto**: exporta solo los spans de Langfuse, los que tienen atributos `gen_ai.*` y los de instrumentadores de LLM conocidos. Los spans HTTP de Next.js quedan afuera, y con ellos las URLs y los headers de cada request. Por eso no se le pasa `shouldExportSpan`: reemplazaría ese filtro en vez de sumarse.

Un efecto visible: la raíz de cada trace tiene un padre (el span HTTP de Next) que no está en el trace. Langfuse igual la muestra como raíz.

### El renombrador: sacar el modelo del nombre

El AI SDK nombra los spans `invoke_agent gpt-5-4-mini` y `chat gpt-5-4-mini`. Como el modelo se cambia por variable de entorno, cualquier filtro, dashboard o evaluador que apunte a ese nombre **se rompería en silencio** al cambiar de modelo. El modelo ya es un atributo de cada generation; en el nombre sobra.

`createAgentSpanNameProcessor` corre **antes** que el de Langfuse y reemplaza el modelo por el `functionId` del agente (`market-data-agent`, `filings-agent`), que el harness pasa en `telemetry: { functionId: definition.id }`:

```ts
// lib/observability/agent-span-names.ts (recortado)
onStart(span, parentContext) {
  const operation = span.attributes["gen_ai.operation.name"];
  if (typeof operation !== "string") return;

  const parentId = trace.getSpan(parentContext)?.spanContext().spanId;
  const ownAgent = span.attributes["gen_ai.agent.name"];
  const agent =
    typeof ownAgent === "string" && ownAgent !== ""
      ? ownAgent
      : parentId === undefined ? undefined : agentBySpanId.get(parentId);
  if (agent === undefined) return;

  const spanId = span.spanContext().spanId;
  switch (operation) {
    case "invoke_agent": agentBySpanId.set(spanId, agent); span.updateName(`invoke_agent ${agent}`); break;
    case "agent_step":   agentBySpanId.set(spanId, agent); break;
    case "chat":         span.updateName(`chat ${agent}`); break;
  }
},
onEnd(span) {
  agentBySpanId.delete(span.spanContext().spanId);
},
```

- El span del agente trae `gen_ai.agent.name`; el `chat` no. Por eso el procesador guarda `spanId → agente` para el agente y sus pasos, y el `chat` lo **hereda por la cadena de padres** (agente → paso → chat).
- En `onEnd` borra la entrada: el mapa no crece con cada consulta.
- No toca atributos ni tipos, solo el nombre.

**Entra:** cada span que nace. **Sale:** el mismo span, con el nombre cambiado si es del agente.

## 6. La máscara de secretos

La primera barrera es el diseño: la clave de Finnhub va en un header (y los spans HTTP no se exportan), y el token del gateway lo maneja el provider. La máscara es la **segunda barrera**, por si un valor se cuela en un argumento o un resultado.

La lista de lo que es secreto vive en un solo lugar:

```ts
// lib/env.ts
export const SECRET_ENV_VARS = [
  "NEON_AI_GATEWAY_TOKEN",
  "FINNHUB_API_KEY",
  "LANGFUSE_SECRET_KEY",
  "SEC_USER_AGENT",
] as const;
```

`SEC_USER_AGENT` no es una credencial, pero lleva un nombre y un email: es un dato personal y se trata igual. Más sobre esto en [Configuración, secretos y seguridad](configuracion-y-seguridad.md).

`createMask` recibe los **valores** configurados y devuelve la función que Langfuse aplica al input, al output y a cada valor de metadata de cada observación:

```ts
// lib/observability/tracing.ts
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/g;
const NEON_TOKEN_PATTERN = /\bnt_live_[A-Za-z0-9_-]+/g;
const MIN_SECRET_LENGTH = 8;

function maskString(text: string, secrets: readonly string[]): string {
  let masked = text;
  for (const secret of secrets) {
    masked = masked.split(secret).join(REDACTED);
  }
  return masked
    .replace(BEARER_PATTERN, `Bearer ${REDACTED}`)
    .replace(NEON_TOKEN_PATTERN, REDACTED);
}
```

- **Reemplaza cada valor secreto** por `[REDACTED]`, donde aparezca.
- **Reemplaza patrones** aunque el valor no esté configurado: un `Bearer …` y el formato de token de Neon.
- **Recorre strings, arrays y objetos** (`maskValue`), porque Langfuse le puede pasar el JSON como texto o ya decodificado.
- **Ignora valores de menos de 8 caracteres.** Un valor corto reemplazaría texto legítimo ("AAPL"); las claves reales son mucho más largas.

Lo que **no** pasa por la máscara: la metadata del trace que se propaga con `propagateAttributes`. Ahí solo van valores propios (`correlationId`, el proveedor de datos, el id del agente).

## 7. El trace de una consulta

`runAgent`, en `lib/agents/core/run.ts`, envuelve toda la consulta en una observación raíz:

```ts
return startActiveObservation(
  definition.traceName,
  (rootObservation) => {
    rootObservation.update({ input: question });

    return propagateAttributes(
      {
        traceName: definition.traceName,
        metadata: { correlationId, dataSource: source.provider },
        tags: [definition.id],
      },
      async () => {
        const result = await agent.stream({ prompt: question });
        // … completion: verificar y armar la respuesta …
      },
    );
  },
  { endOnExit: false },
);
```

- **Nombre estable por agente:** `answer-market-data-question` y `answer-filings-question`. Sale de la definición, no del modelo.
- **`correlationId` en la metadata:** el mismo UUID que va en el header `x-correlation-id`, en el mensaje de error al usuario y en el log. Con la referencia que ve el usuario se encuentra el trace.
- **`tags: [definition.id]`:** para filtrar por agente.
- **`endOnExit: false`:** la raíz no se cierra cuando vuelve `stream()`, que es enseguida, sino cuando termina la verificación. Ahí se le pone el output (la respuesta verificada) o, si falló, `level: "ERROR"` con **solo el nombre** del error: el mensaje puede traer texto del proveedor.

### El entorno `eval`

`npm run eval` llama a `setupTracing({ environment: "eval" })`. Los traces de las evals quedan en otro entorno de Langfuse, separados de los de desarrollo, y cada falla del reporte trae su `correlationId` para buscarla.

## 8. `after()` y el flush

El procesador de Langfuse junta spans y los manda **en lote**. En un servidor que vive mucho tiempo eso alcanza, pero conviene forzar el envío al terminar cada consulta para no perderlos. La pregunta es cuándo:

- **Antes de responder** demoraría al usuario.
- **Al volver el handler** es demasiado pronto: con un stream, el handler vuelve enseguida y la raíz todavía no se cerró.

`after()` de Next corre un callback **cuando la respuesta terminó** (en un stream, cuando se cerró). El route lo agenda apenas valida el body:

```ts
// lib/agents/core/route.ts
const referenceDate = new Date();

scheduleAfterResponse(forceFlush);   // scheduleAfterResponse = after, salvo en los tests
```

`forceFlush` busca el procesador en `globalThis` y **nunca lanza**:

```ts
export async function forceFlush(): Promise<void> {
  const state = globalStore[TRACING_STATE];
  if (!state) {
    return;                                 // sin tracing configurado
  }
  try {
    await state.spanProcessor.forceFlush();
  } catch (error) {
    console.warn("[tracing] Langfuse flush failed", {
      error: describeExportError(error, state.mask),
    });
  }
}
```

**Langfuse caído:** la consulta ya respondió, el flush falla y queda un aviso. `describeExportError` deja nombre, mensaje, código HTTP y causa, **pasados por la máscara**, y descarta `data`, donde el exportador guarda el cuerpo de la respuesta. Con un host que no existe, el mensaje dice `getaddrinfo ENOTFOUND …`; con claves inválidas, el status.

Las evals no tienen `after()`: llaman a `forceFlush()` antes de salir, también si la corrida falló.

## 9. El costo: definición de modelo en Langfuse

Langfuse calcula el costo de cada generation **cruzando su modelo con una definición de modelo**: un `matchPattern` (una regex sobre el nombre del modelo) y precios por clave de uso. El costo se calcula **al ingerir** la generation: si se carga la definición después, los traces anteriores quedan sin costo.

La trampa: el modelo que registra la generation sale de `gen_ai.response.model`, y el Neon AI Gateway lo devuelve con prefijo: `system.ai.gpt-5-4-mini`. Langfuse conoce `gpt-5.4-mini`, pero su patrón no acepta ese prefijo, así que el costo salía vacío. Por eso se carga una definición propia por modelo, con el prefijo opcional. Las de los modelos de Market Data están en el README:

| Definición | `matchPattern` |
|---|---|
| `neon-gateway/gpt-5-4-nano` | `(?i)^(system\.ai\.)?gpt-5-4-nano$` |
| `neon-gateway/gpt-5-4-mini` | `(?i)^(system\.ai\.)?gpt-5-4-mini$` |

- **Los precios salen del gateway** (`pricing` en `GET /v1/models`), con las mismas claves de uso que llegan en la generation: `input`, `output` e `input_cached_tokens`. No se inventa un precio que el gateway no informa.
- **Se cargan** desde Project Settings > Models o con `npx langfuse-cli api models create --body-file model.json`.
- **Al cambiar de modelo** (por ejemplo, `MODEL_FILINGS`), hay que crear su definición antes de mirar costos.

## 10. Una sola copia de OpenTelemetry

Un detalle de dependencias que tiene efecto en runtime. `@opentelemetry/sdk-trace-node` declara `core` y `sdk-trace-base` con **versión exacta**; `@langfuse/otel` los pide como *peer* con **rango**. npm resuelve el rango a la última versión, y si no coincide con la exacta, instala **dos copias**. Funcionaban, pero dos copias de `core` pueden fallar recién en runtime: un `instanceof` entre copias da `false` y el estado de módulo no se comparte.

Se resolvió alineando versiones, sin casts: `@opentelemetry/sdk-trace-node` y `@opentelemetry/resources` en `2.12.1`, la misma patch que resuelve el rango de Langfuse. `@opentelemetry/api` está en `1.9.1`, la versión que entra en los rangos de todos los paquetes que la piden. `npm ls @opentelemetry/core` muestra una sola versión, con todas las demás `deduped`. Al actualizar cualquiera de estos paquetes hay que mantenerlos alineados y volver a mirar `npm ls`.

## Para recordar

- **El tracing observa, no participa:** si falta o se cae, la consulta responde igual. Por eso `setupTracing` devuelve un resultado en vez de lanzar, y `forceFlush` nunca lanza.
- **Con varios bundles, solo `globalThis` es único.** Antes de decir "se registra una sola vez", hay que mirar dónde vive el estado.
- **El nombre de una observación es una API.** Si lleva algo que cambia por configuración, como el modelo, rompe en silencio lo que lo filtra.
- **Dos barreras para los secretos:** el diseño los deja fuera de los spans, y la máscara los reemplaza si igual se cuelan.
