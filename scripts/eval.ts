import { randomUUID } from "node:crypto";

import { EVAL_CASES, EVAL_REFERENCE_DATE, type EvalCase } from "@/evals/cases";
import { checkCase, type CheckOutcome } from "@/evals/checks";
import { runMarketDataAgent } from "@/lib/agents/market-data/run";
import { createFixtureSource } from "@/lib/market-data/source/fixtures";
import { forceFlush, setupTracing } from "@/lib/observability/tracing";

/*
 * Evals del agente de market data (Decisión 10 del design).
 *
 *   npm run eval
 *
 * - Corre cada caso de `evals/cases.ts` con el modelo real (consume créditos
 *   del gateway), la fuente de fixtures inyectada y la fecha de referencia
 *   fija de los fixtures. Espera `completion` sin leer el stream: es el mismo
 *   camino de código que usa el endpoint.
 * - Los casos corren de a uno: el orden de la salida y de las trazas es
 *   estable, y no se pisan con el rate limit del gateway.
 * - Ningún request a Finnhub: la fuente es de fixtures y, además, `fetch`
 *   queda envuelto para rechazar y contar cualquier request a `finnhub.io`.
 *   El total se imprime al final y, si no es cero, la corrida falla.
 * - Imprime una tabla por caso, los motivos de cada falla, el total `N/10` y
 *   los tokens. Sale con código 1 si algún caso falla.
 * - Tracing: si están las variables de Langfuse, las trazas van al entorno
 *   `eval` (no se mezclan con las de desarrollo). `instrumentation.ts` no
 *   corre fuera de Next, así que el setup y el flush se hacen acá; sin el
 *   flush, el script termina antes de exportar.
 */

const FINNHUB_HOST = "finnhub.io";

function installFinnhubGuard(): { count: () => number } {
  let blocked = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const host = URL.canParse(url) ? new URL(url).hostname : "";
    if (host === FINNHUB_HOST || host.endsWith(`.${FINNHUB_HOST}`)) {
      blocked += 1;
      return Promise.reject(new Error("Requests to Finnhub are not allowed during evals"));
    }
    return originalFetch(input, init);
  };
  return { count: () => blocked };
}

type CaseReport = {
  evalCase: EvalCase;
  correlationId: string;
  outcome: CheckOutcome;
  steps: number | null;
  inputTokens: number;
  outputTokens: number;
  seconds: number;
};

async function runCase(evalCase: EvalCase): Promise<CaseReport> {
  const correlationId = randomUUID();
  const started = performance.now();
  const elapsed = () => (performance.now() - started) / 1000;

  try {
    const { completion } = await runMarketDataAgent({
      question: evalCase.question,
      correlationId,
      source: createFixtureSource(),
      referenceDate: EVAL_REFERENCE_DATE,
    });
    const result = await completion;
    return {
      evalCase,
      correlationId,
      outcome: checkCase(evalCase, result),
      steps: result.stepCount,
      inputTokens: result.usage.inputTokens ?? 0,
      outputTokens: result.usage.outputTokens ?? 0,
      seconds: elapsed(),
    };
  } catch (error) {
    // Solo el nombre: el detalle ya lo registró `run.ts` con el correlationId.
    const name = error instanceof Error ? error.name : "unknown";
    return {
      evalCase,
      correlationId,
      outcome: { passed: false, failures: [`la consulta falló (${name}); ver el log con el correlationId`] },
      steps: null,
      inputTokens: 0,
      outputTokens: 0,
      seconds: elapsed(),
    };
  }
}

function printTable(rows: readonly string[][]): void {
  const widths = rows[0].map((_, column) =>
    Math.max(...rows.map((row) => row[column].length)),
  );
  const line = (row: readonly string[]) =>
    `| ${row.map((cell, column) => cell.padEnd(widths[column])).join(" | ")} |`;
  console.log(line(rows[0]));
  console.log(`|${widths.map((width) => "-".repeat(width + 2)).join("|")}|`);
  for (const row of rows.slice(1)) console.log(line(row));
}

async function main(): Promise<void> {
  const finnhubGuard = installFinnhubGuard();

  const tracing = setupTracing({ environment: "eval" });
  console.log(
    tracing.enabled
      ? "Tracing: Langfuse, entorno eval"
      : `Tracing: desactivado (${tracing.problems.map((problem) => problem.variable).join(", ")})`,
  );
  console.log(`Fecha de referencia: ${EVAL_REFERENCE_DATE.toISOString()} · fuente: fixtures\n`);

  const reports: CaseReport[] = [];
  for (const evalCase of EVAL_CASES) {
    const report = await runCase(evalCase);
    reports.push(report);
    console.log(`${report.outcome.passed ? "✓" : "✗"} ${evalCase.id} (${report.seconds.toFixed(1)} s)`);
  }

  console.log();
  printTable([
    ["Caso", "Resultado", "Pasos", "Tokens entrada", "Tokens salida", "Tiempo"],
    ...reports.map((report) => [
      report.evalCase.id,
      report.outcome.passed ? "pasa" : "FALLA",
      report.steps === null ? "-" : String(report.steps),
      String(report.inputTokens),
      String(report.outputTokens),
      `${report.seconds.toFixed(1)} s`,
    ]),
  ]);

  const failed = reports.filter((report) => !report.outcome.passed);
  if (failed.length > 0) {
    console.log("\nFallas:");
    for (const report of failed) {
      console.log(`- ${report.evalCase.id} — "${report.evalCase.question}" (correlationId ${report.correlationId})`);
      for (const failure of report.outcome.failures) console.log(`    · ${failure}`);
    }
  }

  const passed = reports.length - failed.length;
  const inputTokens = reports.reduce((sum, report) => sum + report.inputTokens, 0);
  const outputTokens = reports.reduce((sum, report) => sum + report.outputTokens, 0);
  const blocked = finnhubGuard.count();
  console.log(`\nTotal: ${passed}/${reports.length}`);
  console.log(`Tokens: ${inputTokens} de entrada, ${outputTokens} de salida (${inputTokens + outputTokens} en total)`);
  console.log(`Requests a ${FINNHUB_HOST}: ${blocked}`);

  if (failed.length > 0 || blocked > 0) {
    process.exitCode = 1;
  }

  await forceFlush();
}

main().catch(async (error: unknown) => {
  console.error("La corrida de evals falló:", error instanceof Error ? error.name : "unknown");
  process.exitCode = 1;
  await forceFlush();
});
