import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { UIMessage, UIMessageChunk } from "ai";

import {
  CORRELATION_HEADER,
  createAgentRoute,
  INVALID_REQUEST_MESSAGE,
} from "@/lib/agents/core/route";
import { EnvError } from "@/lib/env";

/*
 * El handler común de los agentes (tarea 2.6 de add-filings-agent), con una
 * consulta simulada: sin modelo, sin Next (`after` se inyecta) y sin red.
 */

type TestUIMessage = UIMessage<unknown, { answer: { summary: string } }>;
type TestRun = { completion: Promise<{ answer: { summary: string } }> };

function setup({ failSetup = false }: { failSetup?: boolean } = {}) {
  const calls: string[] = [];
  const scheduled: Array<() => Promise<void>> = [];
  const POST = createAgentRoute<TestRun, TestUIMessage>({
    agentId: "test-agent",
    maxQuestionChars: 20,
    run: async ({ question }) => {
      calls.push(question);
      if (failSetup) throw new EnvError("Models", [{ variable: "MODEL_TEST", reason: "missing" }]);
      return { completion: Promise.resolve({ answer: { summary: "ok" } }) };
    },
    toUIStream: ({ run }) =>
      new ReadableStream({
        async start(controller) {
          const { answer } = await run.completion;
          controller.enqueue({ type: "data-answer", data: answer });
          controller.enqueue({ type: "finish" });
          controller.close();
        },
      }),
    scheduleAfterResponse: (task) => {
      scheduled.push(task);
    },
  });
  return { POST, calls, scheduled };
}

function post(body: string) {
  return new Request("http://localhost/api/agents/test", {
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

describe("createAgentRoute", () => {
  for (const [name, body] of [
    ["invalid JSON", "{"],
    ["an extra field", JSON.stringify({ question: "hola", messages: [] })],
    ["an empty question", JSON.stringify({ question: "   " })],
    ["a question over the limit", JSON.stringify({ question: "x".repeat(21) })],
  ] as const) {
    it(`answers 400 without running the agent for ${name}`, async () => {
      const { POST, calls } = setup();
      const response = await POST(post(body));
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error: INVALID_REQUEST_MESSAGE });
      assert.ok(response.headers.get(CORRELATION_HEADER));
      assert.deepEqual(calls, []);
    });
  }

  it("answers a generic 500 with the reference when the setup fails", async (t) => {
    const logged: unknown[][] = [];
    t.mock.method(console, "error", (...args: unknown[]) => {
      logged.push(args);
    });
    const { POST, scheduled } = setup({ failSetup: true });

    const response = await POST(post(JSON.stringify({ question: "hola" })));
    const correlationId = response.headers.get(CORRELATION_HEADER);

    assert.equal(response.status, 500);
    assert.ok(correlationId);
    assert.deepEqual(await response.json(), {
      error: `No pudimos completar la consulta. Referencia: ${correlationId}`,
    });
    assert.equal(logged[0]?.[0], "[test-agent] request failed");
    assert.equal(scheduled.length, 1, "the trace flush is scheduled even on 500");
  });

  it("streams the agent UI chunks with the correlation header", async () => {
    const { POST, calls, scheduled } = setup();

    const response = await POST(post(JSON.stringify({ question: "  hola  " })));

    assert.equal(response.status, 200);
    assert.ok(response.headers.get(CORRELATION_HEADER));
    assert.deepEqual(calls, ["hola"]);
    assert.equal(scheduled.length, 1);
    const chunks = await readChunks(response);
    assert.deepEqual(
      chunks.filter((chunk) => chunk.type === "data-answer" || chunk.type === "finish"),
      [{ type: "data-answer", data: { summary: "ok" } }, { type: "finish" }],
    );
  });
});
