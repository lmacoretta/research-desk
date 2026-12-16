import "server-only";
import { z } from "zod";

import {
  factSourceSchema,
  filingsProvenanceSchema,
  metricIdSchema,
  originSchema,
  periodInfoSchema,
  valueUnitSchema,
} from "@/lib/filings/schemas";

/*
 * Esquemas de la respuesta del agente de Filings (Decisión 11 del design).
 *
 * Dos esquemas, como en Market Data:
 * - `modelAnswerSchema`: lo que genera el modelo con `Output.object`. Cada
 *   dato es una cita a una celda del resultado de `getFinancials`
 *   (`toolCallId`, `ticker`, `metric`, `periodKey`, `measure`) más el valor
 *   que leyó. No escribe ni etiqueta, ni unidad, ni período, ni fuente: es
 *   justo donde aparecería la ambigüedad de "ingreso neto". Cada dato lleva
 *   además `key`, el nombre de su marcador en `summary` (Decisión 18): el
 *   modelo escribe `{d1}` y el servidor pone el número verificado.
 * - `filingsAnswerSchema`: la respuesta final que arma el servidor. Todo lo
 *   que el modelo no escribe sale del resultado real de la herramienta.
 *
 * Reglas para la salida estructurada (las mismas que en Market Data):
 * objetos `.strict()`, todos los campos obligatorios (lo que puede faltar es
 * `nullable`) y sin `min`/`max` ni patrones. Las reglas de contenido las
 * aplica `verify-sources.ts`.
 */

/** Qué celda de la métrica se cita: su valor o su crecimiento. */
export const MEASURES = ["value", "yoy", "qoq"] as const;
export const measureSchema = z.enum(MEASURES);
export type Measure = z.infer<typeof measureSchema>;

// --- Lo que escribe el modelo ---------------------------------------------------

export const modelDataPointSchema = z
  .object({
    toolCallId: z.string().describe("The exact ID of the tool call the value came from"),
    ticker: z.string(),
    metric: metricIdSchema.describe("The metric of the cited cell, as named in the tool result"),
    periodKey: z.string().describe("The periodKey of the cited period, for example FY2026-Q3 or FY2025"),
    measure: measureSchema.describe(
      "`value` for the metric itself, `yoy` or `qoq` for its growth in the same period",
    ),
    value: z
      .number()
      .describe(
        "The number exactly as the tool returned it in that cell. Never a placeholder: if the cell has no value, leave the data point out and list it in `unavailable`",
      ),
    key: z
      .string()
      .describe(
        "Short placeholder name, unique in the answer, for example d1; write {d1} in `summary` where this value goes",
      ),
  })
  .strict();
export type ModelDataPoint = z.infer<typeof modelDataPointSchema>;

export const unavailableItemSchema = z
  .object({
    label: z.string(),
    ticker: z.string().nullable(),
    reason: z.string(),
  })
  .strict();
export type UnavailableItem = z.infer<typeof unavailableItemSchema>;

export const modelAnswerSchema = z
  .object({
    summary: z
      .string()
      .describe(
        "Never write a value's digits: write its data point's placeholder, alone, without unit, % or $ ({d1}; for a growth, also {d1.current} and {d1.previous}). The system writes the verified value with its unit",
      ),
    dataPoints: z
      .array(modelDataPointSchema)
      .describe(
        "Only cells with a value in a tool result that answer what was asked; never another metric in place of one that is not available. Anything missing goes in `unavailable`, not here",
      ),
    unavailable: z
      .array(unavailableItemSchema)
      .describe("Each item you could not obtain; `ticker` is null if it does not apply"),
  })
  .strict();
export type ModelAnswer = z.infer<typeof modelAnswerSchema>;

// --- Respuesta final (servidor) ----------------------------------------------

/** Uno de los dos valores comparados en un crecimiento. */
const operandRefSchema = z.object({ periodKey: z.string(), value: z.number() }).strict();

/*
 * La fuente de un dato verificado, armada desde el resultado real:
 * - proveedor, endpoint, CIK y momento de obtención, de la procedencia;
 * - los facts de la SEC usados (accn, formulario, fecha de presentación,
 *   etiqueta y fechas): uno si es reportado, varios si es derivado y, en un
 *   crecimiento, los de los dos operandos juntos;
 * - la fórmula si el dato es derivado;
 * - en un crecimiento, los dos valores comparados (`operands`).
 */
export const filingsSourceSchema = z
  .object({
    provider: filingsProvenanceSchema.shape.provider,
    endpoint: filingsProvenanceSchema.shape.endpoint,
    cik: filingsProvenanceSchema.shape.cik,
    fetchedAt: filingsProvenanceSchema.shape.fetchedAt,
    facts: z.array(factSourceSchema).min(1),
    formula: z.string().min(1).nullable(),
    operands: z.object({ current: operandRefSchema, previous: operandRefSchema }).strict().nullable(),
  })
  .strict();
export type FilingsSource = z.infer<typeof filingsSourceSchema>;

export const verifiedDataPointSchema = z
  .object({
    /** Generada por código en español ("Ingresos Q2 FY2027"). */
    label: z.string().min(1),
    metric: metricIdSchema,
    measure: measureSchema,
    ticker: z.string(),
    value: z.number().finite(),
    unit: valueUnitSchema,
    period: periodInfoSchema,
    /** Un crecimiento es siempre `derived`. */
    origin: originSchema,
    source: filingsSourceSchema,
  })
  .strict();
export type VerifiedDataPoint = z.infer<typeof verifiedDataPointSchema>;

export const filingsAnswerSchema = z
  .object({
    summary: z.string(),
    dataPoints: z.array(verifiedDataPointSchema),
    isPartial: z.boolean(),
    unavailable: z.array(unavailableItemSchema),
  })
  .strict();
export type FilingsAnswer = z.infer<typeof filingsAnswerSchema>;
