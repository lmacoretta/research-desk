import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { z } from "zod";

import { tickerSchema } from "@/lib/tools/ticker";
import {
  createSecFixtureSource,
  DEFAULT_SEC_FIXTURES_DIR,
  SEC_FIXTURES_FETCHED_AT,
} from "@/lib/filings/source/fixtures";
import { lookupCompany } from "@/lib/filings/source/ticker-map";
import { cikSchema, type FilingsSource } from "@/lib/filings/source/types";

/*
 * Lectura mínima de los fixtures para buscar los señuelos. No es el esquema
 * de la normalización (sección 4): solo lo necesario para encontrar facts.
 */
const factSchema = z.looseObject({
  start: z.string().optional(),
  end: z.string(),
  val: z.number(),
  accn: z.string(),
  fy: z.number().nullable(),
  fp: z.string().nullable(),
  form: z.string(),
  filed: z.string(),
});
type Fact = z.infer<typeof factSchema>;

const companyFactsSchema = z.looseObject({
  cik: z.number(),
  entityName: z.string(),
  facts: z.record(
    z.string(),
    z.record(
      z.string(),
      z.looseObject({ units: z.record(z.string(), z.array(factSchema)) }),
    ),
  ),
});
type CompanyFacts = z.infer<typeof companyFactsSchema>;

const COMPANIES = {
  AMD: { cik: 2488 },
  SOFI: { cik: 1818874 },
  ELF: { cik: 1600033 },
} as const;
type FixtureTicker = keyof typeof COMPANIES;

async function loadFacts(source: FilingsSource, ticker: FixtureTicker): Promise<CompanyFacts> {
  const response = await source.companyFacts(cikSchema.parse(COMPANIES[ticker].cik));
  assert.ok(response.ok, `${ticker} fixture should load`);
  return companyFactsSchema.parse(response.data);
}

function usd(facts: CompanyFacts, tag: string, taxonomy = "us-gaap"): Fact[] {
  return facts.facts[taxonomy]?.[tag]?.units.USD ?? [];
}

function allFacts(facts: CompanyFacts): Fact[] {
  return Object.values(facts.facts).flatMap((tags) =>
    Object.values(tags).flatMap((concept) => Object.values(concept.units).flat()),
  );
}

describe("createSecFixtureSource without network", () => {
  const realFetch = globalThis.fetch;
  let fetchCalls = 0;

  before(() => {
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error("network is not allowed in fixture mode");
    };
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  it("serves the map and companyfacts of AMD, SOFI and ELF without any fetch", async () => {
    const source = createSecFixtureSource();
    assert.equal(source.provider, "fixture");

    for (const [ticker, { cik }] of Object.entries(COMPANIES)) {
      const lookup = await lookupCompany(source, tickerSchema.parse(ticker));
      assert.ok(lookup.ok, `${ticker} should be in the fixture map`);
      assert.equal(lookup.company.cik, cik);

      const facts = await source.companyFacts(lookup.company.cik);
      assert.ok(facts.ok);
      assert.equal(facts.provider, "fixture");
      assert.equal(facts.fetchedAt, SEC_FIXTURES_FETCHED_AT);
      assert.equal(companyFactsSchema.parse(facts.data).cik, cik);
    }
    assert.equal(fetchCalls, 0);
  });

  it("returns NOT_FOUND for ZZZZ, which is not in the map", async () => {
    const result = await lookupCompany(createSecFixtureSource(), tickerSchema.parse("ZZZZ"));
    assert.equal(!result.ok && result.error.code, "NOT_FOUND");
    assert.equal(fetchCalls, 0);
  });
});

describe("createSecFixtureSource errors", () => {
  let rootDir: string;

  before(async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), "sec-fixtures-"));
    await mkdir(path.join(rootDir, "companyfacts"));
    // AMD está en el mapa, pero sin archivo de companyfacts. SOFI tiene un JSON roto.
    await writeFile(
      path.join(rootDir, "company_tickers.json"),
      await readFile(path.join(DEFAULT_SEC_FIXTURES_DIR, "company_tickers.json")),
    );
    await writeFile(path.join(rootDir, "companyfacts", "CIK0001818874.json"), "{ broken");
  });

  after(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("treats a ticker without a companyfacts fixture as nonexistent", async () => {
    const result = await createSecFixtureSource({ rootDir }).companyFacts(cikSchema.parse(2488));
    assert.equal(!result.ok && result.error.code, "NOT_FOUND");
  });

  it("maps a broken fixture to UPSTREAM_UNAVAILABLE", async () => {
    const result = await createSecFixtureSource({ rootDir }).companyFacts(cikSchema.parse(1818874));
    assert.equal(!result.ok && result.error.code, "UPSTREAM_UNAVAILABLE");
  });

  it("maps a missing ticker map to UPSTREAM_UNAVAILABLE", async () => {
    const empty = await mkdtemp(path.join(tmpdir(), "sec-fixtures-empty-"));
    try {
      const result = await createSecFixtureSource({ rootDir: empty }).tickerMap();
      assert.equal(!result.ok && result.error.code, "UPSTREAM_UNAVAILABLE");
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});

describe("SEC fixtures keep their decoys", () => {
  const source = createSecFixtureSource();

  it("keeps only facts that end on or after 2020-01-01, in the SEC shape", async () => {
    for (const ticker of Object.keys(COMPANIES) as FixtureTicker[]) {
      const facts = allFacts(await loadFacts(source, ticker));
      assert.ok(facts.length > 0);
      assert.ok(facts.every((fact) => fact.end >= "2020-01-01"), `${ticker} has older facts`);
    }
  });

  it("keeps SOFI's contract revenue tag next to its bank revenue (163.4 M vs 1,385.1 M in Q3 2026)", async () => {
    const sofi = await loadFacts(source, "SOFI");
    const q3 = (fact: Fact) => fact.start === "2026-07-01" && fact.end === "2026-09-30";

    const contract = usd(sofi, "RevenueFromContractWithCustomerExcludingAssessedTax").filter(q3);
    assert.ok(contract.some((fact) => fact.val === 163_396_000));
    const bank = usd(sofi, "RevenuesNetOfInterestExpense").filter(q3);
    assert.ok(bank.some((fact) => fact.val === 1_385_099_000));
    assert.ok(usd(sofi, "NoninterestIncome").length > 0, "bank classification needs NoninterestIncome");
  });

  it("keeps AMD's net interest without bank tags", async () => {
    const amd = await loadFacts(source, "AMD");
    assert.ok(usd(amd, "InterestIncomeExpenseNet").length > 0);
    assert.equal(usd(amd, "RevenuesNetOfInterestExpense").length, 0);
    assert.equal(usd(amd, "NoninterestIncome").length, 0);
  });

  for (const ticker of ["SOFI", "ELF"] as const) {
    it(`keeps ${ticker}'s DEF 14A net income, filed after the 10-K of the same period`, async () => {
      const netIncome = usd(await loadFacts(source, ticker), "NetIncomeLoss");
      const proxies = netIncome.filter(
        (fact) => fact.form === "DEF 14A" && fact.fy === null && fact.fp === null,
      );
      assert.ok(proxies.length > 0);
      assert.ok(
        proxies.some((proxy) =>
          netIncome.some(
            (annual) =>
              annual.form === "10-K" &&
              annual.start === proxy.start &&
              annual.end === proxy.end &&
              annual.filed < proxy.filed,
          ),
        ),
        "a DEF 14A fact must compete with a 10-K fact for the same period",
      );
    });
  }

  it("keeps AMD's Q2 2025 revenue repeated as a comparative in two 10-Q", async () => {
    const copies = usd(
      await loadFacts(source, "AMD"),
      "RevenueFromContractWithCustomerExcludingAssessedTax",
    ).filter(
      (fact) => fact.start === "2025-03-30" && fact.end === "2025-06-28" && fact.form === "10-Q",
    );
    assert.ok(new Set(copies.map((fact) => fact.accn)).size >= 2);
    assert.ok(new Set(copies.map((fact) => fact.fy)).size >= 2, "fy differs between copies");
  });

  it("keeps AMD's 2025 annual and nine-month revenue to derive Q4", async () => {
    const revenue = usd(
      await loadFacts(source, "AMD"),
      "RevenueFromContractWithCustomerExcludingAssessedTax",
    );
    const has = (start: string, end: string, val: number) =>
      revenue.some((fact) => fact.start === start && fact.end === end && fact.val === val);
    assert.ok(has("2024-12-29", "2025-12-27", 34_639_000_000));
    assert.ok(has("2024-12-29", "2025-09-27", 24_369_000_000));
  });

  // --- Sección 4b (Decisión 17.a) -------------------------------------------------

  it("keeps no fact filed after the reference date, 2026-12-09", async () => {
    for (const ticker of Object.keys(COMPANIES) as FixtureTicker[]) {
      const facts = allFacts(await loadFacts(source, ticker));
      assert.ok(facts.every((fact) => fact.filed <= "2026-12-09"), `${ticker} has a later filing`);
    }
  });

  it("keeps AMD's capex to derive Q3 2026 (1,845 M − 1,197 M) and its accrued-not-paid decoy", async () => {
    const amd = await loadFacts(source, "AMD");
    const capex = usd(amd, "PaymentsToAcquirePropertyPlantAndEquipment");
    const has = (start: string, end: string, val: number) =>
      capex.some((fact) => fact.start === start && fact.end === end && fact.val === val);
    assert.ok(has("2025-12-28", "2026-09-26", 1_845_000_000));
    assert.ok(has("2025-12-28", "2026-06-27", 1_197_000_000));
    assert.ok(usd(amd, "CapitalExpendituresIncurredButNotYetPaid").length > 0);
  });

  it("keeps SOFI's mid-year capex tag switch and its separate software line", async () => {
    const sofi = await loadFacts(source, "SOFI");
    const at = (tag: string, end: string) =>
      usd(sofi, tag).filter((fact) => fact.start === "2026-01-01" && fact.end === end);
    assert.ok(at("PaymentsToAcquireProductiveAssets", "2026-06-30").some((fact) => fact.val === 164_124_000));
    assert.equal(at("PaymentsToAcquireProductiveAssets", "2026-09-30").length, 0);
    assert.ok(at("PaymentsToAcquirePropertyPlantAndEquipment", "2026-09-30").length > 0);
    assert.equal(at("PaymentsToAcquirePropertyPlantAndEquipment", "2026-06-30").length, 0);
    assert.ok(usd(sofi, "PaymentsForSoftware").length > 0);
  });

  it("keeps ELF's capex", async () => {
    const elf = await loadFacts(source, "ELF");
    const capex = usd(elf, "PaymentsToAcquirePropertyPlantAndEquipment");
    assert.ok(capex.some((fact) => fact.start === "2026-04-01" && fact.end === "2026-09-30" && fact.val === 3_981_000));
  });
});
