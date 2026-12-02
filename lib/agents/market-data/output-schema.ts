import "server-only";
import { z } from "zod";

import {
  endpointSchema,
  providerSchema,
  type Endpoint,
} from "@/lib/market-data/schemas";

/*
 * Esquemas de la respuesta del agente (Decisiones 5 y 6 del design).
 *
 * Hay dos esquemas a propósito:
 * - `modelAnswerSchema`: lo que genera el modelo con `Output.object`. Cada
 *   dato trae el `toolCallId` de la llamada de donde salió, pero no su
 *   procedencia: el modelo no la escribe, así que no la puede inventar.
 * - `marketDataAnswerSchema`: la respuesta final que arma el servidor. Cada
 *   dato verificado lleva `source` copiada del resultado real de la
 *   herramienta, y `isPartial` lo decide el servidor según el límite de pasos.
 *
 * Reglas para que el esquema sirva como salida estructurada:
 * - Todos los objetos son `.strict()`: en JSON Schema eso es
 *   `additionalProperties: false`, que exige el modo estricto de OpenAI, y en
 *   zod hace que un campo extra sea un error.
 * - Todos los campos son obligatorios. Lo que puede faltar es `nullable`, no
 *   `optional`, porque el modo estricto no admite propiedades opcionales.
 * - Sin `min`/`max` ni patrones: no todos los modelos del gateway los
 *   respetan. Las reglas de contenido las aplica `verify-sources.ts`.
 *
 * Ajustes tras las evals (tareas 7.5–7.7):
 * - Cada dato nombra su campo de origen (`field`, un enum con las rutas
 *   válidas de cada herramienta, y `date` para las velas). El servidor
 *   comprueba que ese campo exacto del resultado citado tenga ese valor.
 * - `value` sigue siendo un número obligatorio: un dato faltante se omite
 *   de `dataPoints` (lo dicen las descripciones), no se rellena.
 * - Las variaciones entre dos cierres van en `changes`, sin número: las
 *   calcula el servidor.
 */

export const DATA_POINT_UNITS = ["USD", "percent", "ratio", "shares"] as const;
export const dataPointUnitSchema = z.enum(DATA_POINT_UNITS);
export type DataPointUnit = z.infer<typeof dataPointUnitSchema>;

// --- Campos de origen -----------------------------------------------------------

/** Rutas válidas dentro de `data` del resultado, por endpoint. */
export const SOURCE_FIELDS_BY_ENDPOINT = {
  quote: ["price", "change", "changePercent", "open", "high", "low", "previousClose"],
  metric: [
    "metrics.peRatio",
    "metrics.grossMargin",
    "metrics.operatingMargin",
    "metrics.netMargin",
    "metrics.revenueGrowth",
    "metrics.epsGrowth",
  ],
  candle: ["candles.open", "candles.high", "candles.low", "candles.close", "candles.volume"],
} as const satisfies Record<Endpoint, readonly string[]>;

export const SOURCE_FIELDS = [
  ...SOURCE_FIELDS_BY_ENDPOINT.quote,
  ...SOURCE_FIELDS_BY_ENDPOINT.metric,
  ...SOURCE_FIELDS_BY_ENDPOINT.candle,
] as const;

/** Campos de los datos que calcula el servidor (no los puede elegir el modelo). */
export const COMPUTED_FIELDS = ["computed.percentChange", "computed.absoluteChange"] as const;

const commonDataPointFields = {
  label: z.string().describe('What the value is, with the date if it refers to a past day (for example, "Close 2025-01-31")'),
  value: z
    .number()
    .describe(
      "The number exactly as the tool returned it in `field`. Never a placeholder: if the value is missing or null, leave the data point out and list it in `unavailable`",
    ),
  unit: dataPointUnitSchema,
  ticker: z.string(),
  toolCallId: z.string().describe("The exact ID of the tool call the value came from"),
};

/*
 * Un dato de vela exige la fecha; cualquier otro la lleva en `null`. Es una
 * unión (en JSON Schema, `anyOf`) y no una regla condicional, porque el modo
 * estricto de la salida estructurada no admite `if`/`then` pero sí `anyOf`
 * dentro de objetos. Con `strict: true` (el default de `@ai-sdk/openai` en
 * la ruta de Responses que usa el gateway), el modelo no puede generar un
 * campo de vela sin fecha: en las evals lo hizo y el servidor tuvo que
 * descartar los cierres.
 */
const quoteOrMetricDataPointSchema = z
  .object({
    ...commonDataPointFields,
    field: z
      .enum([...SOURCE_FIELDS_BY_ENDPOINT.quote, ...SOURCE_FIELDS_BY_ENDPOINT.metric])
      .describe("Path of the value in the cited result: quote fields for getQuote, metrics.* for getKeyMetrics"),
    date: z.null().describe("Always null for quote and metrics fields"),
  })
  .strict();

const candleDataPointSchema = z
  .object({
    ...commonDataPointFields,
    field: z
      .enum(SOURCE_FIELDS_BY_ENDPOINT.candle)
      .describe("Path of the value in the cited getHistoricalPrices result"),
    date: z.string().describe("The candle date (YYYY-MM-DD)"),
  })
  .strict();

export const modelDataPointSchema = z.union([
  quoteOrMetricDataPointSchema,
  candleDataPointSchema,
]);
export type ModelDataPoint = z.infer<typeof modelDataPointSchema>;

// --- Variaciones (las calcula el servidor) -----------------------------------

export const CHANGE_KINDS = ["percent", "absolute"] as const;

const closeRefSchema = z
  .object({
    toolCallId: z.string().describe("The historical prices call that returned this close"),
    date: z.string().describe("The candle date (YYYY-MM-DD)"),
  })
  .strict();

export const modelChangeSchema = z
  .object({
    key: z.string().describe("Short placeholder name, for example c1; write {c1} in `summary` where the value goes"),
    label: z.string(),
    ticker: z.string(),
    kind: z.enum(CHANGE_KINDS),
    from: closeRefSchema,
    to: closeRefSchema,
  })
  .strict();
export type ModelChange = z.infer<typeof modelChangeSchema>;

export const unavailableItemSchema = z
  .object({
    label: z.string(),
    ticker: z.string().nullable(),
    reason: z.string(),
  })
  .strict();
export type UnavailableItem = z.infer<typeof unavailableItemSchema>;

export const modelAnswerSchema = z
  .object({
    summary: z.string(),
    dataPoints: z
      .array(modelDataPointSchema)
      .describe("Only values you obtained from a tool result. Anything missing goes in `unavailable`, not here"),
    changes: z
      .array(modelChangeSchema)
      .describe("Changes between two closes the question needs; empty if none. Do not compute them: the system computes the value and replaces the placeholder"),
    unavailable: z
      .array(unavailableItemSchema)
      .describe("Each item you could not obtain; `ticker` is null if it does not apply"),
  })
  .strict();
export type ModelAnswer = z.infer<typeof modelAnswerSchema>;

// --- Respuesta final (servidor) ----------------------------------------------

export const dataPointSourceSchema = z
  .object({
    provider: providerSchema,
    endpoint: endpointSchema,
    fetchedAt: z.iso.datetime(),
  })
  .strict();
export type DataPointSource = z.infer<typeof dataPointSourceSchema>;

export const verifiedDataPointSchema = z
  .object({
    ...commonDataPointFields,
    field: z.enum([...SOURCE_FIELDS, ...COMPUTED_FIELDS]),
    // Fecha de la vela (o del cierre final de una variación); `null` si no aplica.
    date: z.string().nullable(),
    source: dataPointSourceSchema,
  })
  .strict();
export type VerifiedDataPoint = z.infer<typeof verifiedDataPointSchema>;

export const marketDataAnswerSchema = z
  .object({
    summary: z.string(),
    dataPoints: z.array(verifiedDataPointSchema),
    isPartial: z.boolean(),
    unavailable: z.array(unavailableItemSchema),
  })
  .strict();
export type MarketDataAnswer = z.infer<typeof marketDataAnswerSchema>;
