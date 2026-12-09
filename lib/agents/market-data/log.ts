import "server-only";

import {
  describeError,
  logAgentError,
  type AgentErrorStage,
} from "@/lib/agents/core/log";
import { MARKET_DATA_AGENT_ID } from "@/lib/agents/market-data/definition";

/*
 * Registro de errores del agente de market data. El formato está en el
 * harness (`lib/agents/core/log.ts`); acá solo se fija el prefijo
 * `[market-data-agent]`.
 */

export { describeError };

export type MarketDataErrorStage = AgentErrorStage;

export function logMarketDataError(
  correlationId: string,
  stage: MarketDataErrorStage,
  error: unknown,
): void {
  logAgentError(MARKET_DATA_AGENT_ID, correlationId, stage, error);
}
