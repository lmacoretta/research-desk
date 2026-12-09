import "server-only";
import { ToolLoopAgent } from "ai";

import {
  createAgentSettings,
  createAgentTools,
  type CreateAgentOptions,
} from "@/lib/agents/core/agent";
import {
  MARKET_DATA_AGENT_ID,
  marketDataAgentDefinition,
} from "@/lib/agents/market-data/definition";
import type { MarketDataSource } from "@/lib/market-data/source/types";

/*
 * Agente de market data: las piezas del harness (`lib/agents/core/agent.ts`)
 * con la definición de este agente. El loop, los límites, el último paso sin
 * herramientas y la cita del `toolCallId` están en el harness.
 *
 * El `ToolLoopAgent` se construye acá, con las herramientas concretas, para
 * que TypeScript verifique los settings sin aserciones (ver
 * `createAgentSettings`).
 */

export const MARKET_DATA_AGENT_FUNCTION_ID = MARKET_DATA_AGENT_ID;

export type CreateMarketDataAgentOptions = CreateAgentOptions<MarketDataSource>;

export function createMarketDataAgent(options: CreateMarketDataAgentOptions) {
  return new ToolLoopAgent({
    ...createAgentSettings(marketDataAgentDefinition, options),
    tools: createAgentTools(marketDataAgentDefinition, options),
  });
}

export type MarketDataAgent = ReturnType<typeof createMarketDataAgent>;
