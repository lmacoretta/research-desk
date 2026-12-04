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
