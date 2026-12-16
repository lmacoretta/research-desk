import "server-only";
import { z } from "zod";

import type { ToolResultRecord } from "@/lib/agents/core/definition";
import {
  createUnavailableList,
  indexSuccessfulResults,
  verifyCitations,
  type CellRead,
} from "@/lib/agents/core/verify";
import { formatSpanishValue } from "@/lib/agents/filings/format";
import { citationLabel, dataPointLabel } from "@/lib/agents/filings/labels";
import type {
  FilingsAnswer,
  ModelAnswer,
  ModelDataPoint,
  UnavailableItem,
  VerifiedDataPoint,
} from "@/lib/agents/filings/output-schema";
import {
  AMOUNT_METRIC_IDS,
  filingsProvenanceSchema,
  financialsDataSchema,
  type AmountMetricId,
  type FinancialsPeriod,
  type GrowthState,
  type GrowthUnavailableReason,
  type MetricId,
  type MetricState,
  type UnavailableReason,
} from "@/lib/filings/schemas";

/*
 * Verificación por celda de Filings (Decisión 11 del design), sobre
 * `verifyCitations` del harness.
 *
 * Cada dato del modelo cita una celda: (`toolCallId`, `periodKey`, `metric`,
 * `measure`). El servidor la busca en el resultado COMPLETO de la
 * herramienta (con los facts de la SEC; el modelo vio la vista sin facts):
 * - `measure: "value"` lee `values[metric]` del período;
 * - `yoy` o `qoq` leen `growth[metric][measure]`.
 *
 * Con la celda:
 * - `status: "value"` y el mismo número → dato verificado. La etiqueta, la
 *   unidad, el período, el origen y la fuente los arma el servidor desde el
 *   resultado: el modelo no los escribe.
 * - `unavailable` o `not_applicable` → sale de `dataPoints` y entra a
 *   `unavailable` con un motivo fijo en español: la cita es correcta, pero
 *   el número lo puso el modelo.
 * - cualquier otro caso (otro número, otro ticker, una celda que no existe,
 *   un `toolCallId` inventado o de un error) → "no verificado".
 *
 * El harness pone el índice de resultados `ok: true`, el chequeo del ticker,
 * la comparación exacta y la lista de no obtenidos sin duplicados.
 *
 * Después, el resumen: cada marcador `{key}` se reemplaza por el valor del
 * dato verificado con esa `key`, formateado en español (Decisión 18). Un
 * marcador sin dato verificado queda "(no disponible)".
 */

export const NOT_REPORTED_REASON = "la empresa no lo reporta";
export const NOT_DERIVABLE_REASON = "no se puede derivar para este período";
export const NOT_APPLICABLE_REASON = "no aplica a este tipo de empresa";
export const MISSING_OPERAND_REASON = "falta el valor de uno de los dos períodos";
export const NON_POSITIVE_BASE_REASON = "el período anterior es cero o negativo";
export const TAG_MISMATCH_REASON = "los dos períodos usan conceptos contables distintos";

const REASONS: Readonly<Record<UnavailableReason | GrowthUnavailableReason, string>> = {
  NOT_REPORTED: NOT_REPORTED_REASON,
  NOT_DERIVABLE: NOT_DERIVABLE_REASON,
  MISSING_OPERAND: MISSING_OPERAND_REASON,
  NON_POSITIVE_BASE: NON_POSITIVE_BASE_REASON,
  TAG_MISMATCH: TAG_MISMATCH_REASON,
};

/** Un resultado exitoso de `getFinancials`, validado: el output de una herramienta es dato no confiable. */
const successfulResultSchema = z
  .object({ ok: z.literal(true), data: financialsDataSchema, provenance: filingsProvenanceSchema })
  .strict();
type SuccessfulResult = z.infer<typeof successfulResultSchema>;

export type VerifiedFilingsAnswer = Omit<FilingsAnswer, "isPartial">;

function isAmountMetric(metric: MetricId): metric is AmountMetricId {
  return AMOUNT_METRIC_IDS.some((amount) => amount === metric);
}

type Cell =
  | { kind: "metric"; period: FinancialsPeriod; state: MetricState }
  | { kind: "growth"; period: FinancialsPeriod; state: GrowthState };

/** La celda citada, o `null` si no existe en ese resultado. */
function locate(result: SuccessfulResult, citation: ModelDataPoint): Cell | null {
  const period = result.data.periods.find((item) => item.periodKey === citation.periodKey);
  if (!period) return null;

  if (citation.measure === "value") {
    const state = period.values[citation.metric];
    return state ? { kind: "metric", period, state } : null;
  }

  // El crecimiento solo existe en métricas de monto, y `qoq` solo en trimestres.
  if (!isAmountMetric(citation.metric)) return null;
  const state = period.growth[citation.metric]?.[citation.measure];
  return state ? { kind: "growth", period, state } : null;
}

function read(result: SuccessfulResult, citation: ModelDataPoint): CellRead {
  const cell = locate(result, citation);
  if (!cell) return { kind: "invalid" };
  switch (cell.state.status) {
    case "value":
      return { kind: "number", value: cell.state.value };
    case "unavailable":
      return { kind: "missing", reason: REASONS[cell.state.reason] };
    case "not_applicable":
      return { kind: "missing", reason: NOT_APPLICABLE_REASON };
  }
}

function toVerified(citation: ModelDataPoint, result: SuccessfulResult): VerifiedDataPoint {
  // `verifyCitations` solo llama acá si `read` encontró un valor igual, así
  // que el `throw` del final no ocurre: está para que TypeScript lo sepa.
  const cell = locate(result, citation);
  if (!cell) throw new Error("toVerified called for a missing cell");

  const { provenance } = result;
  const { periodKey, fiscalYear, fiscalPeriod, start, end } = cell.period;
  const period = { periodKey, fiscalYear, fiscalPeriod, start, end };
  const common = {
    metric: citation.metric,
    measure: citation.measure,
    ticker: citation.ticker,
    period,
  };
  const sourceBase = {
    provider: provenance.provider,
    endpoint: provenance.endpoint,
    cik: provenance.cik,
    fetchedAt: provenance.fetchedAt,
  };

  if (cell.kind === "metric" && cell.state.status === "value") {
    return {
      ...common,
      value: cell.state.value,
      label: dataPointLabel(citation.metric, citation.measure, period, null),
      unit: cell.state.unit,
      origin: cell.state.origin,
      source: { ...sourceBase, facts: cell.state.sources, formula: cell.state.formula, operands: null },
    };
  }

  if (cell.kind === "growth" && cell.state.status === "value") {
    const { current, previous } = cell.state.operands;
    return {
      ...common,
      value: cell.state.value,
      label: dataPointLabel(citation.metric, citation.measure, period, previous.periodKey),
      unit: cell.state.unit,
      origin: "derived",
      source: {
        ...sourceBase,
        facts: [...current.facts, ...previous.facts],
        formula: cell.state.formula,
        operands: {
          current: { periodKey: current.periodKey, value: current.value },
          previous: { periodKey: previous.periodKey, value: previous.value },
        },
      },
    };
  }

  throw new Error("toVerified called for a cell without a value");
}

export function verifyFilingsSources(
  answer: ModelAnswer,
  toolResults: readonly ToolResultRecord[],
): VerifiedFilingsAnswer {
  const results = indexSuccessfulResults(toolResults, successfulResultSchema);
  const unavailable = createUnavailableList<UnavailableItem>(answer.unavailable);

  // `key` → dato verificado, para los marcadores del resumen. Si dos datos
  // usan la misma `key`, queda el primero.
  const byKey = new Map<string, VerifiedDataPoint>();
  const dataPoints = verifyCitations({
    citations: answer.dataPoints,
    results,
    unavailable,
    read,
    labelOf: (citation) => citationLabel(citation.metric, citation.measure, citation.periodKey),
    toVerified: (citation, result) => {
      const verified = toVerified(citation, result);
      if (!byKey.has(citation.key)) byKey.set(citation.key, verified);
      return verified;
    },
  });

  return { summary: replacePlaceholders(answer.summary, byKey), dataPoints, unavailable: unavailable.items };
}

// --- Marcadores del resumen (Decisión 18) ------------------------------------------

/** Lo que queda en el resumen en lugar de un marcador sin dato verificado. */
export const MISSING_PLACEHOLDER_TEXT = "(no disponible)";

/*
 * Un marcador es `{` + un nombre corto + `}`, con `.current` o `.previous`
 * opcional para los dos valores de un crecimiento. Absorbe un `$` o `US$`
 * justo antes y un `%` justo después: el valor formateado ya trae su unidad
 * y el modelo a veces la escribe igual (en Market Data, `{c1}%` daba `%%`).
 */
const PLACEHOLDER_PATTERN = /(?:US\$|\$)?\{([A-Za-z][A-Za-z0-9_]{0,19})(?:\.(current|previous))?\}%?/g;

function placeholderText(point: VerifiedDataPoint | undefined, operand: string | undefined): string {
  if (!point) return MISSING_PLACEHOLDER_TEXT;
  if (operand === undefined) return formatSpanishValue(point.value, point.unit);
  const operands = point.source.operands;
  if (!operands) return MISSING_PLACEHOLDER_TEXT;
  // Los operandos de un crecimiento son valores de una métrica de monto.
  const value = operand === "current" ? operands.current.value : operands.previous.value;
  return formatSpanishValue(value, "USD");
}

/** El resumen con cada marcador reemplazado por el valor verificado, en español. */
export function replacePlaceholders(summary: string, byKey: ReadonlyMap<string, VerifiedDataPoint>): string {
  return summary.replace(PLACEHOLDER_PATTERN, (_match, key: string, operand: string | undefined) =>
    placeholderText(byKey.get(key), operand),
  );
}
