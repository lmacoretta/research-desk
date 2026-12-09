import "server-only";

import type { AgentDefinition } from "@/lib/agents/core/definition";
import {
  MAX_OUTPUT_TOKENS,
  MAX_QUESTION_CHARS,
  MAX_STEPS,
} from "@/lib/agents/market-data/config";
import {
  marketDataAnswerSchema,
  modelAnswerSchema,
  type MarketDataAnswer,
  type ModelAnswer,
} from "@/lib/agents/market-data/output-schema";
import { buildMarketDataInstructions } from "@/lib/agents/market-data/prompt";
import { verifySources } from "@/lib/agents/market-data/verify-sources";
import { getMarketDataModel } from "@/lib/llm/models";
import { getMarketDataSource } from "@/lib/market-data/source";
import type { MarketDataSource } from "@/lib/market-data/source/types";
import {
  createMarketDataInputSchemas,
  createMarketDataTools,
  type MarketDataTools,
} from "@/lib/market-data/tools";

/*
 * Definición del agente de Market Data para el harness (`lib/agents/core/`).
 *
 * Es todo lo que este agente aporta: nombres de telemetría, límites, modelo,
 * fuente, prompt, herramientas, esquema de salida y verificación. El loop,
 * el trace, el stream de UI y el endpoint los pone el harness.
 *
 * Los nombres (`market-data-agent`, `answer-market-data-question`) son los
 * mismos que antes de la migración: dashboards y filtros de Langfuse y los
 * logs dependen de ellos.
 */

export const MARKET_DATA_AGENT_ID = "market-data-agent";
export const MARKET_DATA_TRACE_NAME = "answer-market-data-question";

export const marketDataAgentDefinition = {
  id: MARKET_DATA_AGENT_ID,
  traceName: MARKET_DATA_TRACE_NAME,
  limits: {
    maxSteps: MAX_STEPS,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    maxQuestionChars: MAX_QUESTION_CHARS,
  },
  getModel: getMarketDataModel,
  getSource: getMarketDataSource,
  buildInstructions: buildMarketDataInstructions,
  createTools: (source, now) => createMarketDataTools(source, { now }),
  createInputSchemas: (now) => createMarketDataInputSchemas(now),
  modelOutput: {
    name: "market_data_answer",
    description: "Answer to a stock market data question, citing the tool call of each data point.",
    schema: modelAnswerSchema,
  },
  // Verifica cada dato contra su campo de origen, calcula las variaciones y
  // reemplaza sus marcadores en el resumen.
  finalize: verifySources,
  answerSchema: marketDataAnswerSchema,
} satisfies AgentDefinition<
  MarketDataSource,
  MarketDataTools,
  ModelAnswer,
  MarketDataAnswer
>;
