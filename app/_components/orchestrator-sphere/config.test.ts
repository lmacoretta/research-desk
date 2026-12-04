import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  CONTROL_DESCRIPTORS,
  DEFAULT_SPHERE_CONFIG,
  MAX_CONFIG_BYTES,
  parseSphereConfig,
  type ConfigPath,
  type ParseSphereConfigResult,
  type SphereConfig,
} from "./config";

/** Un JSON con un solo campo en `path`, por ejemplo `{"shell":{"count":5}}`. */
function jsonWith(path: string, value: unknown): string {
  const keys = path.split(".");
  let node: unknown = value;
  for (const key of keys.reverse()) node = { [key]: node };
  return JSON.stringify(node);
}

/** Rutas de todos los campos hoja de una config, como `"shell.count"`. */
function leafPaths(value: object, prefix = ""): string[] {
  return Object.entries(value).flatMap(([key, child]: [string, unknown]) =>
    typeof child === "object" && child !== null
      ? leafPaths(child, `${prefix}${key}.`)
      : [`${prefix}${key}`],
  );
}

function expectOk(result: ParseSphereConfigResult): SphereConfig {
  assert.ok(result.ok, result.ok ? "" : result.errors.join("\n"));
  return result.config;
}

function expectErrors(result: ParseSphereConfigResult, context = ""): string[] {
  assert.ok(!result.ok, `se esperaba un rechazo ${context}`.trim());
  return result.errors;
}

/** Comprueba que hay un error para cada ruta, y solo para esas. */
function assertErrorPaths(errors: string[], paths: string[]): void {
  assert.deepEqual(
    errors.map((e) => e.slice(0, e.indexOf(":"))).sort(),
    [...paths].sort(),
    errors.join("\n"),
  );
}

describe("parseSphereConfig: defaults", () => {
  it("un JSON vacío da los defaults, con version 1", () => {
    const config = expectOk(parseSphereConfig("{}"));
    assert.deepEqual(config, DEFAULT_SPHERE_CONFIG);
    assert.equal(config.version, 1);
  });

  it("un JSON parcial completa el resto con defaults (spec: solo el brillo de la nube)", () => {
    const config = expectOk(parseSphereConfig('{"cloud":{"brightness":1.2}}'));
    assert.deepEqual(config, {
      ...DEFAULT_SPHERE_CONFIG,
      cloud: { ...DEFAULT_SPHERE_CONFIG.cloud, brightness: 1.2 },
    });
  });

  it("los defaults respetan los rangos de los descriptores", () => {
    for (const d of CONTROL_DESCRIPTORS) {
      const value = valueAt(DEFAULT_SPHERE_CONFIG, d.path);
      assert.ok(value >= d.min && value <= d.max, `${d.path} = ${value} en [${d.min}, ${d.max}]`);
    }
  });
});

describe("parseSphereConfig: rechazos con la ruta de cada error", () => {
  it("cantidad negativa y campo desconocido: indica los dos problemas (spec)", () => {
    const errors = expectErrors(parseSphereConfig('{"shell":{"count":-1,"extra":1}}'));
    assertErrorPaths(errors, ["shell.count", "shell.extra"]);
    assert.ok(errors.some((e) => e === "shell.extra: campo desconocido"));
  });

  it("campo desconocido en la raíz", () => {
    const errors = expectErrors(parseSphereConfig('{"glow":1}'));
    assert.deepEqual(errors, ["glow: campo desconocido"]);
  });

  it("cloud.radius por encima del tope de 0.6", () => {
    const errors = expectErrors(parseSphereConfig(jsonWith("cloud.radius", 0.61)));
    assert.deepEqual(errors, ["cloud.radius: debe ser ≤ 0.6"]);
  });

  it("cloud.amplitude negativa", () => {
    const errors = expectErrors(parseSphereConfig(jsonWith("cloud.amplitude", -0.1)));
    assert.deepEqual(errors, ["cloud.amplitude: debe ser ≥ 0"]);
  });

  it("un entero con decimales", () => {
    const errors = expectErrors(parseSphereConfig(jsonWith("shell.count", 2600.5)));
    assert.deepEqual(errors, ["shell.count: se esperaba un número entero"]);
  });

  it("un tipo equivocado", () => {
    const errors = expectErrors(parseSphereConfig('{"cloud":{"drift":"0.1"}}'));
    assert.deepEqual(errors, ["cloud.drift: se esperaba un número"]);
  });

  it("version 2", () => {
    const errors = expectErrors(parseSphereConfig('{"version":2}'));
    assert.deepEqual(errors, ["version: solo se admite 1"]);
  });

  it("una raíz que no es un objeto", () => {
    for (const text of ["null", "[]", "3", '"hola"']) {
      assertErrorPaths(expectErrors(parseSphereConfig(text)), ["configuración"]);
    }
  });

  it("texto que no es JSON: error de formato", () => {
    for (const text of ["", "{shell:", "no es json", "{'a':1}"]) {
      assert.deepEqual(expectErrors(parseSphereConfig(text)), [
        "El texto no tiene formato JSON válido.",
      ]);
    }
  });

  it("acota la cantidad de errores listados", () => {
    const extra = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i]));
    const errors = expectErrors(parseSphereConfig(JSON.stringify(extra)));
    assert.equal(errors.length, 21);
    assert.equal(errors.at(-1), "…y 10 errores más.");
  });
});

describe("parseSphereConfig: límite de 64 KB", () => {
  it("acepta exactamente 64 KB y rechaza un byte más", () => {
    const atLimit = "{}" + " ".repeat(MAX_CONFIG_BYTES - 2);
    expectOk(parseSphereConfig(atLimit));
    const errors = expectErrors(parseSphereConfig(atLimit + " "));
    assert.deepEqual(errors, ["El texto supera el máximo de 64 KB."]);
  });

  it("mide bytes UTF-8, no caracteres", () => {
    // 33 000 caracteres "é" son 66 000 bytes: se rechaza por tamaño, no por formato.
    const text = `{"a":"${"é".repeat(33_000)}"}`;
    assert.ok(text.length < MAX_CONFIG_BYTES);
    assert.deepEqual(expectErrors(parseSphereConfig(text)), [
      "El texto supera el máximo de 64 KB.",
    ]);
  });
});

describe("ida y vuelta", () => {
  it("parse(JSON.stringify(defaults)) es igual a los defaults", () => {
    const config = expectOk(parseSphereConfig(JSON.stringify(DEFAULT_SPHERE_CONFIG)));
    assert.deepEqual(config, DEFAULT_SPHERE_CONFIG);
  });

  it("también con todos los campos en su mínimo y en su máximo", () => {
    for (const bound of ["min", "max"] as const) {
      let input: unknown = DEFAULT_SPHERE_CONFIG;
      for (const d of CONTROL_DESCRIPTORS) input = setAt(input, d.path, d[bound]);
      const config = expectOk(parseSphereConfig(JSON.stringify(input)));
      assert.deepEqual(expectOk(parseSphereConfig(JSON.stringify(config))), config);
      for (const d of CONTROL_DESCRIPTORS) assert.equal(valueAt(config, d.path), d[bound]);
    }
  });
});

describe("descriptores de controles", () => {
  it("hay exactamente un descriptor por campo numérico de la config", () => {
    const fields = leafPaths(DEFAULT_SPHERE_CONFIG).filter((p) => p !== "version");
    const described = CONTROL_DESCRIPTORS.map((d) => d.path);
    assert.deepEqual([...described].sort(), [...fields].sort());
    assert.equal(new Set(described).size, described.length, "sin duplicados");
  });

  it("cada descriptor acepta y rechaza lo mismo que el esquema", () => {
    for (const d of CONTROL_DESCRIPTORS) {
      expectOk(parseSphereConfig(jsonWith(d.path, d.min)));
      expectOk(parseSphereConfig(jsonWith(d.path, d.max)));
      assertErrorPaths(expectErrors(parseSphereConfig(jsonWith(d.path, d.min - d.step))), [d.path]);
      assertErrorPaths(expectErrors(parseSphereConfig(jsonWith(d.path, d.max + d.step))), [d.path]);

      if (d.integer) {
        // Un no entero dentro del rango se rechaza.
        const fractional = d.min + 0.5;
        assertErrorPaths(expectErrors(parseSphereConfig(jsonWith(d.path, fractional)), d.path), [
          d.path,
        ]);
      } else {
        // Un valor entre dos pasos del slider se acepta (el paso es del panel, no del esquema).
        expectOk(parseSphereConfig(jsonWith(d.path, d.min + d.step / 2)));
      }
    }
  });

  it("el paso divide el rango, así el slider llega justo al máximo", () => {
    for (const d of CONTROL_DESCRIPTORS) {
      const steps = (d.max - d.min) / d.step;
      assert.ok(Math.abs(steps - Math.round(steps)) < 1e-9, `${d.path}: ${steps} pasos`);
      assert.ok(d.step > 0 && d.min < d.max, d.path);
      if (d.integer) assert.ok(Number.isInteger(d.step), `${d.path}: paso entero`);
    }
  });

  it("cloud.radius tiene tope 0.6 y cloud.amplitude rango [0, 0.3]", () => {
    const byPath = new Map(CONTROL_DESCRIPTORS.map((d) => [d.path, d]));
    assert.equal(byPath.get("cloud.radius")?.max, 0.6);
    assert.equal(byPath.get("cloud.amplitude")?.min, 0);
    assert.equal(byPath.get("cloud.amplitude")?.max, 0.3);
  });
});

// ---------------------------------------------------------------------------
// Acceso por ruta, solo para los tests.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function valueAt(config: SphereConfig, path: ConfigPath): number {
  let node: unknown = config;
  for (const key of path.split(".")) {
    assert.ok(isRecord(node) && key in node, path);
    node = node[key];
  }
  assert.ok(typeof node === "number", path);
  return node;
}

/** Copia de `input` con `value` en `path`, sin mutar el original. */
function setAt(input: unknown, path: string, value: number): Record<string, unknown> {
  assert.ok(isRecord(input), path);
  const [head, ...rest] = path.split(".");
  if (rest.length === 0) return { ...input, [head]: value };
  return { ...input, [head]: setAt(input[head], rest.join("."), value) };
}
