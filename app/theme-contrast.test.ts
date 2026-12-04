import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

/*
 * Contraste del tema (spec app-theme, "Contraste de texto WCAG AA", "Foco
 * visible" y "Fondo casi negro").
 *
 * Lee los tokens del bloque `.dark` de `app/globals.css` y calcula el
 * contraste WCAG 2.x de cada combinación que usan los componentes. Las
 * combinaciones con opacidad (`text-muted-foreground/80`, `ring-ring/50`,
 * `bg-input/30`…) se componen sobre su fondo antes de medir, porque eso es lo
 * que se ve. Si un componente empieza a usar una combinación nueva, sumarla
 * acá.
 */

type Rgb = readonly [number, number, number];
type Color = { rgb: Rgb; alpha: number };
type Tokens = Record<string, Color>;

const CSS_PATH = path.join(process.cwd(), "app", "globals.css");

function parseColor(value: string): Color | null {
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = Number.parseInt(hex[1], 16);
    return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: 1 };
  }
  // Formato `rgb(R G B / A%)`, el que usan `--border` e `--input`.
  const rgb = value.match(/^rgb\((\d+) (\d+) (\d+) \/ (\d+(?:\.\d+)?)%\)$/);
  if (rgb) {
    return {
      rgb: [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])],
      alpha: Number(rgb[4]) / 100,
    };
  }
  return null;
}

/** Tokens de color del bloque `.dark`; ignora los que no son colores. */
function readThemeTokens(css: string): Tokens {
  const block = css.match(/\.dark\s*\{([^}]*)\}/);
  assert.ok(block, "globals.css tiene un bloque .dark");
  const body = block[1].replace(/\/\*[\s\S]*?\*\//g, "");
  const tokens: Tokens = {};
  for (const [, name, value] of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    const color = parseColor(value.trim());
    if (color) tokens[name] = color;
  }
  return tokens;
}

/** Compone `color` con opacidad extra `opacity` sobre un fondo opaco. */
function over(color: Color, opacity: number, background: Rgb): Rgb {
  const a = color.alpha * opacity;
  const mix = (i: 0 | 1 | 2) => color.rgb[i] * a + background[i] * (1 - a);
  return [mix(0), mix(1), mix(2)];
}

function luminance([r, g, b]: Rgb): number {
  const [lr, lg, lb] = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Una combinación: `fg` (con opacidad opcional) sobre `bg`, que a su vez
 * puede ser un token translúcido compuesto sobre `base`.
 */
type Pair = {
  where: string;
  fg: string;
  fgOpacity?: number;
  bg: string;
  bgOpacity?: number;
  base?: string;
  min: number;
};

const TEXT = 4.5;
const NON_TEXT = 3;

const PAIRS: Pair[] = [
  // Texto principal sobre cada superficie.
  { where: "texto sobre la página", fg: "foreground", bg: "background", min: TEXT },
  { where: "texto sobre una sección", fg: "foreground", bg: "section", min: TEXT },
  { where: "texto sobre una tarjeta", fg: "card-foreground", bg: "card", min: TEXT },
  { where: "texto sobre un popover", fg: "popover-foreground", bg: "popover", min: TEXT },
  { where: "botón primary", fg: "primary-foreground", bg: "primary", min: TEXT },
  { where: "botón secondary", fg: "secondary-foreground", bg: "secondary", min: TEXT },
  { where: "hover ghost/accent", fg: "accent-foreground", bg: "accent", min: TEXT },
  { where: "texto sobre muted", fg: "foreground", bg: "muted", min: TEXT },
  // Texto atenuado.
  { where: "muted sobre la página", fg: "muted-foreground", bg: "background", min: TEXT },
  { where: "encabezado de sección", fg: "muted-foreground", bg: "section", min: TEXT },
  { where: "muted sobre una tarjeta", fg: "muted-foreground", bg: "card", min: TEXT },
  { where: "muted sobre muted", fg: "muted-foreground", bg: "muted", min: TEXT },
  {
    where: "fuente del dato (AnswerCard) y detalle de pasos (/80)",
    fg: "muted-foreground",
    fgOpacity: 0.8,
    bg: "card",
    min: TEXT,
  },
  {
    where: "placeholder del textarea (bg-input/30 sobre tarjeta)",
    fg: "muted-foreground",
    bg: "input",
    bgOpacity: 0.3,
    base: "card",
    min: TEXT,
  },
  // Acento.
  { where: "botón Analizar", fg: "brand-foreground", bg: "brand", min: TEXT },
  {
    where: "botón Analizar en hover (bg-brand/90)",
    fg: "brand-foreground",
    bg: "brand",
    bgOpacity: 0.9,
    base: "section",
    min: TEXT,
  },
  // Estados.
  { where: "error sobre una tarjeta", fg: "destructive", bg: "card", min: TEXT },
  { where: "error sobre la página", fg: "destructive", bg: "background", min: TEXT },
  {
    where: "botón destructive (bg-destructive/20)",
    fg: "destructive",
    bg: "destructive",
    bgOpacity: 0.2,
    base: "card",
    min: TEXT,
  },
  { where: "punto de paso ok", fg: "success", bg: "card", min: NON_TEXT },
  { where: "punto de paso con error", fg: "destructive", bg: "card", min: NON_TEXT },
  // Foco: borde `border-ring` y anillo `ring-ring/50` / `outline-ring/50`.
  { where: "borde de foco sobre la página", fg: "ring", bg: "background", min: NON_TEXT },
  { where: "borde de foco sobre una tarjeta", fg: "ring", bg: "card", min: NON_TEXT },
  {
    where: "anillo de foco /50 sobre la página",
    fg: "ring",
    fgOpacity: 0.5,
    bg: "background",
    min: NON_TEXT,
  },
  {
    where: "anillo de foco /50 sobre una tarjeta",
    fg: "ring",
    fgOpacity: 0.5,
    bg: "card",
    min: NON_TEXT,
  },
];

type Result = Pair & { ratio: number };

function token(tokens: Tokens, name: string): Color {
  const color = tokens[name];
  assert.ok(color, `el token --${name} existe y es un color`);
  return color;
}

function measure(tokens: Tokens, pair: Pair): Result {
  const base = token(tokens, pair.base ?? "background");
  assert.equal(base.alpha, 1, `--${pair.base ?? "background"} es opaco`);
  const bgColor = token(tokens, pair.bg);
  const bg =
    bgColor.alpha === 1 && pair.bgOpacity === undefined
      ? bgColor.rgb
      : over(bgColor, pair.bgOpacity ?? 1, base.rgb);
  const fg = over(token(tokens, pair.fg), pair.fgOpacity ?? 1, bg);
  return { ...pair, ratio: contrast(fg, bg) };
}

function contrastFailures(tokens: Tokens): Result[] {
  return PAIRS.map((pair) => measure(tokens, pair)).filter((r) => r.ratio < r.min);
}

function describeFailures(failures: Result[]): string {
  return failures
    .map((f) => `${f.where}: ${f.ratio.toFixed(2)}:1 (mínimo ${f.min}:1)`)
    .join("\n");
}

const tokens = readThemeTokens(readFileSync(CSS_PATH, "utf8"));

describe("contraste del tema oscuro", () => {
  it("todas las combinaciones cumplen WCAG AA", () => {
    const failures = contrastFailures(tokens);
    assert.deepEqual(failures, [], describeFailures(failures));
  });

  it("detecta un token que no cumple (control negativo)", () => {
    const broken: Tokens = {
      ...tokens,
      "muted-foreground": { rgb: [0x55, 0x55, 0x55], alpha: 1 },
    };
    const failures = contrastFailures(broken);
    assert.ok(
      failures.some((f) => f.fg === "muted-foreground"),
      "con #555555 fallan los pares de texto atenuado",
    );
  });
});

describe("fondo de la página", () => {
  it("es casi negro: luminancia ≤ 0.005 y #080808 ± 4 por canal", () => {
    const background = token(tokens, "background");
    assert.ok(luminance(background.rgb) <= 0.005);
    for (const channel of background.rgb) {
      assert.ok(Math.abs(channel - 0x08) <= 4, `canal ${channel} cerca de 0x08`);
    }
  });

  it("las superficies elevadas se distinguen del fondo", () => {
    const background = luminance(token(tokens, "background").rgb);
    for (const name of ["section", "card", "muted"]) {
      assert.ok(luminance(token(tokens, name).rgb) > background, `--${name} es más claro que el fondo`);
    }
  });
});
