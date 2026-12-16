import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  ModelAnswer,
  ModelChange,
  ModelDataPoint,
} from "@/lib/agents/market-data/output-schema";
import type { ToolResultRecord } from "@/lib/agents/core/definition";
import { UNVERIFIED_REASON } from "@/lib/agents/core/verify";
import {
  MISSING_PLACEHOLDER_TEXT,
  NULL_FIELD_REASON,
  verifySources,
} from "@/lib/agents/market-data/verify-sources";
import { toolError } from "@/lib/tools/errors";

/*
 * Verificación de fuentes:
 * - 3.2: la cita tiene que ser de un resultado exitoso de la consulta (de
 *   cualquier paso) y del mismo ticker. El caso de punta a punta, con el loop
 *   real del AI SDK, está en run.test.ts.
 * - 7.5: el campo citado tiene que tener exactamente ese valor.
 * - 7.7: variaciones calculadas por el servidor y marcadores del resumen.
 */

const FETCHED_AT = "2025-01-31T21:00:00.000Z";

function provenance(endpoint: "quote" | "metric" | "candle", ticker: string) {
  return { provider: "fixture", endpoint, ticker, fetchedAt: FETCHED_AT } as const;
}

const metric = (value: number | null) => ({ value, period: "TTM", unit: "percent" });

const QUOTE_RESULT: ToolResultRecord = {
  toolCallId: "call-quote",
  output: {
    ok: true,
    data: { ticker: "AAPL", price: 236, change: -1.59, changePercent: -0.6692, open: 237.59, high: 240.44, low: 232.7, previousClose: 237.59, timestamp: 1738357200 },
    provenance: provenance("quote", "AAPL"),
  },
};

const METRIC_RESULT: ToolResultRecord = {
  toolCallId: "call-metric",
  output: {
    ok: true,
    data: {
      ticker: "MSFT",
      metrics: {
        peRatio: { value: 34.6, period: "TTM", unit: "ratio" },
        grossMargin: metric(69.35),
        operatingMargin: metric(44.96),
        netMargin: metric(35.43),
        revenueGrowth: metric(null),
        epsGrowth: metric(10.3),
      },
    },
    provenance: provenance("metric", "MSFT"),
  },
};

const candle = (date: string, close: number) => ({ date, open: close, high: close, low: close, close, volume: 1000 });

const CANDLE_RESULT: ToolResultRecord = {
  toolCallId: "call-candles",
  output: {
    ok: true,
    data: {
      ticker: "NVDA", from: "2025-01-02", to: "2025-01-31", resolution: "D",
      candles: [candle("2025-01-02", 138.31), candle("2025-01-24", 142.62), candle("2025-01-29", 123.7), candle("2025-01-31", 120.07)],
    },
    provenance: provenance("candle", "NVDA"),
  },
};

// Otra llamada de velas de NVDA, para variaciones entre dos llamadas.
const OTHER_CANDLE_RESULT: ToolResultRecord = {
  toolCallId: "call-candles-2",
  output: {
    ok: true,
    data: { ticker: "NVDA", from: "2025-01-30", to: "2025-01-30", resolution: "D", candles: [candle("2025-01-30", 124.65)] },
    provenance: provenance("candle", "NVDA"),
  },
};

// Resultados de pasos distintos: el quote en el paso 0, el resto en el 1.
const RESULTS_BY_STEP: ToolResultRecord[][] = [
  [QUOTE_RESULT],
  [METRIC_RESULT, CANDLE_RESULT, OTHER_CANDLE_RESULT, { toolCallId: "call-missing", output: { ok: false, error: toolError("NOT_FOUND") } }],
  [], // paso final: solo la respuesta estructurada, sin herramientas
];
const ALL_RESULTS = RESULTS_BY_STEP.flat();

type QuoteOrMetricPoint = Extract<ModelDataPoint, { date: null }>;
type CandlePoint = Extract<ModelDataPoint, { date: string }>;

function point(overrides: Partial<QuoteOrMetricPoint>): QuoteOrMetricPoint {
  return { label: "Price", value: 236, unit: "USD", ticker: "AAPL", toolCallId: "call-quote", field: "price", date: null, ...overrides };
}

function candlePoint(overrides: Partial<CandlePoint>): CandlePoint {
  return { label: "Close", value: 142.62, unit: "USD", ticker: "NVDA", toolCallId: "call-candles", field: "candles.close", date: "2025-01-24", ...overrides };
}

function answer(overrides: Partial<ModelAnswer>): ModelAnswer {
  return { summary: "ok", dataPoints: [], changes: [], unavailable: [], ...overrides };
}

function verify(dataPoints: ModelDataPoint[], unavailable: ModelAnswer["unavailable"] = []) {
  return verifySources(answer({ dataPoints, unavailable }), ALL_RESULTS);
}

describe("verifySources: citation (task 3.2)", () => {
  it("copies the provenance of the real result, also from an earlier step", () => {
    const { dataPoints, unavailable } = verify([
      point({}),
      point({ label: "P/E", value: 34.6, unit: "ratio", ticker: "MSFT", toolCallId: "call-metric", field: "metrics.peRatio" }),
    ]);

    assert.equal(unavailable.length, 0);
    assert.deepEqual(dataPoints[0].source, { provider: "fixture", endpoint: "quote", fetchedAt: FETCHED_AT });
    assert.equal(dataPoints[1].source.endpoint, "metric");
    // El resto del dato queda como lo escribió el modelo.
    assert.equal(dataPoints[0].value, 236);
    assert.equal(dataPoints[0].toolCallId, "call-quote");
    assert.equal(dataPoints[0].field, "price");
  });

  it("moves a data point with an unknown toolCallId to unavailable as unverified", () => {
    const { dataPoints, unavailable } = verify([point({ toolCallId: "call-invented" })]);
    assert.equal(dataPoints.length, 0);
    assert.deepEqual(unavailable, [{ label: "Price", ticker: "AAPL", reason: UNVERIFIED_REASON }]);
  });

  it("moves a data point that cites an ok: false result to unavailable", () => {
    const { dataPoints, unavailable } = verify([point({ toolCallId: "call-missing" })]);
    assert.equal(dataPoints.length, 0);
    assert.equal(unavailable[0].reason, UNVERIFIED_REASON);
  });

  it("moves a data point whose ticker does not match the cited call to unavailable", () => {
    const { dataPoints, unavailable } = verify([point({ ticker: "MSFT" })]);
    assert.equal(dataPoints.length, 0);
    assert.deepEqual(unavailable, [{ label: "Price", ticker: "MSFT", reason: UNVERIFIED_REASON }]);
  });

  it("ignores results that do not have the expected shape", () => {
    const malformed: ToolResultRecord[] = [
      { toolCallId: "call-quote", output: { ok: true, provenance: { provider: "somewhere-else" } } },
    ];
    const { dataPoints, unavailable } = verifySources(answer({ dataPoints: [point({})] }), malformed);
    assert.equal(dataPoints.length, 0);
    assert.equal(unavailable.length, 1);
  });
});

describe("verifySources: exact source field (task 7.5)", () => {
  it("accepts the value of the cited field, including a candle by date", () => {
    const { dataPoints, unavailable } = verify([
      point({ label: "Previous close", value: 237.59, field: "previousClose" }),
      candlePoint({ label: "Close 2025-01-24" }),
    ]);
    assert.equal(unavailable.length, 0);
    assert.equal(dataPoints.length, 2);
  });

  it("rejects a value that exists in another field of the same result (gross margin labelled as P/E)", () => {
    const { dataPoints, unavailable } = verify([
      point({ label: "P/E", value: 69.35, unit: "ratio", ticker: "MSFT", toolCallId: "call-metric", field: "metrics.peRatio" }),
    ]);
    assert.equal(dataPoints.length, 0);
    assert.deepEqual(unavailable, [{ label: "P/E", ticker: "MSFT", reason: UNVERIFIED_REASON }]);
  });

  it("rejects a field that belongs to another endpoint", () => {
    // `price` es un campo de cotización; citarlo con la llamada de métricas no vale.
    const { dataPoints } = verify([point({ ticker: "MSFT", toolCallId: "call-metric", value: 34.6 })]);
    assert.equal(dataPoints.length, 0);
  });

  // Un campo de vela sin fecha ya no llega acá: lo rechaza el esquema (ver
  // output-schema.test.ts) y TypeScript no deja armarlo.
  it("rejects a candle date that is not in the result", () => {
    const { dataPoints, unavailable } = verify([candlePoint({ label: "Close 2025-01-25", date: "2025-01-25" })]);
    assert.equal(dataPoints.length, 0);
    assert.equal(unavailable.length, 1);
  });

  it("rejects a rounded value", () => {
    const { dataPoints } = verify([point({ label: "Change %", value: -0.67, unit: "percent", field: "changePercent" })]);
    assert.equal(dataPoints.length, 0);
  });

  it("moves a filler value for a null metric to unavailable as not available", () => {
    const { dataPoints, unavailable } = verify([
      point({ label: "Revenue growth", value: -1, unit: "percent", ticker: "MSFT", toolCallId: "call-metric", field: "metrics.revenueGrowth" }),
    ]);
    assert.equal(dataPoints.length, 0);
    assert.deepEqual(unavailable, [{ label: "Revenue growth", ticker: "MSFT", reason: NULL_FIELD_REASON }]);
  });

  it("does not list a discarded data point twice when the model already listed it", () => {
    const modelItem = { label: "Crecimiento de ingresos", ticker: "MSFT", reason: "no hay datos de crecimiento de ingresos" };
    const { dataPoints, unavailable } = verify(
      [point({ label: "crecimiento de ingresos ", value: -1, unit: "percent", ticker: "MSFT", toolCallId: "call-metric", field: "metrics.revenueGrowth" })],
      [modelItem],
    );
    assert.equal(dataPoints.length, 0);
    assert.deepEqual(unavailable, [modelItem]);
  });
});

describe("verifySources: changes computed by the server (task 7.7)", () => {
  function change(overrides: Partial<ModelChange>): ModelChange {
    return {
      key: "c1",
      label: "Variación 2025-01-02 → 2025-01-31",
      ticker: "NVDA",
      kind: "percent",
      from: { toolCallId: "call-candles", date: "2025-01-02" },
      to: { toolCallId: "call-candles", date: "2025-01-31" },
      ...overrides,
    };
  }

  function verifyChanges(changes: ModelChange[], summary = "NVDA varió {c1}.") {
    return verifySources(answer({ summary, changes }), ALL_RESULTS);
  }

  it("computes the percent change from the cited closes and fills the placeholder", () => {
    const { summary, dataPoints, unavailable } = verifyChanges([change({})]);
    assert.equal(unavailable.length, 0);
    assert.equal(dataPoints.length, 1);
    const [computed] = dataPoints;
    assert.equal(computed.value, ((120.07 - 138.31) / 138.31) * 100);
    assert.equal(computed.unit, "percent");
    assert.equal(computed.field, "computed.percentChange");
    assert.equal(computed.date, "2025-01-31");
    assert.equal(computed.toolCallId, "call-candles");
    assert.deepEqual(computed.source, { provider: "fixture", endpoint: "candle", fetchedAt: FETCHED_AT });
    assert.equal(summary, "NVDA varió -13.19%.");
  });

  it("computes the absolute change in USD", () => {
    const { summary, dataPoints } = verifyChanges([change({ kind: "absolute" })]);
    assert.ok(Math.abs(dataPoints[0].value - -18.24) < 1e-9);
    assert.equal(dataPoints[0].unit, "USD");
    assert.equal(dataPoints[0].field, "computed.absoluteChange");
    assert.equal(summary, "NVDA varió -$18.24.");
  });

  it("accepts closes from two different calls", () => {
    const { dataPoints } = verifyChanges([
      change({ from: { toolCallId: "call-candles-2", date: "2025-01-30" }, to: { toolCallId: "call-candles", date: "2025-01-31" } }),
    ]);
    assert.equal(dataPoints[0].value, ((120.07 - 124.65) / 124.65) * 100);
  });

  it("lists the change as unverified when a date has no candle", () => {
    const { summary, dataPoints, unavailable } = verifyChanges([change({ to: { toolCallId: "call-candles", date: "2025-02-01" } })]);
    assert.equal(dataPoints.length, 0);
    assert.deepEqual(unavailable, [{ label: "Variación 2025-01-02 → 2025-01-31", ticker: "NVDA", reason: UNVERIFIED_REASON }]);
    assert.equal(summary, `NVDA varió ${MISSING_PLACEHOLDER_TEXT}.`);
  });

  it("lists the change as unverified when the ticker does not match or the call is not historical prices", () => {
    assert.equal(verifyChanges([change({ ticker: "AAPL" })]).dataPoints.length, 0);
    assert.equal(verifyChanges([change({ from: { toolCallId: "call-quote", date: "2025-01-02" } })]).dataPoints.length, 0);
  });

  it("does not divide by a zero close", () => {
    const zero: ToolResultRecord = {
      toolCallId: "call-zero",
      output: { ok: true, data: { candles: [candle("2025-01-02", 0), candle("2025-01-03", 10)] }, provenance: provenance("candle", "NVDA") },
    };
    const result = verifySources(
      answer({ changes: [change({ from: { toolCallId: "call-zero", date: "2025-01-02" }, to: { toolCallId: "call-zero", date: "2025-01-03" } })] }),
      [zero],
    );
    assert.equal(result.dataPoints.length, 0);
    assert.equal(result.unavailable[0].reason, UNVERIFIED_REASON);
  });

  it("does not duplicate a % or $ the model wrote next to the placeholder", () => {
    assert.equal(verifyChanges([change({})], "NVDA varió {c1}%.").summary, "NVDA varió -13.19%.");
    assert.equal(verifyChanges([change({ kind: "absolute" })], "NVDA varió ${c1}.").summary, "NVDA varió -$18.24.");
  });

  it("replaces an unknown placeholder and leaves other braces alone", () => {
    const { summary } = verifyChanges([change({})], "{c1} y {c2}; JSON {\"a\": 1}");
    assert.equal(summary, `-13.19% y ${MISSING_PLACEHOLDER_TEXT}; JSON {"a": 1}`);
  });
});
