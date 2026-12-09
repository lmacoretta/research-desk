import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { CLOUD_GRADIENT, PALETTE } from "./palette";

/*
 * Los hex de la paleta están duplicados: los tokens `--accent-*` de
 * `globals.css` (para el DOM) y `palette.ts` (para los shaders). Este test
 * comprueba que no se separen.
 */

function readAccentTokens(): Record<string, string> {
  const css = readFileSync(path.join(process.cwd(), "app", "globals.css"), "utf8");
  const block = css.match(/\.dark\s*\{([^}]*)\}/);
  assert.ok(block, "globals.css tiene un bloque .dark");
  const tokens: Record<string, string> = {};
  for (const [, name, value] of block[1].matchAll(/--accent-([\w-]+):\s*([^;]+);/g)) {
    // `--accent-foreground` es el token de shadcn, no parte de la paleta.
    if (name !== "foreground") tokens[name] = value.trim().toLowerCase();
  }
  return tokens;
}

describe("paleta de la esfera", () => {
  it("palette.ts y los tokens --accent-* de globals.css tienen los mismos hex", () => {
    assert.deepEqual(readAccentTokens(), { ...PALETTE });
  });

  it("los hex son de 6 dígitos y en minúsculas", () => {
    for (const hex of Object.values(PALETTE)) assert.match(hex, /^#[0-9a-f]{6}$/);
  });

  it("el degradé de la nube va de amarillo a rojo anaranjado (spec)", () => {
    assert.deepEqual(CLOUD_GRADIENT, ["yellow", "gold", "amber", "orange", "red"]);
  });
});
