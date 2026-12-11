import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCompanyFacts, readFacts } from "@/lib/filings/company-facts";
import { loadFixtureBody } from "@/lib/filings/test-fixtures";

const REVENUE = "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax";

describe("parseCompanyFacts", () => {
  it("lee la cabecera de un fixture real", () => {
    const facts = parseCompanyFacts(loadFixtureBody("AMD"));
    assert.ok(facts);
    assert.equal(facts.cik, 2488);
    assert.equal(facts.entityName, "ADVANCED MICRO DEVICES INC");
  });

  it("devuelve null si el cuerpo no tiene la forma de companyfacts", () => {
    assert.equal(parseCompanyFacts(null), null);
    assert.equal(parseCompanyFacts("texto"), null);
    assert.equal(parseCompanyFacts({ cik: 1, entityName: "X" }), null);
    assert.equal(parseCompanyFacts({ cik: "uno", entityName: "X", facts: {} }), null);
  });
});

describe("parseCompanyFacts: CIK", () => {
  it("acepta el CIK como texto numérico con ceros a la izquierda (forma de NU)", () => {
    const facts = parseCompanyFacts({ cik: "0001691493", entityName: "Nu Holdings Ltd.", facts: {} });
    assert.equal(facts?.cik, 1_691_493);
  });

  it("rechaza un CIK que no es un entero positivo", () => {
    for (const cik of ["abc", "", "0", "12.5", -3, 0]) {
      assert.equal(parseCompanyFacts({ cik, entityName: "x", facts: {} }), null, String(cik));
    }
  });
});

describe("readFacts", () => {
  it("lee solo la unidad pedida y conserva start, end, val, accn, form y filed", () => {
    const facts = parseCompanyFacts(loadFixtureBody("AMD"));
    assert.ok(facts);
    const revenue = readFacts(facts, REVENUE, "USD");
    assert.ok(revenue);
    const q3 = revenue.find((f) => f.start === "2026-06-28" && f.end === "2026-09-26");
    assert.deepEqual(q3, {
      taxonomy: "us-gaap",
      tag: "RevenueFromContractWithCustomerExcludingAssessedTax",
      start: "2026-06-28",
      end: "2026-09-26",
      val: 13_377_000_000,
      accn: "0000002488-26-000191",
      form: "10-Q",
      filed: "2026-11-04",
    });
    // La misma etiqueta pedida en otra unidad no trae nada.
    assert.deepEqual(readFacts(facts, REVENUE, "shares"), []);
  });

  it("una etiqueta ausente es una lista vacía, no un error", () => {
    const facts = parseCompanyFacts(loadFixtureBody("SOFI"));
    assert.ok(facts);
    assert.deepEqual(readFacts(facts, "us-gaap:GrossProfit", "USD"), []);
  });

  it("los instantes vienen con start en null", () => {
    const facts = parseCompanyFacts(loadFixtureBody("AMD"));
    assert.ok(facts);
    const shares = readFacts(facts, "us-gaap:CommonStockSharesOutstanding", "shares");
    assert.ok(shares && shares.length > 0);
    assert.ok(shares.every((f) => f.start === null));
  });

  it("devuelve null si un fact pedido está mal formado", () => {
    const facts = parseCompanyFacts({
      cik: 1,
      entityName: "X",
      facts: {
        "us-gaap": {
          NetIncomeLoss: { units: { USD: [{ end: "2026-01-01", val: "12" }] } },
        },
      },
    });
    assert.ok(facts);
    assert.equal(readFacts(facts, "us-gaap:NetIncomeLoss", "USD"), null);
  });

  it("no valida etiquetas que no se piden", () => {
    const facts = parseCompanyFacts({
      cik: 1,
      entityName: "X",
      facts: { "us-gaap": { Rota: { units: { USD: "no es una lista" } } } },
    });
    assert.ok(facts);
    assert.deepEqual(readFacts(facts, "us-gaap:NetIncomeLoss", "USD"), []);
  });
});
