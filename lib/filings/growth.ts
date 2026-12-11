import "server-only";

import { roundTo2, type PeriodValues } from "@/lib/filings/derive";
import { periodKey, type PeriodSlot } from "@/lib/filings/periods";
import {
  GROWTH_FORMULA,
  type AmountMetricId,
  type GrowthOperand,
  type GrowthState,
  type MetricGrowth,
  type MetricState,
  type MetricValue,
} from "@/lib/filings/schemas";

/*
 * Crecimiento interanual (`yoy`) y trimestral (`qoq`), en código (Decisión 8.9).
 *
 * - Solo para métricas de monto. El EPS cambia de signo seguido y su base
 *   chica da porcentajes engañosos; las acciones y los márgenes miden otra
 *   cosa (dilución, puntos porcentuales). Para ellas el campo no existe.
 * - Bases por período fiscal, no por fechas, así un año de 53 semanas no
 *   rompe la comparación: `yoy` contra el mismo período del año fiscal
 *   anterior (FY2026-Q3 → FY2025-Q3, FY2025 → FY2024) y `qoq` contra el
 *   trimestre fiscal anterior (Q1 → Q4 del año anterior), solo en trimestres.
 * - Los operandos son los valores ya normalizados, reportados o derivados: el
 *   Q4 derivado de AMD sirve de base. Las bases pueden ser anteriores a la
 *   ventana de historial.
 * - `(actual − anterior) / anterior × 100`, en porcentaje con 2 decimales.
 * - Nunca 0 cuando no se puede calcular. En orden:
 *   - `MISSING_OPERAND`: falta el valor actual o el anterior (o el período
 *     anterior no está en los datos);
 *   - `TAG_MISMATCH`: los dos valores salen de etiquetas distintas, así que
 *     no miden lo mismo (va antes que el signo de la base: comparar conceptos
 *     distintos no tiene sentido sea cual sea la base);
 *   - `NON_POSITIVE_BASE`: el anterior es cero o negativo.
 *   Si la métrica no aplica, su crecimiento tampoco.
 */

export function growthBases(
  slot: Pick<PeriodSlot, "fiscalYear" | "fiscalPeriod">,
): { yoy: string; qoq: string | null } {
  const { fiscalYear, fiscalPeriod } = slot;
  const yoy = periodKey(fiscalYear - 1, fiscalPeriod);
  switch (fiscalPeriod) {
    case "FY":
      return { yoy, qoq: null };
    case "Q1":
      return { yoy, qoq: periodKey(fiscalYear - 1, "Q4") };
    case "Q2":
      return { yoy, qoq: periodKey(fiscalYear, "Q1") };
    case "Q3":
      return { yoy, qoq: periodKey(fiscalYear, "Q2") };
    case "Q4":
      return { yoy, qoq: periodKey(fiscalYear, "Q3") };
  }
}

/** Etiquetas (con taxonomía) de las que sale un valor. */
function tagsOf(state: MetricValue): string {
  return [...new Set(state.sources.map((source) => `${source.taxonomy}:${source.tag}`))].sort().join(",");
}

function operand(key: string, state: MetricValue): GrowthOperand {
  return { periodKey: key, value: state.value, origin: state.origin, facts: state.sources, formula: state.formula };
}

function growthBetween(
  currentKey: string,
  current: MetricState,
  previousKey: string,
  previous: MetricState | undefined,
): GrowthState {
  if (current.status === "not_applicable") return { status: "not_applicable" };
  if (current.status !== "value" || previous?.status !== "value") {
    return { status: "unavailable", reason: "MISSING_OPERAND" };
  }
  if (tagsOf(current) !== tagsOf(previous)) return { status: "unavailable", reason: "TAG_MISMATCH" };
  if (previous.value <= 0) return { status: "unavailable", reason: "NON_POSITIVE_BASE" };
  return {
    status: "value",
    value: roundTo2(((current.value - previous.value) / previous.value) * 100),
    unit: "percent",
    formula: GROWTH_FORMULA,
    operands: { current: operand(currentKey, current), previous: operand(previousKey, previous) },
  };
}

/** Crecimiento de las métricas de monto de un período, con bases buscadas en todos los períodos. */
export function computeGrowth(
  period: PeriodValues,
  byKey: ReadonlyMap<string, PeriodValues>,
): Record<AmountMetricId, MetricGrowth> {
  const bases = growthBases(period.slot);
  const of = (metric: AmountMetricId): MetricGrowth => {
    const current = period.values[metric];
    const yoy = growthBetween(period.slot.periodKey, current, bases.yoy, byKey.get(bases.yoy)?.values[metric]);
    if (bases.qoq === null) return { yoy };
    const qoq = growthBetween(period.slot.periodKey, current, bases.qoq, byKey.get(bases.qoq)?.values[metric]);
    return { yoy, qoq };
  };
  return {
    revenue: of("revenue"),
    grossProfit: of("grossProfit"),
    operatingIncome: of("operatingIncome"),
    netIncome: of("netIncome"),
    operatingCashFlow: of("operatingCashFlow"),
    capitalExpenditures: of("capitalExpenditures"),
    freeCashFlow: of("freeCashFlow"),
  };
}
