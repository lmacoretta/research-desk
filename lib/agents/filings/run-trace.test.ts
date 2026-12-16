import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { setLangfuseTracerProvider } from "@langfuse/tracing";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

import { runFilingsAgent } from "@/lib/agents/filings/run";
import { createSecFixtureSource } from "@/lib/filings/source/fixtures";
import { FIXTURE_REFERENCE_DATE } from "@/lib/filings/test-fixtures";
import type { SpanProcessor } from "@/lib/observability/agent-span-names";

/*
 * Tarea 6.3: el trace de una consulta de Filings usa los nombres del agente
 * (`answer-filings-question`, `filings-agent`). Los spans se juntan en
 * memoria con un `NodeTracerProvider` global, sin exportar nada.
 */

type EndedSpan = Parameters<SpanProcessor["onEnd"]>[0];
type MockStream = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type StreamPart = MockStream["stream"] extends ReadableStream<infer P> ? P : never;

const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

function answerModel() {
  const chunks: StreamPart[] = [
    { type: "text-start", id: "a" },
    { type: "text-delta", id: "a", delta: JSON.stringify({ summary: "ok", dataPoints: [], unavailable: [] }) },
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

describe("runFilingsAgent: telemetría", () => {
  before(() => {
    provider.register();
    setLangfuseTracerProvider(provider);
  });

  after(async () => {
    setLangfuseTracerProvider(null);
    await provider.shutdown();
  });

  it("la observación raíz y el trace usan el nombre del agente", async () => {
    spans.length = 0;
    const { completion } = await runFilingsAgent({
      question: "¿Ingresos de AMD?",
      correlationId: "corr-filings",
      source: createSecFixtureSource(),
      referenceDate: FIXTURE_REFERENCE_DATE,
      model: answerModel(),
    });
    await completion;

    const root = spans.find((span) => span.name === "answer-filings-question");
    assert.ok(root, `root span missing; got ${spans.map((span) => span.name).join(", ")}`);
    assert.equal(root.attributes["langfuse.trace.name"], "answer-filings-question");
    assert.deepEqual(root.attributes["langfuse.trace.tags"], ["filings-agent"]);
    assert.equal(root.attributes["langfuse.trace.metadata.correlationId"], JSON.stringify("corr-filings"));
    assert.equal(root.attributes["langfuse.trace.metadata.dataSource"], JSON.stringify("fixture"));
    assert.equal(
      root.attributes["langfuse.observation.output"],
      JSON.stringify({ summary: "ok", dataPoints: [], isPartial: false, unavailable: [] }),
    );
    // El `functionId` de los spans del AI SDK se comprueba en los settings del
    // agente (definition.test.ts): sin la integración de Langfuse registrada,
    // el SDK no emite spans propios en este test.
  });
});
