import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tool, type Tool } from "ai";
import { z } from "zod";

import { citable, citableTools } from "@/lib/agents/core/agent";

/*
 * `citable` con una proyección por herramienta (tarea 6.3 de
 * add-filings-agent, ajuste de la sección 5 en la Decisión 10).
 *
 * Sin proyección, el modelo tiene que recibir exactamente el mismo texto que
 * antes del cambio: es lo que ve Market Data.
 */

const OUTPUT = { ok: true, data: { price: 236.1, facts: ["a", "b"] } };

function makeTool() {
  return tool({
    description: "test",
    inputSchema: z.object({ ticker: z.string() }),
    execute: async () => OUTPUT,
  });
}

async function modelText<T extends Tool>(wrapped: T, output: unknown): Promise<string> {
  assert.ok(wrapped.toModelOutput, "citable defines toModelOutput");
  const result = await wrapped.toModelOutput({ toolCallId: "call-1", input: { ticker: "AAPL" }, output });
  assert.ok(result.type === "text", `expected text, got ${result.type}`);
  return result.value;
}

describe("citable", () => {
  it("sin proyección manda { toolCallId, result } con el output entero, igual que antes", async () => {
    assert.equal(
      await modelText(citable(makeTool()), OUTPUT),
      JSON.stringify({ toolCallId: "call-1", result: OUTPUT }),
    );
  });

  it("con proyección manda la vista del output, con el mismo toolCallId", async () => {
    const view = (output: typeof OUTPUT) => ({ ok: output.ok, price: output.data.price });
    assert.equal(
      await modelText(citable(makeTool(), view), OUTPUT),
      JSON.stringify({ toolCallId: "call-1", result: { ok: true, price: 236.1 } }),
    );
  });

  it("no cambia execute: el resultado completo sigue llegando a toolResults", async () => {
    const wrapped = citable(makeTool(), () => "vista");
    assert.ok(wrapped.execute);
    const output = await wrapped.execute({ ticker: "AAPL" }, { toolCallId: "call-1", messages: [], context: {} });
    assert.deepEqual(output, OUTPUT);
  });
});

describe("citableTools", () => {
  it("aplica la proyección solo a la herramienta que la declara", async () => {
    const tools = citableTools(
      { withView: makeTool(), withoutView: makeTool() },
      { withView: () => ({ projected: true }) },
    );
    assert.equal(await modelText(tools.withView, OUTPUT), JSON.stringify({ toolCallId: "call-1", result: { projected: true } }));
    assert.equal(await modelText(tools.withoutView, OUTPUT), JSON.stringify({ toolCallId: "call-1", result: OUTPUT }));
  });

  it("sin proyecciones, todas mandan el output entero", async () => {
    const tools = citableTools({ a: makeTool() });
    assert.equal(await modelText(tools.a, OUTPUT), JSON.stringify({ toolCallId: "call-1", result: OUTPUT }));
  });
});
