import "server-only";
import { z } from "zod";

import type { ToolError } from "@/lib/tools/errors";
import type { Ticker } from "@/lib/tools/ticker";

/*
 * Contrato de una fuente de filings (Decisión 5 del design).
 *
 * Diseño:
 * - Dos operaciones, una por recurso de la SEC: el mapa ticker → CIK y
 *   companyfacts de un CIK. La fuente no sabe nada de métricas ni períodos:
 *   companyfacts vuelve **crudo** (`unknown`) y lo normaliza `lib/filings/`,
 *   así el modo fixtures recorre el mismo parseo que el modo en vivo.
 * - El mapa sí vuelve parseado, porque de él sale el CIK que entra en la URL
 *   de companyfacts: el parseo vive en un solo lugar (`ticker-map.ts`) y las
 *   dos fuentes lo usan.
 * - `companyFacts` solo acepta un `Cik` (tipo marcado) que sale del mapa. Un
 *   número cualquiera, o un texto del modelo, no compila.
 * - Nunca lanza: los fallos de transporte vuelven como `{ ok: false, error }`
 *   con un código del conjunto cerrado de `lib/tools/errors`.
 */

export const FILINGS_PROVIDERS = ["sec", "fixture"] as const;
export const filingsProviderSchema = z.enum(FILINGS_PROVIDERS);
export type FilingsProvider = z.infer<typeof filingsProviderSchema>;

// El CIK es un entero de hasta 10 dígitos. En la URL va con ceros a la
// izquierda (`CIK0000002488`).
export const cikSchema = z.number().int().positive().max(9_999_999_999).brand<"Cik">();
export type Cik = z.infer<typeof cikSchema>;

export type Company = {
  ticker: Ticker;
  cik: Cik;
  /** Nombre registrado en la SEC (`title` del mapa). */
  name: string;
};

export type TickerMap = ReadonlyMap<Ticker, Company>;

export type SourceResult<T> =
  | {
      ok: true;
      data: T;
      provider: FilingsProvider;
      /** Momento del pedido a la SEC (o fecha fija de los fixtures), ISO 8601. */
      fetchedAt: string;
    }
  | { ok: false; error: ToolError };

export interface FilingsSource {
  readonly provider: FilingsProvider;
  tickerMap(): Promise<SourceResult<TickerMap>>;
  /** Cuerpo crudo de companyfacts, con la forma exacta de la SEC. */
  companyFacts(cik: Cik): Promise<SourceResult<unknown>>;
}
