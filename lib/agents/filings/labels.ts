import "server-only";

import type { Measure } from "@/lib/agents/filings/output-schema";
import type { MetricId, PeriodInfo } from "@/lib/filings/schemas";

/*
 * Etiquetas en español de los datos de Filings, generadas por código
 * (Decisión 11). El modelo nunca escribe la etiqueta: así el número siempre
 * llega con el nombre de la métrica que es, y "ingreso neto" no puede
 * aparecer.
 *
 * Período: "Q3 2026" cuando coincide con el calendario (mismo año y mismo
 * trimestre calendario que su fecha de cierre; o, en un año, que cierre en
 * diciembre de ese año), y "Q2 FY2027" cuando no. Así el Q2 del FY2027 de
 * ELF (julio–septiembre 2026) no se lee como un trimestre de 2027, y su Q4
 * del FY2026 (enero–marzo 2026) no se confunde con el Q4 calendario.
 */

export const METRIC_LABELS: Readonly<Record<MetricId, string>> = {
  revenue: "Ingresos",
  grossProfit: "Ganancia bruta",
  operatingIncome: "Resultado operativo",
  netIncome: "Ganancia neta",
  operatingCashFlow: "Flujo de caja operativo",
  capitalExpenditures: "Capex",
  freeCashFlow: "Free cash flow",
  epsBasic: "EPS básica",
  epsDiluted: "EPS diluida",
  weightedSharesBasic: "Acciones promedio básicas",
  weightedSharesDiluted: "Acciones promedio diluidas",
  sharesOutstanding: "Acciones en circulación",
  grossMargin: "Margen bruto",
  operatingMargin: "Margen operativo",
  netMargin: "Margen neto",
};

const GROWTH_LABELS = {
  yoy: "Crecimiento interanual",
  qoq: "Crecimiento trimestral",
} as const satisfies Record<Exclude<Measure, "value">, string>;

function isCalendarAligned(period: Pick<PeriodInfo, "fiscalYear" | "fiscalPeriod" | "end">): boolean {
  const endYear = Number(period.end.slice(0, 4));
  const endMonth = Number(period.end.slice(5, 7));
  if (endYear !== period.fiscalYear) return false;
  if (period.fiscalPeriod === "FY") return endMonth === 12;
  return Math.ceil(endMonth / 3) === Number(period.fiscalPeriod.slice(1));
}

function formatPeriod(fiscalYear: number, fiscalPeriod: string | null, calendar: boolean): string {
  const year = calendar ? String(fiscalYear) : `FY${fiscalYear}`;
  return fiscalPeriod === null ? year : `${fiscalPeriod} ${year}`;
}

/** "Q3 2026", "2025", "Q2 FY2027" o "FY2026". */
export function periodLabel(period: PeriodInfo): string {
  const quarter = period.fiscalPeriod === "FY" ? null : period.fiscalPeriod;
  return formatPeriod(period.fiscalYear, quarter, isCalendarAligned(period));
}

const PERIOD_KEY_PATTERN = /^FY(\d{4})(?:-(Q[1-4]))?$/;

/**
 * El período de la base de un crecimiento, del que solo se conoce la
 * `periodKey`, con el mismo estilo que el período actual (la misma empresa
 * tiene el mismo calendario).
 */
function previousPeriodLabel(periodKey: string, calendar: boolean): string {
  const match = PERIOD_KEY_PATTERN.exec(periodKey);
  if (!match) return periodKey;
  return formatPeriod(Number(match[1]), match[2] ?? null, calendar);
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/**
 * Etiqueta de un dato verificado: "Ingresos Q3 2026" o "Crecimiento
 * interanual de ingresos Q3 2026 (vs. Q3 2025)".
 */
export function dataPointLabel(
  metric: MetricId,
  measure: Measure,
  period: PeriodInfo,
  previousPeriodKey: string | null,
): string {
  const current = periodLabel(period);
  if (measure === "value") return `${METRIC_LABELS[metric]} ${current}`;
  const growth = `${GROWTH_LABELS[measure]} de ${lowerFirst(METRIC_LABELS[metric])} ${current}`;
  if (previousPeriodKey === null) return growth;
  return `${growth} (vs. ${previousPeriodLabel(previousPeriodKey, isCalendarAligned(period))})`;
}

/**
 * Etiqueta de una cita descartada. Puede no haber un período del que tomar
 * las fechas (la cita no coincide con nada), así que usa la `periodKey`:
 * "Ingresos FY2026-Q3".
 */
export function citationLabel(metric: MetricId, measure: Measure, periodKey: string): string {
  if (measure === "value") return `${METRIC_LABELS[metric]} ${periodKey}`;
  return `${GROWTH_LABELS[measure]} de ${lowerFirst(METRIC_LABELS[metric])} ${periodKey}`;
}
