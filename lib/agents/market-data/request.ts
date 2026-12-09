import "server-only";
import type { z } from "zod";

import { questionRequestSchema } from "@/lib/agents/core/request";
import { MAX_QUESTION_CHARS } from "@/lib/agents/market-data/config";

/*
 * Cuerpo del request del endpoint de Market Data: el esquema común de los
 * agentes (`lib/agents/core/request.ts`) con el tope de este agente.
 */
export const marketDataRequestSchema = questionRequestSchema(MAX_QUESTION_CHARS);

export type MarketDataRequest = z.infer<typeof marketDataRequestSchema>;
