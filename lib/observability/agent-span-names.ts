import "server-only";
import { trace } from "@opentelemetry/api";
import type { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

/*
 * Nombres estables para los spans del AI SDK (auditoría de la tarea 6.3).
 *
 * `@ai-sdk/otel` nombra el span del agente `invoke_agent {modelId}` y cada
 * llamada al modelo `chat {modelId}`. La guía de buenas prácticas de Langfuse
 * pide no poner el modelo en el nombre: los filtros, dashboards y evaluadores
 * que apuntan a un nombre se rompen al cambiar de modelo, y acá el modelo se
 * cambia por variable de entorno. El modelo ya es un atributo propio de cada
 * `generation`.
 *
 * El SDK permite `agentSpanName: "functionId"`, pero
 * `LangfuseVercelAiSdkIntegration` no expone esa opción, y además no cubre los
 * spans `chat`. Este procesador corre antes que el de Langfuse y, al iniciarse
 * cada span:
 * - `invoke_agent {modelId}` → `invoke_agent {functionId}` (usa
 *   `gen_ai.agent.name`, que el SDK llena con `telemetry.functionId`);
 * - `chat {modelId}` → `chat {functionId}`, heredado del agente por la
 *   cadena de padres (agente → step → chat), porque el span `chat` no trae
 *   `gen_ai.agent.name`.
 * Si no hay `functionId`, deja el nombre original. No toca atributos ni el
 * tipo de observación (Langfuse lo deduce de `gen_ai.operation.name`).
 *
 * Los tipos salen del constructor de `NodeTracerProvider` para no importar
 * `@opentelemetry/sdk-trace-base`, que no es dependencia directa.
 */

type TracerConfig = NonNullable<ConstructorParameters<typeof NodeTracerProvider>[0]>;
export type SpanProcessor = NonNullable<TracerConfig["spanProcessors"]>[number];

const OPERATION = "gen_ai.operation.name";
const AGENT_NAME = "gen_ai.agent.name";

export function createAgentSpanNameProcessor(): SpanProcessor {
  // spanId → functionId del agente al que pertenece (agente y sus steps).
  const agentBySpanId = new Map<string, string>();

  return {
    onStart(span, parentContext) {
      const operation = span.attributes[OPERATION];
      if (typeof operation !== "string") {
        return;
      }

      const parentId = trace.getSpan(parentContext)?.spanContext().spanId;
      const ownAgent = span.attributes[AGENT_NAME];
      const agent =
        typeof ownAgent === "string" && ownAgent !== ""
          ? ownAgent
          : parentId === undefined
            ? undefined
            : agentBySpanId.get(parentId);
      if (agent === undefined) {
        return;
      }

      const spanId = span.spanContext().spanId;
      switch (operation) {
        case "invoke_agent":
          agentBySpanId.set(spanId, agent);
          span.updateName(`invoke_agent ${agent}`);
          break;
        case "agent_step":
          agentBySpanId.set(spanId, agent);
          break;
        case "chat":
          span.updateName(`chat ${agent}`);
          break;
      }
    },
    onEnd(span) {
      agentBySpanId.delete(span.spanContext().spanId);
    },
    forceFlush: async () => {},
    shutdown: async () => {
      agentBySpanId.clear();
    },
  };
}
