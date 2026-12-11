import "server-only";

import type { CompanyFacts, Fact, FactUnit, TagRef } from "@/lib/filings/company-facts";
import {
  addDays,
  buildFiscalCalendar,
  buildPeriodSlots,
  findFiscalYear,
  quarterNumber,
  spansOf,
  type FiscalYear,
  type PeriodSlot,
  type PeriodSpan,
} from "@/lib/filings/periods";
import {
  MARGIN_NUMERATORS,
  METRICS,
  REPORTED_METRIC_IDS,
  type FactSource,
  type MarginMetricId,
  type MetricId,
  type MetricState,
  type ReportedMetricId,
  type ValueUnit,
} from "@/lib/filings/schemas";
import {
  buildFactIndex,
  factsOf,
  factUnitOf,
  lookupFact,
  selectTag,
  type FactIndex,
  type Template,
} from "@/lib/filings/templates";

/*
 * Valor de cada métrica en cada período: reportado, derivado en código o con
 * su motivo de no disponible (Decisión 8, puntos 5 a 7).
 *
 * Qué se deriva, y solo en código:
 * - Q4 del estado de resultados = FY − 9M, si el Q4 no fue reportado. Ningún
 *   10-Q trae el Q4; ELF sí lo trae en su 10-K y entonces gana el reportado.
 * - Flujo de caja operativo y capex: vienen acumulados en el año. Q2 = 6M − 3M,
 *   Q3 = 9M − 6M y Q4 = FY − 9M, siempre con el mismo inicio.
 * - Free cash flow = flujo operativo − capex del mismo período, siempre
 *   derivado, con los facts de los dos (Decisión 17.a). No aplica en bancos.
 * - Márgenes = numerador / ingresos × 100 del mismo período, con 2 decimales.
 * Los dos operandos de una resta salen de la misma etiqueta (`selectTag` con
 * los dos períodos); si ninguna etiqueta tiene los dos, no se deriva.
 *
 * Qué no se deriva nunca:
 * - EPS: es ganancia sobre acciones promedio, y las acciones cambian entre
 *   períodos (en ELF, FY − 9M da −0,84 y el Q4 reportado es −0,82).
 * - Acciones promedio: un promedio no se resta (en AMD daría 4 M de acciones).
 * - Instantes (acciones en circulación): se toma el valor a la fecha de cierre.
 *
 * Motivos de "no disponible":
 * - `NOT_DERIVABLE`: el dato habría que derivarlo y no se puede, porque la
 *   resta está prohibida (EPS o acciones del Q4) o falta un operando de la
 *   misma etiqueta. También un margen sin alguno de sus dos valores.
 * - `NOT_REPORTED`: no hay fact y el dato no era de los que se derivan.
 */

export type CompanyContext = {
  template: Template;
  index: FactIndex;
  calendar: FiscalYear[];
  /** Todos los períodos, también los anteriores a la ventana, del más viejo al más nuevo. */
  slots: PeriodSlot[];
};

/**
 * Índice de facts, calendario y períodos de una empresa. `null` si alguna
 * etiqueta de la plantilla está mal formada.
 */
export function buildCompanyContext(facts: CompanyFacts, template: Template): CompanyContext | null {
  const index = buildFactIndex(facts, template);
  if (index === null) return null;

  // El calendario sale de las métricas de duración (no de instantes ni márgenes).
  const spans: PeriodSpan[] = [];
  for (const metric of REPORTED_METRIC_IDS) {
    const tags = template.metrics[metric];
    const unit = factUnitOf(METRICS[metric].unit);
    if (tags === "notApplicable" || unit === null || METRICS[metric].kind === "instant") continue;
    for (const tag of tags) spans.push(...spansOf(factsOf(index, tag, unit)));
  }

  const calendar = buildFiscalCalendar(spans);
  return { template, index, calendar, slots: buildPeriodSlots(calendar, spans) };
}

/** Redondeo a 2 decimales, simétrico en negativos y sin `-0`. */
export function roundTo2(value: number): number {
  const rounded = (Math.sign(value) * Math.round(Math.abs(value) * 100)) / 100;
  return rounded === 0 ? 0 : rounded;
}

function toSource(fact: Fact): FactSource {
  return {
    taxonomy: fact.taxonomy,
    tag: fact.tag,
    accn: fact.accn,
    form: fact.form,
    filed: fact.filed,
    start: fact.start,
    end: fact.end,
    val: fact.val,
  };
}

function reported(fact: Fact, unit: ValueUnit): MetricState {
  return { status: "value", value: fact.val, unit, origin: "reported", sources: [toSource(fact)], formula: null };
}

const NOT_REPORTED: MetricState = { status: "unavailable", reason: "NOT_REPORTED" };
const NOT_DERIVABLE: MetricState = { status: "unavailable", reason: "NOT_DERIVABLE" };

const DIFFERENCE_FORMULAS: Record<2 | 3 | 4, string> = { 2: "6M - 3M", 3: "9M - 6M", 4: "FY - 9M" };

/** Acumulado hasta el fin del trimestre menos el acumulado hasta el anterior, misma etiqueta. */
function derivedDifference(
  index: FactIndex,
  tags: readonly TagRef[],
  unit: FactUnit,
  valueUnit: ValueUnit,
  year: FiscalYear,
  slot: PeriodSlot,
  quarter: 2 | 3 | 4,
): MetricState {
  const selected = selectTag(index, tags, unit, [
    { start: year.start, end: slot.end },
    { start: year.start, end: addDays(slot.start, -1) },
  ]);
  if (selected === null) return NOT_DERIVABLE;
  const [cumulative, previous] = selected.facts;
  return {
    status: "value",
    value: cumulative.val - previous.val,
    unit: valueUnit,
    origin: "derived",
    sources: [toSource(cumulative), toSource(previous)],
    formula: DIFFERENCE_FORMULAS[quarter],
  };
}

// Las acciones de la carátula (dei) tienen una fecha igual o posterior al
// cierre (JPM usa la del cierre; la mayoría, una cercana a la presentación):
// se busca la primera dentro de este plazo, la del documento del período.
const COVER_MAX_DAYS_AFTER_END = 100;

function resolveInstant(index: FactIndex, tags: readonly TagRef[], unit: FactUnit, slot: PeriodSlot): MetricState {
  for (const tag of tags) {
    if (tag.startsWith("dei:")) {
      const limit = addDays(slot.end, COVER_MAX_DAYS_AFTER_END);
      const cover = factsOf(index, tag, unit)
        .filter((fact) => fact.end >= slot.end && fact.end <= limit)
        .sort((a, b) => a.end.localeCompare(b.end))[0];
      if (cover !== undefined) return reported(cover, METRICS.sharesOutstanding.unit);
      continue;
    }
    const fact = lookupFact(index, tag, unit, null, slot.end);
    if (fact !== undefined) return reported(fact, METRICS.sharesOutstanding.unit);
  }
  return NOT_REPORTED;
}

/** Estado de una métrica que sale de facts de la SEC en un período. */
export function resolveMetric(context: CompanyContext, metric: ReportedMetricId, slot: PeriodSlot): MetricState {
  const tags = context.template.metrics[metric];
  if (tags === "notApplicable") return { status: "not_applicable" };
  const { kind, unit: valueUnit } = METRICS[metric];
  const unit = factUnitOf(valueUnit);
  if (unit === null) return NOT_REPORTED;

  if (kind === "instant") return resolveInstant(context.index, tags, unit, slot);

  const direct = selectTag(context.index, tags, unit, [slot]);
  if (direct !== null) return reported(direct.facts[0], valueUnit);
  if (slot.fiscalPeriod === "FY") return NOT_REPORTED;

  const year = findFiscalYear(context.calendar, slot.start);
  if (year === undefined) return NOT_REPORTED;
  const quarter = quarterNumber(year, slot.end);

  switch (kind) {
    case "incomeFlow":
      return quarter === 4
        ? derivedDifference(context.index, tags, unit, valueUnit, year, slot, 4)
        : NOT_REPORTED;
    case "cashFlow":
      return quarter === 1
        ? NOT_REPORTED
        : derivedDifference(context.index, tags, unit, valueUnit, year, slot, quarter);
    case "perShare":
    case "weightedShares":
      // El Q4 habría que derivarlo, y estas métricas no se restan.
      return quarter === 4 ? NOT_DERIVABLE : NOT_REPORTED;
    case "margin":
    case "freeCashFlow":
      return NOT_REPORTED;
  }
}

export const FREE_CASH_FLOW_FORMULA = "operatingCashFlow - capitalExpenditures";

/** Free cash flow = flujo operativo − capex del mismo período (Decisión 17.a). */
export function resolveFreeCashFlow(
  template: Template,
  operatingCashFlow: MetricState,
  capitalExpenditures: MetricState,
): MetricState {
  if (template.freeCashFlow === "notApplicable") return { status: "not_applicable" };
  if (operatingCashFlow.status !== "value" || capitalExpenditures.status !== "value") return NOT_DERIVABLE;
  return {
    status: "value",
    value: operatingCashFlow.value - capitalExpenditures.value,
    unit: METRICS.freeCashFlow.unit,
    origin: "derived",
    sources: [...operatingCashFlow.sources, ...capitalExpenditures.sources],
    formula: FREE_CASH_FLOW_FORMULA,
  };
}

/** Margen = numerador / ingresos × 100, con 2 decimales. */
export function resolveMargin(margin: MarginMetricId, numerator: MetricState, revenue: MetricState): MetricState {
  if (numerator.status === "not_applicable" || revenue.status === "not_applicable") {
    return { status: "not_applicable" };
  }
  if (numerator.status !== "value" || revenue.status !== "value" || revenue.value === 0) return NOT_DERIVABLE;
  return {
    status: "value",
    value: roundTo2((numerator.value / revenue.value) * 100),
    unit: "percent",
    origin: "derived",
    sources: [...numerator.sources, ...revenue.sources],
    formula: `${MARGIN_NUMERATORS[margin]} / revenue`,
  };
}

/** Las 15 métricas de un período. */
export function resolvePeriodValues(context: CompanyContext, slot: PeriodSlot): Record<MetricId, MetricState> {
  const at = (metric: ReportedMetricId) => resolveMetric(context, metric, slot);
  const revenue = at("revenue");
  const grossProfit = at("grossProfit");
  const operatingIncome = at("operatingIncome");
  const netIncome = at("netIncome");
  const operatingCashFlow = at("operatingCashFlow");
  const capitalExpenditures = at("capitalExpenditures");
  return {
    revenue,
    grossProfit,
    operatingIncome,
    netIncome,
    operatingCashFlow,
    capitalExpenditures,
    freeCashFlow: resolveFreeCashFlow(context.template, operatingCashFlow, capitalExpenditures),
    epsBasic: at("epsBasic"),
    epsDiluted: at("epsDiluted"),
    weightedSharesBasic: at("weightedSharesBasic"),
    weightedSharesDiluted: at("weightedSharesDiluted"),
    sharesOutstanding: at("sharesOutstanding"),
    grossMargin: resolveMargin("grossMargin", grossProfit, revenue),
    operatingMargin: resolveMargin("operatingMargin", operatingIncome, revenue),
    netMargin: resolveMargin("netMargin", netIncome, revenue),
  };
}

/** Un período con sus 15 métricas. */
export type PeriodValues = { slot: PeriodSlot; values: Record<MetricId, MetricState> };

/** Todos los períodos de la empresa, también los anteriores a la ventana. */
export function resolveAllPeriods(context: CompanyContext): PeriodValues[] {
  return context.slots.map((slot) => ({ slot, values: resolvePeriodValues(context, slot) }));
}
