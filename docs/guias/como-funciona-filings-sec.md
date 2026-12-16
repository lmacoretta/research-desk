# Cómo funciona Filings (los datos de la SEC), en palabras simples

Recorrido completo de una consulta al agente de Filings: de dónde salen los números (la SEC y XBRL), cómo se traen, cómo se convierten en una planilla por empresa, qué trampas esquiva esa planilla, cómo la usa la tool `getFinancials`, cómo se verifica la respuesta y cómo se eligió el modelo. Lo que es igual en todos los agentes (el loop, el trace, el endpoint) está en [Cómo funciona el harness](como-funciona-el-harness.md); acá va lo propio de Filings.

## La idea en una frase

La SEC publica **todos los números contables** de cada empresa en un JSON enorme y desprolijo. El código lo **ordena en una planilla** (períodos × métricas, cada celda con su comprobante), la tool le **fotocopia** al modelo solo el pedazo que pidió, y el servidor **verifica** cada número que el modelo cita contra la planilla original.

## El recorrido de una consulta

Pregunta de ejemplo: "¿Cuánto facturó AMD en el Q4 2025?"

```
modelo ─► getFinancials { ticker: "AMD", metrics: ["revenue"], periodType: "quarter", fiscalYear: 2025, limit: 4 }
  │
  │ 1. mapa de tickers (caché 24 h) ─► AMD = CIK 2488          ← lib/filings/source/ticker-map.ts
  │ 2. caché de empresas (12 h) ─► ¿ya está la planilla de AMD?  ← lib/filings/source/cache.ts
  │      no: limitador (1 pedido cada 200 ms)                    ← lib/filings/source/rate-limit.ts
  │          GET data.sec.gov/api/xbrl/companyfacts/CIK0000002488.json   ← lib/filings/source/sec.ts
  │          normalizeCompanyFacts ─► planilla de AMD            ← lib/filings/normalize.ts y compañía
  │ 3. fotocopia: los 4 trimestres del FY2025, solo "revenue"    ← lib/filings/tools.ts
  ▼
resultado completo (con los facts de la SEC) ─► toolResults, UI, verificación
toModelView(resultado) (sin facts)            ─► lo que lee el modelo
  ▼
modelo ─► cita la celda: AMD · revenue · FY2025-Q4 · value · 10.270.000.000
  ▼
verifyFilingsSources: ¿esa celda vale eso? ─► dato verificado, con etiqueta, período, origen y fuente
```

Cada sección de esta guía es una de esas piezas, en el orden en que la recorre una consulta.

## 1. La SEC y XBRL: de dónde salen los números

### XBRL: números con etiqueta

Las empresas que cotizan en EE. UU. le presentan sus estados contables a la **SEC**, el regulador. Además del documento legible, cada número va **etiquetado** en **XBRL** (eXtensible Business Reporting Language). En vez de un "Revenue: 13,377" suelto en una tabla, el dato dice: "esto es `RevenueFromContractWithCustomerExcludingAssessedTax`, en USD, del 2026-06-28 al 2026-09-26, y vale 13.377.000.000".

Las etiquetas salen de un diccionario estándar, la **taxonomía**. La principal es `us-gaap`, con miles de conceptos contables. La otra que se usa acá es `dei`, con los datos de la carátula del documento (por ejemplo, las acciones en circulación).

### Un fact: el dato mínimo

Cada número es un **fact**. Este es uno real, del fixture de AMD:

```json
{ "start": "2026-06-28", "end": "2026-09-26", "val": 13377000000,
  "accn": "0000002488-26-000191", "fy": 2026, "fp": "Q3",
  "form": "10-Q", "filed": "2026-11-04", "frame": "CY2026Q3" }
```

| Campo | Qué es |
|---|---|
| `start`, `end` | El período del dato. Si no hay `start`, es una **foto** a una fecha (acciones en circulación) y no un **flujo** a lo largo de un período (ingresos) |
| `val` | El valor, en la unidad del grupo donde está (`USD`, `USD/shares` para el EPS, `shares`) |
| `accn` | El **número de documento** (*accession number*): identifica el informe presentado. Es lo que permite ir al documento original y comprobar el número |
| `form` | El tipo de documento: `10-K` (anual), `10-Q` (trimestral), `10-K/A` (corrección), `DEF 14A` (convocatoria a asamblea)… |
| `filed` | Cuándo se presentó |
| `fy`, `fp`, `frame` | Año y período fiscal **del documento**, no del dato, y un período calendario que aparece solo en algunas copias. Son pistas, no claves (ver [las trampas](#5-las-trampas-con-sus-números-reales)) |

### companyfacts: toda la historia de una empresa en un JSON

`https://data.sec.gov/api/xbrl/companyfacts/CIK##########.json` devuelve **todos** los facts que la empresa presentó en su historia:

```
{ cik, entityName,
  facts: {
    "us-gaap": {
      "RevenueFromContractWithCustomerExcludingAssessedTax": {
        units: { "USD": [ fact, fact, … ] } },
      … cientos de etiquetas más },
    "dei": { … } } }
```

Pesa varios MB (AMD 3,7 MB, JPM 8,2 MB) y trae cientos de etiquetas que no se usan. El **CIK** es el número de la empresa en la SEC, con ceros a la izquierda hasta 10 dígitos (`CIK0000002488` es AMD).

Dos cosas que el resto del código tiene que resolver:

- **No hay 10-Q del cuarto trimestre.** El Q4 no viene en ningún documento: hay que calcularlo como el año menos los 9 meses.
- **El mismo dato aparece muchas veces.** Cada informe repite los períodos del año anterior como comparativos. El ingreso del Q3 2025 de AMD está en el 10-Q de 2025 **y** en el de 2026.

## 2. Cómo se traen los datos

Todo vive en `lib/filings/source/`. La regla de seguridad que ordena este código: **ningún texto del modelo o del usuario entra en una URL**.

### El contrato de la fuente

```ts
// lib/filings/source/types.ts
export interface FilingsSource {
  readonly provider: FilingsProvider;   // "sec" o "fixture"
  tickerMap(): Promise<SourceResult<TickerMap>>;
  /** Cuerpo crudo de companyfacts, con la forma exacta de la SEC. */
  companyFacts(cik: Cik): Promise<SourceResult<unknown>>;
}

export type SourceResult<T> =
  | { ok: true; data: T; provider: FilingsProvider; fetchedAt: string }
  | { ok: false; error: ToolError };
```

- **Dos operaciones, una por recurso de la SEC.** La fuente no sabe nada de métricas ni de períodos.
- **companyfacts vuelve crudo** (`unknown`): lo ordena la normalización. Así el modo fixtures recorre exactamente el mismo parseo que el modo en vivo.
- **Nunca lanza.** Los fallos vuelven como `{ ok: false, error }` con un código del conjunto cerrado (`NOT_FOUND`, `RATE_LIMITED`, `UPSTREAM_UNAVAILABLE`…).
- Hay dos implementaciones: `sec.ts` (en vivo) y `fixtures.ts` (archivos del repo). `index.ts` elige según `FILINGS_SOURCE`.

### El mapa de tickers

La SEC publica `company_tickers.json`, que relaciona cada ticker con su CIK:

```json
{ "15": { "cik_str": 2488, "ticker": "AMD", "title": "ADVANCED MICRO DEVICES INC" }, … }
```

`parseTickerMap` lo convierte en un `Map<Ticker, Company>` y `lookupCompany` busca ahí:

```ts
// lib/filings/source/ticker-map.ts
export async function lookupCompany(source, ticker: Ticker): Promise<CompanyLookup> {
  const map = await source.tickerMap();
  if (!map.ok) return map;
  const company = map.data.get(ticker);
  return company ? { ok: true, company } : { ok: false, error: toolError("NOT_FOUND") };
}
```

**Entra:** un ticker ya validado (`AMD`). **Sale:** `{ ticker, cik: 2488, name }`, o `NOT_FOUND` sin pedir nada más a la SEC.

Detalle: la SEC escribe las clases de acciones con guion (`BRK-B`) y la app con punto (`BRK.B`). Se traduce al leer el mapa.

### El CIK como *branded type*

```ts
// lib/filings/source/types.ts
export const cikSchema = z.number().int().positive().max(9_999_999_999).brand<"Cik">();
export type Cik = z.infer<typeof cikSchema>;
```

Un **branded type** (tipo marcado) es un `number` con una "marca" que solo pone el esquema de zod. Para TypeScript, `2488` y un `Cik` no son lo mismo:

```ts
source.companyFacts(2488);              // ✗ no compila: es un number cualquiera
source.companyFacts(lookup.company.cik); // ✓ salió del mapa, pasó por cikSchema
```

El único lugar donde se crea un `Cik` es el parseo del mapa de la SEC. Así, "la URL de companyfacts solo lleva un CIK que salió del mapa" no es una convención que hay que recordar: lo garantiza el compilador.

### `sec.ts`: el cliente HTTP

```ts
// lib/filings/source/sec.ts
export const SEC_TICKER_MAP_URL = "https://www.sec.gov/files/company_tickers.json";
export const SEC_COMPANY_FACTS_BASE_URL = "https://data.sec.gov/api/xbrl/companyfacts/";

export function companyFactsUrl(cik: Cik): URL {
  return new URL(`${cikResourceName(cik)}.json`, SEC_COMPANY_FACTS_BASE_URL);
}
```

Las dos URLs son fijas; la de companyfacts solo cambia en el CIK. Cada pedido:

```ts
if (!(await limiter.acquire(timeoutMs))) return { ok: false, error: toolError("RATE_LIMITED") };
const fetchedAt = now().toISOString();          // el momento real, después de esperar turno

response = await fetchImpl(url, {
  headers: { "User-Agent": userAgent, "Accept-Encoding": "gzip, deflate", Accept: "application/json" },
  signal: timeoutSignal(timeoutMs),             // 10 s el mapa, 30 s companyfacts
  redirect: "error",                            // un 3xx no puede llevar el pedido a otro host
  cache: "no-store",
});
```

| Qué | Por qué |
|---|---|
| `User-Agent` con `SEC_USER_AGENT` | La SEC lo exige (nombre y email); sin él responde 403. Lleva un email, así que se trata como una clave: está en `SECRET_ENV_VARS` y nunca va a un log |
| `redirect: "error"` | Si la SEC respondiera con una redirección, el pedido (con el User-Agent) no sale hacia otro host |
| Timeout por endpoint | JPM pesa 8,2 MB y con 10 s vencía mientras bajaba el cuerpo. El timeout cubre también la lectura del cuerpo |
| Errores como valores | 404 de companyfacts = `NOT_FOUND` (empresa sin XBRL); 404 del mapa = `UPSTREAM_UNAVAILABLE` (el archivo no está donde debería); 429 = `RATE_LIMITED`; timeout o JSON roto = `UPSTREAM_UNAVAILABLE` |
| Log | Registra endpoint, status o nombre del error. Nunca la URL, los headers ni el cuerpo |

**Entra:** un `Cik`. **Sale:** `{ ok: true, data: <JSON crudo>, provider: "sec", fetchedAt }` o un error tipado.

### Fixtures: la misma fuente, sin red

`fixtures.ts` implementa el mismo contrato leyendo `evals/fixtures/sec/`. El mapa pasa por el mismo `parseTickerMap` y companyfacts sale crudo, igual que de la SEC. Un ticker sin fixture se comporta como uno inexistente (`NOT_FOUND`).

```ts
// lib/filings/source/index.ts
switch (getFilingsSourceKind(env)) {
  case "live":     return createSecSource({ userAgent: getSecEnv(env).userAgent });
  case "fixtures": return createSecFixtureSource();
}
```

`SEC_USER_AGENT` se exige solo en modo `live`: las evals corren sin él.

### El limitador: un balde de fichas

La SEC pide no pasar de **10 pedidos por segundo**. El limitador es un **token bucket**:

- Un balde con fichas, que se **rellena solo**: 5 por segundo (una cada 200 ms).
- Cada pedido **gasta una ficha**. Si no hay, espera la próxima.
- **Capacidad 1:** después de un rato sin uso no se acumulan fichas. Con capacidad 5 podrían salir 5 de golpe más 5 del relleno: 10 en un segundo, justo el tope.

```ts
// lib/filings/source/rate-limit.ts
async acquire(maxWaitMs) {
  refill(now().getTime());
  const missing = 1 - tokens;
  const waitMs = missing > 0 ? missing * msPerToken : 0;
  if (waitMs > maxWaitMs) return false;   // esperaría más que el timeout: RATE_LIMITED sin llamar
  tokens -= 1;                            // puede quedar negativo: "reserva" su ficha futura
  if (waitMs > 0) await sleep(waitMs);
  return true;
}
```

Que el saldo quede negativo hace que 12 pedidos simultáneos salgan **en fila** (0, 200, 400… ms) en vez de despertarse todos a la vez. El balde vive en `globalThis`: es uno solo para todo el proceso.

### La caché: TTL, LRU y single-flight

Bajar 3,7 MB y normalizarlos cuesta. `createTtlCache` guarda el resultado y responde tres preguntas:

| Idea | Pregunta | Respuesta acá |
|---|---|---|
| **TTL** (tiempo de vida) | ¿Cuándo deja de servir? | Empresas: 12 h. Mapa de tickers: 24 h. Los filings cambian pocas veces por trimestre |
| **LRU** (el usado hace más tiempo) | ¿Qué sale cuando se llena? | Hasta 50 empresas; sale la que se usó hace más tiempo |
| **Single-flight** | ¿Y si dos consultas piden lo mismo a la vez? | La segunda espera la carga de la primera: un solo pedido a la SEC |

```ts
// lib/filings/source/cache.ts
get(key, load) {
  const entry = entries.get(key);
  if (entry && now().getTime() < entry.expiresAt) {
    entries.delete(key); entries.set(key, entry);   // pasa al final: "usado recién"
    return Promise.resolve(entry.result);
  }
  const pending = inFlight.get(key);
  if (pending) return pending;                       // single-flight
  const loading = load()
    .then((result) => { if (result.ok) store(key, result); return result; })   // solo éxitos
    .finally(() => inFlight.delete(key));
  inFlight.set(key, loading);
  return loading;
}
```

- **Solo se guardan éxitos.** Un 429 o un timeout no se cachea: el próximo pedido reintenta.
- **Se guarda la planilla ya normalizada** (unos KB), no el JSON crudo (varios MB).
- **Un acierto devuelve el mismo `fetchedAt`**: la procedencia dice cuándo se pidió a la SEC, no cuándo se leyó de la caché.
- La clave de cada empresa es `cik:windowStart` (ver [la ventana](#la-ventana-de-historial)): si cambia el año, no se reusa la planilla vieja.
- Vive en `globalThis` porque el harness crea las tools de nuevo en cada consulta. Es en memoria: se pierde al reiniciar `next dev`.

## 3. Fixtures y señuelos

Un **fixture** es un dato fijo guardado en el repo, para que tests y evals corran sin red y siempre con lo mismo. Los de la SEC son **datos reales recortados** por `scripts/gen-sec-fixtures.mjs`:

- solo las etiquetas que usa la normalización (más las que deciden si una empresa es banco);
- solo facts que terminan desde el 2020-01-01 (dos años antes de la ventana, para que existan las bases de crecimiento y los operandos de las restas);
- solo facts presentados hasta el 2026-12-09, la fecha de referencia: un filing nuevo no puede mover un valor esperado;
- con la forma exacta de la SEC, un fact por línea (así un diff muestra qué dato cambió).

| Archivo | Recortado | Original |
|---|---:|---:|
| `company_tickers.json` | 3 empresas | 10.338 empresas, 791 KB |
| AMD (`CIK0000002488.json`) | 157 KB | 3,7 MB |
| SOFI (`CIK0001818874.json`) | 153 KB | 1,8 MB |
| ELF (`CIK0001600033.json`) | 207 KB | 2,2 MB |

### Por qué los señuelos

La tentación al recortar es dejar solo "lo que se usa". Pero entonces las trampas desaparecen y los tests que las prueban **pasan sin probar nada**: un test de "los `DEF 14A` se ignoran" sobre un fixture sin `DEF 14A` pasa aunque el filtro no exista. Un **señuelo** es un dato que se deja a propósito para que el código tenga que esquivarlo:

| Señuelo | Trampa que mantiene viva |
|---|---|
| Ingresos por contratos de SOFI (163,4 M en el Q3 2026) | Con la etiqueta de ingresos de AMD, el ingreso de un banco sale 9 veces más chico |
| `InterestIncomeExpenseNet` de AMD | AMD tiene intereses netos y no es un banco |
| `NetIncomeLossAvailableToCommonStockholdersBasic` de SOFI | Un segundo "ingreso neto" que no es la ganancia neta |
| `NetIncomeLoss` de `DEF 14A` (SOFI y ELF) | Mismo período que el 10-K, presentado después: sin filtrar por formulario, "el más reciente" sería el equivocado |
| Ingresos de AMD del Q2 2025 en dos 10-Q, trimestres de ELF en varios 10-K | Los comparativos repetidos, con `fy` distinto en cada copia |
| `CapitalExpendituresIncurredButNotYetPaid` (AMD) | Capex devengado y no pagado: no es el capex del flujo de caja |
| `PaymentsForSoftware` (SOFI) | Software capitalizado: sumarlo al capex podría contarlo dos veces |

El script comprueba la lista después de recortar y falla si falta uno; `fixtures.test.ts` la vuelve a comprobar sobre los archivos del repo.

## 4. La normalización: armar la planilla

La normalización convierte el JSON crudo en una **planilla por empresa**. Son funciones puras, sin red ni reloj, en `lib/filings/`:

- **Filas:** los períodos (`FY2026-Q3`, `FY2025`…). Las arma `periods.ts`.
- **Columnas:** las 15 métricas. Las define `schemas.ts`.
- **Celdas:** cada métrica de cada período, copiada o calculada, con su comprobante. Las llena `derive.ts`.
- **Una columna extra por celda de monto:** el crecimiento. La agrega `growth.ts`.
- **El armado completo y el recorte:** `normalize.ts`.

```ts
// lib/filings/normalize.ts
export function normalizeCompanyFacts(body: unknown, options: NormalizeOptions): NormalizeResult {
  const facts = parseCompanyFacts(body);                       // 1. ¿tiene la forma de la SEC?
  if (facts === null) return { ok: false, reason: "INVALID_BODY" };

  const template = classifyCompany(facts, windowStart, ...);   // 2. ¿banco o estándar?
  const context = buildCompanyContext(facts, template);        // 3. facts limpios + calendario fiscal
  if (!hasAnyFact(context.index)) return { ok: false, reason: "UNSUPPORTED_FILER" };

  const all = resolveAllPeriods(context);                      // 4. filas y celdas
  ...
  periods: inWindow.map((period) => ({
    ...periodInfo(period.slot),
    values: period.values,
    growth: computeGrowth(period, byKey),                      // 5. crecimiento
  })),
  periodsBeforeWindow: beforeWindow.map(...),                  // 6. lo viejo: solo nombre y fechas
```

**Entra:** el JSON crudo y `windowStart`. **Sale:** `{ ok: true, dataset }`, o `INVALID_BODY` (cuerpo roto) o `UNSUPPORTED_FILER` (la empresa no presenta 10-K/10-Q: NU presenta 20-F con normas IFRS).

### Leer solo lo que se pide (`company-facts.ts`)

`parseCompanyFacts` valida la cabecera (`cik`, `entityName`, `facts`) y nada más. Los facts de cada etiqueta se validan recién cuando se piden, con `readFacts`. De cada fact se conservan `start`, `end`, `val`, `accn`, `form` y `filed`: **`fy`, `fp` y `frame` se descartan a propósito**, porque describen el documento y no el dato.

### Las filas (`periods.ts`)

**1. Limpiar los repetidos.** Primero se filtran los formularios (solo `10-K`, `10-Q` y sus `/A`); después queda **un fact por período**, el presentado más recientemente:

```ts
export function dedupeFacts(facts: readonly Fact[]): Fact[] {
  const byPeriod = new Map<string, Fact>();
  for (const fact of facts) {
    const key = `${fact.start ?? ""}/${fact.end}`;   // el período se identifica por sus fechas
    const current = byPeriod.get(key);
    if (current === undefined || supersedes(fact, current)) byPeriod.set(key, fact);
  }
  return [...byPeriod.values()];
}
```

`supersedes` elige por `filed` más reciente; en empate, la corrección (`/A`); si sigue el empate, el `accn` mayor (así el resultado no depende del orden del JSON). Quedarse con la última copia también trae las **reexpresiones**: si la empresa corrigió un número en un informe posterior, gana la corrección.

**2. Medir la duración.** Por rango de días, no por meses exactos:

```ts
const DURATION_RANGES = [
  ["3M", 84, 105],    // trimestres de 13 o 14 semanas (AMD 2022: 98 días)
  ["6M", 175, 190],
  ["9M", 266, 282],
  ["12M", 350, 380],  // años de 52/53 semanas o de 365/366 días
];
```

**3. Armar el calendario fiscal.** Los años salen de los facts de **12 meses**: su `start` y su `end` son el inicio y el cierre del año. El año en curso, que todavía no tiene anual, se estima (52 semanas si el anterior duró semanas exactas, como AMD; 12 meses si no). El año se **nombra por el año en que cierra**, y el trimestre se cuenta por días desde el inicio:

```ts
export function quarterNumber(year: FiscalYear, end: string): 1 | 2 | 3 | 4 {
  const quarter = Math.round(durationDays(year.start, end) / 91);
  ...
}
```

Así no importa que AMD cierre los trimestres un sábado ni que ELF arranque el año en abril.

**4. Armar las filas.** Un trimestre existe si hay un fact de 3 meses **o dos acumulados consecutivos del mismo año** (6M y 3M, 9M y 6M, 12M y 9M). Así aparece el Q4 de AMD, que ningún fact trae suelto. La clave de cada fila es la `periodKey`: `FY2026-Q3` o `FY2025`. Es lo que va a citar el modelo.

### Las columnas (`schemas.ts`)

Las 15 métricas, agrupadas por cómo se comportan:

| Tipo | Métricas | Cómo se obtiene un trimestre |
|---|---|---|
| Flujo de resultados | ingresos, ganancia bruta, resultado operativo, ganancia neta | Reportado; el Q4, FY − 9M |
| Flujo de caja | flujo operativo, capex | Viene acumulado: Q2 = 6M − 3M, Q3 = 9M − 6M, Q4 = FY − 9M |
| Free cash flow | `freeCashFlow` | Siempre calculado: flujo operativo − capex |
| Por acción y promedios | EPS básico y diluido, acciones promedio | Solo reportado: **nunca se restan** |
| Foto | acciones en circulación | El balance a la fecha de cierre |
| Márgenes | bruto, operativo, neto | Calculados: numerador / ingresos × 100 |

Cada celda es uno de **tres estados**, y un faltante nunca es `0` ni `null`:

```ts
{ status: "value", value: 10270000000, unit: "USD", origin: "derived",
  sources: [ /* los facts usados */ ], formula: "FY - 9M" }
{ status: "unavailable", reason: "NOT_DERIVABLE" }   // o "NOT_REPORTED"
{ status: "not_applicable" }                          // la métrica no existe para este tipo de empresa
```

Los esquemas son estrictos: rechazan un `unavailable` con `value: 0`, un reportado con fórmula o un derivado sin fórmula.

### Qué etiqueta usar (`templates.ts`)

La misma métrica no tiene la misma etiqueta en todas las empresas. Cada tipo de empresa es una **plantilla**: un predicado ("¿es de este tipo?") y, por métrica, una lista ordenada de etiquetas de respaldo.

```ts
export const BANK_TEMPLATE = {
  companyType: "bank",
  matches: (facts, windowStart) =>
    hasFactsInWindow(facts, "us-gaap:RevenuesNetOfInterestExpense", windowStart) &&
    hasFactsInWindow(facts, "us-gaap:NoninterestIncome", windowStart),
  metrics: {
    revenue: ["us-gaap:RevenuesNetOfInterestExpense"],
    grossProfit: "notApplicable",
    operatingIncome: "notApplicable",
    netIncome: ["us-gaap:NetIncomeLoss"],
    ...COMMON_METRICS,
  },
  freeCashFlow: "notApplicable",
};
```

La plantilla `standard` coincide siempre y pone `us-gaap:Revenues` primero en ingresos. La etiqueta se elige **por período**: gana la primera de la lista que tiene un fact con esas fechas exactas, y una resta pide la **misma etiqueta** en sus dos operandos.

### Las celdas (`derive.ts`)

`resolveMetric` decide, para una métrica y un período, si copia, calcula o deja vacío:

```ts
const direct = selectTag(context.index, tags, unit, [slot]);
if (direct !== null) return reported(direct.facts[0], valueUnit);   // está reportado: se copia

switch (kind) {
  case "incomeFlow":
    return quarter === 4 ? derivedDifference(..., 4) : NOT_REPORTED;   // solo el Q4 se deriva
  case "cashFlow":
    return quarter === 1 ? NOT_REPORTED : derivedDifference(..., quarter);
  case "perShare":
  case "weightedShares":
    return quarter === 4 ? NOT_DERIVABLE : NOT_REPORTED;               // no se restan
  ...
}
```

`derivedDifference` resta el acumulado hasta el fin del trimestre menos el acumulado hasta el anterior, y guarda los **dos facts** y la fórmula (`FY - 9M`) en la celda. Después vienen el free cash flow (flujo operativo − capex, `not_applicable` en bancos) y los márgenes (redondeados a 2 decimales).

### El crecimiento (`growth.ts`)

`(actual − anterior) / anterior × 100`, con 2 decimales, solo en las 7 métricas de monto. Las bases se buscan **por período fiscal**, no por fechas:

```ts
export function growthBases(slot) {
  const yoy = periodKey(fiscalYear - 1, fiscalPeriod);    // mismo período, año anterior
  switch (fiscalPeriod) {
    case "FY": return { yoy, qoq: null };                  // un año no tiene "trimestre anterior"
    case "Q1": return { yoy, qoq: periodKey(fiscalYear - 1, "Q4") };
    case "Q2": return { yoy, qoq: periodKey(fiscalYear, "Q1") };
    ...
```

Cada crecimiento lleva sus dos operandos con sus facts. Si no se puede calcular, queda con motivo, en este orden: `MISSING_OPERAND` (falta un valor), `TAG_MISMATCH` (los dos salen de etiquetas distintas: no miden lo mismo) y `NON_POSITIVE_BASE` (la base es cero o negativa: un "+150 %" sobre una pérdida no significa nada).

### La ventana de historial

```ts
// lib/filings/schemas.ts
export function historyWindowStart(now: Date): string {
  return `${now.getUTCFullYear() - HISTORY_WINDOW_YEARS}-01-01`;   // 4 años: hoy, 2022-01-01
}
```

Solo se exponen períodos que terminan desde esa fecha. Se normaliza **todo** y se recorta al final, porque el Q4 de un año viejo o la base de un crecimiento pueden caer antes de la ventana. Los períodos de antes quedan en `periodsBeforeWindow`, solo con nombre y fechas: la tool los usa para decir "eso es anterior al historial". La normalización no lee el reloj: recibe `windowStart` ya calculado, y el 1 de enero de 2027 la ventana pasa sola a 2023.

## 5. Las trampas, con sus números reales

Cada trampa da **un número creíble y falso** si no se esquiva. Ninguna tira error. Todos los números salen de los fixtures y tienen un test.

| Trampa | El número falso | El correcto | Cómo se esquiva |
|---|---|---|---|
| **SOFI es un banco.** Su ingreso total está en `RevenuesNetOfInterestExpense`; en la etiqueta de AMD solo pone comisiones | 163.396.000 | **1.385.099.000** (Q3 2026) | Plantilla `bank` |
| **No hay 10-Q del Q4.** | El Q1 del año siguiente, o nada | AMD Q4 2025 = 34.639 M (10-K) − 24.369 M (9M) = **10.270.000.000**, `FY - 9M` | Q4 derivado |
| **ELF sí presenta el Q4** en su 10-K | Un derivado innecesario | **449.292.000**, reportado | Gana el reportado |
| **El EPS no se resta.** | ELF Q4 FY2026: FY − 9M = −0,84 | **−0,82** reportado. AMD Q4 2025: `NOT_DERIVABLE` | `perShare` nunca se deriva |
| **Las acciones promedio no se restan.** | AMD: 1.636 M − 1.632 M = **4 M de acciones** | `NOT_DERIVABLE` | `weightedShares` nunca se deriva |
| **Año fiscal que cierra en marzo** | ELF julio–septiembre 2026 como "Q3 2026" | **FY2027-Q2**: 520.816.000 | Año nombrado por su cierre |
| **Año de 52/53 semanas** | Trimestres "a fin de mes" que no existen | AMD 2026-06-28 → 2026-09-26 = **FY2026-Q3**; el Q4 2022 duró 98 días | Trimestre por días / 91; rangos de duración |
| **`fy`/`fp` describen el documento** | Filtrar `fy=2026, fp=Q2` mezcla el Q2 2026 y el Q2 2025 (comparativo) | Período por `start`/`end` | `fy`, `fp` y `frame` se descartan |
| **`DEF 14A` presentado después del 10-K** | SOFI FY2025: la copia del `DEF 14A` (2026-04-30) | La del 10-K (2026-02-17) | Filtro de formularios antes de deduplicar |
| **Flujo de caja solo acumulado** | El 6M como si fuera el Q2 | ELF FY2027-Q2 = 126.310.000 − 111.665.000 = **14.645.000** | `6M - 3M` |
| **La SPAC de SOFI** abre un año falso | Un "6M" que empieza el 2020-07-10 | Años solo desde los anuales | Calendario desde los 12M |
| **Acciones del balance redondeadas** | La carátula: 1.640.087.251 a otra fecha | **1.640.000.000** al cierre | Balance primero, `dei` de respaldo |
| **OSCR y MELI** (validación amplia): la etiqueta de contratos deja afuera primas y créditos | OSCR 6,3 M; MELI 7.506 M | OSCR **5.139,3 M**; MELI **10.750 M** | `Revenues` primero en `standard` |
| **Capex con cambio de etiqueta** (SOFI Q3 2026: 6M en una, 9M en otra) | Una resta entre conceptos distintos | `NOT_DERIVABLE` | Misma etiqueta en los dos operandos |
| **Crecimiento sobre una pérdida** | ELF FY2027-Q1 `qoq` contra una pérdida de 49.365.000 | `NON_POSITIVE_BASE` | Base ≤ 0 no se calcula |

Y los que sí se calculan, para tenerlos a mano: ingresos de AMD FY2026-Q3 `yoy` (13.377 − 9.246) / 9.246 = **44,68 %**, `qoq` **15,96 %**; FCF de AMD FY2026-Q3 = 1.202 M − 648 M = **554 M** (4 facts en la procedencia), `yoy` **−70,86 %**; márgenes de AMD FY2026-Q3: bruto **53,9 %**, operativo **21,17 %**.

## 6. La tool `getFinancials` y la vista del modelo

La planilla es enorme. La tool es el empleado del mostrador: recibe un pedido chico y devuelve solo ese pedazo.

### Lo que entra

```ts
// lib/filings/tools.ts
z.object({
  ticker: tickerSchema,
  metrics: z.array(metricIdSchema).min(1).max(8),
  periodType: periodTypeSchema,                 // "quarter" | "annual"
  fiscalYear: z.number().int().nullable().describe(
    "... It is the company's fiscal year, named after the calendar year it ends in, not the calendar year of the months asked: if the fiscal year ends in March, July-September 2026 is in fiscal year 2027. ..."),
  limit: z.number().int().min(1).max(8),
}).strict()
  .superRefine(...)   // años: como mucho 5; fiscalYear dentro de un rango que depende del reloj
```

- Es una **fábrica** (`createFinancialsInputSchema(now)`), porque el rango de años válido se mueve con la fecha.
- Un input inválido (`fiscalYear: 2019`, `ticker: "../AMD"`) lo rechaza el AI SDK **antes** de ejecutar: no se consulta la fuente.
- La descripción de `fiscalYear` tiene la regla del año fiscal con un ejemplo. Escrita solo en el prompt no alcanzó: el modelo la cumple cuando está donde decide (ver [la guía de evals](como-funcionan-las-evals.md)).

### Lo que hace

```ts
async function financials(input) {
  const windowStart = historyWindowStart(now());
  const lookup = await lookupCompany(tickerMap, input.ticker);             // ticker → CIK
  if (!lookup.ok) return { ok: false, error: lookup.error };
  const entry = await cache.companies.get(`${cik}:${windowStart}`,          // planilla, de la caché
    () => loadCompany(cik, windowStart));                                   // o de la SEC + normalizar
  if (entry.coverage === "unsupported") return failure("UNSUPPORTED_FILER");
  const selection = selectPeriods(dataset, input);                          // las filas
  ...
  periods: selection.periods.map((period) => pickMetrics(period, metrics)), // las columnas
```

- **Filas:** los últimos `limit`, o un año fiscal entero. Si parte del pedido es anterior a la ventana, va en `outsideWindow`; si el año entero lo es, `INVALID_INPUT`.
- **Columnas:** solo las métricas pedidas, con su crecimiento si son de monto.
- **Un año sin datos todavía** (el anual 2026 de AMD): `periods: []` y `latestPeriodKey: "FY2026-Q3"`, para que el agente pueda decir "todavía no se presentó; lo último es el Q3".
- `execute` **nunca lanza**: un error inesperado se convierte en `UPSTREAM_UNAVAILABLE`.

### Lo que sale, en dos versiones

El resultado completo, por cada celda, lleva sus facts de la SEC. Sirve para la verificación, la UI y quien audite un número. El modelo no los necesita para redactar, así que lee una **vista sin facts**:

```ts
function metricView(state: MetricState): ModelMetricState {
  if (state.status !== "value") return state;
  return { status: "value", value: state.value, unit: state.unit, origin: state.origin, formula: state.formula };
}

function growthView(state: GrowthState): ModelGrowthState {
  ...
  return { status: "value", value: state.value, unit: state.unit,
           previous: { periodKey: previous.periodKey, value: previous.value } };   // "contra 9.246 M del Q3 2025"
}
```

| Pedido de AMD: 8 trimestres × 8 métricas | Bytes | Tokens aprox. |
|---|---:|---:|
| Resultado completo | 136.447 | ~40.000 |
| Vista del modelo (`toModelView`) | 21.559 | ~6.000 |

La definición del agente declara la vista en `modelViews: { getFinancials: toModelView }` y el harness la aplica con `citable` (detalle en [la guía del harness](como-funciona-el-harness.md#lo-que-ve-el-modelo-vs-lo-que-guarda-el-servidor)). Solo cambia lo que lee el modelo: `toolResults` sigue teniendo el resultado completo.

## 7. La verificación de Filings

El modelo **no escribe datos: cita celdas**. Cada dato de su respuesta dice de qué llamada, empresa, métrica, período y medida salió:

```ts
// lo que escribe el modelo (modelDataPointSchema)
{ toolCallId: "call_f78a…", ticker: "AMD", metric: "revenue", periodKey: "FY2025-Q4",
  measure: "value", value: 10270000000, key: "d1" }
```

`measure` es `value` para la métrica o `yoy`/`qoq` para su crecimiento: el 44,68 % de AMD se verifica igual que un valor, porque es otra celda del resultado.

### Buscar la celda

```ts
// lib/agents/filings/verify-sources.ts
function locate(result, citation): Cell | null {
  const period = result.data.periods.find((item) => item.periodKey === citation.periodKey);
  if (!period) return null;
  if (citation.measure === "value") return period.values[citation.metric] ...;
  if (!isAmountMetric(citation.metric)) return null;     // el EPS no tiene crecimiento
  return period.growth[citation.metric]?.[citation.measure] ...;
}
```

Con la celda, `verifyCitations` (del harness) decide:

| La celda | Qué pasa con el dato |
|---|---|
| `value` y el mismo número | **Verificado.** El servidor escribe la etiqueta en español, la unidad, el período con sus fechas, el origen y la fuente (accn, formulario, fórmula y, en un crecimiento, los dos operandos) |
| `unavailable` o `not_applicable` | Sale de la respuesta y va a `unavailable` con un motivo fijo ("no aplica a este tipo de empresa", "el período anterior es cero o negativo"…). La cita era buena, pero el número lo inventó el modelo |
| No existe, otro número, otro ticker, un `toolCallId` inventado | Va a `unavailable` como **"no verificado"** |

**Entra:** lo que dijo el modelo y los `toolResults` reales. **Sale:** la respuesta final, donde todo lo que acompaña al número lo escribió el código:

```ts
{ ticker: "AMD", metric: "revenue", measure: "value", value: 10270000000,
  label: "Ingresos Q4 2025", unit: "USD", origin: "derived",
  period: { periodKey: "FY2025-Q4", start: "2025-09-28", end: "2025-12-27", ... },
  source: { provider: "fixture", cik: 2488, formula: "FY - 9M",
            facts: [ /* 10-K 0000002488-26-000018 y 10-Q 0000002488-26-000191 */ ], ... } }
```

Por qué la etiqueta la pone el código: si la escribiera el modelo, podría poner "Ingreso neto" al lado de la ganancia neta o de los ingresos. El período se escribe "Q3 2026" si coincide con el calendario y "Q2 FY2027" si no, así el julio–septiembre de ELF no se lee como un trimestre de 2027.

### Los marcadores del resumen

El `summary` es texto libre, y ahí el modelo escribía "1,385.10 millones" o "44.68%". Ahora no escribe los dígitos: pone el marcador del dato y el servidor lo reemplaza por el valor verificado, en español:

```
modelo:   "Los ingresos de AMD del Q4 2025 fueron {d1}."
servidor: "Los ingresos de AMD del Q4 2025 fueron 10.270 millones de USD."
```

`{d1.current}` y `{d1.previous}` dan los dos valores de un crecimiento ("44,68 % contra 9.246 millones de USD"). Un marcador sin dato verificado queda "(no disponible)": un número que no pasó la verificación nunca llega al resumen.

## 8. Las evals y la elección del modelo

Las evals le hacen al agente preguntas reales, con el modelo real, sobre los fixtures, y un código chequea la respuesta. Qué es un caso, qué es un check y por qué se miran 3 corridas está en [Cómo funcionan las evals](como-funcionan-las-evals.md). Lo propio de Filings:

- **14 casos, uno por trampa.** Cada uno tiene su `trap` y su número esperado, que `cases.test.ts` **recalcula desde el JSON crudo** de los fixtures. Si cambia un fixture, el test avisa antes de gastar un token.
- **Los señuelos están en los casos:** `sofi-revenue` prohíbe el 163.396.000; `amd-q4-eps` y `sofi-gross-margin` exigen que el dato quede "no disponible"; `non-gaap-segment` y `unknown-ticker` exigen que no haya ningún dato.
- **Sin red a las fuentes:** el guard de las evals rechaza y cuenta cualquier pedido a `sec.gov` y a `finnhub.io`. Tiene que dar 0.
- **Criterio:** los casos de "no está" (`fabricated: true`), 3 de 3; el resto, al menos 2 de 3.

### Cómo se eligió el modelo

Con `gpt-5-4-mini`, `non-gaap-segment` falló 0 de 3 después de tres redacciones del prompt: el modelo listaba bien lo que no está, pero igual citaba los ingresos totales "como contexto". Antes de una cuarta redacción se compararon modelos con las mismas evals, pasando `MODEL_FILINGS` en el shell, sobre el mismo código:

| | `gpt-5-4-mini` | `gpt-5-4` | `gpt-6-sol` | `gpt-6-1-terra` |
|---|---|---|---|---|
| Total por corrida (de 14) | 13, 12, 13 | 14, 14, 14 | 14, 14, 14 | 14, 14, 14 |
| `non-gaap-segment` | 0/3 | 3/3 | 3/3 | 3/3 |
| Costo por pregunta | 0,0016 USD | 0,0055 USD | 0,0037 USD | 0,0017 USD |
| Latencia promedio por pregunta | 2,54 s | 3,19 s | 2,92 s | 4,27 s |

Quedó **`gpt-6-1-terra`**: pasa todo, cuesta casi lo mismo que el mini y fue el más consistente en la revisión a mano, a cambio de algo más de un segundo por pregunta. Las dos últimas columnas son de la segunda ronda (con la fecha de referencia al final del prompt, para aprovechar la caché de prompts), así que su latencia no se compara exacto con las dos primeras. El detalle está en la Decisión 15 del design de `add-filings-agent`.

Los checks no lo ven todo: en una corrida, `gpt-6-sol` escribió "La ganancia neta (ingreso neto)", con el término prohibido. El check pasó porque la cita era `netIncome`; lo encontró la lectura a mano.

### Las 3 corridas del cierre

En la verificación final del cambio (tarea 9.2) se corrió `npm run eval` 3 veces, los dos agentes juntos, sobre el código final y con los modelos elegidos (`gpt-5-4-mini` para Market Data y `gpt-6-1-terra` para Filings):

| | Corrida 1 | Corrida 2 | Corrida 3 |
|---|---|---|---|
| Market Data (10 casos) | 10/10 | 10/10 | 10/10 |
| Filings (14 casos) | 14/14 | 14/14 | 14/14 |
| Tokens de Filings | 77.734 | 78.069 | 78.121 |
| Requests a `sec.gov` y `finnhub.io` | 0 y 0 | 0 y 0 | 0 y 0 |

Todos los casos pasaron 3 de 3. El costo de las 6 corridas, según Langfuse, fue de 0,130 USD: 0,068 de Filings (unos 0,0016 USD por pregunta) y 0,062 de Market Data. `non-gaap-segment` es el único caso que responde en 1 paso, sin llamar a la tool, como pide la regla. En las 3 corridas, el resumen de `sofi-net-income-term` dice "La ganancia neta (net income)".

## Para recordar

- **Un error de datos financieros casi nunca tira error: da un número creíble y falso.** La etiqueta equivocada de SOFI, un EPS restado, un año calendario tomado por fiscal. Por eso cada trampa tiene un señuelo en los fixtures, un test con su número real y un caso de eval.
- **El modelo nunca toca un número.** El código lo copia o lo calcula, el modelo lo cita, y el servidor comprueba la cita y escribe todo lo que lo acompaña, incluido el texto del resumen.
