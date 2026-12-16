import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { describeFiscalYearEnd, normalizeCompanyFacts } from "@/lib/filings/normalize";
import {
  financialDatasetSchema,
  historyWindowStart,
  type FinancialDataset,
  type NormalizedPeriod,
} from "@/lib/filings/schemas";
import { FIXTURE_WINDOW_START, loadFixtureBody, type FixtureTicker } from "@/lib/filings/test-fixtures";

function datasetOf(ticker: FixtureTicker): FinancialDataset {
  const result = normalizeCompanyFacts(loadFixtureBody(ticker), { windowStart: FIXTURE_WINDOW_START });
  assert.ok(result.ok, `${ticker} should normalize`);
  return result.dataset;
}

const datasets = { AMD: datasetOf("AMD"), SOFI: datasetOf("SOFI"), ELF: datasetOf("ELF") };

function periodOf(ticker: FixtureTicker, periodKey: string): NormalizedPeriod {
  const period = datasets[ticker].periods.find((candidate) => candidate.periodKey === periodKey);
  assert.ok(period, `${ticker} ${periodKey}`);
  return period;
}

type RevenueRow = [periodKey: string, start: string, end: string, revenue: number, origin: "reported" | "derived"];

/** Ingresos de los últimos 4 trimestres, validados a mano contra companyfacts de la SEC en la exploración (datos del 2026-12-09). */
const VALIDATED_REVENUE: Record<FixtureTicker, RevenueRow[]> = {
  AMD: [
    ["FY2025-Q4", "2025-09-28", "2025-12-27", 10_270_000_000, "derived"],
    ["FY2026-Q1", "2025-12-28", "2026-03-28", 10_253_000_000, "reported"],
    ["FY2026-Q2", "2026-03-29", "2026-06-27", 11_536_000_000, "reported"],
    ["FY2026-Q3", "2026-06-28", "2026-09-26", 13_377_000_000, "reported"],
  ],
  SOFI: [
    ["FY2025-Q4", "2025-10-01", "2025-12-31", 1_025_051_000, "derived"],
    ["FY2026-Q1", "2026-01-01", "2026-03-31", 1_100_368_000, "reported"],
    ["FY2026-Q2", "2026-04-01", "2026-06-30", 1_218_676_000, "reported"],
    ["FY2026-Q3", "2026-07-01", "2026-09-30", 1_385_099_000, "reported"],
  ],
  ELF: [
    ["FY2026-Q3", "2025-10-01", "2025-12-31", 489_505_000, "reported"],
    ["FY2026-Q4", "2026-01-01", "2026-03-31", 449_292_000, "reported"],
    ["FY2027-Q1", "2026-04-01", "2026-06-30", 479_373_000, "reported"],
    ["FY2027-Q2", "2026-07-01", "2026-09-30", 520_816_000, "reported"],
  ],
};

describe("normalizeCompanyFacts: tabla de ingresos validada en la exploración", () => {
  for (const ticker of ["AMD", "SOFI", "ELF"] as const) {
    it(`${ticker}: los últimos 4 trimestres`, () => {
      const quarters = datasets[ticker].periods.filter((period) => period.fiscalPeriod !== "FY").slice(0, 4);
      const rows = quarters
        .map((period): RevenueRow => {
          const revenue = period.values.revenue;
          assert.equal(revenue.status, "value", `${ticker} ${period.periodKey}`);
          if (revenue.status !== "value") throw new Error("unreachable");
          return [period.periodKey, period.start, period.end, revenue.value, revenue.origin];
        })
        .reverse();
      assert.deepEqual(rows, VALIDATED_REVENUE[ticker]);
    });
  }

  it("ELF FY2026-Q3 sale de la copia del 10-K, la más reciente", () => {
    const revenue = periodOf("ELF", "FY2026-Q3").values.revenue;
    assert.ok(revenue.status === "value");
    assert.equal(revenue.sources[0].form, "10-K");
  });
});

describe("ventana de historial", () => {
  for (const ticker of ["AMD", "SOFI", "ELF"] as const) {
    it(`${ticker}: ningún período del dataset termina antes de 2022-01-01`, () => {
      const dataset = datasets[ticker];
      assert.equal(dataset.windowStart, "2022-01-01");
      assert.ok(dataset.periods.length > 0);
      for (const period of dataset.periods) assert.ok(period.end >= "2022-01-01", period.periodKey);
      for (const period of dataset.periodsBeforeWindow) assert.ok(period.end < "2022-01-01", period.periodKey);
    });
  }

  it("ELF FY2022: el Q4 y el año entran; Q1–Q3 quedan como anteriores a la ventana, sin valores", () => {
    const elf = datasets.ELF;
    const fy2022 = elf.periods.filter((period) => period.fiscalYear === 2022).map((period) => period.periodKey);
    assert.deepEqual(fy2022.sort(), ["FY2022", "FY2022-Q4"]);
    const before = elf.periodsBeforeWindow.filter((period) => period.fiscalYear === 2022);
    assert.deepEqual(
      before.map((period) => [period.periodKey, period.start, period.end]),
      [
        ["FY2022-Q3", "2021-10-01", "2021-12-31"],
        ["FY2022-Q2", "2021-07-01", "2021-09-30"],
        ["FY2022-Q1", "2021-04-01", "2021-06-30"],
      ],
    );
    assert.ok(before.every((period) => !("values" in period)));
  });

  it("el Q4 FY2022 de ELF se deriva o reporta con datos anteriores a la ventana", () => {
    const revenue = periodOf("ELF", "FY2022-Q4").values.revenue;
    assert.ok(revenue.status === "value");
    assert.equal(revenue.value, 105_135_000);
  });

  it("AMD FY2022-Q1: la base interanual es anterior a la ventana", () => {
    const yoy = periodOf("AMD", "FY2022-Q1").growth.revenue.yoy;
    assert.ok(yoy.status === "value");
    assert.equal(yoy.operands.previous.periodKey, "FY2021-Q1");
  });
});

describe("forma del dataset", () => {
  it("tipo de empresa y cierre fiscal", () => {
    assert.equal(datasets.AMD.companyType, "standard");
    assert.equal(datasets.AMD.fiscalYearEnd, "52/53 semanas, último sábado de diciembre");
    assert.equal(datasets.SOFI.companyType, "bank");
    assert.equal(datasets.SOFI.fiscalYearEnd, "12-31");
    assert.equal(datasets.ELF.companyType, "standard");
    assert.equal(datasets.ELF.fiscalYearEnd, "03-31");
  });

  it("los períodos van del más reciente al más viejo", () => {
    for (const dataset of Object.values(datasets)) {
      for (let i = 1; i < dataset.periods.length; i++) {
        assert.ok(dataset.periods[i - 1].end >= dataset.periods[i].end);
      }
      assert.equal(dataset.periods.at(-1)?.end, dataset.periods.map((period) => period.end).sort()[0]);
    }
  });

  it("cada período trae las 15 métricas y el crecimiento de las 7 de monto", () => {
    const period = periodOf("AMD", "FY2026-Q3");
    assert.equal(Object.keys(period.values).length, 15);
    assert.deepEqual(
      Object.keys(period.growth).sort(),
      [
        "capitalExpenditures",
        "freeCashFlow",
        "grossProfit",
        "netIncome",
        "operatingCashFlow",
        "operatingIncome",
        "revenue",
      ],
    );
  });

  it("los tres datasets validan contra el esquema estricto", () => {
    for (const [ticker, dataset] of Object.entries(datasets)) {
      const parsed = financialDatasetSchema.safeParse(dataset);
      assert.ok(parsed.success, `${ticker}: ${parsed.success ? "" : parsed.error.message}`);
    }
  });

  it("ningún faltante se rellena con cero", () => {
    // EPS del Q4 2025 de AMD: no disponible, sin valor.
    assert.deepEqual(periodOf("AMD", "FY2025-Q4").values.epsDiluted, {
      status: "unavailable",
      reason: "NOT_DERIVABLE",
    });
    assert.deepEqual(periodOf("SOFI", "FY2026-Q3").values.grossProfit, { status: "not_applicable" });
  });
});

describe("ventana móvil", () => {
  it("con la fecha de los fixtures la ventana empieza el 2022-01-01", () => {
    assert.equal(FIXTURE_WINDOW_START, "2022-01-01");
  });

  it("con otra ventana, el dataset se recorta en ella", () => {
    const result = normalizeCompanyFacts(loadFixtureBody("AMD"), {
      windowStart: historyWindowStart(new Date("2027-03-01T12:00:00Z")),
    });
    assert.ok(result.ok);
    const { dataset } = result;
    assert.equal(dataset.windowStart, "2023-01-01");
    assert.ok(financialDatasetSchema.safeParse(dataset).success);
    for (const period of dataset.periods) assert.ok(period.end >= "2023-01-01", period.periodKey);
    const before = dataset.periodsBeforeWindow.map((period) => period.periodKey);
    assert.ok(before.includes("FY2022"));
    assert.ok(before.includes("FY2022-Q4"));
    // Los valores de un período que sigue en la ventana no cambian.
    assert.deepEqual(
      dataset.periods.find((period) => period.periodKey === "FY2026-Q3"),
      periodOf("AMD", "FY2026-Q3"),
    );
  });
});

const options = { windowStart: FIXTURE_WINDOW_START };

describe("cuerpos inválidos", () => {
  it("un cuerpo sin la forma de companyfacts da INVALID_BODY", () => {
    assert.deepEqual(normalizeCompanyFacts({ error: "nope" }, options), { ok: false, reason: "INVALID_BODY" });
    assert.deepEqual(normalizeCompanyFacts(null, options), { ok: false, reason: "INVALID_BODY" });
  });

  it("una etiqueta usada y mal formada da INVALID_BODY", () => {
    const body = {
      cik: 1,
      entityName: "Broken",
      facts: { "us-gaap": { NetIncomeLoss: { units: { USD: [{ end: "2026-01-01", val: "x" }] } } } },
    };
    assert.deepEqual(normalizeCompanyFacts(body, options), { ok: false, reason: "INVALID_BODY" });
  });
});

// --- Emisores no cubiertos (Decisión 17.c, punto 3) ----------------------------------------

function annual(form: string, val: number) {
  return { units: { USD: [{ start: "2025-01-01", end: "2025-12-31", val, accn: "a", form, filed: "2026-04-01" }] } };
}

describe("emisores no cubiertos", () => {
  it("un emisor extranjero con IFRS y 20-F, con el CIK en texto (forma de NU), da UNSUPPORTED_FILER", () => {
    const body = {
      cik: "0001691493",
      entityName: "Nu Holdings Ltd.",
      facts: { "ifrs-full": { Revenue: annual("20-F", 11_000_000_000), ProfitLoss: annual("20-F", 2_000_000_000) } },
    };
    assert.deepEqual(normalizeCompanyFacts(body, options), { ok: false, reason: "UNSUPPORTED_FILER" });
  });

  it("un emisor con US-GAAP pero solo formularios 20-F da UNSUPPORTED_FILER", () => {
    const body = {
      cik: 123,
      entityName: "Foreign GAAP filer",
      facts: { "us-gaap": { Revenues: annual("20-F", 500), NetIncomeLoss: annual("20-F", 50) } },
    };
    assert.deepEqual(normalizeCompanyFacts(body, options), { ok: false, reason: "UNSUPPORTED_FILER" });
  });

  it("una empresa sin ningún fact usable da UNSUPPORTED_FILER, no un dataset vacío", () => {
    assert.deepEqual(normalizeCompanyFacts({ cik: 1, entityName: "Empty", facts: {} }, options), {
      ok: false,
      reason: "UNSUPPORTED_FILER",
    });
  });

  it("un CIK en texto de una empresa con 10-K se normaliza igual que uno numérico", () => {
    const body = { cik: "0000000123", entityName: "Text CIK", facts: { "us-gaap": { Revenues: annual("10-K", 500) } } };
    const result = normalizeCompanyFacts(body, options);
    assert.ok(result.ok);
    assert.equal(result.dataset.cik, 123);
    assert.equal(result.dataset.periods[0]?.periodKey, "FY2025");
  });

  it("AMD, SOFI y ELF siguen normalizando", () => {
    for (const ticker of ["AMD", "SOFI", "ELF"] as const) {
      assert.equal(normalizeCompanyFacts(loadFixtureBody(ticker), options).ok, true, ticker);
    }
  });
});

describe("describeFiscalYearEnd", () => {
  it("un calendario de 52 semanas que cierra a principios de enero", () => {
    // 2025-01-03 → 2026-01-01 son 364 días; el 1 de enero de 2026 es jueves.
    assert.equal(
      describeFiscalYearEnd([{ fiscalYear: 2025, start: "2025-01-03", end: "2026-01-01", endSource: "annual" }]),
      "52/53 semanas, jueves más cercano al fin de diciembre",
    );
  });

  it("sin años completos no hay cierre", () => {
    assert.equal(
      describeFiscalYearEnd([{ fiscalYear: 2027, start: "2026-04-01", end: "2027-03-31", endSource: "estimated" }]),
      null,
    );
  });
});
