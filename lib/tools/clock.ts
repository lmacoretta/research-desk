import "server-only";

/*
 * Reloj inyectable y fechas `YYYY-MM-DD` en UTC, compartidos por las
 * herramientas y los agentes.
 *
 * La fecha "de hoy" se inyecta para que las reglas que dependen de ella
 * ("no futuro", la fecha de referencia del prompt) sean testeables y para que
 * las evals usen una fecha fija.
 */

export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

/** Fecha UTC de `date` en formato `YYYY-MM-DD`. */
export function toIsoDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Medianoche UTC de una fecha `YYYY-MM-DD`, en milisegundos. */
export function isoDateToUtcMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}
