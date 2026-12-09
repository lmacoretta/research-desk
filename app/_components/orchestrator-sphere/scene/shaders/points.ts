/*
 * Piezas de GLSL que comparten las capas de puntos (Decisión 5 del design).
 *
 * Three.js compila los `ShaderMaterial` como GLSL ES 3.00 (WebGL 2) y agrega
 * adelante las declaraciones que siempre hacen falta: las matrices
 * (`modelViewMatrix`, `projectionMatrix`, `normalMatrix`…) y el atributo
 * `position`. Con `glslVersion: THREE.GLSL3`, la salida del fragment shader la
 * declara cada shader (`out vec4 fragColor`).
 */

/** Tope del tamaño de un punto, en píxeles CSS (se multiplica por el `dpr`). */
export const MAX_POINT_SIZE_CSS = 12;

/**
 * Tamaño mínimo con el que se dibuja un punto, en píxeles físicos: un píxel.
 * Un punto más chico se dibuja de 1 px y se baja su alfa en proporción al
 * área (aporta la misma luz). La referencia usa puntos nítidos de ~1 px; con
 * un mínimo de 2 px se veían como manchitas blandas. Ojo: entre 1 y 2 px un
 * punto cubre 1 o 2 píxeles según dónde caiga (se ve como un guion), así que
 * conviene que `size` quede cerca de 1 o de 2, no en el medio.
 */
export const MIN_POINT_SIZE_PX = 1;

/**
 * Tamaño del punto en pantalla, con atenuación por distancia.
 *
 * `size` está en píxeles CSS para un punto a `refDistance` de la cámara (el
 * centro de la esfera). Más cerca se ve más grande, más lejos más chico, como
 * en una perspectiva real. Se multiplica por el pixel ratio para que se vea
 * igual en una pantalla de 1× y en una de 2×.
 *
 * Escribe `gl_PointSize` y devuelve el factor de cobertura (1 si el punto no
 * se agrandó), que se multiplica por el alfa.
 */
export const POINT_SIZE_GLSL = /* glsl */ `
float setPointSize(float size, float viewDepth, float refDistance, float pixelRatio) {
  // viewDepth es la distancia al plano de la cámara (positiva hacia adelante).
  float attenuated = size * refDistance / max(viewDepth, 0.001);
  // En píxeles físicos, con un tope en px CSS.
  float px = min(attenuated * pixelRatio, ${MAX_POINT_SIZE_CSS.toFixed(1)} * pixelRatio);
  float minPx = ${MIN_POINT_SIZE_PX.toFixed(1)};
  gl_PointSize = max(px, minPx);
  // Si se agrandó, el alfa baja en proporción al área (px² / minPx²).
  float ratio = min(px / minPx, 1.0);
  return ratio * ratio;
}
`;

/**
 * Fragment shader de un punto redondo con borde suave.
 *
 * WebGL dibuja cada punto como un cuadrado de `gl_PointSize` píxeles. El
 * fragment shader corre una vez por cada píxel de ese cuadrado, y
 * `gl_PointCoord` dice dónde cae el píxel dentro del cuadrado: (0, 0) en una
 * esquina y (1, 1) en la opuesta. Para que el punto sea redondo se descartan
 * los píxeles de fuera del círculo inscripto.
 */
export const ROUND_POINT_FRAGMENT = /* glsl */ `
// Color y opacidad que calculó el vertex shader para este punto. "in" en el
// fragment = "out" en el vertex: la GPU los pasa de uno a otro.
in vec3 vColor;
in float vAlpha;

// El color final del píxel (RGBA). Con mezcla aditiva, se suma
// color * alfa a lo que ya hay en el canvas.
out vec4 fragColor;

void main() {
  // De [0, 1] a [-1, 1]: el centro del punto queda en (0, 0).
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  // Distancia al centro, al cuadrado (más barato que length(); el círculo de
  // radio 1 es el mismo).
  float d2 = dot(c, c);
  // Fuera del círculo: el píxel no se dibuja.
  if (d2 > 1.0) discard;
  // Borde suave: opacidad 1 hasta la mitad del radio² y baja a 0 en el borde.
  // smoothstep(a, b, x) vale 0 antes de a, 1 después de b y una curva suave
  // en el medio; "1.0 -" lo invierte.
  float edge = 1.0 - smoothstep(0.35, 1.0, d2);
  fragColor = vec4(vColor, vAlpha * edge);
}
`;
