import "server-only";
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  type InferUIMessageChunk,
  type UIMessage,
} from "ai";
import { after } from "next/server";

import { logAgentError } from "@/lib/agents/core/log";
import { questionRequestSchema } from "@/lib/agents/core/request";
import { forceFlush } from "@/lib/observability/tracing";

/*
 * El handler `POST` de un agente: `POST /api/agents/<agente>`.
 *
 * - Cuerpo `{ question }` validado con zod `.strict()`. Si falla (JSON
 *   inválido, campo extra, vacía o más larga que el tope del agente): 400
 *   genérico, sin invocar al modelo.
 * - Cada request tiene un `correlationId` que va en el header
 *   `x-correlation-id`, en los mensajes de error al cliente, en los logs y en
 *   la metadata del trace (lo propaga `runAgent`).
 * - La respuesta es un UI message stream: partes `tool-*` a medida que corren
 *   las herramientas y, al final, `data-answer` con la respuesta verificada.
 *   La conversión y el filtrado los hace el stream de UI del agente.
 * - Errores: al cliente, siempre el mismo texto genérico con la referencia.
 *   El detalle va solo al log del servidor, una vez por falla: los errores
 *   del modelo los registra `runAgent` y los demás, este handler. Una
 *   configuración faltante (`EnvError`) se detecta antes de abrir el stream
 *   y responde 500; un error durante la consulta llega como chunk `error`
 *   dentro del stream, porque el 200 ya se envió.
 * - Tracing: `after(forceFlush)` exporta los spans de la consulta cuando la
 *   respuesta terminó (el stream incluido), sin demorarla. Se agenda antes
 *   de correr el agente para cubrir también el 500 de configuración.
 *   `forceFlush` nunca lanza y sin Langfuse no hace nada.
 */

export const CORRELATION_HEADER = "x-correlation-id";
export const INVALID_REQUEST_MESSAGE = "La solicitud no es válida.";

export function genericErrorMessage(correlationId: string): string {
  return `No pudimos completar la consulta. Referencia: ${correlationId}`;
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

/** Lo que el handler necesita de una consulta en curso. */
type AgentRun = { completion: Promise<unknown> };

export type CreateAgentRouteOptions<RUN extends AgentRun, UI_MESSAGE extends UIMessage> = {
  /** Prefijo de los logs (`[market-data-agent]`). */
  agentId: string;
  maxQuestionChars: number;
  /**
   * Arranca la consulta. La misma fecha es el "hoy" del prompt, el reloj de
   * las herramientas y el de la revalidación de inputs rechazados.
   */
  run: (options: {
    question: string;
    correlationId: string;
    referenceDate: Date;
  }) => Promise<RUN>;
  /** El stream de UI del agente para esa consulta. */
  toUIStream: (options: {
    run: RUN;
    referenceDate: Date;
    errorText: string;
    logError: (error: unknown) => void;
  }) => ReadableStream<InferUIMessageChunk<UI_MESSAGE>>;
  /** `after` de Next. Se inyecta en los tests, que corren fuera de un request. */
  scheduleAfterResponse?: (task: () => Promise<void>) => void;
};

export function createAgentRoute<RUN extends AgentRun, UI_MESSAGE extends UIMessage>({
  agentId,
  maxQuestionChars,
  run: startRun,
  toUIStream,
  scheduleAfterResponse = after,
}: CreateAgentRouteOptions<RUN, UI_MESSAGE>) {
  const requestSchema = questionRequestSchema(maxQuestionChars);

  return async function POST(request: Request): Promise<Response> {
    const body = await readJsonBody(request);
    const correlationId = crypto.randomUUID();
    const headers = { [CORRELATION_HEADER]: correlationId };

    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: INVALID_REQUEST_MESSAGE },
        { status: 400, headers },
      );
    }

    const referenceDate = new Date();

    scheduleAfterResponse(forceFlush);

    let run: RUN;
    try {
      run = await startRun({
        question: parsed.data.question,
        correlationId,
        referenceDate,
      });
    } catch (error) {
      logAgentError(agentId, correlationId, "setup", error);
      return Response.json(
        { error: genericErrorMessage(correlationId) },
        { status: 500, headers },
      );
    }

    const errorText = genericErrorMessage(correlationId);
    const logAnswerError = (error: unknown) =>
      logAgentError(agentId, correlationId, "answer", error);

    const stream = createUIMessageStream<UI_MESSAGE>({
      execute: ({ writer }) => {
        writer.merge(
          toUIStream({ run, referenceDate, errorText, logError: logAnswerError }),
        );
      },
      // Fallas del propio armado del stream (no del agente): log + genérico.
      onError: (error) => {
        logAnswerError(error);
        return errorText;
      },
    });

    return createUIMessageStreamResponse({ stream, headers });
  };
}
