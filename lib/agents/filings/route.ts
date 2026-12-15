import "server-only";

import {
  createAgentRoute,
  type CreateAgentRouteOptions,
} from "@/lib/agents/core/route";
import { filingsAgentDefinition } from "@/lib/agents/filings/definition";
import { runFilingsAgent, type FilingsRun } from "@/lib/agents/filings/run";
import type { FilingsUIMessage } from "@/lib/agents/filings/ui-message";
import { toFilingsUIStream } from "@/lib/agents/filings/ui-stream";
import { createFilingsInputSchemas } from "@/lib/filings/tools";

/*
 * El handler de `POST /api/agents/filings` (Decisión 14): el handler común
 * (`createAgentRoute`) con la consulta y el stream de UI de este agente.
 *
 * Está en `lib/` y no en `app/` porque un archivo de route de Next solo
 * puede exportar los métodos HTTP y su configuración, y porque el `after` de
 * Next falla fuera de un request: los tests reemplazan `run` (para comprobar
 * que un 400 no llega al modelo) y `scheduleAfterResponse`.
 */

export type CreateFilingsRouteOptions = Partial<
  Pick<CreateAgentRouteOptions<FilingsRun, FilingsUIMessage>, "run" | "scheduleAfterResponse">
>;

export function createFilingsRoute({
  run = ({ question, correlationId, referenceDate }) =>
    runFilingsAgent({ question, correlationId, referenceDate }),
  scheduleAfterResponse,
}: CreateFilingsRouteOptions = {}) {
  return createAgentRoute<FilingsRun, FilingsUIMessage>({
    agentId: filingsAgentDefinition.id,
    maxQuestionChars: filingsAgentDefinition.limits.maxQuestionChars,
    run,
    toUIStream: ({ run: filingsRun, referenceDate, errorText, logError }) =>
      toFilingsUIStream({
        run: filingsRun,
        inputSchemas: createFilingsInputSchemas(() => referenceDate),
        errorText,
        logError,
      }),
    scheduleAfterResponse,
  });
}
