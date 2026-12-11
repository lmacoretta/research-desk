import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

import { getSecEnv } from "@/lib/env";
import { readFacts, type TagRef } from "@/lib/filings/company-facts";
import { parseCompanyFacts } from "@/lib/filings/company-facts";
import { normalizeCompanyFacts } from "@/lib/filings/normalize";
import { selectFilingFacts } from "@/lib/filings/periods";
import {
  historyWindowStart,
  METRIC_IDS,
  type FinancialDataset,
  type MetricId,
  type MetricState,
  type NormalizedPeriod,
} from "@/lib/filings/schemas";
import { createSecSource } from "@/lib/filings/source/sec";
import { tickerSchema } from "@/lib/tools/ticker";

/*
 * Validación amplia de la normalización contra la SEC en vivo (sección 4b).
 *
 *   npx tsx --conditions=react-server --env-file=.env.local \
 *     scripts/validate-normalization.ts [TICKER…] [--dump <carpeta>]
 *
 * - Sin modelo y sin tocar los fixtures: baja el mapa de tickers una vez y
 *   companyfacts de cada empresa con la fuente en vivo, que pasa por el
 *   limitador global de la SEC (5 pedidos/s).
 * - Por empresa imprime: tipo asignado, etiquetas usadas por métrica en la
 *   ventana, métricas no disponibles del último trimestre y del último año
 *   con su motivo, e ingresos, ganancia neta, capex y free cash flow de esos
 *   dos períodos.
 * - Diagnóstico aparte: otras etiquetas candidatas de ingresos y ganancia neta
 *   que la empresa usa, con su valor en el último trimestre y el último año,
 *   para detectar una etiqueta equivocada (un número creíble y falso).
 * - `--dump` guarda el JSON crudo de cada empresa para inspeccionarlo a mano.
 *   El User-Agent nunca se imprime.
 */

const DEFAULT_TICKERS = ["PLTR", "MELI", "AAPL", "JPM", "WFC", "OSCR", "KO", "CAT", "PYPL", "NU", "AMD", "SOFI", "ELF"];

/** Etiquetas candidatas fuera de las plantillas, solo para el diagnóstico. */
const CANDIDATES: Record<"revenue" | "netIncome", TagRef[]> = {
  revenue: [
    "us-gaap:Revenues",
    "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax",
    "us-gaap:RevenueFromContractWithCustomerIncludingAssessedTax",
    "us-gaap:SalesRevenueNet",
    "us-gaap:RevenuesNetOfInterestExpense",
    "us-gaap:InterestAndDividendIncomeOperating",
    "us-gaap:NoninterestIncome",
    "us-gaap:PremiumsEarnedNet",
  ],
  netIncome: [
    "us-gaap:NetIncomeLoss",
    "us-gaap:ProfitLoss",
    "us-gaap:NetIncomeLossAvailableToCommonStockholdersBasic",
  ],
};

const SHOWN_METRICS: MetricId[] = METRIC_IDS.filter(
  (metric) => !["grossMargin", "operatingMargin", "netMargin"].includes(metric),
);

function parseArgs(argv: string[]): { tickers: string[]; dump: string | null } {
  const tickers: string[] = [];
  let dump: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dump") {
      dump = argv[++i] ?? null;
      continue;
    }
    tickers.push(argv[i].toUpperCase());
  }
  return { tickers: tickers.length > 0 ? tickers : DEFAULT_TICKERS, dump };
}

function fmtMoney(value: number): string {
  const millions = value / 1_000_000;
  return `${millions.toLocaleString("es-AR", { maximumFractionDigits: 1 })} M`;
}

function fmtState(state: MetricState | undefined): string {
  if (state === undefined) return "—";
  if (state.status === "value") {
    const tag = state.sources.map((source) => source.tag).filter((t, i, all) => all.indexOf(t) === i);
    const origin = state.origin === "derived" ? ` (derivado ${state.formula})` : "";
    return `${fmtMoney(state.value)}${origin} [${tag.join(", ")}]`;
  }
  if (state.status === "unavailable") return `unavailable:${state.reason}`;
  return "not_applicable";
}

/** Etiquetas usadas por métrica en los períodos de la ventana, con cuántos períodos. */
function tagUsage(periods: readonly NormalizedPeriod[], metric: MetricId): string {
  const counts = new Map<string, number>();
  const statuses = new Map<string, number>();
  for (const period of periods) {
    const state = period.values[metric];
    if (state.status === "value") {
      const tags = [...new Set(state.sources.map((source) => source.tag))].join("+");
      counts.set(tags, (counts.get(tags) ?? 0) + 1);
    } else {
      const key = state.status === "unavailable" ? state.reason : "not_applicable";
      statuses.set(key, (statuses.get(key) ?? 0) + 1);
    }
  }
  const used = [...counts].map(([tag, n]) => `${tag} ×${n}`);
  const missing = [...statuses].map(([reason, n]) => `${reason} ×${n}`);
  return [...used, ...missing].join(" · ") || "—";
}

function unavailableList(period: NormalizedPeriod | undefined): string {
  if (period === undefined) return "—";
  const items = METRIC_IDS.flatMap((metric) => {
    const state = period.values[metric];
    if (state.status === "value") return [];
    return [`${metric}=${state.status === "unavailable" ? state.reason : "not_applicable"}`];
  });
  return items.length > 0 ? items.join(", ") : "ninguna";
}

/** Valor de una etiqueta candidata para un período exacto (10-K/10-Q, deduplicado). */
function candidateValue(body: unknown, tag: TagRef, period: NormalizedPeriod | undefined): string | null {
  if (period === undefined) return null;
  const facts = parseCompanyFacts(body);
  if (facts === null) return null;
  const read = readFacts(facts, tag, "USD");
  if (read === null || read.length === 0) return null;
  const fact = selectFilingFacts(read).find((f) => f.start === period.start && f.end === period.end);
  return fact === undefined ? "sin dato del período" : fmtMoney(fact.val);
}

function lastOf(dataset: FinancialDataset, kind: "quarter" | "year"): NormalizedPeriod | undefined {
  return dataset.periods.find((period) => (kind === "year" ? period.fiscalPeriod === "FY" : period.fiscalPeriod !== "FY"));
}

type Row = {
  ticker: string;
  type: string;
  fye: string;
  lastQ: string;
  revQ: string;
  niQ: string;
  lastFY: string;
  revFY: string;
  niFY: string;
  capexQ: string;
  fcfQ: string;
  fcfFY: string;
};

async function main() {
  const { tickers, dump } = parseArgs(process.argv.slice(2));
  const source = createSecSource({ userAgent: getSecEnv().userAgent });
  if (dump !== null) mkdirSync(dump, { recursive: true });

  const map = await source.tickerMap();
  if (!map.ok) {
    console.error(`No se pudo bajar el mapa de tickers: ${map.error.code}`);
    process.exitCode = 1;
    return;
  }

  const rows: Row[] = [];
  for (const raw of tickers) {
    const ticker = tickerSchema.safeParse(raw);
    const company = ticker.success ? map.data.get(ticker.data) : undefined;
    console.log(`\n=== ${raw} ===`);
    if (company === undefined) {
      console.log("  no está en el mapa de tickers de la SEC");
      continue;
    }
    const response = await source.companyFacts(company.cik);
    if (!response.ok) {
      console.log(`  companyfacts: ${response.error.code}`);
      continue;
    }
    if (dump !== null) {
      writeFileSync(path.join(dump, `${raw}.json`), JSON.stringify(response.data));
    }

    const result = normalizeCompanyFacts(response.data, { windowStart: historyWindowStart(new Date()) });
    if (!result.ok) {
      const why = result.reason === "UNSUPPORTED_FILER" ? "emisor no cubierto (sin 10-K/10-Q en US-GAAP)" : "cuerpo inválido";
      console.log(`  normalización: ${result.reason}, ${why}`);
      rows.push({
        ticker: raw,
        type: result.reason,
        fye: "—",
        lastQ: "—",
        revQ: "—",
        niQ: "—",
        lastFY: "—",
        revFY: "—",
        niFY: "—",
        capexQ: "—",
        fcfQ: "—",
        fcfFY: "—",
      });
      continue;
    }
    const { dataset } = result;

    const q = lastOf(dataset, "quarter");
    const fy = lastOf(dataset, "year");
    console.log(`  ${dataset.entityName} · CIK ${dataset.cik} · tipo ${dataset.companyType}`);
    console.log(`  cierre fiscal: ${dataset.fiscalYearEnd ?? "—"} · períodos en ventana: ${dataset.periods.length}`);
    console.log(`  último trimestre: ${q?.periodKey ?? "—"} (${q?.start ?? ""} → ${q?.end ?? ""})`);
    console.log(`  último año:       ${fy?.periodKey ?? "—"} (${fy?.start ?? ""} → ${fy?.end ?? ""})`);
    console.log("  etiquetas por métrica (ventana):");
    for (const metric of SHOWN_METRICS) {
      console.log(`    ${metric.padEnd(22)} ${tagUsage(dataset.periods, metric)}`);
    }
    console.log(`  no disponibles ${q?.periodKey ?? "Q"}: ${unavailableList(q)}`);
    console.log(`  no disponibles ${fy?.periodKey ?? "FY"}: ${unavailableList(fy)}`);
    console.log(`  ingresos     ${q?.periodKey}: ${fmtState(q?.values.revenue)}`);
    console.log(`  ganancia neta ${q?.periodKey}: ${fmtState(q?.values.netIncome)}`);
    console.log(`  ingresos     ${fy?.periodKey}: ${fmtState(fy?.values.revenue)}`);
    console.log(`  ganancia neta ${fy?.periodKey}: ${fmtState(fy?.values.netIncome)}`);
    console.log(`  capex        ${q?.periodKey}: ${fmtState(q?.values.capitalExpenditures)}`);
    console.log(`  free cash flow ${q?.periodKey}: ${fmtState(q?.values.freeCashFlow)}`);
    console.log(`  capex        ${fy?.periodKey}: ${fmtState(fy?.values.capitalExpenditures)}`);
    console.log(`  free cash flow ${fy?.periodKey}: ${fmtState(fy?.values.freeCashFlow)}`);

    console.log("  diagnóstico (otras etiquetas, último Q / último FY):");
    for (const [metric, tags] of Object.entries(CANDIDATES)) {
      for (const tag of tags) {
        const vq = candidateValue(response.data, tag, q);
        const vfy = candidateValue(response.data, tag, fy);
        if (vq === null && vfy === null) continue;
        console.log(`    ${metric.padEnd(10)} ${tag.padEnd(62)} ${vq ?? "—"} / ${vfy ?? "—"}`);
      }
    }

    const short = (state: MetricState | undefined) =>
      state?.status === "value" ? fmtMoney(state.value) + (state.origin === "derived" ? "*" : "") : fmtState(state);
    rows.push({
      ticker: raw,
      type: dataset.companyType,
      fye: dataset.fiscalYearEnd ?? "—",
      lastQ: q?.periodKey ?? "—",
      revQ: short(q?.values.revenue),
      niQ: short(q?.values.netIncome),
      lastFY: fy?.periodKey ?? "—",
      revFY: short(fy?.values.revenue),
      niFY: short(fy?.values.netIncome),
      capexQ: short(q?.values.capitalExpenditures),
      fcfQ: short(q?.values.freeCashFlow),
      fcfFY: short(fy?.values.freeCashFlow),
    });
  }

  console.log("\n=== Resumen (* = derivado) ===");
  console.table(rows);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.name : "error");
  process.exitCode = 1;
});
