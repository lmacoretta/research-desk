import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { setLangfuseTracerProvider } from "@langfuse/tracing";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

import { runMarketDataAgent } from "@/lib/agents/market-data/run";
import { createFixtureSource } from "@/lib/market-data/source/fixtures";
import type { SpanProcessor } from "@/lib/observability/agent-span-names";

/*
 * Invariantes de telemetría y logs de la migración al harness (tarea 2.3 de
 * add-filings-agent): la observación raíz de cada consulta conserva su
 * nombre, el nombre del trace, el tag del agente y la metadata, y los
 * errores del modelo se registran con el prefijo `[market-data-agent]`.
 *
 * Los spans se juntan en memoria con un `NodeTracerProvider` registrado como
 * global (como en `setupTracing`), sin exportar nada.
 */

type EndedSpan = Parameters<SpanProcessor["onEnd"]>[0];
type MockStream = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type StreamPart = MockStream["stream"] extends ReadableStream<infer P> ? P : never;

const REFERENCE_DATE = new Date("2025-01-31T21:00:00.000Z");
const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

function answerModel() {
  const chunks: StreamPart[] = [
    { type: "text-start", id: "a" },
    { type: "text-delta", id: "a", delta: JSON.stringify({ summary: "ok", dataPoints: [], changes: [], unavailable: [] }) },
    { type: "text-end", id: "a" },
    { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage: USAGE },
  ];
  return new MockLanguageModelV4({ doStream: { stream: simulateReadableStream({ chunks }) } });
}

const spans: EndedSpan[] = [];
const provider = new NodeTracerProvider({
  spanProcessors: [
    {
      onStart: () => {},
      onEnd: (span) => {
        spans.push(span);
      },
      forceFlush: async () => {},
      shutdown: async () => {},
    },
  ],
});

describe("runMarketDataAgent telemetry and logs", () => {
  before(() => {
    provider.register();
    setLangfuseTracerProvider(provider);
  });

  after(async () => {
    setLangfuseTracerProvider(null);
    await provider.shutdown();
  });

  it("keeps the root observation name, trace name, tag and metadata", async () => {
    spans.length = 0;
    const { completion } = await runMarketDataAgent({
      question: "¿P/E de AAPL?",
      correlationId: "corr-123",
      source: createFixtureSource(),
      referenceDate: REFERENCE_DATE,
      model: answerModel(),
    });
    await completion;

    const root = spans.find((span) => span.name === "answer-market-data-question");
    assert.ok(root, `root span missing; got ${spans.map((span) => span.name).join(", ")}`);
    assert.equal(root.attributes["langfuse.trace.name"], "answer-market-data-question");
    assert.deepEqual(root.attributes["langfuse.trace.tags"], ["market-data-agent"]);
    assert.equal(root.attributes["langfuse.trace.metadata.correlationId"], JSON.stringify("corr-123"));
    assert.equal(root.attributes["langfuse.trace.metadata.dataSource"], JSON.stringify("fixture"));
    assert.equal(root.attributes["langfuse.observation.input"], "¿P/E de AAPL?");
    assert.equal(
      root.attributes["langfuse.observation.output"],
      JSON.stringify({ summary: "ok", dataPoints: [], isPartial: false, unavailable: [] }),
    );
  });

  it("logs model errors with the [market-data-agent] prefix and the correlationId", async (t) => {
    const logged: unknown[][] = [];
    t.mock.method(console, "error", (...args: unknown[]) => {
      logged.push(args);
    });
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error("gateway down");
      },
    });

    const { completion } = await runMarketDataAgent({
      question: "¿P/E de AAPL?",
      correlationId: "corr-err",
      source: createFixtureSource(),
      referenceDate: REFERENCE_DATE,
      model,
    });
    await assert.rejects(completion);

    const entry = logged.find((args) => args[0] === "[market-data-agent] request failed");
    assert.ok(entry, `expected the prefixed log; got ${JSON.stringify(logged.map((args) => args[0]))}`);
    const details = entry[1];
    assert.ok(typeof details === "object" && details !== null);
    assert.equal("correlationId" in details && details.correlationId, "corr-err");
    assert.equal("stage" in details && details.stage, "model");
  });
});
