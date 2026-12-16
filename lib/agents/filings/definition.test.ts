import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MockLanguageModelV4 } from "ai/test";

import { createAgentSettings } from "@/lib/agents/core/agent";
import { filingsAgentDefinition } from "@/lib/agents/filings/definition";
import { createSecFixtureSource } from "@/lib/filings/source/fixtures";
import { FIXTURE_REFERENCE_DATE } from "@/lib/filings/test-fixtures";
import { toModelView } from "@/lib/filings/tools";

/* Tarea 6.3: definición del agente de Filings para el harness. */

describe("filingsAgentDefinition", () => {
  it("usa sus propios nombres de telemetría", () => {
    assert.equal(filingsAgentDefinition.id, "filings-agent");
    assert.equal(filingsAgentDefinition.traceName, "answer-filings-question");
    assert.equal(filingsAgentDefinition.modelOutput.name, "filings_answer");
  });

  it("fija los límites acordados (6 pasos, 4096 tokens, 500 caracteres)", () => {
    assert.deepEqual(filingsAgentDefinition.limits, {
      maxSteps: 6,
      maxOutputTokens: 4096,
      maxQuestionChars: 500,
    });
  });

  it("solo tiene getFinancials, con el mismo esquema de input que usa el redactor", () => {
    const now = () => FIXTURE_REFERENCE_DATE;
    const tools = filingsAgentDefinition.createTools(createSecFixtureSource(), now);
    const schemas = filingsAgentDefinition.createInputSchemas(now);
    assert.deepEqual(Object.keys(tools), ["getFinancials"]);
    assert.deepEqual(Object.keys(schemas), Object.keys(tools));
  });

  it("el modelo ve la vista sin facts de getFinancials", () => {
    assert.equal(filingsAgentDefinition.modelViews.getFinancials, toModelView);
  });

  it("el functionId de telemetría del ToolLoopAgent es el id del agente", () => {
    const settings = createAgentSettings(filingsAgentDefinition, {
      source: createSecFixtureSource(),
      referenceDate: FIXTURE_REFERENCE_DATE,
      model: new MockLanguageModelV4(),
    });
    assert.deepEqual(settings.telemetry, { functionId: "filings-agent" });
    assert.equal(settings.maxOutputTokens, 4096);
  });

  it("las instrucciones llevan la fecha de referencia", () => {
    assert.match(filingsAgentDefinition.buildInstructions(FIXTURE_REFERENCE_DATE), /today is 2026-12-09/);
  });
});
