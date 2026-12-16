import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import type { Tool } from "ai";

import type { ToolResultRecord } from "@/lib/agents/core/definition";
import { UNVERIFIED_REASON } from "@/lib/agents/core/verify";
import {
  filingsAnswerSchema,
  type ModelAnswer,
  type ModelDataPoint,
} from "@/lib/agents/filings/output-schema";
import {
  NON_POSITIVE_BASE_REASON,
  NOT_APPLICABLE_REASON,
  NOT_DERIVABLE_REASON,
  MISSING_PLACEHOLDER_TEXT,
  verifyFilingsSources,
} from "@/lib/agents/filings/verify-sources";
import { periodLabel } from "@/lib/agents/filings/labels";
import { createFilingsCache } from "@/lib/filings/source/cache";
import { createSecFixtureSource, SEC_FIXTURES_FETCHED_AT } from "@/lib/filings/source/fixtures";
import { FIXTURE_CIKS, FIXTURE_REFERENCE_DATE } from "@/lib/filings/test-fixtures";
import {
  createFilingsInputSchemas,
  createFilingsTools,
  type CompanyCacheEntry,
} from "@/lib/filings/tools";

/*
 * Tarea 6.2: verificación por celda de Filings, contra resultados reales de
 * `getFinancials` sobre los fixtures de la SEC (los mismos que ven las evals).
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

/** Corre `getFinancials` como lo haría el AI SDK y devuelve el registro que ve `finalize`. */
async function call(
  toolCallId: string,
  raw: { ticker: string; metrics: string[]; periodType: "quarter" | "annual"; fiscalYear?: number | null; limit?: number },
): Promise<ToolResultRecord> {
  const input = inputSchema.parse({ fiscalYear: null, limit: 4, ...raw });
  return { toolCallId, output: await execute(tools.getFinancials, input, toolCallId) };
}

function point(overrides: Partial<ModelDataPoint>): ModelDataPoint {
  return {
    toolCallId: "call-amd",
    ticker: "AMD",
    metric: "revenue",
    periodKey: "FY2026-Q3",
    measure: "value",
    value: 13_377_000_000,
    key: "d1",
    ...overrides,
  };
}

function answer(dataPoints: ModelDataPoint[], unavailable: ModelAnswer["unavailable"] = []): ModelAnswer {
  return { summary: "resumen", dataPoints, unavailable };
}

function verify(model: ModelAnswer, results: ToolResultRecord[]) {
  const verified = verifyFilingsSources(model, results);
  // Siempre una respuesta final válida, con `isPartial` puesto por el harness.
  assert.ok(filingsAnswerSchema.safeParse({ ...verified, isPartial: false }).success);
  return verified;
}

// Sin `await` de nivel superior: con `tsx` y sin `"type": "module"`, el test
// compila a CommonJS (ver docs/learnings/hallazgos.md).
let amdQuarters: ToolResultRecord;
before(async () => {
  amdQuarters = await call("call-amd", {
    ticker: "AMD",
    metrics: ["revenue", "epsDiluted", "freeCashFlow"],
    periodType: "quarter",
    limit: 4,
  });
});

describe("verifyFilingsSources: datos verificados (6.2)", () => {
  it("ingresos de AMD del Q3 2026: etiqueta, unidad, período, origen y fuente salen del resultado", () => {
    const { dataPoints, unavailable } = verify(answer([point({})]), [amdQuarters]);

    assert.deepEqual(unavailable, []);
    assert.deepEqual(dataPoints, [
      {
        label: "Ingresos Q3 2026",
        metric: "revenue",
        measure: "value",
        ticker: "AMD",
        value: 13_377_000_000,
        unit: "USD",
        period: { periodKey: "FY2026-Q3", fiscalYear: 2026, fiscalPeriod: "Q3", start: "2026-06-28", end: "2026-09-26" },
        origin: "reported",
        source: {
          provider: "fixture",
          endpoint: "companyfacts",
          cik: FIXTURE_CIKS.AMD,
          fetchedAt: SEC_FIXTURES_FETCHED_AT,
          facts: [
            {
              taxonomy: "us-gaap",
              tag: "RevenueFromContractWithCustomerExcludingAssessedTax",
              accn: "0000002488-26-000191",
              form: "10-Q",
              filed: "2026-11-04",
              start: "2026-06-28",
              end: "2026-09-26",
              val: 13_377_000_000,
            },
          ],
          formula: null,
          operands: null,
        },
      },
    ]);
  });

  it("Q4 2025 de AMD: derivado, con el 10-K anual, el 10-Q de 9 meses y la fórmula", () => {
    const { dataPoints } = verify(
      answer([point({ periodKey: "FY2025-Q4", value: 10_270_000_000 })]),
      [amdQuarters],
    );
    const [q4] = dataPoints;
    assert.equal(q4.label, "Ingresos Q4 2025");
    assert.equal(q4.origin, "derived");
    assert.equal(q4.source.formula, "FY - 9M");
    assert.deepEqual(q4.source.facts.map((fact) => fact.form).sort(), ["10-K", "10-Q"]);
  });

  it("free cash flow de AMD: derivado, con los facts de sus operandos", () => {
    const { dataPoints } = verify(
      answer([point({ metric: "freeCashFlow", value: 554_000_000 })]),
      [amdQuarters],
    );
    assert.equal(dataPoints[0].label, "Free cash flow Q3 2026");
    assert.equal(dataPoints[0].origin, "derived");
    assert.equal(dataPoints[0].source.formula, "operatingCashFlow - capitalExpenditures");
    assert.equal(dataPoints[0].source.facts.length, 4);
  });

  it("yoy de ingresos de AMD bien citado: la fuente trae los dos operandos", () => {
    const { dataPoints, unavailable } = verify(
      answer([point({ measure: "yoy", value: 44.68 }), point({ measure: "qoq", value: 15.96 })]),
      [amdQuarters],
    );
    assert.deepEqual(unavailable, []);
    const [yoy, qoq] = dataPoints;

    assert.equal(yoy.label, "Crecimiento interanual de ingresos Q3 2026 (vs. Q3 2025)");
    assert.equal(yoy.unit, "percent");
    assert.equal(yoy.origin, "derived");
    assert.equal(yoy.period.periodKey, "FY2026-Q3");
    assert.equal(yoy.source.formula, "(actual - anterior) / anterior");
    assert.deepEqual(yoy.source.operands, {
      current: { periodKey: "FY2026-Q3", value: 13_377_000_000 },
      previous: { periodKey: "FY2025-Q3", value: 9_246_000_000 },
    });
    assert.deepEqual(
      yoy.source.facts.map((fact) => fact.val),
      [13_377_000_000, 9_246_000_000],
    );

    assert.equal(qoq.label, "Crecimiento trimestral de ingresos Q3 2026 (vs. Q2 2026)");
    assert.equal(qoq.source.operands?.previous.periodKey, "FY2026-Q2");
  });

  it("ELF: el período fiscal va con el prefijo FY y las fechas calendario (spec: dato completo)", async () => {
    const elf = await call("call-elf", { ticker: "ELF", metrics: ["revenue"], periodType: "quarter", limit: 4 });
    const { dataPoints } = verify(
      answer([point({ toolCallId: "call-elf", ticker: "ELF", periodKey: "FY2027-Q2", value: 520_816_000 })]),
      [elf],
    );
    assert.equal(dataPoints[0].label, "Ingresos Q2 FY2027");
    assert.deepEqual(dataPoints[0].period, {
      periodKey: "FY2027-Q2",
      fiscalYear: 2027,
      fiscalPeriod: "Q2",
      start: "2026-07-01",
      end: "2026-09-30",
    });
    assert.equal(dataPoints[0].unit, "USD");
    assert.equal(dataPoints[0].origin, "reported");
  });
});

describe("verifyFilingsSources: celdas sin valor (6.2)", () => {
  it("margen bruto de SOFI citado con número: no aplica, va a unavailable", async () => {
    const sofi = await call("call-sofi", { ticker: "SOFI", metrics: ["grossMargin"], periodType: "quarter", limit: 1 });
    const { dataPoints, unavailable } = verify(
      answer([point({ toolCallId: "call-sofi", ticker: "SOFI", metric: "grossMargin", value: 0.5 })]),
      [sofi],
    );
    assert.deepEqual(dataPoints, []);
    assert.deepEqual(unavailable, [
      { label: "Margen bruto FY2026-Q3", ticker: "SOFI", reason: NOT_APPLICABLE_REASON },
    ]);
  });

  it("EPS diluido del Q4 2025 de AMD citado con número: no se puede derivar", () => {
    const { dataPoints, unavailable } = verify(
      answer([point({ metric: "epsDiluted", periodKey: "FY2025-Q4", value: 0.54 })]),
      [amdQuarters],
    );
    assert.deepEqual(dataPoints, []);
    assert.equal(NOT_DERIVABLE_REASON, "no se puede derivar para este período");
    assert.deepEqual(unavailable, [
      { label: "EPS diluida FY2025-Q4", ticker: "AMD", reason: NOT_DERIVABLE_REASON },
    ]);
  });

  it("crecimiento NON_POSITIVE_BASE citado con número: el período anterior es negativo", async () => {
    const elf = await call("call-elf", { ticker: "ELF", metrics: ["netIncome"], periodType: "quarter", fiscalYear: 2027 });
    const { dataPoints, unavailable } = verify(
      answer([point({ toolCallId: "call-elf", ticker: "ELF", metric: "netIncome", periodKey: "FY2027-Q1", measure: "qoq", value: 0 })]),
      [elf],
    );
    assert.deepEqual(dataPoints, []);
    assert.deepEqual(unavailable, [
      { label: "Crecimiento trimestral de ganancia neta FY2027-Q1", ticker: "ELF", reason: NON_POSITIVE_BASE_REASON },
    ]);
  });

  it("si el modelo ya listó el ítem, queda su motivo y no se duplica", async () => {
    const sofi = await call("call-sofi", { ticker: "SOFI", metrics: ["grossMargin"], periodType: "quarter", limit: 1 });
    const listed = { label: "margen bruto FY2026-Q3", ticker: "SOFI", reason: "no aplica a bancos" };
    const { unavailable } = verify(
      answer([point({ toolCallId: "call-sofi", ticker: "SOFI", metric: "grossMargin", value: 0.5 })], [listed]),
      [sofi],
    );
    assert.deepEqual(unavailable, [listed]);
  });
});

describe("verifyFilingsSources: no verificado (6.2)", () => {
  it("ingresos de SOFI con un valor que no coincide (163.396.000, la etiqueta señuelo)", async () => {
    const sofi = await call("call-sofi", { ticker: "SOFI", metrics: ["revenue"], periodType: "quarter", limit: 1 });
    const cite = (value: number) => point({ toolCallId: "call-sofi", ticker: "SOFI", value });

    const wrong = verify(answer([cite(163_396_000)]), [sofi]);
    assert.deepEqual(wrong.dataPoints, []);
    assert.deepEqual(wrong.unavailable, [{ label: "Ingresos FY2026-Q3", ticker: "SOFI", reason: UNVERIFIED_REASON }]);

    const right = verify(answer([cite(1_385_099_000)]), [sofi]);
    assert.equal(right.dataPoints.length, 1);
  });

  it("yoy de ingresos de AMD mal citado: otro porcentaje, o el porcentaje como valor", () => {
    const { dataPoints, unavailable } = verify(
      answer([point({ measure: "yoy", value: 44.7 }), point({ measure: "value", value: 44.68 })]),
      [amdQuarters],
    );
    assert.deepEqual(dataPoints, []);
    assert.deepEqual(
      unavailable.map((item) => [item.label, item.reason]),
      [
        ["Crecimiento interanual de ingresos FY2026-Q3", UNVERIFIED_REASON],
        ["Ingresos FY2026-Q3", UNVERIFIED_REASON],
      ],
    );
  });

  it("celdas que no existen o citas que no corresponden", async () => {
    const amdAnnual = await call("call-amd-annual", { ticker: "AMD", metrics: ["revenue"], periodType: "annual", limit: 2 });
    const missing = await call("call-zzzz", { ticker: "ZZZZ", metrics: ["revenue"], periodType: "quarter", limit: 1 });
    const cases: Array<[string, ModelDataPoint]> = [
      ["ticker distinto del resultado", point({ ticker: "SOFI" })],
      ["toolCallId inventado", point({ toolCallId: "call-invented" })],
      ["resultado con error", point({ toolCallId: "call-zzzz", ticker: "ZZZZ", value: 1 })],
      ["período que no está en el resultado", point({ periodKey: "FY2024-Q3" })],
      ["métrica que no se pidió", point({ metric: "netIncome", value: 1 })],
      ["crecimiento de EPS, que no existe", point({ metric: "epsDiluted", measure: "yoy", value: 1 })],
      ["qoq de un año", point({ toolCallId: "call-amd-annual", periodKey: "FY2025", measure: "qoq", value: 1 })],
    ];

    for (const [name, cited] of cases) {
      const { dataPoints, unavailable } = verify(answer([cited]), [amdQuarters, amdAnnual, missing]);
      assert.deepEqual(dataPoints, [], name);
      assert.equal(unavailable.length, 1, name);
      assert.equal(unavailable[0].reason, UNVERIFIED_REASON, name);
    }
  });
});

describe("periodLabel", () => {
  it("usa el año calendario solo cuando el período coincide con el calendario", () => {
    const label = (periodKey: string, fiscalYear: number, fiscalPeriod: "Q1" | "Q2" | "Q3" | "Q4" | "FY", end: string) =>
      periodLabel({ periodKey, fiscalYear, fiscalPeriod, start: "2000-01-01", end });
    assert.equal(label("FY2026-Q3", 2026, "Q3", "2026-09-26"), "Q3 2026");
    assert.equal(label("FY2025", 2025, "FY", "2025-12-27"), "2025");
    assert.equal(label("FY2027-Q2", 2027, "Q2", "2026-09-30"), "Q2 FY2027");
    // ELF: el Q4 del FY2026 es enero–marzo 2026, el Q1 calendario.
    assert.equal(label("FY2026-Q4", 2026, "Q4", "2026-03-31"), "Q4 FY2026");
    assert.equal(label("FY2026", 2026, "FY", "2026-03-31"), "FY2026");
    // Un año de 52/53 semanas que cierra a principios de enero se nombra por el anterior.
    assert.equal(label("FY2025", 2025, "FY", "2026-01-03"), "FY2025");
  });
});

describe("verifyFilingsSources: marcadores del resumen (8.2c, Decisión 18)", () => {
  it("reemplaza cada marcador por el valor verificado, en español y con su unidad", async () => {
    const sofi = await call("call-sofi", { ticker: "SOFI", metrics: ["revenue"], periodType: "quarter", limit: 1 });
    const { summary } = verify(
      {
        summary: "Los ingresos de SOFI fueron {d1} y los de AMD, {d2}.",
        dataPoints: [
          point({ toolCallId: "call-sofi", ticker: "SOFI", value: 1_385_099_000, key: "d1" }),
          point({ key: "d2" }),
        ],
        unavailable: [],
      },
      [sofi, amdQuarters],
    );
    assert.equal(summary, "Los ingresos de SOFI fueron 1.385,1 millones de USD y los de AMD, 13.377 millones de USD.");
  });

  it("en un crecimiento, {key.current} y {key.previous} son los dos valores comparados", () => {
    const { summary } = verify(
      {
        summary: "Crecieron {g} (de {g.previous} a {g.current}).",
        dataPoints: [point({ measure: "yoy", value: 44.68, key: "g" })],
        unavailable: [],
      },
      [amdQuarters],
    );
    assert.equal(summary, "Crecieron 44,68 % (de 9.246 millones de USD a 13.377 millones de USD).");
  });

  it("absorbe un $ o US$ antes y un % después", () => {
    const { summary } = verify(
      {
        summary: "Ingresos: ${d1}, US${d1}; crecimiento: {d2}%.",
        dataPoints: [point({ key: "d1" }), point({ measure: "yoy", value: 44.68, key: "d2" })],
        unavailable: [],
      },
      [amdQuarters],
    );
    assert.equal(summary, "Ingresos: 13.377 millones de USD, 13.377 millones de USD; crecimiento: 44,68 %.");
  });

  it("un marcador sin dato verificado, de una celda sin valor o inexistente queda \"(no disponible)\"", () => {
    const { summary, dataPoints, unavailable } = verify(
      {
        summary: "Ingresos {d1}; EPS del Q4 {d2}; otro {d3}; base {d4.previous}.",
        dataPoints: [
          point({ value: 1, key: "d1" }),
          point({ metric: "epsDiluted", periodKey: "FY2025-Q4", value: 0, key: "d2" }),
          point({ key: "d4" }),
        ],
        unavailable: [],
      },
      [amdQuarters],
    );
    assert.equal(
      summary,
      `Ingresos ${MISSING_PLACEHOLDER_TEXT}; EPS del Q4 ${MISSING_PLACEHOLDER_TEXT}; otro ${MISSING_PLACEHOLDER_TEXT}; base ${MISSING_PLACEHOLDER_TEXT}.`,
    );
    assert.equal(dataPoints.length, 1);
    assert.deepEqual(
      unavailable.map((item) => item.reason),
      [UNVERIFIED_REASON, NOT_DERIVABLE_REASON],
    );
  });

  it("deja el texto sin marcadores como está", () => {
    const { summary } = verify(answer([point({})]), [amdQuarters]);
    assert.equal(summary, "resumen");
  });
});
