import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCompanyFacts } from "@/lib/filings/company-facts";
import {
  buildCompanyContext,
  resolveMargin,
  resolvePeriodValues,
  roundTo2,
  type CompanyContext,
} from "@/lib/filings/derive";
import { metricStateSchema, type MetricId, type MetricState, type MetricValue } from "@/lib/filings/schemas";
import { classifyCompany } from "@/lib/filings/templates";
import { FIXTURE_WINDOW_START, loadFixtureBody, type FixtureTicker } from "@/lib/filings/test-fixtures";

function contextOf(ticker: FixtureTicker): CompanyContext {
  const facts = parseCompanyFacts(loadFixtureBody(ticker));
  assert.ok(facts);
  const context = buildCompanyContext(facts, classifyCompany(facts, FIXTURE_WINDOW_START));
  assert.ok(context);
  return context;
}

const contexts = {
  AMD: contextOf("AMD"),
  SOFI: contextOf("SOFI"),
  ELF: contextOf("ELF"),
};

function valuesOf(ticker: FixtureTicker, periodKey: string): Record<MetricId, MetricState> {
  const context = contexts[ticker];
  const slot = context.slots.find((candidate) => candidate.periodKey === periodKey);
  assert.ok(slot, `${ticker} ${periodKey} should exist`);
  return resolvePeriodValues(context, slot);
}

function expectValue(state: MetricState): MetricValue {
  assert.equal(state.status, "value", JSON.stringify(state));
  if (state.status !== "value") throw new Error("unreachable");
  return state;
}

describe("Q4 de los flujos del estado de resultados", () => {
  it("ingresos AMD FY2025-Q4 = 34.639 M − 24.369 M = 10.270 M, derivado, con los dos facts", () => {
    const revenue = expectValue(valuesOf("AMD", "FY2025-Q4").revenue);
    assert.equal(revenue.value, 10_270_000_000);
    assert.equal(revenue.origin, "derived");
    assert.equal(revenue.formula, "FY - 9M");
    assert.equal(revenue.unit, "USD");
    assert.deepEqual(
      revenue.sources.map((s) => [s.tag, s.start, s.end, s.val, s.form, s.accn]),
      [
        [
          "RevenueFromContractWithCustomerExcludingAssessedTax",
          "2024-12-29",
          "2025-12-27",
          34_639_000_000,
          "10-K",
          "0000002488-26-000018",
        ],
        // El 9M es la copia más reciente: el comparativo del 10-Q de 2026.
        [
          "RevenueFromContractWithCustomerExcludingAssessedTax",
          "2024-12-29",
          "2025-09-27",
          24_369_000_000,
          "10-Q",
          "0000002488-26-000191",
        ],
      ],
    );
  });

  it("ingresos ELF FY2026-Q4 = 449.292.000 reportado por el 10-K: no se deriva", () => {
    const revenue = expectValue(valuesOf("ELF", "FY2026-Q4").revenue);
    assert.equal(revenue.value, 449_292_000);
    assert.equal(revenue.origin, "reported");
    assert.equal(revenue.formula, null);
    assert.equal(revenue.sources[0].form, "10-K");
  });

  it("resultado operativo ELF FY2026-Q4: el 10-K no trae el trimestre y se deriva", () => {
    const operatingIncome = expectValue(valuesOf("ELF", "FY2026-Q4").operatingIncome);
    assert.equal(operatingIncome.value, 73_632_000 - 123_965_000);
    assert.equal(operatingIncome.origin, "derived");
  });

  it("los dos operandos tienen que salir de la misma etiqueta", () => {
    const facts = parseCompanyFacts({
      cik: 9,
      entityName: "Synthetic",
      facts: {
        "us-gaap": {
          RevenueFromContractWithCustomerExcludingAssessedTax: {
            units: { USD: [{ start: "2025-01-01", end: "2025-09-30", val: 75, accn: "a", form: "10-Q", filed: "2025-11-01" }] },
          },
          Revenues: {
            units: { USD: [{ start: "2025-01-01", end: "2025-12-31", val: 100, accn: "b", form: "10-K", filed: "2026-02-01" }] },
          },
        },
      },
    });
    assert.ok(facts);
    const context = buildCompanyContext(facts, classifyCompany(facts, FIXTURE_WINDOW_START));
    assert.ok(context);
    const q4 = context.slots.find((slot) => slot.periodKey === "FY2025-Q4");
    assert.ok(q4);
    assert.deepEqual(resolvePeriodValues(context, q4).revenue, {
      status: "unavailable",
      reason: "NOT_DERIVABLE",
    });
  });
});

describe("flujo de caja operativo trimestral", () => {
  it("ELF FY2027-Q1 = el 3M reportado", () => {
    const cashFlow = expectValue(valuesOf("ELF", "FY2027-Q1").operatingCashFlow);
    assert.equal(cashFlow.value, 111_665_000);
    assert.equal(cashFlow.origin, "reported");
  });

  it("ELF FY2027-Q2 = 6M − 3M = 126.310.000 − 111.665.000", () => {
    const cashFlow = expectValue(valuesOf("ELF", "FY2027-Q2").operatingCashFlow);
    assert.equal(cashFlow.value, 14_645_000);
    assert.equal(cashFlow.origin, "derived");
    assert.equal(cashFlow.formula, "6M - 3M");
    assert.deepEqual(
      cashFlow.sources.map((s) => [s.start, s.end, s.val]),
      [
        ["2026-04-01", "2026-09-30", 126_310_000],
        ["2026-04-01", "2026-06-30", 111_665_000],
      ],
    );
  });

  it("AMD FY2026-Q3 = 9M − 6M y FY2025-Q4 = FY − 9M", () => {
    assert.equal(expectValue(valuesOf("AMD", "FY2026-Q3").operatingCashFlow).formula, "9M - 6M");
    assert.equal(expectValue(valuesOf("AMD", "FY2025-Q4").operatingCashFlow).formula, "FY - 9M");
  });

  it("los ingresos de un Q2 sin 3M no se derivan: solo el flujo de caja se resta en Q2 y Q3", () => {
    const facts = parseCompanyFacts({
      cik: 9,
      entityName: "Synthetic",
      facts: {
        "us-gaap": {
          RevenueFromContractWithCustomerExcludingAssessedTax: {
            units: {
              USD: [
                { start: "2025-01-01", end: "2025-12-31", val: 400, accn: "k", form: "10-K", filed: "2026-02-01" },
                { start: "2026-01-01", end: "2026-03-31", val: 100, accn: "q1", form: "10-Q", filed: "2026-05-01" },
                { start: "2026-01-01", end: "2026-06-30", val: 210, accn: "q2", form: "10-Q", filed: "2026-08-01" },
              ],
            },
          },
        },
      },
    });
    assert.ok(facts);
    const context = buildCompanyContext(facts, classifyCompany(facts, FIXTURE_WINDOW_START));
    assert.ok(context);
    const q2 = context.slots.find((slot) => slot.periodKey === "FY2026-Q2");
    assert.ok(q2, "el trimestre existe por los acumulados");
    assert.deepEqual(resolvePeriodValues(context, q2).revenue, { status: "unavailable", reason: "NOT_REPORTED" });
  });
});

describe("derivaciones prohibidas", () => {
  it("EPS y acciones promedio de AMD FY2025-Q4: no disponibles, motivo NOT_DERIVABLE", () => {
    const values = valuesOf("AMD", "FY2025-Q4");
    for (const metric of ["epsBasic", "epsDiluted", "weightedSharesBasic", "weightedSharesDiluted"] as const) {
      assert.deepEqual(values[metric], { status: "unavailable", reason: "NOT_DERIVABLE" }, metric);
    }
  });

  it("EPS de AMD FY2026-Q3 sí está reportado", () => {
    assert.equal(expectValue(valuesOf("AMD", "FY2026-Q3").epsDiluted).value, 1.46);
  });

  it("ELF reporta el EPS del Q4 (−0,82), pero no las acciones promedio", () => {
    const values = valuesOf("ELF", "FY2026-Q4");
    assert.equal(expectValue(values.epsDiluted).value, -0.82);
    assert.deepEqual(values.weightedSharesDiluted, { status: "unavailable", reason: "NOT_DERIVABLE" });
  });
});

describe("acciones en circulación", () => {
  it("se toman del balance a la fecha de cierre, no de la carátula", () => {
    const shares = expectValue(valuesOf("AMD", "FY2026-Q3").sharesOutstanding);
    assert.equal(shares.value, 1_640_000_000);
    assert.equal(shares.sources[0].tag, "CommonStockSharesOutstanding");
    assert.equal(shares.sources[0].end, "2026-09-26");
  });

  it("si falta el balance, usan la carátula del documento del período (dei)", () => {
    const facts = parseCompanyFacts({
      cik: 9,
      entityName: "Synthetic",
      facts: {
        "us-gaap": {
          RevenueFromContractWithCustomerExcludingAssessedTax: {
            units: { USD: [{ start: "2025-01-01", end: "2025-12-31", val: 400, accn: "k", form: "10-K", filed: "2026-02-20" }] },
          },
        },
        dei: {
          EntityCommonStockSharesOutstanding: {
            units: {
              shares: [
                { end: "2026-02-10", val: 1_000, accn: "k", form: "10-K", filed: "2026-02-20" },
                { end: "2026-08-01", val: 2_000, accn: "q2", form: "10-Q", filed: "2026-08-10" },
              ],
            },
          },
        },
      },
    });
    assert.ok(facts);
    const context = buildCompanyContext(facts, classifyCompany(facts, FIXTURE_WINDOW_START));
    assert.ok(context);
    const fy = context.slots.find((slot) => slot.periodKey === "FY2025");
    assert.ok(fy);
    const shares = expectValue(resolvePeriodValues(context, fy).sharesOutstanding);
    assert.equal(shares.value, 1_000);
    assert.equal(shares.sources[0].taxonomy, "dei");
  });

  it("la carátula con la misma fecha que el cierre también es del período (forma de JPM)", () => {
    const context = syntheticContext({
      "us-gaap": { RevenueFromContractWithCustomerExcludingAssessedTax: annualUsd(400) },
      dei: {
        EntityCommonStockSharesOutstanding: {
          units: {
            shares: [
              { end: "2025-12-31", val: 3_000, accn: "k", form: "10-K", filed: "2026-02-20" },
              { end: "2026-02-10", val: 1_000, accn: "k2", form: "10-K", filed: "2026-02-20" },
            ],
          },
        },
      },
    });
    const shares = expectValue(fy2025Values(context).sharesOutstanding);
    assert.equal(shares.value, 3_000);
    assert.equal(shares.origin, "reported");
  });
});

// --- Etiquetas de respaldo de la validación amplia (Decisión 17.c) ----------------------

/** Un fact anual de 2025 en USD, con la forma de companyfacts. */
function annualUsd(val: number) {
  return { units: { USD: [{ start: "2025-01-01", end: "2025-12-31", val, accn: "k", form: "10-K", filed: "2026-02-20" }] } };
}

function syntheticContext(facts: Record<string, Record<string, unknown>>): CompanyContext {
  const parsed = parseCompanyFacts({ cik: 9, entityName: "Synthetic", facts });
  assert.ok(parsed);
  const context = buildCompanyContext(parsed, classifyCompany(parsed, FIXTURE_WINDOW_START));
  assert.ok(context);
  return context;
}

function fy2025Values(context: CompanyContext): Record<MetricId, MetricState> {
  const fy = context.slots.find((slot) => slot.periodKey === "FY2025");
  assert.ok(fy);
  return resolvePeriodValues(context, fy);
}

describe("etiquetas de respaldo de la validación amplia", () => {
  it("con ingresos totales y por contratos en el mismo período, gana el total (forma de OSCR)", () => {
    const context = syntheticContext({
      "us-gaap": {
        Revenues: annualUsd(11_701_400_000),
        RevenueFromContractWithCustomerExcludingAssessedTax: annualUsd(28_600_000),
      },
    });
    const revenue = expectValue(fy2025Values(context).revenue);
    assert.equal(revenue.value, 11_701_400_000);
    assert.equal(revenue.sources[0].tag, "Revenues");
  });

  it("sin NetIncomeLoss, la ganancia neta es la atribuible a los accionistas comunes (forma de CAT)", () => {
    const context = syntheticContext({
      "us-gaap": {
        Revenues: annualUsd(67_589_000_000),
        ProfitLoss: annualUsd(8_882_000_000),
        NetIncomeLossAvailableToCommonStockholdersBasic: annualUsd(8_884_000_000),
      },
    });
    const netIncome = expectValue(fy2025Values(context).netIncome);
    assert.equal(netIncome.value, 8_884_000_000);
    assert.equal(netIncome.sources[0].tag, "NetIncomeLossAvailableToCommonStockholdersBasic");
  });

  it("con NetIncomeLoss, la atribuible a los accionistas comunes no se usa (forma de WFC)", () => {
    const context = syntheticContext({
      "us-gaap": {
        RevenuesNetOfInterestExpense: annualUsd(83_699_000_000),
        NetIncomeLoss: annualUsd(21_338_000_000),
        NetIncomeLossAvailableToCommonStockholdersBasic: annualUsd(20_285_000_000),
      },
    });
    const netIncome = expectValue(fy2025Values(context).netIncome);
    assert.equal(netIncome.value, 21_338_000_000);
  });
});

describe("márgenes", () => {
  it("AMD FY2026-Q3: bruto y operativo sobre los ingresos, redondeados a 2 decimales", () => {
    const values = valuesOf("AMD", "FY2026-Q3");
    const gross = expectValue(values.grossMargin);
    assert.equal(gross.value, 53.9); // 7.210 M / 13.377 M = 53,8985… %
    assert.equal(gross.unit, "percent");
    assert.equal(gross.origin, "derived");
    assert.equal(gross.formula, "grossProfit / revenue");
    assert.deepEqual(gross.sources.map((s) => s.val), [7_210_000_000, 13_377_000_000]);
    assert.equal(expectValue(values.operatingMargin).value, 21.17); // 2.832 / 13.377 = 21,1706… %
  });

  it("SOFI: margen bruto y operativo no aplican; margen neto sí", () => {
    const values = valuesOf("SOFI", "FY2026-Q3");
    assert.deepEqual(values.grossProfit, { status: "not_applicable" });
    assert.deepEqual(values.grossMargin, { status: "not_applicable" });
    assert.deepEqual(values.operatingMargin, { status: "not_applicable" });
    assert.equal(expectValue(values.netMargin).value, 17.4); // 240.989 / 1.385.099 = 17,3987… %
  });

  it("un margen con ingresos en 0 no está disponible", () => {
    const revenue: MetricState = {
      status: "value",
      value: 0,
      unit: "USD",
      origin: "reported",
      sources: [{ taxonomy: "us-gaap", tag: "Revenues", accn: "a", form: "10-Q", filed: "2026-01-01", start: "2025-10-01", end: "2025-12-31", val: 0 }],
      formula: null,
    };
    const netIncome: MetricState = { ...revenue, value: -5, sources: [{ ...revenue.sources[0], tag: "NetIncomeLoss", val: -5 }] };
    assert.deepEqual(resolveMargin("netMargin", netIncome, revenue), { status: "unavailable", reason: "NOT_DERIVABLE" });
  });

  it("un margen sin numerador no está disponible", () => {
    const revenue = expectValue(valuesOf("AMD", "FY2026-Q3").revenue);
    assert.deepEqual(
      resolveMargin("grossMargin", { status: "unavailable", reason: "NOT_REPORTED" }, revenue),
      { status: "unavailable", reason: "NOT_DERIVABLE" },
    );
  });
});

describe("roundTo2", () => {
  it("redondea a 2 decimales, simétrico en negativos", () => {
    assert.equal(roundTo2(44.67878), 44.68);
    assert.equal(roundTo2(-0.16553), -0.17);
    assert.equal(roundTo2(15.958), 15.96);
    assert.equal(Object.is(roundTo2(-0.001), 0), true);
  });
});

describe("todos los estados de los fixtures validan contra el esquema", () => {
  for (const ticker of ["AMD", "SOFI", "ELF"] as const) {
    it(ticker, () => {
      const context = contexts[ticker];
      for (const slot of context.slots) {
        for (const [metric, state] of Object.entries(resolvePeriodValues(context, slot))) {
          const parsed = metricStateSchema.safeParse(state);
          assert.ok(parsed.success, `${ticker} ${slot.periodKey} ${metric}`);
        }
      }
    });
  }
});

describe("capex y free cash flow (Decisión 17.a)", () => {
  it("AMD FY2026-Q3: capex 648 M (9M − 6M) y FCF 554 M con los 4 facts", () => {
    const values = valuesOf("AMD", "FY2026-Q3");
    const capex = expectValue(values.capitalExpenditures);
    assert.equal(capex.value, 648_000_000);
    assert.equal(capex.origin, "derived");
    assert.equal(capex.formula, "9M - 6M");
    assert.equal(capex.sources[0].tag, "PaymentsToAcquirePropertyPlantAndEquipment");

    const ocf = expectValue(values.operatingCashFlow);
    assert.equal(ocf.value, 1_202_000_000);

    const fcf = expectValue(values.freeCashFlow);
    assert.equal(fcf.value, 554_000_000);
    assert.equal(fcf.unit, "USD");
    assert.equal(fcf.origin, "derived");
    assert.equal(fcf.formula, "operatingCashFlow - capitalExpenditures");
    assert.deepEqual(
      fcf.sources.map((source) => [source.tag, source.start, source.end, source.val]),
      [
        ["NetCashProvidedByUsedInOperatingActivities", "2025-12-28", "2026-09-26", 6_523_000_000],
        ["NetCashProvidedByUsedInOperatingActivities", "2025-12-28", "2026-06-27", 5_321_000_000],
        ["PaymentsToAcquirePropertyPlantAndEquipment", "2025-12-28", "2026-09-26", 1_845_000_000],
        ["PaymentsToAcquirePropertyPlantAndEquipment", "2025-12-28", "2026-06-27", 1_197_000_000],
      ],
    );
    assert.ok(metricStateSchema.safeParse(fcf).success);
  });

  it("AMD FY2026-Q1: FCF con los dos operandos de 3M reportados, igual derivado", () => {
    const values = valuesOf("AMD", "FY2026-Q1");
    assert.equal(expectValue(values.capitalExpenditures).origin, "reported");
    const fcf = expectValue(values.freeCashFlow);
    assert.equal(fcf.value, 2_955_000_000 - 389_000_000);
    assert.equal(fcf.origin, "derived");
    assert.equal(fcf.sources.length, 2);
  });

  it("ELF FY2027-Q2: capex 2.550.000 (3.981.000 − 1.431.000)", () => {
    const capex = expectValue(valuesOf("ELF", "FY2027-Q2").capitalExpenditures);
    assert.equal(capex.value, 2_550_000);
    assert.equal(capex.formula, "6M - 3M");
  });

  it("SOFI: FCF no aplica; capex del Q2 2026 derivado y del Q3 2026 no derivable por el cambio de etiqueta", () => {
    assert.deepEqual(valuesOf("SOFI", "FY2026-Q3").freeCashFlow, { status: "not_applicable" });
    assert.deepEqual(valuesOf("SOFI", "FY2025").freeCashFlow, { status: "not_applicable" });

    const q2 = expectValue(valuesOf("SOFI", "FY2026-Q2").capitalExpenditures);
    assert.equal(q2.value, 96_573_000);
    assert.equal(q2.sources[0].tag, "PaymentsToAcquireProductiveAssets");

    assert.deepEqual(valuesOf("SOFI", "FY2026-Q3").capitalExpenditures, {
      status: "unavailable",
      reason: "NOT_DERIVABLE",
    });
  });

  it("nunca usa el capex devengado de AMD ni suma la línea de software de SOFI", () => {
    for (const [ticker, context] of Object.entries(contexts)) {
      for (const slot of context.slots) {
        const capex = resolvePeriodValues(context, slot).capitalExpenditures;
        if (capex.status !== "value") continue;
        for (const source of capex.sources) {
          assert.ok(
            ["PaymentsToAcquireProductiveAssets", "PaymentsToAcquirePropertyPlantAndEquipment"].includes(source.tag),
            `${ticker} ${slot.periodKey} ${source.tag}`,
          );
        }
        assert.equal(new Set(capex.sources.map((source) => source.tag)).size, 1, `${ticker} ${slot.periodKey}`);
      }
    }
  });

  it("un FCF sin capex queda no derivable", () => {
    const context = syntheticContext({
      "us-gaap": {
        Revenues: annualUsd(1_000),
        NetCashProvidedByUsedInOperatingActivities: annualUsd(300),
      },
    });
    const values = fy2025Values(context);
    assert.deepEqual(values.capitalExpenditures, { status: "unavailable", reason: "NOT_REPORTED" });
    assert.deepEqual(values.freeCashFlow, { status: "unavailable", reason: "NOT_DERIVABLE" });
  });
});
