import { z } from "zod";

import type { CheckOutcome } from "@/evals/core/runner";
import type { AgentToolCallRecord } from "@/lib/agents/core/run";
import { UNVERIFIED_REASON } from "@/lib/agents/core/verify";
import type { MarketDataRunResult } from "@/lib/agents/market-data/run";
import type {
  EvalCase,
  ExpectedNumber,
  ExpectedToolCall,
} from "@/evals/market-data/cases";

/*
 * Checks deterministas de las evals (Decisión 10 del design).
 *
 * `checkCase` es una función pura: recibe el caso y el resultado de la
 * consulta (respuesta verificada, llamadas y resultados de herramientas) y
 * devuelve el veredicto con un motivo legible por cada falla. No mira el
 * texto de `summary` ni consulta a otro modelo, así que la misma respuesta da
 * siempre el mismo veredicto.
 *
 * Checks, en orden:
 * 1. Herramientas: cada `toolsCalled` esperado tiene al menos una llamada con
 *    una de sus herramientas y ese ticker.
 * 2. Números: cada número esperado está en `dataPoints` con el mismo ticker y
 *    unidad, dentro de la tolerancia y con fuente `fixture`.
 * 3. No disponibles: cada ticker esperado aparece en `unavailable` con un
 *    motivo del modelo (no el "no verificado" del servidor).
 * 4. Errores de herramienta: cada error esperado lo devolvió alguna llamada.
 * 5. `isPartial` coincide.
 * 6. Sin datos no verificados: ningún `unavailable` dice "no verificado"
 *    (el modelo citó una llamada que no existe, falló o es de otro ticker).
 * 7. Sin números inventados: cada valor de `dataPoints` está en el resultado
 *    de la llamada que cita (o es la variación entre dos cierres de ese
 *    resultado, que el prompt permite calcular), o es un número esperado.
 *    `verify-sources` solo comprueba que la cita exista; este check comprueba
 *    que el número salga de ahí.
 */

export type EvalRun = Pick<MarketDataRunResult, "answer" | "toolCalls" | "toolResults">;

export type { CheckOutcome };

/** Tolerancia para reconocer un valor de la respuesta en el resultado citado. */
export const GROUNDING_TOLERANCE = 0.01;

const tickerInputSchema = z.looseObject({ ticker: z.string() });
const rangeInputSchema = z.looseObject({ from: z.string(), to: z.string() });
const failedResultSchema = z.object({
  ok: z.literal(false),
  error: z.object({ code: z.string() }),
});
const successfulResultSchema = z.object({ ok: z.literal(true), data: z.unknown() });
const candlesDataSchema = z.looseObject({
  candles: z.array(z.looseObject({ close: z.number() })),
});

function tickerOf(call: AgentToolCallRecord): string | null {
  const parsed = tickerInputSchema.safeParse(call.input);
  return parsed.success ? parsed.data.ticker : null;
}

function describeCall(call: AgentToolCallRecord): string {
  const range = rangeInputSchema.safeParse(call.input);
  const args = [tickerOf(call) ?? "?"];
  if (range.success) args.push(range.data.from, range.data.to);
  return `${call.toolName}(${args.join(", ")})`;
}

function describeCalls(calls: readonly AgentToolCallRecord[]): string {
  return calls.length === 0 ? "ninguna" : calls.map(describeCall).join(", ");
}

function matchesCall(expected: ExpectedToolCall, call: AgentToolCallRecord): boolean {
  return (
    expected.tools.some((tool) => tool === call.toolName) &&
    tickerOf(call) === expected.ticker
  );
}

function describeExpectedCall(expected: ExpectedToolCall): string {
  return `${expected.tools.join(" o ")}(${expected.ticker})`;
}

function within(value: number, expected: number, tolerance: number): boolean {
  return Math.abs(value - expected) <= tolerance + Number.EPSILON;
}

/** Todos los números de un valor, recorriendo arrays y objetos. */
function collectNumbers(value: unknown, into: number[] = []): number[] {
  if (typeof value === "number") {
    into.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectNumbers(item, into);
  } else if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) collectNumbers(item, into);
  }
  return into;
}

/** Variaciones (absoluta y porcentual) entre dos cierres del mismo resultado. */
function closeChanges(data: unknown): number[] {
  const parsed = candlesDataSchema.safeParse(data);
  if (!parsed.success) return [];
  const closes = parsed.data.candles.map((candle) => candle.close);
  const changes: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    for (let j = i + 1; j < closes.length; j++) {
      changes.push(closes[j] - closes[i], ((closes[j] - closes[i]) / closes[i]) * 100);
    }
  }
  return changes;
}

function formatNumber(expected: ExpectedNumber): string {
  return `${expected.label} = ${expected.value} ±${expected.tolerance} ${expected.unit}`;
}

export function checkCase(evalCase: EvalCase, run: EvalRun): CheckOutcome {
  const failures: string[] = [];
  const { answer, toolCalls, toolResults } = run;
  const expect = evalCase.expect;

  // 1. Herramientas llamadas.
  for (const expected of expect.toolsCalled) {
    if (!toolCalls.some((call) => matchesCall(expected, call))) {
      failures.push(
        `faltó llamar a ${describeExpectedCall(expected)}; llamadas: ${describeCalls(toolCalls)}`,
      );
    }
  }

  // 2. Números esperados.
  for (const expected of expect.numbers) {
    const found = answer.dataPoints.some(
      (point) =>
        point.ticker === expected.ticker &&
        point.unit === expected.unit &&
        point.source.provider === "fixture" &&
        within(point.value, expected.value, expected.tolerance),
    );
    if (!found) {
      const sameTicker = answer.dataPoints
        .filter((point) => point.ticker === expected.ticker)
        .map((point) => `${point.value} ${point.unit}`);
      failures.push(
        `falta ${formatNumber(expected)}; valores de ${expected.ticker} en la respuesta: ${
          sameTicker.length === 0 ? "ninguno" : sameTicker.join(", ")
        }`,
      );
    }
  }

  // 3. Datos no disponibles esperados.
  for (const expected of expect.unavailable) {
    const found = answer.unavailable.some(
      (item) => item.ticker === expected.ticker && item.reason !== UNVERIFIED_REASON,
    );
    if (!found) {
      failures.push(`falta un dato no disponible de ${expected.ticker} en \`unavailable\``);
    }
  }

  // 4. Errores de herramienta esperados.
  for (const expected of expect.toolErrors ?? []) {
    const found = toolCalls.some((call) => {
      if (!matchesCall(expected, call)) return false;
      const result = toolResults.find((item) => item.toolCallId === call.toolCallId);
      const failed = failedResultSchema.safeParse(result?.output);
      return failed.success && failed.data.error.code === expected.code;
    });
    if (!found) {
      failures.push(
        `ninguna llamada a ${describeExpectedCall(expected)} devolvió ${expected.code}`,
      );
    }
  }

  // 5. Respuesta parcial.
  if (answer.isPartial !== expect.isPartial) {
    failures.push(`isPartial es ${answer.isPartial}, se esperaba ${expect.isPartial}`);
  }

  // 6. Datos que el servidor no pudo verificar.
  for (const item of answer.unavailable) {
    if (item.reason === UNVERIFIED_REASON) {
      failures.push(
        `dato no verificado (cita una llamada inexistente, fallida o de otro ticker): "${item.label}" (${item.ticker ?? "sin ticker"})`,
      );
    }
  }

  // 7. Números que no salen del resultado citado.
  for (const point of answer.dataPoints) {
    const result = toolResults.find((item) => item.toolCallId === point.toolCallId);
    const success = successfulResultSchema.safeParse(result?.output);
    const candidates = success.success
      ? [...collectNumbers(success.data.data), ...closeChanges(success.data.data)]
      : [];
    const grounded =
      candidates.some((value) => within(point.value, value, GROUNDING_TOLERANCE)) ||
      expect.numbers.some(
        (expected) =>
          expected.ticker === point.ticker &&
          within(point.value, expected.value, expected.tolerance),
      );
    if (!grounded) {
      failures.push(
        `número que no está en el resultado citado: "${point.label}" = ${point.value} (${point.ticker}, ${result?.toolName ?? "llamada desconocida"})`,
      );
    }
  }

  return { passed: failures.length === 0, failures };
}
