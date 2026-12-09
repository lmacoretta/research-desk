/*
 * Ubicación de las tarjetas de pasos (Decisión 11 del design). Por ahora, el
 * radio de la esfera en pantalla y su inversa (la distancia de la cámara que
 * usa la escena); la ubicación sin superposición llega en la tarea 6.2. Todo
 * en píxeles del contenedor y sin tocar el DOM.
 */

/** Campo de visión vertical de la cámara de la escena, en grados. */
export const CAMERA_FOV_DEG = 30;

/**
 * Diámetro de la esfera en pantalla, como fracción del lado menor del
 * contenedor (Decisión 5: ~68 %, ajustado por el usuario el 2026-12-04; antes
 * era 40 %). Dónde van las tarjetas con una esfera tan grande se resuelve en la
 * tarea 6.2. Es la misma proporción que usa el fallback SVG.
 */
export const SPHERE_DIAMETER_FRACTION = 0.68;

export interface PerspectiveView {
  /** Radio de la esfera en unidades de la escena. */
  sphereRadius: number;
  /** Distancia de la cámara al centro de la esfera. */
  cameraDistance: number;
  /** Campo de visión vertical de la cámara, en grados. */
  fovDeg: number;
  /** Alto del contenedor en píxeles. */
  viewportHeight: number;
}

/**
 * Radio en píxeles del disco que ocupa la esfera en pantalla, con una cámara
 * en perspectiva que la mira de frente.
 *
 * El contorno visible es el cono tangente a la esfera desde la cámara: su
 * semiángulo es `asin(R / d)`. En pantalla, un ángulo `α` desde el centro cae
 * a `tan(α) / tan(fov/2)` de la mitad del alto. Por eso
 * `r_px = tan(asin(R/d)) / tan(fov/2) · h/2`. Es la misma fórmula que usa la
 * escena, para que tarjetas y esfera no se pisen.
 */
export function sphereScreenRadius(view: PerspectiveView): number {
  const { sphereRadius, cameraDistance, fovDeg, viewportHeight } = view;
  if (sphereRadius <= 0 || viewportHeight <= 0) return 0;
  if (cameraDistance <= sphereRadius) {
    throw new RangeError("La cámara tiene que estar fuera de la esfera.");
  }
  const halfFov = (fovDeg * Math.PI) / 360;
  const halfAngle = Math.asin(sphereRadius / cameraDistance);
  return (Math.tan(halfAngle) / Math.tan(halfFov)) * (viewportHeight / 2);
}

export interface CameraFit {
  sphereRadius: number;
  fovDeg: number;
  viewportWidth: number;
  viewportHeight: number;
  /** Diámetro buscado de la esfera, como fracción del lado menor. */
  diameterFraction: number;
}

/**
 * Distancia de la cámara al centro para que la esfera ocupe
 * `diameterFraction` del lado menor del contenedor. Es la inversa de
 * `sphereScreenRadius`: de `r_px = tan(asin(R/d)) / tan(fov/2) · h/2` se
 * despeja `d = R / sin(atan(r_px · tan(fov/2) / (h/2)))`.
 *
 * Con un contenedor sin tamaño (todavía sin layout) devuelve la distancia de
 * un contenedor cuadrado, para no dividir por cero.
 */
export function cameraDistanceForFit(fit: CameraFit): number {
  const { sphereRadius, fovDeg, diameterFraction } = fit;
  const sized = fit.viewportWidth > 0 && fit.viewportHeight > 0;
  const width = sized ? fit.viewportWidth : 1;
  const height = sized ? fit.viewportHeight : 1;
  const targetRadiusPx = (diameterFraction * Math.min(width, height)) / 2;
  const halfFov = (fovDeg * Math.PI) / 360;
  const tanHalfAngle = (targetRadiusPx * Math.tan(halfFov)) / (height / 2);
  return sphereRadius / Math.sin(Math.atan(tanHalfAngle));
}
