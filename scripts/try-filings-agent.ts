import { randomUUID } from "node:crypto";

import { MAX_STEPS } from "@/lib/agents/filings/config";
import { filingsAnswerSchema, type FilingsAnswer } from "@/lib/agents/filings/output-schema";
import { runFilingsAgent } from "@/lib/agents/filings/run";
import { getFilingsSourceKind } from "@/lib/env";
import { financialsResultSchema } from "@/lib/filings/schemas";
import { getFilingsSource, type FilingsSource } from "@/lib/filings/source";

/*
 * Prueba manual del agente de Filings con el modelo real (consume créditos
 * del gateway).
 *
 *   npx tsx --conditions=react-server --env-file=.env.local \
 *     scripts/try-filings-agent.ts "pregunta" ["otra pregunta" ...]
 *
 * - La fuente sale de `FILINGS_SOURCE`, igual que en el endpoint. Con
 *   `fixtures`, la fecha de referencia es la de los fixtures (2026-12-09)
 *   para que "el último trimestre" tenga datos; con `live`, es hoy. Una
 *   variable del shell gana sobre `.env.local`
 *   (`FILINGS_SOURCE=live npx tsx ...` en bash).
 * - Varias preguntas corren en el mismo proceso, en orden. Comparten la caché
 *   del proceso, como dos consultas al endpoint en `next dev`.
 * - Imprime cada paso del loop a medida que llega por el stream (qué pidió el
 *   modelo y qué recibió, sin los facts), la respuesta verificada y, por
 *   pregunta, cuántos pedidos llegaron a la fuente. Los pedidos se cuentan
 *   por debajo de la caché: en la segunda pregunta por la misma empresa, el
 *   contador de companyfacts tiene que quedar en 0.
 * - No imprime variables de entorno: `SEC_USER_AGENT` va solo en el header
 *   del pedido a la SEC.
 */

const FIXTURE_REFERENCE_DATE = new Date("2026-12-09T15:00:00.000Z");
const DEFAULT_QUESTION = "¿Cuánto facturó AMD el último trimestre?";

type RequestCounts = { tickerMap: number; companyFacts: number };

/** La fuente, contando los pedidos que llegan a ella (los que la caché no resolvió). */
function countingSource(source: FilingsSource, counts: RequestCounts): FilingsSource {
  return {
    provider: source.provider,
    tickerMap() {
      counts.tickerMap += 1;
      return source.tickerMap();
    },
    companyFacts(cik) {
      counts.companyFacts += 1;
      return source.companyFacts(cik);
    },
  };
}

/** Resume el resultado de `getFinancials` para que la salida se pueda leer. */
function summarizeOutput(output: unknown): string {
  const parsed = financialsResultSchema.safeParse(output);
  if (!parsed.success) {
    return "(resultado con forma inesperada)";
  }
  const result = parsed.data;
  if (!result.ok) {
    return `error ${result.error.code}`;
  }
  const { company, periods, outsideWindow } = result.data;
  const metrics = [...new Set(periods.flatMap((period) => Object.keys(period.values)))];
  const extra = outsideWindow
    ? `, fuera de la ventana (desde ${outsideWindow.windowStart}): ${outsideWindow.periodKeys.join(", ")}`
    : "";
  return (
    `${company.ticker} (${company.name}, ${company.companyType}): ` +
    `${periods.map((period) => period.periodKey).join(", ") || "sin períodos"} ` +
    `× ${metrics.join(", ")}${extra}  [${result.provenance.provider}]`
  );
}

function printAnswer(answer: FilingsAnswer) {
  console.log(`\nResumen: ${answer.summary}`);
  console.log(`Parcial: ${answer.isPartial}`);
  console.log("Datos verificados:");
  for (const point of answer.dataPoints) {
    const formula = point.source.formula ? `, ${point.source.formula}` : "";
    const forms = [...new Set(point.source.facts.map((fact) => fact.form))].join(" + ");
    console.log(
      `  - ${point.label}: ${point.value} ${point.unit} (${point.origin}${formula}; ` +
        `${forms || "sin facts"}; fuente ${point.source.provider})`,
    );
  }
  if (answer.unavailable.length > 0) {
    console.log("No disponibles:");
    for (const item of answer.unavailable) {
      console.log(`  - ${item.label} (${item.ticker}): ${item.reason}`);
    }
  }
}

async function ask(question: string, source: FilingsSource, referenceDate: Date) {
  const { stream, completion } = await runFilingsAgent({
    question,
    correlationId: randomUUID(),
    source,
    referenceDate,
    maxSteps: MAX_STEPS,
  });

  let step = -1;
  for await (const part of stream) {
    switch (part.type) {
      case "start-step":
        step += 1;
        console.log(`── Paso ${step} ──`);
        break;
      case "tool-call":
        console.log(`  → ${part.toolName}(${JSON.stringify(part.input)})  [${part.toolCallId}]`);
        break;
      case "tool-result":
        console.log(`  ← ${part.toolName} [${part.toolCallId}]: ${summarizeOutput(part.output)}`);
        break;
      case "tool-error":
        console.log(`  ✗ ${part.toolName} [${part.toolCallId}]: ${String(part.error)}`);
        break;
      case "finish-step":
        console.log(`  (fin del paso: ${part.finishReason})`);
        break;
      default:
        break;
    }
  }

  const { answer, usage, stepCount } = await completion;
  printAnswer(answer);
  console.log(`\nValida contra filingsAnswerSchema: ${filingsAnswerSchema.safeParse(answer).success}`);
  console.log(`Fuentes: ${[...new Set(answer.dataPoints.map((point) => point.source.provider))].join(", ") || "(ninguna)"}`);
  console.log(`Pasos: ${stepCount}  Tokens: entrada ${usage.inputTokens ?? "?"}, salida ${usage.outputTokens ?? "?"}`);
}

async function main() {
  const questions = process.argv.slice(2);
  if (questions.length === 0) {
    questions.push(DEFAULT_QUESTION);
  }

  const kind = getFilingsSourceKind();
  const referenceDate = kind === "fixtures" ? FIXTURE_REFERENCE_DATE : new Date();
  const counts: RequestCounts = { tickerMap: 0, companyFacts: 0 };
  // Una sola fuente para todas las preguntas, como el proceso de `next dev`.
  const source = countingSource(getFilingsSource(), counts);
  console.log(`Fuente: ${kind}  Fecha de referencia: ${referenceDate.toISOString()}`);

  for (const [index, question] of questions.entries()) {
    const before = { ...counts };
    console.log(`\n════ Pregunta ${index + 1}: ${question} ════`);
    try {
      await ask(question, source, referenceDate);
    } catch (error) {
      console.error("La consulta falló:", error instanceof Error ? `${error.name}: ${error.message}` : error);
      process.exitCode = 1;
    }
    console.log(
      `Pedidos a la fuente en esta pregunta: mapa de tickers ${counts.tickerMap - before.tickerMap}, ` +
        `companyfacts ${counts.companyFacts - before.companyFacts}`,
    );
  }
}

main().catch((error: unknown) => {
  console.error("El script falló:", error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exitCode = 1;
});
