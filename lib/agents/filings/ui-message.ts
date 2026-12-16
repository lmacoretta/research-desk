import "server-only";
import type { InferAgentUIMessage, UIMessage } from "ai";

import type { FilingsAgent } from "@/lib/agents/filings/agent";
import type { FilingsAnswer } from "@/lib/agents/filings/output-schema";

/*
 * Tipo de los mensajes de UI del agente de Filings (Decisión 14): lo va a
 * consumir el router.
 *
 * - La parte `tool-getFinancials` sale de la herramienta vía
 *   `InferAgentUIMessage`, con el resultado completo (no la vista del modelo).
 * - `InferAgentUIMessage` fija las partes de datos en `never`, así que se toma
 *   solo su parámetro de herramientas y se agrega `data-answer`: la respuesta
 *   final ya verificada que escribe el endpoint.
 * - El cliente lo importa con `import type`, que se borra al compilar.
 */

export type FilingsUITools =
  InferAgentUIMessage<FilingsAgent> extends UIMessage<unknown, never, infer TOOLS>
    ? TOOLS
    : never;

export type FilingsDataParts = {
  answer: FilingsAnswer;
};

export type FilingsUIMessage = UIMessage<unknown, FilingsDataParts, FilingsUITools>;
