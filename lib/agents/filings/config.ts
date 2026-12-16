import "server-only";

/*
 * Límites del agente de Filings (acordados en la revisión del plan de la
 * sección 6).
 *
 * - `MAX_STEPS` cuenta todos los pasos, incluido el de la respuesta
 *   estructurada. Una pregunta suele resolverse con una sola llamada a
 *   `getFinancials` (varias métricas y períodos juntos, y una por ticker en
 *   el mismo paso): 6 deja lugar a un reintento por input rechazado y a una
 *   segunda consulta.
 * - `MAX_OUTPUT_TOKENS` es el tope por llamada al modelo. Cada dato citado
 *   tiene seis campos, y una pregunta de 3 empresas × 4 trimestres × 3
 *   métricas son 36 datos. Si el modelo se queda sin tokens a mitad del
 *   JSON, la respuesta sale inválida y la consulta falla entera: por eso el
 *   tope es holgado (4096) y no el de Market Data (1024).
 * - `MAX_QUESTION_CHARS` lo aplica el endpoint antes de invocar al modelo.
 */

export const MAX_STEPS = 6;
export const MAX_OUTPUT_TOKENS = 4096;
export const MAX_QUESTION_CHARS = 500;
