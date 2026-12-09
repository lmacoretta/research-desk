import { POINT_SIZE_GLSL, ROUND_POINT_FRAGMENT } from "./points";

/*
 * Shaders de la cáscara (Decisión 6 del design; spec "Contorno iluminado de la
 * cáscara" y "Luz en espacio de vista").
 *
 * La cáscara está quieta: las posiciones no cambian nunca en la GPU. Lo único
 * que se calcula por punto es el color y el brillo, a partir de hacia dónde
 * mira el punto en la vista.
 */

/** Brillo del interior de la cáscara (de frente), antes de `brightness`. */
export const SHELL_BASE_LEVEL = 0.18;
/** Factor del hemisferio trasero: se ve a través de la esfera, más tenue. */
export const SHELL_BACK_LEVEL = 0.35;
/**
 * Brillo máximo de un punto con `brightnessVariation: 1`, relativo al promedio.
 * La distribución es `3·r²` (r uniforme en [0, 1)): su media es 1, la mayoría
 * de los puntos queda por debajo y unos pocos llegan a 3. Eso hace que
 * "chispee", como en la referencia.
 */
export const SHELL_SPARKLE_MAX = 3;

export const SHELL_VERTEX = /* glsl */ `
// Valores iguales para todos los puntos (uniforms). Los escribe la CPU:
// los de la config cuando cambia la config, y los del cuadro en cada cuadro.
uniform float uSize;          // tamaño del punto en px CSS (config.shell.size)
uniform float uBrightness;    // brillo general (config.shell.brightness)
uniform float uRimIntensity;  // cuánto suma el contorno (config.shell.rimIntensity)
uniform float uRimPower;      // exponente del Fresnel (config.shell.rimPower)
uniform float uShadeLevel;    // brillo del lado en sombra (config.light.shadeLevel)
uniform float uSizeVariation;       // config.shell.sizeVariation
uniform float uBrightnessVariation; // config.shell.brightnessVariation
uniform vec2  uLightDir;      // dirección de la luz en pantalla, normalizada
uniform vec3  uBaseColor;     // color del interior (blanco)
uniform vec3  uLitColor;      // contorno del lado de la luz (blanco amarillento)
uniform vec3  uShadeColor;    // contorno del lado opuesto (naranja)
uniform float uPixelRatio;    // píxeles físicos por píxel CSS
uniform float uRefDistance;   // distancia de la cámara al centro de la esfera

// Dos números aleatorios por punto (con seed), en [0, 1): x para el tamaño,
// y para el brillo. Son fijos; cuánto se notan lo deciden los uniforms.
in vec2 aRandom;

// Lo que este shader le pasa al fragment shader de cada punto.
out vec3 vColor;
out float vAlpha;

${POINT_SIZE_GLSL}

void main() {
  // Posición del punto en espacio de vista: con la cámara en el origen,
  // mirando hacia -z, +x a la derecha y +y arriba. modelViewMatrix lleva del
  // espacio del objeto (la esfera, radio 1) al de la cámara.
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);

  // La normal de una esfera centrada en el origen es la posición
  // normalizada. normalMatrix la gira a espacio de vista.
  vec3 n = normalize(normalMatrix * position);

  // Dirección del punto hacia la cámara. Con perspectiva no es siempre +z:
  // el contorno que se ve es donde la normal es perpendicular a esta
  // dirección, no donde n.z = 0.
  vec3 toCamera = normalize(-mvPosition.xyz);

  // facing: 1 = el punto mira de frente a la cámara, 0 = de costado (el
  // contorno), negativo = está en el hemisferio de atrás.
  float facing = dot(n, toCamera);

  // Fresnel: casi 0 de frente y 1 en el contorno. pow() lo concentra en el
  // borde (cuanto más alto el exponente, más fino).
  float rim = pow(1.0 - abs(facing), uRimPower);

  // Lado de la luz: proyección de la normal en la pantalla (n.xy) sobre la
  // dirección de la luz. 1 = del lado de la luz, -1 = del lado opuesto.
  // Se pasa a [0, 1] para usarlo como proporción de mezcla.
  float side = dot(n.xy, uLightDir) * 0.5 + 0.5;

  // Color del contorno: de naranja (lejos de la luz) a blanco amarillento
  // (hacia la luz), con una transición continua. mix(a, b, t) = a·(1-t) + b·t.
  vec3 rimColor = mix(uShadeColor, uLitColor, side);
  // El interior es blanco; el tono del contorno aparece a medida que el punto
  // se acerca al borde.
  vColor = mix(uBaseColor, rimColor, clamp(rim * 1.5, 0.0, 1.0));

  // El lado de la luz es el más brillante y el opuesto se desvanece hasta
  // uShadeLevel. smoothstep suaviza la caída: los costados (side = 0.5)
  // quedan a mitad de camino.
  float lightLevel = mix(uShadeLevel, 1.0, smoothstep(0.0, 1.0, side));

  // Hemisferio trasero atenuado, con una transición suave alrededor del
  // contorno (sin un corte visible).
  float back = mix(${SHELL_BACK_LEVEL.toFixed(2)}, 1.0, smoothstep(-0.15, 0.15, facing));

  // Brillo = base + contorno · intensidad (Decisión 6), por el lado de la luz,
  // el hemisferio y el brillo general. Con mezcla aditiva, el alfa es "cuánta
  // luz suma" este punto.
  float level = ${SHELL_BASE_LEVEL.toFixed(2)} + rim * uRimIntensity * lightLevel;

  // Variación por punto. Brillo: mezcla entre 1 (todos iguales) y 3·r², que
  // tiene media 1 pero deja la mayoría tenue y unos pocos muy brillantes.
  float sparkle = mix(1.0, ${SHELL_SPARKLE_MAX.toFixed(1)} * aRandom.y * aRandom.y, uBrightnessVariation);
  // Tamaño: entre (1 - v) y (1 + v) veces el tamaño de la config.
  float sizeFactor = 1.0 + uSizeVariation * (aRandom.x * 2.0 - 1.0);

  // Posición final en la pantalla (clip space) y tamaño del punto. Si el
  // punto es más chico que el mínimo, se dibuja más grande y "coverage" baja
  // su alfa para que aporte la misma luz.
  gl_Position = projectionMatrix * mvPosition;
  float coverage = setPointSize(uSize * sizeFactor, -mvPosition.z, uRefDistance, uPixelRatio);

  vAlpha = clamp(uBrightness * level * back * sparkle, 0.0, 1.0) * coverage;
}
`;

export const SHELL_FRAGMENT = ROUND_POINT_FRAGMENT;
