import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";

import {
  EVAL_CASES,
  type FixtureRef,
} from "@/evals/market-data/cases";

/*
 * Los valores esperados de los casos se recalculan desde el JSON crudo de los
 * fixtures, sin pasar por las herramientas: si alguien regenera los fixtures
 * o se equivoca al copiar un número, falla este test y no la eval (que cuesta
 * créditos y le echaría la culpa al modelo).
 */

const FIXTURES_DIR = path.join(process.cwd(), "evals", "fixtures", "finnhub");

const quoteSchema = z.object({ c: z.number(), pc: z.number() });
const candleSchema = z.object({ t: z.array(z.number()), c: z.array(z.number()) });
const metricSchema = z.object({
  metric: z.record(z.string(), z.number()),
});

async function readFixture<T>(endpoint: string, ticker: string, schema: z.ZodType<T>): Promise<T> {
  const text = await readFile(path.join(FIXTURES_DIR, endpoint, `${ticker}.json`), "utf8");
  return schema.parse(JSON.parse(text));
}

async function closeOn(ticker: string, date: string): Promise<number> {
  const candles = await readFixture("candle", ticker, candleSchema);
  const index = candles.t.findIndex(
    (timestamp) => new Date(timestamp * 1000).toISOString().slice(0, 10) === date,
  );
  assert.notEqual(index, -1, `no candle for ${ticker} on ${date}`);
  return candles.c[index];
}

async function fixtureValue(ticker: string, ref: FixtureRef): Promise<number> {
  switch (ref.kind) {
    case "quote":
      return (await readFixture("quote", ticker, quoteSchema))[ref.field];
    case "close":
      return closeOn(ticker, ref.date);
    case "percentChange": {
      const from = await closeOn(ticker, ref.fromDate);
      const to = await closeOn(ticker, ref.toDate);
      return ((to - from) / from) * 100;
    }
    case "metric": {
      const value = (await readFixture("metric", ticker, metricSchema)).metric[ref.field];
      assert.equal(typeof value, "number", `${ticker} has no ${ref.field} in the fixture`);
      return value;
    }
  }
}

const round2 = (value: number) => Math.round(value * 100) / 100;

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

describe("EVAL_CASES", () => {
  it("has 10 cases with unique ids", () => {
    assert.equal(EVAL_CASES.length, 10);
    const ids = EVAL_CASES.map((evalCase) => evalCase.id);
    assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.join(", ")}`);
  });

  it("declares at least one expected tool call per case and a tolerance > 0 per number", () => {
    for (const evalCase of EVAL_CASES) {
      assert.ok(evalCase.expect.toolsCalled.length > 0, evalCase.id);
      for (const call of evalCase.expect.toolsCalled) {
        assert.ok(call.tools.length > 0, evalCase.id);
      }
      for (const number of evalCase.expect.numbers) {
        assert.ok(number.tolerance > 0, `${evalCase.id}: ${number.label}`);
      }
    }
  });

  it("covers an unknown ticker and a question that needs two tools", () => {
    assert.ok(
      EVAL_CASES.some((evalCase) => evalCase.expect.toolErrors?.some((error) => error.code === "NOT_FOUND")),
    );
    assert.ok(
      EVAL_CASES.some((evalCase) => {
        const tools = new Set(evalCase.expect.toolsCalled.flatMap((call) => call.tools));
        return evalCase.expect.toolsCalled.length >= 2 && tools.size >= 2;
      }),
    );
  });

  for (const evalCase of EVAL_CASES) {
    for (const number of evalCase.expect.numbers) {
      it(`${evalCase.id}: "${number.label}" matches the fixture`, async () => {
        const actual = await fixtureValue(number.ticker, number.from);
        assert.equal(round2(actual), number.value);
      });
    }
  }

  it("yesterday-close: the quote's previous close equals the 2025-01-30 candle, so either tool answers it", async () => {
    const yesterday = EVAL_CASES.find((evalCase) => evalCase.id === "yesterday-close");
    assert.ok(yesterday);
    assert.deepEqual(
      [...yesterday.expect.toolsCalled[0].tools].sort(),
      ["getHistoricalPrices", "getQuote"],
    );
    const quote = await readFixture("quote", "NVDA", quoteSchema);
    assert.equal(quote.pc, await closeOn("NVDA", "2025-01-30"));
    assert.equal(quote.pc, yesterday.expect.numbers[0].value);
  });

  it("unknown-ticker: there is no fixture for ZZZZ", async () => {
    for (const endpoint of ["quote", "candle", "metric"]) {
      assert.equal(await exists(path.join(FIXTURES_DIR, endpoint, "ZZZZ.json")), false);
    }
  });

  it("missing-metric: MSFT has no revenue growth in the fixture", async () => {
    const { metric } = await readFixture("metric", "MSFT", metricSchema);
    assert.equal("revenueGrowthTTMYoy" in metric, false);
  });
});
