import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { context, trace, type Span } from "@opentelemetry/api";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

import { createAgentSpanNameProcessor } from "@/lib/observability/agent-span-names";

// Reproduce la jerarquía que emite @ai-sdk/otel: agente → step → chat/tool.
function setup() {
  const names: string[] = [];
  const provider = new NodeTracerProvider({
    spanProcessors: [
      createAgentSpanNameProcessor(),
      {
        onStart: () => {},
        onEnd: (span) => {
          names.push(span.name);
        },
        forceFlush: async () => {},
        shutdown: async () => {},
      },
    ],
  });
  const tracer = provider.getTracer("gen_ai");
  const start = (name: string, operation: string, parent?: Span, agent?: string) =>
    tracer.startSpan(
      name,
      {
        attributes: {
          "gen_ai.operation.name": operation,
          ...(agent === undefined ? {} : { "gen_ai.agent.name": agent }),
        },
      },
      parent ? trace.setSpan(context.active(), parent) : undefined,
    );
  return { names, start, tracer };
}

describe("createAgentSpanNameProcessor", () => {
  it("replaces the model id with the agent functionId in agent and chat spans", () => {
    const { names, start } = setup();
    const agent = start("invoke_agent gpt-5-4-nano", "invoke_agent", undefined, "market-data-agent");
    const step = start("step 1", "agent_step", agent);
    const chat = start("chat gpt-5-4-nano", "chat", step);
    const tool = start("execute_tool getQuote", "execute_tool", step);
    for (const span of [chat, tool, step, agent]) span.end();

    assert.deepEqual(names, [
      "chat market-data-agent",
      "execute_tool getQuote",
      "step 1",
      "invoke_agent market-data-agent",
    ]);
  });

  it("keeps the original names when there is no functionId", () => {
    const { names, start } = setup();
    const agent = start("invoke_agent gpt-5-4-nano", "invoke_agent");
    const step = start("step 1", "agent_step", agent);
    const chat = start("chat gpt-5-4-nano", "chat", step);
    for (const span of [chat, step, agent]) span.end();

    assert.deepEqual(names, ["chat gpt-5-4-nano", "step 1", "invoke_agent gpt-5-4-nano"]);
  });

  it("ignores spans that are not GenAI spans, even under an agent", () => {
    const { names, start, tracer } = setup();
    const agent = start("invoke_agent gpt-5-4-nano", "invoke_agent", undefined, "market-data-agent");
    const http = tracer.startSpan(
      "chat gpt-5-4-nano",
      { attributes: { "http.method": "POST" } },
      trace.setSpan(context.active(), agent),
    );
    http.end();
    agent.end();
    assert.deepEqual(names, ["chat gpt-5-4-nano", "invoke_agent market-data-agent"]);
  });
});
