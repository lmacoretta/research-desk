import "server-only";

/*
 * Errores tipados del módulo de market data.
 *
 * Viven en `lib/tools/errors.ts` porque los comparten todos los agentes
 * (Decisión 3 del design de add-filings-agent). Se reexportan acá para que
 * los imports de Market Data no cambien.
 */

export {
  errorCodeFromHttpStatus,
  toolError,
  toolErrorFromInputIssues,
  type ToolError,
  type ToolErrorCode,
} from "@/lib/tools/errors";
