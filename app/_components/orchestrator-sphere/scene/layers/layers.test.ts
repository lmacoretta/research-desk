import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as THREE from "three";

import { DEFAULT_SPHERE_CONFIG, type SphereConfig } from "../../config";
import { AMBIENT_KIND, DUST_COUNT, haloCount } from "../../geometry";
import { createAmbientLayer } from "./ambient";
import { createShellLayer } from "./shell";

/*
 * Las capas se pueden probar en Node: crear geometrÃ­as y materiales de Three
 * no necesita GPU (eso pasa reciÃ©n al dibujar). Estos tests cubren lo que la
 * spec pide de la CPU: un solo objeto de puntos por capa, uniforms que cambian
 * sin recrear la geometrÃ­a, y liberar lo que se reemplaza o se desmonta.
 */

const config = DEFAULT_SPHERE_CONFIG;

function withShell(patch: Partial<SphereConfig["shell"]>): SphereConfig {
  return { ...config, shell: { ...config.shell, ...patch } };
}

/** Cuenta los eventos `dispose` de un objeto de Three. */
function trackDispose(target: THREE.BufferGeometry | THREE.Material): () => number {
  let count = 0;
  target.addEventListener("dispose", () => count++);
  return () => count;
}

function shaderMaterial(points: THREE.Points): THREE.ShaderMaterial {
  const material = points.material;
  assert.ok(material instanceof THREE.ShaderMaterial);
  return material;
}

function uniformValue(points: THREE.Points, name: string): unknown {
  return shaderMaterial(points).uniforms[name].value;
}

describe("capa de cÃ¡scara", () => {
  it("es un solo THREE.Points con count puntos y mezcla aditiva", () => {
    const layer = createShellLayer();
    layer.setGeometry(config);
    assert.ok(layer.object instanceof THREE.Points);
    assert.equal(layer.object.geometry.getAttribute("position").count, config.shell.count);
    assert.ok(layer.object.material instanceof THREE.ShaderMaterial);
    assert.equal(layer.object.material.blending, THREE.AdditiveBlending);
    assert.equal(layer.object.material.depthWrite, false);
  });

  it("los cambios de config actualizan uniforms sin recrear la geometrÃ­a", () => {
    const layer = createShellLayer();
    layer.setGeometry(config);
    const geometry = layer.object.geometry;
    const disposed = trackDispose(geometry);

    layer.setConfig({
      ...withShell({ size: 3, brightness: 1.2, rimIntensity: 2 }),
      light: { ...config.light, angleDeg: 0 },
    });

    assert.equal(layer.object.geometry, geometry);
    assert.equal(disposed(), 0);
    assert.equal(uniformValue(layer.object, "uSize"), 3);
    assert.equal(uniformValue(layer.object, "uBrightness"), 1.2);
    assert.equal(uniformValue(layer.object, "uRimIntensity"), 2);
    // 0Â° = luz desde la derecha.
    const light = uniformValue(layer.object, "uLightDir");
    assert.ok(light instanceof THREE.Vector2);
    assert.ok(Math.abs(light.x - 1) < 1e-12 && Math.abs(light.y) < 1e-12);
  });

  it("la luz por defecto (135Â°) viene de arriba a la izquierda", () => {
    const layer = createShellLayer();
    layer.setConfig(config);
    const light = uniformValue(layer.object, "uLightDir");
    assert.ok(light instanceof THREE.Vector2);
    assert.ok(light.x < 0 && light.y > 0);
    assert.ok(Math.abs(light.length() - 1) < 1e-12);
  });

  for (const [label, next] of [
    ["count", withShell({ count: 1000 })],
    ["jitter", withShell({ jitter: 0.03 })],
    ["seed", { ...config, seed: 42 }],
  ] as const) {
    it(`cambiar ${label} recrea la geometrÃ­a y libera la anterior`, () => {
      const layer = createShellLayer();
      layer.setGeometry(config);
      const previous = layer.object.geometry;
      const disposed = trackDispose(previous);
      layer.setGeometry(next);
      assert.notEqual(layer.object.geometry, previous);
      assert.equal(disposed(), 1);
      assert.equal(layer.object.geometry.getAttribute("position").count, next.shell.count);
    });
  }

  it("dispose libera la geometrÃ­a y el material", () => {
    const layer = createShellLayer();
    layer.setGeometry(config);
    const geometryDisposed = trackDispose(layer.object.geometry);
    const materialDisposed = trackDispose(shaderMaterial(layer.object));
    layer.dispose();
    assert.equal(geometryDisposed(), 1);
    assert.equal(materialDisposed(), 1);
  });
});

describe("capa de ambiente", () => {
  it("halo y polvo van en un solo THREE.Points, con un tipo por partÃ­cula", () => {
    const layer = createAmbientLayer();
    layer.setGeometry(config);
    const geometry = layer.object.geometry;
    const total = haloCount(config.shell.haloDensity) + DUST_COUNT;
    assert.equal(geometry.getAttribute("position").count, total);
    assert.equal(geometry.getAttribute("aKind").count, total);
  });

  it("con haloDensity 0 no hay partÃ­culas de halo", () => {
    const layer = createAmbientLayer();
    layer.setGeometry(withShell({ haloDensity: 0 }));
    const kinds = layer.object.geometry.getAttribute("aKind");
    assert.equal(kinds.count, DUST_COUNT);
    for (let i = 0; i < kinds.count; i++) assert.equal(kinds.getX(i), AMBIENT_KIND.dust);
  });

  it("los cambios de brillo, tamaÃ±o y luz no recrean la geometrÃ­a", () => {
    const layer = createAmbientLayer();
    layer.setGeometry(config);
    const geometry = layer.object.geometry;
    layer.setConfig({ ...withShell({ size: 2.5, brightness: 0.1 }), light: { ...config.light, angleDeg: 270 } });
    assert.equal(layer.object.geometry, geometry);
    assert.equal(uniformValue(layer.object, "uBrightness"), 0.1);
  });

  it("cambiar haloDensity recrea la geometrÃ­a y libera la anterior", () => {
    const layer = createAmbientLayer();
    layer.setGeometry(config);
    const disposed = trackDispose(layer.object.geometry);
    layer.setGeometry(withShell({ haloDensity: 1 }));
    assert.equal(disposed(), 1);
  });
});
