import "server-only";
import { z } from "zod";

import { toolError, type ToolError } from "@/lib/tools/errors";
import { tickerSchema, type Ticker } from "@/lib/tools/ticker";
import {
  cikSchema,
  type Cik,
  type Company,
  type FilingsSource,
  type TickerMap,
} from "@/lib/filings/source/types";

/*
 * Mapa ticker → CIK de la SEC (`company_tickers.json`) y búsqueda de empresas.
 *
 * Forma de la SEC: un objeto con claves "0", "1", … y en cada una
 * `{ cik_str: 2488, ticker: "AMD", title: "ADVANCED MICRO DEVICES INC" }`.
 *
 * Diseño:
 * - Es la única puerta por la que entra un CIK al sistema: el CIK sale de un
 *   entero del mapa validado con `cikSchema`, nunca de un texto.
 * - La SEC escribe las clases de acciones con guion (`BRK-B`) y la app con
 *   punto (`BRK.B`, el formato de `tickerSchema`): se traduce al leer.
 * - Una entrada que no tiene la forma esperada o cuyo ticker no es válido se
 *   descarta sola, sin invalidar el mapa entero. Si el cuerpo completo no
 *   tiene la forma del mapa, es un cuerpo inválido.
 * - Si un ticker aparece dos veces gana la primera entrada.
 */

const rawEntrySchema = z.object({
  cik_str: z.unknown(),
  ticker: z.unknown(),
  title: z.unknown(),
});

const rawMapSchema = z.record(z.string(), z.unknown());

/** Cuerpo de `company_tickers.json` → mapa validado, o `null` si no tiene la forma. */
export function parseTickerMap(body: unknown): TickerMap | null {
  const raw = rawMapSchema.safeParse(body);
  if (!raw.success) return null;

  const map = new Map<Ticker, Company>();
  for (const value of Object.values(raw.data)) {
    const entry = rawEntrySchema.safeParse(value);
    if (!entry.success) continue;
    const ticker = tickerSchema.safeParse(
      typeof entry.data.ticker === "string" ? entry.data.ticker.replace("-", ".") : null,
    );
    const cik = cikSchema.safeParse(entry.data.cik_str);
    const name = z.string().trim().min(1).safeParse(entry.data.title);
    if (!ticker.success || !cik.success || !name.success) continue;
    if (map.has(ticker.data)) continue;
    map.set(ticker.data, { ticker: ticker.data, cik: cik.data, name: name.data });
  }
  // Un mapa vacío no sirve para nada: lo más probable es que la SEC haya
  // cambiado la forma del archivo.
  return map.size > 0 ? map : null;
}

/** `CIK0000002488`: el nombre del recurso de companyfacts para un CIK. */
export function cikResourceName(cik: Cik): string {
  return `CIK${String(cik).padStart(10, "0")}`;
}

export type CompanyLookup =
  | { ok: true; company: Company }
  | { ok: false; error: ToolError };

/**
 * Busca una empresa por ticker en el mapa de la fuente. Un ticker que no está
 * es `NOT_FOUND`, y quien llama no pide companyfacts.
 */
export async function lookupCompany(
  source: Pick<FilingsSource, "tickerMap">,
  ticker: Ticker,
): Promise<CompanyLookup> {
  const map = await source.tickerMap();
  if (!map.ok) return map;
  const company = map.data.get(ticker);
  return company ? { ok: true, company } : { ok: false, error: toolError("NOT_FOUND") };
}
