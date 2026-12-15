import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";

import { runFilingsAgent } from "@/lib/agents/filings/run";
import { toFilingsUIStream, type FilingsUIChunk } from "@/lib/agents/filings/ui-stream";
import { financialsResultSchema } from "@/lib/filings/schemas";
import { createSecFixtureSource } from "@/lib/filings/source/fixtures";
import { FIXTURE_REFERENCE_DATE } from "@/lib/filings/test-fixtures";
import { createFilingsInputSchemas } from "@/lib/filings/tools";
import { toolErrorSchema } from "@/lib/tools/errors";

/*
 * Tarea 7.1: el stream de UI de Filings, con un modelo simulado de `ai/test`
 * y los fixtures de la SEC (sin red ni créditos). Lee los chunks que saldrían
 * hacia el cliente por `POST /api/agents/filings`.
 */

type StreamResult = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type StreamPart = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

const GENERIC_ERROR = "generic error with reference";
const FINISH_USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

const AMD_REVENUE = {
  ticker: "AMD",
  metrics: ["revenue"],
  periodType: "quarter",
  fiscalYear: null,
  limit: 1,
};

function toolCallStep(calls: Array<{ id: string; input: object }>): StreamResult {
  const chunks: StreamPart[] = [
    ...calls.map((call): StreamPart => ({
      type: "tool-call",
      toolCallId: call.id,
      toolName: "getFinancials",
      input: JSON.stringify(call.input),
    })),
    { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage: FINISH_USAGE },
  ];
  return { stream: simulateReadableStream({ chunks }) };
}

function answerStep(answer: unknown): StreamResult {
  const chunks: StreamPart[] = [
    { type: "text-start", id: "answer" },
    { type: "text-delta", id: "answer", delta: JSON.stringify(answer) },
    { type: "text-end", id: "answer" },
    { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage: FINISH_USAGE },
  ];
  return { stream: simulateReadableStream({ chunks }) };
}

const VERIFIED_ANSWER = {
  summary: "AMD facturó 13.377 millones de USD en el Q3 2026.",
  dataPoints: [
    {
      toolCallId: "call-amd",
      ticker: "AMD",
      metric: "revenue",
      periodKey: "FY2026-Q3",
      measure: "value",
      value: 13_377_000_000,
    },
  ],
  unavailable: [],
};

async function collectChunks(model: MockLanguageModelV4) {
  const errors: unknown[] = [];
  const source = createSecFixtureSource();
  const run = await runFilingsAgent({
    question: "Ingresos de AMD del último trimestre",
    correlationId: "test-correlation-id",
    source,
    referenceDate: FIXTURE_REFERENCE_DATE,
    model,
  });
  const stream = toFilingsUIStream({
    run,
    inputSchemas: createFilingsInputSchemas(() => FIXTURE_REFERENCE_DATE),
    errorText: GENERIC_ERROR,
    logError: (error) => errors.push(error),
  });

  // Con un reader: los tipos DOM del proyecto no declaran `ReadableStream`
  // como iterable asíncrono.
  const chunks: FilingsUIChunk[] = [];
  const reader = stream.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    chunks.push(next.value);
  }
  return { chunks, errors };
}

function parseErrorText(chunk: FilingsUIChunk | undefined) {
  assert.ok(
    chunk && (chunk.type === "tool-input-error" || chunk.type === "tool-output-error"),
    "expected a tool error chunk",
  );
  return toolErrorSchema.parse(JSON.parse(chunk.errorText));
}

describe("toFilingsUIStream con un modelo simulado (7.1)", () => {
  it("emite la parte de getFinancials con el resultado completo y termina con data-answer", async () => {
    const model = new MockLanguageModelV4({
      doStream: [toolCallStep([{ id: "call-amd", input: AMD_REVENUE }]), answerStep(VERIFIED_ANSWER)],
    });

    const { chunks, errors } = await collectChunks(model);
    const types = chunks.map((chunk) => chunk.type);

    assert.deepEqual(errors, []);
    assert.ok(!types.some((type) => type.startsWith("text-")), "the structured JSON never reaches the client");
    assert.deepEqual(types.slice(-2), ["data-answer", "finish"]);

    const input = chunks.find((chunk) => chunk.type === "tool-input-available");
    assert.ok(input && input.type === "tool-input-available");
    assert.equal(input.toolName, "getFinancials");
    assert.equal(input.toolCallId, "call-amd");

    // El cliente recibe el resultado completo (con la procedencia), no la
    // vista del modelo.
    const output = chunks.find((chunk) => chunk.type === "tool-output-available");
    assert.ok(output && output.type === "tool-output-available");
    const result = financialsResultSchema.parse(output.output);
    assert.ok(result.ok);
    assert.equal(result.data.periods[0].periodKey, "FY2026-Q3");
    assert.match(JSON.stringify(output.output), /"accn"/);

    const answer = chunks.find((chunk) => chunk.type === "data-answer");
    assert.ok(answer && answer.type === "data-answer");
    assert.equal(answer.data.dataPoints.length, 1);
    assert.equal(answer.data.dataPoints[0].label, "Ingresos Q3 2026");
    assert.equal(answer.data.dataPoints[0].source.provider, "fixture");
  });

  it("redacta los inputs inválidos con un código tipado, sin el texto del SDK", async () => {
    const model = new MockLanguageModelV4({
      doStream: [
        toolCallStep([
          { id: "call-ticker", input: { ...AMD_REVENUE, ticker: "../AMD" } },
          { id: "call-extra", input: { ...AMD_REVENUE, form: "10-K" } },
        ]),
        answerStep({ summary: "No pude consultar los datos.", dataPoints: [], unavailable: [] }),
      ],
    });

    const { chunks } = await collectChunks(model);

    const ticker = chunks.find((chunk) => chunk.type === "tool-input-error" && chunk.toolCallId === "call-ticker");
    const extra = chunks.find((chunk) => chunk.type === "tool-input-error" && chunk.toolCallId === "call-extra");
    assert.equal(parseErrorText(ticker).code, "INVALID_TICKER");
    assert.equal(parseErrorText(extra).code, "INVALID_INPUT");
    for (const chunk of chunks) {
      if (chunk.type === "tool-input-error" || chunk.type === "tool-output-error") {
        assert.ok(!chunk.errorText.toLowerCase().includes("validation"), chunk.errorText);
      }
    }
    assert.deepEqual(chunks.map((chunk) => chunk.type).slice(-2), ["data-answer", "finish"]);
  });

  it("si la respuesta no valida, manda un solo error genérico y lo registra una vez", async () => {
    const model = new MockLanguageModelV4({
      doStream: [answerStep({ summary: "sin dataPoints", unavailable: [] })],
    });

    const { chunks, errors } = await collectChunks(model);
    const errorChunks = chunks.filter((chunk) => chunk.type === "error");

    assert.equal(errors.length, 1);
    assert.equal(errorChunks.length, 1);
    assert.ok(errorChunks[0].type === "error" && errorChunks[0].errorText === GENERIC_ERROR);
    assert.ok(!chunks.some((chunk) => chunk.type === "data-answer" || chunk.type === "finish"));
  });
});
