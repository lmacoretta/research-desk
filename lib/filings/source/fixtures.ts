import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { toolError } from "@/lib/tools/errors";
import type { Clock } from "@/lib/tools/clock";
import { cikResourceName, parseTickerMap } from "@/lib/filings/source/ticker-map";
import type {
  Cik,
  FilingsSource,
  SourceResult,
  TickerMap,
} from "@/lib/filings/source/types";

/*
 * Fuente desde fixtures locales (modo eval), sin red.
 *
 * Diseño:
 * - `evals/fixtures/sec/company_tickers.json` y
 *   `evals/fixtures/sec/companyfacts/CIK##########.json` tienen la forma
 *   exacta de la SEC: los genera `scripts/gen-sec-fixtures.mjs` recortando
 *   datos reales. El mapa pasa por el mismo `parseTickerMap` que en vivo y
 *   companyfacts sale crudo, igual que de la SEC.
 * - Solo tienen AMD, SOFI y ELF. Un ticker que no está en el mapa es
 *   `NOT_FOUND` (lo resuelve `lookupCompany`), y un CIK sin archivo también:
 *   un ticker sin fixture se comporta como uno inexistente.
 * - Mapa faltante o con otra forma, o JSON roto → `UPSTREAM_UNAVAILABLE`,
 *   como un cuerpo inválido en vivo.
 * - El nombre del archivo sale del `Cik` (solo dígitos). Igual se comprueba
 *   que la ruta final quede dentro del directorio de fixtures.
 */

export const DEFAULT_SEC_FIXTURES_DIR = path.join(
  process.cwd(),
  "evals",
  "fixtures",
  "sec",
);

// Momento de la descarga de los fixtures. El último filing incluido es del
// 2026-11-05, así que los datos son los mismos que había el 2026-12-09, la
// fecha de referencia de las evals.
export const SEC_FIXTURES_FETCHED_AT = "2026-12-10T15:33:49.948Z";

export type SecFixtureSourceOptions = {
  rootDir?: string;
  now?: Clock;
};

function isFileNotFound(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

export function createSecFixtureSource(
  options: SecFixtureSourceOptions = {},
): FilingsSource {
  // `turbopackIgnore`: con un directorio que puede venir por parámetro,
  // Turbopack no puede acotar el acceso y trazaría todo el proyecto (incluido
  // `.env.local`) dentro del output del servidor. Mismo motivo que en los
  // fixtures de Finnhub.
  const rootDir = path.resolve(
    /*turbopackIgnore: true*/ options.rootDir ?? DEFAULT_SEC_FIXTURES_DIR,
  );
  const fetchedAt = (options.now?.() ?? new Date(SEC_FIXTURES_FETCHED_AT)).toISOString();

  async function readJson(
    relative: string,
    notFound: "NOT_FOUND" | "UPSTREAM_UNAVAILABLE",
  ): Promise<SourceResult<unknown>> {
    const file = path.resolve(rootDir, relative);
    if (!file.startsWith(rootDir + path.sep)) {
      return { ok: false, error: toolError("NOT_FOUND") };
    }

    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      return {
        ok: false,
        error: toolError(isFileNotFound(error) ? notFound : "UPSTREAM_UNAVAILABLE"),
      };
    }

    try {
      return { ok: true, data: JSON.parse(text), provider: "fixture", fetchedAt };
    } catch {
      return { ok: false, error: toolError("UPSTREAM_UNAVAILABLE") };
    }
  }

  return {
    provider: "fixture",

    async tickerMap(): Promise<SourceResult<TickerMap>> {
      const response = await readJson("company_tickers.json", "UPSTREAM_UNAVAILABLE");
      if (!response.ok) return response;
      const map = parseTickerMap(response.data);
      if (map === null) return { ok: false, error: toolError("UPSTREAM_UNAVAILABLE") };
      return { ...response, data: map };
    },

    companyFacts(cik: Cik) {
      return readJson(path.join("companyfacts", `${cikResourceName(cik)}.json`), "NOT_FOUND");
    },
  };
}
