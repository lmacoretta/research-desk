import type { VerifiedDataPoint } from "@/lib/agents/filings/output-schema";

/*
 * Checks del `summary` de Filings (Decisión 13 del design, agregados tras la
 * prueba con el modelo real de la 6.4).
 *
 * La verificación del servidor solo mira `dataPoints`: el `summary` es texto
 * libre y puede traer un número que ningún dato respalda, o uno bien copiado
 * pero mal escrito para un lector en español. Son dos funciones puras que
 * devuelven un motivo legible por cada falla (vacío si pasa).
 *
 * 1. Formato (`checkSummaryFormat`). Falla si el texto tiene:
 *    - un número con separadores en inglés: coma de miles (`1,385`,
 *      `1,385.10`) o punto decimal (`44.68`, `0.54`). En español el punto
 *      solo agrupa de a tres cifras y el decimal va con coma (`1.385,1`).
 *      `1,385` es ambiguo y se toma como inglés: los valores de la
 *      herramienta tienen como mucho 2 decimales;
 *    - "billón" o "billones" (en español, un millón de millones);
 *    - un monto de un millón o más con todas sus cifras (`520.816.000`) en
 *      vez de "millones" o "miles de millones".
 *
 * 2. Respaldo (`checkSummaryBacking`). Cada número con unidad tiene que
 *    coincidir con un número verificado:
 *    - se leen los números seguidos de `%`, "miles de millones", "mil
 *      millones", "millones", "USD" o "dólares", los precedidos de `$`,
 *      `US$` o `USD`, y cualquier número con coma decimal. La escala se
 *      aplica antes de comparar (1.385,1 millones = 1.385.100.000);
 *    - se ignoran los enteros sin unidad: años, días, trimestres, conteos
 *      ("FY2027", "30 de septiembre de 2026", "4 trimestres");
 *    - se compara con el `value` de los datos verificados y, en un
 *      crecimiento, con los dos valores comparados (`source.operands`). Los
 *      porcentajes, solo con datos en `percent`; el resto, con los demás;
 *    - en valor absoluto: el signo se escribe con palabras ("cayó 70,86 %");
 *    - tolerancia: media unidad de la última cifra escrita, en la escala del
 *      número ("13,38 miles de millones" acepta ±5 millones).
 *    Los números escritos en inglés no se leen acá: ya los atrapa el formato.
 */

/** Un número escrito con dígitos, puntos y comas; empieza y termina en dígito. */
const NUMBER_TOKEN = /(?<![\w.,])\d(?:[\d.,]*\d)?/g;

const BILLONES = /\bbill(?:ón|on|ones)\b/gi;

/*
 * Una cantidad en español, en grupos: (1) prefijo de moneda opcional, (2)
 * entero con puntos de miles, (3) decimales opcionales con coma y (4) unidad
 * opcional. Sin grupos con nombre: el target de TypeScript es ES2017. Los lookarounds
 * evitan leer un pedazo de un número más largo o de una palabra ("FY2027").
 */
const QUANTITY =
  /(US\$|\$|USD)?\s*(?<![\w.,])(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?(?![.,]?\d)(?:\s*(%|miles de millones|mil millones|millones|millón|USD|US\$|dólares))?/gi;

const SCALES: Readonly<Record<string, number>> = {
  "miles de millones": 1e9,
  "mil millones": 1e9,
  millones: 1e6,
  millón: 1e6,
};

function isEnglish(token: string): boolean {
  // Coma seguida de exactamente tres cifras: coma de miles.
  if (/,\d{3}(?!\d)/.test(token)) return true;
  // Punto seguido de un grupo que no es de tres cifras: punto decimal.
  return [...token.matchAll(/\.(\d+)/g)].some((match) => match[1].length !== 3);
}

/** El entero del número leído en español (`1.385,1` → 1385). */
function spanishInteger(token: string): number {
  return Number(token.split(",")[0].replace(/\./g, ""));
}

export function checkSummaryFormat(summary: string): string[] {
  const failures = new Set<string>();
  for (const [token] of summary.matchAll(NUMBER_TOKEN)) {
    if (isEnglish(token)) {
      failures.add(`número con separadores en inglés en el resumen: "${token}"`);
    } else if (spanishInteger(token) >= 1_000_000) {
      failures.add(`monto con todas sus cifras en el resumen: "${token}" (va en millones o miles de millones)`);
    }
  }
  for (const [word] of summary.matchAll(BILLONES)) {
    failures.add(`"${word}" en el resumen: en español es un millón de millones; va "miles de millones"`);
  }
  return [...failures];
}

type Quantity = { text: string; value: number; tolerance: number; percent: boolean };

/** Los números con unidad (o con coma decimal) del resumen, ya escalados. */
export function readQuantities(summary: string): Quantity[] {
  const quantities: Quantity[] = [];
  for (const match of summary.matchAll(QUANTITY)) {
    const [, prefix, int, dec, unit] = match;
    if (prefix === undefined && unit === undefined && dec === undefined) continue;

    const scale = SCALES[unit?.toLowerCase() ?? ""] ?? 1;
    const decimals = dec?.length ?? 0;
    const number = Number(`${int.replace(/\./g, "")}.${dec ?? "0"}`);
    quantities.push({
      text: match[0].trim(),
      value: number * scale,
      tolerance: 0.5 * 10 ** -decimals * scale,
      percent: unit === "%",
    });
  }
  return quantities;
}

type Candidate = { value: number; percent: boolean };

function candidatesOf(dataPoints: readonly VerifiedDataPoint[]): Candidate[] {
  const candidates: Candidate[] = [];
  for (const point of dataPoints) {
    candidates.push({ value: point.value, percent: point.unit === "percent" });
    const operands = point.source.operands;
    if (operands) {
      // Los operandos de un crecimiento son valores de la métrica, nunca porcentajes.
      candidates.push({ value: operands.current.value, percent: false });
      candidates.push({ value: operands.previous.value, percent: false });
    }
  }
  return candidates;
}

function backs(candidate: Candidate, quantity: Quantity): boolean {
  if (candidate.percent !== quantity.percent) return false;
  const difference = Math.abs(Math.abs(candidate.value) - quantity.value);
  // Margen para el error de punto flotante al escalar (1.385,1 × 1e6).
  return difference <= quantity.tolerance + Math.abs(candidate.value) * 1e-12;
}

export function checkSummaryBacking(summary: string, dataPoints: readonly VerifiedDataPoint[]): string[] {
  const candidates = candidatesOf(dataPoints);
  const failures = new Set<string>();
  for (const quantity of readQuantities(summary)) {
    if (!candidates.some((candidate) => backs(candidate, quantity))) {
      failures.add(
        `número sin respaldo en el resumen: "${quantity.text}" (no coincide con ningún dato verificado ni con los valores comparados de un crecimiento)`,
      );
    }
  }
  return [...failures];
}
