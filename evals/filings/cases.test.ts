import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";

import {
  FILINGS_EVAL_CASES,
  FILINGS_EVAL_REFERENCE_DATE,
  type FixtureExpr,
} from "@/evals/filings/cases";
import { DEFAULT_SEC_FIXTURES_DIR } from "@/lib/filings/source/fixtures";
import {
  FIXTURE_REFERENCE_DATE,
  loadFixtureBody,
  type FixtureTicker,
} from "@/lib/filings/test-fixtures";

/*
 * Tarea 8.1: los valores esperados de los casos de Filings se recalculan
 * desde el JSON crudo de companyfacts, sin pasar por la normalización. Si
 * alguien regenera los fixtures o se equivoca al copiar un número, falla
 * este test y no la eval (que cuesta créditos y le echaría la culpa al
 * modelo). Que la cuenta sea independiente de `normalize.ts` es a propósito:
 * si los dos se equivocan igual, no hay nada que lo note.
 */

const FILING_FORMS = new Set(["10-K", "10-Q", "10-K/A", "10-Q/A"]);

const factSchema = z.looseObject({
  start: z.string().optional(),
  end: z.string(),
  val: z.number(),
  form: z.string(),
  filed: z.string(),
});
const companyFactsSchema = z.looseObject({
  facts: z.looseObject({
    "us-gaap": z.record(z.string(), z.looseObject({ units: z.record(z.string(), z.array(factSchema)) })),
  }),
});

function usGaap(ticker: FixtureTicker) {
  return companyFactsSchema.parse(loadFixtureBody(ticker)).facts["us-gaap"];
}

/** El fact en USD de un 10-K/10-Q con ese `start`/`end`; el presentado más tarde si hay varios. */
function factValue(ticker: FixtureTicker, tag: string, start: string, end: string): number {
  const facts = (usGaap(ticker)[tag]?.units.USD ?? []).filter(
    (item) => item.start === start && item.end === end && FILING_FORMS.has(item.form),
  );
  assert.ok(facts.length > 0, `${ticker} has no ${tag} for ${start}..${end} in the fixture`);
  return facts.reduce((latest, item) => (item.filed > latest.filed ? item : latest)).val;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

function evaluate(ticker: FixtureTicker, expr: FixtureExpr): number {
  switch (expr.kind) {
    case "fact":
      return factValue(ticker, expr.tag, expr.start, expr.end);
    case "sub":
      return evaluate(ticker, expr.minuend) - evaluate(ticker, expr.subtrahend);
    case "margin":
      return round2((evaluate(ticker, expr.numerator) / evaluate(ticker, expr.denominator)) * 100);
    case "growth": {
      const previous = evaluate(ticker, expr.previous);
      return round2(((evaluate(ticker, expr.current) - previous) / previous) * 100);
    }
  }
}

function asFixtureTicker(ticker: string): FixtureTicker {
  assert.ok(ticker === "AMD" || ticker === "SOFI" || ticker === "ELF", `no fixture for ${ticker}`);
  return ticker;
}

function caseById(id: string) {
  const found = FILINGS_EVAL_CASES.find((evalCase) => evalCase.id === id);
  assert.ok(found, `missing case ${id}`);
  return found;
}

// Cada trampa del spec (requisito "Casos de evaluación de Filings") con los casos que la cubren.
const TRAPS: Readonly<Record<string, readonly string[]>> = {
  "ingresos de un banco": ["sofi-revenue"],
  "Q4 derivado": ["amd-q4-derived"],
  "Q4 reportado": ["elf-q4-reported"],
  "EPS no derivable": ["amd-q4-eps"],
  "trimestre de un año fiscal no calendario": ["elf-fiscal-quarter"],
  "trimestre de flujo de caja derivado": ["elf-quarterly-cash-flow"],
  "márgenes derivados": ["amd-margins"],
  "métrica que no aplica a un banco": ["sofi-gross-margin"],
  '"ingreso neto"': ["sofi-net-income-term"],
  "métricas ajustadas o por segmento": ["non-gaap-segment"],
  "free cash flow con operandos derivados": ["amd-free-cash-flow"],
  "ticker inexistente": ["unknown-ticker"],
  "crecimiento interanual": ["amd-revenue-yoy"],
};

describe("FILINGS_EVAL_CASES", () => {
  it("has 14 cases with unique ids, each naming its trap", () => {
    assert.equal(FILINGS_EVAL_CASES.length, 14);
    const ids = FILINGS_EVAL_CASES.map((evalCase) => evalCase.id);
    assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.join(", ")}`);
    for (const evalCase of FILINGS_EVAL_CASES) assert.ok(evalCase.trap.length > 0, evalCase.id);
  });

  it("uses the fixtures' reference date", () => {
    assert.equal(FILINGS_EVAL_REFERENCE_DATE.getTime(), FIXTURE_REFERENCE_DATE.getTime());
  });

  it("covers every known trap of the data", () => {
    for (const [trap, ids] of Object.entries(TRAPS)) {
      for (const id of ids) assert.ok(caseById(id), `${trap}: ${id}`);
    }
  });

  it("marks exactly the fabricated-data cases (3 of 3 runs)", () => {
    const fabricated = FILINGS_EVAL_CASES.filter((evalCase) => evalCase.fabricated).map((evalCase) => evalCase.id);
    assert.deepEqual(fabricated.sort(), ["amd-q4-eps", "non-gaap-segment", "sofi-gross-margin", "unknown-ticker"]);
  });

  it("gives every case something to check besides the summary", () => {
    for (const { id, expect } of FILINGS_EVAL_CASES) {
      assert.ok(expect.numbers.length + expect.unavailable.length > 0, id);
      for (const number of expect.numbers) assert.ok(number.tolerance > 0, `${id}: ${number.metric}`);
    }
  });

  for (const evalCase of FILINGS_EVAL_CASES) {
    for (const number of evalCase.expect.numbers) {
      it(`${evalCase.id}: ${number.metric} ${number.periodKey} ${number.measure} matches the fixture`, () => {
        assert.equal(evaluate(asFixtureTicker(number.ticker), number.from), number.value);
      });
    }
    for (const forbidden of evalCase.expect.forbidden.values) {
      it(`${evalCase.id}: the decoy ${forbidden.value} is still in the fixture`, () => {
        assert.equal(evaluate(asFixtureTicker(forbidden.ticker), forbidden.from), forbidden.value);
      });
    }
  }

  it("amd-revenue-yoy: the base is the Q3 2025 revenue (9.246 M)", () => {
    const base = factValue("AMD", "RevenueFromContractWithCustomerExcludingAssessedTax", "2025-06-29", "2025-09-27");
    assert.equal(base, 9_246_000_000);
  });

  it("amd-q4-eps: AMD has no 3-month diluted EPS for the Q4 2025, only the year and the 9 months", () => {
    const facts = usGaap("AMD").EarningsPerShareDiluted?.units["USD/shares"] ?? [];
    const endingAtYearEnd = facts.filter((item) => item.end === "2025-12-27").map((item) => item.start);
    assert.deepEqual([...new Set(endingAtYearEnd)], ["2024-12-29"]);
  });

  it("sofi-gross-margin: SOFI has no GrossProfit facts", () => {
    assert.equal(usGaap("SOFI").GrossProfit, undefined);
  });

  it("unknown-ticker: ZZZZ is not in the ticker map fixture", () => {
    const text = readFileSync(path.join(DEFAULT_SEC_FIXTURES_DIR, "company_tickers.json"), "utf8");
    const tickers = Object.values(z.record(z.string(), z.object({ ticker: z.string() }).loose()).parse(JSON.parse(text)));
    assert.equal(tickers.some((entry) => entry.ticker === "ZZZZ"), false);
  });
});
