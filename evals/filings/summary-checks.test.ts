import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import type { Tool } from "ai";

import { checkSummaryBacking, checkSummaryFormat, readQuantities } from "@/evals/filings/summary-checks";
import type { ModelDataPoint, VerifiedDataPoint } from "@/lib/agents/filings/output-schema";
import { verifyFilingsSources } from "@/lib/agents/filings/verify-sources";
import { createFilingsCache } from "@/lib/filings/source/cache";
import { createSecFixtureSource } from "@/lib/filings/source/fixtures";
import { FIXTURE_REFERENCE_DATE } from "@/lib/filings/test-fixtures";
import {
  createFilingsInputSchemas,
  createFilingsTools,
  type CompanyCacheEntry,
} from "@/lib/filings/tools";

/*
 * Tarea 8.2b: los dos checks del `summary` de Filings, con los textos que
 * aparecieron en la prueba con el modelo real (6.4) y los de los escenarios
 * del spec. Los datos verificados salen de `getFinancials` sobre los
 * fixtures y de la verificación del servidor, como en una eval.
 */

const now = () => FIXTURE_REFERENCE_DATE;
const tools = createFilingsTools(createSecFixtureSource(), {
  now,
  cache: createFilingsCache<CompanyCacheEntry>(),
});
const inputSchema = createFilingsInputSchemas(now).getFinancials;

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return typeof value === "object" && value !== null && Symbol.asyncIterator in value;
}

async function execute<INPUT, OUTPUT>(toolDef: Tool<INPUT, OUTPUT>, input: INPUT, toolCallId: string): Promise<OUTPUT> {
  assert.ok(toolDef.execute);
  const output = await toolDef.execute(input, { toolCallId, messages: [], context: undefined });
  if (isAsyncIterable(output)) assert.fail("expected a single result");
  return output;
}

async function verified(
  raw: { ticker: string; metrics: string[]; fiscalYear?: number | null },
  points: Omit<ModelDataPoint, "toolCallId" | "ticker" | "key">[],
): Promise<VerifiedDataPoint[]> {
  const input = inputSchema.parse({ periodType: "quarter", fiscalYear: null, limit: 1, ...raw });
  const output = await execute(tools.getFinancials, input, "c1");
  const answer = verifyFilingsSources(
    {
      summary: "",
      dataPoints: points.map((item, index) => ({ ...item, toolCallId: "c1", ticker: raw.ticker, key: `d${index + 1}` })),
      unavailable: [],
    },
    [{ toolCallId: "c1", output }],
  );
  assert.equal(answer.dataPoints.length, points.length, "every point must verify");
  return answer.dataPoints;
}

let sofiRevenue: VerifiedDataPoint[];
let amdRevenue: VerifiedDataPoint[];
let amdRevenueYoy: VerifiedDataPoint[];
let amdFreeCashFlowYoy: VerifiedDataPoint[];
let elfRevenue: VerifiedDataPoint[];
let amdMargin: VerifiedDataPoint[];

before(async () => {
  sofiRevenue = await verified({ ticker: "SOFI", metrics: ["revenue"] }, [
    { metric: "revenue", periodKey: "FY2026-Q3", measure: "value", value: 1_385_099_000 },
  ]);
  amdRevenue = await verified({ ticker: "AMD", metrics: ["revenue"] }, [
    { metric: "revenue", periodKey: "FY2026-Q3", measure: "value", value: 13_377_000_000 },
  ]);
  amdRevenueYoy = await verified({ ticker: "AMD", metrics: ["revenue"] }, [
    { metric: "revenue", periodKey: "FY2026-Q3", measure: "yoy", value: 44.68 },
  ]);
  amdFreeCashFlowYoy = await verified({ ticker: "AMD", metrics: ["freeCashFlow"] }, [
    { metric: "freeCashFlow", periodKey: "FY2026-Q3", measure: "yoy", value: -70.86 },
  ]);
  elfRevenue = await verified({ ticker: "ELF", metrics: ["revenue"], fiscalYear: 2027 }, [
    { metric: "revenue", periodKey: "FY2027-Q2", measure: "value", value: 520_816_000 },
  ]);
  amdMargin = await verified({ ticker: "AMD", metrics: ["grossMargin"] }, [
    { metric: "grossMargin", periodKey: "FY2026-Q3", measure: "value", value: 53.9 },
  ]);
});

describe("checkSummaryFormat", () => {
  const failing: readonly [string, string, string][] = [
    [
      "coma de miles y punto decimal (6.4)",
      "Los ingresos de SOFI del Q3 2026 fueron 1,385.10 millones de USD.",
      'número con separadores en inglés en el resumen: "1,385.10"',
    ],
    [
      "punto decimal en un porcentaje (6.4)",
      "Los ingresos de AMD crecieron 44.68% interanual.",
      'número con separadores en inglés en el resumen: "44.68"',
    ],
    [
      "monto sin pasar a millones (6.4)",
      "Los ingresos de ELF del Q2 FY2027 fueron 520.816.000 USD.",
      'monto con todas sus cifras en el resumen: "520.816.000" (va en millones o miles de millones)',
    ],
    [
      "monto sin separadores",
      "Los ingresos fueron 520816000 USD.",
      'monto con todas sus cifras en el resumen: "520816000" (va en millones o miles de millones)',
    ],
    [
      "billones",
      "Los ingresos de AMD fueron 13,38 billones de dólares.",
      '"billones" en el resumen: en español es un millón de millones; va "miles de millones"',
    ],
    [
      "billón",
      "Facturó más de un billón.",
      '"billón" en el resumen: en español es un millón de millones; va "miles de millones"',
    ],
    ["coma de miles sola", "Ganó 1,385 millones.", 'número con separadores en inglés en el resumen: "1,385"'],
  ];
  for (const [name, text, failure] of failing) {
    it(`falla: ${name}`, () => {
      assert.ok(checkSummaryFormat(text).includes(failure), checkSummaryFormat(text).join("\n"));
    });
  }

  const passing: readonly [string, string][] = [
    ["coma decimal y punto de miles", "Los ingresos de SOFI fueron 1.385,1 millones de USD."],
    ["miles de millones", "Los ingresos de AMD fueron 13,38 miles de millones de USD."],
    ["porcentaje y base", "Crecieron 44,68 % contra los 9.246 millones del Q3 2025."],
    [
      "fechas y períodos",
      "Es el Q2 del año fiscal 2027 (1 de julio al 30 de septiembre de 2026), FY2027-Q2.",
    ],
  ];
  for (const [name, text] of passing) {
    it(`pasa: ${name}`, () => {
      assert.deepEqual(checkSummaryFormat(text), []);
    });
  }
});

describe("readQuantities", () => {
  it("lee los números con unidad, escalados, con la tolerancia de la última cifra", () => {
    assert.deepEqual(readQuantities("13,38 miles de millones, 1.385,1 millones, 44,68 % y US$ 0,54"), [
      { text: "13,38 miles de millones", value: 13_380_000_000, tolerance: 5_000_000, percent: false },
      { text: "1.385,1 millones", value: 1_385_100_000, tolerance: 50_000, percent: false },
      { text: "44,68 %", value: 44.68, tolerance: 0.005, percent: true },
      { text: "US$ 0,54", value: 0.54, tolerance: 0.005, percent: false },
    ]);
  });

  it("ignora los enteros sin unidad: años, días, trimestres y conteos", () => {
    assert.deepEqual(
      readQuantities("Q2 del año fiscal 2027 (1 de julio al 30 de septiembre de 2026), FY2027-Q2, en 4 trimestres"),
      [],
    );
  });

  it("no lee los números en inglés (los atrapa el formato)", () => {
    assert.deepEqual(readQuantities("1,385.10 y 44.68%"), []);
  });
});

describe("checkSummaryBacking", () => {
  it('pasa: "1.385,1 millones" respaldado por los ingresos de SOFI', () => {
    assert.deepEqual(checkSummaryBacking("Los ingresos de SOFI fueron 1.385,1 millones de USD.", sofiRevenue), []);
  });

  it('pasa: "13,38 miles de millones" dentro del redondeo de 13.377 millones', () => {
    assert.deepEqual(checkSummaryBacking("Los ingresos de AMD fueron 13,38 miles de millones de USD.", amdRevenue), []);
  });

  it('pasa: "44,68 % contra los 9.246 millones del Q3 2025" (el crecimiento y su base)', () => {
    assert.deepEqual(
      checkSummaryBacking("Los ingresos crecieron 44,68 % contra los 9.246 millones del Q3 2025.", amdRevenueYoy),
      [],
    );
  });

  it("pasa: el valor actual de un crecimiento, aunque no esté citado aparte", () => {
    assert.deepEqual(checkSummaryBacking("Pasaron a 13.377 millones, un 44,68 % más.", amdRevenueYoy), []);
  });

  it('ignora "Q2 del año fiscal 2027 (1 de julio al 30 de septiembre de 2026)"', () => {
    assert.deepEqual(
      checkSummaryBacking(
        "En el Q2 del año fiscal 2027 (1 de julio al 30 de septiembre de 2026) los ingresos fueron 520,8 millones de USD.",
        elfRevenue,
      ),
      [],
    );
  });

  it("pasa: un crecimiento negativo escrito con palabras", () => {
    assert.deepEqual(checkSummaryBacking("El free cash flow cayó 70,86 % interanual.", amdFreeCashFlowYoy), []);
  });

  it('falla: "crecieron 4.131 millones" (una resta que ningún dato trae)', () => {
    assert.deepEqual(checkSummaryBacking("Los ingresos de AMD crecieron 4.131 millones, un 44,68 %.", amdRevenueYoy), [
      'número sin respaldo en el resumen: "4.131 millones" (no coincide con ningún dato verificado ni con los valores comparados de un crecimiento)',
    ]);
  });

  it("falla: un número fuera del redondeo con que está escrito", () => {
    assert.equal(checkSummaryBacking("Fueron 13,3 miles de millones.", amdRevenue).length, 1);
    assert.equal(checkSummaryBacking("Fueron 13.380 millones.", amdRevenue).length, 1);
  });

  it("falla: un porcentaje no se respalda con un monto ni al revés", () => {
    assert.equal(checkSummaryBacking("Fueron 44,68 millones.", amdRevenueYoy).length, 1);
    assert.equal(checkSummaryBacking("El margen bruto fue 53,9 millones.", amdMargin).length, 1);
    assert.deepEqual(checkSummaryBacking("El margen bruto fue 53,9 %.", amdMargin), []);
  });

  it("falla: un número con coma decimal sin unidad que no es de ningún dato", () => {
    assert.equal(checkSummaryBacking("El EPS fue 0,54.", amdRevenue).length, 1);
  });

  it("falla: un número con unidad sin ningún dato verificado", () => {
    assert.equal(checkSummaryBacking("Los ingresos fueron 163,4 millones de USD.", []).length, 1);
  });
});
