import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { STEP_LIMIT_NOTICE } from "@/lib/agents/core/prompt";
import { marketDataAgentDefinition } from "@/lib/agents/market-data/definition";
import { createFixtureSource } from "@/lib/market-data/source/fixtures";

/*
 * Invariantes de la migración de Market Data al harness (tarea 2.2 de
 * add-filings-agent): los nombres de telemetría, los límites y el texto del
 * prompt no cambian.
 *
 * Los hashes se tomaron del código anterior a la migración (commit 805130d),
 * con la fecha de referencia de las evals. Si el prompt cambia a propósito,
 * se actualizan en el mismo commit y se explica en el doc de la sección.
 */

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const PRE_MIGRATION_INSTRUCTIONS_SHA256 =
  "5c32c8f5c5a0f5652b3a2c194bdaca415bde84b25fc4dc92f95fd531fb37d82a";
const PRE_MIGRATION_STEP_LIMIT_NOTICE_SHA256 =
  "b60acd5f113eae3912c55133ecb6e9ca7c303f998f59d526ac151f8c58dceb24";

describe("marketDataAgentDefinition", () => {
  it("keeps the telemetry names", () => {
    assert.equal(marketDataAgentDefinition.id, "market-data-agent");
    assert.equal(marketDataAgentDefinition.traceName, "answer-market-data-question");
  });

  it("keeps the limits", () => {
    assert.deepEqual(marketDataAgentDefinition.limits, {
      maxSteps: 8,
      maxOutputTokens: 1024,
      maxQuestionChars: 500,
    });
  });

  it("keeps the instructions identical, character by character", () => {
    const instructions = marketDataAgentDefinition.buildInstructions(
      new Date("2025-01-31T21:00:00.000Z"),
    );
    assert.equal(instructions.length, 3940);
    assert.equal(sha256(instructions), PRE_MIGRATION_INSTRUCTIONS_SHA256);
    assert.equal(sha256(STEP_LIMIT_NOTICE), PRE_MIGRATION_STEP_LIMIT_NOTICE_SHA256);
  });

  it("keeps the structured output name", () => {
    assert.equal(marketDataAgentDefinition.modelOutput.name, "market_data_answer");
  });

  it("creates the three tools with the same input schemas the redactor uses", () => {
    const now = () => new Date("2025-01-31T21:00:00.000Z");
    const tools = marketDataAgentDefinition.createTools(createFixtureSource(), now);
    const schemas = marketDataAgentDefinition.createInputSchemas(now);
    assert.deepEqual(Object.keys(tools), ["getQuote", "getHistoricalPrices", "getKeyMetrics"]);
    assert.deepEqual(Object.keys(schemas), Object.keys(tools));
  });
});
