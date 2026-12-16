import { randomUUID } from "node:crypto";

/*
 * Runner de evals común a todos los agentes.
 *
 * Cada agente aporta un `EvalSuite`: sus casos y cómo correr uno (con su
 * fuente de fixtures y su fecha de referencia). El runner pone lo demás:
 * - corre los casos de a uno, así el orden de la salida y de las trazas es
 *   estable y no se pisan con el rate limit del gateway;
 * - mide el tiempo, atrapa la falla de una consulta y la cuenta como caso
 *   fallido, sin cortar la corrida;
 * - imprime una tabla por caso, los motivos de cada falla, el total `N/M` y
 *   los tokens del agente.
 */

export type CheckOutcome = {
  passed: boolean;
  failures: string[];
};

/** Lo que un caso necesita para el reporte. */
export type EvalCaseBase = { id: string; question: string };

/** Lo que devuelve correr un caso que llegó a terminar. */
export type CaseRun = {
  outcome: CheckOutcome;
  steps: number;
  inputTokens: number;
  outputTokens: number;
};

export type EvalSuite<CASE extends EvalCaseBase> = {
  /** Nombre del agente, el mismo que se pasa a `npm run eval -- <agente>`. */
  agent: string;
  referenceDate: Date;
  cases: readonly CASE[];
  runCase: (evalCase: CASE, correlationId: string) => Promise<CaseRun>;
};

export type CaseReport = {
  evalCase: EvalCaseBase;
  correlationId: string;
  outcome: CheckOutcome;
  steps: number | null;
  inputTokens: number;
  outputTokens: number;
  seconds: number;
};

export type SuiteReport = {
  agent: string;
  reports: CaseReport[];
  passed: number;
  failed: number;
};

async function runOneCase<CASE extends EvalCaseBase>(
  suite: EvalSuite<CASE>,
  evalCase: CASE,
): Promise<CaseReport> {
  const correlationId = randomUUID();
  const started = performance.now();
  const elapsed = () => (performance.now() - started) / 1000;

  try {
    const run = await suite.runCase(evalCase, correlationId);
    return { evalCase, correlationId, ...run, seconds: elapsed() };
  } catch (error) {
    // Solo el nombre: el detalle ya lo registró el harness con el correlationId.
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

export function printTable(rows: readonly string[][]): void {
  const widths = rows[0].map((_, column) =>
    Math.max(...rows.map((row) => row[column].length)),
  );
  const line = (row: readonly string[]) =>
    `| ${row.map((cell, column) => cell.padEnd(widths[column])).join(" | ")} |`;
  console.log(line(rows[0]));
  console.log(`|${widths.map((width) => "-".repeat(width + 2)).join("|")}|`);
  for (const row of rows.slice(1)) console.log(line(row));
}

export async function runSuite<CASE extends EvalCaseBase>(
  suite: EvalSuite<CASE>,
): Promise<SuiteReport> {
  console.log(`== ${suite.agent} ==`);
  console.log(`Fecha de referencia: ${suite.referenceDate.toISOString()} · fuente: fixtures\n`);

  const reports: CaseReport[] = [];
  for (const evalCase of suite.cases) {
    const report = await runOneCase(suite, evalCase);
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

  const failedReports = reports.filter((report) => !report.outcome.passed);
  if (failedReports.length > 0) {
    console.log("\nFallas:");
    for (const report of failedReports) {
      console.log(`- ${report.evalCase.id} — "${report.evalCase.question}" (correlationId ${report.correlationId})`);
      for (const failure of report.outcome.failures) console.log(`    · ${failure}`);
    }
  }

  const passed = reports.length - failedReports.length;
  const inputTokens = reports.reduce((sum, report) => sum + report.inputTokens, 0);
  const outputTokens = reports.reduce((sum, report) => sum + report.outputTokens, 0);
  console.log(`\nTotal ${suite.agent}: ${passed}/${reports.length}`);
  console.log(`Tokens: ${inputTokens} de entrada, ${outputTokens} de salida (${inputTokens + outputTokens} en total)\n`);

  return { agent: suite.agent, reports, passed, failed: failedReports.length };
}
