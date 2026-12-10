import { createAgentRoute } from "@/lib/agents/core/route";
import { marketDataAgentDefinition } from "@/lib/agents/market-data/definition";
import { runMarketDataAgent } from "@/lib/agents/market-data/run";
import type { MarketDataUIMessage } from "@/lib/agents/market-data/ui-message";
import { toMarketDataUIStream } from "@/lib/agents/market-data/ui-stream";
import { createMarketDataInputSchemas } from "@/lib/market-data/tools";

/*
 * POST /api/agents/market-data
 *
 * El handler común de los agentes (`lib/agents/core/route.ts`): cuerpo
 * `{ question }` validado, `correlationId`, errores genéricos, UI message
 * stream con `data-answer` al final y `after(forceFlush)`. Acá solo se
 * conecta la consulta y el stream de UI de este agente.
 */

export const POST = createAgentRoute<
  Awaited<ReturnType<typeof runMarketDataAgent>>,
  MarketDataUIMessage
>({
  agentId: marketDataAgentDefinition.id,
  maxQuestionChars: marketDataAgentDefinition.limits.maxQuestionChars,
  run: ({ question, correlationId, referenceDate }) =>
    runMarketDataAgent({ question, correlationId, referenceDate }),
  toUIStream: ({ run, referenceDate, errorText, logError }) =>
    toMarketDataUIStream({
      run,
      inputSchemas: createMarketDataInputSchemas(() => referenceDate),
      errorText,
      logError,
    }),
});
