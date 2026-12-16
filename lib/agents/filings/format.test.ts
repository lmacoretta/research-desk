import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { formatSpanishValue } from "@/lib/agents/filings/format";

/* Tarea 8.2c: formato en español de los valores del resumen (Decisión 18). */

describe("formatSpanishValue (8.2c)", () => {
  const cases: readonly [number, Parameters<typeof formatSpanishValue>[1], string][] = [
    [1_385_099_000, "USD", "1.385,1 millones de USD"],
    [13_377_000_000, "USD", "13.377 millones de USD"],
    [240_989_000, "USD", "241 millones de USD"],
    [520_816_000, "USD", "520,8 millones de USD"],
    [9_246_000_000, "USD", "9.246 millones de USD"],
    [1_000_000, "USD", "1 millón de USD"],
    [850_000, "USD", "850.000 USD"],
    [-554_000_000, "USD", "-554 millones de USD"],
    [44.68, "percent", "44,68 %"],
    [53.9, "percent", "53,90 %"],
    [-70.86, "percent", "-70,86 %"],
    [0.75, "USD/shares", "0,75 USD por acción"],
    [-1.2, "USD/shares", "-1,20 USD por acción"],
    [1_620_500_000, "shares", "1.620,5 millones de acciones"],
    [950_000, "shares", "950.000 acciones"],
  ];
  for (const [value, unit, expected] of cases) {
    it(`${value} ${unit} → "${expected}"`, () => {
      assert.equal(formatSpanishValue(value, unit), expected);
    });
  }
});
