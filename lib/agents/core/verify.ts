import "server-only";
import type { z } from "zod";

import type { ToolResultRecord } from "@/lib/agents/core/definition";

/*
 * Base de la verificación de fuentes, común a todos los agentes.
 *
 * El modelo cita cada dato con el `toolCallId` de la llamada de donde lo sacó.
 * El servidor cruza esa cita con los resultados reales de herramientas de
 * TODOS los pasos de la consulta:
 * - si el `toolCallId` es de un resultado `ok: true` del mismo ticker y la
 *   celda citada tiene exactamente el valor del dato, el dato queda
 *   verificado y el agente completa su fuente;
 * - si la celda citada existe pero no tiene valor (un campo `null`, un dato
 *   no reportado), el dato sale y se lista como no disponible con el motivo
 *   que da el agente: la cita es correcta, pero el número lo rellenó el
 *   modelo;
 * - si no, el dato sale y se lista como "no verificado".
 *
 * Qué es una "celda" lo decide cada agente (`read`): un campo de Finnhub, o
 * una métrica de un período de la SEC. El harness pone el índice por
 * `toolCallId`, la comparación numérica y la lista de no disponibles.
 *
 * Los resultados se leen como `unknown` y se validan con el esquema del
 * agente: el output de una herramienta es dato no confiable aunque lo
 * hayamos producido nosotros.
 */

export const UNVERIFIED_REASON = "no verificado";

/** Lo mínimo de un resultado exitoso que la verificación necesita. */
export type CitableResult = { provenance: { ticker: string } };

/** Lo mínimo de una cita del modelo. */
export type Citation = { toolCallId: string; ticker: string; value: number };

/** Un ítem de "no obtenido": lo que el modelo no pudo responder y por qué. */
export type UnavailableEntry = {
  label: string;
  ticker: string | null;
  reason: string;
};

/** Lo que encontró el agente en la celda citada. */
export type CellRead =
  | { kind: "number"; value: number }
  | { kind: "missing"; reason: string }
  | { kind: "invalid" };

/** Igualdad exacta salvo error de punto flotante (no de redondeo). */
export function sameNumber(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
}

/** Los resultados `ok: true` de la consulta, por `toolCallId`. */
export function indexSuccessfulResults<RESULT>(
  toolResults: readonly ToolResultRecord[],
  successfulResultSchema: z.ZodType<RESULT>,
): Map<string, RESULT> {
  return new Map(
    toolResults.flatMap((result) => {
      const parsed = successfulResultSchema.safeParse(result.output);
      return parsed.success ? [[result.toolCallId, parsed.data] as const] : [];
    }),
  );
}

function sameLabel(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * La lista de no obtenidos, empezando por la que escribió el modelo.
 *
 * Un dato descartado no se agrega si el modelo ya listó un ítem con el mismo
 * ticker y etiqueta: queda su motivo y no aparece dos veces.
 */
export function createUnavailableList<ITEM extends UnavailableEntry>(
  initial: readonly ITEM[],
) {
  const items: Array<ITEM | UnavailableEntry> = [...initial];
  return {
    items,
    discard(label: string, ticker: string, reason: string): void {
      const listed = items.some(
        (item) => item.ticker === ticker && sameLabel(item.label, label),
      );
      if (!listed) items.push({ label, ticker, reason });
    },
  };
}

export type UnavailableList = ReturnType<typeof createUnavailableList>;

/**
 * Verifica cada cita contra su celda y devuelve los datos verificados, en el
 * orden de las citas. Los descartados van a `unavailable`.
 */
export function verifyCitations<
  CITATION extends Citation,
  RESULT extends CitableResult,
  VERIFIED,
>({
  citations,
  results,
  unavailable,
  read,
  labelOf,
  toVerified,
}: {
  citations: readonly CITATION[];
  results: ReadonlyMap<string, RESULT>;
  unavailable: UnavailableList;
  /** Lee la celda citada de un resultado del mismo ticker. */
  read: (result: RESULT, citation: CITATION) => CellRead;
  /** La etiqueta con la que el dato descartado aparece en `unavailable`. */
  labelOf: (citation: CITATION) => string;
  /** El dato verificado, con la fuente que sale del resultado real. */
  toVerified: (citation: CITATION, result: RESULT) => VERIFIED;
}): VERIFIED[] {
  const verified: VERIFIED[] = [];

  for (const citation of citations) {
    const result = results.get(citation.toolCallId);
    const cell: CellRead =
      result && result.provenance.ticker === citation.ticker
        ? read(result, citation)
        : { kind: "invalid" };

    if (result && cell.kind === "number" && sameNumber(citation.value, cell.value)) {
      verified.push(toVerified(citation, result));
    } else {
      unavailable.discard(
        labelOf(citation),
        citation.ticker,
        cell.kind === "missing" ? cell.reason : UNVERIFIED_REASON,
      );
    }
  }

  return verified;
}
