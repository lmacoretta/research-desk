import { z } from "zod";

import type { ToolErrorCode } from "@/lib/tools/errors";

/*
 * Esquemas que necesita el cliente (Decisión 8 del design).
 *
 * `lib/` es solo servidor, así que el cliente no puede importar
 * `toolErrorSchema` de `lib/market-data/schemas.ts`. Los códigos se declaran
 * acá con `satisfies { [K in ToolErrorCode]: K }`: si el servidor agrega o
 * quita un código y este objeto no cambia, falla la compilación. El tipo se
 * importa con `import type`, que se borra al compilar y no arrastra código de
 * servidor al bundle.
 */

const TOOL_ERROR_CODES = {
  INVALID_TICKER: "INVALID_TICKER",
  INVALID_INPUT: "INVALID_INPUT",
  NOT_FOUND: "NOT_FOUND",
  RATE_LIMITED: "RATE_LIMITED",
  ACCESS_DENIED: "ACCESS_DENIED",
  UPSTREAM_UNAVAILABLE: "UPSTREAM_UNAVAILABLE",
  UNSUPPORTED_FILER: "UNSUPPORTED_FILER",
} as const satisfies { [K in ToolErrorCode]: K };

export const clientToolErrorSchema = z
  .object({
    code: z.enum(TOOL_ERROR_CODES),
    message: z.string(),
  })
  .strict();

/**
 * Lee el código de un `errorText` de herramienta. El endpoint lo reemplaza
 * por `JSON.stringify({ code, message })` (Decisión 4); cualquier otra cosa
 * (texto crudo, JSON con otra forma) devuelve `null` y la UI usa un motivo
 * genérico.
 */
export function parseToolErrorCode(errorText: string): ToolErrorCode | null {
  let json: unknown;
  try {
    json = JSON.parse(errorText);
  } catch {
    return null;
  }
  const parsed = clientToolErrorSchema.safeParse(json);
  return parsed.success ? parsed.data.code : null;
}
