import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildFilingsInstructions } from "@/lib/agents/filings/prompt";

/* Tarea 6.1: reglas del prompt de Filings (Decisión 12 y specs/filings-agent). */

const instructions = buildFilingsInstructions(new Date("2026-12-09T15:00:00.000Z"));
const lines = instructions.split("\n");
const linesWith = (text: string) => lines.filter((line) => line.toLowerCase().includes(text));

describe("prompt de Filings (6.1)", () => {
  it("inyecta la fecha de referencia y no deja el marcador", () => {
    assert.match(instructions, /today is 2026-12-09 \(Wednesday\)\./);
    assert.ok(!instructions.includes("{referenceDate}"));
  });

  it("no contiene \"ingreso neto\" salvo en la regla que lo prohíbe", () => {
    const withTerm = linesWith("ingreso neto");
    assert.equal(withTerm.length, 1, withTerm.join("\n"));
    assert.match(withTerm[0], /^- Never write "ingreso neto"/);
    assert.match(withTerm[0], /report net income \(`netIncome`\)/);
    assert.match(withTerm[0], /"ganancia neta"/);
  });

  it("fija la terminología: ingresos es revenue, también en bancos", () => {
    assert.match(instructions, /"ingresos" is revenue \(for banks, revenue net of interest expense\)/);
    assert.match(instructions, /"ganancia neta" \(net income\)/);
  });

  it("toma el inicio del historial del resultado, sin un año escrito", () => {
    assert.match(instructions, /History starts at the result's `windowStart`/);
    assert.ok(!/\b20(1|2)\d\b/.test(instructions.replace("2026-12-09", "")), "no hay años fijos en el texto");
  });

  it("explica los períodos fuera del historial como anteriores, no como no reportados", () => {
    assert.match(instructions, /If the result has `outsideWindow`, say in `summary` that those periods are before the available history, not that the company did not report them/);
  });

  it("explica un año fiscal sin datos presentados con el último período disponible (ajuste de la revisión)", () => {
    const rule = linesWith("`periods` is empty");
    assert.equal(rule.length, 1);
    assert.match(rule[0], /has no filed data yet/);
    assert.match(rule[0], /`latestPeriodKey`/);
    assert.match(rule[0], /instead of saying there is no data/);
  });

  it("prohíbe calcular y permite comparar", () => {
    assert.match(instructions, /Do not calculate or estimate anything: no Q4 values, margins, growth, free cash flow, EPS/);
    assert.match(instructions, /You may compare values you obtained/);
    assert.match(instructions, /never becomes a number/);
  });

  it("usa el crecimiento de la herramienta, interanual por defecto, nombrando los dos períodos", () => {
    assert.match(instructions, /cite its `growth` with `measure` `yoy` or `qoq`; if the question does not say against which period, use `yoy`/);
    assert.match(instructions, /name both compared periods/);
    assert.match(instructions, /compound annual growth/);
  });

  it("solo GAAP consolidado, y el free cash flow citado y aclarado como cálculo", () => {
    assert.match(instructions, /adjusted \(non-GAAP\) metrics/);
    assert.match(instructions, /segment data/);
    assert.match(instructions, /never approximate them with a GAAP metric/);
    assert.match(instructions, /Free cash flow is the tool's `freeCashFlow`/);
    assert.match(instructions, /it is a calculation, not a figure reported by the company/);
  });

  it("usa el calendario fiscal del resultado, sin inferirlo de las fechas", () => {
    assert.match(instructions, /Use `fiscalYear` and `fiscalPeriod` from the result; never infer them from dates/);
    assert.match(instructions, /name in `summary` both the fiscal period and its calendar months/);
  });

  it("montos en millones o miles de millones, nunca billones (ajuste de la revisión)", () => {
    const rule = linesWith("billones");
    assert.equal(rule.length, 1);
    assert.match(rule[0], /"millones" or "miles de millones"/);
    assert.match(rule[0], /never "billones"/);
  });

  it("errores y textos para el usuario sin códigos ni nombres de herramientas", () => {
    assert.match(instructions, /do not retry the same request/);
    assert.match(instructions, /fix them and try once more/);
    assert.match(instructions, /Never mention tool names, error codes, or field names/);
    assert.match(instructions, /Only a tool result can say there is no data/);
  });

  it("fuera de dominio, sin herramientas", () => {
    assert.match(instructions, /If the question is not about financial statements \(stock prices/);
    assert.match(instructions, /call no tools and say in `summary` that you only answer questions about financial statements/);
  });

  it("pide copiar la celda exacta y deja etiqueta, unidad, período y fuente al servidor", () => {
    assert.match(instructions, /`value` exactly as the tool returned it, without rounding or converting units/);
    assert.match(instructions, /The system writes the label, unit, period, and source of each data point/);
  });
});
