import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { MarketDataAnswer } from "@/lib/agents/market-data/output-schema";

import { AgentTrace, TraceStepDetails } from "./agent-trace/agent-trace";
import type { TraceGroup } from "./agent-trace/types";
import { AnswerCard } from "./market-data/answer-card";
import { describeMarketDataStep } from "./market-data/describe-step";

/*
 * Render seguro (spec agent-chat-ui, "Render seguro"): el contenido del
 * modelo y de las herramientas sale escapado, como texto.
 */

const XSS = "<img src=x onerror=alert(1)>";
const ESCAPED = "&lt;img src=x onerror=alert(1)&gt;";

function assertEscaped(markup: string) {
  assert.ok(markup.includes(ESCAPED), "el contenido aparece escapado");
  assert.ok(!markup.includes("<img"), "no hay una etiqueta <img> real");
}

const answer: MarketDataAnswer = {
  summary: `Resumen ${XSS}`,
  dataPoints: [
    {
      label: `Precio ${XSS}`,
      value: 236.1,
      unit: "USD",
      ticker: "AAPL",
      toolCallId: "call-1",
      field: "price",
      date: null,
      source: {
        provider: "finnhub",
        endpoint: "quote",
        fetchedAt: "2026-11-30T14:32:00.000Z",
      },
    },
  ],
  isPartial: true,
  unavailable: [{ label: "P/E de ZZZZ", ticker: "ZZZZ", reason: XSS }],
};

describe("AnswerCard", () => {
  it("escapa el resumen, las etiquetas y los motivos", () => {
    assertEscaped(renderToStaticMarkup(<AnswerCard answer={answer} />));
  });

  it("muestra la métrica, su fuente, el aviso de parcial y los no disponibles", () => {
    const markup = renderToStaticMarkup(<AnswerCard answer={answer} />);
    assert.ok(markup.includes("$236.10"));
    assert.ok(markup.includes("Finnhub · quote"));
    assert.ok(markup.includes("Respuesta parcial"));
    assert.ok(markup.includes("No disponible: "));
    assert.ok(markup.includes("P/E de ZZZZ"));
  });
});

describe("AgentTrace", () => {
  it("escapa el texto de los pasos", () => {
    const groups: TraceGroup[] = [
      {
        id: "market-data",
        title: "Market data",
        steps: [
          {
            id: "call-1",
            status: "ok",
            text: `Paso ${XSS}`,
            detail: { toolName: "getQuote", input: {}, result: {} },
          },
        ],
      },
    ];
    assertEscaped(renderToStaticMarkup(<AgentTrace groups={groups} />));
  });

  it("escapa parámetros y resultado crudo en el detalle", () => {
    const markup = renderToStaticMarkup(
      <TraceStepDetails
        detail={{ toolName: "getQuote", input: { ticker: XSS }, result: { note: XSS } }}
      />,
    );
    assert.ok(markup.includes("getQuote"));
    assert.ok(!markup.includes("<img"));
    assert.ok(markup.includes("&lt;img"));
  });

  it("una parte dynamic-tool con INVALID_TICKER se muestra en estado error", () => {
    const step = describeMarketDataStep({
      type: "dynamic-tool",
      toolName: "getQuote",
      toolCallId: "call-2",
      state: "output-error",
      input: { ticker: "aapl" },
      errorText: JSON.stringify({ code: "INVALID_TICKER", message: "Invalid." }),
    });
    const markup = renderToStaticMarkup(
      <AgentTrace groups={[{ id: "g", title: "g", steps: [step] }]} />,
    );
    assert.ok(markup.includes('data-status="error"'));
    assert.ok(markup.includes("el ticker no es válido"));
    // El nombre de la herramienta no está en la línea: solo en el detalle.
    assert.ok(!markup.includes("getQuote"));
  });
});
