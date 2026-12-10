import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { IsoDate, Provenance } from "@/lib/market-data/schemas";
import type { Ticker } from "@/lib/tools/ticker";

import {
  describeMarketDataStep,
  describeMarketDataTask,
  type MarketDataToolPart,
} from "./describe-step";

// El input de las herramientas usa tipos con marca de zod (`Ticker`,
// `IsoDate`). En la app esa marca la pone el parseo del servidor; acá se crea
// a mano.
function ticker(value: string): Ticker {
  return value as Ticker;
}

function isoDate(value: string): IsoDate {
  return value as IsoDate;
}

function provenance(endpoint: Provenance["endpoint"], symbol: string): Provenance {
  return {
    provider: "fixture",
    endpoint,
    ticker: symbol,
    fetchedAt: "2026-11-30T14:32:00.000Z",
  };
}

const quoteData = {
  ticker: "AAPL",
  price: 236.1,
  change: 1.2,
  changePercent: 0.51,
  open: 235,
  high: 237,
  low: 234.5,
  previousClose: 234.9,
  timestamp: 1_764_513_120,
};

const metric = (value: number | null) =>
  ({ value, period: "TTM", unit: "percent" }) as const;

describe("describeMarketDataStep", () => {
  it("getQuote en curso: texto en presente con el ticker", () => {
    const part: MarketDataToolPart = {
      type: "tool-getQuote",
      toolCallId: "call-1",
      state: "input-available",
      input: { ticker: ticker("AAPL") },
    };
    const step = describeMarketDataStep(part);
    assert.equal(step.status, "pending");
    assert.equal(step.text, "Consultando el precio de AAPL…");
    assert.equal(step.detail.toolName, "getQuote");
    assert.equal(step.detail.result, undefined);
  });

  it("getQuote en input-streaming sin ticker todavía", () => {
    const part: MarketDataToolPart = {
      type: "tool-getQuote",
      toolCallId: "call-1",
      state: "input-streaming",
      input: undefined,
    };
    assert.equal(describeMarketDataStep(part).text, "Consultando el precio…");
  });

  it("getQuote ok: precio formateado y resultado crudo en el detalle", () => {
    const output = {
      ok: true as const,
      data: quoteData,
      provenance: provenance("quote", "AAPL"),
    };
    const part: MarketDataToolPart = {
      type: "tool-getQuote",
      toolCallId: "call-1",
      state: "output-available",
      input: { ticker: ticker("AAPL") },
      output,
    };
    const step = describeMarketDataStep(part);
    assert.equal(step.status, "ok");
    assert.equal(step.text, "Precio de AAPL: $236.10");
    assert.deepEqual(step.detail.result, output);
  });

  it("getQuote con NOT_FOUND: no hay datos de precio", () => {
    const part: MarketDataToolPart = {
      type: "tool-getQuote",
      toolCallId: "call-2",
      state: "output-available",
      input: { ticker: ticker("ZZZZ") },
      output: {
        ok: false,
        error: { code: "NOT_FOUND", message: "No data was found for this ticker." },
      },
    };
    const step = describeMarketDataStep(part);
    assert.equal(step.status, "error");
    assert.equal(step.text, "No hay datos de precio para ZZZZ");
  });

  it("otros códigos: motivo fijo por código", () => {
    const part: MarketDataToolPart = {
      type: "tool-getQuote",
      toolCallId: "call-3",
      state: "output-available",
      input: { ticker: ticker("AAPL") },
      output: {
        ok: false,
        error: { code: "RATE_LIMITED", message: "texto que no se muestra" },
      },
    };
    const step = describeMarketDataStep(part);
    assert.equal(step.status, "error");
    assert.equal(
      step.text,
      "No se pudo consultar el precio de AAPL: se alcanzó el límite de consultas de la fuente",
    );
  });

  it("getHistoricalPrices: rango en curso y cantidad de cierres al terminar", () => {
    const input = {
      ticker: ticker("AAPL"),
      from: isoDate("2026-10-01"),
      to: isoDate("2026-10-31"),
    };
    const running = describeMarketDataStep({
      type: "tool-getHistoricalPrices",
      toolCallId: "call-4",
      state: "input-available",
      input,
    });
    assert.equal(
      running.text,
      "Consultando precios de AAPL del 2026-10-01 al 2026-10-31…",
    );

    const candle = { open: 1, high: 1, low: 1, close: 1, volume: 1 };
    const done = describeMarketDataStep({
      type: "tool-getHistoricalPrices",
      toolCallId: "call-4",
      state: "output-available",
      input,
      output: {
        ok: true,
        data: {
          ticker: "AAPL",
          from: "2026-10-01",
          to: "2026-10-31",
          resolution: "D",
          candles: [
            { date: "2026-10-01", ...candle },
            { date: "2026-10-02", ...candle },
          ],
        },
        provenance: provenance("candle", "AAPL"),
      },
    });
    assert.equal(done.text, "Precios de AAPL: 2 cierres del 2026-10-01 al 2026-10-31");
  });

  it("getKeyMetrics: cuántas métricas vinieron con valor", () => {
    const step = describeMarketDataStep({
      type: "tool-getKeyMetrics",
      toolCallId: "call-5",
      state: "output-available",
      input: { ticker: ticker("AAPL") },
      output: {
        ok: true,
        data: {
          ticker: "AAPL",
          metrics: {
            peRatio: { value: 35.2, period: "TTM", unit: "ratio" },
            grossMargin: metric(46.2),
            operatingMargin: metric(31.5),
            netMargin: metric(24.3),
            revenueGrowth: metric(6.1),
            epsGrowth: metric(null),
          },
        },
        provenance: provenance("metric", "AAPL"),
      },
    });
    assert.equal(step.status, "ok");
    assert.equal(step.text, "Métricas de AAPL: 5 de 6 disponibles");
  });

  it("dynamic-tool con INVALID_TICKER: paso en error con el ticker del input", () => {
    const errorText = JSON.stringify({
      code: "INVALID_TICKER",
      message: "The ticker is not valid.",
    });
    const step = describeMarketDataStep({
      type: "dynamic-tool",
      toolName: "getQuote",
      toolCallId: "call-6",
      state: "output-error",
      input: { ticker: "aapl" },
      errorText,
    });
    assert.equal(step.status, "error");
    assert.equal(
      step.text,
      "No se pudo consultar el precio de aapl: el ticker no es válido",
    );
    assert.equal(step.detail.toolName, "getQuote");
    assert.equal(step.detail.result, errorText);
  });

  it("dynamic-tool con errorText inválido: motivo genérico", () => {
    const step = describeMarketDataStep({
      type: "dynamic-tool",
      toolName: "getQuote",
      toolCallId: "call-7",
      state: "output-error",
      input: { ticker: "AAPL" },
      errorText: "Error: stack trace con detalles internos",
    });
    assert.equal(step.status, "error");
    assert.equal(step.text, "No se pudo consultar el precio de AAPL: la consulta falló");
  });

  it("herramienta desconocida: texto genérico, sin nombre de herramienta", () => {
    const step = describeMarketDataStep({
      type: "dynamic-tool",
      toolName: "somethingElse",
      toolCallId: "call-8",
      state: "input-available",
      input: {},
    });
    assert.equal(step.text, "Consultando datos…");
    assert.ok(!step.text.includes("somethingElse"));
  });

  it("recorta tickers largos que vienen del modelo", () => {
    const step = describeMarketDataStep({
      type: "dynamic-tool",
      toolName: "getKeyMetrics",
      toolCallId: "call-9",
      state: "input-available",
      input: { ticker: "X".repeat(200) },
    });
    // 12 caracteres + "…" del recorte + "…" de la frase en curso.
    assert.equal(step.text, `Consultando métricas de ${"X".repeat(12)}……`);
  });
});

describe("describeMarketDataTask", () => {
  it("sin llamadas todavía", () => {
    assert.equal(describeMarketDataTask([]), "Analizando la pregunta…");
  });

  it("une los tickers sin repetir, en orden de llegada", () => {
    const part = (id: string, symbol: string): MarketDataToolPart => ({
      type: "tool-getQuote",
      toolCallId: id,
      state: "input-available",
      input: { ticker: ticker(symbol) },
    });
    assert.equal(describeMarketDataTask([part("1", "AAPL")]), "Consultando datos de AAPL…");
    assert.equal(
      describeMarketDataTask([part("1", "AAPL"), part("2", "MSFT"), part("3", "AAPL")]),
      "Consultando datos de AAPL y MSFT…",
    );
    assert.equal(
      describeMarketDataTask([part("1", "AAPL"), part("2", "MSFT"), part("3", "NVDA")]),
      "Consultando datos de AAPL, MSFT y NVDA…",
    );
  });
});
