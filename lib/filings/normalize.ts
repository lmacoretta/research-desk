import "server-only";

import { parseCompanyFacts } from "@/lib/filings/company-facts";
import { buildCompanyContext, resolveAllPeriods, type PeriodValues } from "@/lib/filings/derive";
import { computeGrowth } from "@/lib/filings/growth";
import { addDays, durationDays, type FiscalYear, type PeriodSlot } from "@/lib/filings/periods";
import {
  type CompanyType,
  type FinancialDataset,
  type PeriodInfo,
} from "@/lib/filings/schemas";
import { classifyCompany, hasAnyFact, TEMPLATE_OVERRIDES } from "@/lib/filings/templates";

/*
 * companyfacts crudo → dataset normalizado de una empresa: todo lo de esta
 * sección junto (Decisiones 7, 8 y 9 del design).
 *
 *   JSON de la SEC
 *     → cabecera validada (company-facts)
 *     → plantilla por tipo de empresa (templates)
 *     → facts de 10-K/10-Q, uno por período (periods)
 *     → calendario fiscal y períodos (periods)
 *     → 15 métricas por período, reportadas o derivadas (derive)
 *     → crecimiento de las métricas de monto (growth)
 *     → ventana: solo períodos que terminan desde `windowStart`
 *
 * - Se normaliza **todo** el historial del JSON, porque las derivaciones y las
 *   bases de crecimiento pueden usar períodos anteriores a la ventana (el 9M de
 *   ELF de diciembre de 2021 para su Q4 FY2022, el Q1 2021 de AMD como base
 *   interanual del Q1 2022). Recién al final se recorta.
 * - Los períodos anteriores a la ventana quedan solo con su identificación, en
 *   `periodsBeforeWindow`, para que la herramienta pueda decir "fuera del
 *   historial" en vez de "faltan datos".
 * - Función pura y sin red: la misma para la fuente en vivo y los fixtures.
 *   Tampoco lee el reloj: el inicio de la ventana (`historyWindowStart`) lo
 *   calcula quien llama con el reloj inyectado (Decisión 17.b).
 * - Resultado tipado, nunca `null` (Decisión 17.c):
 *   - `INVALID_BODY`: el cuerpo no tiene la forma de companyfacts o una
 *     etiqueta usada está mal formada. La herramienta lo informa como fuente
 *     no disponible.
 *   - `UNSUPPORTED_FILER`: ninguna etiqueta de la plantilla tiene un fact de
 *     10-K/10-Q. Es un emisor que esta fuente no cubre (NU presenta 20-F en
 *     IFRS), no una falla de la SEC, y la herramienta lo dice así.
 */

export type NormalizeFailure = "INVALID_BODY" | "UNSUPPORTED_FILER";

export type NormalizeResult =
  | { ok: true; dataset: FinancialDataset }
  | { ok: false; reason: NormalizeFailure };

export type NormalizeOptions = {
  /** Inicio de la ventana de historial, `YYYY-01-01` (`historyWindowStart`). */
  windowStart: string;
  /** Excepciones de clasificación por CIK (por defecto, la tabla del código). */
  overrides?: ReadonlyMap<number, CompanyType>;
};

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;
const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const;

/**
 * Cierre fiscal en texto, a partir del último año completo: `"MM-DD"` para un
 * año de fecha fija, o la regla de un calendario de 52/53 semanas.
 */
export function describeFiscalYearEnd(calendar: readonly FiscalYear[]): string | null {
  const last = [...calendar].reverse().find((year) => year.endSource === "annual");
  if (last === undefined) return null;
  if (durationDays(last.start, last.end) % 7 !== 0) return last.end.slice(5);

  const end = new Date(`${last.end}T00:00:00Z`);
  const weekday = WEEKDAYS[end.getUTCDay()];
  const isLastOfMonth = addDays(last.end, 7).slice(5, 7) !== last.end.slice(5, 7);
  if (isLastOfMonth) return `52/53 semanas, último ${weekday} de ${MONTHS[end.getUTCMonth()]}`;
  // Cierres a principios de mes (ej. 2 de enero): el más cercano al fin del mes anterior.
  const referenceMonth = end.getUTCDate() <= 15 ? (end.getUTCMonth() + 11) % 12 : end.getUTCMonth();
  return `52/53 semanas, ${weekday} más cercano al fin de ${MONTHS[referenceMonth]}`;
}

function periodInfo(slot: PeriodSlot): PeriodInfo {
  return {
    periodKey: slot.periodKey,
    fiscalYear: slot.fiscalYear,
    fiscalPeriod: slot.fiscalPeriod,
    start: slot.start,
    end: slot.end,
  };
}

export function normalizeCompanyFacts(body: unknown, options: NormalizeOptions): NormalizeResult {
  const { windowStart } = options;
  const facts = parseCompanyFacts(body);
  if (facts === null) return { ok: false, reason: "INVALID_BODY" };

  const template = classifyCompany(facts, windowStart, options.overrides ?? TEMPLATE_OVERRIDES);
  const context = buildCompanyContext(facts, template);
  if (context === null) return { ok: false, reason: "INVALID_BODY" };
  if (!hasAnyFact(context.index)) return { ok: false, reason: "UNSUPPORTED_FILER" };

  const all = resolveAllPeriods(context);
  const byKey = new Map<string, PeriodValues>(all.map((period) => [period.slot.periodKey, period]));

  // `all` va del más viejo al más nuevo; el dataset, al revés.
  const newestFirst = [...all].reverse();
  const inWindow = newestFirst.filter((period) => period.slot.end >= windowStart);
  const beforeWindow = newestFirst.filter((period) => period.slot.end < windowStart);

  const dataset: FinancialDataset = {
    cik: facts.cik,
    entityName: facts.entityName,
    companyType: template.companyType,
    fiscalYearEnd: describeFiscalYearEnd(context.calendar),
    windowStart,
    periods: inWindow.map((period) => ({
      ...periodInfo(period.slot),
      values: period.values,
      growth: computeGrowth(period, byKey),
    })),
    periodsBeforeWindow: beforeWindow.map((period) => periodInfo(period.slot)),
  };
  return { ok: true, dataset };
}
