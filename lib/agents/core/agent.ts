import "server-only";
import {
  isStepCount,
  Output,
  type InferToolOutput,
  type LanguageModel,
  type Tool,
  type ToolSet,
} from "ai";

import { STEP_LIMIT_NOTICE } from "@/lib/agents/core/prompt";
import type {
  AgentDefinition,
  AgentSource,
  ModelView,
  ModelViews,
} from "@/lib/agents/core/definition";

/*
 * Las piezas del `ToolLoopAgent` de una consulta, a partir de una definición.
 * Cada agente las junta en su `agent.ts` (ver `createAgentSettings`).
 *
 * - Es por consulta porque la fuente y la fecha de referencia cambian: en
 *   vivo, la fuente configurada y la fecha del request; en evals, fixtures y
 *   una fecha fija.
 * - La fecha de referencia también es el reloj de las herramientas, así el
 *   prompt ("today is …") y las reglas de fechas de las herramientas usan la
 *   misma fecha.
 * - `stopWhen: isStepCount(maxSteps)` cuenta también el paso de la respuesta
 *   estructurada. En el último paso permitido, `prepareStep` apaga las
 *   herramientas (`activeTools: []`) y agrega `STEP_LIMIT_NOTICE`: el modelo
 *   tiene que responder con lo que tiene. Sin eso, el loop podría cortarse
 *   en un paso con `tool-calls` y no habría objeto final.
 * - `model` y `maxSteps` se pueden inyectar para tests (modelo simulado de
 *   `ai/test`, límite bajo). Por defecto salen de la definición.
 * - Cada herramienta se envuelve con `citable` para que el modelo pueda citar
 *   el `toolCallId` real.
 */

/**
 * Hace visible el `toolCallId` dentro del resultado que lee el modelo.
 *
 * En la prueba con el modelo real del agente de Market Data, el ID de la
 * llamada no le llegaba al modelo como texto que pudiera copiar: inventó
 * citas como `getQuote:AAPL` y la verificación descartó todos los datos. Con
 * `toModelOutput`, el modelo recibe `{ toolCallId, result }`.
 *
 * `toModelOutput` solo cambia lo que ve el modelo: `toolResults`, el stream
 * hacia la UI y la verificación de fuentes siguen usando el resultado
 * original. Vive en el harness y no en las herramientas porque la cita es
 * una necesidad de los agentes, no de las fuentes de datos.
 *
 * `view` es una proyección opcional del output: lo que el modelo necesita
 * para responder y citar, sin lo que solo usa la verificación (los facts de
 * la SEC de Filings son el 85 % del peso). Sin `view`, el texto es el mismo
 * que antes de agregarla: Market Data no declara ninguna.
 */
export function citable<T extends Tool>(tool: T, view?: ModelView<T>): T {
  return {
    ...tool,
    // Texto con JSON: es lo mismo que el SDK le manda al modelo por defecto
    // para un resultado `json`, sin exigir que `output` se tipe como JSONValue.
    toModelOutput: ({ toolCallId, output }: { toolCallId: string; output: InferToolOutput<T> }) => ({
      type: "text" as const,
      value: JSON.stringify({ toolCallId, result: view ? view(output) : output }),
    }),
  };
}

/** `citable` aplicado a cada herramienta, con su proyección si la tiene. */
export function citableTools<TOOLS extends ToolSet>(
  tools: TOOLS,
  views: ModelViews<TOOLS> = {},
): TOOLS {
  const wrapped = { ...tools };
  for (const name of Object.keys(tools)) {
    if (Object.hasOwn(tools, name)) {
      const key: keyof TOOLS = name;
      wrapped[key] = citable(tools[key], views[key]);
    }
  }
  return wrapped;
}

export type CreateAgentOptions<SOURCE> = {
  source: SOURCE;
  referenceDate: Date;
  model?: LanguageModel;
  maxSteps?: number;
  /**
   * Errores del stream del agente (por ejemplo, el gateway rechaza la
   * llamada). Sin este callback, el SDK imprime el error entero en consola,
   * sin el `correlationId` de la consulta.
   */
  onError?: (event: { error: unknown }) => void;
};

/**
 * Todo lo que el `ToolLoopAgent` de una consulta necesita, salvo las
 * herramientas: modelo, instrucciones, límites, salida estructurada, el
 * último paso sin herramientas y la telemetría.
 *
 * Las herramientas (ya envueltas con `citableTools`) las agrega cada agente
 * al construir su `ToolLoopAgent`. `ToolLoopAgentSettings` decide si exige
 * `toolsContext` con un tipo condicional sobre las herramientas, y
 * TypeScript no puede resolverlo mientras las herramientas son un tipo
 * genérico. Con las herramientas concretas de cada agente sí lo resuelve,
 * así que se construye ahí y el SDK verifica todo sin aserciones.
 */
export function createAgentSettings<
  SOURCE extends AgentSource,
  TOOLS extends ToolSet,
  MODEL_OUTPUT,
  ANSWER extends { isPartial: boolean },
>(
  definition: AgentDefinition<SOURCE, TOOLS, MODEL_OUTPUT, ANSWER>,
  {
    referenceDate,
    model = definition.getModel(),
    maxSteps = definition.limits.maxSteps,
    onError,
  }: CreateAgentOptions<SOURCE>,
) {
  const instructions = definition.buildInstructions(referenceDate);
  const lastStepInstructions = `${instructions}\n\n${STEP_LIMIT_NOTICE}`;

  return {
    model,
    instructions,
    stopWhen: isStepCount(maxSteps),
    maxOutputTokens: definition.limits.maxOutputTokens,
    output: Output.object({
      name: definition.modelOutput.name,
      description: definition.modelOutput.description,
      schema: definition.modelOutput.schema,
    }),
    prepareStep: ({ stepNumber }: { stepNumber: number }) =>
      stepNumber >= maxSteps - 1
        ? { activeTools: [], instructions: lastStepInstructions }
        : {},
    telemetry: { functionId: definition.id },
    onError,
  };
}

/** Las herramientas de la consulta, con el reloj en la fecha de referencia y citables. */
export function createAgentTools<
  SOURCE extends AgentSource,
  TOOLS extends ToolSet,
  MODEL_OUTPUT,
  ANSWER extends { isPartial: boolean },
>(
  definition: AgentDefinition<SOURCE, TOOLS, MODEL_OUTPUT, ANSWER>,
  { source, referenceDate }: CreateAgentOptions<SOURCE>,
): TOOLS {
  return citableTools(definition.createTools(source, () => referenceDate), definition.modelViews);
}
