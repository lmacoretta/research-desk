import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { simulateReadableStream, type UIMessageChunk } from "ai";
import { MockLanguageModelV4 } from "ai/test";

import { CORRELATION_HEADER, INVALID_REQUEST_MESSAGE } from "@/lib/agents/core/route";
import { createFilingsRoute } from "@/lib/agents/filings/route";
import { runFilingsAgent } from "@/lib/agents/filings/run";
import { createSecFixtureSource } from "@/lib/filings/source/fixtures";
import { FIXTURE_REFERENCE_DATE } from "@/lib/filings/test-fixtures";

/*
 * Tarea 7.1: `POST /api/agents/filings`, con el handler que usa
 * `app/api/agents/filings/route.ts` (`createFilingsRoute`). Sin Next (`after`
 * se inyecta), sin red y sin créditos: un modelo simulado de `ai/test` y los
 * fixtures de la SEC.
 */

type StreamResult = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type StreamPart = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

const FINISH_USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

function post(body: string) {
  return new Request("http://localhost/api/agents/filings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}

async function readChunks(response: Response): Promise<UIMessageChunk[]> {
  const text = await response.text();
  return text
    .split("\n")
    .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line): UIMessageChunk => JSON.parse(line.slice("data: ".length)));
}

/** Corre `task` con estas variables de entorno y deja `process.env` como estaba. */
async function withEnv<T>(values: Record<string, string | undefined>, task: () => Promise<T>): Promise<T> {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  const apply = (entries: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(entries)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  apply(values);
  try {
    return await task();
  } finally {
    apply(previous);
  }
}

describe("POST /api/agents/filings (7.1)", () => {
  for (const [name, body] of [
    ["invalid JSON", "{"],
    ["an extra field", JSON.stringify({ question: "Ingresos de AMD", messages: [] })],
    ["an empty question", JSON.stringify({ question: "  " })],
    ["a question over the limit", JSON.stringify({ question: "x".repeat(2_000) })],
  ] as const) {
    it(`answers 400 without invoking the model for ${name}`, async () => {
      let runs = 0;
      const POST = createFilingsRoute({
        run: async () => {
          runs += 1;
          throw new Error("the agent must not run");
        },
        scheduleAfterResponse: () => undefined,
      });

      const response = await POST(post(body));

      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error: INVALID_REQUEST_MESSAGE });
      assert.ok(response.headers.get(CORRELATION_HEADER));
      assert.equal(runs, 0);
    });
  }

  it("answers a generic 500 with the reference when MODEL_FILINGS is missing", async (t) => {
    const logged: unknown[][] = [];
    t.mock.method(console, "error", (...args: unknown[]) => {
      logged.push(args);
    });
    const POST = createFilingsRoute({ scheduleAfterResponse: () => undefined });

    const response = await withEnv(
      {
        FILINGS_SOURCE: "fixtures",
        MODEL_FILINGS: undefined,
        NEON_AI_GATEWAY_BASE_URL: "https://gateway.invalid/v1",
        NEON_AI_GATEWAY_TOKEN: "test-token",
      },
      () => POST(post(JSON.stringify({ question: "Ingresos de AMD del último trimestre" }))),
    );
    const correlationId = response.headers.get(CORRELATION_HEADER);

    assert.equal(response.status, 500);
    assert.ok(correlationId);
    assert.deepEqual(await response.json(), {
      error: `No pudimos completar la consulta. Referencia: ${correlationId}`,
    });
    // El detalle (qué variable falta) queda solo en el log del servidor.
    assert.equal(logged.length, 1);
    assert.equal(logged[0][0], "[filings-agent] request failed");
    const detail = JSON.stringify(logged[0][1]);
    assert.match(detail, /MODEL_FILINGS \(missing\)/);
    assert.match(detail, new RegExp(correlationId));
    assert.ok(!detail.includes("test-token"));
  });

  it("streams the getFinancials part and ends with data-answer", async () => {
    const model = new MockLanguageModelV4({
      doStream: [
        {
          stream: simulateReadableStream({
            chunks: [
              {
                type: "tool-call",
                toolCallId: "call-amd",
                toolName: "getFinancials",
                input: JSON.stringify({
                  ticker: "AMD",
                  metrics: ["revenue"],
                  periodType: "quarter",
                  fiscalYear: null,
                  limit: 1,
                }),
              },
              { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage: FINISH_USAGE },
            ] satisfies StreamPart[],
          }),
        },
        {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "answer" },
              {
                type: "text-delta",
                id: "answer",
                delta: JSON.stringify({
                  summary: "AMD facturó {d1} en el Q3 2026.",
                  dataPoints: [
                    {
                      toolCallId: "call-amd",
                      ticker: "AMD",
                      metric: "revenue",
                      periodKey: "FY2026-Q3",
                      measure: "value",
                      value: 13_377_000_000,
                      key: "d1",
                    },
                  ],
                  unavailable: [],
                }),
              },
              { type: "text-end", id: "answer" },
              { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage: FINISH_USAGE },
            ] satisfies StreamPart[],
          }),
        },
      ],
    });
    const scheduled: Array<() => Promise<void>> = [];
    const POST = createFilingsRoute({
      run: ({ question, correlationId }) =>
        runFilingsAgent({
          question,
          correlationId,
          source: createSecFixtureSource(),
          referenceDate: FIXTURE_REFERENCE_DATE,
          model,
        }),
      scheduleAfterResponse: (task) => {
        scheduled.push(task);
      },
    });

    const response = await POST(post(JSON.stringify({ question: "Ingresos de AMD del último trimestre" })));

    assert.equal(response.status, 200);
    assert.ok(response.headers.get(CORRELATION_HEADER));
    assert.equal(scheduled.length, 1, "the trace flush is scheduled");

    const chunks = await readChunks(response);
    const types = chunks.map((chunk) => chunk.type);
    assert.ok(
      chunks.some((chunk) => chunk.type === "tool-input-available" && chunk.toolName === "getFinancials"),
    );
    assert.ok(chunks.some((chunk) => chunk.type === "tool-output-available" && chunk.toolCallId === "call-amd"));
    assert.deepEqual(types.slice(-2), ["data-answer", "finish"]);

    const answer = chunks.at(-2);
    assert.ok(answer && answer.type === "data-answer");
    assert.match(JSON.stringify(answer.data), /"label":"Ingresos Q3 2026"/);
    assert.match(JSON.stringify(answer.data), /"provider":"fixture"/);
  });
});
