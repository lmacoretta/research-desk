import "server-only";
import { toUIMessageStream, type InferUIMessageChunk } from "ai";

import {
  agentUIStreamOptions,
  finishAgentUIStream,
  type AgentUIChunks,
} from "@/lib/agents/core/ui-stream";
import type { FilingsAnswer } from "@/lib/agents/filings/output-schema";
import type { FilingsRun } from "@/lib/agents/filings/run";
import type { FilingsUIMessage } from "@/lib/agents/filings/ui-message";
import type { FilingsInputSchemas, FilingsTools } from "@/lib/filings/tools";

/*
 * Stream de UI del agente de Filings. El filtrado (sin texto estructurado,
 * errores de herramienta redactados, `data-answer` al final) está en el
 * harness (`lib/agents/core/ui-stream.ts`); acá se fijan los tipos de la
 * herramienta (`tool-getFinancials`) y de la respuesta de este agente.
 *
 * La parte `tool-getFinancials` lleva el resultado completo de la
 * herramienta, con la procedencia de cada celda: el modelo ve una vista más
 * chica (`toModelView`), pero el cliente puede mostrar de dónde sale cada
 * número.
 */

export type FilingsUIChunk = InferUIMessageChunk<FilingsUIMessage>;

const FILINGS_UI_CHUNKS: AgentUIChunks<FilingsUIChunk, FilingsAnswer> = {
  answer: (answer) => ({ type: "data-answer", data: answer }),
  finish: { type: "finish" },
  error: (errorText) => ({ type: "error", errorText }),
};

export type FilingsUIStreamOptions = {
  run: FilingsRun;
  /** Los mismos esquemas (y reloj) que usan las herramientas de la consulta. */
  inputSchemas: FilingsInputSchemas;
  /** Texto genérico (con la referencia) que recibe el cliente ante una falla. */
  errorText: string;
  /**
   * Registra una falla que no pasó por el stream del agente, por ejemplo una
   * respuesta final que no valida. Los errores del stream ya los registra
   * el harness (ver `lib/agents/core/run.ts`).
   */
  logError: (error: unknown) => void;
};

export function toFilingsUIStream({
  run,
  inputSchemas,
  errorText,
  logError,
}: FilingsUIStreamOptions): ReadableStream<FilingsUIChunk> {
  return finishAgentUIStream(
    toUIMessageStream<FilingsTools, FilingsUIMessage>({
      stream: run.stream,
      ...agentUIStreamOptions(errorText),
    }),
    {
      completion: run.completion,
      inputSchemas,
      errorText,
      logError,
      chunks: FILINGS_UI_CHUNKS,
    },
  );
}
