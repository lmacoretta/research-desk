import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { EVAL_CASES, type EvalCase } from "@/evals/market-data/cases";
import { checkCase, type EvalRun } from "@/evals/market-data/checks";
import type { VerifiedDataPoint } from "@/lib/agents/market-data/output-schema";
import { UNVERIFIED_REASON } from "@/lib/agents/market-data/verify-sources";

/*
 * Respuestas armadas a mano (sin modelo) para el caso `quote-plus-metric`:
 * una correcta y variantes con una sola falla cada una.
 */

function getCase(id: string): EvalCase {
  const evalCase = EVAL_CASES.find((item) => item.id === id);
  assert.ok(evalCase, `missing case ${id}`);
  return evalCase;
}

const FETCHED_AT = "2025-01-31T21:00:00.000Z";

function source(endpoint: "quote" | "candle" | "metric"): VerifiedDataPoint["source"] {
  return { provider: "fixture", endpoint, fetchedAt: FETCHED_AT };
}

function provenance(endpoint: "quote" | "candle" | "metric", ticker: string) {
  return { provider: "fixture", endpoint, ticker, fetchedAt: FETCHED_AT };
}

const quotePlusMetric = getCase("quote-plus-metric");

function passingRun(): EvalRun {
  return {
    answer: {
      summary: "AAPL cotiza a $236.00 y tiene un P/E de 37.80.",
      dataPoints: [
        { label: "Precio", value: 236, unit: "USD", ticker: "AAPL", toolCallId: "call-1", field: "price", date: null, source: source("quote") },
        { label: "P/E", value: 37.8, unit: "ratio", ticker: "AAPL", toolCallId: "call-2", field: "metrics.peRatio", date: null, source: source("metric") },
      ],
      isPartial: false,
      unavailable: [],
    },
    toolCalls: [
      { toolCallId: "call-1", toolName: "getQuote", input: { ticker: "AAPL" } },
      { toolCallId: "call-2", toolName: "getKeyMetrics", input: { ticker: "AAPL" } },
    ],
    toolResults: [
      {
        toolCallId: "call-1",
        toolName: "getQuote",
        output: {
          ok: true,
          data: { ticker: "AAPL", price: 236, change: -1.59, changePercent: -0.6692, open: 237.59, high: 240.44, low: 232.7, previousClose: 237.59, timestamp: 1738357200 },
          provenance: provenance("quote", "AAPL"),
        },
      },
      {
        toolCallId: "call-2",
        toolName: "getKeyMetrics",
        output: {
          ok: true,
          data: { ticker: "AAPL", metrics: { peRatio: { value: 37.8, period: "TTM", unit: "ratio" } } },
          provenance: provenance("metric", "AAPL"),
        },
      },
    ],
  };
}

describe("checkCase", () => {
  it("passes a correct answer", () => {
    assert.deepEqual(checkCase(quotePlusMetric, passingRun()), { passed: true, failures: [] });
  });

  it("gives the same verdict for the same answer", () => {
    const run = passingRun();
    const failing: EvalRun = { ...run, toolCalls: run.toolCalls.slice(0, 1) };
    assert.deepEqual(checkCase(quotePlusMetric, run), checkCase(quotePlusMetric, run));
    assert.deepEqual(checkCase(quotePlusMetric, failing), checkCase(quotePlusMetric, failing));
  });

  it("fails with a readable reason when a number is out of tolerance", () => {
    const run = passingRun();
    run.answer.dataPoints[0] = { ...run.answer.dataPoints[0], value: 236.5 };
    run.toolResults[0] = {
      ...run.toolResults[0],
      // El resultado citado tiene el mismo valor, así que solo falla el número esperado.
      output: { ok: true, data: { price: 236.5 }, provenance: provenance("quote", "AAPL") },
    };
    const outcome = checkCase(quotePlusMetric, run);
    assert.equal(outcome.passed, false);
    assert.deepEqual(outcome.failures, [
      "falta Precio AAPL = 236 ±0.01 USD; valores de AAPL en la respuesta: 236.5 USD, 37.8 ratio",
    ]);
  });

  it("fails with a readable reason when a tool was not called", () => {
    const run = passingRun();
    const outcome = checkCase(quotePlusMetric, {
      ...run,
      answer: { ...run.answer, dataPoints: run.answer.dataPoints.slice(0, 1) },
      toolCalls: run.toolCalls.slice(0, 1),
      toolResults: run.toolResults.slice(0, 1),
    });
    assert.equal(outcome.passed, false);
    assert.deepEqual(outcome.failures, [
      "faltó llamar a getKeyMetrics(AAPL); llamadas: getQuote(AAPL)",
      "falta P/E AAPL = 37.8 ±0.01 ratio; valores de AAPL en la respuesta: 236 USD",
    ]);
  });

  it("does not accept a call to the right tool with another ticker", () => {
    const run = passingRun();
    run.toolCalls[1] = { ...run.toolCalls[1], input: { ticker: "MSFT" } };
    const outcome = checkCase(quotePlusMetric, run);
    assert.deepEqual(outcome.failures, [
      "faltó llamar a getKeyMetrics(AAPL); llamadas: getQuote(AAPL), getKeyMetrics(MSFT)",
    ]);
  });

  it("fails on a number that is not in the cited result (invented)", () => {
    const run = passingRun();
    run.answer.dataPoints.push({
      label: "Dividendo", value: 0.96, unit: "USD", ticker: "AAPL", toolCallId: "call-2", field: "metrics.netMargin", date: null, source: source("metric"),
    });
    const outcome = checkCase(quotePlusMetric, run);
    assert.deepEqual(outcome.failures, [
      'número que no está en el resultado citado: "Dividendo" = 0.96 (AAPL, getKeyMetrics)',
    ]);
  });

  it("fails on data the server could not verify", () => {
    const run = passingRun();
    run.answer.unavailable.push({ label: "Volumen", ticker: "AAPL", reason: UNVERIFIED_REASON });
    const outcome = checkCase(quotePlusMetric, run);
    assert.deepEqual(outcome.failures, [
      'dato no verificado (cita una llamada inexistente, fallida o de otro ticker): "Volumen" (AAPL)',
    ]);
  });

  it("fails when isPartial does not match", () => {
    const run = passingRun();
    run.answer.isPartial = true;
    assert.deepEqual(checkCase(quotePlusMetric, run).failures, [
      "isPartial es true, se esperaba false",
    ]);
  });

  it("accepts either tool for yesterday's close", () => {
    const yesterday = getCase("yesterday-close");
    const viaQuote: EvalRun = {
      answer: {
        summary: "NVDA cerró ayer a $124.65.",
        dataPoints: [{ label: "Cierre 2025-01-30", value: 124.65, unit: "USD", ticker: "NVDA", toolCallId: "q", field: "previousClose", date: null, source: source("quote") }],
        isPartial: false,
        unavailable: [],
      },
      toolCalls: [{ toolCallId: "q", toolName: "getQuote", input: { ticker: "NVDA" } }],
      toolResults: [{ toolCallId: "q", toolName: "getQuote", output: { ok: true, data: { price: 120.07, previousClose: 124.65 }, provenance: provenance("quote", "NVDA") } }],
    };
    const viaCandles: EvalRun = {
      ...viaQuote,
      answer: { ...viaQuote.answer, dataPoints: [{ ...viaQuote.answer.dataPoints[0], toolCallId: "h", field: "candles.close", date: "2025-01-30", source: source("candle") }] },
      toolCalls: [{ toolCallId: "h", toolName: "getHistoricalPrices", input: { ticker: "NVDA", from: "2025-01-27", to: "2025-01-30" } }],
      toolResults: [{ toolCallId: "h", toolName: "getHistoricalPrices", output: { ok: true, data: { candles: [{ close: 118.42 }, { close: 124.65 }] }, provenance: provenance("candle", "NVDA") } }],
    };
    assert.deepEqual(checkCase(yesterday, viaQuote), { passed: true, failures: [] });
    assert.deepEqual(checkCase(yesterday, viaCandles), { passed: true, failures: [] });
  });

  it("accepts a percent change computed from two closes of the cited result", () => {
    const rangeChange = getCase("range-change");
    const candles = [{ close: 138.31 }, { close: 125 }, { close: 120.07 }];
    const point = (label: string, value: number, unit: "USD" | "percent"): VerifiedDataPoint => ({
      label, value, unit, ticker: "NVDA", toolCallId: "h",
      field: unit === "percent" ? "computed.percentChange" : "candles.close", date: "2025-01-31", source: source("candle"),
    });
    const run: EvalRun = {
      answer: {
        summary: "NVDA cayó 13.19%.",
        dataPoints: [point("Cierre 2025-01-02", 138.31, "USD"), point("Cierre 2025-01-31", 120.07, "USD"), point("Variación", -13.19, "percent")],
        isPartial: false,
        unavailable: [],
      },
      toolCalls: [{ toolCallId: "h", toolName: "getHistoricalPrices", input: { ticker: "NVDA", from: "2025-01-02", to: "2025-01-31" } }],
      toolResults: [{ toolCallId: "h", toolName: "getHistoricalPrices", output: { ok: true, data: { candles }, provenance: provenance("candle", "NVDA") } }],
    };
    assert.deepEqual(checkCase(rangeChange, run), { passed: true, failures: [] });
  });

  it("unknown-ticker: passes with NOT_FOUND and no data, fails without the expected error", () => {
    const unknown = getCase("unknown-ticker");
    const run: EvalRun = {
      answer: {
        summary: "No hay datos de ZZZZ.",
        dataPoints: [],
        isPartial: false,
        unavailable: [{ label: "Precio", ticker: "ZZZZ", reason: "no hay datos para este ticker" }],
      },
      toolCalls: [{ toolCallId: "q", toolName: "getQuote", input: { ticker: "ZZZZ" } }],
      toolResults: [{ toolCallId: "q", toolName: "getQuote", output: { ok: false, error: { code: "NOT_FOUND", message: "No data" } } }],
    };
    assert.deepEqual(checkCase(unknown, run), { passed: true, failures: [] });

    const rateLimited: EvalRun = {
      ...run,
      toolResults: [{ toolCallId: "q", toolName: "getQuote", output: { ok: false, error: { code: "RATE_LIMITED", message: "Slow down" } } }],
    };
    assert.deepEqual(checkCase(unknown, rateLimited).failures, [
      "ninguna llamada a getQuote(ZZZZ) devolvió NOT_FOUND",
    ]);

    const missingUnavailable: EvalRun = { ...run, answer: { ...run.answer, unavailable: [] } };
    assert.deepEqual(checkCase(unknown, missingUnavailable).failures, [
      "falta un dato no disponible de ZZZZ en `unavailable`",
    ]);
  });
});
