import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";

import {
  createUnavailableList,
  indexSuccessfulResults,
  sameNumber,
  UNVERIFIED_REASON,
  verifyCitations,
  type CellRead,
} from "@/lib/agents/core/verify";

/*
 * Base de la verificación de fuentes del harness, con un agente de juguete:
 * cada resultado trae `cells` (nombre → número o null) y cada cita nombra
 * una celda. Los casos de cada agente real están en sus propios tests.
 */

const resultSchema = z.object({
  ok: z.literal(true),
  data: z.object({ cells: z.record(z.string(), z.number().nullable()) }),
  provenance: z.object({ ticker: z.string() }),
});
type ToyResult = z.infer<typeof resultSchema>;
type ToyCitation = { toolCallId: string; ticker: string; value: number; cell: string; label: string };

const MISSING_REASON = "la fuente no informa este dato";

function readCell(result: ToyResult, citation: ToyCitation): CellRead {
  const value = result.data.cells[citation.cell];
  if (value === undefined) return { kind: "invalid" };
  if (value === null) return { kind: "missing", reason: MISSING_REASON };
  return { kind: "number", value };
}

const TOOL_RESULTS = [
  { toolCallId: "call-aapl", output: { ok: true, data: { cells: { price: 236, pe: null } }, provenance: { ticker: "AAPL" } } },
  { toolCallId: "call-msft", output: { ok: true, data: { cells: { price: 415.06 } }, provenance: { ticker: "MSFT" } } },
  { toolCallId: "call-error", output: { ok: false, error: { code: "NOT_FOUND", message: "x" } } },
];

function verify(citations: ToyCitation[], modelUnavailable: Array<{ label: string; ticker: string | null; reason: string }> = []) {
  const unavailable = createUnavailableList(modelUnavailable);
  const verified = verifyCitations({
    citations,
    results: indexSuccessfulResults(TOOL_RESULTS, resultSchema),
    unavailable,
    read: readCell,
    labelOf: (citation) => citation.label,
    toVerified: (citation, result) => ({ label: citation.label, value: citation.value, ticker: result.provenance.ticker }),
  });
  return { verified, unavailable: unavailable.items };
}

const cite = (overrides: Partial<ToyCitation>): ToyCitation => ({
  toolCallId: "call-aapl",
  ticker: "AAPL",
  value: 236,
  cell: "price",
  label: "Precio AAPL",
  ...overrides,
});

describe("verifyCitations", () => {
  it("accepts a citation whose cell has the same value", () => {
    const { verified, unavailable } = verify([cite({})]);
    assert.deepEqual(verified, [{ label: "Precio AAPL", value: 236, ticker: "AAPL" }]);
    assert.deepEqual(unavailable, []);
  });

  it("rejects a citation of a result of another ticker", () => {
    const { verified, unavailable } = verify([cite({ toolCallId: "call-msft", value: 415.06 })]);
    assert.deepEqual(verified, []);
    assert.deepEqual(unavailable, [{ label: "Precio AAPL", ticker: "AAPL", reason: UNVERIFIED_REASON }]);
  });

  it("rejects a value that does not match the cell", () => {
    const { verified, unavailable } = verify([cite({ value: 236.1 })]);
    assert.deepEqual(verified, []);
    assert.equal(unavailable[0].reason, UNVERIFIED_REASON);
  });

  it("lists a cell without value with the agent's reason, even if the model wrote a number", () => {
    const { verified, unavailable } = verify([cite({ cell: "pe", value: 37.8, label: "P/E AAPL" })]);
    assert.deepEqual(verified, []);
    assert.deepEqual(unavailable, [{ label: "P/E AAPL", ticker: "AAPL", reason: MISSING_REASON }]);
  });

  it("rejects citations of failed or unknown calls", () => {
    const { verified, unavailable } = verify([
      cite({ toolCallId: "call-error", label: "A" }),
      cite({ toolCallId: "call-invented", label: "B" }),
    ]);
    assert.deepEqual(verified, []);
    assert.deepEqual(unavailable.map((item) => item.reason), [UNVERIFIED_REASON, UNVERIFIED_REASON]);
  });

  it("does not duplicate an item the model already listed (same ticker and label)", () => {
    const { unavailable } = verify(
      [cite({ value: 1, label: "  precio aapl " })],
      [{ label: "Precio AAPL", ticker: "AAPL", reason: "sin datos" }],
    );
    assert.deepEqual(unavailable, [{ label: "Precio AAPL", ticker: "AAPL", reason: "sin datos" }]);
  });
});

describe("sameNumber", () => {
  it("tolerates floating point error but not rounding", () => {
    assert.equal(sameNumber(0.1 + 0.2, 0.3), true);
    // Redondear 236.104 a 2 decimales ya es otro número.
    assert.equal(sameNumber(236.1, 236.104), false);
  });
});
