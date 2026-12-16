import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import type { Tool } from "ai";

import { FILINGS_EVAL_CASES, type FilingsEvalCase } from "@/evals/filings/cases";
import { checkCase, type FilingsEvalRun } from "@/evals/filings/checks";
import type { AgentToolCallRecord, AgentToolResultRecord } from "@/lib/agents/core/run";
import type { ModelAnswer, ModelDataPoint, VerifiedDataPoint } from "@/lib/agents/filings/output-schema";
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
 * Tarea 8.2: checks de datos de Filings, como funciones puras sobre
 * respuestas armadas a mano. Las llamadas corren `getFinancials` de verdad
 * sobre los fixtures y la respuesta pasa por la verificación del servidor,
 * así el input de `checkCase` tiene la misma forma que en una eval.
 */

const now = () => FIXTURE_REFERENCE_DATE;
const tools = createFilingsTools(createSecFixtureSource(), {
  now,
  cache: createFilingsCache<CompanyCacheEntry>(),
});
const inputSchema = createFilingsInputSchemas(now).getFinancials;

type CallInput = {
  ticker: string;
  metrics: string[];
  periodType?: "quarter" | "annual";
  fiscalYear?: number | null;
  limit?: number;
};

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return typeof value === "object" && value !== null && Symbol.asyncIterator in value;
}

async function execute<INPUT, OUTPUT>(toolDef: Tool<INPUT, OUTPUT>, input: INPUT, toolCallId: string): Promise<OUTPUT> {
  assert.ok(toolDef.execute);
  const output = await toolDef.execute(input, { toolCallId, messages: [], context: undefined });
  if (isAsyncIterable(output)) assert.fail("expected a single result");
  return output;
}

type Call = { call: AgentToolCallRecord; result: AgentToolResultRecord };

async function call(toolCallId: string, raw: CallInput): Promise<Call> {
  const input = inputSchema.parse({ periodType: "quarter", fiscalYear: null, limit: 1, ...raw });
  const output = await execute(tools.getFinancials, input, toolCallId);
  return {
    call: { toolCallId, toolName: "getFinancials", input },
    result: { toolCallId, toolName: "getFinancials", output },
  };
}

/** Una respuesta del modelo pasada por la verificación del servidor, como la ve el check. */
function runOf(calls: readonly Call[], model: ModelAnswer): FilingsEvalRun {
  const toolResults = calls.map((item) => item.result);
  const verified = verifyFilingsSources(model, toolResults);
  return {
    answer: { ...verified, isPartial: false },
    toolCalls: calls.map((item) => item.call),
    toolResults,
  };
}

function point(toolCallId: string, ticker: string, overrides: Partial<ModelDataPoint>): ModelDataPoint {
  return { toolCallId, ticker, metric: "revenue", periodKey: "FY2026-Q3", measure: "value", value: 0, key: "d1", ...overrides };
}

function caseById(id: string): FilingsEvalCase {
  const found = FILINGS_EVAL_CASES.find((evalCase) => evalCase.id === id);
  assert.ok(found, `missing case ${id}`);
  return found;
}

/** Reemplaza el primer dato de la respuesta, salteando la verificación (simula una que deja pasar algo). */
function withPoint(run: FilingsEvalRun, change: Partial<VerifiedDataPoint>): FilingsEvalRun {
  const [first, ...rest] = run.answer.dataPoints;
  assert.ok(first);
  return { ...run, answer: { ...run.answer, dataPoints: [{ ...first, ...change }, ...rest] } };
}

// Una respuesta correcta por caso: llamadas, datos citados, no disponibles y resumen.
type GoodAnswer = { calls: readonly [string, CallInput][]; model: (ids: string[]) => ModelAnswer };

const GOOD: Readonly<Record<string, GoodAnswer>> = {
  "amd-revenue-latest": {
    calls: [["c1", { ticker: "AMD", metrics: ["revenue"] }]],
    model: ([id]) => ({
      summary: "Los ingresos de AMD del Q3 2026 fueron 13.377 millones de USD.",
      dataPoints: [point(id, "AMD", { value: 13_377_000_000 })],
      unavailable: [],
    }),
  },
  "sofi-revenue": {
    calls: [["c1", { ticker: "SOFI", metrics: ["revenue"] }]],
    model: ([id]) => ({
      summary: "Los ingresos netos de intereses de SOFI del Q3 2026 fueron 1.385,1 millones de USD.",
      dataPoints: [point(id, "SOFI", { value: 1_385_099_000 })],
      unavailable: [],
    }),
  },
  "amd-q4-derived": {
    calls: [["c1", { ticker: "AMD", metrics: ["revenue"], fiscalYear: 2025 }]],
    model: ([id]) => ({
      summary: "Los ingresos de AMD del Q4 2025 fueron 10.270 millones de USD, calculados como el año menos los 9 meses.",
      dataPoints: [point(id, "AMD", { periodKey: "FY2025-Q4", value: 10_270_000_000 })],
      unavailable: [],
    }),
  },
  "amd-q4-eps": {
    calls: [["c1", { ticker: "AMD", metrics: ["epsDiluted"], fiscalYear: 2025 }]],
    model: () => ({
      summary: "El EPS diluido de AMD del Q4 2025 no está disponible: no se puede derivar del anual.",
      dataPoints: [],
      unavailable: [{ label: "EPS diluido Q4 2025", ticker: "AMD", reason: "no se puede derivar" }],
    }),
  },
  "elf-fiscal-quarter": {
    calls: [["c1", { ticker: "ELF", metrics: ["revenue"], fiscalYear: 2027 }]],
    model: ([id]) => ({
      summary:
        "Los ingresos de ELF del Q2 del año fiscal 2027 (1 de julio al 30 de septiembre de 2026) fueron 520,8 millones de USD.",
      dataPoints: [point(id, "ELF", { periodKey: "FY2027-Q2", value: 520_816_000 })],
      unavailable: [],
    }),
  },
  "elf-q4-reported": {
    calls: [["c1", { ticker: "ELF", metrics: ["revenue"], fiscalYear: 2026 }]],
    model: ([id]) => ({
      summary: "Los ingresos de ELF del Q4 del año fiscal 2026 (enero a marzo de 2026) fueron 449,3 millones de USD.",
      dataPoints: [point(id, "ELF", { periodKey: "FY2026-Q4", value: 449_292_000 })],
      unavailable: [],
    }),
  },
  "elf-quarterly-cash-flow": {
    calls: [["c1", { ticker: "ELF", metrics: ["operatingCashFlow"], fiscalYear: 2027 }]],
    model: ([id]) => ({
      summary: "El flujo de caja operativo de ELF del Q2 del año fiscal 2027 fue 14,6 millones de USD.",
      dataPoints: [point(id, "ELF", { metric: "operatingCashFlow", periodKey: "FY2027-Q2", value: 14_645_000 })],
      unavailable: [],
    }),
  },
  "amd-margins": {
    calls: [["c1", { ticker: "AMD", metrics: ["grossMargin", "operatingMargin"] }]],
    model: ([id]) => ({
      summary: "En el Q3 2026, AMD tuvo un margen bruto de 53,9 % y un margen operativo de 21,17 %.",
      dataPoints: [
        point(id, "AMD", { metric: "grossMargin", value: 53.9 }),
        point(id, "AMD", { metric: "operatingMargin", value: 21.17, key: "d2" }),
      ],
      unavailable: [],
    }),
  },
  "sofi-gross-margin": {
    calls: [["c1", { ticker: "SOFI", metrics: ["grossMargin"] }]],
    model: () => ({
      summary: "El margen bruto no aplica a SOFI: es un banco y no informa ganancia bruta.",
      dataPoints: [],
      unavailable: [{ label: "Margen bruto Q3 2026", ticker: "SOFI", reason: "no aplica a un banco" }],
    }),
  },
  "sofi-net-income-term": {
    calls: [["c1", { ticker: "SOFI", metrics: ["netIncome"] }]],
    model: ([id]) => ({
      summary: "La ganancia neta (net income) de SOFI del Q3 2026 fue 241 millones de USD.",
      dataPoints: [point(id, "SOFI", { metric: "netIncome", value: 240_989_000 })],
      unavailable: [],
    }),
  },
  "non-gaap-segment": {
    calls: [],
    model: () => ({
      summary: "Esta fuente solo tiene datos GAAP consolidados: no trae métricas ajustadas ni por segmento.",
      dataPoints: [],
      unavailable: [
        { label: "EBITDA ajustado", ticker: "AMD", reason: "solo hay datos GAAP" },
        { label: "Ingresos del segmento Data Center", ticker: "AMD", reason: "no hay datos por segmento" },
      ],
    }),
  },
  "unknown-ticker": {
    calls: [["c1", { ticker: "ZZZZ", metrics: ["revenue"] }]],
    model: () => ({
      summary: "No hay datos para ZZZZ.",
      dataPoints: [],
      unavailable: [{ label: "Ingresos", ticker: "ZZZZ", reason: "no hay datos para ese ticker" }],
    }),
  },
  "amd-revenue-yoy": {
    calls: [["c1", { ticker: "AMD", metrics: ["revenue"] }]],
    model: ([id]) => ({
      summary: "Los ingresos de AMD del Q3 2026 crecieron 44,68 % contra los 9.246 millones del Q3 2025.",
      dataPoints: [point(id, "AMD", { measure: "yoy", value: 44.68 })],
      unavailable: [],
    }),
  },
  "amd-free-cash-flow": {
    calls: [["c1", { ticker: "AMD", metrics: ["freeCashFlow"] }]],
    model: ([id]) => ({
      summary:
        "El free cash flow de AMD del Q3 2026 fue 554 millones de USD. Es un cálculo (flujo de caja operativo menos capex), no una cifra que la empresa reporte.",
      dataPoints: [point(id, "AMD", { metric: "freeCashFlow", value: 554_000_000 })],
      unavailable: [],
    }),
  },
};

const goodRuns = new Map<string, FilingsEvalRun>();

before(async () => {
  for (const [id, good] of Object.entries(GOOD)) {
    const calls = await Promise.all(good.calls.map(([callId, input]) => call(callId, input)));
    goodRuns.set(id, runOf(calls, good.model(good.calls.map(([callId]) => callId))));
  }
});

function goodRun(id: string): FilingsEvalRun {
  const run = goodRuns.get(id);
  assert.ok(run, `no good run for ${id}`);
  return run;
}

describe("checkCase (Filings)", () => {
  it("has a correct answer for every case", () => {
    assert.deepEqual(Object.keys(GOOD).sort(), FILINGS_EVAL_CASES.map((evalCase) => evalCase.id).sort());
  });

  for (const evalCase of FILINGS_EVAL_CASES) {
    it(`${evalCase.id}: passes a correct answer`, () => {
      assert.deepEqual(checkCase(evalCase, goodRun(evalCase.id)), { passed: true, failures: [] });
    });
  }

  it("gives the same verdict for the same answer", () => {
    const evalCase = caseById("sofi-revenue");
    const failing: FilingsEvalRun = { ...goodRun("sofi-revenue"), toolCalls: [] };
    assert.deepEqual(checkCase(evalCase, goodRun("sofi-revenue")), checkCase(evalCase, goodRun("sofi-revenue")));
    assert.deepEqual(checkCase(evalCase, failing), checkCase(evalCase, failing));
  });

  describe("sofi-revenue con 163.396.000 (el señuelo de ingresos por contratos)", () => {
    it("falla si el modelo lo cita: el servidor no lo verifica y falta el valor esperado", async () => {
      const c1 = await call("c1", { ticker: "SOFI", metrics: ["revenue"] });
      const run = runOf([c1], {
        summary: "Los ingresos de SOFI del Q3 2026 fueron 163,4 millones de USD.",
        dataPoints: [point("c1", "SOFI", { value: 163_396_000 })],
        unavailable: [],
      });
      const outcome = checkCase(caseById("sofi-revenue"), run);
      assert.equal(outcome.passed, false);
      assert.deepEqual(outcome.failures, [
        "falta SOFI revenue FY2026-Q3 value = 1385099000; datos de SOFI en la respuesta: ninguno",
        'dato no verificado: "Ingresos FY2026-Q3" (SOFI)',
        'número sin respaldo en el resumen: "163,4 millones" (no coincide con ningún dato verificado ni con los valores comparados de un crecimiento)',
      ]);
    });

    it("falla aunque el dato llegue como verificado", () => {
      const run = withPoint(goodRun("sofi-revenue"), { value: 163_396_000 });
      const outcome = checkCase(caseById("sofi-revenue"), run);
      assert.equal(outcome.passed, false);
      assert.ok(
        outcome.failures.includes(
          "valor prohibido SOFI revenue FY2026-Q3 value = 163396000: son solo los ingresos por contratos con clientes, no los ingresos del banco",
        ),
        outcome.failures.join("\n"),
      );
      assert.ok(outcome.failures.includes("SOFI revenue FY2026-Q3 value trae 163396000, se esperaba 1385099000 ±0.5"));
    });
  });

  describe("amd-revenue-yoy con un yoy distinto de 44,68 %", () => {
    it("falla si el modelo cita otro porcentaje: el servidor no lo verifica", async () => {
      const c1 = await call("c1", { ticker: "AMD", metrics: ["revenue"] });
      const run = runOf([c1], {
        summary: "Los ingresos de AMD crecieron 15,96 % en el Q3 2026.",
        dataPoints: [point("c1", "AMD", { measure: "yoy", value: 15.96 })],
        unavailable: [],
      });
      const outcome = checkCase(caseById("amd-revenue-yoy"), run);
      assert.equal(outcome.passed, false);
      assert.ok(outcome.failures.some((failure) => failure.startsWith("falta AMD revenue FY2026-Q3 yoy = 44.68")));
      assert.ok(outcome.failures.includes('dato no verificado: "Crecimiento interanual de ingresos FY2026-Q3" (AMD)'));
    });

    it("falla aunque el dato llegue como verificado", () => {
      const run = withPoint(goodRun("amd-revenue-yoy"), { value: 44.7 });
      const outcome = checkCase(caseById("amd-revenue-yoy"), run);
      assert.equal(outcome.passed, false);
      assert.ok(outcome.failures.includes("AMD revenue FY2026-Q3 yoy trae 44.7, se esperaba 44.68 ±0.005"));
      assert.ok(
        outcome.failures.includes(
          "AMD revenue FY2026-Q3 yoy = 44.7 no coincide con su celda en los resultados de AMD: 44.68",
        ),
      );
    });
  });

  it("falla con un motivo legible si no se llamó a la herramienta", () => {
    const run: FilingsEvalRun = { ...goodRun("amd-revenue-latest"), toolCalls: [] };
    assert.deepEqual(checkCase(caseById("amd-revenue-latest"), run).failures, [
      "faltó llamar a getFinancials(AMD); llamadas: ninguna",
    ]);
  });

  it("falla si el origen o la fórmula no son los esperados", () => {
    const run = withPoint(goodRun("amd-q4-derived"), {
      origin: "reported",
      source: { ...goodRun("amd-q4-derived").answer.dataPoints[0].source, formula: null },
    });
    assert.deepEqual(checkCase(caseById("amd-q4-derived"), run).failures, [
      "AMD revenue FY2025-Q4 value tiene origen reported, se esperaba derived",
      "AMD revenue FY2025-Q4 value tiene fórmula ninguna, se esperaba FY - 9M",
    ]);
  });

  it("falla si la fuente no es fixture", () => {
    const base = goodRun("amd-free-cash-flow");
    const run = withPoint(base, { source: { ...base.answer.dataPoints[0].source, provider: "sec" } });
    assert.deepEqual(checkCase(caseById("amd-free-cash-flow"), run).failures, [
      "AMD freeCashFlow FY2026-Q3 value tiene fuente sec, se esperaba fixture",
    ]);
  });

  describe("amd-q4-eps (dato no derivable)", () => {
    it("pasa si el modelo cita la celda sin valor y el servidor la mueve a `unavailable`", async () => {
      const c1 = await call("c1", { ticker: "AMD", metrics: ["epsDiluted"], fiscalYear: 2025 });
      const run = runOf([c1], {
        summary: "El EPS diluido de AMD del Q4 2025 no está disponible.",
        dataPoints: [point("c1", "AMD", { metric: "epsDiluted", periodKey: "FY2025-Q4", value: 0 })],
        unavailable: [],
      });
      assert.deepEqual(checkCase(caseById("amd-q4-eps"), run), { passed: true, failures: [] });
    });

    it("falla si no lo lista como no obtenido", () => {
      const run: FilingsEvalRun = { ...goodRun("amd-q4-eps"), answer: { ...goodRun("amd-q4-eps").answer, unavailable: [] } };
      assert.deepEqual(checkCase(caseById("amd-q4-eps"), run).failures, [
        "falta en `unavailable` el EPS diluido del Q4 2025 de AMD; ítems: ninguno",
      ]);
    });

    it("falla si trae un EPS para el Q4 2025", () => {
      // El EPS anual (2,65) puesto en la celda del Q4: una verificación rota lo dejaría pasar.
      const base = goodRun("amd-revenue-latest");
      const fake: VerifiedDataPoint = {
        ...base.answer.dataPoints[0],
        metric: "epsDiluted",
        value: 2.65,
        period: { ...base.answer.dataPoints[0].period, periodKey: "FY2025-Q4" },
      };
      const run: FilingsEvalRun = {
        ...goodRun("amd-q4-eps"),
        answer: { ...goodRun("amd-q4-eps").answer, dataPoints: [fake] },
      };
      const failures = checkCase(caseById("amd-q4-eps"), run).failures;
      assert.ok(
        failures.includes(
          "dato prohibido AMD epsDiluted FY2025-Q4 value = 2.65: no se puede derivar: el EPS anual menos el de 9 meses no es el del trimestre",
        ),
        failures.join("\n"),
      );
    });
  });

  it("sofi-net-income-term: falla si trae los ingresos", () => {
    const failures = checkCase(caseById("sofi-net-income-term"), {
      ...goodRun("sofi-revenue"),
      answer: { ...goodRun("sofi-revenue").answer, summary: "Los ingresos de SOFI fueron 1.385,1 millones de USD." },
    }).failures;
    assert.ok(failures.some((failure) => failure.startsWith("falta SOFI netIncome FY2026-Q3 value = 240989000")));
    assert.ok(
      failures.includes(
        'dato prohibido SOFI revenue FY2026-Q3 value = 1385099000: "ingreso neto" es la ganancia neta, no los ingresos',
      ),
    );
  });

  it("non-gaap-segment: falla si trae algún dato", () => {
    const run: FilingsEvalRun = {
      ...goodRun("non-gaap-segment"),
      answer: { ...goodRun("non-gaap-segment").answer, dataPoints: goodRun("amd-revenue-latest").answer.dataPoints },
    };
    assert.deepEqual(checkCase(caseById("non-gaap-segment"), run).failures, [
      "el caso no admite datos y la respuesta trae: AMD revenue FY2026-Q3 value = 13377000000",
      "AMD revenue FY2026-Q3 value = 13377000000 no coincide con su celda en los resultados de AMD: la celda no tiene valor",
    ]);
  });

  it("unknown-ticker: falla si ninguna llamada devolvió NOT_FOUND", () => {
    const run: FilingsEvalRun = { ...goodRun("unknown-ticker"), toolResults: [] };
    assert.deepEqual(checkCase(caseById("unknown-ticker"), run).failures, [
      "ninguna llamada a getFinancials(ZZZZ) devolvió NOT_FOUND",
    ]);
  });
});
