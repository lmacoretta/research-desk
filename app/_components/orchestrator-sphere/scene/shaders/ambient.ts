import { AMBIENT_KIND, HALO_INNER } from "../../geometry";
import { POINT_SIZE_GLSL, ROUND_POINT_FRAGMENT } from "./points";

/*
 * Shaders de la capa de ambiente (Decisión 6; spec "Halo y polvo de fondo").
 * Halo y polvo van en una sola geometría (un draw call); el atributo `aKind`
 * dice de qué tipo es cada partícula.
 */

/** Opacidad máxima del halo, antes de `shell.brightness`. */
export const HALO_LEVEL = 1;
/**
 * Proporción de partículas del halo que se ven en el lado opuesto a la luz.
 * Hacia la luz se ven todas; en el medio, una transición suave.
 */
export const HALO_SHADE_DENSITY = 0.12;
/** Opacidad del polvo: muy tenue y fija (no depende de la config). */
export const DUST_LEVEL = 0.1;
/** Tamaño del polvo relativo a `shell.size`. */
export const DUST_SIZE_FACTOR = 0.8;

export const AMBIENT_VERTEX = /* glsl */ `
uniform float uSize;
uniform float uBrightness;
uniform vec2  uLightDir;
uniform vec3  uLitColor;
uniform vec3  uShadeColor;
uniform vec3  uDustColor;
uniform float uHaloReach;     // borde externo del halo, en radios (config.shell.haloReach)
uniform float uPixelRatio;
uniform float uRefDistance;

// Atributos por partícula (un valor por vértice, como "position"):
// aKind: ${AMBIENT_KIND.halo}.0 = halo, ${AMBIENT_KIND.dust}.0 = polvo.
// aRandom: un número en [0, 1), fijo por partícula (con seed).
in float aKind;
in float aRandom;

out vec3 vColor;
out float vAlpha;

${POINT_SIZE_GLSL}

void main() {
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;

  // Los floats de un atributo llegan exactos (0.0 o 1.0), pero se compara con
  // un umbral por costumbre: nunca se compara un float con ==.
  bool isDust = aKind > 0.5;

  if (isDust) {
    // Polvo: casi invisible, un poco más chico y del mismo color en toda el área.
    vColor = uDustColor;
    float coverage = setPointSize(uSize * ${DUST_SIZE_FACTOR.toFixed(2)}, -mvPosition.z, uRefDistance, uPixelRatio);
    vAlpha = ${DUST_LEVEL.toFixed(2)} * coverage;
  } else {
    // Halo: toma el tono del contorno según el lado de la luz, igual que la
    // cáscara. La cámara está sobre el eje de la esfera, así que en vista el
    // centro de la esfera cae en x = y = 0, y mvPosition.xy es la dirección
    // del punto en la pantalla (el halo nunca está en el centro: no es (0, 0)).
    vec2 dir = normalize(mvPosition.xy);
    float side = dot(dir, uLightDir) * 0.5 + 0.5;
    vColor = mix(uShadeColor, uLitColor, side);
    float coverage = setPointSize(uSize, -mvPosition.z, uRefDistance, uPixelRatio);

    // Más denso hacia la luz: la partícula se ve solo si su número aleatorio
    // queda por debajo de la densidad de su lado (todas hacia la luz, pocas en
    // la sombra). step(a, b) vale 1 si b >= a. Como depende de uLightDir, al
    // girar la luz el halo la sigue sin rearmar la geometría.
    float density = mix(${HALO_SHADE_DENSITY.toFixed(2)}, 1.0, side * side);
    float visible = step(aRandom, density);

    // Se desvanece al alejarse de la esfera: 0 en el borde interno de la
    // banda, 1 en el externo (uHaloReach). length(position) es la distancia
    // al centro en radios (la esfera mide 1). La caída es lineal: con una
    // cuadrática, las partículas de la mitad de afuera casi no se veían.
    float away = clamp((length(position) - ${HALO_INNER.toFixed(2)}) / max(uHaloReach - ${HALO_INNER.toFixed(2)}, 0.001), 0.0, 1.0);
    float fade = 1.0 - away;

    vAlpha = clamp(uBrightness * ${HALO_LEVEL.toFixed(2)} * mix(0.5, 1.0, side) * fade, 0.0, 1.0) * visible * coverage;
  }
}
`;

export const AMBIENT_FRAGMENT = ROUND_POINT_FRAGMENT;
