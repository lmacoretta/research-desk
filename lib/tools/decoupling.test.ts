import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";

/*
 * `lib/tools` es lo compartido entre las herramientas de todos los agentes
 * (Decisión 3 del design de add-filings-agent). No puede depender de ningún
 * dominio (`lib/market-data`, `lib/filings`), de los agentes ni de la UI: si
 * dependiera, una fuente quedaría acoplada a otra.
 */

const MODULE_DIR = path.join(process.cwd(), "lib", "tools");
const ROOT = process.cwd();
const FORBIDDEN = /^(lib\/market-data|lib\/filings|lib\/agents|app)(\/|$)/;

const IMPORT_PATTERN =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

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

describe("lib/tools decoupling", () => {
  it("no file in lib/tools imports from a domain module, lib/agents or app/", async () => {
    const self = path.join(MODULE_DIR, "decoupling.test.ts");
    const entries = await readdir(MODULE_DIR, { withFileTypes: true, recursive: true });
    const files = entries
      .filter((entry) => entry.isFile() && /\.(ts|tsx|mts|js|mjs)$/.test(entry.name))
      .map((entry) => path.join(entry.parentPath, entry.name))
      .filter((file) => file !== self);
    assert.ok(files.length > 0, "expected source files in lib/tools");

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
    const fake = path.join(MODULE_DIR, "x.ts");
    for (const sample of [
      'import { a } from "@/lib/market-data/schemas";',
      'import b from "../filings/periods";',
      'const c = await import("@/lib/agents/core/run");',
    ]) {
      const [match] = [...sample.matchAll(IMPORT_PATTERN)];
      assert.ok(match, sample);
      const target = resolveLocal(match[1], fake);
      assert.ok(target && FORBIDDEN.test(target), sample);
    }
  });
});
