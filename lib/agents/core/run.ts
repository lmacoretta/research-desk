import "server-only";
import { propagateAttributes, startActiveObservation } from "@langfuse/tracing";
import type {
  LanguageModel,
  LanguageModelUsage,
  OutputInterface,
  ToolLoopAgent,
  ToolSet,
} from "ai";

import type { CreateAgentOptions } from "@/lib/agents/core/agent";
import type {
  AgentDefinition,
  AgentSource,
} from "@/lib/agents/core/definition";
import { logAgentError } from "@/lib/agents/core/log";

/*
 * Una consulta a un agente, de punta a punta. La usan el endpoint
 * (streaming), el script de prueba y las evals.
 *
 * - Devuelve dos cosas: `stream`, con los pasos del agente a medida que
 *   ocurren (llamadas y resultados de herramientas) para reenviar al cliente,
 *   y `completion`, que resuelve con la respuesta verificada cuando el loop
 *   termina. Las promesas del resultado del AI SDK consumen el stream por su
 *   cuenta, así que las evals pueden esperar `completion` sin leer `stream`:
 *   el mismo camino de código sirve a los dos.
 * - `isPartial` lo decide el harness: si se usaron todos los pasos, el
 *   último corrió sin herramientas (ver agent.ts) y la respuesta es parcial.
 * - La verificación la hace el agente (`definition.finalize`) con los
 *   resultados de herramientas de todos los pasos (`result.toolResults`
 *   acumula todos, no solo el último).
 * - La respuesta final se valida con `definition.answerSchema` antes de
 *   devolverla. Si el modelo no produjo un objeto válido, `completion`
 *   rechaza (`NoOutputGeneratedError` del SDK) y quien llama responde con un
 *   error genérico.
 * - Los errores del stream del agente (por ejemplo, el gateway) se registran
 *   acá, con el `correlationId`. Quien llama no los vuelve a registrar.
 *
 * Tracing: una observación raíz con el `traceName` de la definición, input =
 * la pregunta y output = la respuesta verificada. Se cierra a mano
 * (`endOnExit: false`) cuando termina la verificación, no cuando vuelve
 * `stream()`. Sin Langfuse registrado, estas llamadas no hacen nada.
 */

export type AgentToolCallRecord = {
  toolCallId: string;
  toolName: string;
  input: unknown;
};

export type AgentToolResultRecord = {
  toolCallId: string;
  toolName: string;
  output: unknown;
};

export type AgentRunResult<ANSWER> = {
  answer: ANSWER;
  /** Todas las llamadas a herramientas de la consulta, en orden (para evals). */
  toolCalls: AgentToolCallRecord[];
  /**
   * Los resultados de las herramientas que se ejecutaron (todos los pasos).
   * Las llamadas con input inválido no tienen resultado: el SDK no ejecuta la
   * herramienta. Las evals los usan para comprobar que cada número de la
   * respuesta sale del resultado que cita.
   */
  toolResults: AgentToolResultRecord[];
  stepCount: number;
  usage: LanguageModelUsage;
};

export type RunAgentOptions<SOURCE> = {
  question: string;
  correlationId: string;
  source?: SOURCE;
  referenceDate?: Date;
  model?: LanguageModel;
  maxSteps?: number;
};

export async function runAgent<
  SOURCE extends AgentSource,
  TOOLS extends ToolSet,
  MODEL_OUTPUT,
  ANSWER extends { isPartial: boolean },
  OUTPUT extends OutputInterface,
>(
  definition: AgentDefinition<SOURCE, TOOLS, MODEL_OUTPUT, ANSWER>,
  /** La fábrica del agente concreto (ver `createAgentSettings`). */
  createAgent: (
    options: CreateAgentOptions<SOURCE>,
  ) => ToolLoopAgent<never, TOOLS, Record<string, unknown>, OUTPUT>,
  {
    question,
    correlationId,
    source = definition.getSource(),
    referenceDate = new Date(),
    model,
    maxSteps = definition.limits.maxSteps,
  }: RunAgentOptions<SOURCE>,
) {
  const agent = createAgent({
    source,
    referenceDate,
    model,
    maxSteps,
    // Acá y no en quien llama: `completion` rechaza con un
    // `NoOutputGeneratedError` sin `cause`, así que las evals (que no leen el
    // stream) solo ven el error real en este log.
    onError: ({ error }) => logAgentError(definition.id, correlationId, "model", error),
  });

  return startActiveObservation(
    definition.traceName,
    (rootObservation) => {
      rootObservation.update({ input: question });

      return propagateAttributes(
        {
          traceName: definition.traceName,
          metadata: { correlationId, dataSource: source.provider },
          tags: [definition.id],
        },
        async () => {
          const result = await agent.stream({ prompt: question });

          const completion = (async (): Promise<AgentRunResult<ANSWER>> => {
            const [output, steps, toolResults, usage] = await Promise.all([
              result.output,
              result.steps,
              result.toolResults,
              // Suma de todos los pasos (`totalUsage` es el alias deprecado).
              result.usage,
            ]);

            // El SDK ya validó `output` con este mismo esquema. Se vuelve a
            // pasar por zod para tiparlo como `MODEL_OUTPUT` sin aserciones:
            // con `OUTPUT` genérico, TypeScript no puede inferir el tipo
            // del objeto que devuelve el SDK.
            const modelOutput = definition.modelOutput.schema.parse(output);
            const verified = definition.finalize(modelOutput, toolResults);
            const answer = definition.answerSchema.parse({
              ...verified,
              isPartial: steps.length >= maxSteps,
            });

            return {
              answer,
              toolCalls: steps.flatMap((step) =>
                step.toolCalls.map(({ toolCallId, toolName, input }) => ({
                  toolCallId,
                  toolName,
                  input,
                })),
              ),
              toolResults: toolResults.map(({ toolCallId, toolName, output }) => ({
                toolCallId,
                toolName,
                output,
              })),
              stepCount: steps.length,
              usage,
            };
          })().then(
            (runResult) => {
              rootObservation.update({ output: runResult.answer });
              rootObservation.end();
              return runResult;
            },
            (error: unknown) => {
              // Solo el nombre del error: el mensaje puede traer texto del
              // proveedor. El detalle lo registra quien llama.
              rootObservation.update({
                level: "ERROR",
                statusMessage: error instanceof Error ? error.name : "unknown",
              });
              rootObservation.end();
              throw error;
            },
          );

          return { stream: result.stream, completion };
        },
      );
    },
    { endOnExit: false },
  );
}
