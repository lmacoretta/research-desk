import type { SphereConfig } from "./config";

/*
 * Posiciones de las partículas de cada capa (Decisiones 6 y 7 del design).
 *
 * Todo es puro y determinista: la misma `seed` da los mismos puntos, en el
 * navegador y en Node (así el fallback SVG del servidor coincide con el del
 * cliente, y los tests pueden comparar). Las posiciones van en un
 * `Float32Array` plano `[x0, y0, z0, x1, y1, z1, …]`, el formato que después
 * recibe un `THREE.BufferAttribute` sin copiar nada.
 *
 * Coordenadas: radio de la cáscara = `SHELL_RADIUS` (1), centro en el origen,
 * `+x` a la derecha, `+y` arriba y `+z` hacia la cámara.
 */

export const SHELL_RADIUS = 1;

/**
 * Borde interno de la banda del halo, en múltiplos del radio de la cáscara
 * (Decisión 6). El externo es `config.shell.haloReach`: las partículas
 * lejanas son pocas y el shader las desvanece.
 */
export const HALO_INNER = 1.02;

/**
 * Halo con `haloDensity: 1`; con 0 no hay halo. Rodea toda la esfera, y el
 * shader oculta buena parte del lado en sombra: por eso son tantas.
 */
export const HALO_MAX_COUNT = 3000;

/** Polvo de fondo: fijo, no configurable. */
export const DUST_COUNT = 400;

// Cada capa usa su propia secuencia aleatoria, derivada de la seed global,
// para que cambiar la cantidad de una capa no mueva los puntos de otra.
const LAYER_SALT = {
  shell: 0x5eed1,
  shellVariation: 0x5a11d,
  cloud: 0xc10d2,
  halo: 0x4a103,
  dust: 0xd0574,
  ambientVariation: 0xa4b1e,
} as const;

/**
 * PRNG mulberry32: 32 bits de estado, rápido y suficiente para posiciones
 * (no es criptográfico). Devuelve números en [0, 1).
 */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function layerRandom(seed: number, layer: keyof typeof LAYER_SALT): () => number {
  return createRandom(Math.imul(seed + 1, 0x9e3779b1) ^ LAYER_SALT[layer]);
}

/** Normal estándar (media 0, desvío 1) por Box-Muller. */
function gaussian(random: () => number): number {
  const u = 1 - random(); // (0, 1]: evita log(0)
  const v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * Cáscara: red de Fibonacci (espiral áurea) con jitter.
 *
 * La red pone el punto `i` a la altura `y = 1 - 2(i + 0.5)/n` (alturas
 * equiespaciadas = áreas iguales, por el teorema de Arquímedes) y lo gira
 * `i` veces el ángulo áureo. Así no hay polos densos como en una grilla de
 * latitud y longitud.
 *
 * El jitter mueve cada punto hasta `jitter · R` en el plano tangente (la
 * irregularidad que se ve) y hasta `jitter/4 · R` en dirección radial, así que
 * la distancia al centro queda en `R ± jitter · R`.
 */
export function shellPositions(
  config: Pick<SphereConfig, "seed"> & { shell: Pick<SphereConfig["shell"], "count" | "jitter"> },
): Float32Array {
  const { count, jitter } = config.shell;
  const random = layerRandom(config.seed, "shell");
  const out = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * (i + 0.5)) / count;
    const ring = Math.sqrt(1 - y * y);
    const theta = i * GOLDEN_ANGLE;
    const n = [Math.cos(theta) * ring, y, Math.sin(theta) * ring];

    // Base ortonormal del plano tangente en `n`: t1 = normalize(n × eje), t2 = n × t1.
    const axis = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const t1 = normalize(cross(n, axis));
    const t2 = cross(n, t1);

    const angle = 2 * Math.PI * random();
    const tangential = jitter * Math.sqrt(random()); // uniforme en el disco de radio `jitter`
    // Radial más chico que el tangencial: el tangencial rompe el patrón en
    // espiral de la red, y el radial, si es grande, desdibuja el contorno.
    const radial = (random() * 2 - 1) * (jitter / 4);

    const a = tangential * Math.cos(angle);
    const b = tangential * Math.sin(angle);
    const p = n.map((c, k) => c + a * t1[k] + b * t2[k]);
    // Se reproyecta a la esfera y se aplica el desplazamiento radial.
    const scale = (SHELL_RADIUS * (1 + radial)) / Math.hypot(p[0], p[1], p[2]);
    out[i * 3] = p[0] * scale;
    out[i * 3 + 1] = p[1] * scale;
    out[i * 3 + 2] = p[2] * scale;
  }
  return out;
}

/**
 * Nube: volumen base de la nube interior. Una gaussiana achatada en `y`
 * (más ancha que alta), recortada a `cloud.radius · R`. El movimiento por curl
 * noise se suma después, en el vertex shader (Decisión 7).
 */
export function cloudPositions(
  config: Pick<SphereConfig, "seed"> & { cloud: Pick<SphereConfig["cloud"], "count" | "radius"> },
): Float32Array {
  const { count, radius } = config.cloud;
  const maxR = radius * SHELL_RADIUS;
  const sigma = [0.45 * maxR, 0.32 * maxR, 0.45 * maxR];
  const random = layerRandom(config.seed, "cloud");
  const out = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    let p = [0, 0, 0];
    // Muestreo por rechazo: se descarta lo que cae fuera de la esfera de radio
    // `maxR` (≈ 10 % de los intentos). Con un tope de intentos, por las dudas,
    // el último se lleva hacia adentro.
    for (let attempt = 0; attempt < 32; attempt++) {
      p = sigma.map((s) => s * gaussian(random));
      if (Math.hypot(p[0], p[1], p[2]) <= maxR) break;
    }
    const length = Math.hypot(p[0], p[1], p[2]);
    if (length > maxR) {
      const scale = (maxR * random()) / length;
      p = p.map((c) => c * scale);
    }
    // Float32 redondea: se achica un poco para que el recorte valga también en 32 bits.
    out[i * 3] = p[0] * 0.9999;
    out[i * 3 + 1] = p[1] * 0.9999;
    out[i * 3 + 2] = p[2] * 0.9999;
  }
  return out;
}

/**
 * Variación por partícula de la cáscara: dos números en [0, 1) por punto, el
 * primero para el tamaño y el segundo para el brillo. Dependen solo de `seed`
 * y `count`; cuánto se nota la variación lo deciden uniforms
 * (`sizeVariation`, `brightnessVariation`), así que ajustarla no rearma nada.
 */
export function shellVariation(
  config: Pick<SphereConfig, "seed"> & { shell: Pick<SphereConfig["shell"], "count"> },
): Float32Array {
  const random = layerRandom(config.seed, "shellVariation");
  const out = new Float32Array(config.shell.count * 2);
  for (let i = 0; i < out.length; i++) out[i] = random();
  return out;
}

export type HaloInput = Pick<SphereConfig, "seed"> & {
  shell: Pick<SphereConfig["shell"], "haloDensity" | "haloReach">;
};

/**
 * Halo: partículas sueltas alrededor de todo el contorno, en la banda de
 * `HALO_INNER` a `haloReach` veces el radio (cerca del plano `z = 0`, que es el
 * borde visto desde la cámara).
 *
 * - Ángulo: parejo en los 360°. Que sea más denso del lado de la luz lo decide
 *   el shader (ver `ambientBuffers`), así sigue a la luz sin rearmar nada.
 * - Radio: más denso cerca del borde de la esfera (`u²` concentra los valores
 *   cerca de 0). El shader además baja el brillo al alejarse.
 */
export function haloPositions(config: HaloInput): Float32Array {
  const count = haloCount(config.shell.haloDensity);
  const outer = config.shell.haloReach;
  const random = layerRandom(config.seed, "halo");
  const out = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const phi = 2 * Math.PI * random();
    // Poca profundidad: un punto muy adelante o atrás se proyecta dentro del disco.
    const depth = gaussian(random) * 0.08;
    const dir = normalize([Math.cos(phi), Math.sin(phi), depth]);
    const u = random();
    const r = SHELL_RADIUS * (HALO_INNER + (outer - HALO_INNER) * u * u);
    out[i * 3] = dir[0] * r;
    out[i * 3 + 1] = dir[1] * r;
    out[i * 3 + 2] = dir[2] * r;
  }
  return out;
}

export function haloCount(haloDensity: number): number {
  return Math.round(haloDensity * HALO_MAX_COUNT);
}

/** Polvo: puntos muy tenues en un volumen detrás de la esfera. */
export function dustPositions(config: Pick<SphereConfig, "seed">): Float32Array {
  const random = layerRandom(config.seed, "dust");
  const out = new Float32Array(DUST_COUNT * 3);
  for (let i = 0; i < DUST_COUNT; i++) {
    out[i * 3] = (random() * 2 - 1) * 4;
    out[i * 3 + 1] = (random() * 2 - 1) * 2.5;
    out[i * 3 + 2] = -1.5 - random() * 3;
  }
  return out;
}

/** Valor del atributo `aKind` de la capa de ambiente, por tipo de partícula. */
export const AMBIENT_KIND = { halo: 0, dust: 1 } as const;

export interface AmbientBuffers {
  /** Posiciones: primero el halo, después el polvo. */
  positions: Float32Array;
  /** Un valor de `AMBIENT_KIND` por partícula. */
  kinds: Float32Array;
  /**
   * Un número en [0, 1) por partícula. En el halo es su umbral de
   * visibilidad: el shader la muestra si queda por debajo de la densidad de su
   * lado (alta hacia la luz, baja en la sombra).
   */
  randoms: Float32Array;
}

/**
 * Capa de ambiente: halo y polvo en un solo buffer (un solo draw call), con un
 * atributo que dice de qué tipo es cada partícula, así el shader las pinta
 * distinto. Con `haloDensity: 0` solo queda el polvo.
 */
export function ambientBuffers(config: HaloInput): AmbientBuffers {
  const halo = haloPositions(config);
  const dust = dustPositions(config);
  const positions = new Float32Array(halo.length + dust.length);
  positions.set(halo, 0);
  positions.set(dust, halo.length);

  const haloTotal = halo.length / 3;
  const total = haloTotal + DUST_COUNT;
  const kinds = new Float32Array(total);
  kinds.fill(AMBIENT_KIND.halo, 0, haloTotal);
  kinds.fill(AMBIENT_KIND.dust, haloTotal);

  const random = layerRandom(config.seed, "ambientVariation");
  const randoms = new Float32Array(total);
  for (let i = 0; i < total; i++) randoms[i] = random();
  return { positions, kinds, randoms };
}

function cross(a: readonly number[], b: readonly number[]): number[] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(v: readonly number[]): number[] {
  const length = Math.hypot(v[0], v[1], v[2]);
  return v.map((c) => c / length);
}
