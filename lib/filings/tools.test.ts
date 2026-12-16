import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generateText, type Tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";

import { toolErrorFromInputIssues, toolError, type ToolError } from "@/lib/tools/errors";
import type { Clock } from "@/lib/tools/clock";
import { tickerSchema } from "@/lib/tools/ticker";
import { financialsResultSchema, type FinancialsData, type FinancialsResult } from "@/lib/filings/schemas";
import { createFilingsCache } from "@/lib/filings/source/cache";
import { createSecFixtureSource } from "@/lib/filings/source/fixtures";
import { cikSchema, type Cik, type FilingsSource, type SourceResult } from "@/lib/filings/source/types";
import { FIXTURE_CIKS, FIXTURE_REFERENCE_DATE, loadFixtureBody } from "@/lib/filings/test-fixtures";
import {
  createFilingsInputSchemas,
  createFilingsTools,
  getSharedFilingsCache,
  toModelView,
  type CompanyCacheEntry,
  type FinancialsInput,
} from "@/lib/filings/tools";

/*
 * Tests de `getFinancials` (tareas 5.1 y 5.2) contra la fuente de fixtures.
 *
 * - Cada test crea su caché (salvo el de la caché compartida), así no depende
 *   del orden.
 * - El input se arma con el mismo esquema que usa el AI SDK antes de llamar a
 *   `execute`; los inputs inválidos se prueban contra el esquema y, de punta a
 *   punta, con un modelo simulado que hace la llamada.
 */

// --- Helpers ------------------------------------------------------------------

const referenceClock: Clock = () => FIXTURE_REFERENCE_DATE;

const NU_CIK = cikSchema.parse(1691493);
const MISSING_CIK = cikSchema.parse(9999999);

/** Cuerpo con la forma de NU: IFRS y 20-F, sin nada que la plantilla use. */
const NU_BODY = {
  cik: "0001691493",
  entityName: "Nu Holdings Ltd.",
  facts: {
    "ifrs-full": {
      Revenue: {
        units: {
          USD: [{ start: "2025-01-01", end: "2025-12-31", val: 11_000_000_000, accn: "a", form: "20-F", filed: "2026-04-01" }],
        },
      },
    },
  },
};

type Overrides = {
  companyFacts?: (cik: Cik) => Promise<SourceResult<unknown>> | undefined;
};

/**
 * La fuente de fixtures con dos empresas más en el mapa (NU y una sin
 * companyfacts) y la posibilidad de reemplazar companyfacts. Cuenta los
 * pedidos para comprobar la caché y que un input inválido no llega a la fuente.
 */
function countingSource(overrides: Overrides = {}) {
  const base = createSecFixtureSource();
  const calls = { tickerMap: 0, companyFacts: 0 };
  const source: FilingsSource = {
    provider: base.provider,
    async tickerMap() {
      calls.tickerMap += 1;
      const map = await base.tickerMap();
      if (!map.ok) return map;
      const extended = new Map(map.data);
      extended.set(tickerSchema.parse("NU"), { ticker: tickerSchema.parse("NU"), cik: NU_CIK, name: "Nu Holdings Ltd." });
      extended.set(tickerSchema.parse("GONE"), { ticker: tickerSchema.parse("GONE"), cik: MISSING_CIK, name: "Gone Inc" });
      return { ...map, data: extended };
    },
    async companyFacts(cik) {
      calls.companyFacts += 1;
      const replaced = overrides.companyFacts?.(cik);
      if (replaced) return replaced;
      if (cik === NU_CIK) {
        return { ok: true, data: NU_BODY, provider: "fixture", fetchedAt: "2026-12-10T15:33:49.948Z" };
      }
      return base.companyFacts(cik);
    },
  };
  return { source, calls };
}

function toolsFor(source: FilingsSource, now: Clock = referenceClock, cache = createFilingsCache<CompanyCacheEntry>()) {
  return createFilingsTools(source, { now, cache });
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return typeof value === "object" && value !== null && Symbol.asyncIterator in value;
}

/** Ejecuta la herramienta como lo haría el AI SDK, con opciones mínimas. */
async function run<INPUT, OUTPUT>(toolDef: Tool<INPUT, OUTPUT>, input: INPUT): Promise<OUTPUT> {
  assert.ok(toolDef.execute, "the tool must define execute");
  const output = await toolDef.execute(input, { toolCallId: "call-1", messages: [], context: undefined });
  if (isAsyncIterable(output)) assert.fail("expected a single result, not a stream");
  return output;
}

const schemas = createFilingsInputSchemas(referenceClock);

/** Input ya validado, como lo recibe `execute`. */
function input(raw: {
  ticker: string;
  metrics: string[];
  periodType: "quarter" | "annual";
  fiscalYear?: number | null;
  limit?: number;
}): FinancialsInput {
  return schemas.getFinancials.parse({ fiscalYear: null, limit: 4, ...raw });
}

function dataOf(result: FinancialsResult): FinancialsData {
  assert.ok(result.ok, `expected success, got ${JSON.stringify(result)}`);
  assert.equal(financialsResultSchema.safeParse(result).success, true, "the result must match its schema");
  return result.data;
}

function errorOf(result: FinancialsResult): ToolError {
  assert.equal(result.ok, false, `expected an error, got ${JSON.stringify(result).slice(0, 300)}`);
  assert.ok(!result.ok);
  assert.equal(financialsResultSchema.safeParse(result).success, true, "the error must match its schema");
  return result.error;
}

function keysOf(data: FinancialsData): string[] {
  return data.periods.map((period) => period.periodKey);
}

// --- 5.1: recorte y crecimiento ---------------------------------------------------

describe("getFinancials: recorte del dataset", () => {
  it("4 trimestres de AMD traen solo las métricas pedidas, del más nuevo al más viejo", async () => {
    const { source } = countingSource();
    const result = await run(
      toolsFor(source).getFinancials,
      input({ ticker: "AMD", metrics: ["revenue", "epsDiluted"], periodType: "quarter", limit: 4 }),
    );
    const data = dataOf(result);

    assert.deepEqual(keysOf(data), ["FY2026-Q3", "FY2026-Q2", "FY2026-Q1", "FY2025-Q4"]);
    for (const period of data.periods) {
      assert.deepEqual(Object.keys(period.values).sort(), ["epsDiluted", "revenue"]);
      // El EPS no tiene crecimiento: solo el de los ingresos.
      assert.deepEqual(Object.keys(period.growth), ["revenue"]);
    }
    assert.equal(data.windowStart, "2022-01-01");
    assert.equal("outsideWindow" in data, false);
    assert.equal("latestPeriodKey" in data, false);
    assert.deepEqual(data.company, {
      ticker: "AMD",
      cik: FIXTURE_CIKS.AMD,
      name: data.company.name,
      companyType: "standard",
      fiscalYearEnd: "52/53 semanas, último sábado de diciembre",
    });
    assert.ok(result.ok);
    assert.deepEqual(result.provenance, {
      provider: "fixture",
      endpoint: "companyfacts",
      ticker: "AMD",
      cik: FIXTURE_CIKS.AMD,
      fetchedAt: "2026-12-10T15:33:49.948Z",
    });
  });

  it("con limit 1, el último trimestre de AMD trae yoy y qoq aunque sus bases no se devuelvan", async () => {
    const { source } = countingSource();
    const data = dataOf(
      await run(
        toolsFor(source).getFinancials,
        input({ ticker: "AMD", metrics: ["revenue"], periodType: "quarter", limit: 1 }),
      ),
    );

    assert.deepEqual(keysOf(data), ["FY2026-Q3"]);
    const growth = data.periods[0].growth.revenue;
    assert.ok(growth?.yoy.status === "value");
    assert.equal(growth.yoy.value, 44.68);
    assert.equal(growth.yoy.operands.previous.periodKey, "FY2025-Q3");
    assert.equal(growth.yoy.operands.previous.value, 9_246_000_000);
    assert.ok(growth.qoq?.status === "value");
    assert.equal(growth.qoq.value, 15.96);
    assert.equal(growth.qoq.operands.previous.periodKey, "FY2026-Q2");
  });

  it("un pedido solo de EPS no trae crecimiento", async () => {
    const { source } = countingSource();
    const data = dataOf(
      await run(
        toolsFor(source).getFinancials,
        input({ ticker: "AMD", metrics: ["epsDiluted"], periodType: "quarter", limit: 2 }),
      ),
    );
    for (const period of data.periods) {
      assert.deepEqual(Object.keys(period.values), ["epsDiluted"]);
      assert.deepEqual(period.growth, {});
    }
  });

  it("una métrica repetida se devuelve una vez", async () => {
    const { source } = countingSource();
    const data = dataOf(
      await run(
        toolsFor(source).getFinancials,
        input({ ticker: "AMD", metrics: ["revenue", "revenue"], periodType: "quarter", limit: 1 }),
      ),
    );
    assert.deepEqual(Object.keys(data.periods[0].values), ["revenue"]);
  });

  it("los años de AMD no traen qoq y fiscalYear ignora limit", async () => {
    const { source } = countingSource();
    const data = dataOf(
      await run(
        toolsFor(source).getFinancials,
        input({ ticker: "AMD", metrics: ["revenue"], periodType: "annual", fiscalYear: 2024, limit: 1 }),
      ),
    );
    assert.deepEqual(keysOf(data), ["FY2024"]);
    const growth = data.periods[0].growth.revenue;
    assert.ok(growth);
    assert.equal(growth.yoy.status, "value");
    assert.equal("qoq" in growth, false);
  });

  it("free cash flow de AMD del Q3 2026: derivado, con sus facts y su crecimiento", async () => {
    const { source } = countingSource();
    const data = dataOf(
      await run(
        toolsFor(source).getFinancials,
        input({ ticker: "AMD", metrics: ["revenue", "freeCashFlow"], periodType: "quarter", fiscalYear: 2026 }),
      ),
    );
    assert.deepEqual(keysOf(data), ["FY2026-Q3", "FY2026-Q2", "FY2026-Q1"]);
    const fcf = data.periods[0].values.freeCashFlow;
    assert.ok(fcf?.status === "value");
    assert.equal(fcf.value, 554_000_000);
    assert.equal(fcf.origin, "derived");
    assert.equal(fcf.formula, "operatingCashFlow - capitalExpenditures");
    assert.equal(fcf.sources.length, 4);
    const growth = data.periods[0].growth.freeCashFlow;
    assert.ok(growth?.yoy.status === "value" && growth.qoq?.status === "value");
    assert.equal(growth.yoy.value, -70.86);
    assert.equal(growth.qoq.value, -64.44);
  });
});

// --- 5.1: ventana de historial (Decisión 9) -------------------------------------------

describe("getFinancials: ventana de historial", () => {
  it("trimestres de ELF del FY2022: solo el Q4 y outsideWindow con Q1 a Q3", async () => {
    const { source } = countingSource();
    const data = dataOf(
      await run(
        toolsFor(source).getFinancials,
        input({ ticker: "ELF", metrics: ["revenue"], periodType: "quarter", fiscalYear: 2022 }),
      ),
    );
    assert.deepEqual(keysOf(data), ["FY2022-Q4"]);
    assert.deepEqual(data.outsideWindow, {
      windowStart: "2022-01-01",
      periodKeys: ["FY2022-Q1", "FY2022-Q2", "FY2022-Q3"],
    });
  });

  it("trimestres de ELF del FY2023: los cuatro y sin outsideWindow", async () => {
    const { source } = countingSource();
    const data = dataOf(
      await run(
        toolsFor(source).getFinancials,
        input({ ticker: "ELF", metrics: ["revenue"], periodType: "quarter", fiscalYear: 2023 }),
      ),
    );
    assert.deepEqual(keysOf(data), ["FY2023-Q4", "FY2023-Q3", "FY2023-Q2", "FY2023-Q1"]);
    assert.equal("outsideWindow" in data, false);
  });

  it("el anual de ELF del FY2022 entra entero: cierra dentro de la ventana", async () => {
    const { source } = countingSource();
    const data = dataOf(
      await run(
        toolsFor(source).getFinancials,
        input({ ticker: "ELF", metrics: ["revenue"], periodType: "annual", fiscalYear: 2022 }),
      ),
    );
    assert.deepEqual(keysOf(data), ["FY2022"]);
    assert.equal("outsideWindow" in data, false);
  });

  it("fiscalYear 2021 de AMD, que cierra antes de la ventana, da INVALID_INPUT", async () => {
    const { source, calls } = countingSource();
    const result = await run(
      toolsFor(source).getFinancials,
      input({ ticker: "AMD", metrics: ["revenue"], periodType: "quarter", fiscalYear: 2021 }),
    );
    assert.deepEqual(errorOf(result), toolError("INVALID_INPUT"));
    // 2021 pasa el esquema (puede cerrar dentro de la ventana); se decide con el dataset.
    assert.equal(calls.companyFacts, 1);
  });

  it("un limit que llega antes de la ventana informa los períodos que quedan afuera", async () => {
    const { source } = countingSource();
    const data = dataOf(
      await run(
        toolsFor(source).getFinancials,
        input({ ticker: "AMD", metrics: ["revenue"], periodType: "annual", limit: 5 }),
      ),
    );
    assert.deepEqual(keysOf(data), ["FY2025", "FY2024", "FY2023", "FY2022"]);
    assert.deepEqual(data.outsideWindow, { windowStart: "2022-01-01", periodKeys: ["FY2021"] });
  });

  it("con el reloj en 2027-03-01, AMD 2022 da INVALID_INPUT y la caché no reusa la ventana anterior", async () => {
    const { source, calls } = countingSource();
    const cache = createFilingsCache<CompanyCacheEntry>();
    const request = { ticker: "AMD", metrics: ["revenue"], periodType: "quarter", fiscalYear: 2022 } as const;

    const before = dataOf(await run(toolsFor(source, referenceClock, cache).getFinancials, input({ ...request, metrics: ["revenue"] })));
    assert.equal(before.windowStart, "2022-01-01");
    assert.equal(before.periods.length, 4);

    const later: Clock = () => new Date("2027-03-01T12:00:00.000Z");
    const laterSchemas = createFilingsInputSchemas(later);
    const laterInput = laterSchemas.getFinancials.parse({ ...request, metrics: ["revenue"], limit: 4 });
    const result = await run(toolsFor(source, later, cache).getFinancials, laterInput);

    assert.deepEqual(errorOf(result), toolError("INVALID_INPUT"));
    // Ventana distinta → clave distinta → companyfacts se pide otra vez.
    assert.equal(calls.companyFacts, 2);

    const recent = dataOf(
      await run(
        toolsFor(source, later, cache).getFinancials,
        laterSchemas.getFinancials.parse({ ...request, metrics: ["revenue"], fiscalYear: 2023, limit: 4 }),
      ),
    );
    assert.equal(recent.windowStart, "2023-01-01");
    assert.equal(calls.companyFacts, 2);
  });
});

// --- 5.1: año fiscal sin datos todavía --------------------------------------------------

describe("getFinancials: año fiscal sin datos presentados", () => {
  it("el anual FY2026 de AMD devuelve periods vacío y el último período disponible", async () => {
    const { source } = countingSource();
    const data = dataOf(
      await run(
        toolsFor(source).getFinancials,
        input({ ticker: "AMD", metrics: ["revenue"], periodType: "annual", fiscalYear: 2026 }),
      ),
    );
    assert.deepEqual(data.periods, []);
    assert.equal(data.latestPeriodKey, "FY2026-Q3");
    assert.equal("outsideWindow" in data, false);
  });

  it("un año futuro de AMD también", async () => {
    const { source } = countingSource();
    const data = dataOf(
      await run(
        toolsFor(source).getFinancials,
        input({ ticker: "AMD", metrics: ["revenue"], periodType: "quarter", fiscalYear: 2027 }),
      ),
    );
    assert.deepEqual(data.periods, []);
    assert.equal(data.latestPeriodKey, "FY2026-Q3");
  });
});

// --- 5.1: input inválido -------------------------------------------------------------

describe("getFinancials: input inválido", () => {
  function inputError(raw: unknown): ToolError | null {
    const parsed = schemas.getFinancials.safeParse(raw);
    return parsed.success ? null : toolErrorFromInputIssues(parsed.error);
  }

  const valid = { ticker: "AMD", metrics: ["revenue"], periodType: "quarter", fiscalYear: null, limit: 4 };

  it("rechaza en el esquema lo que no puede ser válido", () => {
    assert.equal(inputError(valid), null);
    assert.deepEqual(inputError({ ...valid, fiscalYear: 2019 }), toolError("INVALID_INPUT"));
    assert.deepEqual(inputError({ ...valid, fiscalYear: 2028 }), toolError("INVALID_INPUT"));
    assert.deepEqual(inputError({ ...valid, fiscalYear: 2024.5 }), toolError("INVALID_INPUT"));
    assert.deepEqual(inputError({ ...valid, ticker: "../AMD" }), toolError("INVALID_TICKER"));
    assert.deepEqual(inputError({ ...valid, metrics: [] }), toolError("INVALID_INPUT"));
    assert.deepEqual(inputError({ ...valid, metrics: Array(9).fill("revenue") }), toolError("INVALID_INPUT"));
    assert.deepEqual(inputError({ ...valid, metrics: ["ebitda"] }), toolError("INVALID_INPUT"));
    assert.deepEqual(inputError({ ...valid, limit: 9 }), toolError("INVALID_INPUT"));
    assert.deepEqual(inputError({ ...valid, periodType: "annual", limit: 6 }), toolError("INVALID_INPUT"));
    assert.equal(inputError({ ...valid, periodType: "annual", limit: 5 }), null);
    assert.deepEqual(inputError({ ...valid, extra: true }), toolError("INVALID_INPUT"));
    // `fiscalYear` es obligatorio: lo que falta se pide con `null`.
    const withoutFiscalYear = { ticker: "AMD", metrics: ["revenue"], periodType: "quarter", limit: 4 };
    assert.deepEqual(inputError(withoutFiscalYear), toolError("INVALID_INPUT"));
  });

  it("los límites del año dependen del reloj", () => {
    const later = createFilingsInputSchemas(() => new Date("2030-06-01T00:00:00.000Z"));
    assert.equal(later.getFinancials.safeParse({ ...valid, fiscalYear: 2025 }).success, true);
    assert.equal(later.getFinancials.safeParse({ ...valid, fiscalYear: 2024 }).success, false);
    assert.equal(later.getFinancials.safeParse({ ...valid, fiscalYear: 2031 }).success, true);
  });

  const USAGE = {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  };

  /** Un paso de un modelo simulado que llama a `getFinancials` con `raw`, como lo haría el modelo real. */
  async function callThroughSdk(raw: object) {
    const { source, calls } = countingSource();
    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: "tool-call", toolCallId: "call-1", toolName: "getFinancials", input: JSON.stringify(raw) }],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: USAGE,
        warnings: [],
      },
    });
    const result = await generateText({ model, prompt: "test", tools: toolsFor(source) });
    return { result, calls };
  }

  for (const [label, raw, code] of [
    ["fiscalYear 2019", { ...valid, fiscalYear: 2019 }, "INVALID_INPUT"],
    ["ticker ../AMD", { ...valid, ticker: "../AMD" }, "INVALID_TICKER"],
  ] as const) {
    it(`${label} se rechaza antes de execute, sin consultar la fuente (${code})`, async () => {
      const { result, calls } = await callThroughSdk(raw);
      const errors = result.content.filter((part) => part.type === "tool-error");
      assert.equal(errors.length, 1);
      assert.equal(result.content.some((part) => part.type === "tool-result"), false);
      assert.deepEqual(calls, { tickerMap: 0, companyFacts: 0 });
      assert.deepEqual(inputError(raw), toolError(code));
    });
  }
});

// --- 5.1: errores de la fuente y de la normalización ------------------------------------

describe("getFinancials: errores", () => {
  it("un ticker que no está en el mapa da NOT_FOUND sin pedir companyfacts", async () => {
    const { source, calls } = countingSource();
    const result = await run(
      toolsFor(source).getFinancials,
      input({ ticker: "ZZZZ", metrics: ["revenue"], periodType: "quarter" }),
    );
    assert.deepEqual(errorOf(result), toolError("NOT_FOUND"));
    assert.equal(calls.companyFacts, 0);
  });

  it("companyfacts inexistente (404) da NOT_FOUND", async () => {
    const { source } = countingSource();
    const result = await run(
      toolsFor(source).getFinancials,
      input({ ticker: "GONE", metrics: ["revenue"], periodType: "quarter" }),
    );
    assert.deepEqual(errorOf(result), toolError("NOT_FOUND"));
  });

  it("un cuerpo mal formado da UPSTREAM_UNAVAILABLE y no se cachea", async () => {
    const { source, calls } = countingSource({
      companyFacts: () => Promise.resolve({ ok: true, data: { error: "nope" }, provider: "fixture", fetchedAt: "2026-12-10T00:00:00.000Z" }),
    });
    const tools = toolsFor(source);
    const request = input({ ticker: "AMD", metrics: ["revenue"], periodType: "quarter" });
    assert.deepEqual(errorOf(await run(tools.getFinancials, request)), toolError("UPSTREAM_UNAVAILABLE"));
    assert.deepEqual(errorOf(await run(tools.getFinancials, request)), toolError("UPSTREAM_UNAVAILABLE"));
    assert.equal(calls.companyFacts, 2);
  });

  it("un cuerpo con forma de NU da UNSUPPORTED_FILER, y la segunda consulta no vuelve a pedirlo", async () => {
    const { source, calls } = countingSource();
    const tools = toolsFor(source);
    const request = input({ ticker: "NU", metrics: ["revenue"], periodType: "quarter" });

    const first = errorOf(await run(tools.getFinancials, request));
    assert.deepEqual(first, toolError("UNSUPPORTED_FILER"));
    assert.equal(first.message, toolError("UNSUPPORTED_FILER").message);

    const second = errorOf(await run(tools.getFinancials, request));
    assert.deepEqual(second, toolError("UNSUPPORTED_FILER"));
    assert.equal(calls.companyFacts, 1);
  });

  it("un error pasajero (RATE_LIMITED) no se cachea: el próximo pedido lo reintenta", async () => {
    let attempt = 0;
    const { source, calls } = countingSource({
      companyFacts: () => {
        attempt += 1;
        return attempt === 1 ? Promise.resolve({ ok: false, error: toolError("RATE_LIMITED") }) : undefined;
      },
    });
    const tools = toolsFor(source);
    const request = input({ ticker: "AMD", metrics: ["revenue"], periodType: "quarter", limit: 1 });

    assert.deepEqual(errorOf(await run(tools.getFinancials, request)), toolError("RATE_LIMITED"));
    dataOf(await run(tools.getFinancials, request));
    assert.equal(calls.companyFacts, 2);
  });

  it("una fuente que lanza da UPSTREAM_UNAVAILABLE: execute nunca lanza", async () => {
    const { source } = countingSource({ companyFacts: () => Promise.reject(new Error("boom")) });
    const originalError = console.error;
    const logged: unknown[][] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      const result = await run(
        toolsFor(source).getFinancials,
        input({ ticker: "AMD", metrics: ["revenue"], periodType: "quarter" }),
      );
      assert.deepEqual(errorOf(result), toolError("UPSTREAM_UNAVAILABLE"));
    } finally {
      console.error = originalError;
    }
    // El log lleva el nombre del error, no su mensaje.
    assert.equal(JSON.stringify(logged).includes("boom"), false);
  });
});

// --- 5.1: caché ----------------------------------------------------------------------

describe("getFinancials: caché", () => {
  it("la segunda consulta por la misma empresa no repite los pedidos y conserva fetchedAt", async () => {
    const { source, calls } = countingSource();
    const tools = toolsFor(source);
    const first = await run(tools.getFinancials, input({ ticker: "AMD", metrics: ["revenue"], periodType: "quarter" }));
    const second = await run(
      tools.getFinancials,
      input({ ticker: "AMD", metrics: ["netIncome"], periodType: "annual", limit: 2 }),
    );
    assert.ok(first.ok && second.ok);
    assert.equal(second.provenance.fetchedAt, first.provenance.fetchedAt);
    assert.deepEqual(calls, { tickerMap: 1, companyFacts: 1 });
  });

  it("sin caché inyectada, las herramientas de consultas distintas comparten la del proceso", async () => {
    const { source, calls } = countingSource();
    const request = input({ ticker: "SOFI", metrics: ["revenue"], periodType: "quarter", limit: 1 });
    dataOf(await run(createFilingsTools(source, { now: referenceClock }).getFinancials, request));
    dataOf(await run(createFilingsTools(source, { now: referenceClock }).getFinancials, request));
    assert.deepEqual(calls, { tickerMap: 1, companyFacts: 1 });
    assert.equal(getSharedFilingsCache("fixture"), getSharedFilingsCache("fixture"));
    assert.notEqual(getSharedFilingsCache("fixture"), getSharedFilingsCache("sec"));
  });
});

// --- Contrato de la herramienta ----------------------------------------------------------

describe("getFinancials: contrato", () => {
  it("los esquemas de input exportados son los de las herramientas", () => {
    const { source } = countingSource();
    const tools = toolsFor(source);
    assert.deepEqual(Object.keys(tools), Object.keys(schemas));
  });

  it("la descripción nombra el inicio de la ventana", () => {
    const { source } = countingSource();
    const { description } = toolsFor(source).getFinancials;
    assert.ok(typeof description === "string");
    assert.match(description, /2022-01-01/);
  });

  it("la descripción dice que no hay no-GAAP ni segmentos, y que no se reemplazan (8.3, Decisión 18)", () => {
    const { source } = countingSource();
    const { description } = toolsFor(source).getFinancials;
    assert.ok(typeof description === "string");
    assert.match(description, /no adjusted \(non-GAAP\) metrics and no segment data: do not call it to answer those with other metrics/);
  });

  it("fiscalYear explica que es el año en que termina el año fiscal, no el de los meses (8.3, Decisión 18)", () => {
    const fiscalYear = schemas.getFinancials.shape.fiscalYear.description ?? "";
    assert.match(fiscalYear, /named after the calendar year it ends in, not the calendar year of the months asked/);
    assert.match(fiscalYear, /July-September 2026 is in fiscal year 2027/);
    assert.match(fiscalYear, /prefer null with a limit and pick the period whose start and end cover them/);
  });
});

// --- 5.2: lo que ve el modelo y su tamaño ------------------------------------------------

/** Claves del JSON crudo de companyfacts que nunca deben llegar al modelo. */
const RAW_SEC_KEYS = new Set([
  "facts",
  "units",
  "us-gaap",
  "dei",
  "entityName",
  "label",
  "description",
  "accn",
  "fy",
  "fp",
  "form",
  "filed",
  "frame",
  "val",
]);

function collectKeys(value: unknown, keys: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      keys.add(key);
      collectKeys(child, keys);
    }
  }
  return keys;
}

/** Tope del pedido más grande (8 trimestres × 8 métricas) en la vista del modelo. */
const MAX_MODEL_VIEW_BYTES = 32 * 1024;

describe("getFinancials: vista del modelo (5.2)", () => {
  const EIGHT_METRICS = [
    "revenue",
    "grossProfit",
    "operatingIncome",
    "netIncome",
    "operatingCashFlow",
    "capitalExpenditures",
    "freeCashFlow",
    "epsDiluted",
  ];

  it("8 trimestres × 8 métricas de AMD caben en el tope y no traen claves crudas de la SEC", async () => {
    const { source } = countingSource();
    const result = await run(
      toolsFor(source).getFinancials,
      input({ ticker: "AMD", metrics: EIGHT_METRICS, periodType: "quarter", limit: 8 }),
    );
    assert.equal(dataOf(result).periods.length, 8);

    const view = toModelView(result);
    const bytes = Buffer.byteLength(JSON.stringify(view), "utf8");
    assert.ok(bytes < MAX_MODEL_VIEW_BYTES, `model view is ${bytes} bytes`);

    const leaked = [...collectKeys(view)].filter((key) => RAW_SEC_KEYS.has(key));
    assert.deepEqual(leaked, []);
  });

  it("la vista conserva valores y bases del crecimiento, sin facts ni operandos", async () => {
    const { source } = countingSource();
    const result = await run(
      toolsFor(source).getFinancials,
      input({ ticker: "AMD", metrics: ["revenue", "freeCashFlow"], periodType: "quarter", limit: 1 }),
    );
    const view = toModelView(result);
    assert.ok(view.ok);
    const [period] = view.data.periods;
    assert.deepEqual(period.values.freeCashFlow, {
      status: "value",
      value: 554_000_000,
      unit: "USD",
      origin: "derived",
      formula: "operatingCashFlow - capitalExpenditures",
    });
    assert.deepEqual(period.growth.revenue, {
      yoy: { status: "value", value: 44.68, unit: "percent", previous: { periodKey: "FY2025-Q3", value: 9_246_000_000 } },
      qoq: { status: "value", value: 15.96, unit: "percent", previous: { periodKey: "FY2026-Q2", value: 11_536_000_000 } },
    });
    assert.deepEqual(view.provenance, result.ok ? result.provenance : null);
  });

  it("un error pasa igual a la vista", async () => {
    const { source } = countingSource();
    const result = await run(
      toolsFor(source).getFinancials,
      input({ ticker: "ZZZZ", metrics: ["revenue"], periodType: "quarter" }),
    );
    assert.deepEqual(toModelView(result), result);
  });

  it("los fixtures cargan el cuerpo de AMD que usa la herramienta", () => {
    // Sanidad: el tamaño medido sale del fixture real, no de un cuerpo vacío.
    assert.ok(JSON.stringify(loadFixtureBody("AMD")).length > MAX_MODEL_VIEW_BYTES);
  });
});
