import { useMemo } from "react";

import { cn } from "@/components/utils";

import type { SphereConfig } from "./config";
import { SPHERE_DIAMETER_FRACTION } from "./card-layout";
import { cloudPositions, shellPositions } from "./geometry";
import { CLOUD_GRADIENT, PALETTE, RIM_LIGHT, RIM_SHADE } from "./palette";

/*
 * Esfera estática en SVG (Decisión 12 del design): se ve mientras carga el
 * chunk de Three.js, sin WebGL 2 y si la escena falla. Usa la misma geometría
 * con seed que la escena, así que es determinista: el HTML del servidor y el
 * del cliente coinciden (sin errores de hidratación). No carga assets remotos.
 *
 * Proyección ortográfica (se descarta `z`), con la esfera en la misma fracción
 * del lado menor que en la escena (`SPHERE_DIAMETER_FRACTION`);
 * `preserveAspectRatio` centra.
 */

const SHELL_POINTS = 400;
const CLOUD_POINTS = 260;
// Medio lado del viewBox, en radios de la cáscara: el diámetro (2 radios)
// ocupa `SPHERE_DIAMETER_FRACTION` del lado (2 · VIEW).
const VIEW = 1 / SPHERE_DIAMETER_FRACTION;

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(a: Rgb, b: Rgb, t: number): string {
  const channel = (i: number) => Math.round(a[i] + (b[i] - a[i]) * t);
  return `rgb(${channel(0)} ${channel(1)} ${channel(2)})`;
}

/** Color del degradé de la nube para `t` en [0, 1] (izquierda → derecha). */
function gradientAt(t: number): string {
  const stops = CLOUD_GRADIENT.map((name) => hexToRgb(PALETTE[name]));
  const scaled = Math.min(Math.max(t, 0), 1) * (stops.length - 1);
  const i = Math.min(Math.floor(scaled), stops.length - 2);
  return mix(stops[i], stops[i + 1], scaled - i);
}

interface Dot {
  cx: string;
  cy: string;
  r: number;
  fill: string;
  opacity: string;
}

/** Lo único de la config que cambia el dibujo. */
interface FallbackInput {
  seed: number;
  jitter: number;
  radius: number;
  angleDeg: number;
}

export function buildDots({ seed, jitter, radius, angleDeg }: FallbackInput): Dot[] {
  const angle = (angleDeg * Math.PI) / 180;
  const light = [Math.cos(angle), Math.sin(angle)];
  const lit = hexToRgb(RIM_LIGHT);
  const shade = hexToRgb(RIM_SHADE);
  const dots: Dot[] = [];

  const shell = shellPositions({ seed, shell: { count: SHELL_POINTS, jitter } });
  for (let i = 0; i < shell.length; i += 3) {
    const [x, y, z] = [shell[i], shell[i + 1], shell[i + 2]];
    // Fresnel aproximado: más brillo cuanto más de costado mira el punto. Se
    // usa la normal (posición normalizada): con jitter, un punto puede quedar
    // a más de 1 radio, y `1 - |z|` negativo elevado a 2.5 da NaN.
    const rim = (1 - Math.abs(z) / Math.hypot(x, y, z)) ** 2.5;
    // Dos tonos según de qué lado de la luz está el punto en pantalla.
    const facing = (x * light[0] + y * light[1]) / Math.max(Math.hypot(x, y), 1e-6);
    const back = z < 0 ? 0.35 : 1; // hemisferio trasero atenuado
    dots.push({
      cx: x.toFixed(3),
      cy: (-y).toFixed(3), // en SVG, `y` crece hacia abajo
      r: 0.012,
      fill: mix(lit, shade, (1 - facing) / 2),
      opacity: ((0.15 + 0.75 * rim) * back).toFixed(2),
    });
  }

  const cloud = cloudPositions({ seed, cloud: { count: CLOUD_POINTS, radius } });
  for (let i = 0; i < cloud.length; i += 3) {
    const [x, y] = [cloud[i], cloud[i + 1]];
    dots.push({
      cx: x.toFixed(3),
      cy: (-y).toFixed(3),
      r: 0.016,
      fill: gradientAt((x / radius + 1) / 2),
      opacity: "0.55",
    });
  }
  return dots;
}

export function SphereFallback({
  config,
  className,
}: {
  config: SphereConfig;
  className?: string;
}) {
  const { seed } = config;
  const { jitter } = config.shell;
  const { radius } = config.cloud;
  const { angleDeg } = config.light;
  // Se recalcula solo si cambia algo que afecta al dibujo, no con cada slider.
  const dots = useMemo(
    () => buildDots({ seed, jitter, radius, angleDeg }),
    [seed, jitter, radius, angleDeg],
  );

  return (
    <svg
      viewBox={`${-VIEW} ${-VIEW} ${VIEW * 2} ${VIEW * 2}`}
      preserveAspectRatio="xMidYMid meet"
      className={cn("size-full", className)}
      aria-hidden
      focusable="false"
    >
      {dots.map((dot, i) => (
        <circle
          key={i}
          cx={dot.cx}
          cy={dot.cy}
          r={dot.r}
          fill={dot.fill}
          fillOpacity={dot.opacity}
        />
      ))}
    </svg>
  );
}
