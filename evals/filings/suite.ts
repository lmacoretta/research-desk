import type { EvalSuite } from "@/evals/core/runner";
import {
  FILINGS_EVAL_CASES,
  FILINGS_EVAL_REFERENCE_DATE,
  type FilingsEvalCase,
} from "@/evals/filings/cases";
import { checkCase } from "@/evals/filings/checks";
import { runFilingsAgent } from "@/lib/agents/filings/run";
import { createSecFixtureSource } from "@/lib/filings/source/fixtures";

/*
 * Conjunto de evals del agente de Filings.
 *
 * Cada caso corre con el modelo real (consume créditos del gateway), la
 * fuente de fixtures de la SEC inyectada y la fecha de referencia de la
 * descarga. Espera `completion` sin leer el stream: es el mismo camino de
 * código que usa el endpoint.
 */

export const filingsEvalSuite: EvalSuite<FilingsEvalCase> = {
  agent: "filings",
  referenceDate: FILINGS_EVAL_REFERENCE_DATE,
  cases: FILINGS_EVAL_CASES,
  runCase: async (evalCase, correlationId) => {
    const { completion } = await runFilingsAgent({
      question: evalCase.question,
      correlationId,
      source: createSecFixtureSource(),
      referenceDate: FILINGS_EVAL_REFERENCE_DATE,
    });
    const result = await completion;
    return {
      outcome: checkCase(evalCase, result),
      steps: result.stepCount,
      inputTokens: result.usage.inputTokens ?? 0,
      outputTokens: result.usage.outputTokens ?? 0,
    };
  },
};
