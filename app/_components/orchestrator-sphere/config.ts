import { z } from "zod";

/*
 * Configuración visual de la esfera (Decisión 13 del design de add-lab-sphere).
 *
 * Hay una sola fuente de verdad por campo:
 * - `RANGES`: etiqueta, mínimo, máximo, paso y si es entero. De acá salen el
 *   esquema zod (lo que acepta una importación) y los descriptores del panel
 *   del lab (lo que permite cada slider).
 * - `DEFAULTS`: los valores por defecto, como un JSON literal. Al cerrar el
 *   ajuste en el lab (tarea 8.2), acá se pega la configuración exportada.
 *
 * Los rangos son iniciales y se pueden ajustar. `cloud.radius` tiene un tope de
 * 0.6 en el esquema (no solo en el panel), así que el volumen base de la nube
 * siempre queda dentro del 75 % del radio de la cáscara; el shader recorta el
 * desplazamiento que agrega `cloud.amplitude` (Decisión 7).
 */

export const CONFIG_VERSION = 1;

/** Tamaño máximo del JSON que acepta `parseSphereConfig`, en bytes. */
export const MAX_CONFIG_BYTES = 64 * 1024;

interface NumberRange {
  label: string;
  min: number;
  max: number;
  step: number;
  integer: boolean;
}

const RANGES = {
  // Semilla del PRNG: la misma seed da la misma geometría.
  seed: { label: "Seed", min: 0, max: 9999, step: 1, integer: true },
  shell: {
    // Hasta 20 000: la referencia tiene una malla fina, de unos 12 000 puntos.
    count: { label: "Partículas", min: 500, max: 20000, step: 100, integer: true },
    // Tamaño del punto en píxeles CSS, antes de la atenuación por distancia.
    size: { label: "Tamaño", min: 0.5, max: 6, step: 0.1, integer: false },
    brightness: { label: "Brillo", min: 0, max: 2, step: 0.01, integer: false },
    rimIntensity: {
      label: "Intensidad del contorno",
      min: 0,
      max: 3,
      step: 0.05,
      integer: false,
    },
    // Exponente del Fresnel: más bajo = contorno más ancho; más alto = más fino.
    rimPower: { label: "Finura del contorno", min: 0.5, max: 6, step: 0.05, integer: false },
    // Variación aleatoria por partícula (con seed): 0 = todas iguales.
    // Tamaño: cada punto mide entre (1 − v) y (1 + v) veces `size`.
    sizeVariation: { label: "Variación de tamaño", min: 0, max: 0.9, step: 0.01, integer: false },
    // Brillo: mezcla entre "todos iguales" y una distribución sesgada (muchos
    // tenues y pocos muy brillantes, de 0 a 3 veces), que hace que "chispee".
    brightnessVariation: {
      label: "Variación de brillo",
      min: 0,
      max: 1,
      step: 0.01,
      integer: false,
    },
    // 0 = sin halo (spec "Halo y polvo de fondo").
    haloDensity: { label: "Densidad del halo", min: 0, max: 1, step: 0.01, integer: false },
    // Hasta dónde llega el halo, en radios de la cáscara.
    haloReach: { label: "Alcance del halo", min: 1.1, max: 1.8, step: 0.01, integer: false },
    // En fracciones del radio de la cáscara. Con muchos puntos, la red de
    // Fibonacci forma espirales visibles; un jitter cercano a la mitad de la
    // separación entre puntos las rompe.
    jitter: { label: "Irregularidad", min: 0, max: 0.08, step: 0.001, integer: false },
  },
  cloud: {
    count: { label: "Partículas", min: 1000, max: 20000, step: 500, integer: true },
    size: { label: "Tamaño", min: 0.5, max: 6, step: 0.1, integer: false },
    brightness: { label: "Brillo", min: 0, max: 2, step: 0.01, integer: false },
    // Avance de la fase del ruido por segundo; 0 = nube quieta.
    flowSpeed: { label: "Velocidad del flujo", min: 0, max: 2, step: 0.01, integer: false },
    noiseScale: { label: "Escala del ruido", min: 0.2, max: 5, step: 0.05, integer: false },
    drift: { label: "Deriva", min: 0, max: 1, step: 0.01, integer: false },
    // Desplazamiento por curl noise, en fracciones del radio de la cáscara.
    amplitude: { label: "Amplitud", min: 0, max: 0.3, step: 0.005, integer: false },
    // Radio del volumen base / radio de la cáscara. Tope de 0.6 (Decisión 7).
    radius: { label: "Radio del volumen", min: 0.2, max: 0.6, step: 0.01, integer: false },
  },
  light: {
    // Dirección de la luz en pantalla: 0° = derecha, 90° = arriba, 135° = arriba a la izquierda.
    angleDeg: { label: "Dirección de la luz (°)", min: 0, max: 360, step: 1, integer: false },
    // Brillo del lado opuesto a la luz, relativo al lado iluminado (1 = igual).
    shadeLevel: { label: "Brillo del lado en sombra", min: 0, max: 1, step: 0.01, integer: false },
  },
  cards: {
    lingerMs: {
      label: "Permanencia de la tarjeta (ms)",
      min: 0,
      max: 20000,
      step: 250,
      integer: true,
    },
    maxVisible: { label: "Tarjetas visibles", min: 1, max: 8, step: 1, integer: true },
  },
  render: {
    // Tope del device pixel ratio (spec "Presupuesto de rendimiento").
    maxDpr: { label: "Pixel ratio máximo", min: 1, max: 3, step: 0.25, integer: false },
  },
} as const satisfies {
  seed: NumberRange;
  shell: Record<string, NumberRange>;
  cloud: Record<string, NumberRange>;
  light: Record<string, NumberRange>;
  cards: Record<string, NumberRange>;
  render: Record<string, NumberRange>;
};

const DEFAULTS = {
  version: 1,
  seed: 7,
  shell: {
    count: 12000,
    size: 1,
    brightness: 1,
    rimIntensity: 3,
    rimPower: 2,
    sizeVariation: 0.5,
    brightnessVariation: 0.7,
    haloDensity: 0.85,
    haloReach: 1.4,
    jitter: 0.015,
  },
  cloud: {
    count: 9000,
    size: 1.4,
    brightness: 0.6,
    flowSpeed: 0.35,
    noiseScale: 1.6,
    drift: 0.15,
    amplitude: 0.12,
    radius: 0.45,
  },
  light: { angleDeg: 135, shadeLevel: 0.25 },
  cards: { lingerMs: 4000, maxVisible: 4 },
  render: { maxDpr: 2 },
};

/**
 * Un número con rango y default. Ojo: en zod 4, `.default()` devuelve el valor
 * sin validarlo. Por eso `DEFAULT_SPHERE_CONFIG` se obtiene parseando
 * `DEFAULTS` completo: un default fuera de rango falla al cargar el módulo.
 */
function numberField(range: NumberRange, fallback: number) {
  const base = z.number().min(range.min).max(range.max);
  return (range.integer ? base.int() : base).default(fallback);
}

/*
 * `z.strictObject` rechaza campos desconocidos en cada nivel. Los objetos
 * anidados usan `.prefault({})` y no `.default({})`: en zod 4, `.default({})`
 * devuelve `{}` tal cual, sin aplicar los defaults de sus campos; `.prefault`
 * parsea `{}` y así sí los aplica.
 */
export const sphereConfigSchema = z.strictObject({
  version: z.literal(CONFIG_VERSION).default(CONFIG_VERSION),
  seed: numberField(RANGES.seed, DEFAULTS.seed),
  shell: z
    .strictObject({
      count: numberField(RANGES.shell.count, DEFAULTS.shell.count),
      size: numberField(RANGES.shell.size, DEFAULTS.shell.size),
      brightness: numberField(RANGES.shell.brightness, DEFAULTS.shell.brightness),
      rimIntensity: numberField(RANGES.shell.rimIntensity, DEFAULTS.shell.rimIntensity),
      rimPower: numberField(RANGES.shell.rimPower, DEFAULTS.shell.rimPower),
      sizeVariation: numberField(RANGES.shell.sizeVariation, DEFAULTS.shell.sizeVariation),
      brightnessVariation: numberField(
        RANGES.shell.brightnessVariation,
        DEFAULTS.shell.brightnessVariation,
      ),
      haloDensity: numberField(RANGES.shell.haloDensity, DEFAULTS.shell.haloDensity),
      haloReach: numberField(RANGES.shell.haloReach, DEFAULTS.shell.haloReach),
      jitter: numberField(RANGES.shell.jitter, DEFAULTS.shell.jitter),
    })
    .prefault({}),
  cloud: z
    .strictObject({
      count: numberField(RANGES.cloud.count, DEFAULTS.cloud.count),
      size: numberField(RANGES.cloud.size, DEFAULTS.cloud.size),
      brightness: numberField(RANGES.cloud.brightness, DEFAULTS.cloud.brightness),
      flowSpeed: numberField(RANGES.cloud.flowSpeed, DEFAULTS.cloud.flowSpeed),
      noiseScale: numberField(RANGES.cloud.noiseScale, DEFAULTS.cloud.noiseScale),
      drift: numberField(RANGES.cloud.drift, DEFAULTS.cloud.drift),
      amplitude: numberField(RANGES.cloud.amplitude, DEFAULTS.cloud.amplitude),
      radius: numberField(RANGES.cloud.radius, DEFAULTS.cloud.radius),
    })
    .prefault({}),
  light: z
    .strictObject({
      angleDeg: numberField(RANGES.light.angleDeg, DEFAULTS.light.angleDeg),
      shadeLevel: numberField(RANGES.light.shadeLevel, DEFAULTS.light.shadeLevel),
    })
    .prefault({}),
  cards: z
    .strictObject({
      lingerMs: numberField(RANGES.cards.lingerMs, DEFAULTS.cards.lingerMs),
      maxVisible: numberField(RANGES.cards.maxVisible, DEFAULTS.cards.maxVisible),
    })
    .prefault({}),
  render: z
    .strictObject({
      maxDpr: numberField(RANGES.render.maxDpr, DEFAULTS.render.maxDpr),
    })
    .prefault({}),
});

export type SphereConfig = z.output<typeof sphereConfigSchema>;

/**
 * Valores por defecto, validados con el mismo esquema: si `DEFAULTS` tuviera
 * un valor fuera de rango o un campo que el esquema no conoce, este `parse`
 * lanzaría al importar el módulo (y fallarían todos los tests).
 */
export const DEFAULT_SPHERE_CONFIG: SphereConfig = sphereConfigSchema.parse(DEFAULTS);

// ---------------------------------------------------------------------------
// Descriptores de controles del panel del lab.

type ConfigSection = "shell" | "cloud" | "light" | "cards" | "render";

/** Ruta de un campo numérico de la configuración, como `"shell.count"`. */
export type ConfigPath =
  | "seed"
  | { [S in ConfigSection]: `${S}.${keyof SphereConfig[S] & string}` }[ConfigSection];

/** Grupos del panel (tarea 4.2). */
export type ControlGroup = "shell" | "cloud" | "light" | "advanced";

export interface ControlDescriptor extends NumberRange {
  path: ConfigPath;
  group: ControlGroup;
}

function control(path: ConfigPath, group: ControlGroup, range: NumberRange): ControlDescriptor {
  return { path, group, ...range };
}

/**
 * Un descriptor por campo numérico, en el orden del panel. Los rangos son los
 * mismos objetos que usa el esquema; `config.test.ts` comprueba que cada
 * descriptor acepta y rechaza lo mismo que el esquema y que no falta ninguno.
 */
export const CONTROL_DESCRIPTORS: readonly ControlDescriptor[] = [
  control("shell.count", "shell", RANGES.shell.count),
  control("shell.size", "shell", RANGES.shell.size),
  control("shell.brightness", "shell", RANGES.shell.brightness),
  control("shell.rimIntensity", "shell", RANGES.shell.rimIntensity),
  control("shell.rimPower", "shell", RANGES.shell.rimPower),
  control("shell.sizeVariation", "shell", RANGES.shell.sizeVariation),
  control("shell.brightnessVariation", "shell", RANGES.shell.brightnessVariation),
  control("shell.haloDensity", "shell", RANGES.shell.haloDensity),
  control("shell.haloReach", "shell", RANGES.shell.haloReach),
  control("shell.jitter", "shell", RANGES.shell.jitter),
  control("cloud.count", "cloud", RANGES.cloud.count),
  control("cloud.size", "cloud", RANGES.cloud.size),
  control("cloud.brightness", "cloud", RANGES.cloud.brightness),
  control("cloud.flowSpeed", "cloud", RANGES.cloud.flowSpeed),
  control("cloud.noiseScale", "cloud", RANGES.cloud.noiseScale),
  control("cloud.drift", "cloud", RANGES.cloud.drift),
  control("cloud.amplitude", "cloud", RANGES.cloud.amplitude),
  control("cloud.radius", "cloud", RANGES.cloud.radius),
  control("light.angleDeg", "light", RANGES.light.angleDeg),
  control("light.shadeLevel", "light", RANGES.light.shadeLevel),
  control("seed", "advanced", RANGES.seed),
  control("cards.lingerMs", "advanced", RANGES.cards.lingerMs),
  control("cards.maxVisible", "advanced", RANGES.cards.maxVisible),
  control("render.maxDpr", "advanced", RANGES.render.maxDpr),
];

// ---------------------------------------------------------------------------
// Importación.

export type ParseSphereConfigResult =
  | { ok: true; config: SphereConfig }
  | { ok: false; errors: string[] };

/** Tope de errores que se listan, para no inundar el panel con un JSON muy roto. */
const MAX_ERRORS = 20;

const EXPECTED_TYPE: Record<string, string> = {
  number: "un número",
  int: "un número entero",
  object: "un objeto",
};

function formatPath(path: readonly PropertyKey[]): string {
  return path.length === 0 ? "configuración" : path.map(String).join(".");
}

/** Un issue de zod → uno o más mensajes en español con la ruta del campo. */
function describeIssue(issue: z.core.$ZodIssue): string[] {
  const at = formatPath(issue.path);
  switch (issue.code) {
    case "unrecognized_keys":
      return issue.keys.map((key) => `${formatPath([...issue.path, key])}: campo desconocido`);
    case "too_small":
      return [`${at}: debe ser ${issue.inclusive ? "≥" : ">"} ${String(issue.minimum)}`];
    case "too_big":
      return [`${at}: debe ser ${issue.inclusive ? "≤" : "<"} ${String(issue.maximum)}`];
    case "invalid_type":
      return [`${at}: se esperaba ${EXPECTED_TYPE[issue.expected] ?? issue.expected}`];
    case "invalid_value":
      return [`${at}: solo se admite ${issue.values.map(String).join(" o ")}`];
    default:
      return [`${at}: valor no válido`];
  }
}

/**
 * Valida un JSON de configuración (importación del lab). Los campos faltantes
 * toman su default; los desconocidos, fuera de rango o de otro tipo se
 * rechazan, y cada error lleva la ruta del campo (`shell.count: …`). Nunca
 * lanza: el texto viene del usuario.
 */
export function parseSphereConfig(text: string): ParseSphereConfigResult {
  // Se mide en bytes UTF-8, antes de parsear, para no procesar textos enormes.
  if (new TextEncoder().encode(text).byteLength > MAX_CONFIG_BYTES) {
    return { ok: false, errors: [`El texto supera el máximo de ${MAX_CONFIG_BYTES / 1024} KB.`] };
  }

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, errors: ["El texto no tiene formato JSON válido."] };
  }

  const result = sphereConfigSchema.safeParse(data);
  if (result.success) return { ok: true, config: result.data };

  const errors = result.error.issues.flatMap(describeIssue);
  if (errors.length <= MAX_ERRORS) return { ok: false, errors };
  return {
    ok: false,
    errors: [...errors.slice(0, MAX_ERRORS), `…y ${errors.length - MAX_ERRORS} errores más.`],
  };
}
