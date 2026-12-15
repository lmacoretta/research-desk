import "server-only";
import type { InferToolOutput, LanguageModel, Tool, ToolSet } from "ai";
import type { z } from "zod";

import type { Clock } from "@/lib/tools/clock";

/*
 * Contrato entre el harness y cada agente (Decisión 2 del design de
 * add-filings-agent).
 *
 * El harness (`lib/agents/core/`) sabe correr un agente con herramientas:
 * el loop con límites, la cita del `toolCallId`, el trace, el stream de UI y
 * el endpoint. No sabe nada del dominio. Lo propio de cada agente (prompt,
 * herramientas, esquema de salida y verificación) llega en un
 * `AgentDefinition`.
 *
 * Tipos genéricos, con nombres explícitos:
 * - `SOURCE`: la fuente de datos de las herramientas (Finnhub, la SEC o
 *   fixtures). Solo se le pide `provider`, que va a la metadata del trace.
 * - `TOOLS`: las herramientas del agente. Se conservan exactas para que
 *   `InferAgentUIMessage` siga tipando cada parte `tool-*` en el cliente.
 * - `MODEL_OUTPUT`: lo que genera el modelo, validado por el SDK con
 *   `modelOutput.schema`.
 * - `ANSWER`: la respuesta final que valida `answerSchema`. El harness solo
 *   conoce de ella el campo `isPartial`, que decide él.
 */

/** Lo mínimo que el harness necesita de una fuente de datos. */
export type AgentSource = { provider: string };

/** Lo mínimo que se necesita de un resultado de herramienta del AI SDK. */
export type ToolResultRecord = {
  toolCallId: string;
  output: unknown;
};

export type AgentLimits = {
  /** Todos los pasos del loop, incluido el de la respuesta estructurada. */
  maxSteps: number;
  /** Tope por llamada al modelo, no por consulta. */
  maxOutputTokens: number;
  /** Lo aplica el endpoint antes de invocar al modelo. */
  maxQuestionChars: number;
};

/**
 * Lo que ve el modelo del output de una herramienta. El resultado completo
 * sigue llegando a `toolResults`, al stream de UI y a la verificación.
 */
export type ModelView<T extends Tool> = (output: InferToolOutput<T>) => unknown;

/** Proyecciones por herramienta; la que no está manda el output entero. */
export type ModelViews<TOOLS extends ToolSet> = {
  [NAME in keyof TOOLS]?: ModelView<TOOLS[NAME]>;
};

export type AgentDefinition<
  SOURCE extends AgentSource,
  TOOLS extends ToolSet,
  MODEL_OUTPUT,
  ANSWER extends { isPartial: boolean },
> = {
  /** `functionId` de telemetría, tag del trace y prefijo de los logs. */
  id: string;
  /** Nombre de la observación raíz de cada consulta. */
  traceName: string;
  limits: AgentLimits;
  /** El modelo sale de una variable de entorno: se lee al crear el agente. */
  getModel: () => LanguageModel;
  /** La fuente configurada por entorno, cuando quien llama no inyecta otra. */
  getSource: () => SOURCE;
  buildInstructions: (referenceDate: Date) => string;
  /** Herramientas de la consulta. `now` es la fecha de referencia. */
  createTools: (source: SOURCE, now: Clock) => TOOLS;
  /**
   * Los mismos esquemas de input que usan las herramientas, por nombre: el
   * stream de UI los usa para mapear un input rechazado a un error tipado.
   */
  createInputSchemas: (now: Clock) => { [NAME in keyof TOOLS]: z.ZodType };
  /**
   * Opcional: la vista del output que recibe el modelo, por herramienta.
   * Sirve cuando el resultado trae datos que solo necesita la verificación
   * (los facts de la SEC de Filings). Sin ella, el modelo ve el output entero.
   */
  modelViews?: ModelViews<TOOLS>;
  modelOutput: {
    name: string;
    description: string;
    schema: z.ZodType<MODEL_OUTPUT>;
  };
  /**
   * Verificación propia del agente: cruza la salida del modelo con los
   * resultados reales de las herramientas de todos los pasos y devuelve la
   * respuesta sin `isPartial`.
   */
  finalize: (
    output: MODEL_OUTPUT,
    toolResults: readonly ToolResultRecord[],
  ) => Omit<ANSWER, "isPartial">;
  answerSchema: z.ZodType<ANSWER>;
};

/** Cualquier definición, para funciones que no dependen de sus tipos. */
export type AnyAgentDefinition = AgentDefinition<
  AgentSource,
  ToolSet,
  unknown,
  { isPartial: boolean }
>;
