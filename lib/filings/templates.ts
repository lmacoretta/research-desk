import "server-only";

import {
  readFacts,
  type CompanyFacts,
  type Fact,
  type FactUnit,
  type TagRef,
} from "@/lib/filings/company-facts";
import { selectFilingFacts, type PeriodSpan } from "@/lib/filings/periods";
import {
  METRICS,
  REPORTED_METRIC_IDS,
  type CompanyType,
  type ReportedMetricId,
  type ValueUnit,
} from "@/lib/filings/schemas";

/*
 * Mapa métrica → etiquetas XBRL por tipo de empresa (Decisión 7 del design).
 *
 * Diseño:
 * - Cada tipo es una plantilla con un predicado de clasificación y, por
 *   métrica, una lista ordenada de etiquetas de respaldo o `notApplicable`.
 *   Las plantillas se prueban en orden y `standard` coincide siempre: sumar
 *   un sector es sumar una plantilla, sin tocar la herramienta ni el agente.
 * - La misma métrica no tiene la misma etiqueta en todas las empresas: SOFI
 *   pone en `RevenueFromContractWithCustomerExcludingAssessedTax` solo sus
 *   comisiones (163,4 M en el Q3 2026), no su ingreso total (1.385,1 M). Con
 *   la etiqueta equivocada no hay error: hay un número creíble y falso.
 * - Un banco no tiene ganancia bruta, resultado operativo ni free cash flow: son "no aplica",
 *   aunque existan facts viejos de esas etiquetas (los de la SPAC de SOFI).
 * - La etiqueta se elige **por período**: gana la primera de la lista que
 *   tenga ese `start`/`end` exacto. Una derivación pide la misma etiqueta en
 *   todos sus operandos (`selectTag` con varios períodos), así nunca se restan
 *   dos conceptos distintos.
 * - `sharesOutstanding` cierra con una etiqueta `dei` (la carátula del
 *   documento), que no tiene la fecha del cierre sino una posterior: su
 *   búsqueda es distinta y la resuelve `derive.ts`.
 * - La tabla de excepciones por CIK corrige una clasificación sin tocar el
 *   predicado. Hoy está vacía.
 * - El predicado recibe el inicio de la ventana (`windowStart`): lo calcula
 *   quien llama con el reloj inyectado, así la clasificación no lee la hora.
 */

export type MetricTags = readonly TagRef[] | "notApplicable";

export type Template = {
  companyType: CompanyType;
  matches(facts: CompanyFacts, windowStart: string): boolean;
  metrics: Readonly<Record<ReportedMetricId, MetricTags>>;
  /** Si el free cash flow (flujo operativo − capex) tiene sentido para este tipo. */
  freeCashFlow: "derived" | "notApplicable";
};

const COMMON_METRICS = {
  operatingCashFlow: [
    "us-gaap:NetCashProvidedByUsedInOperatingActivities",
    "us-gaap:NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
  ],
  // Capex (Decisión 17.a): una sola etiqueta por período, sin sumar. La amplia
  // primero (incluye intangibles y software capitalizado); `PaymentsForSoftware`
  // o `CapitalExpendituresIncurredButNotYetPaid` (devengado, no pagado) no entran.
  capitalExpenditures: [
    "us-gaap:PaymentsToAcquireProductiveAssets",
    "us-gaap:PaymentsToAcquirePropertyPlantAndEquipment",
  ],
  epsBasic: ["us-gaap:EarningsPerShareBasic", "us-gaap:EarningsPerShareBasicAndDiluted"],
  epsDiluted: ["us-gaap:EarningsPerShareDiluted", "us-gaap:EarningsPerShareBasicAndDiluted"],
  weightedSharesBasic: ["us-gaap:WeightedAverageNumberOfSharesOutstandingBasic"],
  weightedSharesDiluted: ["us-gaap:WeightedAverageNumberOfDilutedSharesOutstanding"],
  sharesOutstanding: ["us-gaap:CommonStockSharesOutstanding", "dei:EntityCommonStockSharesOutstanding"],
} as const satisfies Partial<Record<ReportedMetricId, MetricTags>>;

export const STANDARD_TEMPLATE = {
  companyType: "standard",
  matches: () => true,
  metrics: {
    // `Revenues` primero: cuando una empresa informa las dos, la de contratos
    // con clientes deja afuera primas (OSCR: 6,3 M contra 5.139,3 M) o
    // ingresos financieros (MELI: 7.506 M contra 10.750 M). Decisión 17.c.
    revenue: [
      "us-gaap:Revenues",
      "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax",
      "us-gaap:RevenueFromContractWithCustomerIncludingAssessedTax",
      "us-gaap:SalesRevenueNet",
    ],
    grossProfit: ["us-gaap:GrossProfit"],
    operatingIncome: ["us-gaap:OperatingIncomeLoss"],
    // Sin `NetIncomeLoss` (CAT), la atribuible a los accionistas comunes antes
    // que `ProfitLoss`, que incluye a los minoritarios. Decisión 17.c.
    netIncome: [
      "us-gaap:NetIncomeLoss",
      "us-gaap:NetIncomeLossAvailableToCommonStockholdersBasic",
      "us-gaap:ProfitLoss",
    ],
    ...COMMON_METRICS,
  },
  freeCashFlow: "derived",
} as const satisfies Template;

/** `true` si la etiqueta tiene algún fact de 10-K/10-Q que termina dentro de la ventana. */
function hasFactsInWindow(facts: CompanyFacts, tag: TagRef, windowStart: string): boolean {
  const read = readFacts(facts, tag, "USD");
  if (read === null) return false;
  return selectFilingFacts(read).some((fact) => fact.end >= windowStart);
}

export const BANK_TEMPLATE = {
  companyType: "bank",
  // Ingresos netos de intereses e ingresos no financieros: el formato bancario.
  // AMD tiene `InterestIncomeExpenseNet`, pero no estas dos.
  matches: (facts: CompanyFacts, windowStart: string) =>
    hasFactsInWindow(facts, "us-gaap:RevenuesNetOfInterestExpense", windowStart) &&
    hasFactsInWindow(facts, "us-gaap:NoninterestIncome", windowStart),
  metrics: {
    revenue: ["us-gaap:RevenuesNetOfInterestExpense"],
    grossProfit: "notApplicable",
    operatingIncome: "notApplicable",
    netIncome: ["us-gaap:NetIncomeLoss"],
    ...COMMON_METRICS,
  },
  // El flujo operativo de un banco incluye originar y vender préstamos (SOFI:
  // −9.217,6 M en 9 meses): "operativo − capex" no mide caja libre.
  freeCashFlow: "notApplicable",
} as const satisfies Template;

/** Plantillas en orden de prueba; la última coincide siempre. */
export const TEMPLATES: readonly Template[] = [BANK_TEMPLATE, STANDARD_TEMPLATE];

/** Excepciones por CIK: corrigen una clasificación sin tocar los predicados. */
export const TEMPLATE_OVERRIDES: ReadonlyMap<number, CompanyType> = new Map();

export function classifyCompany(
  facts: CompanyFacts,
  windowStart: string,
  overrides: ReadonlyMap<number, CompanyType> = TEMPLATE_OVERRIDES,
): Template {
  const forced = overrides.get(facts.cik);
  if (forced !== undefined) {
    return TEMPLATES.find((template) => template.companyType === forced) ?? STANDARD_TEMPLATE;
  }
  return TEMPLATES.find((template) => template.matches(facts, windowStart)) ?? STANDARD_TEMPLATE;
}

// --- Índice de facts y elección de etiqueta ---------------------------------------

/** Facts ya filtrados y deduplicados, por etiqueta y unidad, y por período dentro. */
export type FactIndex = ReadonlyMap<string, ReadonlyMap<string, Fact>>;

/** Unidad de los facts de cada unidad de valor (los márgenes no tienen facts). */
export function factUnitOf(unit: ValueUnit): FactUnit | null {
  return unit === "percent" ? null : unit;
}

function indexKey(tag: TagRef, unit: FactUnit): string {
  return `${unit} ${tag}`;
}

function periodKeyOf(start: string | null, end: string): string {
  return `${start ?? ""}/${end}`;
}

/**
 * Lee, filtra y deduplica los facts de todas las etiquetas de la plantilla.
 * `null` si alguna está mal formada (cuerpo inválido).
 */
export function buildFactIndex(facts: CompanyFacts, template: Template): FactIndex | null {
  const index = new Map<string, Map<string, Fact>>();
  for (const metric of REPORTED_METRIC_IDS) {
    const tags = template.metrics[metric];
    if (tags === "notApplicable") continue;
    const unit = factUnitOf(METRICS[metric].unit);
    if (unit === null) continue;
    for (const tag of tags) {
      const key = indexKey(tag, unit);
      if (index.has(key)) continue;
      const read = readFacts(facts, tag, unit);
      if (read === null) return null;
      index.set(key, new Map(selectFilingFacts(read).map((fact) => [periodKeyOf(fact.start, fact.end), fact])));
    }
  }
  return index;
}

/** `true` si alguna etiqueta de la plantilla tiene algún fact de 10-K/10-Q. */
export function hasAnyFact(index: FactIndex): boolean {
  for (const facts of index.values()) if (facts.size > 0) return true;
  return false;
}

/** Fact de una etiqueta para un período exacto (`start` en `null` para instantes). */
export function lookupFact(
  index: FactIndex,
  tag: TagRef,
  unit: FactUnit,
  start: string | null,
  end: string,
): Fact | undefined {
  return index.get(indexKey(tag, unit))?.get(periodKeyOf(start, end));
}

/** Todos los facts de una etiqueta (ya filtrados y deduplicados). */
export function factsOf(index: FactIndex, tag: TagRef, unit: FactUnit): Fact[] {
  return [...(index.get(indexKey(tag, unit))?.values() ?? [])];
}

/**
 * Primera etiqueta de la lista que tiene un fact para **cada** período pedido,
 * con esos facts en el mismo orden. `null` si ninguna los tiene todos.
 */
export function selectTag(
  index: FactIndex,
  tags: readonly TagRef[],
  unit: FactUnit,
  spans: readonly PeriodSpan[],
): { tag: TagRef; facts: Fact[] } | null {
  for (const tag of tags) {
    const facts: Fact[] = [];
    for (const span of spans) {
      const fact = lookupFact(index, tag, unit, span.start, span.end);
      if (fact === undefined) break;
      facts.push(fact);
    }
    if (facts.length === spans.length) return { tag, facts };
  }
  return null;
}
