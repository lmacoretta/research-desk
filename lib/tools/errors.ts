import "server-only";
import { z } from "zod";

/*
 * Errores tipados de las herramientas, compartidos por todos los agentes
 * (Decisión 3 del design de add-filings-agent).
 *
 * Diseño:
 * - Un conjunto cerrado de códigos: la UI, el prompt y las evals conocen la
 *   lista completa, así que una fuente nueva (Finnhub, la SEC) no puede
 *   inventar un error que nadie sepa mostrar.
 * - Los mensajes son fijos por código. Nunca se arman con texto de la fuente,
 *   del error de red ni de zod: así no pueden filtrar URLs, credenciales ni
 *   detalles internos al modelo o al cliente. El detalle va solo al log.
 * - Los mensajes son neutrales ("the data provider"): sirven para cualquier
 *   fuente.
 * - El mapeo HTTP → código vive en un solo lugar para que los clientes de
 *   cada fuente y los tests compartan la misma tabla.
 */

export const TOOL_ERROR_CODES = [
  "INVALID_TICKER",
  "INVALID_INPUT",
  "NOT_FOUND",
  "RATE_LIMITED",
  "ACCESS_DENIED",
  "UPSTREAM_UNAVAILABLE",
  // Filings: la empresa no presenta 10-K/10-Q en US GAAP (NU presenta 20-F en
  // IFRS). Es un dato de la empresa, no una falla de la fuente (Decisión 17.c).
  // Market Data nunca lo emite.
  "UNSUPPORTED_FILER",
] as const;

export const toolErrorCodeSchema = z.enum(TOOL_ERROR_CODES);
export type ToolErrorCode = z.infer<typeof toolErrorCodeSchema>;

export const toolErrorSchema = z
  .object({
    code: toolErrorCodeSchema,
    message: z.string(),
  })
  .strict();
export type ToolError = z.infer<typeof toolErrorSchema>;

const MESSAGES: Record<ToolErrorCode, string> = {
  INVALID_TICKER:
    "The ticker is not valid. Use 1-5 uppercase letters, optionally followed by a dot and 1-2 letters (e.g. BRK.B).",
  INVALID_INPUT: "The request parameters are not valid.",
  NOT_FOUND: "No data was found for this ticker.",
  RATE_LIMITED: "The data provider rate limit was reached. Try again later.",
  ACCESS_DENIED: "This data is not available with the current data plan.",
  UPSTREAM_UNAVAILABLE: "The data provider is unavailable right now.",
  UNSUPPORTED_FILER:
    "This company does not file US GAAP 10-K/10-Q reports with the SEC, so its financial data is not covered.",
};

export function toolError(code: ToolErrorCode): ToolError {
  return { code, message: MESSAGES[code] };
}

/**
 * Mapea un status HTTP de error de la fuente a un código.
 * Cualquier otro status no exitoso (400, 404, 3xx…) es inesperado porque los
 * parámetros ya se validaron: se trata como fuente no disponible. Una fuente
 * donde 404 significa "no hay datos" (la SEC) lo mapea antes de llamar acá.
 */
export function errorCodeFromHttpStatus(status: number): ToolErrorCode {
  if (status === 429) return "RATE_LIMITED";
  if (status === 401 || status === 403) return "ACCESS_DENIED";
  return "UPSTREAM_UNAVAILABLE";
}

/**
 * Convierte un error de validación de input en un error tipado.
 * Si el problema está en el ticker gana `INVALID_TICKER`; cualquier otro
 * (fechas, rango, campos desconocidos) es `INVALID_INPUT`.
 */
export function toolErrorFromInputIssues(error: z.ZodError): ToolError {
  const tickerIssue = error.issues.some((issue) => issue.path[0] === "ticker");
  return toolError(tickerIssue ? "INVALID_TICKER" : "INVALID_INPUT");
}
