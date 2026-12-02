/*
 * Modelo de datos del progreso de un agente (Decisión 8 del design).
 *
 * Es genérico a propósito: no conoce herramientas ni agentes concretos. Cada
 * agente convierte sus partes de mensaje en `TraceStep` con su propio mapa de
 * textos (por ejemplo, `market-data/describe-step.ts`), y la UI agrupa los
 * pasos por agente en `TraceGroup`. Con varios agentes, hay un grupo por cada
 * uno.
 */

export type TraceStepStatus = "pending" | "ok" | "error";

export type TraceStepDetail = {
  /** Nombre real de la herramienta; solo se ve al expandir el paso. */
  toolName: string;
  input: unknown;
  /** Resultado crudo, o el `errorText` si falló; `undefined` mientras corre. */
  result: unknown;
};

export type TraceStep = {
  id: string;
  status: TraceStepStatus;
  /** Texto descriptivo generado por código, nunca por el modelo. */
  text: string;
  detail: TraceStepDetail;
};

export type TraceGroup = {
  id: string;
  title: string;
  steps: TraceStep[];
};
