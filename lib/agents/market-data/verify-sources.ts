import "server-only";
import { z } from "zod";

import type { ToolResultRecord } from "@/lib/agents/core/definition";
import {
  createUnavailableList,
  indexSuccessfulResults,
  UNVERIFIED_REASON,
  verifyCitations,
  type CellRead,
} from "@/lib/agents/core/verify";
import {
  SOURCE_FIELDS_BY_ENDPOINT,
  type DataPointUnit,
  type ModelAnswer,
  type ModelChange,
  type UnavailableItem,
  type VerifiedDataPoint,
} from "@/lib/agents/market-data/output-schema";
import { provenanceSchema, type Provenance } from "@/lib/market-data/schemas";

/*
 * Verificación de fuentes (Decisión 6 del design).
 *
 * El modelo cita cada dato con el `toolCallId` de la llamada de donde lo sacó
 * y el campo de origen (`field`, y `date` en las velas). El servidor cruza
 * esa cita con los resultados reales de herramientas de TODOS los pasos de la
 * consulta y:
 * - si el `toolCallId` es de un resultado `ok: true`, el ticker coincide, el
 *   campo es válido para el endpoint de ese resultado y ese campo exacto tiene
 *   el `value` del dato, completa `source` copiando la procedencia del
 *   resultado real;
 * - si el campo citado vino en `null`, saca el dato y lo lista como no
 *   disponible (`NULL_FIELD_REASON`): la cita es correcta, pero el dato no
 *   existe y el número lo rellenó el modelo;
 * - si no, saca el dato y lo lista como "no verificado".
 *
 * Se compara el campo exacto, no "el valor en algún lugar del resultado":
 * buscar en todo el resultado deja pasar coincidencias (un margen etiquetado
 * como P/E, o una variación mal calculada que coincide con la de otros dos
 * cierres). Ver los ajustes tras las evals en la Decisión 6.
 *
 * Variaciones (`changes`): el modelo cita dos cierres y el servidor calcula
 * el valor; entra a `dataPoints` como un dato verificado más. Los marcadores
 * `{key}` del resumen se reemplazan por ese valor, así el modelo no escribe
 * el número calculado en ningún lado.
 *
 * Un dato descartado no se agrega a `unavailable` si el modelo ya listó ahí
 * un ítem con el mismo ticker y etiqueta: queda su motivo y no aparece dos
 * veces.
 *
 * El índice de resultados, la comparación exacta y la lista de no
 * disponibles son del harness (`lib/agents/core/verify.ts`). Acá queda lo
 * propio de Market Data: qué campo se puede citar de cada endpoint, las
 * variaciones y los marcadores del resumen.
 */

export { UNVERIFIED_REASON, type ToolResultRecord };
export const NULL_FIELD_REASON = "el proveedor no informa este dato";
export const MISSING_PLACEHOLDER_TEXT = "(no disponible)";

const successfulResultSchema = z.object({
  ok: z.literal(true),
  data: z.unknown(),
  provenance: provenanceSchema,
});

type SuccessfulResult = z.infer<typeof successfulResultSchema>;

const recordSchema = z.record(z.string(), z.unknown());
const candlesSchema = z.object({
  candles: z.array(z.looseObject({ date: z.string() })),
});

export type VerifiedAnswer = {
  summary: string;
  dataPoints: VerifiedDataPoint[];
  unavailable: UnavailableItem[];
};

type FieldRead =
  | { kind: "number"; value: number }
  | { kind: "null" }
  | { kind: "invalid" };

function readNumber(value: unknown): FieldRead {
  if (typeof value === "number" && Number.isFinite(value)) return { kind: "number", value };
  if (value === null) return { kind: "null" };
  return { kind: "invalid" };
}

/**
 * Lee `field` (y `date` en las velas) de `data`. Solo acepta las rutas del
 * endpoint del resultado: un campo de cotización citado con una llamada de
 * métricas es inválido aunque el nombre exista en otro lado.
 */
function readField(
  result: SuccessfulResult,
  field: string,
  date: string | null,
): FieldRead {
  const endpoint = result.provenance.endpoint;
  const valid: readonly string[] = SOURCE_FIELDS_BY_ENDPOINT[endpoint];
  if (!valid.includes(field)) return { kind: "invalid" };

  const data = recordSchema.safeParse(result.data);
  if (!data.success) return { kind: "invalid" };

  switch (endpoint) {
    case "quote":
      return date === null ? readNumber(data.data[field]) : { kind: "invalid" };
    case "metric": {
      if (date !== null) return { kind: "invalid" };
      const metrics = recordSchema.safeParse(data.data.metrics);
      if (!metrics.success) return { kind: "invalid" };
      const metric = recordSchema.safeParse(metrics.data[field.slice("metrics.".length)]);
      return metric.success ? readNumber(metric.data.value) : { kind: "invalid" };
    }
    case "candle": {
      const candles = candlesSchema.safeParse(data.data);
      if (!candles.success || date === null) return { kind: "invalid" };
      const candle = candles.data.candles.find((item) => item.date === date);
      return candle ? readNumber(candle[field.slice("candles.".length)]) : { kind: "invalid" };
    }
  }
}

type ComputedChange = { value: number; unit: DataPointUnit };

function formatChange({ value, unit }: ComputedChange): string {
  if (unit === "percent") return `${value.toFixed(2)}%`;
  const sign = value < 0 ? "-" : "";
  return `${sign}$${Math.abs(value).toFixed(2)}`;
}

// Un marcador es `{` + un nombre corto + `}`; nada que parezca JSON o texto.
// Absorbe un `$` justo antes o un `%` justo después: el valor formateado ya
// los trae, y el modelo a veces los escribe igual (`{c1}%` daba `-13.19%%`).
const PLACEHOLDER_PATTERN = /\$?\{([A-Za-z][A-Za-z0-9_]{0,19})\}%?/g;

export function verifySources(
  answer: ModelAnswer,
  toolResults: readonly ToolResultRecord[],
): VerifiedAnswer {
  const resultsByCallId = indexSuccessfulResults(toolResults, successfulResultSchema);
  const unavailableList = createUnavailableList<UnavailableItem>(answer.unavailable);
  const discard = unavailableList.discard;

  function source(provenance: Provenance): VerifiedDataPoint["source"] {
    return {
      provider: provenance.provider,
      endpoint: provenance.endpoint,
      fetchedAt: provenance.fetchedAt,
    };
  }

  // --- Datos citados por el modelo ---
  const dataPoints: VerifiedDataPoint[] = verifyCitations({
    citations: answer.dataPoints,
    results: resultsByCallId,
    unavailable: unavailableList,
    read: (result, dataPoint): CellRead => {
      const read = readField(result, dataPoint.field, dataPoint.date);
      return read.kind === "null" ? { kind: "missing", reason: NULL_FIELD_REASON } : read;
    },
    labelOf: (dataPoint) => dataPoint.label,
    toVerified: (dataPoint, result) => ({ ...dataPoint, source: source(result.provenance) }),
  });

  // --- Variaciones calculadas por el servidor ---
  const computed = new Map<string, ComputedChange>();

  function closeOf(ref: ModelChange["from"], ticker: string): { value: number; result: SuccessfulResult } | null {
    const result = resultsByCallId.get(ref.toolCallId);
    if (!result || result.provenance.endpoint !== "candle" || result.provenance.ticker !== ticker) {
      return null;
    }
    const read = readField(result, "candles.close", ref.date);
    return read.kind === "number" ? { value: read.value, result } : null;
  }

  for (const change of answer.changes) {
    const from = closeOf(change.from, change.ticker);
    const to = closeOf(change.to, change.ticker);
    if (!from || !to || from.value === 0) {
      discard(change.label, change.ticker, UNVERIFIED_REASON);
      continue;
    }

    const percent = change.kind === "percent";
    const value = percent
      ? ((to.value - from.value) / from.value) * 100
      : to.value - from.value;
    const unit: DataPointUnit = percent ? "percent" : "USD";
    computed.set(change.key, { value, unit });
    dataPoints.push({
      label: change.label,
      value,
      unit,
      ticker: change.ticker,
      toolCallId: change.to.toolCallId,
      date: change.to.date,
      field: percent ? "computed.percentChange" : "computed.absoluteChange",
      source: source(to.result.provenance),
    });
  }

  const summary = answer.summary.replace(PLACEHOLDER_PATTERN, (_, key: string) => {
    const change = computed.get(key);
    return change ? formatChange(change) : MISSING_PLACEHOLDER_TEXT;
  });

  return { summary, dataPoints, unavailable: unavailableList.items };
}
