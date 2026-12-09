import "server-only";
import { toUIMessageStream, type InferUIMessageChunk } from "ai";

import {
  agentUIStreamOptions,
  createToolErrorRedactor,
  finishAgentUIStream,
  type AgentUIChunks,
} from "@/lib/agents/core/ui-stream";
import type { MarketDataAnswer } from "@/lib/agents/market-data/output-schema";
import type { MarketDataRun } from "@/lib/agents/market-data/run";
import type { MarketDataUIMessage } from "@/lib/agents/market-data/ui-message";
import type {
  MarketDataInputSchemas,
  MarketDataTools,
} from "@/lib/market-data/tools";

/*
 * Stream de UI del agente de market data. El filtrado (sin texto
 * estructurado, errores de herramienta redactados, `data-answer` al final)
 * está en el harness (`lib/agents/core/ui-stream.ts`); acá se fijan los
 * tipos de las herramientas y de la respuesta de este agente.
 */

export type MarketDataUIChunk = InferUIMessageChunk<MarketDataUIMessage>;

export { createToolErrorRedactor };

const MARKET_DATA_UI_CHUNKS: AgentUIChunks<MarketDataUIChunk, MarketDataAnswer> = {
  answer: (answer) => ({ type: "data-answer", data: answer }),
  finish: { type: "finish" },
  error: (errorText) => ({ type: "error", errorText }),
};

export type MarketDataUIStreamOptions = {
  run: MarketDataRun;
  /** Los mismos esquemas (y reloj) que usan las herramientas de la consulta. */
  inputSchemas: MarketDataInputSchemas;
  /** Texto genérico (con la referencia) que recibe el cliente ante una falla. */
  errorText: string;
  /**
   * Registra una falla que no pasó por el stream del agente, por ejemplo una
   * respuesta final que no valida. Los errores del stream ya los registra
   * el agente (ver run.ts), así que no se registran dos veces.
   */
  logError: (error: unknown) => void;
};

export function toMarketDataUIStream({
  run,
  inputSchemas,
  errorText,
  logError,
}: MarketDataUIStreamOptions): ReadableStream<MarketDataUIChunk> {
  return finishAgentUIStream(
    toUIMessageStream<MarketDataTools, MarketDataUIMessage>({
      stream: run.stream,
      ...agentUIStreamOptions(errorText),
    }),
    {
      completion: run.completion,
      inputSchemas,
      errorText,
      logError,
      chunks: MARKET_DATA_UI_CHUNKS,
    },
  );
}
