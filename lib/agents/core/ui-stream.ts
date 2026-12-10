import "server-only";
import type { UIMessageChunk } from "ai";
import type { z } from "zod";

import {
  toolError,
  toolErrorFromInputIssues,
  type ToolError,
} from "@/lib/tools/errors";

/*
 * Stream de UI de un agente, común a todos.
 *
 * Convierte el stream del agente en chunks de UI y, antes de que salgan al
 * cliente:
 * - quita las partes de texto: son el JSON del objeto estructurado a medio
 *   generar. La respuesta llega entera y verificada en `data-answer`;
 * - reemplaza el `errorText` de los chunks `tool-input-error` y
 *   `tool-output-error` por `{ code, message }` de un conjunto cerrado
 *   (`createToolErrorRedactor`), así el cliente nunca recibe el texto del SDK;
 * - al final escribe `data-answer` con la respuesta ya verificada y después
 *   `finish`. Si la consulta falla, escribe un solo chunk `error` genérico.
 *
 * El modelo sigue recibiendo el mensaje de validación original (con los
 * issues de zod) para poder corregirse: el reemplazo afecta solo al cliente.
 *
 * Tipos: los chunks salen con el tipo del mensaje de UI de cada agente (sus
 * herramientas y su `data-answer`). TypeScript no puede construir un chunk
 * de un tipo genérico, así que el agente pasa los tres que el harness
 * escribe (`AgentUIChunks`) ya con su tipo concreto.
 */

/** Esquemas de input de las herramientas de un agente, por nombre. */
export type ToolInputSchemas = Readonly<Record<string, z.ZodType>>;

const STRUCTURED_TEXT_CHUNKS = new Set<UIMessageChunk["type"]>([
  "text-start",
  "text-delta",
  "text-end",
]);

/**
 * Error tipado para un input que el SDK rechazó: se revalida con el mismo
 * esquema de la herramienta y se mapea con `toolErrorFromInputIssues`.
 * Una herramienta desconocida (el modelo inventó un nombre) o un input que
 * igual valida (no debería pasar) quedan como `INVALID_INPUT`.
 */
export function toolErrorForInvalidInput(
  inputSchemas: ToolInputSchemas,
  toolName: string,
  input: unknown,
): ToolError {
  if (!Object.hasOwn(inputSchemas, toolName)) {
    return toolError("INVALID_INPUT");
  }
  const parsed = inputSchemas[toolName].safeParse(input);
  return parsed.success
    ? toolError("INVALID_INPUT")
    : toolErrorFromInputIssues(parsed.error);
}

/**
 * Devuelve una función con estado que reemplaza el `errorText` de los chunks
 * de error de herramienta. Una instancia por consulta: recuerda el texto de
 * cada `toolCallId` inválido para que el `tool-output-error` de esa misma
 * llamada reciba el mismo texto. Cualquier otro `tool-output-error` (una
 * herramienta que lanzó, cosa que `execute` evita) es `UPSTREAM_UNAVAILABLE`.
 */
export function createToolErrorRedactor(inputSchemas: ToolInputSchemas) {
  const errorTextByToolCallId = new Map<string, string>();

  return <CHUNK extends UIMessageChunk>(chunk: CHUNK): CHUNK => {
    // Se lee como el tipo base para que TypeScript pueda distinguir el tipo
    // de chunk; el que sale conserva el tipo del agente.
    const base: UIMessageChunk = chunk;
    switch (base.type) {
      case "tool-input-error": {
        const errorText = JSON.stringify(
          toolErrorForInvalidInput(inputSchemas, base.toolName, base.input),
        );
        errorTextByToolCallId.set(base.toolCallId, errorText);
        return { ...chunk, errorText };
      }
      case "tool-output-error":
        return {
          ...chunk,
          errorText:
            errorTextByToolCallId.get(base.toolCallId) ??
            JSON.stringify(toolError("UPSTREAM_UNAVAILABLE")),
        };
      default:
        return chunk;
    }
  };
}

/**
 * Opciones de `toUIMessageStream` que comparten todos los agentes. El agente
 * llama a `toUIMessageStream` con sus tipos y estas opciones.
 */
export function agentUIStreamOptions(errorText: string) {
  return {
    // Errores del stream (por ejemplo, el gateway): el cliente recibe solo
    // el texto genérico. El detalle ya quedó en el log del agente.
    onError: () => errorText,
    // Los errores de herramienta no pasan por `onError` (no son fallas del
    // sistema): los reemplaza el redactor a partir del input.
    redactToolErrors: false,
    // La UI no muestra razonamiento: no se envía.
    sendReasoning: false,
    // `finish` se escribe después de `data-answer`.
    sendFinish: false,
  } as const;
}

/** Los chunks que escribe el harness, con el tipo concreto del agente. */
export type AgentUIChunks<CHUNK, ANSWER> = {
  answer: (answer: ANSWER) => CHUNK;
  finish: CHUNK;
  error: (errorText: string) => CHUNK;
};

export type FinishAgentUIStreamOptions<CHUNK, ANSWER> = {
  completion: Promise<{ answer: ANSWER }>;
  /** Los mismos esquemas (y reloj) que usan las herramientas de la consulta. */
  inputSchemas: ToolInputSchemas;
  /** Texto genérico (con la referencia) que recibe el cliente ante una falla. */
  errorText: string;
  /**
   * Registra una falla que no pasó por el stream del agente, por ejemplo una
   * respuesta final que no valida. Los errores del stream ya los registra
   * el harness (ver run.ts), así que no se registran dos veces.
   */
  logError: (error: unknown) => void;
  chunks: AgentUIChunks<CHUNK, ANSWER>;
};

/**
 * Filtra y completa el stream de UI que armó el agente con
 * `toUIMessageStream`: quita el texto, redacta los errores de herramienta y
 * termina con la respuesta verificada.
 */
export function finishAgentUIStream<CHUNK extends UIMessageChunk, ANSWER>(
  uiStream: ReadableStream<CHUNK>,
  { completion, inputSchemas, errorText, logError, chunks }: FinishAgentUIStreamOptions<CHUNK, ANSWER>,
): ReadableStream<CHUNK> {
  const redact = createToolErrorRedactor(inputSchemas);
  let errorSent = false;

  // Si el cliente corta la conexión, `flush` no corre y nadie espera
  // `completion`: sin este handler, su rechazo quedaría sin manejar.
  completion.catch(() => undefined);

  return uiStream.pipeThrough(
    new TransformStream<CHUNK, CHUNK>({
      transform(chunk, controller) {
        if (STRUCTURED_TEXT_CHUNKS.has(chunk.type)) {
          return;
        }
        if (chunk.type === "error") {
          errorSent = true;
        }
        controller.enqueue(redact(chunk));
      },

      // Corre cuando el stream del agente terminó: todas las partes de
      // herramientas ya salieron y solo falta la respuesta verificada.
      async flush(controller) {
        try {
          const { answer } = await completion;
          controller.enqueue(chunks.answer(answer));
          controller.enqueue(chunks.finish);
        } catch (error) {
          // Si el stream ya informó el error, esta es la misma falla vista
          // desde `completion` (un `NoOutputGeneratedError` sin detalle): no
          // se registra ni se manda otro chunk de error.
          if (!errorSent) {
            logError(error);
            controller.enqueue(chunks.error(errorText));
          }
        }
      },
    }),
  );
}
