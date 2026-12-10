import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";

import {
  marketDataAnswerSchema,
  modelAnswerSchema,
  SOURCE_FIELDS,
} from "@/lib/agents/market-data/output-schema";
import { formatReferenceDate } from "@/lib/agents/core/prompt";
import { buildMarketDataInstructions } from "@/lib/agents/market-data/prompt";

/* Tarea 3.1: esquemas de la respuesta y fecha de referencia del prompt. */

const CHANGE = {
  key: "c1",
  label: "Variación",
  ticker: "AAPL",
  kind: "percent",
  from: { toolCallId: "call-2", date: "2025-01-02" },
  to: { toolCallId: "call-2", date: "2025-01-31" },
};

const MODEL_ANSWER = {
  summary: "AAPL cotiza a 236 USD.",
  dataPoints: [
    { label: "Price", value: 236, unit: "USD", ticker: "AAPL", toolCallId: "call-1", date: null, field: "price" },
  ],
  changes: [] as (typeof CHANGE)[],
  unavailable: [{ label: "News", ticker: null, reason: "out of scope" }],
};

const FINAL_ANSWER = {
  summary: MODEL_ANSWER.summary,
  dataPoints: [
    {
      ...MODEL_ANSWER.dataPoints[0],
      source: { provider: "fixture", endpoint: "quote", fetchedAt: "2025-01-31T21:00:00.000Z" },
    },
  ],
  isPartial: false,
  unavailable: MODEL_ANSWER.unavailable,
};

describe("modelAnswerSchema: source field and changes (task 7.6)", () => {
  it("accepts changes without a value", () => {
    assert.ok(modelAnswerSchema.safeParse({ ...MODEL_ANSWER, changes: [CHANGE] }).success);
  });

  it("does not let the model write the computed value of a change", () => {
    assert.equal(modelAnswerSchema.safeParse({ ...MODEL_ANSWER, changes: [{ ...CHANGE, value: -13.27 }] }).success, false);
  });

  it("rejects a field outside the enum and a computed field", () => {
    for (const field of ["metrics.dividendYield", "price.value", "computed.percentChange"]) {
      const answer = { ...MODEL_ANSWER, dataPoints: [{ ...MODEL_ANSWER.dataPoints[0], field }] };
      assert.equal(modelAnswerSchema.safeParse(answer).success, false, field);
    }
  });

  it("requires field, date and changes (strict mode has no optional fields)", () => {
    const { field: _field, ...withoutField } = MODEL_ANSWER.dataPoints[0];
    void _field;
    assert.equal(modelAnswerSchema.safeParse({ ...MODEL_ANSWER, dataPoints: [withoutField] }).success, false);
    const { changes: _changes, ...withoutChanges } = MODEL_ANSWER;
    void _changes;
    assert.equal(modelAnswerSchema.safeParse(withoutChanges).success, false);
  });

  it("requires the candle date for candles.* fields and null for every other field (task 7.9)", () => {
    const quotePoint = MODEL_ANSWER.dataPoints[0];
    const candle = { ...quotePoint, field: "candles.close", date: "2025-01-31" };
    const withPoint = (dataPoint: object) => modelAnswerSchema.safeParse({ ...MODEL_ANSWER, dataPoints: [dataPoint] }).success;

    assert.ok(withPoint(candle));
    assert.equal(withPoint({ ...candle, date: null }), false, "candle field without a date");
    assert.equal(withPoint({ ...quotePoint, date: "2025-01-31" }), false, "quote field with a date");
  });

  it("sends the data point to the model as a strict anyOf, not a conditional rule", () => {
    const jsonSchema = z.toJSONSchema(modelAnswerSchema);
    const dataPoints = z
      .object({ properties: z.object({ dataPoints: z.object({ items: z.object({ anyOf: z.array(z.looseObject({ additionalProperties: z.literal(false) })) }) }) }) })
      .parse(jsonSchema);
    assert.equal(dataPoints.properties.dataPoints.items.anyOf.length, 2);
    assert.ok(!JSON.stringify(jsonSchema).includes('"if"'));
  });

  it("accepts a computed field in the final answer", () => {
    const computed = { ...FINAL_ANSWER.dataPoints[0], unit: "percent", field: "computed.percentChange", date: "2025-01-31" };
    assert.ok(marketDataAnswerSchema.safeParse({ ...FINAL_ANSWER, dataPoints: [computed] }).success);
  });
});

describe("modelAnswerSchema (task 3.1)", () => {
  it("accepts a well-formed answer, including an empty dataPoints list", () => {
    assert.ok(modelAnswerSchema.safeParse(MODEL_ANSWER).success);
    assert.ok(modelAnswerSchema.safeParse({ ...MODEL_ANSWER, dataPoints: [] }).success);
  });

  it("rejects an object without dataPoints", () => {
    const withoutDataPoints = { summary: MODEL_ANSWER.summary, unavailable: MODEL_ANSWER.unavailable };
    assert.equal(modelAnswerSchema.safeParse(withoutDataPoints).success, false);
  });

  it("rejects extra fields at the top level and inside a data point", () => {
    assert.equal(modelAnswerSchema.safeParse({ ...MODEL_ANSWER, extra: 1 }).success, false);
    // El modelo no puede escribir la fuente: `source` es un campo extra.
    const withSource = {
      ...MODEL_ANSWER,
      dataPoints: [{ ...MODEL_ANSWER.dataPoints[0], source: { provider: "finnhub" } }],
    };
    assert.equal(modelAnswerSchema.safeParse(withSource).success, false);
  });

  it("rejects units outside the closed set", () => {
    const withPercentSign = {
      ...MODEL_ANSWER,
      dataPoints: [{ ...MODEL_ANSWER.dataPoints[0], unit: "%" }],
    };
    assert.equal(modelAnswerSchema.safeParse(withPercentSign).success, false);
  });
});

describe("marketDataAnswerSchema (task 3.1)", () => {
  it("accepts a verified answer", () => {
    assert.ok(marketDataAnswerSchema.safeParse(FINAL_ANSWER).success);
  });

  it("rejects an object without dataPoints", () => {
    const withoutDataPoints = {
      summary: FINAL_ANSWER.summary,
      isPartial: FINAL_ANSWER.isPartial,
      unavailable: FINAL_ANSWER.unavailable,
    };
    assert.equal(marketDataAnswerSchema.safeParse(withoutDataPoints).success, false);
  });

  it("rejects extra fields and requires isPartial and source", () => {
    assert.equal(marketDataAnswerSchema.safeParse({ ...FINAL_ANSWER, extra: 1 }).success, false);
    const withoutIsPartial = {
      summary: FINAL_ANSWER.summary,
      dataPoints: FINAL_ANSWER.dataPoints,
      unavailable: FINAL_ANSWER.unavailable,
    };
    assert.equal(marketDataAnswerSchema.safeParse(withoutIsPartial).success, false);
    // Un dato sin fuente (la forma del modelo) no es una respuesta final válida.
    assert.equal(marketDataAnswerSchema.safeParse({ ...FINAL_ANSWER, dataPoints: MODEL_ANSWER.dataPoints }).success, false);
  });
});

describe("reference date in the instructions (task 3.1)", () => {
  it("formats the UTC date with its weekday", () => {
    assert.equal(formatReferenceDate(new Date("2026-11-27T12:00:00Z")), "2026-11-27 (Friday)");
    // 23:30 en UTC-3 ya es el día siguiente en UTC: manda UTC, como en las herramientas.
    assert.equal(formatReferenceDate(new Date("2025-02-01T02:30:00Z")), "2025-02-01 (Saturday)");
  });

  it("injects the date and leaves no placeholder", () => {
    const instructions = buildMarketDataInstructions(new Date("2025-01-31T21:00:00Z"));
    assert.match(instructions, /today is 2025-01-31 \(Friday\)\./);
    assert.ok(!instructions.includes("{referenceDate}"));
  });
});

describe("user-facing text rules in the instructions", () => {
  const instructions = buildMarketDataInstructions(new Date("2025-01-31T21:00:00Z"));

  it("asks for summary and reasons in the question's language", () => {
    assert.match(instructions, /`summary` and every `reason` go in the language of the question/);
  });

  it("forbids tool names and error codes in user-facing text", () => {
    assert.match(instructions, /Never mention tool names, error codes, or field names/);
  });

  it("rounds only the summary, not dataPoints values", () => {
    assert.match(instructions, /Round to 2 decimals for prices and ratios/);
    assert.match(instructions, /in `dataPoints` the value stays exact/);
    assert.match(instructions, /`value` is the number exactly as the tool returned it, without rounding/);
  });

  it("forbids data not obtained and computed changes written by the model (task 7.6)", () => {
    assert.match(instructions, /Never put in `dataPoints` a value you did not obtain from a tool/);
    assert.match(instructions, /leave it out of `dataPoints`/);
    assert.match(instructions, /do not compute it: add an item to `changes`/);
    assert.ok(!instructions.includes("you may compute the change"));
  });

  it("gives no ready-made user-facing sentence the model could copy in English (task 7.10)", () => {
    // Con nano, el motivo salió dos veces como "No data for this ticker.",
    // copiado del ejemplo entre comillas. Los ejemplos describen la causa.
    for (const sentence of ['"no data for this ticker"', '"the data provider limited requests"', '"only TTM metrics are available"', "NVDA changed {c1}"]) {
      assert.ok(!instructions.includes(sentence), sentence);
    }
    assert.match(instructions, /state the cause itself/);
  });

  it("states the three rules added after the second eval round (task 7.9)", () => {
    assert.match(instructions, /"Yesterday's close" is `previousClose`, never `price`/);
    assert.match(instructions, /Never decide on your own that a ticker does not exist or is invalid: if it matches the format, call the tool/);
    assert.match(instructions, /Candle fields need the candle `date`/);
  });
});

describe("source fields offered to the model", () => {
  it("are all in the JSON Schema of the answer, which is where they are documented", () => {
    const jsonSchema = JSON.stringify(z.toJSONSchema(modelAnswerSchema));
    for (const field of SOURCE_FIELDS) {
      assert.ok(jsonSchema.includes(`"${field}"`), field);
    }
  });
});
