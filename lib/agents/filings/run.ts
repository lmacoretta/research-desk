import "server-only";

import {
  runAgent,
  type AgentRunResult,
  type RunAgentOptions,
} from "@/lib/agents/core/run";
import { createFilingsAgent } from "@/lib/agents/filings/agent";
import { filingsAgentDefinition } from "@/lib/agents/filings/definition";
import type { FilingsAnswer } from "@/lib/agents/filings/output-schema";
import type { FilingsSource } from "@/lib/filings/source/types";

/*
 * Una consulta al agente de Filings: el harness (`runAgent`) con la
 * definición y la fábrica de este agente. El trace, `isPartial`, la
 * verificación y los registros para evals están en `lib/agents/core/run.ts`.
 */

export type RunFilingsAgentOptions = RunAgentOptions<FilingsSource>;
export type FilingsRunResult = AgentRunResult<FilingsAnswer>;

export function runFilingsAgent(options: RunFilingsAgentOptions) {
  return runAgent(filingsAgentDefinition, createFilingsAgent, options);
}

export type FilingsRun = Awaited<ReturnType<typeof runFilingsAgent>>;
