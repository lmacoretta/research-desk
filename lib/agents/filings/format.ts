import "server-only";

import type { ValueUnit } from "@/lib/filings/schemas";

/*
 * Formato en español de los valores verificados que van en el `summary`
 * (Decisión 18 del design). El modelo escribe un marcador y el servidor pone
 * el número con esta función, así el formato no depende del modelo.
 *
 * - Montos (`USD`) y acciones (`shares`) de un millón o más: en millones con
 *   un decimal, sin el ",0" ("1.385,1 millones de USD", "13.377 millones de
 *   USD"). Siempre millones, también arriba de mil millones: una sola regla.
 *   Menos de un millón: el entero con punto de miles ("850.000 USD").
 * - Porcentajes: dos decimales y un espacio antes del signo ("44,68 %").
 * - EPS (`USD/shares`): dos decimales ("0,75 USD por acción").
 * - El signo va con "-".
 *
 * El punto de miles se pone a mano: `Intl.NumberFormat("es-ES")` no agrupa
 * los números de cuatro cifras ("9246" en vez de "9.246").
 */

/** `digits` con punto cada tres cifras desde la derecha ("13377" → "13.377"). */
function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** Un número no negativo con `decimals` decimales, en español; sin decimales si son todos cero y `trimZeros`. */
function spanishNumber(value: number, decimals: number, trimZeros: boolean): string {
  const [integer, fraction = ""] = value.toFixed(decimals).split(".");
  const grouped = groupThousands(integer);
  if (fraction === "" || (trimZeros && /^0+$/.test(fraction))) return grouped;
  return `${grouped},${fraction}`;
}

function scaled(value: number, noun: string): string {
  if (value >= 1_000_000) {
    const millions = spanishNumber(value / 1_000_000, 1, true);
    return `${millions} ${millions === "1" ? "millón" : "millones"} de ${noun}`;
  }
  return `${spanishNumber(value, 0, true)} ${noun}`;
}

export function formatSpanishValue(value: number, unit: ValueUnit): string {
  const sign = value < 0 ? "-" : "";
  const magnitude = Math.abs(value);
  switch (unit) {
    case "USD":
      return sign + scaled(magnitude, "USD");
    case "shares":
      return sign + scaled(magnitude, "acciones");
    case "percent":
      return `${sign}${spanishNumber(magnitude, 2, false)} %`;
    case "USD/shares":
      return `${sign}${spanishNumber(magnitude, 2, false)} USD por acción`;
  }
}
