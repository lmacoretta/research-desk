import { z } from "zod";

import type {
  ExpectedNumber,
  ExpectedUnavailable,
  FilingsEvalCase,
  ForbiddenDataPoint,
} from "@/evals/filings/cases";
import { checkSummaryBacking, checkSummaryFormat } from "@/evals/filings/summary-checks";
import type { CheckOutcome } from "@/evals/core/runner";
import type { AgentToolCallRecord, AgentToolResultRecord } from "@/lib/agents/core/run";
import { UNVERIFIED_REASON } from "@/lib/agents/core/verify";
import type { VerifiedDataPoint } from "@/lib/agents/filings/output-schema";
import type { FilingsRunResult } from "@/lib/agents/filings/run";
import { financialsResultSchema, type FinancialsData } from "@/lib/filings/schemas";

/*
 * Checks deterministas de las evals de Filings (Decisión 13 del design).
 *
 * `checkCase` es una función pura: recibe el caso y el resultado de la
 * consulta (respuesta verificada, llamadas y resultados de herramientas) y
 * devuelve el veredicto con un motivo legible por cada falla. La misma
 * respuesta da siempre el mismo veredicto.
 *
 * Checks, en orden:
 * 1. Herramientas: hubo una llamada a `getFinancials` con cada ticker esperado.
 * 2. Números: cada número esperado está en `dataPoints` con su ticker,
 *    `metric`, `periodKey` y `measure`, dentro de la tolerancia y con fuente
 *    `fixture`. Si esa celda aparece con otro valor, falla con su propio motivo.
 * 3. Origen y fórmula: los del número esperado (la fórmula, si el caso la pide).
 * 4. No disponibles: cada ítem esperado está en `unavailable` con su ticker,
 *    una etiqueta que lo nombra y un motivo que no es "no verificado". Vale el
 *    motivo del modelo o el del servidor (cuando el modelo citó una celda sin
 *    valor y el servidor la movió).
 * 5. Errores de herramienta: alguna llamada con ese ticker devolvió el código.
 * 6. Prohibidos: datos de una celda o métrica que no puede estar, valores de
 *    un señuelo, o cualquier dato si el caso no admite ninguno.
 * 7. Sin datos no verificados.
 * 8. Cada valor de `dataPoints` es igual a su celda en un resultado de la
 *    herramienta del mismo ticker. Repite la verificación del servidor por un
 *    camino independiente: si algún día la verificación deja pasar un número,
 *    la eval lo ve.
 * 9. Formato de los montos en `summary` (summary-checks.ts).
 * 10. Números del `summary` respaldados por datos verificados (ídem).
 */

export type FilingsEvalRun = Pick<FilingsRunResult, "answer" | "toolCalls" | "toolResults">;

const tickerInputSchema = z.looseObject({ ticker: z.string() });

function tickerOf(call: AgentToolCallRecord): string | null {
  const parsed = tickerInputSchema.safeParse(call.input);
  return parsed.success ? parsed.data.ticker : null;
}

function describeCalls(calls: readonly AgentToolCallRecord[]): string {
  return calls.length === 0 ? "ninguna" : calls.map((call) => `${call.toolName}(${tickerOf(call) ?? "?"})`).join(", ");
}

function within(value: number, expected: number, tolerance: number): boolean {
  return Math.abs(value - expected) <= tolerance + Number.EPSILON;
}

function cellOf(point: Pick<VerifiedDataPoint, "metric" | "measure" | "period">): string {
  return `${point.metric} ${point.period.periodKey} ${point.measure}`;
}

function describePoint(point: VerifiedDataPoint): string {
  return `${point.ticker} ${cellOf(point)} = ${point.value}`;
}

function sameCell(point: VerifiedDataPoint, expected: ExpectedNumber): boolean {
  return (
    point.ticker === expected.ticker &&
    point.metric === expected.metric &&
    point.period.periodKey === expected.periodKey &&
    point.measure === expected.measure
  );
}

function matchesForbidden(point: VerifiedDataPoint, forbidden: ForbiddenDataPoint): boolean {
  return (
    point.ticker === forbidden.ticker &&
    point.metric === forbidden.metric &&
    (forbidden.periodKey === undefined || point.period.periodKey === forbidden.periodKey) &&
    (forbidden.measure === undefined || point.measure === forbidden.measure)
  );
}

function matchesUnavailable(
  item: FilingsEvalRun["answer"]["unavailable"][number],
  expected: ExpectedUnavailable,
): boolean {
  return item.ticker === expected.ticker && item.reason !== UNVERIFIED_REASON && expected.label.test(item.label);
}

/** Los resultados `ok: true` de `getFinancials`, validados: el output de una herramienta es dato no confiable. */
function successfulData(toolResults: readonly AgentToolResultRecord[]): FinancialsData[] {
  const data: FinancialsData[] = [];
  for (const result of toolResults) {
    const parsed = financialsResultSchema.safeParse(result.output);
    if (parsed.success && parsed.data.ok) data.push(parsed.data.data);
  }
  return data;
}

/** El valor de la celda del dato en un resultado, o `null` si ahí no tiene valor. */
function cellValue(data: FinancialsData, point: VerifiedDataPoint): number | null {
  const period = data.periods.find((item) => item.periodKey === point.period.periodKey);
  if (!period) return null;
  if (point.measure === "value") {
    const state = period.values[point.metric];
    return state?.status === "value" ? state.value : null;
  }
  const growth = Object.entries(period.growth).find(([metric]) => metric === point.metric)?.[1];
  const state = growth?.[point.measure];
  return state?.status === "value" ? state.value : null;
}

export function checkCase(evalCase: FilingsEvalCase, run: FilingsEvalRun): CheckOutcome {
  const failures: string[] = [];
  const { answer, toolCalls, toolResults } = run;
  const { expect } = evalCase;
  const financialsCalls = toolCalls.filter((call) => call.toolName === "getFinancials");

  // 1. Herramientas llamadas.
  for (const ticker of expect.toolsCalled) {
    if (!financialsCalls.some((call) => tickerOf(call) === ticker)) {
      failures.push(`faltó llamar a getFinancials(${ticker}); llamadas: ${describeCalls(toolCalls)}`);
    }
  }

  // 2 y 3. Números esperados, con su origen y su fórmula.
  for (const expected of expect.numbers) {
    const cell = `${expected.ticker} ${expected.metric} ${expected.periodKey} ${expected.measure}`;
    const inCell = answer.dataPoints.filter((point) => sameCell(point, expected));
    const matching = inCell.filter((point) => within(point.value, expected.value, expected.tolerance));

    for (const point of inCell) {
      if (!within(point.value, expected.value, expected.tolerance)) {
        failures.push(`${cell} trae ${point.value}, se esperaba ${expected.value} ±${expected.tolerance}`);
      }
    }
    if (matching.length === 0) {
      if (inCell.length === 0) {
        const sameTicker = answer.dataPoints.filter((point) => point.ticker === expected.ticker);
        failures.push(
          `falta ${cell} = ${expected.value}; datos de ${expected.ticker} en la respuesta: ${
            sameTicker.length === 0 ? "ninguno" : sameTicker.map(describePoint).join(", ")
          }`,
        );
      }
      continue;
    }

    for (const point of matching) {
      if (point.source.provider !== "fixture") {
        failures.push(`${cell} tiene fuente ${point.source.provider}, se esperaba fixture`);
      }
      if (point.origin !== expected.origin) {
        failures.push(`${cell} tiene origen ${point.origin}, se esperaba ${expected.origin}`);
      }
      if (expected.formula !== undefined && point.source.formula !== expected.formula) {
        failures.push(`${cell} tiene fórmula ${point.source.formula ?? "ninguna"}, se esperaba ${expected.formula}`);
      }
    }
  }

  // 4. Datos no disponibles esperados.
  for (const expected of expect.unavailable) {
    if (!answer.unavailable.some((item) => matchesUnavailable(item, expected))) {
      const listed = answer.unavailable.map((item) => `"${item.label}" (${item.ticker ?? "sin ticker"})`);
      failures.push(
        `falta en \`unavailable\` ${expected.description} de ${expected.ticker}; ítems: ${
          listed.length === 0 ? "ninguno" : listed.join(", ")
        }`,
      );
    }
  }

  // 5. Errores de herramienta esperados.
  for (const expected of expect.toolErrors) {
    const found = financialsCalls.some((call) => {
      if (tickerOf(call) !== expected.ticker) return false;
      const result = toolResults.find((item) => item.toolCallId === call.toolCallId);
      const parsed = financialsResultSchema.safeParse(result?.output);
      return parsed.success && !parsed.data.ok && parsed.data.error.code === expected.code;
    });
    if (!found) failures.push(`ninguna llamada a getFinancials(${expected.ticker}) devolvió ${expected.code}`);
  }

  // 6. Prohibidos.
  if (expect.forbidden.noDataPoints && answer.dataPoints.length > 0) {
    failures.push(`el caso no admite datos y la respuesta trae: ${answer.dataPoints.map(describePoint).join(", ")}`);
  }
  for (const forbidden of expect.forbidden.dataPoints) {
    for (const point of answer.dataPoints.filter((item) => matchesForbidden(item, forbidden))) {
      failures.push(`dato prohibido ${describePoint(point)}: ${forbidden.why}`);
    }
  }
  for (const forbidden of expect.forbidden.values) {
    for (const point of answer.dataPoints) {
      if (point.ticker === forbidden.ticker && within(point.value, forbidden.value, 0.5)) {
        failures.push(`valor prohibido ${describePoint(point)}: ${forbidden.why}`);
      }
    }
  }

  // 7. Datos que el servidor no pudo verificar.
  for (const item of answer.unavailable) {
    if (item.reason === UNVERIFIED_REASON) {
      failures.push(`dato no verificado: "${item.label}" (${item.ticker ?? "sin ticker"})`);
    }
  }

  // 8. Cada valor es igual a su celda en un resultado de la herramienta.
  const results = successfulData(toolResults);
  for (const point of answer.dataPoints) {
    const values = results
      .filter((data) => data.company.ticker === point.ticker)
      .map((data) => cellValue(data, point))
      .filter((value) => value !== null);
    if (!values.some((value) => value === point.value)) {
      failures.push(
        `${describePoint(point)} no coincide con su celda en los resultados de ${point.ticker}: ${
          values.length === 0 ? "la celda no tiene valor" : values.join(", ")
        }`,
      );
    }
  }

  // 9 y 10. El texto del resumen.
  failures.push(...checkSummaryFormat(answer.summary), ...checkSummaryBacking(answer.summary, answer.dataPoints));

  return { passed: failures.length === 0, failures };
}
