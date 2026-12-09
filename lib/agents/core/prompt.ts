import "server-only";

import { toIsoDateString } from "@/lib/tools/clock";

/*
 * Piezas de prompt que comparten todos los agentes.
 *
 * Solo entra acá un texto que es idéntico para todos: el prompt propio de
 * cada agente vive en su carpeta.
 */

/**
 * Aviso que `prepareStep` agrega a las instrucciones en el último paso
 * permitido, cuando ya no hay herramientas activas. Sin él, el modelo se
 * queda sin herramientas sin saber por qué.
 */
export const STEP_LIMIT_NOTICE =
  "Step limit reached: tools are no longer available. Answer now with the data you already obtained and list anything missing in `unavailable`.";

/**
 * `2026-11-27 (Friday)`, en UTC. Es la misma fecha que usan las herramientas
 * como "hoy": si el prompt y las herramientas usaran zonas distintas, el
 * modelo podría pedir una fecha que la herramienta rechaza.
 */
export function formatReferenceDate(referenceDate: Date): string {
  const weekday = referenceDate.toLocaleDateString("en-US", {
    weekday: "long",
    timeZone: "UTC",
  });
  return `${toIsoDateString(referenceDate)} (${weekday})`;
}
