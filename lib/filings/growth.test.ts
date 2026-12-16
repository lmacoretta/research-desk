import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCompanyFacts } from "@/lib/filings/company-facts";
import { buildCompanyContext, resolveAllPeriods, type PeriodValues } from "@/lib/filings/derive";
import { computeGrowth, growthBases } from "@/lib/filings/growth";
import {
  AMOUNT_METRIC_IDS,
  growthStateSchema,
  type GrowthState,
  type GrowthValue,
  type MetricGrowth,
  type MetricState,
} from "@/lib/filings/schemas";
import { classifyCompany } from "@/lib/filings/templates";
import { FIXTURE_WINDOW_START, loadFixtureBody, type FixtureTicker } from "@/lib/filings/test-fixtures";

function periodsOf(ticker: FixtureTicker): Map<string, PeriodValues> {
  const facts = parseCompanyFacts(loadFixtureBody(ticker));
  assert.ok(facts);
  const context = buildCompanyContext(facts, classifyCompany(facts, FIXTURE_WINDOW_START));
  assert.ok(context);
  return new Map(resolveAllPeriods(context).map((period) => [period.slot.periodKey, period]));
}

const periods = { AMD: periodsOf("AMD"), SOFI: periodsOf("SOFI"), ELF: periodsOf("ELF") };

function growthOf(ticker: FixtureTicker, periodKey: string) {
  const period = periods[ticker].get(periodKey);
  assert.ok(period, `${ticker} ${periodKey}`);
  return computeGrowth(period, periods[ticker]);
}

function metricGrowth(ticker: FixtureTicker, periodKey: string, metric: (typeof AMOUNT_METRIC_IDS)[number]): MetricGrowth {
  const growth = growthOf(ticker, periodKey)[metric];
  assert.ok(growth, `${ticker} ${periodKey} ${metric}`);
  return growth;
}

function expectGrowthValue(state: GrowthState | undefined): GrowthValue {
  assert.ok(state);
  assert.equal(state.status, "value", JSON.stringify(state));
  if (state.status !== "value") throw new Error("unreachable");
  return state;
}

describe("growthBases", () => {
  it("yoy: mismo período del año anterior; qoq: trimestre anterior", () => {
    assert.deepEqual(growthBases({ fiscalYear: 2026, fiscalPeriod: "Q3" }), { yoy: "FY2025-Q3", qoq: "FY2026-Q2" });
    assert.deepEqual(growthBases({ fiscalYear: 2026, fiscalPeriod: "Q1" }), { yoy: "FY2025-Q1", qoq: "FY2025-Q4" });
    assert.deepEqual(growthBases({ fiscalYear: 2025, fiscalPeriod: "FY" }), { yoy: "FY2024", qoq: null });
  });
});

describe("ingresos de AMD", () => {
  it("FY2026-Q3: yoy 44,68 % contra FY2025-Q3 y qoq 15,96 % contra FY2026-Q2", () => {
    const growth = metricGrowth("AMD", "FY2026-Q3", "revenue");

    const yoy = expectGrowthValue(growth.yoy);
    assert.equal(yoy.value, 44.68);
    assert.equal(yoy.unit, "percent");
    assert.equal(yoy.formula, "(actual - anterior) / anterior");
    assert.equal(yoy.operands.current.periodKey, "FY2026-Q3");
    assert.equal(yoy.operands.current.value, 13_377_000_000);
    assert.equal(yoy.operands.previous.periodKey, "FY2025-Q3");
    assert.equal(yoy.operands.previous.value, 9_246_000_000);
    assert.equal(yoy.operands.previous.facts[0].accn, "0000002488-26-000191");

    const qoq = expectGrowthValue(growth.qoq);
    assert.equal(qoq.value, 15.96);
    assert.equal(qoq.operands.previous.periodKey, "FY2026-Q2");
    assert.equal(qoq.operands.previous.value, 11_536_000_000);
  });

  it("FY2026-Q1: qoq contra el Q4 2025 derivado, con la fórmula del Q4 en el operando", () => {
    const qoq = expectGrowthValue(metricGrowth("AMD", "FY2026-Q1", "revenue").qoq);
    assert.equal(qoq.value, -0.17); // (10.253 − 10.270) / 10.270
    const previous = qoq.operands.previous;
    assert.equal(previous.periodKey, "FY2025-Q4");
    assert.equal(previous.value, 10_270_000_000);
    assert.equal(previous.origin, "derived");
    assert.equal(previous.formula, "FY - 9M");
    assert.deepEqual(previous.facts.map((f) => f.val), [34_639_000_000, 24_369_000_000]);
  });

  it("FY2022-Q1: la base interanual es el FY2021-Q1, anterior a la ventana", () => {
    const yoy = expectGrowthValue(metricGrowth("AMD", "FY2022-Q1", "revenue").yoy);
    assert.equal(yoy.operands.previous.periodKey, "FY2021-Q1");
    assert.ok(yoy.operands.previous.facts[0].end < "2022-01-01");
  });

  it("un año completo solo tiene yoy", () => {
    const growth = metricGrowth("AMD", "FY2025", "revenue");
    assert.equal(growth.yoy.status, "value");
    assert.equal("qoq" in growth, false);
  });
});

describe("crecimiento no calculable", () => {
  it("ganancia neta ELF FY2027-Q1: qoq NON_POSITIVE_BASE (pérdida de 49,4 M en el FY2026-Q4)", () => {
    const base = periods.ELF.get("FY2026-Q4")?.values.netIncome;
    assert.equal(base?.status === "value" && base.value, -49_365_000);
    assert.deepEqual(metricGrowth("ELF", "FY2027-Q1", "netIncome").qoq, {
      status: "unavailable",
      reason: "NON_POSITIVE_BASE",
    });
  });

  it("ganancia neta SOFI FY2024-Q3: yoy NON_POSITIVE_BASE (pérdida en el Q3 2023)", () => {
    assert.deepEqual(metricGrowth("SOFI", "FY2024-Q3", "netIncome").yoy, {
      status: "unavailable",
      reason: "NON_POSITIVE_BASE",
    });
  });

  it("un período sin base: MISSING_OPERAND, nunca 0", () => {
    // El primer trimestre de los fixtures de AMD no tiene el del año anterior.
    const first = [...periods.AMD.values()].find((period) => period.slot.fiscalPeriod === "Q1");
    assert.ok(first);
    assert.equal(periods.AMD.has(growthBases(first.slot).yoy), false);
    assert.deepEqual(computeGrowth(first, periods.AMD).revenue?.yoy, {
      status: "unavailable",
      reason: "MISSING_OPERAND",
    });
  });

  it("si el valor actual no está disponible, el crecimiento tampoco", () => {
    const unavailable: MetricState = { status: "unavailable", reason: "NOT_REPORTED" };
    const current = periods.AMD.get("FY2026-Q3");
    assert.ok(current);
    const growth = computeGrowth({ ...current, values: { ...current.values, revenue: unavailable } }, periods.AMD);
    assert.deepEqual(growth.revenue?.yoy, { status: "unavailable", reason: "MISSING_OPERAND" });
  });

  it("los dos valores con etiquetas distintas: TAG_MISMATCH", () => {
    const current = periods.AMD.get("FY2026-Q3");
    const previous = periods.AMD.get("FY2025-Q3");
    assert.ok(current && previous && previous.values.revenue.status === "value");
    const relabeled: MetricState = {
      ...previous.values.revenue,
      sources: previous.values.revenue.sources.map((source) => ({ ...source, tag: "Revenues" })),
    };
    const altered = new Map(periods.AMD);
    altered.set("FY2025-Q3", { ...previous, values: { ...previous.values, revenue: relabeled } });
    assert.deepEqual(computeGrowth(current, altered).revenue?.yoy, {
      status: "unavailable",
      reason: "TAG_MISMATCH",
    });
  });
});

describe("qué métricas tienen crecimiento", () => {
  it("solo las de monto: EPS, acciones y márgenes no tienen el campo", () => {
    const growth = growthOf("AMD", "FY2026-Q3");
    assert.deepEqual(Object.keys(growth).sort(), [...AMOUNT_METRIC_IDS].sort());
    for (const metric of ["epsBasic", "epsDiluted", "sharesOutstanding", "weightedSharesDiluted", "grossMargin"]) {
      assert.equal(metric in growth, false, metric);
    }
  });

  it("ganancia bruta de SOFI: crecimiento not_applicable", () => {
    assert.deepEqual(metricGrowth("SOFI", "FY2026-Q3", "grossProfit"), {
      yoy: { status: "not_applicable" },
      qoq: { status: "not_applicable" },
    });
  });

  it("todos los crecimientos de los fixtures validan contra el esquema", () => {
    for (const [ticker, byKey] of Object.entries(periods)) {
      for (const period of byKey.values()) {
        for (const [metric, growth] of Object.entries(computeGrowth(period, byKey))) {
          for (const state of [growth.yoy, growth.qoq]) {
            if (state === undefined) continue;
            assert.ok(growthStateSchema.safeParse(state).success, `${ticker} ${period.slot.periodKey} ${metric}`);
          }
        }
      }
    }
  });
});

describe("free cash flow (Decisión 17.a)", () => {
  it("AMD FY2026-Q3: yoy −70,86 % contra 1.901 M y qoq −64,44 % contra 1.558 M", () => {
    const growth = metricGrowth("AMD", "FY2026-Q3", "freeCashFlow");

    const yoy = expectGrowthValue(growth.yoy);
    assert.equal(yoy.value, -70.86);
    assert.equal(yoy.operands.current.value, 554_000_000);
    assert.equal(yoy.operands.previous.periodKey, "FY2025-Q3");
    assert.equal(yoy.operands.previous.value, 1_901_000_000);
    assert.equal(yoy.operands.previous.formula, "operatingCashFlow - capitalExpenditures");

    const qoq = expectGrowthValue(growth.qoq);
    assert.equal(qoq.value, -64.44);
    assert.equal(qoq.operands.previous.periodKey, "FY2026-Q2");
    assert.equal(qoq.operands.previous.value, 1_558_000_000);
  });

  it("SOFI: crecimiento del free cash flow not_applicable", () => {
    assert.deepEqual(metricGrowth("SOFI", "FY2026-Q3", "freeCashFlow"), {
      yoy: { status: "not_applicable" },
      qoq: { status: "not_applicable" },
    });
  });

  it("el capex también tiene crecimiento: AMD FY2026-Q3 qoq contra 808 M", () => {
    const qoq = expectGrowthValue(metricGrowth("AMD", "FY2026-Q3", "capitalExpenditures").qoq);
    assert.equal(qoq.operands.previous.value, 808_000_000);
    assert.equal(qoq.value, -19.8); // (648 − 808) / 808 = −19,80 %
  });
});
