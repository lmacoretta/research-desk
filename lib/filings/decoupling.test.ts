import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";

import { tickerSchema } from "@/lib/tools/ticker";
import { createSecFixtureSource } from "@/lib/filings/source/fixtures";
// Este archivo importa solo `lib/filings` y `lib/tools`: si la herramienta
// dependiera del agente, de Market Data o de la UI, esa dependencia
// aparecería acá.
import { createFilingsTools } from "@/lib/filings/tools";

/*
 * Tarea 5.2: la herramienta de Filings se usa sin cargar nada del agente ni
 * de Market Data, y ningún archivo de `lib/filings` importa de `lib/agents`,
 * `lib/market-data` ni `app/`. Mismo escáner que el de `lib/market-data`.
 */

const MODULE_DIR = path.join(process.cwd(), "lib", "filings");
const ROOT = process.cwd();
const FORBIDDEN = /^(lib\/agents|lib\/market-data|app)(\/|$)/;

// `from "…"`, `import("…")`, `require("…")` e `import "…"`.
const IMPORT_PATTERN =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

async function listSourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile() && /\.(ts|tsx|mts|js|mjs)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** Resuelve un specifier a una ruta relativa a la raíz del repo, si es local. */
function resolveLocal(specifier: string, fromFile: string): string | null {
  if (specifier.startsWith("@/")) return specifier.slice(2);
  if (specifier.startsWith(".")) {
    return path
      .relative(ROOT, path.resolve(path.dirname(fromFile), specifier))
      .split(path.sep)
      .join("/");
  }
  return null;
}

describe("filings module decoupling", () => {
  it("can use getFinancials without loading agent or market-data code", async () => {
    const tools = createFilingsTools(createSecFixtureSource(), {
      now: () => new Date("2026-12-09T15:00:00.000Z"),
    });
    assert.deepEqual(Object.keys(tools), ["getFinancials"]);
    assert.ok(tools.getFinancials.execute);
    const result = await tools.getFinancials.execute(
      {
        ticker: tickerSchema.parse("AMD"),
        metrics: ["revenue"],
        periodType: "quarter",
        fiscalYear: null,
        limit: 1,
      },
      { toolCallId: "call-1", messages: [], context: {} },
    );
    assert.equal(
      typeof result === "object" && result !== null && "ok" in result && result.ok,
      true,
    );
  });

  it("no file in lib/filings imports from lib/agents, lib/market-data or app/", async () => {
    // Este test se excluye: sus ejemplos del autotest son imports prohibidos.
    const self = path.join(MODULE_DIR, "decoupling.test.ts");
    const files = (await listSourceFiles(MODULE_DIR)).filter((file) => file !== self);
    assert.ok(files.some((file) => file.endsWith(`${path.sep}tools.ts`)), "expected lib/filings/tools.ts");

    const offenders: string[] = [];
    for (const file of files) {
      const text = await readFile(file, "utf8");
      for (const match of text.matchAll(IMPORT_PATTERN)) {
        const target = resolveLocal(match[1], file);
        if (target && FORBIDDEN.test(target)) {
          offenders.push(`${path.relative(ROOT, file)} → ${match[1]}`);
        }
      }
    }
    assert.deepEqual(offenders, []);
  });

  it("detects a forbidden import (self-check of the scanner)", () => {
    const fake = path.join(MODULE_DIR, "source", "x.ts");
    const samples = [
      'import { a } from "@/lib/agents/filings/definition";',
      'import { b } from "@/lib/market-data/schemas";',
      'import x from "../../market-data/tools";',
      'const m = await import("@/app/page");',
    ];
    for (const sample of samples) {
      const [match] = [...sample.matchAll(IMPORT_PATTERN)];
      assert.ok(match, sample);
      const target = resolveLocal(match[1], fake);
      assert.ok(target && FORBIDDEN.test(target), sample);
    }
  });
});
