/*
 * API pública de la esfera. La integración futura importa solo de acá:
 * `<OrchestratorSphere state steps config />` más los tipos y la config.
 * Este módulo no importa nada de `app/lab/`.
 */

export { OrchestratorSphere, type OrchestratorSphereProps } from "./orchestrator-sphere";
export {
  CONTROL_DESCRIPTORS,
  DEFAULT_SPHERE_CONFIG,
  parseSphereConfig,
  sphereConfigSchema,
  type ConfigPath,
  type ControlDescriptor,
  type ControlGroup,
  type ParseSphereConfigResult,
  type SphereConfig,
} from "./config";
export {
  SPHERE_STATES,
  STEP_STATUSES,
  type SphereState,
  type SphereStep,
  type StepStatus,
} from "./types";
