import "server-only";
import { tool } from "ai";
import { z } from "zod";

import { toolError, type ToolError, type ToolErrorCode } from "@/lib/tools/errors";
import { systemClock, type Clock } from "@/lib/tools/clock";
import { tickerSchema } from "@/lib/tools/ticker";
import { normalizeCompanyFacts } from "@/lib/filings/normalize";
import {
  AMOUNT_METRIC_IDS,
  historyWindowStart,
  HISTORY_WINDOW_YEARS,
  metricIdSchema,
  periodTypeSchema,
  type AmountMetricId,
  type FinancialDataset,
  type FinancialsPeriod,
  type FinancialsResult,
  type GrowthState,
  type MetricGrowth,
  type MetricId,
  type MetricState,
  type MetricValue,
  type NormalizedPeriod,
  type PeriodInfo,
} from "@/lib/filings/schemas";
import { cachedTickerMap, createFilingsCache, type FilingsCache } from "@/lib/filings/source/cache";
import { lookupCompany } from "@/lib/filings/source/ticker-map";
import type { Cik, FilingsProvider, FilingsSource } from "@/lib/filings/source/types";

/*
 * Herramienta `getFinancials` para cualquier agente (Decisión 10 del design).
 *
 * Recorrido de una llamada:
 *   input validado por el AI SDK con `inputSchema`
 *     → ticker → CIK con el mapa de la SEC (cacheado); si no está, NOT_FOUND
 *       sin pedir companyfacts
 *     → empresa desde la caché, con clave `cik:windowStart`; si no está,
 *       companyfacts + normalización
 *     → recorte: tipo de período, año fiscal o `limit`, y solo las métricas
 *       pedidas
 *
 * Diseño:
 * - `execute` nunca lanza: devuelve `{ ok: true, data, provenance }` o
 *   `{ ok: false, error }` con un código del conjunto compartido. Si algo
 *   lanza igual (un bug), `guard` lo convierte en `UPSTREAM_UNAVAILABLE`.
 * - La ventana sale del reloj inyectado en cada llamada y entra en la clave
 *   de la caché: si el año cambia, no se reusa el dataset de la ventana
 *   anterior.
 * - La caché guarda lo que la normalización sabe de la empresa: su dataset o
 *   que no está cubierta (`UNSUPPORTED_FILER`, un dato de la empresa que no
 *   cambia en 12 h). Los errores pasajeros (429, timeout, cuerpo inválido) no
 *   se guardan: el próximo pedido los reintenta.
 * - El resultado completo lleva los facts de la SEC de cada valor: los
 *   necesita la verificación del servidor. Al modelo le alcanza la vista de
 *   `toModelView`, unas seis veces más chica.
 */

// --- Input --------------------------------------------------------------------

export const MAX_METRICS_PER_REQUEST = 8;
export const MAX_QUARTERS = 8;
export const MAX_YEARS = 5;

/**
 * Años fiscales que el esquema acepta. Desde el año anterior al de la ventana
 * (un año fiscal con ese número puede cerrar dentro de ella; si no, lo decide
 * el dataset con `INVALID_INPUT`) hasta el siguiente al actual (hay empresas
 * que ya están en el año fiscal que viene, como NVIDIA en diciembre).
 */
export function fiscalYearBounds(now: Date): { min: number; max: number } {
  return { min: now.getUTCFullYear() - HISTORY_WINDOW_YEARS - 1, max: now.getUTCFullYear() + 1 };
}

/** Input de `getFinancials`. Es una fábrica porque el rango de años depende del reloj. */
export function createFinancialsInputSchema(now: Clock = systemClock) {
  return z
    .object({
      ticker: tickerSchema.describe("Stock ticker, e.g. AMD or BRK.B"),
      metrics: z
        .array(metricIdSchema)
        .min(1)
        .max(MAX_METRICS_PER_REQUEST)
        .describe("Metrics to return (1-8)"),
      periodType: periodTypeSchema.describe("Fiscal quarters or fiscal years"),
      fiscalYear: z
        .number()
        .int()
        .nullable()
        .describe(
          "A fiscal year to return in full (ignores limit), or null for the most recent periods. It is the company's fiscal year, named after the calendar year it ends in, not the calendar year of the months asked: if the fiscal year ends in March, July-September 2026 is in fiscal year 2027. For calendar months, prefer null with a limit and pick the period whose start and end cover them",
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(MAX_QUARTERS)
        .describe(`Most recent periods to return when fiscalYear is null: 1-${MAX_QUARTERS} quarters or 1-${MAX_YEARS} years`),
    })
    .strict()
    .superRefine((input, ctx) => {
      if (input.periodType === "annual" && input.limit > MAX_YEARS) {
        ctx.addIssue({ code: "custom", path: ["limit"], message: `At most ${MAX_YEARS} years` });
      }
      if (input.fiscalYear !== null) {
        const { min, max } = fiscalYearBounds(now());
        if (input.fiscalYear < min || input.fiscalYear > max) {
          ctx.addIssue({
            code: "custom",
            path: ["fiscalYear"],
            message: `fiscalYear must be between ${min} and ${max}`,
          });
        }
      }
    });
}

export type FinancialsInput = z.output<ReturnType<typeof createFinancialsInputSchema>>;

/**
 * Esquemas de input de cada herramienta, por nombre. Se exportan para que el
 * redactor de errores de la UI revalide un input rechazado con los mismos
 * esquemas y el mismo reloj que las herramientas.
 */
export function createFilingsInputSchemas(now: Clock = systemClock) {
  return { getFinancials: createFinancialsInputSchema(now) };
}

export type FilingsInputSchemas = ReturnType<typeof createFilingsInputSchemas>;

// --- Caché -----------------------------------------------------------------------

/** Lo que la caché guarda por empresa y ventana. */
export type CompanyCacheEntry =
  | { ok: true; coverage: "covered"; dataset: FinancialDataset; provider: FilingsProvider; fetchedAt: string }
  | { ok: true; coverage: "unsupported"; provider: FilingsProvider; fetchedAt: string }
  | { ok: false; error: ToolError };

const SHARED_CACHES = Symbol.for("research-desk.filings.caches");

const globalStore = globalThis as typeof globalThis & {
  [SHARED_CACHES]?: Map<FilingsProvider, FilingsCache<CompanyCacheEntry>>;
};

/**
 * La caché del proceso para una fuente. `createFilingsTools` se llama en cada
 * consulta, así que la caché no puede vivir dentro de las herramientas: está
 * en `globalThis` (como el limitador de la SEC) para que la segunda pregunta
 * por la misma empresa no repita el pedido aunque Next recargue el módulo.
 * Una por proveedor, así los fixtures nunca responden por la SEC.
 */
export function getSharedFilingsCache(provider: FilingsProvider): FilingsCache<CompanyCacheEntry> {
  const caches = (globalStore[SHARED_CACHES] ??= new Map());
  const existing = caches.get(provider);
  if (existing) return existing;
  const created = createFilingsCache<CompanyCacheEntry>();
  caches.set(provider, created);
  return created;
}

// --- Recorte -------------------------------------------------------------------------

function isAmountMetric(metric: MetricId): metric is AmountMetricId {
  return AMOUNT_METRIC_IDS.some((amount) => amount === metric);
}

type Selection =
  | { ok: true; periods: NormalizedPeriod[]; outside: PeriodInfo[] }
  | { ok: false };

/**
 * Qué períodos devolver y cuáles del pedido quedan antes de la ventana.
 * - Con `fiscalYear`: todo ese año del tipo pedido. Si el año entero cerró
 *   antes de la ventana (todos sus períodos conocidos están afuera), es un
 *   input inválido. Si cruza el inicio, los trimestres de antes van a
 *   `outside`.
 * - Sin `fiscalYear`: los `limit` más recientes; si no alcanzan, los que
 *   faltan son los más recientes de antes de la ventana.
 */
function selectPeriods(dataset: FinancialDataset, input: FinancialsInput): Selection {
  const ofType = (period: PeriodInfo) => (input.periodType === "annual") === (period.fiscalPeriod === "FY");
  const inWindow = dataset.periods.filter(ofType);
  const beforeWindow = dataset.periodsBeforeWindow.filter(ofType);

  if (input.fiscalYear !== null) {
    const inYear = (period: PeriodInfo) => period.fiscalYear === input.fiscalYear;
    const yearInWindow = dataset.periods.some(inYear);
    const yearBeforeWindow = dataset.periodsBeforeWindow.some(inYear);
    if (!yearInWindow && yearBeforeWindow) return { ok: false };
    return { ok: true, periods: inWindow.filter(inYear), outside: beforeWindow.filter(inYear) };
  }

  const periods = inWindow.slice(0, input.limit);
  const missing = input.limit - periods.length;
  return { ok: true, periods, outside: missing > 0 ? beforeWindow.slice(0, missing) : [] };
}

/** El período que terminó más tarde, de cualquier tipo. */
function latestPeriodKey(dataset: FinancialDataset): string | null {
  let latest: PeriodInfo | null = null;
  for (const period of dataset.periods) {
    if (latest === null || period.end > latest.end) latest = period;
  }
  return latest?.periodKey ?? null;
}

function pickMetrics(period: NormalizedPeriod, metrics: readonly MetricId[]): FinancialsPeriod {
  const values: Partial<Record<MetricId, MetricState>> = {};
  const growth: Partial<Record<AmountMetricId, MetricGrowth>> = {};
  for (const metric of metrics) {
    values[metric] = period.values[metric];
    if (isAmountMetric(metric)) growth[metric] = period.growth[metric];
  }
  return {
    periodKey: period.periodKey,
    fiscalYear: period.fiscalYear,
    fiscalPeriod: period.fiscalPeriod,
    start: period.start,
    end: period.end,
    values,
    growth,
  };
}

// --- Herramienta ---------------------------------------------------------------------

function failure(code: ToolErrorCode): FinancialsResult {
  return { ok: false, error: toolError(code) };
}

/** Garantiza que `execute` no lance; el detalle va solo al log, sin el mensaje. */
async function guard(toolName: string, run: () => Promise<FinancialsResult>): Promise<FinancialsResult> {
  try {
    return await run();
  } catch (error) {
    console.error("[filings] tool failed", {
      tool: toolName,
      errorName: error instanceof Error ? error.name : "unknown",
    });
    return failure("UPSTREAM_UNAVAILABLE");
  }
}

function description(windowStart: string): string {
  return [
    "Get financial statement metrics of a US company from its SEC 10-K and 10-Q filings (US GAAP only).",
    "It has no adjusted (non-GAAP) metrics and no segment data: do not call it to answer those with other metrics.",
    "Periods follow the company's fiscal calendar (periodKey like FY2026-Q3 or FY2025) and come newest first, with only the requested metrics.",
    "Amount metrics also include growth in percent: yoy (vs. the same fiscal period a year earlier) and, for quarters, qoq (vs. the previous fiscal quarter).",
    `History covers periods ending on or after ${windowStart}; requested periods before that are listed in outsideWindow, not returned.`,
    "With fiscalYear, the whole fiscal year is returned and limit is ignored; an empty periods list means that fiscal year has no filed data yet, and latestPeriodKey is the most recent period available.",
  ].join(" ");
}

export type FilingsToolsOptions = {
  /** Reloj de la consulta: de él sale la ventana de historial. */
  now?: Clock;
  /** Caché a usar; por defecto, la del proceso para el proveedor de la fuente. */
  cache?: FilingsCache<CompanyCacheEntry>;
};

export function createFilingsTools(source: FilingsSource, options: FilingsToolsOptions = {}) {
  const now = options.now ?? systemClock;
  const cache = options.cache ?? getSharedFilingsCache(source.provider);
  const tickerMap = cachedTickerMap(source, cache.tickerMap);
  const inputSchemas = createFilingsInputSchemas(now);

  async function loadCompany(cik: Cik, windowStart: string): Promise<CompanyCacheEntry> {
    const response = await source.companyFacts(cik);
    if (!response.ok) return response;
    const meta = { provider: response.provider, fetchedAt: response.fetchedAt };
    const normalized = normalizeCompanyFacts(response.data, { windowStart });
    if (normalized.ok) return { ok: true, coverage: "covered", dataset: normalized.dataset, ...meta };
    if (normalized.reason === "UNSUPPORTED_FILER") return { ok: true, coverage: "unsupported", ...meta };
    return { ok: false, error: toolError("UPSTREAM_UNAVAILABLE") };
  }

  async function financials(input: FinancialsInput): Promise<FinancialsResult> {
    const windowStart = historyWindowStart(now());

    const lookup = await lookupCompany(tickerMap, input.ticker);
    if (!lookup.ok) return { ok: false, error: lookup.error };
    const { cik } = lookup.company;

    const entry = await cache.companies.get(`${cik}:${windowStart}`, () => loadCompany(cik, windowStart));
    if (!entry.ok) return { ok: false, error: entry.error };
    if (entry.coverage === "unsupported") return failure("UNSUPPORTED_FILER");
    const { dataset } = entry;

    const selection = selectPeriods(dataset, input);
    if (!selection.ok) return failure("INVALID_INPUT");

    const metrics = [...new Set(input.metrics)];
    const outsideKeys = [...selection.outside]
      .sort((a, b) => a.end.localeCompare(b.end))
      .map((period) => period.periodKey);

    return {
      ok: true,
      data: {
        company: {
          ticker: input.ticker,
          cik,
          name: dataset.entityName,
          companyType: dataset.companyType,
          fiscalYearEnd: dataset.fiscalYearEnd,
        },
        windowStart,
        periods: selection.periods.map((period) => pickMetrics(period, metrics)),
        ...(outsideKeys.length > 0 ? { outsideWindow: { windowStart, periodKeys: outsideKeys } } : {}),
        ...(selection.periods.length === 0 ? { latestPeriodKey: latestPeriodKey(dataset) } : {}),
      },
      provenance: {
        provider: entry.provider,
        endpoint: "companyfacts",
        ticker: input.ticker,
        cik,
        fetchedAt: entry.fetchedAt,
      },
    };
  }

  return {
    getFinancials: tool({
      description: description(historyWindowStart(now())),
      inputSchema: inputSchemas.getFinancials,
      execute: (input) => guard("getFinancials", () => financials(input)),
    }),
  };
}

export type FilingsTools = ReturnType<typeof createFilingsTools>;

// --- Vista del modelo (tarea 5.2) ----------------------------------------------------------

/*
 * Lo que necesita el modelo para responder y citar: valores, unidad, origen,
 * fórmula y, en el crecimiento, el período y el valor de la base. Los facts
 * de la SEC (accn, tag, formulario, fechas) quedan en el resultado completo,
 * del que el servidor arma la fuente de cada dato verificado (Decisión 11).
 * Son el 85 % del peso: 8 trimestres × 8 métricas pasan de unos 136 KB a
 * unos 21 KB.
 */

export type ModelMetricState = Omit<MetricValue, "sources"> | Exclude<MetricState, { status: "value" }>;

export type ModelGrowthState =
  | { status: "value"; value: number; unit: "percent"; previous: { periodKey: string; value: number } }
  | Exclude<GrowthState, { status: "value" }>;

export type ModelMetricGrowth = { yoy: ModelGrowthState; qoq?: ModelGrowthState };

export type ModelPeriod = Omit<FinancialsPeriod, "values" | "growth"> & {
  values: Partial<Record<MetricId, ModelMetricState>>;
  growth: Partial<Record<AmountMetricId, ModelMetricGrowth>>;
};

export type FinancialsModelView =
  | (Omit<Extract<FinancialsResult, { ok: true }>, "data"> & {
      data: Omit<Extract<FinancialsResult, { ok: true }>["data"], "periods"> & { periods: ModelPeriod[] };
    })
  | Extract<FinancialsResult, { ok: false }>;

function metricView(state: MetricState): ModelMetricState {
  if (state.status !== "value") return state;
  return { status: "value", value: state.value, unit: state.unit, origin: state.origin, formula: state.formula };
}

function growthView(state: GrowthState): ModelGrowthState {
  if (state.status !== "value") return state;
  const { previous } = state.operands;
  return {
    status: "value",
    value: state.value,
    unit: state.unit,
    previous: { periodKey: previous.periodKey, value: previous.value },
  };
}

function periodView(period: FinancialsPeriod): ModelPeriod {
  const values: Partial<Record<MetricId, ModelMetricState>> = {};
  for (const metric of metricIdSchema.options) {
    const state = period.values[metric];
    if (state) values[metric] = metricView(state);
  }
  const growth: Partial<Record<AmountMetricId, ModelMetricGrowth>> = {};
  for (const metric of AMOUNT_METRIC_IDS) {
    const state = period.growth[metric];
    if (!state) continue;
    growth[metric] = state.qoq
      ? { yoy: growthView(state.yoy), qoq: growthView(state.qoq) }
      : { yoy: growthView(state.yoy) };
  }
  return { ...period, values, growth };
}

/** El resultado sin los facts de la SEC: lo que se le muestra al modelo. */
export function toModelView(result: FinancialsResult): FinancialsModelView {
  if (!result.ok) return result;
  return { ...result, data: { ...result.data, periods: result.data.periods.map(periodView) } };
}
