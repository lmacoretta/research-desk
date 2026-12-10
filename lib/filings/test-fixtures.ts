import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";

import { DEFAULT_SEC_FIXTURES_DIR } from "@/lib/filings/source/fixtures";

/*
 * Carga de los fixtures de la SEC para los tests de la normalización.
 *
 * Solo lo importan archivos `*.test.ts`. Lee el JSON crudo (la forma exacta de
 * companyfacts), así los tests recorren el mismo parseo que la fuente en vivo.
 */

export const FIXTURE_CIKS = {
  AMD: 2488,
  SOFI: 1818874,
  ELF: 1600033,
} as const;

export type FixtureTicker = keyof typeof FIXTURE_CIKS;

const bodies = new Map<FixtureTicker, unknown>();

/** Cuerpo crudo de companyfacts del fixture de `ticker`. */
export function loadFixtureBody(ticker: FixtureTicker): unknown {
  const cached = bodies.get(ticker);
  if (cached !== undefined) return cached;
  const file = path.join(
    DEFAULT_SEC_FIXTURES_DIR,
    "companyfacts",
    `CIK${String(FIXTURE_CIKS[ticker]).padStart(10, "0")}.json`,
  );
  const body: unknown = JSON.parse(readFileSync(file, "utf8"));
  bodies.set(ticker, body);
  return body;
}
