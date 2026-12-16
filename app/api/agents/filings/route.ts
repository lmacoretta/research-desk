import { createFilingsRoute } from "@/lib/agents/filings/route";

/*
 * POST /api/agents/filings
 *
 * El handler común de los agentes (`lib/agents/core/route.ts`): cuerpo
 * `{ question }` validado, `correlationId`, errores genéricos, UI message
 * stream con las partes `tool-getFinancials` y `data-answer` al final, y
 * `after(forceFlush)`. La fuente de datos sale de `FILINGS_SOURCE`.
 */

export const POST = createFilingsRoute();
