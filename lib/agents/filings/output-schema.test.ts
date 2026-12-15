import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";

import {
  filingsAnswerSchema,
  MEASURES,
  modelAnswerSchema,
} from "@/lib/agents/filings/output-schema";

/* Tarea 6.1: lo que escribe el modelo y la respuesta final de Filings. */

const MODEL_POINT = {
  toolCallId: "call-1",
  ticker: "AMD",
  metric: "revenue",
  periodKey: "FY2026-Q3",
  measure: "value",
  value: 13_377_000_000,
};

const MODEL_ANSWER = {
  summary: "AMD facturó 13.377 millones de USD en el Q3 2026.",
  dataPoints: [MODEL_POINT],
  unavailable: [{ label: "EBITDA ajustado", ticker: "AMD", reason: "esta fuente solo tiene datos GAAP" }],
};

const VERIFIED_POINT = {
  label: "Ingresos Q3 2026",
  metric: "revenue",
  measure: "value",
  ticker: "AMD",
  value: 13_377_000_000,
  unit: "USD",
  period: { periodKey: "FY2026-Q3", fiscalYear: 2026, fiscalPeriod: "Q3", start: "2026-06-28", end: "2026-09-26" },
  origin: "reported",
  source: {
    provider: "fixture",
    endpoint: "companyfacts",
    cik: 2488,
    fetchedAt: "2026-12-10T15:33:49.948Z",
    facts: [
      {
        taxonomy: "us-gaap",
        tag: "RevenueFromContractWithCustomerExcludingAssessedTax",
        accn: "0000002488-26-000191",
        form: "10-Q",
        filed: "2026-11-04",
        start: "2026-06-28",
        end: "2026-09-26",
        val: 13_377_000_000,
      },
    ],
    formula: null,
    operands: null,
  },
};

const FINAL_ANSWER = {
  summary: MODEL_ANSWER.summary,
  dataPoints: [VERIFIED_POINT],
  isPartial: false,
  unavailable: MODEL_ANSWER.unavailable,
};

const withPoint = (point: object) =>
  modelAnswerSchema.safeParse({ ...MODEL_ANSWER, dataPoints: [point] }).success;

describe("modelAnswerSchema de Filings (6.1)", () => {
  it("acepta una respuesta bien formada, también sin datos", () => {
    assert.ok(modelAnswerSchema.safeParse(MODEL_ANSWER).success);
    assert.ok(modelAnswerSchema.safeParse({ ...MODEL_ANSWER, dataPoints: [] }).success);
  });

  it("acepta las tres medidas y nada más", () => {
    assert.deepEqual([...MEASURES], ["value", "yoy", "qoq"]);
    for (const measure of MEASURES) assert.ok(withPoint({ ...MODEL_POINT, measure }), measure);
    for (const measure of ["cagr", "growth", "VALUE", "", null]) {
      assert.equal(withPoint({ ...MODEL_POINT, measure }), false, String(measure));
    }
  });

  it("rechaza una métrica fuera del enum (no-GAAP, segmentos)", () => {
    for (const metric of ["adjustedEbitda", "dataCenterRevenue", "netincome"]) {
      assert.equal(withPoint({ ...MODEL_POINT, metric }), false, metric);
    }
  });

  it("rechaza campos extra: el modelo no escribe etiqueta, unidad, período ni fuente", () => {
    assert.equal(modelAnswerSchema.safeParse({ ...MODEL_ANSWER, isPartial: false }).success, false);
    for (const extra of [
      { label: "Ingresos" },
      { unit: "USD" },
      { origin: "reported" },
      { fiscalYear: 2026 },
      { source: { provider: "sec" } },
    ]) {
      assert.equal(withPoint({ ...MODEL_POINT, ...extra }), false, Object.keys(extra)[0]);
    }
    const unavailableWithExtra = { ...MODEL_ANSWER, unavailable: [{ ...MODEL_ANSWER.unavailable[0], code: "X" }] };
    assert.equal(modelAnswerSchema.safeParse(unavailableWithExtra).success, false);
  });

  it("exige todos los campos (el modo estricto no admite opcionales)", () => {
    for (const key of Object.keys(MODEL_POINT)) {
      const point: Record<string, unknown> = { ...MODEL_POINT };
      delete point[key];
      assert.equal(withPoint(point), false, key);
    }
    assert.equal(modelAnswerSchema.safeParse({ summary: "x", dataPoints: [] }).success, false);
  });

  it("se manda al modelo como JSON Schema estricto: todo requerido y sin propiedades extra", () => {
    const jsonSchema = z.toJSONSchema(modelAnswerSchema);
    const objects: Array<{ properties: Record<string, unknown>; required?: string[]; additionalProperties?: unknown }> = [];
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (typeof node !== "object" || node === null) return;
      if ("properties" in node && typeof node.properties === "object" && node.properties !== null) {
        const properties = z.record(z.string(), z.unknown()).parse(node.properties);
        const required = "required" in node ? z.array(z.string()).parse(node.required) : undefined;
        const additionalProperties = "additionalProperties" in node ? node.additionalProperties : undefined;
        objects.push({ properties, required, additionalProperties });
      }
      Object.values(node).forEach(visit);
    };
    visit(jsonSchema);

    assert.equal(objects.length, 3, "respuesta, dato y no obtenido");
    for (const object of objects) {
      assert.equal(object.additionalProperties, false);
      assert.deepEqual([...(object.required ?? [])].sort(), Object.keys(object.properties).sort());
    }
  });
});

describe("filingsAnswerSchema (6.1)", () => {
  it("acepta una respuesta verificada, con un crecimiento y sus operandos", () => {
    assert.ok(filingsAnswerSchema.safeParse(FINAL_ANSWER).success);
    const growth = {
      ...VERIFIED_POINT,
      label: "Crecimiento interanual de ingresos Q3 2026 (vs. Q3 2025)",
      measure: "yoy",
      value: 44.68,
      unit: "percent",
      origin: "derived",
      source: {
        ...VERIFIED_POINT.source,
        formula: "(actual - anterior) / anterior",
        operands: {
          current: { periodKey: "FY2026-Q3", value: 13_377_000_000 },
          previous: { periodKey: "FY2025-Q3", value: 9_246_000_000 },
        },
      },
    };
    assert.ok(filingsAnswerSchema.safeParse({ ...FINAL_ANSWER, dataPoints: [growth] }).success);
  });

  it("exige isPartial, período, origen y fuente puestos por el servidor", () => {
    const { isPartial: _isPartial, ...withoutIsPartial } = FINAL_ANSWER;
    void _isPartial;
    assert.equal(filingsAnswerSchema.safeParse(withoutIsPartial).success, false);
    for (const key of ["period", "origin", "source", "label", "unit"]) {
      const point: Record<string, unknown> = { ...VERIFIED_POINT };
      delete point[key];
      assert.equal(filingsAnswerSchema.safeParse({ ...FINAL_ANSWER, dataPoints: [point] }).success, false, key);
    }
    // La forma del modelo (sin fuente) no es una respuesta final válida.
    assert.equal(filingsAnswerSchema.safeParse({ ...FINAL_ANSWER, dataPoints: [MODEL_POINT] }).success, false);
  });

  it("rechaza un origen o una unidad fuera del conjunto cerrado y campos extra", () => {
    assert.equal(filingsAnswerSchema.safeParse({ ...FINAL_ANSWER, dataPoints: [{ ...VERIFIED_POINT, origin: "estimated" }] }).success, false);
    assert.equal(filingsAnswerSchema.safeParse({ ...FINAL_ANSWER, dataPoints: [{ ...VERIFIED_POINT, unit: "%" }] }).success, false);
    assert.equal(filingsAnswerSchema.safeParse({ ...FINAL_ANSWER, extra: 1 }).success, false);
  });
});
