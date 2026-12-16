import { installNetworkGuard } from "@/evals/core/network-guard";
import { runSuite, type SuiteReport } from "@/evals/core/runner";
import { filingsEvalSuite } from "@/evals/filings/suite";
import { marketDataEvalSuite } from "@/evals/market-data/suite";
import { forceFlush, setupTracing } from "@/lib/observability/tracing";

/*
 * Evals de los agentes.
 *
 *   npm run eval                  # todos los agentes
 *   npm run eval -- market-data   # un solo agente
 *   npm run eval -- filings
 *
 * - Cada agente aporta su conjunto (`evals/<agente>/suite.ts`) con sus casos,
 *   su fuente de fixtures y su fecha de referencia. El loop, la tabla y los
 *   totales son del runner común (`evals/core/runner.ts`).
 * - Ningún request a las fuentes reales: `fetch` queda envuelto para
 *   rechazar y contar cualquier request a `finnhub.io` o `sec.gov` (y sus
 *   subdominios). Los totales se imprimen al final y, si alguno no es cero,
 *   la corrida falla.
 * - Sale con código 1 si algún caso de cualquier agente falla.
 * - Tracing: si están las variables de Langfuse, las trazas van al entorno
 *   `eval` (no se mezclan con las de desarrollo). `instrumentation.ts` no
 *   corre fuera de Next, así que el setup y el flush se hacen acá; sin el
 *   flush, el script termina antes de exportar.
 */

const SUITES = {
  "market-data": () => runSuite(marketDataEvalSuite),
  filings: () => runSuite(filingsEvalSuite),
} as const;

type AgentName = keyof typeof SUITES;

function isAgentName(name: string): name is AgentName {
  return Object.hasOwn(SUITES, name);
}

async function main(): Promise<void> {
  const requested = process.argv.slice(2);
  const unknown = requested.filter((name) => !isAgentName(name));
  if (unknown.length > 0) {
    console.error(`Agente desconocido: ${unknown.join(", ")}. Disponibles: ${Object.keys(SUITES).join(", ")}`);
    process.exitCode = 1;
    return;
  }
  const agents = (requested.length > 0 ? requested : Object.keys(SUITES)).filter(isAgentName);

  const guard = installNetworkGuard();

  const tracing = setupTracing({ environment: "eval" });
  console.log(
    tracing.enabled
      ? "Tracing: Langfuse, entorno eval"
      : `Tracing: desactivado (${tracing.problems.map((problem) => problem.variable).join(", ")})`,
  );
  console.log();

  const suiteReports: SuiteReport[] = [];
  for (const agent of agents) {
    suiteReports.push(await SUITES[agent]());
  }

  if (suiteReports.length > 1) {
    for (const report of suiteReports) {
      console.log(`Total ${report.agent}: ${report.passed}/${report.reports.length}`);
    }
  }
  for (const [host, count] of guard.counts()) {
    console.log(`Requests a ${host}: ${count}`);
  }

  if (suiteReports.some((report) => report.failed > 0) || guard.total() > 0) {
    process.exitCode = 1;
  }

  await forceFlush();
}

main().catch(async (error: unknown) => {
  console.error("La corrida de evals falló:", error instanceof Error ? error.name : "unknown");
  process.exitCode = 1;
  await forceFlush();
});
