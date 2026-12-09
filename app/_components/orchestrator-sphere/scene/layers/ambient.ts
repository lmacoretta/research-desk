import * as THREE from "three";

import type { SphereConfig } from "../../config";
import { ambientBuffers, type HaloInput } from "../../geometry";
import { RIM_LIGHT, RIM_SHADE, SHELL_BASE } from "../../palette";
import { AMBIENT_FRAGMENT, AMBIENT_VERTEX } from "../shaders/ambient";
import {
  colorVector,
  createPointsMaterial,
  type FrameInfo,
  pointsGeometry,
  type PointsLayer,
  setLightDirection,
} from "./common";

/*
 * Capa de ambiente (Decisión 6 del design): halo y polvo en un solo
 * `THREE.Points` (un draw call). El atributo `aKind` marca el tipo de cada
 * partícula. La geometría se recrea solo si cambia `seed`, `shell.haloDensity`
 * (cuántas partículas de halo hay) o `shell.haloReach` (hasta dónde llegan).
 */

export type AmbientGeometryInput = HaloInput;

export interface AmbientLayer extends PointsLayer {
  setGeometry(input: AmbientGeometryInput): void;
  setConfig(config: SphereConfig): void;
}

export function createAmbientLayer(): AmbientLayer {
  const uniforms = {
    uSize: new THREE.Uniform(1),
    uBrightness: new THREE.Uniform(1),
    uLightDir: new THREE.Uniform(new THREE.Vector2(-Math.SQRT1_2, Math.SQRT1_2)),
    uLitColor: new THREE.Uniform(colorVector(RIM_LIGHT)),
    uShadeColor: new THREE.Uniform(colorVector(RIM_SHADE)),
    uDustColor: new THREE.Uniform(colorVector(SHELL_BASE)),
    uHaloReach: new THREE.Uniform(1.4),
    uPixelRatio: new THREE.Uniform(1),
    uRefDistance: new THREE.Uniform(10),
  };
  const material = createPointsMaterial(AMBIENT_VERTEX, AMBIENT_FRAGMENT, uniforms);
  const object = new THREE.Points(new THREE.BufferGeometry(), material);
  object.name = "ambient";

  return {
    object,

    setGeometry(input) {
      const { positions, kinds, randoms } = ambientBuffers(input);
      const geometry = pointsGeometry(positions);
      // Un número por partícula (itemSize 1), que el shader lee como `aKind`.
      geometry.setAttribute("aKind", new THREE.BufferAttribute(kinds, 1));
      geometry.setAttribute("aRandom", new THREE.BufferAttribute(randoms, 1));
      const previous = object.geometry;
      object.geometry = geometry;
      previous.dispose();
    },

    setConfig(config) {
      uniforms.uSize.value = config.shell.size;
      uniforms.uBrightness.value = config.shell.brightness;
      uniforms.uHaloReach.value = config.shell.haloReach;
      setLightDirection(uniforms.uLightDir.value, config.light.angleDeg);
    },

    setFrame(frame: FrameInfo) {
      uniforms.uPixelRatio.value = frame.pixelRatio;
      uniforms.uRefDistance.value = frame.cameraDistance;
    },

    dispose() {
      object.geometry.dispose();
      material.dispose();
    },
  };
}
