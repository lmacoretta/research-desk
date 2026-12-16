import "server-only";

import type { AgentDefinition } from "@/lib/agents/core/definition";
import {
  MAX_OUTPUT_TOKENS,
  MAX_QUESTION_CHARS,
  MAX_STEPS,
} from "@/lib/agents/filings/config";
import {
  filingsAnswerSchema,
  modelAnswerSchema,
  type FilingsAnswer,
  type ModelAnswer,
} from "@/lib/agents/filings/output-schema";
import { buildFilingsInstructions } from "@/lib/agents/filings/prompt";
import { verifyFilingsSources } from "@/lib/agents/filings/verify-sources";
import { getFilingsModel } from "@/lib/llm/models";
import { getFilingsSource } from "@/lib/filings/source";
import type { FilingsSource } from "@/lib/filings/source/types";
import {
  createFilingsInputSchemas,
  createFilingsTools,
  toModelView,
  type FilingsTools,
} from "@/lib/filings/tools";

/*
 * Definición del agente de Filings para el harness (`lib/agents/core/`).
 *
 * Lo propio de este agente: nombres de telemetría, límites, modelo
 * (`MODEL_FILINGS`), fuente (`FILINGS_SOURCE`), prompt, la herramienta
 * `getFinancials`, la vista que ve el modelo, el esquema de salida y la
 * verificación por celda. El loop, el trace, el stream de UI y el endpoint
 * los pone el harness.
 *
 * `modelViews`: el modelo recibe `toModelView` del resultado (sin los facts
 * de la SEC, unas seis veces más chico); `toolResults`, la UI y la
 * verificación siguen viendo el resultado completo.
 */

export const FILINGS_AGENT_ID = "filings-agent";
export const FILINGS_TRACE_NAME = "answer-filings-question";

export const filingsAgentDefinition = {
  id: FILINGS_AGENT_ID,
  traceName: FILINGS_TRACE_NAME,
  limits: {
    maxSteps: MAX_STEPS,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    maxQuestionChars: MAX_QUESTION_CHARS,
  },
  getModel: getFilingsModel,
  getSource: getFilingsSource,
  buildInstructions: buildFilingsInstructions,
  createTools: (source, now) => createFilingsTools(source, { now }),
  createInputSchemas: (now) => createFilingsInputSchemas(now),
  modelViews: { getFinancials: toModelView },
  modelOutput: {
    name: "filings_answer",
    description:
      "Answer to a question about a company's financial statements, citing the tool call and cell of each data point.",
    schema: modelAnswerSchema,
  },
  finalize: verifyFilingsSources,
  answerSchema: filingsAnswerSchema,
} satisfies AgentDefinition<FilingsSource, FilingsTools, ModelAnswer, FilingsAnswer>;
