/*
 * Ubicación de las tarjetas de pasos (Decisión 11 del design). Por ahora solo
 * el radio de la esfera en pantalla; la ubicación sin superposición llega en
 * la tarea 6.2. Todo en píxeles del contenedor y sin tocar el DOM.
 */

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
