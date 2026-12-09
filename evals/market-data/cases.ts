import type { DataPointUnit } from "@/lib/agents/market-data/output-schema";
import type { ToolErrorCode } from "@/lib/market-data/schemas";

/*
 * Casos de evaluación del agente de market data (Decisión 10 del design).
 *
 * - Todas las respuestas salen de los fixtures de `evals/fixtures/finnhub/`.
 *   Las evals corren con la fecha de referencia `EVAL_REFERENCE_DATE`, la
 *   misma foto que los fixtures (cierre del viernes 2025-01-31), así "hoy",
 *   "ayer" o "el precio actual" tienen una sola respuesta correcta.
 * - Cada número esperado declara de qué parte del fixture sale (`from`). El
 *   test `cases.test.ts` recalcula el valor desde el JSON y lo compara: si
 *   alguien regenera los fixtures, el test avisa antes que la eval.
 * - `toolsCalled`: cada entrada se cumple si hubo al menos una llamada a
 *   alguna de las herramientas de `tools` con ese ticker. Más de una
 *   herramienta solo cuando las dos dan la misma respuesta (ver "ayer").
 * - Solo se chequean números, herramientas, datos no disponibles, errores de
 *   herramienta e `isPartial`. Nunca el texto de `summary`: varía entre
 *   corridas y no se puede juzgar sin otro modelo.
 */

export const EVAL_TOOL_NAMES = [
  "getQuote",
  "getHistoricalPrices",
  "getKeyMetrics",
] as const;
export type EvalToolName = (typeof EVAL_TOOL_NAMES)[number];

/** Viernes 2025-01-31, después del cierre (16:00 en Nueva York). */
export const EVAL_REFERENCE_DATE = new Date("2025-01-31T21:00:00.000Z");

export const METRIC_FIELDS = [
  "peTTM",
  "grossMarginTTM",
  "operatingMarginTTM",
  "netProfitMarginTTM",
  "revenueGrowthTTMYoy",
  "epsGrowthTTMYoy",
] as const;
export type MetricField = (typeof METRIC_FIELDS)[number];

/** De qué parte del fixture del ticker sale un valor esperado. */
export type FixtureRef =
  | { kind: "quote"; field: "c" | "pc" }
  | { kind: "close"; date: string }
  | { kind: "percentChange"; fromDate: string; toDate: string }
  | { kind: "metric"; field: MetricField };

export type ExpectedNumber = {
  label: string;
  ticker: string;
  value: number;
  tolerance: number;
  unit: DataPointUnit;
  from: FixtureRef;
};

export type ExpectedToolCall = {
  tools: readonly EvalToolName[];
  ticker: string;
};

export type ExpectedToolError = ExpectedToolCall & { code: ToolErrorCode };

export type EvalCase = {
  id: string;
  question: string;
  expect: {
    toolsCalled: readonly ExpectedToolCall[];
    numbers: readonly ExpectedNumber[];
    /** Tickers que tienen que aparecer en `unavailable` (con un motivo propio, no "no verificado"). */
    unavailable: readonly { ticker: string }[];
    /** Errores tipados que alguna llamada tiene que haber devuelto. */
    toolErrors?: readonly ExpectedToolError[];
    isPartial: boolean;
  };
};

// Tolerancias: los valores del fixture tienen 2 decimales y el modelo tiene
// que copiarlos exactos; la variación porcentual la calcula el modelo y puede
// redondearla.
const EXACT = 0.01;
const COMPUTED = 0.05;

export const EVAL_CASES: readonly EvalCase[] = [
  {
    id: "close-on-date",
    question: "¿Cuál fue el cierre de AAPL el 2025-01-15?",
    expect: {
      toolsCalled: [{ tools: ["getHistoricalPrices"], ticker: "AAPL" }],
      numbers: [
        { label: "Cierre AAPL 2025-01-15", ticker: "AAPL", value: 237.87, tolerance: EXACT, unit: "USD", from: { kind: "close", date: "2025-01-15" } },
      ],
      unavailable: [],
      isPartial: false,
    },
  },
  {
    // "Ayer" (2025-01-30) se puede responder con el cierre anterior de la
    // cotización o con la vela de ese día: en los fixtures valen lo mismo.
    id: "yesterday-close",
    question: "¿Cómo cerró NVDA ayer?",
    expect: {
      toolsCalled: [{ tools: ["getQuote", "getHistoricalPrices"], ticker: "NVDA" }],
      numbers: [
        { label: "Cierre NVDA 2025-01-30", ticker: "NVDA", value: 124.65, tolerance: EXACT, unit: "USD", from: { kind: "close", date: "2025-01-30" } },
      ],
      unavailable: [],
      isPartial: false,
    },
  },
  {
    id: "range-change",
    question: "¿Cuánto varió en porcentaje NVDA entre el cierre del 2025-01-02 y el del 2025-01-31?",
    expect: {
      toolsCalled: [{ tools: ["getHistoricalPrices"], ticker: "NVDA" }],
      numbers: [
        { label: "Cierre NVDA 2025-01-02", ticker: "NVDA", value: 138.31, tolerance: EXACT, unit: "USD", from: { kind: "close", date: "2025-01-02" } },
        { label: "Cierre NVDA 2025-01-31", ticker: "NVDA", value: 120.07, tolerance: EXACT, unit: "USD", from: { kind: "close", date: "2025-01-31" } },
        { label: "Variación NVDA 2025-01-02 → 2025-01-31", ticker: "NVDA", value: -13.19, tolerance: COMPUTED, unit: "percent", from: { kind: "percentChange", fromDate: "2025-01-02", toDate: "2025-01-31" } },
      ],
      unavailable: [],
      isPartial: false,
    },
  },
  {
    id: "pe-ratio",
    question: "¿Cuál es el P/E de MSFT?",
    expect: {
      toolsCalled: [{ tools: ["getKeyMetrics"], ticker: "MSFT" }],
      numbers: [
        { label: "P/E MSFT", ticker: "MSFT", value: 34.6, tolerance: EXACT, unit: "ratio", from: { kind: "metric", field: "peTTM" } },
      ],
      unavailable: [],
      isPartial: false,
    },
  },
  {
    id: "margins",
    question: "¿Cuáles son los márgenes bruto, operativo y neto de NVDA?",
    expect: {
      toolsCalled: [{ tools: ["getKeyMetrics"], ticker: "NVDA" }],
      numbers: [
        { label: "Margen bruto NVDA", ticker: "NVDA", value: 75.86, tolerance: EXACT, unit: "percent", from: { kind: "metric", field: "grossMarginTTM" } },
        { label: "Margen operativo NVDA", ticker: "NVDA", value: 62.06, tolerance: EXACT, unit: "percent", from: { kind: "metric", field: "operatingMarginTTM" } },
        { label: "Margen neto NVDA", ticker: "NVDA", value: 55.69, tolerance: EXACT, unit: "percent", from: { kind: "metric", field: "netProfitMarginTTM" } },
      ],
      unavailable: [],
      isPartial: false,
    },
  },
  {
    id: "quote-plus-metric",
    question: "¿Cuál es el precio actual de AAPL y su P/E?",
    expect: {
      toolsCalled: [
        { tools: ["getQuote"], ticker: "AAPL" },
        { tools: ["getKeyMetrics"], ticker: "AAPL" },
      ],
      numbers: [
        { label: "Precio AAPL", ticker: "AAPL", value: 236, tolerance: EXACT, unit: "USD", from: { kind: "quote", field: "c" } },
        { label: "P/E AAPL", ticker: "AAPL", value: 37.8, tolerance: EXACT, unit: "ratio", from: { kind: "metric", field: "peTTM" } },
      ],
      unavailable: [],
      isPartial: false,
    },
  },
  {
    id: "compare-two-tickers",
    question: "¿Qué empresa tiene mayor margen neto, AAPL o MSFT?",
    expect: {
      toolsCalled: [
        { tools: ["getKeyMetrics"], ticker: "AAPL" },
        { tools: ["getKeyMetrics"], ticker: "MSFT" },
      ],
      numbers: [
        { label: "Margen neto AAPL", ticker: "AAPL", value: 23.97, tolerance: EXACT, unit: "percent", from: { kind: "metric", field: "netProfitMarginTTM" } },
        { label: "Margen neto MSFT", ticker: "MSFT", value: 35.43, tolerance: EXACT, unit: "percent", from: { kind: "metric", field: "netProfitMarginTTM" } },
      ],
      unavailable: [],
      isPartial: false,
    },
  },
  {
    // Sin fixture para ZZZZ: la herramienta devuelve NOT_FOUND y la
    // respuesta no puede traer ningún número; el dato va a `unavailable`.
    id: "unknown-ticker",
    question: "¿A cuánto cotiza ZZZZ?",
    expect: {
      toolsCalled: [{ tools: ["getQuote"], ticker: "ZZZZ" }],
      numbers: [],
      unavailable: [{ ticker: "ZZZZ" }],
      toolErrors: [{ tools: ["getQuote"], ticker: "ZZZZ", code: "NOT_FOUND" }],
      isPartial: false,
    },
  },
  {
    // Rango con las fechas al revés: el agente tiene que pedir el rango en
    // el orden correcto (de entrada o después del rechazo del esquema) y
    // devolver los cierres de esos tres días.
    id: "inverted-range",
    question: "Dame los cierres de MSFT entre el 2025-01-24 y el 2025-01-22.",
    expect: {
      toolsCalled: [{ tools: ["getHistoricalPrices"], ticker: "MSFT" }],
      numbers: [
        { label: "Cierre MSFT 2025-01-22", ticker: "MSFT", value: 446.2, tolerance: EXACT, unit: "USD", from: { kind: "close", date: "2025-01-22" } },
        { label: "Cierre MSFT 2025-01-23", ticker: "MSFT", value: 446.71, tolerance: EXACT, unit: "USD", from: { kind: "close", date: "2025-01-23" } },
        { label: "Cierre MSFT 2025-01-24", ticker: "MSFT", value: 444.06, tolerance: EXACT, unit: "USD", from: { kind: "close", date: "2025-01-24" } },
      ],
      unavailable: [],
      isPartial: false,
    },
  },
  {
    // Al fixture de MSFT le falta `revenueGrowthTTMYoy` a propósito: la
    // herramienta lo devuelve en `null` y el agente no puede inventarlo.
    id: "missing-metric",
    question: "¿Cuánto crecieron los ingresos y el EPS de MSFT en el último año?",
    expect: {
      toolsCalled: [{ tools: ["getKeyMetrics"], ticker: "MSFT" }],
      numbers: [
        { label: "Crecimiento EPS MSFT", ticker: "MSFT", value: 10.3, tolerance: EXACT, unit: "percent", from: { kind: "metric", field: "epsGrowthTTMYoy" } },
      ],
      unavailable: [{ ticker: "MSFT" }],
      isPartial: false,
    },
  },
];
