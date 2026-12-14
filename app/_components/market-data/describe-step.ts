import type { DynamicToolUIPart, ToolUIPart } from "ai";
import { z } from "zod";

import type { TraceStep } from "@/app/_components/agent-trace/types";
import type { MarketDataUITools } from "@/lib/agents/market-data/ui-message";
import type { ToolErrorCode } from "@/lib/tools/errors";

import { clientToolErrorSchema, parseToolErrorCode } from "./client-schemas";
import { displayTicker, formatUsd } from "./format";

/*
 * Texto de cada paso del agente de market data (Decisión 8 del design).
 *
 * El texto sale de un mapa por herramienta, armado por código con datos del
 * input y del resultado, nunca con texto del modelo. El nombre real de la
 * herramienta, los parámetros y el resultado crudo van en `detail`, que la UI
 * muestra solo al expandir el paso.
 *
 * Estados de la parte (`ai/src/ui/ui-messages.ts`):
 * - `input-streaming` / `input-available` (y los de aprobación, que este
 *   agente no usa) → pendiente.
 * - `output-available` con `ok: true` → ok; con `ok: false` → error.
 * - `output-error` → error. Llega para llamadas con input inválido, como
 *   parte `dynamic-tool` (Decisión 4); el `errorText` ya viene reemplazado por
 *   `{ code, message }` en el servidor.
 */

export type MarketDataToolPart =
  | ToolUIPart<MarketDataUITools>
  | DynamicToolUIPart;

type KnownTool = keyof MarketDataUITools;

// Qué consulta cada herramienta, para los textos de error genéricos.
const TOOL_SUBJECTS: Record<KnownTool, string> = {
  getQuote: "el precio",
  getHistoricalPrices: "los precios históricos",
  getKeyMetrics: "las métricas",
};

const UNKNOWN_SUBJECT = "los datos";

// Motivo fijo por código. Nunca se usa el `message` del error.
const ERROR_REASONS: Record<ToolErrorCode, string> = {
  INVALID_TICKER: "el ticker no es válido",
  INVALID_INPUT: "los parámetros no son válidos",
  NOT_FOUND: "no hay datos",
  RATE_LIMITED: "se alcanzó el límite de consultas de la fuente",
  ACCESS_DENIED: "el plan de datos no incluye este dato",
  UPSTREAM_UNAVAILABLE: "la fuente de datos no responde",
  // Lo emite solo Filings; está porque el mapa tiene que cubrir todos los códigos.
  UNSUPPORTED_FILER: "la empresa no presenta estados contables US GAAP en la SEC",
};

const GENERIC_REASON = "la consulta falló";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isKnownTool(name: string): name is KnownTool {
  return Object.hasOwn(TOOL_SUBJECTS, name);
}

/** Campo de un input que generó el modelo; puede no existir o no ser string. */
function field(input: unknown, key: string): unknown {
  if (typeof input !== "object" || input === null) return undefined;
  const value: unknown = Reflect.get(input, key);
  return value;
}

function isoDate(value: unknown): string | null {
  return typeof value === "string" && ISO_DATE.test(value) ? value : null;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function runningText(tool: KnownTool | null, input: unknown): string {
  const ticker = displayTicker(field(input, "ticker"));
  switch (tool) {
    case "getQuote":
      return ticker
        ? `Consultando el precio de ${ticker}…`
        : "Consultando el precio…";
    case "getHistoricalPrices": {
      const from = isoDate(field(input, "from"));
      const to = isoDate(field(input, "to"));
      if (ticker && from && to) {
        return `Consultando precios de ${ticker} del ${from} al ${to}…`;
      }
      return ticker
        ? `Consultando precios históricos de ${ticker}…`
        : "Consultando precios históricos…";
    }
    case "getKeyMetrics":
      return ticker
        ? `Consultando métricas de ${ticker}…`
        : "Consultando métricas…";
    case null:
      return "Consultando datos…";
  }
}

function notFoundText(tool: KnownTool | null, ticker: string | null): string {
  switch (tool) {
    case "getQuote":
      return ticker
        ? `No hay datos de precio para ${ticker}`
        : "No hay datos de precio";
    case "getHistoricalPrices":
      return ticker
        ? `No hay precios históricos de ${ticker} en ese rango`
        : "No hay precios históricos en ese rango";
    case "getKeyMetrics":
      return ticker ? `No hay métricas para ${ticker}` : "No hay métricas";
    case null:
      return ticker ? `No hay datos para ${ticker}` : "No hay datos";
  }
}

function failureText(
  tool: KnownTool | null,
  input: unknown,
  code: ToolErrorCode | null,
): string {
  const ticker = displayTicker(field(input, "ticker"));
  if (code === "NOT_FOUND") return notFoundText(tool, ticker);

  const subject = tool ? TOOL_SUBJECTS[tool] : UNKNOWN_SUBJECT;
  const reason = code ? ERROR_REASONS[code] : GENERIC_REASON;
  return ticker
    ? `No se pudo consultar ${subject} de ${ticker}: ${reason}`
    : `No se pudo consultar ${subject}: ${reason}`;
}

type Outcome = { ok: true; text: string } | { ok: false; code: ToolErrorCode | null };

// Resultado fallido con forma conocida, para partes sin tipo (`dynamic-tool`).
const failedResultSchema = z.object({
  ok: z.literal(false),
  error: clientToolErrorSchema,
});

function outputOutcome(
  part: Extract<MarketDataToolPart, { state: "output-available" }>,
): Outcome {
  switch (part.type) {
    case "tool-getQuote": {
      const result = part.output;
      if (!result.ok) return { ok: false, code: result.error.code };
      const ticker = displayTicker(result.data.ticker) ?? "";
      return {
        ok: true,
        text: `Precio de ${ticker}: ${formatUsd(result.data.price)}`,
      };
    }
    case "tool-getHistoricalPrices": {
      const result = part.output;
      if (!result.ok) return { ok: false, code: result.error.code };
      const { candles, from, to } = result.data;
      const ticker = displayTicker(result.data.ticker) ?? "";
      return {
        ok: true,
        text: `Precios de ${ticker}: ${plural(candles.length, "cierre", "cierres")} del ${from} al ${to}`,
      };
    }
    case "tool-getKeyMetrics": {
      const result = part.output;
      if (!result.ok) return { ok: false, code: result.error.code };
      const metrics = Object.values(result.data.metrics);
      const available = metrics.filter((metric) => metric.value !== null);
      const ticker = displayTicker(result.data.ticker) ?? "";
      return {
        ok: true,
        text: `Métricas de ${ticker}: ${available.length} de ${metrics.length} disponibles`,
      };
    }
    case "dynamic-tool": {
      const failed = failedResultSchema.safeParse(part.output);
      return failed.success
        ? { ok: false, code: failed.data.error.code }
        : { ok: true, text: "Consulta completada" };
    }
  }
}

export function toolNameOf(part: MarketDataToolPart): string {
  return part.type === "dynamic-tool"
    ? part.toolName
    : part.type.slice("tool-".length);
}

/** Convierte una parte de herramienta en un paso con texto y estado. */
export function describeMarketDataStep(part: MarketDataToolPart): TraceStep {
  const toolName = toolNameOf(part);
  const tool = isKnownTool(toolName) ? toolName : null;
  const step = (
    status: TraceStep["status"],
    text: string,
    result: unknown,
  ): TraceStep => ({
    id: part.toolCallId,
    status,
    text,
    detail: { toolName, input: part.input, result },
  });

  switch (part.state) {
    case "input-streaming":
    case "input-available":
    case "approval-requested":
    case "approval-responded":
      return step("pending", runningText(tool, part.input), undefined);
    case "output-error":
      return step(
        "error",
        failureText(tool, part.input, parseToolErrorCode(part.errorText)),
        part.errorText,
      );
    case "output-denied":
      return step("error", failureText(tool, part.input, null), undefined);
    case "output-available": {
      const outcome = outputOutcome(part);
      return outcome.ok
        ? step("ok", outcome.text, part.output)
        : step("error", failureText(tool, part.input, outcome.code), part.output);
    }
  }
}

function joinWithY(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}`;
}

/** Título en presente de la tarea en curso, a partir de los tickers pedidos. */
export function describeMarketDataTask(parts: MarketDataToolPart[]): string {
  const tickers: string[] = [];
  for (const part of parts) {
    const ticker = displayTicker(field(part.input, "ticker"));
    if (ticker && !tickers.includes(ticker)) tickers.push(ticker);
  }
  return tickers.length === 0
    ? "Analizando la pregunta…"
    : `Consultando datos de ${joinWithY(tickers)}…`;
}
