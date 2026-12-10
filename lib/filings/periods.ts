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

// --- Calendario fiscal (Decisión 8, punto 4) -----------------------------------

/*
 * Cómo se arma:
 * - Los años fiscales salen de los facts de 12 meses: su `start` y su `end`
 *   son el inicio y el cierre del año. No se usan los `start` de los 6M o 9M
 *   como inicio de año: la SPAC de SOFI tiene un "6M" (175 días) que empieza
 *   el 2020-07-10, y abriría un año falso.
 * - Si entre dos anuales falta uno, el hueco se rellena con un año que termina
 *   el día antes del siguiente. Después del último anual, el año en curso se
 *   estima: 52 semanas si el anterior duró un número exacto de semanas
 *   (calendario 52/53, AMD) o 12 meses si no (SOFI, ELF). Solo si no hay
 *   ningún anual (empresa nueva) se usa el inicio de los acumulados.
 * - El año se nombra por el año en que termina (ELF de abril 2026 a marzo
 *   2027 es FY2027), salvo un cierre entre el 1 y el 7 de enero, propio de
 *   los calendarios de 52/53 semanas, que se nombra por el año anterior.
 * - El trimestre es `round(días desde el inicio del año hasta el fin / 91)`.
 *   Así no depende de que los trimestres terminen a fin de mes (AMD) ni de
 *   que el Q4 tenga 14 semanas (AMD 2022).
 */

export type FiscalPeriod = "Q1" | "Q2" | "Q3" | "Q4" | "FY";

export type PeriodSpan = { start: string; end: string };

export type FiscalYear = {
  fiscalYear: number;
  start: string;
  end: string;
  /** De dónde sale el cierre: un fact anual, el inicio del año siguiente o una estimación. */
  endSource: "annual" | "next-year" | "estimated";
};

export type PeriodSlot = {
  periodKey: string;
  fiscalYear: number;
  fiscalPeriod: FiscalPeriod;
  start: string;
  end: string;
};

/** Períodos (start/end) de los facts de duración; los instantes no cuentan. */
export function spansOf(facts: readonly Fact[]): PeriodSpan[] {
  return facts.flatMap((fact) => (fact.start === null ? [] : [{ start: fact.start, end: fact.end }]));
}

export function fiscalYearName(end: string): number {
  const year = Number(end.slice(0, 4));
  const isEarlyJanuary = end.slice(5, 7) === "01" && Number(end.slice(8, 10)) <= 7;
  return isEarlyJanuary ? year - 1 : year;
}

export function periodKey(fiscalYear: number, fiscalPeriod: FiscalPeriod): string {
  return fiscalPeriod === "FY" ? `FY${fiscalYear}` : `FY${fiscalYear}-${fiscalPeriod}`;
}

function addYears(date: string, years: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year + years, month - 1, day)).toISOString().slice(0, 10);
}

/** Cierre estimado de un año que empieza en `start`, según la duración del anterior. */
function estimateYearEnd(start: string, previousLength: number | null): string {
  if (previousLength !== null && previousLength % 7 === 0) return addDays(start, 52 * 7 - 1);
  return addDays(addYears(start, 1), -1);
}

function uniqueSpans(spans: readonly PeriodSpan[]): PeriodSpan[] {
  const byKey = new Map<string, PeriodSpan>();
  for (const span of spans) byKey.set(`${span.start}/${span.end}`, span);
  return [...byKey.values()].sort((a, b) =>
    a.end === b.end ? a.start.localeCompare(b.start) : a.end.localeCompare(b.end),
  );
}

export function buildFiscalCalendar(spans: readonly PeriodSpan[]): FiscalYear[] {
  const unique = uniqueSpans(spans);
  if (unique.length === 0) return [];
  const lastEnd = unique.reduce((max, span) => (span.end > max ? span.end : max), unique[0].end);

  // Anuales sin solapamientos, del más viejo al más nuevo.
  const annuals: PeriodSpan[] = [];
  for (const span of unique) {
    if (classifyDuration(span.start, span.end) !== "12M") continue;
    const previous = annuals.at(-1);
    if (previous === undefined || span.start > previous.end) annuals.push(span);
  }

  const years: FiscalYear[] = [];
  let previousLength: number | null = null;
  const push = (start: string, end: string, endSource: FiscalYear["endSource"]) => {
    years.push({ fiscalYear: fiscalYearName(end), start, end, endSource });
    previousLength = durationDays(start, end);
  };

  for (const annual of annuals) {
    const previous = years.at(-1);
    let cursor = previous === undefined ? annual.start : addDays(previous.end, 1);
    while (cursor < annual.start) {
      const estimated = estimateYearEnd(cursor, previousLength);
      const dayBefore = addDays(annual.start, -1);
      if (estimated >= dayBefore) {
        push(cursor, dayBefore, "next-year");
      } else {
        push(cursor, estimated, "estimated");
      }
      cursor = addDays(years[years.length - 1].end, 1);
    }
    push(annual.start, annual.end, "annual");
  }

  if (years.length === 0) {
    // Sin anuales: el año empieza donde empiezan los acumulados (6M, 9M).
    const cumulativeStarts = unique
      .filter((span) => {
        const duration = classifyDuration(span.start, span.end);
        return duration === "6M" || duration === "9M";
      })
      .map((span) => span.start)
      .sort();
    if (cumulativeStarts.length === 0) return [];
    const start = cumulativeStarts[0];
    push(start, estimateYearEnd(start, null), "estimated");
  }

  // Años en curso hasta cubrir el último período reportado.
  while (years[years.length - 1].end < lastEnd) {
    const start = addDays(years[years.length - 1].end, 1);
    push(start, estimateYearEnd(start, previousLength), "estimated");
  }

  return years;
}

/** Año fiscal que contiene la fecha, si hay. */
export function findFiscalYear(calendar: readonly FiscalYear[], date: string): FiscalYear | undefined {
  return calendar.find((year) => year.start <= date && date <= year.end);
}

/** Trimestre fiscal (1–4) del período que termina en `end`. */
export function quarterNumber(year: FiscalYear, end: string): 1 | 2 | 3 | 4 {
  const quarter = Math.round(durationDays(year.start, end) / 91);
  if (quarter <= 1) return 1;
  if (quarter === 2) return 2;
  if (quarter === 3) return 3;
  return 4;
}

const QUARTERS = ["Q1", "Q2", "Q3", "Q4"] as const;

function slot(year: FiscalYear, fiscalPeriod: FiscalPeriod, start: string, end: string): PeriodSlot {
  return { periodKey: periodKey(year.fiscalYear, fiscalPeriod), fiscalYear: year.fiscalYear, fiscalPeriod, start, end };
}

/**
 * Períodos de la empresa (trimestres y años), del más viejo al más nuevo.
 * - Un trimestre existe si hay un fact de 3 meses, o si hay dos acumulados
 *   consecutivos del mismo año (6M y 3M, 9M y 6M, 12M y 9M): así aparecen el
 *   Q4 que ningún 10-Q reporta y los trimestres de flujo de caja.
 * - Un año (`FY`) existe solo si hay un fact anual: el año en curso no tiene.
 * - Los períodos que no caen dentro de un año del calendario se descartan.
 */
export function buildPeriodSlots(
  calendar: readonly FiscalYear[],
  spans: readonly PeriodSpan[],
): PeriodSlot[] {
  const slots = new Map<string, PeriodSlot>();
  const cumulativeEnds = new Map<FiscalYear, Map<number, string>>();

  for (const span of uniqueSpans(spans)) {
    const duration = classifyDuration(span.start, span.end);
    if (duration === null) continue;
    const year = findFiscalYear(calendar, span.start);
    if (year === undefined || span.end > year.end) continue;
    const quarter = quarterNumber(year, span.end);

    if (span.start === year.start) {
      const ends = cumulativeEnds.get(year) ?? new Map<number, string>();
      ends.set(quarter, span.end);
      cumulativeEnds.set(year, ends);
    }

    if (duration === "3M") {
      const key = periodKey(year.fiscalYear, QUARTERS[quarter - 1]);
      if (!slots.has(key)) slots.set(key, slot(year, QUARTERS[quarter - 1], span.start, span.end));
    }

    if (duration === "12M" && span.start === year.start && span.end === year.end && year.endSource === "annual") {
      slots.set(periodKey(year.fiscalYear, "FY"), slot(year, "FY", span.start, span.end));
    }
  }

  for (const [year, ends] of cumulativeEnds) {
    for (let quarter = 2; quarter <= 4; quarter++) {
      const end = ends.get(quarter);
      const previousEnd = ends.get(quarter - 1);
      const fiscalPeriod = QUARTERS[quarter - 1];
      if (end === undefined || previousEnd === undefined) continue;
      if (slots.has(periodKey(year.fiscalYear, fiscalPeriod))) continue;
      const start = addDays(previousEnd, 1);
      if (classifyDuration(start, end) !== "3M") continue;
      slots.set(periodKey(year.fiscalYear, fiscalPeriod), slot(year, fiscalPeriod, start, end));
    }
  }

  return [...slots.values()].sort((a, b) => {
    if (a.end !== b.end) return a.end.localeCompare(b.end);
    // El año va después de su Q4, que termina el mismo día.
    return Number(a.fiscalPeriod === "FY") - Number(b.fiscalPeriod === "FY");
  });
}
