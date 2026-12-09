import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SIMPLEX_NOISE_3D } from "./noise";

/*
 * `noise.ts` es código de terceros (MIT): la licencia exige conservar el aviso
 * de copyright y de permiso. Que compila en WebGL 2 se verifica en el
 * navegador (no hay GPU en Node).
 */

function countMatches(source: string, pattern: RegExp): number {
  return [...source.matchAll(pattern)].length;
}

describe("simplex noise de webgl-noise", () => {
  it("conserva el aviso de copyright, el permiso de la licencia MIT y la fuente", () => {
    assert.ok(SIMPLEX_NOISE_3D.includes("Copyright (C) 2011 by Ashima Arts (Simplex noise)"));
    assert.ok(SIMPLEX_NOISE_3D.includes("Copyright (C) 2011-2016 by Stefan Gustavson"));
    assert.ok(SIMPLEX_NOISE_3D.includes("Permission is hereby granted, free of charge"));
    assert.ok(
      SIMPLEX_NOISE_3D.includes(
        "The above copyright notice and this permission notice shall be included in",
      ),
    );
    assert.ok(SIMPLEX_NOISE_3D.includes("https://github.com/stegu/webgl-noise"));
  });

  it("define las dos variantes de snoise y cada auxiliar una sola vez", () => {
    assert.equal(countMatches(SIMPLEX_NOISE_3D, /^float snoise\(vec3 v\)$/gm), 1);
    assert.equal(countMatches(SIMPLEX_NOISE_3D, /^float snoise\(vec3 v, out vec3 gradient\)$/gm), 1);
    assert.equal(countMatches(SIMPLEX_NOISE_3D, /^vec3 mod289\(vec3 x\)/gm), 1);
    assert.equal(countMatches(SIMPLEX_NOISE_3D, /^vec4 mod289\(vec4 x\)/gm), 1);
    assert.equal(countMatches(SIMPLEX_NOISE_3D, /^vec4 permute\(/gm), 1);
    assert.equal(countMatches(SIMPLEX_NOISE_3D, /^vec4 taylorInvSqrt\(/gm), 1);
  });
});
