import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  growthStateSchema,
  historyWindowStart,
  metricGrowthSchema,
  metricStateSchema,
  REPORTED_METRIC_IDS,
} from "@/lib/filings/schemas";

const SOURCE = {
  taxonomy: "us-gaap",
  tag: "RevenueFromContractWithCustomerExcludingAssessedTax",
  accn: "0000002488-26-000191",
  form: "10-Q",
  filed: "2026-11-04",
  start: "2026-06-28",
  end: "2026-09-26",
  val: 13_377_000_000,
};

const REPORTED = {
  status: "value",
  value: 13_377_000_000,
  unit: "USD",
  origin: "reported",
  sources: [SOURCE],
  formula: null,
};

const DERIVED = {
  status: "value",
  value: 10_270_000_000,
  unit: "USD",
  origin: "derived",
  sources: [
    { ...SOURCE, start: "2024-12-29", end: "2025-12-27", val: 34_639_000_000 },
    { ...SOURCE, start: "2024-12-29", end: "2025-09-27", val: 24_369_000_000 },
  ],
  formula: "FY - 9M",
};

function operand(periodKey: string, value: number) {
  return { periodKey, value, origin: "reported", facts: [{ ...SOURCE, val: value }], formula: null };
}

const GROWTH = {
  status: "value",
  value: 44.68,
  unit: "percent",
  formula: "(actual - anterior) / anterior",
  operands: {
    current: operand("FY2026-Q3", 13_377_000_000),
    previous: operand("FY2025-Q3", 9_246_000_000),
  },
};

describe("historyWindowStart", () => {
  const cases: [string, string][] = [
    ["2026-12-09T15:00:00.000Z", "2022-01-01"],
    ["2026-12-31T23:59:59.000Z", "2022-01-01"],
    ["2027-01-01T00:00:00.000Z", "2023-01-01"],
    ["2027-03-01T12:00:00.000Z", "2023-01-01"],
  ];
  for (const [now, expected] of cases) {
    it(`${now} → ${expected}`, () => {
      assert.equal(historyWindowStart(new Date(now)), expected);
    });
  }
});

describe("metricStateSchema: tres estados por dato", () => {
  it("acepta un valor reportado, uno derivado, no disponible y no aplica", () => {
    for (const state of [
      REPORTED,
      DERIVED,
      { status: "unavailable", reason: "NOT_REPORTED" },
      { status: "unavailable", reason: "NOT_DERIVABLE" },
      { status: "not_applicable" },
    ]) {
      assert.ok(metricStateSchema.safeParse(state).success, JSON.stringify(state));
    }
  });

  it("un faltante nunca es null ni cero dentro de un valor", () => {
    assert.equal(metricStateSchema.safeParse({ ...REPORTED, value: null }).success, false);
    assert.equal(metricStateSchema.safeParse({ status: "value" }).success, false);
    assert.equal(
      metricStateSchema.safeParse({ status: "unavailable", reason: "NOT_REPORTED", value: 0 }).success,
      false,
    );
    assert.equal(metricStateSchema.safeParse({ status: "not_applicable", value: 0 }).success, false);
  });

  it("no disponible exige un motivo del conjunto cerrado", () => {
    assert.equal(metricStateSchema.safeParse({ status: "unavailable" }).success, false);
    assert.equal(
      metricStateSchema.safeParse({ status: "unavailable", reason: "OUTSIDE_WINDOW" }).success,
      false,
    );
  });

  it("rechaza números no finitos y campos extra", () => {
    assert.equal(metricStateSchema.safeParse({ ...REPORTED, value: Number.NaN }).success, false);
    assert.equal(metricStateSchema.safeParse({ ...REPORTED, value: Infinity }).success, false);
    assert.equal(metricStateSchema.safeParse({ ...REPORTED, label: "Ingresos" }).success, false);
  });

  it("la procedencia es coherente con el origen", () => {
    // Un reportado sale de un solo fact y no tiene fórmula.
    assert.equal(metricStateSchema.safeParse({ ...REPORTED, formula: "FY - 9M" }).success, false);
    assert.equal(metricStateSchema.safeParse({ ...REPORTED, sources: [SOURCE, SOURCE] }).success, false);
    // Un derivado siempre lleva su fórmula.
    assert.equal(metricStateSchema.safeParse({ ...DERIVED, formula: null }).success, false);
    // Y siempre hay al menos un fact.
    assert.equal(metricStateSchema.safeParse({ ...DERIVED, sources: [] }).success, false);
  });
});

describe("growthStateSchema y metricGrowthSchema", () => {
  it("acepta un crecimiento con sus dos operandos", () => {
    assert.ok(growthStateSchema.safeParse(GROWTH).success);
  });

  it("el crecimiento va siempre en porcentaje", () => {
    assert.equal(growthStateSchema.safeParse({ ...GROWTH, unit: "USD" }).success, false);
  });

  it("no calculable exige un motivo del conjunto cerrado y nunca trae valor", () => {
    for (const reason of ["MISSING_OPERAND", "NON_POSITIVE_BASE", "TAG_MISMATCH"]) {
      assert.ok(growthStateSchema.safeParse({ status: "unavailable", reason }).success, reason);
    }
    assert.equal(growthStateSchema.safeParse({ status: "unavailable", reason: "NOT_REPORTED" }).success, false);
    assert.equal(
      growthStateSchema.safeParse({ status: "unavailable", reason: "MISSING_OPERAND", value: 0 }).success,
      false,
    );
    assert.ok(growthStateSchema.safeParse({ status: "not_applicable" }).success);
  });

  it("qoq es opcional (los años solo tienen yoy) y no hay otras medidas", () => {
    assert.ok(metricGrowthSchema.safeParse({ yoy: GROWTH }).success);
    assert.ok(metricGrowthSchema.safeParse({ yoy: GROWTH, qoq: GROWTH }).success);
    assert.equal(metricGrowthSchema.safeParse({ qoq: GROWTH }).success, false);
    assert.equal(metricGrowthSchema.safeParse({ yoy: GROWTH, cagr: GROWTH }).success, false);
  });
});

describe("REPORTED_METRIC_IDS", () => {
  it("son todas las métricas menos los márgenes y el free cash flow, que se calculan", () => {
    assert.equal(REPORTED_METRIC_IDS.length, 11);
    assert.ok(!REPORTED_METRIC_IDS.some((metric) => metric.endsWith("Margin")));
    assert.equal(new Set<string>(REPORTED_METRIC_IDS).has("freeCashFlow"), false);
    assert.ok(REPORTED_METRIC_IDS.includes("capitalExpenditures"));
  });
});
