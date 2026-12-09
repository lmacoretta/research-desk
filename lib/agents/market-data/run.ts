import "server-only";

import {
  runAgent,
  type AgentRunResult,
  type AgentToolCallRecord,
  type AgentToolResultRecord,
  type RunAgentOptions,
} from "@/lib/agents/core/run";
import { createMarketDataAgent } from "@/lib/agents/market-data/agent";
import { marketDataAgentDefinition } from "@/lib/agents/market-data/definition";
import type { MarketDataAnswer } from "@/lib/agents/market-data/output-schema";
import type { MarketDataSource } from "@/lib/market-data/source/types";

/*
 * Una consulta al agente de market data: el harness (`runAgent`) con la
 * definición y la fábrica de este agente. El trace, `isPartial`, la
 * verificación y los registros para evals están en `lib/agents/core/run.ts`.
 */

export { MARKET_DATA_TRACE_NAME } from "@/lib/agents/market-data/definition";

export type RunMarketDataAgentOptions = RunAgentOptions<MarketDataSource>;
export type MarketDataToolCallRecord = AgentToolCallRecord;
export type MarketDataToolResultRecord = AgentToolResultRecord;
export type MarketDataRunResult = AgentRunResult<MarketDataAnswer>;

export function runMarketDataAgent(options: RunMarketDataAgentOptions) {
  return runAgent(marketDataAgentDefinition, createMarketDataAgent, options);
}

export type MarketDataRun = Awaited<ReturnType<typeof runMarketDataAgent>>;
