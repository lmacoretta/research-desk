import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCompanyFacts, type CompanyFacts } from "@/lib/filings/company-facts";
import {
  BANK_TEMPLATE,
  buildFactIndex,
  classifyCompany,
  lookupFact,
  selectTag,
  STANDARD_TEMPLATE,
  TEMPLATE_OVERRIDES,
} from "@/lib/filings/templates";
import { FIXTURE_WINDOW_START, loadFixtureBody, type FixtureTicker } from "@/lib/filings/test-fixtures";

function fixtureFacts(ticker: FixtureTicker): CompanyFacts {
  const facts = parseCompanyFacts(loadFixtureBody(ticker));
  assert.ok(facts);
  return facts;
}

const SOFI_Q3_2026 = { start: "2026-07-01", end: "2026-09-30" };

describe("classifyCompany", () => {
  it("SOFI es un banco", () => {
    assert.equal(classifyCompany(fixtureFacts("SOFI"), FIXTURE_WINDOW_START).companyType, "bank");
  });

  it("AMD es estándar aunque tenga el señuelo InterestIncomeExpenseNet", () => {
    const amd = fixtureFacts("AMD");
    assert.ok(amd.concepts["us-gaap"]?.InterestIncomeExpenseNet, "el señuelo sigue en el fixture");
    assert.equal(classifyCompany(amd, FIXTURE_WINDOW_START).companyType, "standard");
  });

  it("ELF es estándar", () => {
    assert.equal(classifyCompany(fixtureFacts("ELF"), FIXTURE_WINDOW_START).companyType, "standard");
  });

  it("las dos etiquetas de banco tienen que estar dentro de la ventana", () => {
    const usd = (end: string) => ({
      units: { USD: [{ start: "2020-01-01", end, val: 1, accn: "a", form: "10-K", filed: "2021-02-01" }] },
    });
    const old = parseCompanyFacts({
      cik: 1,
      entityName: "Old bank",
      facts: { "us-gaap": { RevenuesNetOfInterestExpense: usd("2020-12-31"), NoninterestIncome: usd("2020-12-31") } },
    });
    assert.ok(old);
    assert.equal(classifyCompany(old, FIXTURE_WINDOW_START).companyType, "standard");

    const onlyOne = parseCompanyFacts({
      cik: 2,
      entityName: "Half bank",
      facts: { "us-gaap": { RevenuesNetOfInterestExpense: usd("2025-12-31") } },
    });
    assert.ok(onlyOne);
    assert.equal(classifyCompany(onlyOne, FIXTURE_WINDOW_START).companyType, "standard");
  });

  it("la ventana que decide si es banco es la que se le pasa", () => {
    const usd = (end: string) => ({
      units: { USD: [{ start: "2021-01-01", end, val: 1, accn: "a", form: "10-K", filed: "2022-02-01" }] },
    });
    const bank2021 = parseCompanyFacts({
      cik: 3,
      entityName: "Bank 2021",
      facts: { "us-gaap": { RevenuesNetOfInterestExpense: usd("2021-12-31"), NoninterestIncome: usd("2021-12-31") } },
    });
    assert.ok(bank2021);
    assert.equal(classifyCompany(bank2021, "2021-01-01").companyType, "bank");
    assert.equal(classifyCompany(bank2021, "2022-01-01").companyType, "standard");
  });

  it("la tabla de excepciones por CIK está vacía y, si tiene una entrada, gana sobre el predicado", () => {
    assert.equal(TEMPLATE_OVERRIDES.size, 0);
    const overrides = new Map([[2488, "bank" as const]]);
    assert.equal(classifyCompany(fixtureFacts("AMD"), FIXTURE_WINDOW_START, overrides).companyType, "bank");
  });
});

describe("plantillas", () => {
  it("en un banco no aplican la ganancia bruta ni el resultado operativo", () => {
    assert.equal(BANK_TEMPLATE.metrics.grossProfit, "notApplicable");
    assert.equal(BANK_TEMPLATE.metrics.operatingIncome, "notApplicable");
    // SOFI tiene OperatingIncomeLoss de su época de SPAC: la plantilla lo ignora.
    assert.ok(fixtureFacts("SOFI").concepts["us-gaap"]?.OperatingIncomeLoss);
  });

  it("los ingresos de un banco no incluyen la etiqueta de ingresos por contratos", () => {
    assert.deepEqual(BANK_TEMPLATE.metrics.revenue, ["us-gaap:RevenuesNetOfInterestExpense"]);
    // En una empresa estándar el total va primero (Decisión 17.c): la de contratos puede dejar afuera primas o intereses.
    assert.equal(STANDARD_TEMPLATE.metrics.revenue[0], "us-gaap:Revenues");
  });
});

describe("selectTag: etiqueta por período", () => {
  it("SOFI Q3 2026: ingresos = RevenuesNetOfInterestExpense, 1.385.099.000", () => {
    const sofi = fixtureFacts("SOFI");
    const template = classifyCompany(sofi, FIXTURE_WINDOW_START);
    const index = buildFactIndex(sofi, template);
    assert.ok(index);
    const revenue = template.metrics.revenue;
    assert.notEqual(revenue, "notApplicable");
    if (revenue === "notApplicable") return;

    const selected = selectTag(index, revenue, "USD", [SOFI_Q3_2026]);
    assert.ok(selected);
    assert.equal(selected.tag, "us-gaap:RevenuesNetOfInterestExpense");
    assert.equal(selected.facts[0].val, 1_385_099_000);
  });

  it("con la plantilla estándar, SOFI daría el señuelo de 163.396.000", () => {
    const sofi = fixtureFacts("SOFI");
    const index = buildFactIndex(sofi, STANDARD_TEMPLATE);
    assert.ok(index);
    const selected = selectTag(index, STANDARD_TEMPLATE.metrics.revenue, "USD", [SOFI_Q3_2026]);
    assert.equal(selected?.facts[0].val, 163_396_000);
  });

  it("AMD usa la etiqueta de ingresos por contratos con clientes", () => {
    const amd = fixtureFacts("AMD");
    const template = classifyCompany(amd, FIXTURE_WINDOW_START);
    const index = buildFactIndex(amd, template);
    assert.ok(index);
    const selected = selectTag(index, STANDARD_TEMPLATE.metrics.revenue, "USD", [
      { start: "2026-06-28", end: "2026-09-26" },
    ]);
    assert.equal(selected?.tag, "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax");
    assert.equal(selected?.facts[0].val, 13_377_000_000);
  });

  it("AMD tiene dos etiquetas de flujo de caja operativo: gana la primera de la lista", () => {
    const amd = fixtureFacts("AMD");
    const index = buildFactIndex(amd, STANDARD_TEMPLATE);
    assert.ok(index);
    const continuing = lookupFact(
      index,
      "us-gaap:NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
      "USD",
      "2024-12-29",
      "2025-12-27",
    );
    assert.ok(continuing, "la etiqueta duplicada existe para el FY2025");
    const selected = selectTag(index, STANDARD_TEMPLATE.metrics.operatingCashFlow, "USD", [
      { start: "2024-12-29", end: "2025-12-27" },
    ]);
    assert.equal(selected?.tag, "us-gaap:NetCashProvidedByUsedInOperatingActivities");
  });

  it("elige por período y, si hay varios períodos, exige la misma etiqueta en todos", () => {
    const raw = (start: string, end: string, val: number) => ({
      start,
      end,
      val,
      accn: "a",
      form: "10-K",
      filed: "2027-01-01",
    });
    const facts = parseCompanyFacts({
      cik: 9,
      entityName: "Synthetic",
      facts: {
        "us-gaap": {
          Revenues: { units: { USD: [raw("2025-01-01", "2025-12-31", 100)] } },
          RevenueFromContractWithCustomerExcludingAssessedTax: {
            units: { USD: [raw("2026-01-01", "2026-12-31", 200), raw("2026-01-01", "2026-09-30", 150)] },
          },
          SalesRevenueNet: { units: { USD: [raw("2025-01-01", "2025-09-30", 70)] } },
        },
      },
    });
    assert.ok(facts);
    const index = buildFactIndex(facts, STANDARD_TEMPLATE);
    assert.ok(index);
    const tags = STANDARD_TEMPLATE.metrics.revenue;

    // Cada período toma la primera etiqueta que lo tiene.
    assert.equal(selectTag(index, tags, "USD", [{ start: "2025-01-01", end: "2025-12-31" }])?.tag, "us-gaap:Revenues");
    assert.equal(
      selectTag(index, tags, "USD", [{ start: "2026-01-01", end: "2026-12-31" }])?.tag,
      "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax",
    );
    // FY 2025 y 9M 2025 salen de etiquetas distintas: no hay una que tenga los dos.
    assert.equal(
      selectTag(index, tags, "USD", [
        { start: "2025-01-01", end: "2025-12-31" },
        { start: "2025-01-01", end: "2025-09-30" },
      ]),
      null,
    );
    // FY 2026 y 9M 2026 salen de la misma.
    const both = selectTag(index, tags, "USD", [
      { start: "2026-01-01", end: "2026-12-31" },
      { start: "2026-01-01", end: "2026-09-30" },
    ]);
    assert.deepEqual(both?.facts.map((f) => f.val), [200, 150]);
  });

  it("buildFactIndex devuelve null si una etiqueta de la plantilla está mal formada", () => {
    const facts = parseCompanyFacts({
      cik: 9,
      entityName: "Broken",
      facts: { "us-gaap": { GrossProfit: { units: { USD: [{ end: "2026-01-01" }] } } } },
    });
    assert.ok(facts);
    assert.equal(buildFactIndex(facts, STANDARD_TEMPLATE), null);
  });
});
