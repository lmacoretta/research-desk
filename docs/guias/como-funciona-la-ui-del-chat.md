# Cómo funciona la UI del chat, en palabras simples

Qué pasa en el navegador desde que el usuario escribe una pregunta hasta que ve la respuesta verificada y los pasos que dio el agente. Hoy la UI existe solo para Market Data: la página principal (`app/page.tsx`) monta `MarketDataDesk`. Filings tiene endpoint (`/api/agents/filings`), pero todavía no tiene pantalla. Qué manda el servidor por el stream está en [Cómo funciona el harness](como-funciona-el-harness.md#el-stream-qué-ve-el-cliente); acá va qué hace el navegador con eso.

## La idea en una frase

La UI **no procesa el stream**. `useChat` lo lee y mantiene una lista de mensajes con sus partes. El componente mira `messages` y `status` y **convierte cada parte en vista**: las llamadas a herramientas en pasos con texto, y la parte `data-answer` en la tarjeta de respuesta.

## 1. El recorrido en el navegador

```
QuestionForm ── "¿A cuánto cerró AAPL ayer?"
   │  onSubmit(question.trim())
   ▼
MarketDataDesk.handleSubmit
   │  setMessages([])  → cada consulta es de un solo turno
   │  sendMessage({ text })
   ▼
useChat ── POST /api/agents/market-data { question }      ← transport
   │  lee el stream y arma el mensaje del asistente:
   │     parte tool-getQuote  (input-streaming → input-available → output-available)
   │     parte data-answer    (al final)
   ▼
MarketDataDesk (en cada render)
   │  partes de herramienta ─► describeMarketDataStep ─► TraceStep[] ─► AgentTrace
   │  parte data-answer     ─► AnswerCard (+ AgentTraceSummary al pie)
   │  status "error", o "ready" sin data-answer ─► ErrorNotice
```

Los archivos viven en `app/_components/`: `market-data/` tiene lo propio del agente y `agent-trace/` lo que sirve para cualquier agente.

## 2. `useChat`: `messages` y `status`

```ts
// app/_components/market-data/market-data-desk.tsx
const { messages, status, error, sendMessage, setMessages } =
  useChat<MarketDataUIMessage>({
    transport,
    onData: (part) => {
      if (part.type === "data-answer" && startedAt.current !== null) {
        setDurationMs(Date.now() - startedAt.current);
      }
    },
  });
```

- **`messages`**: la conversación. Cada mensaje tiene `parts`, y `useChat` las va **actualizando en el lugar** a medida que llegan chunks del stream.
- **`status`**: `submitted` (se mandó el request), `streaming` (están llegando chunks), `ready` (terminó) o `error`.
- **`onData`**: se llama cuando llega una parte de datos. Se usa solo para medir la duración en el cliente, desde el envío hasta `data-answer`, sin tocar el servidor.

`MarketDataUIMessage` es el tipo de los mensajes. Sale del agente (`InferAgentUIMessage`), así que las partes de cada herramienta llegan tipadas: `part.output` de una parte `tool-getQuote` tiene la forma del resultado de `getQuote`. El componente lo importa con `import type`, que se borra al compilar (ver [`server-only`](configuracion-y-seguridad.md#8-server-only-lib-no-llega-al-navegador)).

### El transport: mandar solo la pregunta

Por defecto, `useChat` manda **todo el historial** en cada request. El endpoint espera `{ question }` y nada más (un body con otros campos es un 400). El transport cambia el body:

```ts
const transport = new DefaultChatTransport<MarketDataUIMessage>({
  api: API,                                        // "/api/agents/market-data"
  prepareSendMessagesRequest: ({ messages }) => ({
    body: { question: lastUserText(messages) },
  }),
});
```

Cada consulta es de un solo turno: `handleSubmit` limpia los mensajes antes de enviar.

## 3. Las partes del mensaje

El mensaje del asistente trae tres tipos de parte que importan:

| Parte | Qué es | Cuándo llega |
|---|---|---|
| `tool-<nombre>` | Una llamada a herramienta: `tool-getQuote`, `tool-getHistoricalPrices`, `tool-getKeyMetrics` | Apenas el modelo empieza a pedirla |
| `dynamic-tool` | Una llamada con **input inválido** (un ticker `aapl`, por ejemplo) | Igual que la anterior |
| `data-answer` | La respuesta verificada | Al final, después de la verificación |

Una parte de herramienta **cambia de estado sin duplicarse**, porque todos sus chunks comparten el `toolCallId`:

```
input-streaming   → el input está llegando de a pedazos
input-available   → el input está completo: la herramienta corre
output-available  → llegó el resultado ({ ok: true, data } o { ok: false, error })
output-error      → la llamada falló antes de ejecutarse
```

Por eso, en pantalla, un paso pasa de gris a verde en la misma línea.

### Por qué existe `dynamic-tool`

Si el input que generó el modelo no cumple el esquema de la herramienta, el AI SDK **no llama a `execute`**: marca la llamada como inválida y le devuelve el error al modelo para que corrija. Esa llamada no se puede tipar (el input no tiene la forma esperada), así que llega como `dynamic-tool`, con `toolName` como texto, en estado `output-error`.

El `errorText` de esa parte **no es el texto del SDK**: el servidor lo reemplaza por `{ code, message }` antes de mandarlo (`createToolErrorRedactor`, en `lib/agents/core/ui-stream.ts`). El cliente solo tiene que leer el código.

## 4. `AgentTrace`: genérico a propósito

`AgentTrace` muestra los pasos de uno o más agentes, pero **no conoce herramientas**. Recibe pasos ya descritos:

```ts
// app/_components/agent-trace/types.ts
export type TraceStep = {
  id: string;
  status: TraceStepStatus;       // "pending" | "ok" | "error"
  /** Texto descriptivo generado por código, nunca por el modelo. */
  text: string;
  detail: TraceStepDetail;       // { toolName, input, result }
};

export type TraceGroup = {
  id: string;
  title: string;
  steps: TraceStep[];
};
```

- **Cada paso es una línea** con un punto de color (gris, verde o rojo) y su texto. Al expandirlo muestra el nombre real de la herramienta, los parámetros y el resultado crudo como JSON, dentro de un `<pre>`.
- **Los grupos** permiten mostrar varios agentes en la misma pantalla sin tocar el componente: un grupo por agente. Hoy hay uno.
- Está armado sobre el `Trace` de shadcn (`components/ui/trace.tsx`), que trae las piezas (`TraceLine`, `TraceTitle`, `TraceCollapsible`…) y el efecto *shimmer* del texto en curso.

Hay dos formas de mostrarlo: `AgentTrace` con los pasos a la vista mientras la consulta corre, y `AgentTraceSummary`, una línea colapsada ("N pasos · X s") al pie de la respuesta.

## 5. `describe-step`: de una parte a un paso

`describeMarketDataStep` es lo único que sabe de herramientas. **Entra:** una parte de herramienta. **Sale:** un `TraceStep`.

```ts
// app/_components/market-data/describe-step.ts (recortado)
export function describeMarketDataStep(part: MarketDataToolPart): TraceStep {
  const toolName = toolNameOf(part);
  const tool = isKnownTool(toolName) ? toolName : null;
  // …
  switch (part.state) {
    case "input-streaming":
    case "input-available":
      return step("pending", runningText(tool, part.input), undefined);
    case "output-error":
      return step(
        "error",
        failureText(tool, part.input, parseToolErrorCode(part.errorText)),
        part.errorText,
      );
    case "output-available": {
      const outcome = outputOutcome(part);
      return outcome.ok
        ? step("ok", outcome.text, part.output)
        : step("error", failureText(tool, part.input, outcome.code), part.output);
    }
    // …
  }
}
```

Ejemplos, tomados de `describe-step.test.ts`:

| Estado | Texto |
|---|---|
| `getQuote` corriendo | "Consultando el precio de AAPL…" |
| `getQuote` ok | "Precio de AAPL: $236.10" |
| `getHistoricalPrices` ok | "Precios de AAPL: 2 cierres del 2026-10-01 al 2026-10-31" |
| `getKeyMetrics` ok | "Métricas de AAPL: 5 de 6 disponibles" |
| `NOT_FOUND` | "No hay datos de precio para ZZZZ" |
| Otro error (`errorText` sin código) | "No se pudo consultar el precio de AAPL: la consulta falló" |

Y `describeMarketDataTask` arma el título de lo que está en curso: "Consultando datos de AAPL y MSFT…".

### Por qué el texto lo escribe el código

Sería más fácil pedirle al modelo que narre lo que hace. Pero el texto del modelo es **salida no confiable**: puede decir que consultó algo que no consultó, o traer cualquier contenido. El texto de un paso se arma con un mapa fijo por herramienta y datos concretos:

- **Del input**, solo campos puntuales: el ticker y las fechas (estas últimas, solo si tienen forma `YYYY-MM-DD`).
- **Del resultado**, valores ya validados por el servidor: el precio, la cantidad de cierres.
- **Los motivos de error son fijos por código.** El `message` del error nunca se muestra:

```ts
const ERROR_REASONS: Record<ToolErrorCode, string> = {
  INVALID_TICKER: "el ticker no es válido",
  NOT_FOUND: "no hay datos",
  ACCESS_DENIED: "el plan de datos no incluye este dato",
  UPSTREAM_UNAVAILABLE: "la fuente de datos no responde",
  // …
};
```

El ticker viene del input que generó el modelo, así que puede ser cualquier string. `displayTicker` lo recorta a 12 caracteres para que un valor largo no rompa la línea, y siempre se muestra como texto.

`Record<ToolErrorCode, string>` obliga a cubrir todos los códigos: si el servidor agrega uno, la UI no compila hasta tener su motivo. Por eso el mapa incluye `UNSUPPORTED_FILER`, que solo emite Filings.

## 6. Errores en la UI

Hay tres formas de que algo salga mal:

| Qué pasó | Cómo se ve |
|---|---|
| Una herramienta falló, pero el agente siguió | El paso queda en rojo con su motivo; la respuesta llega igual y lo que falta va en "No disponible" |
| El endpoint respondió 400 o 500, o el stream trajo un chunk `error` | `status === "error"` → `ErrorNotice` |
| El stream terminó (`ready`) **sin** `data-answer` | También `ErrorNotice`: no hay nada verificado para mostrar |

```ts
// app/_components/market-data/market-data-desk.tsx
const failed =
  status === "error" || (status === "ready" && assistant !== undefined && !answer);
```

`ErrorNotice` **nunca muestra `error.message` crudo**. Muestra un texto fijo y, si el mensaje del servidor la trae, solo la referencia:

```ts
// app/_components/market-data/error-notice.tsx
const REFERENCE_PATTERN =
  /Referencia:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

export function referenceFrom(error: Error | undefined): string | null {
  return error?.message.match(REFERENCE_PATTERN)?.[1] ?? null;
}
```

La referencia es el `correlationId` del request: con ella se encuentran el log del servidor y el trace en Langfuse.

### Los códigos de error en el cliente

Para leer `{ code, message }` del `errorText`, el cliente valida con zod. Pero el esquema de los códigos está en `lib/`, que es solo servidor. `client-schemas.ts` los declara de nuevo, atados al tipo del servidor con `satisfies` (explicado en [Configuración, secretos y seguridad](configuracion-y-seguridad.md#8-server-only-lib-no-llega-al-navegador)). Un `errorText` con cualquier otra forma da `null`, y el paso usa el motivo genérico "la consulta falló".

## 7. La respuesta en pantalla

`AnswerCard` recibe la respuesta verificada:

- **El aviso de parcial**, si `isPartial` (el agente usó todos sus pasos).
- **El resumen**, con `whitespace-pre-wrap`.
- **Cada dato** con su ticker, su etiqueta, el valor formateado y la línea de fuente: proveedor, endpoint y hora local, separados por " · " (por ejemplo, "Finnhub · quote · " y la hora).
- **Lo no disponible**, con su motivo.
- **Al pie**, `AgentTraceSummary` con los pasos colapsados y la duración.

### Sin HTML

Todo lo que viene del modelo (el resumen, las etiquetas, los motivos) se renderiza como **nodo de texto de React**: sin `dangerouslySetInnerHTML`, sin markdown, sin links ni imágenes. React escapa el texto, así que un `<img src=x onerror=…>` en el resumen se ve como texto y no se ejecuta.

### El formato

`format.ts` decide cómo se ve cada número:

- **Montos y porcentajes en `en-US`** (`$236.10`, `45.2%`), igual que los publica la fuente.
- **La hora en `es-AR` con `hourCycle: "h23"`**: sin `h23`, salía "11:43 a. m.".
- **La duración** con un decimal: "12.4 s".

## 8. Los tests de la UI

Corren con `npm run test:ui`, **sin** la condición `react-server`, porque usan `react-dom/server` (el porqué está en [Configuración, secretos y seguridad](configuracion-y-seguridad.md#9-correr-código-de-servidor-fuera-de-next)).

- **`describe-step.test.ts`**: el texto y el estado de cada caso, armando partes a mano: en curso con y sin ticker, ok de cada herramienta, `NOT_FOUND`, otros códigos, `dynamic-tool` con un `errorText` válido y con uno inválido, herramienta desconocida y ticker largo recortado.
- **`render.test.tsx`**: el **render seguro**. Mete `<img src=x onerror=alert(1)>` en el resumen, las etiquetas, los motivos, el texto de los pasos y el detalle, renderiza con `renderToStaticMarkup` y comprueba que aparece escapado (`&lt;img …`) y que no hay ninguna etiqueta `<img>` real.

## Para recordar

- **Con `useChat` no se procesa el stream:** se miran `messages` y `status`, y cada parte se convierte en vista. El hook ya resuelve el orden y los cambios de estado.
- **Lo que ve el usuario lo escribe el código:** el texto de los pasos y los motivos de error salen de mapas fijos, y lo que viene del modelo se muestra siempre como texto.
- **Terminar sin respuesta también es un error:** si no llegó `data-answer`, no hay nada verificado para mostrar.
