import * as THREE from "three";

import { hexToRgb01 } from "../../palette";

/*
 * Piezas comunes de las capas de partículas (Decisión 5 del design).
 *
 * Cada capa es un `THREE.Points` creado de forma imperativa (no con JSX de
 * R3F): así el `dispose()` queda explícito y se usan los tipos de `three`.
 * El componente de la escena solo llama a los métodos de la capa.
 */

/** Lo que cambia en cada cuadro y comparten todas las capas. */
export interface FrameInfo {
  /** Pixel ratio efectivo del renderer. */
  pixelRatio: number;
  /** Distancia de la cámara al centro de la esfera. */
  cameraDistance: number;
}

/** Interfaz común de una capa: el objeto que se monta y cómo liberarlo. */
export interface PointsLayer {
  readonly object: THREE.Points;
  setFrame(frame: FrameInfo): void;
  dispose(): void;
}

/**
 * Material de puntos con shaders propios: mezcla aditiva (los colores se
 * suman), sin escribir profundidad (si no, un punto taparía a los de atrás
 * aunque sea casi transparente) y transparente (para que use el alfa).
 */
export function createPointsMaterial(
  vertexShader: string,
  fragmentShader: string,
  uniforms: Record<string, THREE.IUniform>,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader,
    fragmentShader,
    uniforms,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    transparent: true,
  });
}

/**
 * Dirección de la luz en pantalla a partir del ángulo de la config: 0° =
 * derecha, 90° = arriba, 135° = arriba a la izquierda (como en un círculo
 * trigonométrico; `+y` es arriba en espacio de vista).
 */
export function setLightDirection(target: THREE.Vector2, angleDeg: number): void {
  const angle = (angleDeg * Math.PI) / 180;
  target.set(Math.cos(angle), Math.sin(angle));
}

/** Un color hex como `vec3` en sRGB (ver `hexToRgb01`). */
export function colorVector(hex: string): THREE.Vector3 {
  return new THREE.Vector3(...hexToRgb01(hex));
}

/** Geometría de puntos a partir de un `Float32Array` de posiciones `[x, y, z, …]`. */
export function pointsGeometry(positions: Float32Array): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  return geometry;
}
