/*
 * Paleta cálida de la esfera (spec orchestrator-sphere, "Color de la nube según
 * la posición en pantalla"). Los shaders no pueden leer variables CSS, así que
 * los hex se repiten acá. Son los mismos que los tokens `--accent-*` de
 * `app/globals.css`, y `palette.test.ts` comprueba que coinciden.
 */

export const PALETTE = {
  yellow: "#f9d74f",
  gold: "#f6c93a",
  amber: "#f5a934",
  orange: "#ec7a2b",
  red: "#e4572a",
} as const;

export type PaletteColor = keyof typeof PALETTE;

/**
 * Contorno de la cáscara (spec "Contorno iluminado de la cáscara"): blanco con
 * un leve tinte amarillo del lado de la luz, naranja del lado opuesto. No es un
 * token de la app (solo lo usa la esfera), por eso no está en `globals.css`.
 */
export const RIM_LIGHT = "#fff4d6";
export const RIM_SHADE = PALETTE.orange;

/** Interior de la cáscara: blanco neutro (tenue por brillo, no por color). */
export const SHELL_BASE = "#ffffff";

/**
 * Hex `#rrggbb` → `[r, g, b]` en [0, 1], en sRGB. Los shaders escriben estos
 * valores tal cual en el canvas (que es sRGB), sin pasar a espacio lineal:
 * así un hex se ve igual que en CSS y las mezclas coinciden con las del
 * fallback SVG.
 */
export function hexToRgb01(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/**
 * Degradé de la nube de izquierda a derecha en la vista: amarillo → ámbar →
 * naranja/rojo anaranjado. El shader interpola entre paradas consecutivas.
 */
export const CLOUD_GRADIENT: readonly PaletteColor[] = [
  "yellow",
  "gold",
  "amber",
  "orange",
  "red",
];
