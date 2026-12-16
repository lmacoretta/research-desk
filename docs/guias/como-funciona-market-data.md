# Cómo funciona Market Data, en palabras simples

Recorrido de una consulta al agente de Market Data: de dónde salen los datos (Finnhub), cómo los convierten en resultados las tres herramientas, cómo cita el modelo cada número y cómo el servidor lo comprueba y calcula las variaciones. Lo que es igual en todos los agentes (el loop, el trace, el endpoint) está en [Cómo funciona el harness](como-funciona-el-harness.md); la pantalla, en [Cómo funciona la UI del chat](como-funciona-la-ui-del-chat.md). Acá va lo propio de Market Data.

## La idea en una frase

Tres herramientas le piden a **Finnhub** el precio, las velas diarias o las métricas de una acción, y devuelven un resultado **ya validado y con su procedencia**. El modelo responde **citando de qué llamada y de qué campo** sale cada número, y el servidor **comprueba** cada cita contra el resultado real. Las variaciones entre dos cierres no las calcula el modelo: las **calcula el servidor**.

## 1. El recorrido de una consulta

Pregunta de ejemplo: "¿Cuánto varió en porcentaje NVDA entre el cierre del 2025-01-02 y el del 2025-01-31?"

```
modelo ─► getHistoricalPrices { ticker: "NVDA", from: "2025-01-02", to: "2025-01-31" }
  │
  │ 1. el AI SDK valida el input con zod (ticker, fechas, rango)       ← lib/market-data/schemas.ts
  │ 2. source.candles(...)  ─► finnhub.io/api/v1/stock/candle          ← lib/market-data/source/finnhub.ts
  │                           (o evals/fixtures/finnhub/candle/NVDA.json)  ← source/fixtures.ts
  │ 3. valida la forma de Finnhub y arma las velas + provenance        ← lib/market-data/tools.ts
  ▼
resultado { ok: true, data: { candles: [...] }, provenance } ─► toolResults, UI, verificación
modelo lee { toolCallId, result }                             ─► puede copiar el ID
  ▼
modelo ─► dataPoints: cierre 2025-01-02 (138.31) y cierre 2025-01-31 (120.07), citando field + date
          changes:    c1 = percent, from 2025-01-02, to 2025-01-31
          summary:    "NVDA varió {c1} entre …"
  ▼
verifySources ─► cada cita contra su campo · calcula c1 = −13.19 % · reemplaza {c1}   ← lib/agents/market-data/verify-sources.ts
```

## 2. Finnhub y sus rarezas

Finnhub es la API de datos de mercado. Se usan tres endpoints:

```ts
// lib/market-data/source/finnhub.ts
export const FINNHUB_BASE_URL = "https://finnhub.io/api/v1";

export const FINNHUB_PATHS = {
  quote: "/quote",          // cotización
  candle: "/stock/candle",  // velas diarias
  metric: "/stock/metric",  // métricas
} as const satisfies Record<Endpoint, string>;
```

La respuesta de `/quote` usa nombres de una letra. Esta es la del fixture de AAPL:

```json
{ "c": 236, "d": -1.59, "dp": -0.6692, "h": 240.44, "l": 232.7, "o": 237.59, "pc": 237.59, "t": 1738357200 }
```

`c` es el precio actual, `d` y `dp` el cambio en dólares y en porcentaje, `h`/`l`/`o` el máximo, el mínimo y la apertura, `pc` el cierre anterior y `t` el momento, en segundos unix.

Lo que no es obvio:

| Rareza | Qué hace el código |
|---|---|
| **Un ticker desconocido no da 404.** `/quote` responde todo en cero, con `d` y `dp` en `null`. `/stock/metric` responde `metric: {}` | `c === 0 && t === 0` → `NOT_FOUND`. `metric` vacío o `null` → `NOT_FOUND`. Por eso `d` y `dp` son `nullable` en el esquema crudo: si no, el ticker desconocido caía como `UPSTREAM_UNAVAILABLE` |
| **Las velas vienen en columnas paralelas** (`t`, `o`, `h`, `l`, `c`, `v`), no como filas | Se arman las filas, ordenadas por fecha. Si las columnas no miden lo mismo → `UPSTREAM_UNAVAILABLE` |
| **Sin velas en el rango** responde `{ s: "no_data" }` | `NOT_FOUND` |
| **`/stock/candle` da 403 con el plan gratuito** (confirmado en vivo) | 403 → `ACCESS_DENIED`: el agente lo reporta como no disponible, sin inventar cierres. Las evals no dependen de esto porque usan fixtures |
| **Una métrica puede faltar** en `/stock/metric` | Queda en `null`, nunca en 0 |

El mapeo de status vive en un solo lugar, compartido con la SEC: 429 → `RATE_LIMITED`, 401 o 403 → `ACCESS_DENIED`, cualquier otro → `UPSTREAM_UNAVAILABLE` (`lib/tools/errors.ts`). Cómo se protege la clave está en [Configuración, secretos y seguridad](configuracion-y-seguridad.md#4-la-clave-en-el-header-y-redirect-error).

## 3. La fuente y los fixtures

Las herramientas no hablan con Finnhub. Hablan con una **fuente**, que puede ser Finnhub o un directorio de archivos:

```ts
// lib/market-data/source/types.ts
export type SourceResponse =
  | {
      ok: true;
      body: unknown;
      provider: Provider;      // "finnhub" o "fixture"
      endpoint: Endpoint;      // "quote", "candle" o "metric"
      fetchedAt: string;
    }
  | { ok: false; error: ToolError };

export interface MarketDataSource {
  readonly provider: Provider;
  quote(ticker: Ticker): Promise<SourceResponse>;
  candles(ticker: Ticker, from: IsoDate, to: IsoDate): Promise<SourceResponse>;
  metrics(ticker: Ticker): Promise<SourceResponse>;
}
```

- **`body` es `unknown`:** la fuente devuelve el JSON **crudo**, con la forma exacta de Finnhub. Lo valida la herramienta.
- **Los fixtures guardan respuestas crudas**, no resultados ya normalizados: `evals/fixtures/finnhub/<endpoint>/<TICKER>.json`, con AAPL, MSFT y NVDA. Así el modo fixtures pasa por **el mismo parseo** que el modo en vivo, y las evals prueban también ese parseo. Son una foto del cierre del 2025-01-31.
- **La fuente de fixtures imita a Finnhub**: recorta las velas al rango pedido y, si no queda ninguna, responde `{ s: "no_data" }`. Un ticker sin archivo es `NOT_FOUND`.
- **`MARKET_DATA_SOURCE`** (`live` o `fixtures`) elige la fuente en `source/index.ts`. Si falta, es `live`.

A esto se le llama **inversión de dependencias**: las herramientas dependen de la interfaz, no de Finnhub. Cambiar de proveedor sería escribir otra implementación de `MarketDataSource`.

## 4. Las tres herramientas

`createMarketDataTools(source, { now })` devuelve `getQuote`, `getHistoricalPrices` y `getKeyMetrics`:

| Herramienta | Entra | Sale en `data` |
|---|---|---|
| `getQuote` | `{ ticker }` | `price`, `change`, `changePercent`, `open`, `high`, `low`, `previousClose`, `timestamp` |
| `getHistoricalPrices` | `{ ticker, from, to }` (YYYY-MM-DD) | `candles: [{ date, open, high, low, close, volume }]`, en orden de fecha |
| `getKeyMetrics` | `{ ticker }` | 6 métricas TTM (los últimos 12 meses): `peRatio`, `grossMargin`, `operatingMargin`, `netMargin`, `revenueGrowth`, `epsGrowth`, cada una `{ value, period, unit }` con `value` en `null` si falta |

### Errores como valores

`execute` **nunca lanza**. Devuelve `{ ok: true, data, provenance }` o `{ ok: false, error }`:

```ts
// lib/market-data/tools.ts
async function quote(input: TickerInput): Promise<ToolResult<QuoteData>> {
  const response = await source.quote(input.ticker);
  if (!response.ok) {
    return { ok: false, error: response.error };
  }

  const parsed = finnhubQuoteSchema.safeParse(response.body);
  if (!parsed.success) {
    return failure("UPSTREAM_UNAVAILABLE");
  }
  const raw = parsed.data;

  // Así responde Finnhub a un ticker que no conoce: todo en cero.
  if (raw.c === 0 && raw.t === 0) {
    return failure("NOT_FOUND");
  }
  // …
  return success(response, input.ticker, { ticker: input.ticker, price: raw.c, /* … */ });
}
```

Si una herramienta lanzara, el loop se cortaría. Con el error como valor, **el modelo lo ve y sigue**: responde con lo que tiene y lista lo que falta en `unavailable`. Si igual algo lanza (un bug), `guard` lo atrapa, registra solo el nombre del error y devuelve `UPSTREAM_UNAVAILABLE`.

Los mensajes de error son **fijos por código** (`toolError(code)`), nunca armados con texto de la fuente, de la red o de zod.

### La procedencia la pone la herramienta

```ts
function success<T>(response: SourceSuccess, ticker: string, data: T): ToolResult<T> {
  return {
    ok: true,
    data,
    provenance: {
      provider: response.provider,   // "finnhub" o "fixture"
      endpoint: response.endpoint,   // "quote", "candle" o "metric"
      ticker,
      fetchedAt: response.fetchedAt,
    },
  };
}
```

La procedencia sale de la respuesta real de la fuente, nunca del modelo. Por eso un dato de fixture dice `fixture` y uno en vivo dice `finnhub`.

### La regla "no futuro" y el reloj inyectado

El rango de `getHistoricalPrices` tiene tres reglas: no invertido, de hasta 366 días y sin fechas futuras. La última necesita saber qué día es hoy, y por eso el esquema es una **fábrica** que recibe el reloj:

```ts
// lib/market-data/schemas.ts
export function createHistoricalPricesInputSchema(now: Clock = systemClock) {
  return z
    .object({ ticker: tickerSchema, from: isoDateSchema, to: isoDateSchema })
    .strict()
    .superRefine((input, ctx) => {
      const problem = checkDateRange(input.from, input.to, toIsoDateString(now()));
      if (problem) {
        ctx.addIssue({
          code: "custom",
          path: problem === "inverted" ? ["from"] : ["to"],
          message: DATE_RANGE_MESSAGES[problem],
        });
      }
    });
}
```

Si el esquema leyera el reloj del sistema, los tests dependerían del día y las evals no podrían usar una fecha fija. El harness le pasa a las herramientas **la misma fecha de referencia que al prompt**: si el prompt dijera "hoy es 31 de enero" y la herramienta pensara que es otro día, el modelo pediría rangos que la herramienta rechaza.

## 5. Un input inválido no llega a `execute`

Un detalle del AI SDK que cambió el diseño. Si el modelo pide `getQuote({ ticker: "aapl" })` (minúsculas), el SDK valida el input contra el `inputSchema` **antes** de llamar a la herramienta. Como no pasa:

- **`execute` no se llama** y la fuente no recibe nada.
- **El modelo recibe un error** con el mensaje de zod (su propio input y el motivo), que le sirve para corregirse. El prompt le dice que corrija y reintente una vez.
- **La llamada queda marcada como inválida y dinámica**: en la UI llega como parte `dynamic-tool`, no como `tool-getQuote`.
- **Hacia el navegador**, el servidor reemplaza el texto del SDK por `{ code, message }`. Para elegir entre `INVALID_TICKER` e `INVALID_INPUT` revalida el input con **los mismos esquemas** de las herramientas (`createMarketDataInputSchemas`), en vez de leer el texto del SDK, que puede cambiar entre versiones.

El design original decía que la herramienta "devuelve `INVALID_TICKER`". Se descubrió leyendo el código del SDK, y lo fija `lib/market-data/invalid-input.test.ts` (ver [la sección 9](#9-probar-sin-red-ni-créditos)).

## 6. Citas con ruta de campo

El modelo genera un objeto con este esquema (`modelAnswerSchema`). Cada dato dice **de qué llamada** y **de qué campo** salió:

```ts
// lib/agents/market-data/output-schema.ts
export const SOURCE_FIELDS_BY_ENDPOINT = {
  quote: ["price", "change", "changePercent", "open", "high", "low", "previousClose"],
  metric: ["metrics.peRatio", "metrics.grossMargin", /* … */ "metrics.epsGrowth"],
  candle: ["candles.open", "candles.high", "candles.low", "candles.close", "candles.volume"],
} as const satisfies Record<Endpoint, readonly string[]>;
```

Un dato del modelo, por ejemplo:

```json
{ "label": "Cierre NVDA 2025-01-31", "value": 120.07, "unit": "USD", "ticker": "NVDA",
  "toolCallId": "call_…", "field": "candles.close", "date": "2025-01-31" }
```

¿Por qué no alcanza con el `toolCallId`? Porque, si el servidor busca "el valor en algún lugar del resultado", deja pasar coincidencias. En las evals pasó: el modelo calculó mal una variación (−13.27 % en vez de −13.19 %), y ese número **existía** en el resultado como la variación entre otros dos cierres. Con la ruta exacta, el servidor lee **una celda** y compara.

Cómo se arma el esquema para que el modelo no pueda esquivarlo:

- **`field` es un enum.** Las rutas válidas están en el propio JSON Schema que ve el modelo, sin patrones (no todos los modelos del gateway los respetan).
- **Las velas exigen `date`.** Un dato de vela es un objeto distinto de uno de cotización o métrica (una unión, `anyOf` en JSON Schema), porque el modo estricto de la salida estructurada no admite reglas condicionales. Mientras la fecha era opcional, el modelo citaba cierres sin fecha y el servidor los descartaba; cuando el esquema la exigió, dejó de pasar.
- **`value` no es nullable.** Un dato que falta se omite y va a `unavailable`; un `null` le habría dado al modelo un lugar para el dato faltante.
- **El modelo no escribe `source` ni `isPartial`.** Esos los pone el servidor, así que no los puede inventar.

El modelo ve el `toolCallId` porque el harness envuelve cada herramienta con `citable`, que le muestra `{ toolCallId, result }` (ver [el harness](como-funciona-el-harness.md#citable-mostrarle-el-id-al-modelo)).

## 7. `verifySources`: el servidor comprueba

**Entra:** la respuesta del modelo y los resultados reales de todas las herramientas de la consulta. **Sale:** `{ summary, dataPoints, unavailable }` con solo datos verificados.

El patrón común (índice por `toolCallId`, mismo ticker, mismo número) es del harness (`verifyCitations`, en `lib/agents/core/verify.ts`). Lo propio de Market Data es **cómo leer la celda citada**:

```ts
// lib/agents/market-data/verify-sources.ts
function readField(result: SuccessfulResult, field: string, date: string | null): FieldRead {
  const endpoint = result.provenance.endpoint;
  const valid: readonly string[] = SOURCE_FIELDS_BY_ENDPOINT[endpoint];
  if (!valid.includes(field)) return { kind: "invalid" };
  // …
  switch (endpoint) {
    case "quote":
      return date === null ? readNumber(data.data[field]) : { kind: "invalid" };
    case "metric": { /* metrics.<nombre>.value */ }
    case "candle": {
      // la vela de esa fecha exacta
      const candle = candles.data.candles.find((item) => item.date === date);
      return candle ? readNumber(candle[field.slice("candles.".length)]) : { kind: "invalid" };
    }
  }
}
```

Con eso, cada dato termina en uno de tres lugares:

| Qué pasó | Resultado |
|---|---|
| La llamada existe y salió bien, es del **mismo ticker**, el campo es válido **para ese endpoint** y vale lo mismo | Dato verificado, con `source` copiada del resultado real |
| La cita es correcta, pero el campo vino en `null` | Sale de `dataPoints` y va a `unavailable` con "el proveedor no informa este dato": el número lo rellenó el modelo |
| Cualquier otra cosa | Sale de `dataPoints` y va a `unavailable` como "no verificado" |

El chequeo del **ticker** importa: un precio de MSFT citado con una llamada de AAPL tendría un `toolCallId` real, pero la fuente equivocada. Y si el modelo ya había listado ese dato en `unavailable`, no aparece dos veces.

El caso del `null` salió de las evals: con una métrica en `null`, el modelo citaba la llamada real y ponía −1 o 0 como valor. La cita era válida y la verificación lo dejaba pasar.

## 8. `changes` y los marcadores del resumen

Finnhub no da "la variación entre dos fechas", y es una pregunta común. Al principio el modelo la calculaba, y se equivocaba (el −13.27 % de antes). Ahora **el modelo elige qué comparar y el servidor calcula**:

```json
"changes": [{ "key": "c1", "label": "Variación NVDA 2025-01-02 → 2025-01-31", "ticker": "NVDA", "kind": "percent",
              "from": { "toolCallId": "call_…", "date": "2025-01-02" },
              "to":   { "toolCallId": "call_…", "date": "2025-01-31" } }],
"summary": "NVDA varió {c1} entre el cierre del 2 y el del 31 de enero."
```

El servidor busca los dos cierres (de una llamada de velas del mismo ticker), calcula `(120.07 − 138.31) / 138.31 × 100` y agrega el resultado a `dataPoints` como un dato verificado más, con `field: "computed.percentChange"`. Si falta un cierre o la base es 0, la variación va a `unavailable`.

El resumen también es salida del modelo: si escribiera el número, podría escribirlo mal. Por eso escribe un **marcador** y el servidor lo reemplaza:

```ts
// Absorbe un `$` justo antes o un `%` justo después: el valor formateado ya
// los trae, y el modelo a veces los escribe igual (`{c1}%` daba `-13.19%%`).
const PLACEHOLDER_PATTERN = /\$?\{([A-Za-z][A-Za-z0-9_]{0,19})\}%?/g;

const summary = answer.summary.replace(PLACEHOLDER_PATTERN, (_, key: string) => {
  const change = computed.get(key);
  return change ? formatChange(change) : MISSING_PLACEHOLDER_TEXT;   // "(no disponible)"
});
```

Resultado: "NVDA varió -13.19% entre el cierre del 2 y el del 31 de enero." Un marcador sin variación calculada queda "(no disponible)": un número que no pasó por el servidor nunca llega al resumen. Filings usa la misma idea para todos sus números (ver [Cómo funciona Filings](como-funciona-filings-sec.md#los-marcadores-del-resumen)).

## 9. Probar sin red ni créditos

Hay tres formas de correr el agente, de la más barata a la más cara:

- **`MockLanguageModelV4`** (de `ai/test`): un modelo simulado que devuelve respuestas guionadas. Corre el loop **real** del AI SDK sin red ni créditos. `invalid-input.test.ts` lo usa para pedir `getQuote` con `"aapl"` y con `"AAPL"` en el mismo paso, y comprueba que la fuente solo recibe la válida, que la inválida llega al modelo como error y que queda marcada como dinámica. `run.test.ts` y `ui-stream.test.ts` lo usan para el loop completo y el stream.
- **`scripts/try-market-data-agent.ts`**: el modelo real con los fixtures. Imprime cada paso del loop (qué herramienta eligió el modelo, con qué parámetros, qué recibió) y la respuesta verificada. Usa la fecha de los fixtures (2025-01-31) para que "ayer" tenga datos:

  ```
  npx tsx --conditions=react-server --env-file=.env.local scripts/try-market-data-agent.ts "pregunta" [maxSteps]
  ```

- **`npm run eval -- market-data`**: los 10 casos con el modelo real y los fixtures, con checks automáticos (ver [Cómo funcionan las evals](como-funcionan-las-evals.md)).

Ninguno de los tres prueba Finnhub de verdad. Eso solo lo hace una consulta en vivo (`MARKET_DATA_SOURCE=live`), y fue así como apareció el 403 de las velas.

## Para recordar

- **Una cita sirve si dice de qué campo sale.** Con solo la llamada, el servidor tiene que adivinar dónde buscar y una coincidencia pasa como verificada.
- **El modelo elige, el servidor calcula:** las variaciones y los números del resumen pasan por código, así un error de cuenta no llega al usuario.
- **Antes de diseñar el manejo de errores de un SDK, hay que mirar qué hace con un input inválido:** puede que nunca llegue a tu función.
- **Un fixture vale lo que vale su fidelidad:** por eso guarda la respuesta cruda de Finnhub y la fuente de fixtures imita sus rarezas.
