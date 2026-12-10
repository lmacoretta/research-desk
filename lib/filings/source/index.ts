import "server-only";

import { getFilingsSourceKind, getSecEnv, type EnvSource } from "@/lib/env";
import { createSecFixtureSource } from "@/lib/filings/source/fixtures";
import { createSecSource } from "@/lib/filings/source/sec";
import type { FilingsSource } from "@/lib/filings/source/types";

export type {
  Cik,
  Company,
  FilingsProvider,
  FilingsSource,
  SourceResult,
  TickerMap,
} from "@/lib/filings/source/types";

/*
 * Punto único de elección de la fuente según `FILINGS_SOURCE` (`live` por
 * defecto, o `fixtures`).
 *
 * - `SEC_USER_AGENT` se exige solo en modo `live`: las evals con fixtures
 *   corren sin él. Si falta o no tiene nombre y email, lanza `EnvError` (que
 *   nombra la variable, sin su valor) antes de cualquier request.
 * - El entorno se inyecta para testear cada valor sin tocar `process.env`.
 */
export function getFilingsSource(env: EnvSource = process.env): FilingsSource {
  const kind = getFilingsSourceKind(env);
  switch (kind) {
    case "live":
      return createSecSource({ userAgent: getSecEnv(env).userAgent });
    case "fixtures":
      return createSecFixtureSource();
    default: {
      // Si se agrega un valor a FILINGS_SOURCES, TypeScript marca acá.
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}
