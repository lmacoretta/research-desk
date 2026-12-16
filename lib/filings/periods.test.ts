import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseCompanyFacts, readFacts, type Fact, type TagRef } from "@/lib/filings/company-facts";
import {
  addDays,
  buildFiscalCalendar,
  buildPeriodSlots,
  classifyDuration,
  dedupeFacts,
  durationDays,
  fiscalYearName,
  isFilingForm,
  periodKey,
  selectFilingFacts,
  spansOf,
  type PeriodSlot,
  type PeriodSpan,
} from "@/lib/filings/periods";
import { loadFixtureBody, type FixtureTicker } from "@/lib/filings/test-fixtures";

function rawFacts(ticker: FixtureTicker, tag: TagRef, unit: "USD" | "shares" | "USD/shares" = "USD"): Fact[] {
  const facts = parseCompanyFacts(loadFixtureBody(ticker));
  assert.ok(facts);
  const read = readFacts(facts, tag, unit);
  assert.ok(read);
  return read;
}

const REVENUE = "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax";
const NET_INCOME = "us-gaap:NetIncomeLoss";

function fact(overrides: Partial<Fact>): Fact {
  return {
    taxonomy: "us-gaap",
    tag: "NetIncomeLoss",
    start: "2026-01-01",
    end: "2026-03-31",
    val: 1,
    accn: "0000000000-26-000001",
    form: "10-Q",
    filed: "2026-05-01",
    ...overrides,
  };
}

describe("isFilingForm", () => {
  it("acepta 10-K, 10-Q y sus enmiendas, y nada más", () => {
    for (const form of ["10-K", "10-Q", "10-K/A", "10-Q/A"]) assert.equal(isFilingForm(form), true);
    for (const form of ["DEF 14A", "8-K", "S-1", "10-KT", ""]) assert.equal(isFilingForm(form), false);
  });
});

describe("selectFilingFacts: filtro de formularios y deduplicación", () => {
  it("el Q2 2025 de AMD aparece una vez, con el accn del 10-Q de 2026", () => {
    const facts = selectFilingFacts(rawFacts("AMD", REVENUE));
    const q2 = facts.filter((f) => f.start === "2025-03-30" && f.end === "2025-06-28");
    assert.equal(q2.length, 1);
    assert.equal(q2[0].accn, "0000002488-26-000123");
    assert.equal(q2[0].filed, "2026-08-05");
    assert.equal(q2[0].val, 7_685_000_000);
  });

  it("ignora el DEF 14A aunque sea el presentado más tarde (SOFI 2025)", () => {
    const raw = rawFacts("SOFI", NET_INCOME);
    // El señuelo existe: el DEF 14A trae el anual 2025, presentado después del 10-K.
    const decoy = raw.find((f) => f.form === "DEF 14A" && f.start === "2025-01-01" && f.end === "2025-12-31");
    assert.ok(decoy);

    const facts = selectFilingFacts(raw);
    assert.ok(facts.every((f) => f.form !== "DEF 14A"));
    const fy2025 = facts.filter((f) => f.start === "2025-01-01" && f.end === "2025-12-31");
    assert.equal(fy2025.length, 1);
    assert.equal(fy2025[0].form, "10-K");
    assert.ok(fy2025[0].filed < decoy.filed);
  });

  it("ignora el DEF 14A de ELF (anual FY2026)", () => {
    const facts = selectFilingFacts(rawFacts("ELF", NET_INCOME));
    const fy2026 = facts.filter((f) => f.start === "2025-04-01" && f.end === "2026-03-31");
    assert.equal(fy2026.length, 1);
    assert.equal(fy2026[0].form, "10-K");
    assert.equal(fy2026[0].accn, "0001600033-26-000020");
  });

  it("se queda con la reexpresión más reciente (SPAC de SOFI: 10-K/A posterior)", () => {
    const facts = selectFilingFacts(rawFacts("SOFI", NET_INCOME));
    const spac = facts.filter((f) => f.start === "2020-07-10" && f.end === "2020-12-31");
    assert.equal(spac.length, 1);
    assert.equal(spac[0].form, "10-K/A");
    assert.equal(spac[0].val, -55_771_393);
  });

  it("en un empate de fecha de presentación gana la enmienda (dei de AMD, enero 2026)", () => {
    const facts = selectFilingFacts(
      rawFacts("AMD", "dei:EntityCommonStockSharesOutstanding", "shares"),
    );
    const cover = facts.filter((f) => f.end === "2026-01-30");
    assert.equal(cover.length, 1);
    assert.equal(cover[0].form, "10-K/A");
  });

  it("los instantes se deduplican por end", () => {
    const facts = selectFilingFacts(
      rawFacts("AMD", "us-gaap:CommonStockSharesOutstanding", "shares"),
    );
    const yearEnd = facts.filter((f) => f.end === "2025-12-27");
    assert.equal(yearEnd.length, 1);
    assert.equal(yearEnd[0].filed, "2026-11-04");
  });

  it("no usa fy, fp ni frame: dos copias del mismo período son un solo fact", () => {
    const facts = dedupeFacts([
      fact({ accn: "a-25", filed: "2025-05-01", val: 10 }),
      fact({ accn: "a-26", filed: "2026-05-01", val: 11 }),
    ]);
    assert.deepEqual(facts.map((f) => [f.accn, f.val]), [["a-26", 11]]);
  });

  it("el resultado no depende del orden de entrada", () => {
    const a = fact({ accn: "x-1", filed: "2026-05-01", form: "10-Q" });
    const b = fact({ accn: "x-2", filed: "2026-05-01", form: "10-Q/A", val: 2 });
    assert.deepEqual(dedupeFacts([a, b]), [b]);
    assert.deepEqual(dedupeFacts([b, a]), [b]);
  });
});

describe("durationDays y classifyDuration", () => {
  it("cuenta los dos extremos", () => {
    assert.equal(durationDays("2026-06-28", "2026-09-26"), 91);
    assert.equal(durationDays("2026-01-01", "2026-01-01"), 1);
  });

  it("clasifica las duraciones reales de los fixtures", () => {
    // AMD: trimestres de 13 semanas, 6M y 9M acumulados, año de 52 semanas.
    assert.equal(classifyDuration("2026-06-28", "2026-09-26"), "3M");
    assert.equal(classifyDuration("2025-12-28", "2026-06-27"), "6M");
    assert.equal(classifyDuration("2025-12-28", "2026-09-26"), "9M");
    assert.equal(classifyDuration("2024-12-29", "2025-12-27"), "12M");
    // AMD 2022: año de 53 semanas (371 días) y su Q4 de 14 semanas (98 días),
    // el período entre el cierre del 9M y el del anual.
    assert.equal(classifyDuration("2021-12-26", "2022-12-31"), "12M");
    assert.equal(durationDays("2022-09-25", "2022-12-31"), 98);
    assert.equal(classifyDuration("2022-09-25", "2022-12-31"), "3M");
    // ELF: trimestre de 90 días, 6M de 183 y 9M de 275.
    assert.equal(classifyDuration("2026-01-01", "2026-03-31"), "3M");
    assert.equal(classifyDuration("2026-04-01", "2026-09-30"), "6M");
    assert.equal(classifyDuration("2025-04-01", "2025-12-31"), "9M");
  });

  it("los períodos de la SPAC de SOFI que no son trimestres no clasifican como 3M", () => {
    // 83 días: fuera de todo rango.
    assert.equal(classifyDuration("2020-07-10", "2020-09-30"), null);
    // 175 días: entra como 6M, pero no empieza con un año fiscal (lo resuelve el calendario).
    assert.equal(classifyDuration("2020-07-10", "2020-12-31"), "6M");
  });

  it("fuera de los rangos no hay clase", () => {
    assert.equal(classifyDuration("2026-01-01", "2026-02-28"), null);
    assert.equal(classifyDuration("2026-01-01", "2026-04-20"), null);
    assert.equal(classifyDuration("2024-01-01", "2025-06-30"), null);
  });
});

// --- Calendario fiscal ---------------------------------------------------------

const CALENDAR_TAGS: readonly [TagRef, "USD" | "USD/shares"][] = [
  [REVENUE, "USD"],
  ["us-gaap:RevenuesNetOfInterestExpense", "USD"],
  [NET_INCOME, "USD"],
  ["us-gaap:NetCashProvidedByUsedInOperatingActivities", "USD"],
  ["us-gaap:EarningsPerShareDiluted", "USD/shares"],
];

/** Períodos (start/end) de las etiquetas de flujo de un fixture, ya deduplicados. */
function fixtureSpans(ticker: FixtureTicker): PeriodSpan[] {
  return CALENDAR_TAGS.flatMap(([tag, unit]) => spansOf(selectFilingFacts(rawFacts(ticker, tag, unit))));
}

function calendarOf(ticker: FixtureTicker) {
  const spans = fixtureSpans(ticker);
  const calendar = buildFiscalCalendar(spans);
  return { calendar, slots: buildPeriodSlots(calendar, spans) };
}

function slotFor(slots: readonly PeriodSlot[], start: string, end: string): PeriodSlot | undefined {
  return slots.find((slot) => slot.start === start && slot.end === end && slot.fiscalPeriod !== "FY");
}

describe("fiscalYearName", () => {
  it("nombra el año fiscal por el año en que termina", () => {
    assert.equal(fiscalYearName("2027-03-31"), 2027);
    assert.equal(fiscalYearName("2025-12-27"), 2025);
    assert.equal(fiscalYearName("2022-12-31"), 2022);
  });

  it("un cierre entre el 1 y el 7 de enero se nombra por el año anterior", () => {
    assert.equal(fiscalYearName("2028-01-01"), 2027);
    assert.equal(fiscalYearName("2028-01-07"), 2027);
    assert.equal(fiscalYearName("2028-01-08"), 2028);
  });
});

describe("periodKey", () => {
  it("arma claves estables", () => {
    assert.equal(periodKey(2027, "Q2"), "FY2027-Q2");
    assert.equal(periodKey(2025, "FY"), "FY2025");
  });
});

describe("calendario fiscal: ELF (cierra el 31 de marzo)", () => {
  const { calendar, slots } = calendarOf("ELF");

  it("julio–septiembre 2026 es FY2027-Q2", () => {
    const slot = slotFor(slots, "2026-07-01", "2026-09-30");
    assert.deepEqual(slot, {
      periodKey: "FY2027-Q2",
      fiscalYear: 2027,
      fiscalPeriod: "Q2",
      start: "2026-07-01",
      end: "2026-09-30",
    });
  });

  it("enero–marzo 2026 es FY2026-Q4", () => {
    assert.equal(slotFor(slots, "2026-01-01", "2026-03-31")?.periodKey, "FY2026-Q4");
  });

  it("el año en curso se estima a 12 meses", () => {
    const fy2027 = calendar.find((year) => year.fiscalYear === 2027);
    assert.deepEqual(fy2027, {
      fiscalYear: 2027,
      start: "2026-04-01",
      end: "2027-03-31",
      endSource: "estimated",
    });
  });

  it("el FY2022 cruza el inicio de la ventana y tiene sus cuatro trimestres", () => {
    const fy2022 = slots.filter((slot) => slot.fiscalYear === 2022);
    assert.deepEqual(
      fy2022.map((slot) => [slot.periodKey, slot.start, slot.end]),
      [
        ["FY2022-Q1", "2021-04-01", "2021-06-30"],
        ["FY2022-Q2", "2021-07-01", "2021-09-30"],
        ["FY2022-Q3", "2021-10-01", "2021-12-31"],
        ["FY2022-Q4", "2022-01-01", "2022-03-31"],
        ["FY2022", "2021-04-01", "2022-03-31"],
      ],
    );
  });
});

describe("calendario fiscal: AMD (52/53 semanas)", () => {
  const { calendar, slots } = calendarOf("AMD");

  it("2026-06-28 → 2026-09-26 es FY2026-Q3", () => {
    assert.equal(slotFor(slots, "2026-06-28", "2026-09-26")?.periodKey, "FY2026-Q3");
  });

  it("2025-09-28 → 2025-12-27 es FY2025-Q4, aunque ningún fact dura 3 meses (sale del 9M y el anual)", () => {
    assert.equal(slotFor(slots, "2025-09-28", "2025-12-27")?.periodKey, "FY2025-Q4");
  });

  it("el año de 53 semanas 2022 es FY2022 y su Q4 dura 98 días", () => {
    const fy2022 = calendar.find((year) => year.fiscalYear === 2022);
    assert.deepEqual(fy2022, {
      fiscalYear: 2022,
      start: "2021-12-26",
      end: "2022-12-31",
      endSource: "annual",
    });
    assert.equal(slotFor(slots, "2022-09-25", "2022-12-31")?.periodKey, "FY2022-Q4");
  });

  it("el año en curso se estima a 52 semanas, como el anterior", () => {
    const fy2026 = calendar.find((year) => year.fiscalYear === 2026);
    assert.deepEqual(fy2026, {
      fiscalYear: 2026,
      start: "2025-12-28",
      end: "2026-12-26",
      endSource: "estimated",
    });
  });

  it("el año en curso no tiene período FY ni trimestres futuros", () => {
    const fy2026 = slots.filter((slot) => slot.fiscalYear === 2026).map((slot) => slot.periodKey);
    assert.deepEqual(fy2026, ["FY2026-Q1", "FY2026-Q2", "FY2026-Q3"]);
  });
});

describe("calendario fiscal: SOFI (año calendario)", () => {
  const { calendar, slots } = calendarOf("SOFI");

  it("los trimestres coinciden con los trimestres calendario", () => {
    assert.equal(slotFor(slots, "2026-07-01", "2026-09-30")?.periodKey, "FY2026-Q3");
    assert.equal(slotFor(slots, "2025-10-01", "2025-12-31")?.periodKey, "FY2025-Q4");
    assert.equal(slotFor(slots, "2024-07-01", "2024-09-30")?.periodKey, "FY2024-Q3");
    assert.equal(slotFor(slots, "2023-07-01", "2023-09-30")?.periodKey, "FY2023-Q3");
  });

  it("el año en curso termina el 31 de diciembre", () => {
    const fy2026 = calendar.find((year) => year.fiscalYear === 2026);
    assert.equal(fy2026?.end, "2026-12-31");
    assert.equal(fy2026?.endSource, "estimated");
  });

  it("la SPAC (inicio 2020-07-10) no abre un año fiscal ni un período", () => {
    assert.ok(calendar.every((year) => year.start !== "2020-07-10"));
    assert.ok(slots.every((slot) => slot.start !== "2020-07-10"));
  });

  it("todos los años fiscales son consecutivos, sin huecos ni solapamientos", () => {
    for (let i = 1; i < calendar.length; i++) {
      assert.equal(calendar[i].start, addDays(calendar[i - 1].end, 1));
    }
  });
});

describe("buildFiscalCalendar con datos sintéticos", () => {
  it("rellena un año sin anual entre dos que sí lo tienen", () => {
    const calendar = buildFiscalCalendar([
      { start: "2020-01-01", end: "2020-12-31" },
      { start: "2022-01-01", end: "2022-12-31" },
    ]);
    assert.deepEqual(
      calendar.map((year) => [year.fiscalYear, year.start, year.end, year.endSource]),
      [
        [2020, "2020-01-01", "2020-12-31", "annual"],
        [2021, "2021-01-01", "2021-12-31", "next-year"],
        [2022, "2022-01-01", "2022-12-31", "annual"],
      ],
    );
  });

  it("sin anuales usa el inicio de los acumulados", () => {
    const calendar = buildFiscalCalendar([
      { start: "2026-02-01", end: "2026-04-30" },
      { start: "2026-02-01", end: "2026-07-31" },
    ]);
    assert.deepEqual(calendar, [
      { fiscalYear: 2027, start: "2026-02-01", end: "2027-01-31", endSource: "estimated" },
    ]);
  });

  it("sin períodos no hay calendario", () => {
    assert.deepEqual(buildFiscalCalendar([]), []);
  });
});
