/*
 * Contrato de props de la esfera (spec orchestrator-sphere, "Control solo por
 * props" y "Contrato de pasos"). La esfera no tiene estado propio de negocio:
 * todo lo que muestra sale de `state`, `steps` y `config`.
 */

/** Estados del orquestador, en el orden en que los muestra el lab. */
export const SPHERE_STATES = ["idle", "thinking", "working", "done"] as const;

export type SphereState = (typeof SPHERE_STATES)[number];

export const STEP_STATUSES = ["running", "done", "error"] as const;

export type StepStatus = (typeof STEP_STATUSES)[number];

/**
 * Un paso del plan. Se identifica por `id`: un `id` nuevo es un paso que
 * aparece, y un cambio de `text` o de `status` es un avance del mismo paso.
 */
export interface SphereStep {
  id: string;
  text: string;
  status: StepStatus;
}
