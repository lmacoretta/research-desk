import type { EvalSuite } from "@/evals/core/runner";
import { EVAL_CASES, EVAL_REFERENCE_DATE, type EvalCase } from "@/evals/market-data/cases";
import { checkCase } from "@/evals/market-data/checks";
import { runMarketDataAgent } from "@/lib/agents/market-data/run";
import { createFixtureSource } from "@/lib/market-data/source/fixtures";

/*
 * Conjunto de evals del agente de Market Data.
 *
 * Cada caso corre con el modelo real (consume créditos del gateway), la
 * fuente de fixtures inyectada y la fecha de referencia fija de los
 * fixtures. Espera `completion` sin leer el stream: es el mismo camino de
 * código que usa el endpoint.
 */

export const marketDataEvalSuite: EvalSuite<EvalCase> = {
  agent: "market-data",
  referenceDate: EVAL_REFERENCE_DATE,
  cases: EVAL_CASES,
  runCase: async (evalCase, correlationId) => {
    const { completion } = await runMarketDataAgent({
      question: evalCase.question,
      correlationId,
      source: createFixtureSource(),
      referenceDate: EVAL_REFERENCE_DATE,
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
