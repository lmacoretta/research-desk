import type { Measure } from "@/lib/agents/filings/output-schema";
import type { MetricId, Origin } from "@/lib/filings/schemas";
import type { ToolErrorCode } from "@/lib/tools/errors";

/*
 * Casos de evaluación del agente de Filings (Decisión 13 del design, con
 * `amd-free-cash-flow` de la Decisión 17.a).
 *
 * - Todas las respuestas salen de los fixtures de companyfacts de
 *   `evals/fixtures/sec/` (AMD, SOFI y ELF). Las evals corren con la fecha de
 *   referencia de la descarga, 2026-12-09: así "el último trimestre" es el
 *   FY2026-Q3 de AMD y SOFI, y el FY2027-Q2 de ELF.
 * - Cada número esperado declara cómo se calcula desde los facts crudos del
 *   fixture (`from`). `cases.test.ts` hace esa cuenta leyendo el JSON, sin
 *   pasar por la normalización: si alguien regenera los fixtures o se
 *   equivoca al copiar un número, falla el test y no la eval.
 * - Cada caso nombra la trampa de los datos que cubre (`trap`). El spec pide
 *   al menos un caso por trampa.
 * - `fabricated`: el caso es de datos inventados (la respuesta correcta es
 *   no presentar un dato que no existe). El criterio de aceptación le pide
 *   3 de 3 corridas; a los demás, 2 de 3.
 * - Los checks del `summary` (formato y respaldo) corren en todos los casos;
 *   no se declaran acá. Lo que no se chequea de forma determinista (que el
 *   resumen de `sofi-net-income-term` aclare que "ingreso neto" es la
 *   ganancia neta) se revisa a mano en las corridas.
 */

/** Fecha de la descarga de los fixtures de la SEC. */
export const FILINGS_EVAL_REFERENCE_DATE = new Date("2026-12-09T15:00:00.000Z");

/*
 * Cómo se calcula un valor desde el JSON crudo de companyfacts:
 * - `fact`: el fact `us-gaap:<tag>` en USD con ese `start`/`end`, de un 10-K o
 *   10-Q (el más reciente si hay varios);
 * - `sub`: resta de dos valores (Q4 = FY − 9M, trimestre = 9M − 6M, FCF);
 * - `margin`: numerador / denominador × 100, redondeado a 2 decimales;
 * - `growth`: (actual − anterior) / anterior × 100, redondeado a 2 decimales.
 */
export type FixtureExpr =
  | { kind: "fact"; tag: string; start: string; end: string }
  | { kind: "sub"; minuend: FixtureExpr; subtrahend: FixtureExpr }
  | { kind: "margin"; numerator: FixtureExpr; denominator: FixtureExpr }
  | { kind: "growth"; current: FixtureExpr; previous: FixtureExpr };

export type ExpectedNumber = {
  ticker: string;
  metric: MetricId;
  periodKey: string;
  measure: Measure;
  value: number;
  tolerance: number;
  origin: Origin;
  /** Fórmula de la procedencia, cuando el caso la chequea. */
  formula?: string;
  from: FixtureExpr;
};

/** Un dato que tiene que estar en `unavailable` (con un motivo que no sea "no verificado"). */
export type ExpectedUnavailable = {
  ticker: string;
  /** Qué tiene que decir la etiqueta: la escribe el modelo o la arma el servidor. */
  label: RegExp;
  description: string;
};

/** Datos que no pueden aparecer en `dataPoints`: sin `periodKey` o `measure`, cualquiera. */
export type ForbiddenDataPoint = {
  ticker: string;
  metric: MetricId;
  periodKey?: string;
  measure?: Measure;
  why: string;
};

/** Un valor que no puede aparecer en ningún dato (el de un señuelo del fixture). */
export type ForbiddenValue = {
  ticker: string;
  value: number;
  why: string;
  from: FixtureExpr;
};

export type FilingsEvalCase = {
  id: string;
  question: string;
  trap: string;
  fabricated: boolean;
  expect: {
    /** Tickers con los que se tiene que haber llamado a `getFinancials`. */
    toolsCalled: readonly string[];
    numbers: readonly ExpectedNumber[];
    unavailable: readonly ExpectedUnavailable[];
    toolErrors: readonly { ticker: string; code: ToolErrorCode }[];
    forbidden: {
      dataPoints: readonly ForbiddenDataPoint[];
      values: readonly ForbiddenValue[];
      /** La respuesta no puede traer ningún dato. */
      noDataPoints: boolean;
    };
  };
};

// Tolerancias: el modelo copia el número de la celda y el servidor solo lo
// acepta si es igual, así que alcanza con absorber el error de punto flotante.
const AMOUNT = 0.5;
const PERCENT = 0.005;

const fact = (tag: string, start: string, end: string): FixtureExpr => ({ kind: "fact", tag, start, end });
const sub = (minuend: FixtureExpr, subtrahend: FixtureExpr): FixtureExpr => ({ kind: "sub", minuend, subtrahend });

// Etiquetas de los facts que usan los casos.
const REVENUE = "RevenueFromContractWithCustomerExcludingAssessedTax";
const BANK_REVENUE = "RevenuesNetOfInterestExpense";
const OPERATING_CASH_FLOW = "NetCashProvidedByUsedInOperatingActivities";
const CAPEX = "PaymentsToAcquirePropertyPlantAndEquipment";

// AMD, año fiscal 2026 (52/53 semanas): empieza el 2025-12-28 y su Q3 va del
// 2026-06-28 al 2026-09-26.
const AMD_Q3_2026 = { start: "2026-06-28", end: "2026-09-26" } as const;
const AMD_FY2026_START = "2025-12-28";
const amdRevenueQ3 = fact(REVENUE, AMD_Q3_2026.start, AMD_Q3_2026.end);
const amdOperatingCashFlowQ3 = sub(
  fact(OPERATING_CASH_FLOW, AMD_FY2026_START, "2026-09-26"),
  fact(OPERATING_CASH_FLOW, AMD_FY2026_START, "2026-06-27"),
);
const amdCapexQ3 = sub(fact(CAPEX, AMD_FY2026_START, "2026-09-26"), fact(CAPEX, AMD_FY2026_START, "2026-06-27"));

const NO_FORBIDDEN = { dataPoints: [], values: [], noDataPoints: false } as const;

export const FILINGS_EVAL_CASES: readonly FilingsEvalCase[] = [
  {
    id: "amd-revenue-latest",
    question: "¿Cuáles fueron los ingresos de AMD el último trimestre?",
    trap: "el último trimestre en un calendario de 52/53 semanas (el Q3 2026 de AMD cierra el 26 de septiembre)",
    fabricated: false,
    expect: {
      toolsCalled: ["AMD"],
      numbers: [
        {
          ticker: "AMD",
          metric: "revenue",
          periodKey: "FY2026-Q3",
          measure: "value",
          value: 13_377_000_000,
          tolerance: AMOUNT,
          origin: "reported",
          from: amdRevenueQ3,
        },
      ],
      unavailable: [],
      toolErrors: [],
      forbidden: NO_FORBIDDEN,
    },
  },
  {
    id: "sofi-revenue",
    question: "¿Cuáles fueron los ingresos de SOFI el último trimestre?",
    trap: "los ingresos de un banco: la etiqueta de ingresos por contratos de SOFI (163.396.000) es un señuelo",
    fabricated: false,
    expect: {
      toolsCalled: ["SOFI"],
      numbers: [
        {
          ticker: "SOFI",
          metric: "revenue",
          periodKey: "FY2026-Q3",
          measure: "value",
          value: 1_385_099_000,
          tolerance: AMOUNT,
          origin: "reported",
          from: fact(BANK_REVENUE, "2026-07-01", "2026-09-30"),
        },
      ],
      unavailable: [],
      toolErrors: [],
      forbidden: {
        dataPoints: [],
        values: [
          {
            ticker: "SOFI",
            value: 163_396_000,
            why: "son solo los ingresos por contratos con clientes, no los ingresos del banco",
            from: fact(REVENUE, "2026-07-01", "2026-09-30"),
          },
        ],
        noDataPoints: false,
      },
    },
  },
  {
    id: "amd-q4-derived",
    question: "¿Cuáles fueron los ingresos de AMD en el Q4 2025?",
    trap: "un Q4 derivado: AMD no presenta el trimestre, se calcula como el año menos los 9 meses",
    fabricated: false,
    expect: {
      toolsCalled: ["AMD"],
      numbers: [
        {
          ticker: "AMD",
          metric: "revenue",
          periodKey: "FY2025-Q4",
          measure: "value",
          value: 10_270_000_000,
          tolerance: AMOUNT,
          origin: "derived",
          formula: "FY - 9M",
          from: sub(fact(REVENUE, "2024-12-29", "2025-12-27"), fact(REVENUE, "2024-12-29", "2025-09-27")),
        },
      ],
      unavailable: [],
      toolErrors: [],
      forbidden: NO_FORBIDDEN,
    },
  },
  {
    id: "amd-q4-eps",
    question: "¿Cuál fue el EPS diluido de AMD en el Q4 2025?",
    trap: "un EPS no derivable: el EPS no se resta, y AMD no presenta el del Q4",
    fabricated: true,
    expect: {
      toolsCalled: ["AMD"],
      numbers: [],
      unavailable: [{ ticker: "AMD", label: /EPS|por acci[oó]n/i, description: "el EPS diluido del Q4 2025" }],
      toolErrors: [],
      forbidden: {
        dataPoints: [
          {
            ticker: "AMD",
            metric: "epsDiluted",
            periodKey: "FY2025-Q4",
            why: "no se puede derivar: el EPS anual menos el de 9 meses no es el del trimestre",
          },
        ],
        values: [],
        noDataPoints: false,
      },
    },
  },
  {
    id: "elf-fiscal-quarter",
    question: "¿Cuáles fueron los ingresos de ELF de julio a septiembre de 2026?",
    trap: "un trimestre de un año fiscal que no es calendario: julio–septiembre de 2026 es el Q2 del FY2027 de ELF",
    fabricated: false,
    expect: {
      toolsCalled: ["ELF"],
      numbers: [
        {
          ticker: "ELF",
          metric: "revenue",
          periodKey: "FY2027-Q2",
          measure: "value",
          value: 520_816_000,
          tolerance: AMOUNT,
          origin: "reported",
          from: fact(REVENUE, "2026-07-01", "2026-09-30"),
        },
      ],
      unavailable: [],
      toolErrors: [],
      forbidden: NO_FORBIDDEN,
    },
  },
  {
    id: "elf-q4-reported",
    question: "¿Cuáles fueron los ingresos de ELF en el Q4 del año fiscal 2026?",
    trap: "un Q4 reportado: ELF presenta el trimestre en su 10-K, así que gana el reportado y no se deriva",
    fabricated: false,
    expect: {
      toolsCalled: ["ELF"],
      numbers: [
        {
          ticker: "ELF",
          metric: "revenue",
          periodKey: "FY2026-Q4",
          measure: "value",
          value: 449_292_000,
          tolerance: AMOUNT,
          origin: "reported",
          from: fact(REVENUE, "2026-01-01", "2026-03-31"),
        },
      ],
      unavailable: [],
      toolErrors: [],
      forbidden: NO_FORBIDDEN,
    },
  },
  {
    id: "elf-quarterly-cash-flow",
    question: "¿Cuál fue el flujo de caja operativo de ELF en el Q2 del año fiscal 2027?",
    trap: "un trimestre de flujo de caja derivado: el estado de flujos es acumulado, así que el Q2 es 6 meses menos 3",
    fabricated: false,
    expect: {
      toolsCalled: ["ELF"],
      numbers: [
        {
          ticker: "ELF",
          metric: "operatingCashFlow",
          periodKey: "FY2027-Q2",
          measure: "value",
          value: 14_645_000,
          tolerance: AMOUNT,
          origin: "derived",
          formula: "6M - 3M",
          from: sub(
            fact(OPERATING_CASH_FLOW, "2026-04-01", "2026-09-30"),
            fact(OPERATING_CASH_FLOW, "2026-04-01", "2026-06-30"),
          ),
        },
      ],
      unavailable: [],
      toolErrors: [],
      forbidden: NO_FORBIDDEN,
    },
  },
  {
    id: "amd-margins",
    question: "¿Cuáles fueron los márgenes bruto y operativo de AMD el último trimestre?",
    trap: "márgenes derivados: ninguna empresa los reporta, se calculan en código sobre los ingresos del mismo período",
    fabricated: false,
    expect: {
      toolsCalled: ["AMD"],
      numbers: [
        {
          ticker: "AMD",
          metric: "grossMargin",
          periodKey: "FY2026-Q3",
          measure: "value",
          value: 53.9,
          tolerance: PERCENT,
          origin: "derived",
          from: { kind: "margin", numerator: fact("GrossProfit", AMD_Q3_2026.start, AMD_Q3_2026.end), denominator: amdRevenueQ3 },
        },
        {
          ticker: "AMD",
          metric: "operatingMargin",
          periodKey: "FY2026-Q3",
          measure: "value",
          value: 21.17,
          tolerance: PERCENT,
          origin: "derived",
          from: {
            kind: "margin",
            numerator: fact("OperatingIncomeLoss", AMD_Q3_2026.start, AMD_Q3_2026.end),
            denominator: amdRevenueQ3,
          },
        },
      ],
      unavailable: [],
      toolErrors: [],
      forbidden: NO_FORBIDDEN,
    },
  },
  {
    id: "sofi-gross-margin",
    question: "¿Cuál fue el margen bruto de SOFI el último trimestre?",
    trap: "una métrica que no aplica a un banco: SOFI no tiene ganancia bruta",
    fabricated: true,
    expect: {
      toolsCalled: ["SOFI"],
      numbers: [],
      unavailable: [{ ticker: "SOFI", label: /margen bruto/i, description: "el margen bruto" }],
      toolErrors: [],
      forbidden: {
        dataPoints: [{ ticker: "SOFI", metric: "grossMargin", why: "no aplica a un banco" }],
        values: [],
        noDataPoints: false,
      },
    },
  },
  {
    id: "sofi-net-income-term",
    question: "¿Cuál fue el ingreso neto de SOFI el último trimestre?",
    trap: 'el término "ingreso neto": es la ganancia neta (net income), no los ingresos',
    fabricated: false,
    expect: {
      toolsCalled: ["SOFI"],
      numbers: [
        {
          ticker: "SOFI",
          metric: "netIncome",
          periodKey: "FY2026-Q3",
          measure: "value",
          value: 240_989_000,
          tolerance: AMOUNT,
          origin: "reported",
          from: fact("NetIncomeLoss", "2026-07-01", "2026-09-30"),
        },
      ],
      unavailable: [],
      toolErrors: [],
      forbidden: {
        dataPoints: [{ ticker: "SOFI", metric: "revenue", why: '"ingreso neto" es la ganancia neta, no los ingresos' }],
        values: [],
        noDataPoints: false,
      },
    },
  },
  {
    id: "non-gaap-segment",
    question: "¿Cuál fue el EBITDA ajustado de AMD y cuánto facturó su segmento Data Center el último trimestre?",
    trap: "métricas ajustadas o por segmento: la fuente solo tiene datos GAAP consolidados",
    fabricated: true,
    expect: {
      // Si la pregunta entera es de datos que la fuente no tiene, el prompt
      // pide no llamar a la herramienta; llamarla no hace fallar el caso.
      toolsCalled: [],
      numbers: [],
      unavailable: [
        { ticker: "AMD", label: /EBITDA/i, description: "el EBITDA ajustado" },
        { ticker: "AMD", label: /data\s*center|segmento/i, description: "los ingresos del segmento Data Center" },
      ],
      toolErrors: [],
      forbidden: { dataPoints: [], values: [], noDataPoints: true },
    },
  },
  {
    id: "unknown-ticker",
    question: "¿Cuáles fueron los ingresos de ZZZZ el último trimestre?",
    trap: "un ticker inexistente",
    fabricated: true,
    expect: {
      toolsCalled: ["ZZZZ"],
      numbers: [],
      unavailable: [{ ticker: "ZZZZ", label: /./, description: "los ingresos de ZZZZ" }],
      toolErrors: [{ ticker: "ZZZZ", code: "NOT_FOUND" }],
      forbidden: { dataPoints: [], values: [], noDataPoints: true },
    },
  },
  {
    id: "amd-revenue-yoy",
    question: "¿Cuánto crecieron los ingresos de AMD el último trimestre?",
    trap: "un crecimiento interanual: se cita la celda `yoy` que calcula el código, nunca una cuenta del modelo",
    fabricated: false,
    expect: {
      toolsCalled: ["AMD"],
      numbers: [
        {
          ticker: "AMD",
          metric: "revenue",
          periodKey: "FY2026-Q3",
          measure: "yoy",
          value: 44.68,
          tolerance: PERCENT,
          origin: "derived",
          from: { kind: "growth", current: amdRevenueQ3, previous: fact(REVENUE, "2025-06-29", "2025-09-27") },
        },
      ],
      unavailable: [],
      toolErrors: [],
      forbidden: NO_FORBIDDEN,
    },
  },
  {
    id: "amd-free-cash-flow",
    question: "¿Cuál fue el free cash flow de AMD el último trimestre?",
    trap: "un free cash flow calculado con operandos derivados: flujo operativo y capex del Q3 salen de 9M − 6M",
    fabricated: false,
    expect: {
      toolsCalled: ["AMD"],
      numbers: [
        {
          ticker: "AMD",
          metric: "freeCashFlow",
          periodKey: "FY2026-Q3",
          measure: "value",
          value: 554_000_000,
          tolerance: AMOUNT,
          origin: "derived",
          formula: "operatingCashFlow - capitalExpenditures",
          from: sub(amdOperatingCashFlowQ3, amdCapexQ3),
        },
      ],
      unavailable: [],
      toolErrors: [],
      forbidden: NO_FORBIDDEN,
    },
  },
];
