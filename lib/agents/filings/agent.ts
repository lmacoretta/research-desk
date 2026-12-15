import "server-only";
import { ToolLoopAgent } from "ai";

import {
  createAgentSettings,
  createAgentTools,
  type CreateAgentOptions,
} from "@/lib/agents/core/agent";
import { filingsAgentDefinition } from "@/lib/agents/filings/definition";
import type { FilingsSource } from "@/lib/filings/source/types";

/*
 * Agente de Filings: las piezas del harness con la definición de este
 * agente. El `ToolLoopAgent` se construye acá, con las herramientas
 * concretas, para que TypeScript verifique los settings sin aserciones (ver
 * `createAgentSettings`).
 */

export type CreateFilingsAgentOptions = CreateAgentOptions<FilingsSource>;

export function createFilingsAgent(options: CreateFilingsAgentOptions) {
  return new ToolLoopAgent({
    ...createAgentSettings(filingsAgentDefinition, options),
    tools: createAgentTools(filingsAgentDefinition, options),
  });
}

export type FilingsAgent = ReturnType<typeof createFilingsAgent>;
