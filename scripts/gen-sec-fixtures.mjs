/*
 * Genera los fixtures de `evals/fixtures/sec/` a partir de datos reales de la
 * SEC (Decisión 13 del design de add-filings-agent).
 *
 *   node --env-file=.env.local scripts/gen-sec-fixtures.mjs [--raw-dir <dir>]
 *   node scripts/gen-sec-fixtures.mjs --from-raw <dir>
 *
 * - Baja el mapa de tickers y companyfacts de AMD, SOFI y ELF de los dos
 *   hosts fijos de la SEC, con el User-Agent de `SEC_USER_AGENT`. El valor
 *   nunca se imprime: un error solo nombra la variable.
 * - `--raw-dir` guarda además las respuestas sin recortar (para inspeccionar).
 *   `--from-raw` recorta desde esas copias, sin red.
 * - Recorta conservando la forma exacta de la SEC, así el modo fixtures pasa
 *   por el mismo parseo que el modo en vivo:
 *   - el mapa, solo con las tres empresas;
 *   - companyfacts, solo con las etiquetas de `KEEP_TAGS` (las del mapa de
 *     métricas, la de clasificación de bancos y los señuelos) y los facts con
 *     `end` ≥ 2020-01-01, de cualquier formulario (los `DEF 14A` son señuelo);
 *   - solo facts presentados hasta la fecha de referencia de las evals
 *     (`filed` ≤ 2026-12-09): regenerar otro día no mete un filing nuevo y los
 *     valores esperados no se mueven (Decisión 17.a).
 * - Comprueba que los señuelos siguen ahí y falla si alguno falta: sin ellos,
 *   las trampas que prueban las evals dejarían de existir.
 * - Cada fact va en una línea, así un cambio de datos se lee en el diff.
 *
 * Sobrescribe los archivos existentes.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TICKER_MAP_URL = "https://www.sec.gov/files/company_tickers.json";
const COMPANY_FACTS_BASE_URL = "https://data.sec.gov/api/xbrl/companyfacts/";
const TICKERS = ["AMD", "SOFI", "ELF"];
const MIN_END = "2020-01-01";
const MAX_FILED = "2026-12-09";
const OUT_DIR = join("evals", "fixtures", "sec");
const TIMEOUT_MS = 30_000;
// Muy por debajo del tope de 10 pedidos/s de la SEC.
const PAUSE_MS = 500;

/*
 * Etiquetas que se conservan. Tiene que incluir todas las del mapa de
 * métricas (`lib/filings/templates.ts`, Decisión 7): si se suma una ahí,
 * se suma acá y se regeneran los fixtures.
 */
const METRIC_TAGS = [
  // revenue
  "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax",
  "us-gaap:Revenues",
  "us-gaap:RevenueFromContractWithCustomerIncludingAssessedTax",
  "us-gaap:SalesRevenueNet",
  "us-gaap:RevenuesNetOfInterestExpense",
  // grossProfit, operatingIncome, netIncome
  "us-gaap:GrossProfit",
  "us-gaap:OperatingIncomeLoss",
  "us-gaap:NetIncomeLoss",
  "us-gaap:NetIncomeLossAvailableToCommonStockholdersBasic",
  "us-gaap:ProfitLoss",
  // operatingCashFlow
  "us-gaap:NetCashProvidedByUsedInOperatingActivities",
  "us-gaap:NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
  // capitalExpenditures (Decisión 17.a)
  "us-gaap:PaymentsToAcquireProductiveAssets",
  "us-gaap:PaymentsToAcquirePropertyPlantAndEquipment",
  // EPS
  "us-gaap:EarningsPerShareBasic",
  "us-gaap:EarningsPerShareDiluted",
  "us-gaap:EarningsPerShareBasicAndDiluted",
  // acciones
  "us-gaap:WeightedAverageNumberOfSharesOutstandingBasic",
  "us-gaap:WeightedAverageNumberOfDilutedSharesOutstanding",
  "us-gaap:CommonStockSharesOutstanding",
  "dei:EntityCommonStockSharesOutstanding",
];

// El predicado de banco pide `RevenuesNetOfInterestExpense` y `NoninterestIncome`.
const CLASSIFICATION_TAGS = ["us-gaap:NoninterestIncome"];

/*
 * Señuelos: datos que la normalización tiene que ignorar o no confundir.
 * Si el recorte los perdiera, el test que prueba la trampa pasaría sin probar
 * nada. Cada uno se verifica después de recortar.
 */
const DECOY_TAGS = [
  // AMD: tiene intereses netos, pero no es un banco.
  "us-gaap:InterestIncomeExpenseNet",
  // AMD: capex devengado y todavía no pagado; no es un pago del período.
  "us-gaap:CapitalExpendituresIncurredButNotYetPaid",
  // SOFI: línea de software aparte de su capex, que no se suma.
  "us-gaap:PaymentsForSoftware",
];

const KEEP_TAGS = new Set([...METRIC_TAGS, ...CLASSIFICATION_TAGS, ...DECOY_TAGS]);

const DECOYS = [
  {
    name: "SOFI: ingresos por contratos con clientes (solo comisiones, 163,4 M en el Q3 2026)",
    check: (facts) =>
      usd(facts.SOFI, "us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax").some(
        (fact) => fact.start === "2026-07-01" && fact.end === "2026-09-30" && fact.val === 163_396_000,
      ),
  },
  {
    name: "SOFI: ingresos netos de intereses (1.385,1 M en el Q3 2026)",
    check: (facts) =>
      usd(facts.SOFI, "us-gaap", "RevenuesNetOfInterestExpense").some(
        (fact) => fact.start === "2026-07-01" && fact.end === "2026-09-30" && fact.val === 1_385_099_000,
      ),
  },
  {
    name: "SOFI: NoninterestIncome (clasificación como banco)",
    check: (facts) => usd(facts.SOFI, "us-gaap", "NoninterestIncome").length > 0,
  },
  {
    // Desde la 4b es respaldo de la ganancia neta en `standard`, pero SOFI es
    // banco y la informa además de NetIncomeLoss: sigue siendo un señuelo.
    name: "SOFI: NetIncomeLossAvailableToCommonStockholdersBasic",
    check: (facts) =>
      usd(facts.SOFI, "us-gaap", "NetIncomeLossAvailableToCommonStockholdersBasic").length > 0,
  },
  {
    name: "AMD: InterestIncomeExpenseNet sin ser banco",
    check: (facts) =>
      usd(facts.AMD, "us-gaap", "InterestIncomeExpenseNet").length > 0 &&
      usd(facts.AMD, "us-gaap", "RevenuesNetOfInterestExpense").length === 0,
  },
  // AMD no tiene facts de DEF 14A en companyfacts; SOFI y ELF sí. Son una
  // trampa porque repiten la ganancia neta anual con el mismo start/end que
  // el 10-K y una fecha de presentación posterior: sin filtrar por
  // formulario, "el presentado más recientemente" sería el DEF 14A.
  ...["SOFI", "ELF"].map((ticker) => ({
    name: `${ticker}: ganancia neta anual en un DEF 14A (fy/fp en null), presentado después del 10-K`,
    check: (facts) => {
      const netIncome = usd(facts[ticker], "us-gaap", "NetIncomeLoss");
      return netIncome.some(
        (proxy) =>
          proxy.form === "DEF 14A" &&
          proxy.fy === null &&
          proxy.fp === null &&
          netIncome.some(
            (annual) =>
              annual.form === "10-K" &&
              annual.start === proxy.start &&
              annual.end === proxy.end &&
              annual.filed < proxy.filed,
          ),
      );
    },
  })),
  {
    name: "AMD: ingresos del Q2 2025 repetidos como comparativo (10-Q de 2025 y de 2026)",
    check: (facts) => {
      const copies = usd(facts.AMD, "us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax").filter(
        (fact) => fact.start === "2025-03-30" && fact.end === "2025-06-28" && fact.form === "10-Q",
      );
      return new Set(copies.map((fact) => fact.accn)).size >= 2;
    },
  },
  {
    name: "ELF: un trimestre repetido en varios 10-K",
    check: (facts) => {
      const byPeriod = new Map();
      for (const fact of usd(facts.ELF, "us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax")) {
        if (fact.form !== "10-K" || !fact.start) continue;
        const key = `${fact.start}/${fact.end}`;
        byPeriod.set(key, new Set([...(byPeriod.get(key) ?? []), fact.accn]));
      }
      return [...byPeriod.values()].some((accns) => accns.size >= 2);
    },
  },
  {
    name: "AMD: anual y 9 meses de 2025 (para derivar el Q4: 34.639 M − 24.369 M)",
    check: (facts) => {
      const revenue = usd(facts.AMD, "us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax");
      const has = (start, end, val) =>
        revenue.some((fact) => fact.start === start && fact.end === end && fact.val === val);
      return has("2024-12-29", "2025-12-27", 34_639_000_000) && has("2024-12-29", "2025-09-27", 24_369_000_000);
    },
  },
  {
    name: "AMD: capex de 9 y 6 meses de 2026 (para derivar el Q3: 1.845 M − 1.197 M)",
    check: (facts) => {
      const capex = usd(facts.AMD, "us-gaap", "PaymentsToAcquirePropertyPlantAndEquipment");
      const has = (start, end, val) =>
        capex.some((fact) => fact.start === start && fact.end === end && fact.val === val);
      return has("2025-12-28", "2026-09-26", 1_845_000_000) && has("2025-12-28", "2026-06-27", 1_197_000_000);
    },
  },
  {
    name: "AMD: CapitalExpendituresIncurredButNotYetPaid (capex devengado, no pagado)",
    check: (facts) => usd(facts.AMD, "us-gaap", "CapitalExpendituresIncurredButNotYetPaid").length > 0,
  },
  {
    name: "SOFI: capex del 6M 2026 en ProductiveAssets y del 9M 2026 en PropertyPlantAndEquipment",
    check: (facts) => {
      const at = (tag, end) =>
        usd(facts.SOFI, "us-gaap", tag).filter((fact) => fact.start === "2026-01-01" && fact.end === end);
      return (
        at("PaymentsToAcquireProductiveAssets", "2026-06-30").length > 0 &&
        at("PaymentsToAcquireProductiveAssets", "2026-09-30").length === 0 &&
        at("PaymentsToAcquirePropertyPlantAndEquipment", "2026-09-30").length > 0 &&
        at("PaymentsToAcquirePropertyPlantAndEquipment", "2026-06-30").length === 0
      );
    },
  },
  {
    name: "SOFI: PaymentsForSoftware (línea aparte, no se suma)",
    check: (facts) => usd(facts.SOFI, "us-gaap", "PaymentsForSoftware").length > 0,
  },
];

function usd(companyFacts, taxonomy, tag) {
  return companyFacts?.facts?.[taxonomy]?.[tag]?.units?.USD ?? [];
}

function allFacts(companyFacts) {
  return Object.values(companyFacts?.facts ?? {}).flatMap((tags) =>
    Object.values(tags).flatMap((concept) => Object.values(concept.units ?? {}).flat()),
  );
}

// --- Argumentos ----------------------------------------------------------------

function parseArgs(argv) {
  const args = { rawDir: null, fromRaw: null };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--raw-dir") args.rawDir = argv[++index];
    else if (argv[index] === "--from-raw") args.fromRaw = argv[++index];
    else throw new Error(`Unknown argument: ${argv[index]}`);
  }
  return args;
}

// --- Descarga ------------------------------------------------------------------

function userAgent() {
  const value = process.env.SEC_USER_AGENT?.trim() ?? "";
  const words = value.split(/\s+/);
  if (words.length < 2 || !words.some((word) => /^[^@]+@[^@]+$/.test(word))) {
    // Nunca el valor: solo el nombre de la variable.
    throw new Error("SEC_USER_AGENT is missing or invalid (expected a name and an email)");
  }
  return value;
}

async function getJson(url, agent) {
  const response = await fetch(url, {
    headers: { "User-Agent": agent, "Accept-Encoding": "gzip, deflate", Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`SEC responded ${response.status} for ${new URL(url).pathname}`);
  }
  return response.json();
}

const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));

function cikName(cik) {
  return `CIK${String(cik).padStart(10, "0")}`;
}

async function download(rawDir) {
  const agent = userAgent();
  const fetchedAt = new Date().toISOString();
  const tickerMap = await getJson(TICKER_MAP_URL, agent);
  const facts = {};
  for (const ticker of TICKERS) {
    const entry = Object.values(tickerMap).find((item) => item.ticker === ticker);
    if (!entry) throw new Error(`${ticker} is not in the SEC ticker map`);
    await pause();
    facts[ticker] = await getJson(new URL(`${cikName(entry.cik_str)}.json`, COMPANY_FACTS_BASE_URL), agent);
  }
  if (rawDir) {
    mkdirSync(rawDir, { recursive: true });
    writeFileSync(join(rawDir, "company_tickers.json"), JSON.stringify(tickerMap));
    for (const ticker of TICKERS) {
      writeFileSync(join(rawDir, `${ticker}.json`), JSON.stringify(facts[ticker]));
    }
    writeFileSync(join(rawDir, "fetched-at.txt"), fetchedAt);
  }
  return { tickerMap, facts, fetchedAt };
}

function readRaw(rawDir) {
  const read = (name) => JSON.parse(readFileSync(join(rawDir, name), "utf8"));
  const facts = Object.fromEntries(TICKERS.map((ticker) => [ticker, read(`${ticker}.json`)]));
  const fetchedAt = readFileSync(join(rawDir, "fetched-at.txt"), "utf8").trim();
  return { tickerMap: read("company_tickers.json"), facts, fetchedAt };
}

// --- Recorte -------------------------------------------------------------------

function trimTickerMap(tickerMap) {
  return Object.fromEntries(
    Object.entries(tickerMap).filter(([, item]) => TICKERS.includes(item.ticker)),
  );
}

function trimCompanyFacts(companyFacts) {
  const facts = {};
  for (const [taxonomy, tags] of Object.entries(companyFacts.facts)) {
    for (const [tag, concept] of Object.entries(tags)) {
      if (!KEEP_TAGS.has(`${taxonomy}:${tag}`)) continue;
      const units = {};
      for (const [unit, items] of Object.entries(concept.units)) {
        const kept = items.filter((fact) => fact.end >= MIN_END && fact.filed <= MAX_FILED);
        if (kept.length > 0) units[unit] = kept;
      }
      if (Object.keys(units).length === 0) continue;
      facts[taxonomy] ??= {};
      facts[taxonomy][tag] = { ...concept, units };
    }
  }
  return { ...companyFacts, facts };
}

// Indentado, pero con cada fact en una sola línea.
function format(value) {
  const facts = [];
  const text = JSON.stringify(
    value,
    (key, item) => {
      if (item && typeof item === "object" && !Array.isArray(item) && "accn" in item) {
        facts.push(JSON.stringify(item));
        return `@@fact:${facts.length - 1}@@`;
      }
      return item;
    },
    2,
  );
  const result = text.replace(/"@@fact:(\d+)@@"/g, (_, index) => facts[Number(index)]);
  if (result.includes("@@fact:")) throw new Error("A fact placeholder was not replaced");
  // El JSON formateado tiene que decir exactamente lo mismo que el objeto.
  if (JSON.stringify(JSON.parse(result)) !== JSON.stringify(value)) {
    throw new Error("Formatted JSON differs from the trimmed data");
  }
  return result + "\n";
}

// --- Main ------------------------------------------------------------------------

const args = parseArgs(process.argv.slice(2));
const raw = args.fromRaw ? readRaw(args.fromRaw) : await download(args.rawDir);

const trimmed = {
  tickerMap: trimTickerMap(raw.tickerMap),
  facts: Object.fromEntries(TICKERS.map((ticker) => [ticker, trimCompanyFacts(raw.facts[ticker])])),
};

const missing = DECOYS.filter((decoy) => !decoy.check(trimmed.facts));
for (const decoy of DECOYS) {
  console.log(`${missing.includes(decoy) ? "FALTA" : "ok   "} ${decoy.name}`);
}
if (missing.length > 0) {
  console.error(`\n${missing.length} señuelo(s) faltan en los fixtures recortados.`);
  process.exit(1);
}

mkdirSync(join(OUT_DIR, "companyfacts"), { recursive: true });
const written = [join(OUT_DIR, "company_tickers.json")];
writeFileSync(written[0], format(trimmed.tickerMap));
for (const ticker of TICKERS) {
  const entry = Object.values(trimmed.tickerMap).find((item) => item.ticker === ticker);
  const file = join(OUT_DIR, "companyfacts", `${cikName(entry.cik_str)}.json`);
  writeFileSync(file, format(trimmed.facts[ticker]));
  written.push(file);
}

console.log(`\nDatos obtenidos de la SEC: ${raw.fetchedAt}`);
for (const ticker of TICKERS) {
  const facts = allFacts(trimmed.facts[ticker]);
  const lastFiled = facts.map((fact) => fact.filed).sort().at(-1);
  console.log(`${ticker}: ${facts.length} facts (de ${allFacts(raw.facts[ticker]).length}), último filed ${lastFiled}`);
}
for (const file of written) {
  console.log(`${file}: ${(statSync(file).size / 1024).toFixed(1)} KB`);
}
