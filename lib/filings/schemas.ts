import "server-only";
import { z } from "zod";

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

/** Métricas de monto: las únicas que pueden restarse y tener crecimiento (Decisión 8.9). */
export const AMOUNT_METRIC_IDS = [
  "revenue",
  "grossProfit",
  "operatingIncome",
  "netIncome",
  "operatingCashFlow",
] as const satisfies readonly MetricId[];
export type AmountMetricId = (typeof AMOUNT_METRIC_IDS)[number];

/** Márgenes y su numerador; el denominador es siempre `revenue`. */
export const MARGIN_NUMERATORS = {
  grossMargin: "grossProfit",
  operatingMargin: "operatingIncome",
  netMargin: "netIncome",
} as const satisfies Record<string, AmountMetricId>;
export type MarginMetricId = keyof typeof MARGIN_NUMERATORS;

/** Métricas que salen de facts de la SEC (todas menos los márgenes). */
export type ReportedMetricId = Exclude<MetricId, MarginMetricId>;

function isReportedMetric(metric: MetricId): metric is ReportedMetricId {
  return !(metric in MARGIN_NUMERATORS);
}

export const REPORTED_METRIC_IDS: readonly ReportedMetricId[] = METRIC_IDS.filter(isReportedMetric);

/*
 * Clase de cada métrica, que decide cómo se obtiene un período:
 * - `incomeFlow`: estado de resultados; el Q4 puede derivarse como FY − 9M.
 * - `cashFlow`: viene acumulado; los trimestres se derivan por diferencia.
 * - `perShare` y `weightedShares`: nunca se restan.
 * - `instant`: un valor a la fecha de cierre.
 * - `margin`: se calcula sobre los ingresos del mismo período.
 */
export type MetricKind = "incomeFlow" | "cashFlow" | "perShare" | "weightedShares" | "instant" | "margin";

export const VALUE_UNITS = ["USD", "USD/shares", "shares", "percent"] as const;
export const valueUnitSchema = z.enum(VALUE_UNITS);
export type ValueUnit = z.infer<typeof valueUnitSchema>;

export const METRICS: Readonly<Record<MetricId, { kind: MetricKind; unit: ValueUnit }>> = {
  revenue: { kind: "incomeFlow", unit: "USD" },
  grossProfit: { kind: "incomeFlow", unit: "USD" },
  operatingIncome: { kind: "incomeFlow", unit: "USD" },
  netIncome: { kind: "incomeFlow", unit: "USD" },
  operatingCashFlow: { kind: "cashFlow", unit: "USD" },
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

// --- Ventana de historial (Decisión 9) ------------------------------------------------

/** Solo se exponen períodos que terminan desde esta fecha. */
export const HISTORY_WINDOW_START = "2022-01-01";
