import * as THREE from "three";

import type { SphereConfig } from "../../config";
import { shellPositions, shellVariation } from "../../geometry";
import { RIM_LIGHT, RIM_SHADE, SHELL_BASE } from "../../palette";
import { SHELL_FRAGMENT, SHELL_VERTEX } from "../shaders/shell";
import {
  colorVector,
  createPointsMaterial,
  type FrameInfo,
  pointsGeometry,
  type PointsLayer,
  setLightDirection,
} from "./common";

/*
 * Capa de la cáscara (Decisión 6 del design): un solo `THREE.Points` con la
 * red de Fibonacci de `geometry.ts`.
 *
 * - La geometría (las posiciones en la GPU) se crea de nuevo solo cuando
 *   cambia algo que mueve los puntos: `seed`, `shell.count` o `shell.jitter`.
 * - Todo lo demás (tamaño, brillo, contorno, luz, cuánta variación por
 *   punto) son uniforms: cambiarlos es escribir unos pocos números, sin tocar
 *   el buffer. Los números aleatorios de cada punto (`aRandom`) van con la
 *   geometría, porque dependen de `seed` y `count`.
 */

export type ShellGeometryInput = Pick<SphereConfig, "seed"> & {
  shell: Pick<SphereConfig["shell"], "count" | "jitter">;
};

export interface ShellLayer extends PointsLayer {
  setGeometry(input: ShellGeometryInput): void;
  setConfig(config: SphereConfig): void;
}

export function createShellLayer(): ShellLayer {
  // Un objeto por uniform: el material guarda la referencia, así que alcanza
  // con cambiar `.value` para que el próximo cuadro use el valor nuevo.
  const uniforms = {
    uSize: new THREE.Uniform(1),
    uBrightness: new THREE.Uniform(1),
    uRimIntensity: new THREE.Uniform(1),
    uRimPower: new THREE.Uniform(2.5),
    uShadeLevel: new THREE.Uniform(0.25),
    uSizeVariation: new THREE.Uniform(0),
    uBrightnessVariation: new THREE.Uniform(0),
    uLightDir: new THREE.Uniform(new THREE.Vector2(-Math.SQRT1_2, Math.SQRT1_2)),
    uBaseColor: new THREE.Uniform(colorVector(SHELL_BASE)),
    uLitColor: new THREE.Uniform(colorVector(RIM_LIGHT)),
    uShadeColor: new THREE.Uniform(colorVector(RIM_SHADE)),
    uPixelRatio: new THREE.Uniform(1),
    uRefDistance: new THREE.Uniform(10),
  };
  const material = createPointsMaterial(SHELL_VERTEX, SHELL_FRAGMENT, uniforms);
  // Arranca sin puntos; `setGeometry` pone los de la config.
  const object = new THREE.Points(new THREE.BufferGeometry(), material);
  object.name = "shell";

  return {
    object,

    setGeometry(input) {
      const geometry = pointsGeometry(shellPositions(input));
      // Dos números aleatorios por punto (itemSize 2), que el shader lee como `aRandom`.
      geometry.setAttribute("aRandom", new THREE.BufferAttribute(shellVariation(input), 2));
      const previous = object.geometry;
      object.geometry = geometry;
      // Libera el buffer viejo en la GPU (si no, queda ocupando memoria).
      previous.dispose();
    },

    setConfig(config) {
      uniforms.uSize.value = config.shell.size;
      uniforms.uBrightness.value = config.shell.brightness;
      uniforms.uRimIntensity.value = config.shell.rimIntensity;
      uniforms.uRimPower.value = config.shell.rimPower;
      uniforms.uShadeLevel.value = config.light.shadeLevel;
      uniforms.uSizeVariation.value = config.shell.sizeVariation;
      uniforms.uBrightnessVariation.value = config.shell.brightnessVariation;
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
