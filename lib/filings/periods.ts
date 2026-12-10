import "server-only";

import type { Fact } from "@/lib/filings/company-facts";

/*
 * Períodos de companyfacts: qué facts se usan, uno por período, y cuánto dura
 * cada uno (Decisión 8 del design, puntos 1 a 3).
 *
 * Diseño:
 * - Solo cuentan los formularios contables: 10-K, 10-Q y sus enmiendas. El
 *   `DEF 14A` trae ganancia neta anual con `fy`/`fp` en `null` y una fecha de
 *   presentación posterior al 10-K: sin el filtro, ganaría la deduplicación.
 * - Un período se identifica por (`start`, `end`), o por `end` en los
 *   instantes. Nunca por `fy`, `fp` ni `frame`, que describen el documento:
 *   el Q2 2025 de AMD viene con `fy=2025` en su 10-Q y con `fy=2026` como
 *   comparativo del 10-Q siguiente.
 * - De las copias de un mismo período gana la presentada más recientemente,
 *   así quedan las reexpresiones. Si empatan en fecha gana la enmienda (`/A`);
 *   si siguen empatadas, el `accn` mayor, para que el resultado no dependa
 *   del orden del JSON.
 */

const FILING_FORMS: ReadonlySet<string> = new Set(["10-K", "10-Q", "10-K/A", "10-Q/A"]);

export function isFilingForm(form: string): boolean {
  return FILING_FORMS.has(form);
}

function periodIdentity(fact: Fact): string {
  return `${fact.start ?? ""}/${fact.end}`;
}

function isAmendment(fact: Fact): boolean {
  return fact.form.endsWith("/A");
}

/** `true` si `candidate` debe reemplazar a `current` como copia del período. */
function supersedes(candidate: Fact, current: Fact): boolean {
  if (candidate.filed !== current.filed) return candidate.filed > current.filed;
  if (isAmendment(candidate) !== isAmendment(current)) return isAmendment(candidate);
  return candidate.accn > current.accn;
}

/** Un fact por período: el presentado más recientemente. */
export function dedupeFacts(facts: readonly Fact[]): Fact[] {
  const byPeriod = new Map<string, Fact>();
  for (const fact of facts) {
    const key = periodIdentity(fact);
    const current = byPeriod.get(key);
    if (current === undefined || supersedes(fact, current)) byPeriod.set(key, fact);
  }
  return [...byPeriod.values()];
}

/** Filtro de formularios + deduplicación: los facts que usa la normalización. */
export function selectFilingFacts(facts: readonly Fact[]): Fact[] {
  return dedupeFacts(facts.filter((fact) => isFilingForm(fact.form)));
}

// --- Duraciones --------------------------------------------------------------

const DAY_MS = 86_400_000;

/** Fecha `YYYY-MM-DD` → días desde la época, en UTC. */
export function isoDateToDay(date: string): number {
  return Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
}

/** Día desde la época → fecha `YYYY-MM-DD`. */
export function dayToIsoDate(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return dayToIsoDate(isoDateToDay(date) + days);
}

/** Días de un período, contando los dos extremos. */
export function durationDays(start: string, end: string): number {
  return isoDateToDay(end) - isoDateToDay(start) + 1;
}

export type DurationClass = "3M" | "6M" | "9M" | "12M";

/*
 * Rangos en días. Cubren trimestres de 13 o 14 semanas (91 y 98 días, AMD
 * 2022) y de 90 a 92 días calendario, y años de 52/53 semanas (364 y 371) o
 * de 365/366 días. Lo que cae afuera (los 83 días de la SPAC de SOFI) no es
 * ningún período contable.
 */
const DURATION_RANGES: ReadonlyArray<readonly [DurationClass, number, number]> = [
  ["3M", 84, 105],
  ["6M", 175, 190],
  ["9M", 266, 282],
  ["12M", 350, 380],
];

export function classifyDuration(start: string, end: string): DurationClass | null {
  const days = durationDays(start, end);
  for (const [duration, min, max] of DURATION_RANGES) {
    if (days >= min && days <= max) return duration;
  }
  return null;
}
