import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { simulateReadableStream, type Tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";

import { STEP_LIMIT_NOTICE } from "@/lib/agents/core/prompt";
import { UNVERIFIED_REASON } from "@/lib/agents/core/verify";
import { filingsAgentDefinition } from "@/lib/agents/filings/definition";
import { filingsAnswerSchema, type ModelDataPoint } from "@/lib/agents/filings/output-schema";
import { runFilingsAgent } from "@/lib/agents/filings/run";
import type { FilingsUIMessage } from "@/lib/agents/filings/ui-message";
import { financialsResultSchema, type FinancialsResult } from "@/lib/filings/schemas";
import { createFilingsCache } from "@/lib/filings/source/cache";
import { createSecFixtureSource } from "@/lib/filings/source/fixtures";
import { FIXTURE_REFERENCE_DATE } from "@/lib/filings/test-fixtures";
import { createFilingsInputSchemas, createFilingsTools, type CompanyCacheEntry } from "@/lib/filings/tools";

/*
 * Tarea 6.3: el agente de Filings en el harness, con un modelo simulado de
 * `ai/test` (sin red ni créditos) y los fixtures de la SEC como fuente.
 */

type StreamResult = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type StreamPart = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

const FINISH_USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

type FinancialsCall = {
  id: string;
  ticker: string;
  metrics: string[];
  periodType?: "quarter" | "annual";
  fiscalYear?: number | null;
  limit?: number;
};

function inputOf(call: FinancialsCall) {
  return {
    ticker: call.ticker,
    metrics: call.metrics,
    periodType: call.periodType ?? "quarter",
    fiscalYear: call.fiscalYear ?? null,
    limit: call.limit ?? 1,
  };
}

function toolCallStep(calls: FinancialsCall[]): StreamResult {
  const chunks: StreamPart[] = [
    ...calls.map((call): StreamPart => ({
      type: "tool-call",
      toolCallId: call.id,
      toolName: "getFinancials",
      input: JSON.stringify(inputOf(call)),
    })),
    { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage: FINISH_USAGE },
  ];
  return { stream: simulateReadableStream({ chunks }) };
}

function answerText(answer: unknown): string {
  return JSON.stringify(answer);
}

function answerStep(answer: unknown): StreamResult {
  const chunks: StreamPart[] = [
    { type: "text-start", id: "answer" },
    { type: "text-delta", id: "answer", delta: answerText(answer) },
    { type: "text-end", id: "answer" },
    { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage: FINISH_USAGE },
  ];
  return { stream: simulateReadableStream({ chunks }) };
}

function run(model: MockLanguageModelV4, maxSteps?: number) {
  return runFilingsAgent({
    question: "¿Cuánto crecieron los ingresos de AMD el último trimestre?",
    correlationId: "test-correlation-id",
    source: createSecFixtureSource(),
    referenceDate: FIXTURE_REFERENCE_DATE,
    model,
    maxSteps,
  });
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

/** El texto que recibió el modelo como resultado de una llamada, en la llamada `callIndex`. */
function seenByModel(model: MockLanguageModelV4, callIndex: number, toolCallId: string): string {
  const part = model.doStreamCalls[callIndex].prompt
    .filter((message) => message.role === "tool")
    .flatMap((message) => message.content)
    .find((item) => item.type === "tool-result" && item.toolCallId === toolCallId);
  assert.ok(part && part.type === "tool-result", `no tool result for ${toolCallId}`);
  assert.equal(part.output.type, "text");
  return part.output.type === "text" ? part.output.value : "";
}

describe("runFilingsAgent con un modelo simulado (6.3)", () => {
  it("una consulta pasa por el harness y devuelve una respuesta que valida", async () => {
    const model = new MockLanguageModelV4({
      doStream: [
        toolCallStep([{ id: "call-amd", ticker: "AMD", metrics: ["revenue"] }]),
        answerStep({
          summary: "Los ingresos de AMD crecieron 44,68 % en el Q3 2026 contra el Q3 2025.",
          dataPoints: [
            point({}),
            point({ measure: "yoy", value: 44.68 }),
            point({ measure: "yoy", value: 45 }),
          ],
          unavailable: [],
        }),
      ],
    });

    const { completion } = await run(model);
    const { answer, toolCalls, toolResults, stepCount } = await completion;

    assert.equal(stepCount, 2);
    assert.deepEqual(toolCalls.map((call) => call.toolName), ["getFinancials"]);
    assert.ok(filingsAnswerSchema.safeParse(answer).success);
    assert.equal(answer.isPartial, false);
    assert.deepEqual(answer.dataPoints.map((item) => item.label), [
      "Ingresos Q3 2026",
      "Crecimiento interanual de ingresos Q3 2026 (vs. Q3 2025)",
    ]);
    assert.ok(answer.dataPoints.every((item) => item.source.provider === "fixture"));
    assert.deepEqual(answer.unavailable, [
      { label: "Crecimiento interanual de ingresos FY2026-Q3", ticker: "AMD", reason: UNVERIFIED_REASON },
    ]);

    // `toolResults` (lo que verifica el servidor) conserva los facts de la SEC.
    assert.match(JSON.stringify(toolResults[0].output), /"accn"/);
  });

  it("el modelo ve la vista sin facts, con el toolCallId para citar", async () => {
    const model = new MockLanguageModelV4({
      doStream: [
        toolCallStep([{ id: "call-amd", ticker: "AMD", metrics: ["revenue", "freeCashFlow"], limit: 4 }]),
        answerStep({ summary: "ok", dataPoints: [], unavailable: [] }),
      ],
    });

    const { completion } = await run(model);
    const { toolResults } = await completion;

    const seen = seenByModel(model, 1, "call-amd");
    const parsed: unknown = JSON.parse(seen);
    assert.ok(typeof parsed === "object" && parsed !== null && "toolCallId" in parsed && "result" in parsed);
    assert.equal(parsed.toolCallId, "call-amd");
    for (const key of ['"sources"', '"operands"', '"accn"', '"facts"']) {
      assert.ok(!seen.includes(key), `the model must not see ${key}`);
    }
    assert.match(seen, /"previous":\{"periodKey":"FY2025-Q3","value":9246000000\}/);
    // La vista es varias veces más chica que el resultado completo.
    assert.ok(seen.length * 4 < JSON.stringify(toolResults[0].output).length);
  });

  it("el último paso corre sin herramientas y con el aviso de límite", async () => {
    const model = new MockLanguageModelV4({
      doStream: [
        toolCallStep([{ id: "call-amd", ticker: "AMD", metrics: ["revenue"] }]),
        answerStep({ summary: "Solo llegué a los ingresos.", dataPoints: [point({})], unavailable: [] }),
        answerStep({ summary: "tercer paso", dataPoints: [], unavailable: [] }),
      ],
    });

    const { completion } = await run(model, 2);
    const { answer, stepCount } = await completion;

    assert.equal(model.doStreamCalls.length, 2, "there is no third model call");
    assert.equal(stepCount, 2);
    assert.equal(answer.isPartial, true);
    const [firstCall, lastCall] = model.doStreamCalls;
    assert.deepEqual((firstCall.tools ?? []).map((item) => item.name), ["getFinancials"]);
    assert.equal((lastCall.tools ?? []).length, 0, "the last step has no tools");
    const lastSystemPrompt = lastCall.prompt
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n");
    assert.ok(lastSystemPrompt.includes(STEP_LIMIT_NOTICE));
  });

  it("una pregunta fuera de dominio responde sin herramientas", async () => {
    const model = new MockLanguageModelV4({
      doStream: [
        answerStep({ summary: "Solo respondo sobre estados contables.", dataPoints: [], unavailable: [] }),
      ],
    });
    const { completion } = await run(model);
    const { answer, toolCalls } = await completion;
    assert.deepEqual(toolCalls, []);
    assert.equal(answer.dataPoints.length, 0);
  });
});

describe("respuesta con muchos datos (ajuste de la revisión: maxOutputTokens 4096)", () => {
  const TICKERS = ["AMD", "SOFI", "ELF"] as const;
  const METRICS = ["revenue", "netIncome", "netMargin"] as const;
  // IDs con el largo de los del gateway (call_ + 24 caracteres).
  const callIdOf = (ticker: string) => `call_${ticker.padEnd(24, "x")}`;
  const cited: ModelDataPoint[] = [];

  function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
    return typeof value === "object" && value !== null && Symbol.asyncIterator in value;
  }

  async function execute<INPUT, OUTPUT>(toolDef: Tool<INPUT, OUTPUT>, input: INPUT): Promise<OUTPUT> {
    assert.ok(toolDef.execute);
    const output = await toolDef.execute(input, { toolCallId: "precompute", messages: [], context: {} });
    if (isAsyncIterable(output)) assert.fail("expected a single result");
    return output;
  }

  // Los valores de cada celda salen de la misma herramienta sobre los fixtures.
  before(async () => {
    const now = () => FIXTURE_REFERENCE_DATE;
    const tools = createFilingsTools(createSecFixtureSource(), { now, cache: createFilingsCache<CompanyCacheEntry>() });
    const schema = createFilingsInputSchemas(now).getFinancials;
    for (const ticker of TICKERS) {
      const input = schema.parse(inputOf({ id: "", ticker, metrics: [...METRICS], limit: 4 }));
      const result: FinancialsResult = financialsResultSchema.parse(await execute(tools.getFinancials, input));
      assert.ok(result.ok);
      for (const period of result.data.periods) {
        for (const metric of METRICS) {
          const state = period.values[metric];
          if (state?.status !== "value") continue;
          cited.push({ toolCallId: callIdOf(ticker), ticker, metric, periodKey: period.periodKey, measure: "value", value: state.value, key: `d${cited.length + 1}` });
        }
      }
    }
  });

  it("3 empresas × 4 trimestres × 3 métricas: todos verificados, y el JSON entra holgado en el tope", async () => {
    assert.equal(cited.length, 36, "every cell has a value");
    const modelAnswer = {
      summary:
        "Resumen de ingresos, ganancia neta y margen neto de AMD, SOFI y ELF en sus últimos cuatro trimestres fiscales, con el período fiscal y su equivalente calendario para ELF. ".repeat(3),
      dataPoints: cited,
      unavailable: [],
    };
    const model = new MockLanguageModelV4({
      doStream: [
        toolCallStep(TICKERS.map((ticker) => ({ id: callIdOf(ticker), ticker, metrics: [...METRICS], limit: 4 }))),
        answerStep(modelAnswer),
      ],
    });

    const { completion } = await run(model);
    const { answer } = await completion;
    assert.equal(answer.dataPoints.length, 36);
    assert.deepEqual(answer.unavailable, []);

    // Estimación conservadora: 3 caracteres por token (el JSON con números
    // largos y claves cortas rinde menos que texto). Tiene que entrar en la
    // mitad del tope, así queda lugar para el razonamiento del modelo.
    const estimatedTokens = Math.ceil(answerText(modelAnswer).length / 3);
    assert.ok(
      estimatedTokens <= filingsAgentDefinition.limits.maxOutputTokens / 2,
      `estimated ${estimatedTokens} tokens`,
    );
  });
});

// Chequeo de tipos: las partes de la herramienta y `data-answer` están en el mensaje de UI.
type ToolPart = Extract<FilingsUIMessage["parts"][number], { type: "tool-getFinancials" }>;
type AnswerPart = Extract<FilingsUIMessage["parts"][number], { type: "data-answer" }>;
const typeCheck: [ToolPart["type"], AnswerPart["data"]["isPartial"]] = ["tool-getFinancials", false];
void typeCheck;
