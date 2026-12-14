import "server-only";
import { z } from "zod";

import { toolErrorSchema } from "@/lib/tools/errors";
import { filingsProviderSchema } from "@/lib/filings/source/types";

/*
 * Vocabulario de la normalización de filings: métricas, tipos de empresa y
 * ventana de historial (Decisiones 7, 8 y 9 del design).
 */

// --- Métricas ------------------------------------------------------------------

export const METRIC_IDS = [
  "revenue",
  "grossProfit",
  "operatingIncome",
  "netIncome",
  "operatingCashFlow",
  "capitalExpenditures",
  "freeCashFlow",
  "epsBasic",
  "epsDiluted",
  "weightedSharesBasic",
  "weightedSharesDiluted",
  "sharesOutstanding",
  "grossMargin",
  "operatingMargin",
  "netMargin",
] as const;
export const metricIdSchema = z.enum(METRIC_IDS);
export type MetricId = z.infer<typeof metricIdSchema>;

/** Métricas de monto: las únicas que pueden restarse y tener crecimiento (Decisiones 8.9 y 17.a). */
export const AMOUNT_METRIC_IDS = [
  "revenue",
  "grossProfit",
  "operatingIncome",
  "netIncome",
  "operatingCashFlow",
  "capitalExpenditures",
  "freeCashFlow",
] as const satisfies readonly MetricId[];
export type AmountMetricId = (typeof AMOUNT_METRIC_IDS)[number];

/** Márgenes y su numerador; el denominador es siempre `revenue`. */
export const MARGIN_NUMERATORS = {
  grossMargin: "grossProfit",
  operatingMargin: "operatingIncome",
  netMargin: "netIncome",
} as const satisfies Record<string, AmountMetricId>;
export type MarginMetricId = keyof typeof MARGIN_NUMERATORS;

/** Métricas que se calculan siempre en código, nunca salen de un fact (Decisión 17.a). */
export const COMPUTED_METRIC_IDS = ["freeCashFlow"] as const satisfies readonly MetricId[];
export type ComputedMetricId = (typeof COMPUTED_METRIC_IDS)[number];

/** Métricas que salen de facts de la SEC (todas menos los márgenes y el free cash flow). */
export type ReportedMetricId = Exclude<MetricId, MarginMetricId | ComputedMetricId>;

function isReportedMetric(metric: MetricId): metric is ReportedMetricId {
  return !(metric in MARGIN_NUMERATORS) && !COMPUTED_METRIC_IDS.some((computed) => computed === metric);
}

export const REPORTED_METRIC_IDS: readonly ReportedMetricId[] = METRIC_IDS.filter(isReportedMetric);

/*
 * Clase de cada métrica, que decide cómo se obtiene un período:
 * - `incomeFlow`: estado de resultados; el Q4 puede derivarse como FY − 9M.
 * - `cashFlow`: viene acumulado; los trimestres se derivan por diferencia
 *   (flujo operativo y capex).
 * - `freeCashFlow`: flujo operativo − capex del mismo período, siempre
 *   derivado (Decisión 17.a).
 * - `perShare` y `weightedShares`: nunca se restan.
 * - `instant`: un valor a la fecha de cierre.
 * - `margin`: se calcula sobre los ingresos del mismo período.
 */
export type MetricKind =
  | "incomeFlow"
  | "cashFlow"
  | "freeCashFlow"
  | "perShare"
  | "weightedShares"
  | "instant"
  | "margin";

export const VALUE_UNITS = ["USD", "USD/shares", "shares", "percent"] as const;
export const valueUnitSchema = z.enum(VALUE_UNITS);
export type ValueUnit = z.infer<typeof valueUnitSchema>;

export const METRICS: Readonly<Record<MetricId, { kind: MetricKind; unit: ValueUnit }>> = {
  revenue: { kind: "incomeFlow", unit: "USD" },
  grossProfit: { kind: "incomeFlow", unit: "USD" },
  operatingIncome: { kind: "incomeFlow", unit: "USD" },
  netIncome: { kind: "incomeFlow", unit: "USD" },
  operatingCashFlow: { kind: "cashFlow", unit: "USD" },
  capitalExpenditures: { kind: "cashFlow", unit: "USD" },
  freeCashFlow: { kind: "freeCashFlow", unit: "USD" },
  epsBasic: { kind: "perShare", unit: "USD/shares" },
  epsDiluted: { kind: "perShare", unit: "USD/shares" },
  weightedSharesBasic: { kind: "weightedShares", unit: "shares" },
  weightedSharesDiluted: { kind: "weightedShares", unit: "shares" },
  sharesOutstanding: { kind: "instant", unit: "shares" },
  grossMargin: { kind: "margin", unit: "percent" },
  operatingMargin: { kind: "margin", unit: "percent" },
  netMargin: { kind: "margin", unit: "percent" },
};

// --- Tipos de empresa -------------------------------------------------------------

export const COMPANY_TYPES = ["standard", "bank"] as const;
export const companyTypeSchema = z.enum(COMPANY_TYPES);
export type CompanyType = z.infer<typeof companyTypeSchema>;

// --- Ventana de historial (Decisiones 9 y 17.b) ---------------------------------------

/** Años calendario completos antes del año de la fecha de referencia. */
export const HISTORY_WINDOW_YEARS = 4;

/**
 * Inicio de la ventana: el 1 de enero de (año UTC de `now` − 4). Solo se
 * exponen períodos que terminan desde esa fecha. `now` sale del reloj
 * inyectado; con la fecha de los fixtures (2026-12-09) da 2022-01-01.
 */
export function historyWindowStart(now: Date): string {
  return `${now.getUTCFullYear() - HISTORY_WINDOW_YEARS}-01-01`;
}

const windowStartSchema = z.string().regex(/^\d{4}-01-01$/);

// --- Estados por dato y procedencia (Decisión 8, puntos 7 a 9) --------------------------

/*
 * Cada métrica de cada período tiene uno de tres estados, y un faltante nunca
 * es `0` ni `null` dentro de un valor: `0` solo aparece si la SEC informa 0.
 * - `value`: con unidad, origen (`reported` o `derived`), los facts de la SEC
 *   usados y, si es derivado, la fórmula. Con eso cualquiera reconstruye el
 *   número desde el filing.
 * - `unavailable`: no reportado, o no derivable (habría que derivarlo y no se
 *   puede: EPS o acciones del Q4, o falta un operando de la misma etiqueta).
 * - `not_applicable`: la métrica no existe para este tipo de empresa.
 * Los esquemas son estrictos: ni el valor ni la etiqueta pueden colarse en un
 * estado que no los tiene.
 */

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const factSourceSchema = z
  .object({
    taxonomy: z.enum(["us-gaap", "dei"]),
    tag: z.string().min(1),
    accn: z.string().min(1),
    form: z.string().min(1),
    filed: isoDateSchema,
    start: isoDateSchema.nullable(),
    end: isoDateSchema,
    val: z.number().finite(),
  })
  .strict();
export type FactSource = z.infer<typeof factSourceSchema>;

export const ORIGINS = ["reported", "derived"] as const;
export const originSchema = z.enum(ORIGINS);
export type Origin = z.infer<typeof originSchema>;

export const metricValueSchema = z
  .object({
    status: z.literal("value"),
    value: z.number().finite(),
    unit: valueUnitSchema,
    origin: originSchema,
    sources: z.array(factSourceSchema).min(1),
    formula: z.string().min(1).nullable(),
  })
  .strict()
  .refine(
    (state) =>
      state.origin === "reported"
        ? state.formula === null && state.sources.length === 1
        : state.formula !== null,
    { message: "A reported value has one source and no formula; a derived value has a formula" },
  );
export type MetricValue = z.infer<typeof metricValueSchema>;

export const UNAVAILABLE_REASONS = ["NOT_REPORTED", "NOT_DERIVABLE"] as const;
export const unavailableReasonSchema = z.enum(UNAVAILABLE_REASONS);
export type UnavailableReason = z.infer<typeof unavailableReasonSchema>;

export const metricUnavailableSchema = z
  .object({ status: z.literal("unavailable"), reason: unavailableReasonSchema })
  .strict();

export const notApplicableSchema = z.object({ status: z.literal("not_applicable") }).strict();
export type NotApplicable = z.infer<typeof notApplicableSchema>;

export const metricStateSchema = z.discriminatedUnion("status", [
  metricValueSchema,
  metricUnavailableSchema,
  notApplicableSchema,
]);
export type MetricState = z.infer<typeof metricStateSchema>;

// --- Crecimiento (Decisión 8.9) ---------------------------------------------------

/** Fórmula del crecimiento; el resultado va en porcentaje. */
export const GROWTH_FORMULA = "(actual - anterior) / anterior";

/** Uno de los dos valores comparados, con lo necesario para rehacer la cuenta. */
export const growthOperandSchema = z
  .object({
    periodKey: z.string().min(1),
    value: z.number().finite(),
    origin: originSchema,
    facts: z.array(factSourceSchema).min(1),
    formula: z.string().min(1).nullable(),
  })
  .strict();
export type GrowthOperand = z.infer<typeof growthOperandSchema>;

export const growthValueSchema = z
  .object({
    status: z.literal("value"),
    value: z.number().finite(),
    unit: z.literal("percent"),
    formula: z.literal(GROWTH_FORMULA),
    operands: z.object({ current: growthOperandSchema, previous: growthOperandSchema }).strict(),
  })
  .strict();
export type GrowthValue = z.infer<typeof growthValueSchema>;

export const GROWTH_UNAVAILABLE_REASONS = ["MISSING_OPERAND", "NON_POSITIVE_BASE", "TAG_MISMATCH"] as const;
export const growthUnavailableReasonSchema = z.enum(GROWTH_UNAVAILABLE_REASONS);
export type GrowthUnavailableReason = z.infer<typeof growthUnavailableReasonSchema>;

export const growthStateSchema = z.discriminatedUnion("status", [
  growthValueSchema,
  z.object({ status: z.literal("unavailable"), reason: growthUnavailableReasonSchema }).strict(),
  notApplicableSchema,
]);
export type GrowthState = z.infer<typeof growthStateSchema>;

/** Crecimiento de una métrica de monto: `yoy` siempre, `qoq` solo en trimestres. */
export const metricGrowthSchema = z
  .object({ yoy: growthStateSchema, qoq: growthStateSchema.optional() })
  .strict();
export type MetricGrowth = z.infer<typeof metricGrowthSchema>;

// --- Dataset normalizado de una empresa (Decisiones 8 y 9) ---------------------------------

export const FISCAL_PERIODS = ["Q1", "Q2", "Q3", "Q4", "FY"] as const;
export const fiscalPeriodSchema = z.enum(FISCAL_PERIODS);

export const amountMetricIdSchema = z.enum(AMOUNT_METRIC_IDS);

/** Identificación de un período: la `periodKey` es la que cita el modelo. */
export const periodInfoSchema = z
  .object({
    periodKey: z.string().regex(/^FY\d{4}(-Q[1-4])?$/),
    fiscalYear: z.number().int(),
    fiscalPeriod: fiscalPeriodSchema,
    start: isoDateSchema,
    end: isoDateSchema,
  })
  .strict();
export type PeriodInfo = z.infer<typeof periodInfoSchema>;

export const normalizedPeriodSchema = periodInfoSchema
  .extend({
    // `z.record` con un enum como clave exige todas las claves.
    values: z.record(metricIdSchema, metricStateSchema),
    growth: z.record(amountMetricIdSchema, metricGrowthSchema),
  })
  .strict();
export type NormalizedPeriod = z.infer<typeof normalizedPeriodSchema>;

/*
 * Todo lo que se sabe de una empresa, ya normalizado. Es lo que se cachea y
 * de donde la herramienta recorta lo pedido.
 * - `periods`: solo los que terminan desde `windowStart`, del más reciente al
 *   más viejo, con las 15 métricas y el crecimiento de las 7 de monto.
 * - `periodsBeforeWindow`: los anteriores, solo con su identificación (sin
 *   valores). Sirven para decir que un trimestre pedido es anterior al
 *   historial, no que falta (`outsideWindow`, Decisión 9).
 * - `fiscalYearEnd`: el cierre fiscal en texto, para que el modelo explique
 *   el calendario sin inventarlo; `null` si no hay ningún año completo.
 */
export const financialDatasetSchema = z
  .object({
    cik: z.number().int().positive(),
    entityName: z.string(),
    companyType: companyTypeSchema,
    fiscalYearEnd: z.string().min(1).nullable(),
    windowStart: windowStartSchema,
    periods: z.array(normalizedPeriodSchema),
    periodsBeforeWindow: z.array(periodInfoSchema),
  })
  .strict();
export type FinancialDataset = z.infer<typeof financialDatasetSchema>;

// --- Resultado de `getFinancials` (Decisiones 9 y 10) ----------------------------------------

export const PERIOD_TYPES = ["quarter", "annual"] as const;
export const periodTypeSchema = z.enum(PERIOD_TYPES);
export type PeriodType = z.infer<typeof periodTypeSchema>;

const periodKeySchema = periodInfoSchema.shape.periodKey;

/**
 * Un período del resultado: solo las métricas pedidas y el crecimiento de
 * las de monto entre ellas (`partialRecord`: cada clave es opcional).
 */
export const financialsPeriodSchema = periodInfoSchema
  .extend({
    values: z.partialRecord(metricIdSchema, metricStateSchema),
    growth: z.partialRecord(amountMetricIdSchema, metricGrowthSchema),
  })
  .strict();
export type FinancialsPeriod = z.infer<typeof financialsPeriodSchema>;

export const financialsCompanySchema = z
  .object({
    ticker: z.string(),
    cik: z.number().int().positive(),
    name: z.string(),
    companyType: companyTypeSchema,
    fiscalYearEnd: z.string().min(1).nullable(),
  })
  .strict();

/** Períodos pedidos que terminan antes de la ventana (Decisión 9). Solo está si hay alguno. */
export const outsideWindowSchema = z
  .object({ windowStart: windowStartSchema, periodKeys: z.array(periodKeySchema).min(1) })
  .strict();

/*
 * - `windowStart` va siempre: el prompt explica el historial con este valor
 *   y no con una fecha escrita en el texto (Decisión 12).
 * - `latestPeriodKey` solo está cuando `periods` viene vacío (un año fiscal
 *   sin datos presentados todavía): es el período más reciente de la
 *   empresa, de cualquier tipo, o `null` si no tiene ninguno en la ventana.
 */
export const financialsDataSchema = z
  .object({
    company: financialsCompanySchema,
    windowStart: windowStartSchema,
    periods: z.array(financialsPeriodSchema),
    outsideWindow: outsideWindowSchema.optional(),
    latestPeriodKey: periodKeySchema.nullable().optional(),
  })
  .strict();
export type FinancialsData = z.infer<typeof financialsDataSchema>;

export const filingsProvenanceSchema = z
  .object({
    provider: filingsProviderSchema,
    endpoint: z.literal("companyfacts"),
    ticker: z.string(),
    cik: z.number().int().positive(),
    fetchedAt: z.iso.datetime(),
  })
  .strict();
export type FilingsProvenance = z.infer<typeof filingsProvenanceSchema>;

export const financialsResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), data: financialsDataSchema, provenance: filingsProvenanceSchema }).strict(),
  z.object({ ok: z.literal(false), error: toolErrorSchema }).strict(),
]);
export type FinancialsResult = z.infer<typeof financialsResultSchema>;
