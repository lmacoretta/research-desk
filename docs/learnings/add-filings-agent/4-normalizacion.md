# 4. Normalización de companyfacts

## Qué se hizo

Convertí el JSON crudo de companyfacts en un dataset por empresa, con métricas por período, calendario fiscal, crecimiento y procedencia. Todo son funciones puras en `lib/filings/`, sin red:

- `company-facts.ts`: lectura parcial del JSON. Valida la cabecera, y los facts de cada etiqueta recién cuando se piden.
- `periods.ts`: filtro de formularios, deduplicación, duraciones, calendario fiscal y períodos.
- `templates.ts`: plantillas `standard` y `bank` (métrica → etiquetas de respaldo), clasificación e índice de facts.
- `schemas.ts`: métricas, estados por dato, crecimiento, procedencia y dataset (zod estricto).
- `derive.ts`: valor de cada métrica en cada período (reportado, derivado o no disponible) y márgenes.
- `growth.ts`: crecimiento interanual (`yoy`) y trimestral (`qoq`).
- `normalize.ts`: todo junto, más la ventana de historial.
- `test-fixtures.ts`: carga de los fixtures para los tests.

Los tests corren sobre los fixtures reales de la sección 3, con sus señuelos.

### El flujo en palabras simples

Revisa el JSON → decide si es banco → limpia los repetidos → arma las filas → llena las celdas → agrega el crecimiento → recorta desde 2022.

| Paso | En palabras simples | Archivo |
|---|---|---|
| `parseCompanyFacts` | Revisa que el JSON de la SEC tenga la forma correcta | `company-facts.ts` |
| `classifyCompany` | Decide si la empresa es banco o estándar | `templates.ts` |
| `buildFactIndex` + `readFacts` | Lee todos los tags de la plantilla, tira los repetidos y se queda con uno por período, el más nuevo (solo de 10-K y 10-Q). Arma el "archivador" | `templates.ts` y `periods.ts` |
| `buildFiscalCalendar` | Averigua cuándo empieza y termina cada año fiscal de la empresa (usando los datos anuales) | `periods.ts` |
| `buildPeriodSlots` | Arma las filas de la planilla: cada trimestre y cada año, incluso los anteriores a 2022 | `periods.ts` |
| `resolvePeriodValues` | Llena las celdas: las 13 métricas de cada fila, copiadas o calculadas (FY − 9M, 6M − 3M, márgenes) | `derive.ts` |
| `computeGrowth` | Agrega el crecimiento de las 5 métricas de monto | `growth.ts` |
| ventana | Se queda con las filas desde 2022; las anteriores quedan solo con nombre y fechas | `normalize.ts` |

La planilla: `periods.ts` arma las filas (los períodos), `schemas.ts` define las columnas (las 13 métricas), `derive.ts` llena cada celda (la copia si la empresa la publicó, la calcula si hace falta, o la deja vacía explicando por qué) y `growth.ts` agrega el crecimiento.

### El flujo de punta a punta

```
JSON de companyfacts (crudo, forma de la SEC)
  │ parseCompanyFacts: cik, entityName y facts{} validados; el resto sin tocar
  ▼
classifyCompany ──► plantilla bank (SOFI) o standard (AMD, ELF)
  │ buildFactIndex: por cada etiqueta de la plantilla, en su unidad
  │   readFacts ─► solo 10-K/10-Q/(A) ─► un fact por (start, end), el último presentado
  ▼
buildFiscalCalendar (desde los 12M) ──► años fiscales, nombrados por el año de cierre
buildPeriodSlots ──► trimestres (3M o diferencia de acumulados) y años (FY)
  │                  todos, también los anteriores a 2022
  ▼
resolvePeriodValues ──► 13 métricas por período: value | unavailable | not_applicable
  │                     (reportado, FY − 9M, 6M − 3M…, márgenes)
  ▼
computeGrowth ──► yoy / qoq de las 5 métricas de monto, con bases de cualquier fecha
  ▼
ventana ──► periods (end ≥ 2022-01-01, del más nuevo al más viejo)
            periodsBeforeWindow (solo clave y fechas)
```

Se normaliza todo y se recorta al final, porque las derivaciones y las bases de crecimiento pueden usar períodos anteriores a la ventana.

## Conceptos clave

### Deduplicación

El mismo dato aparece en varios documentos. Cada informe repite los períodos del año anterior como **comparativos**. `fy` y `fp` describen el documento, no el dato: los ingresos del Q2 2025 de AMD vienen con `fy=2025` en su 10-Q y con `fy=2026` en el de 2026.

Por eso un período se identifica por `start`/`end` (o solo `end` en los instantes), y de las copias gana la de `filed` más reciente. Así quedan las reexpresiones. Si dos copias empatan en fecha, gana la enmienda (`/A`); si siguen empatadas, el `accn` mayor, para que el resultado no dependa del orden del JSON.

Antes de deduplicar se filtran los formularios: solo 10-K, 10-Q y sus `/A`. Sin ese filtro, el `DEF 14A` de SOFI ganaría la deduplicación, porque repite la ganancia neta anual 2025 y se presentó después del 10-K (2026-04-30 contra 2026-02-17).

### Calendario fiscal

Un **año fiscal** es el año contable de la empresa y no siempre coincide con el calendario:

- **ELF** cierra el 31 de marzo y nombra el año por el año en que termina: abril 2026 – marzo 2027 es el **FY2027**. Por eso julio–septiembre 2026 es su **Q2**, no su Q3.
- **AMD** usa años de **52/53 semanas** que cierran el último sábado de diciembre. Los trimestres terminan en sábado, no a fin de mes, y algunos años tienen una semana más: 2022 duró 371 días y su Q4, 98.

Cómo lo armé:

1. Los años salen de los facts de **12 meses**: su `start` y su `end` son el inicio y el cierre.
2. El año en curso se **estima**: 52 semanas si el anterior duró un número exacto de semanas (AMD), o 12 meses si no (SOFI, ELF).
3. El trimestre es `round(días desde el inicio del año hasta el fin del trimestre / 91)`. No depende de fines de mes ni de trimestres de 14 semanas.
4. La `periodKey` (`FY2027-Q2`, `FY2025`) es la clave estable que va a citar el modelo.

Un trimestre existe si hay un fact de 3 meses, **o si hay dos acumulados consecutivos del mismo año**. Así aparece el Q4 de AMD, que ningún fact trae como trimestre: sale del 9M y del anual.

### Plantillas por tipo de empresa

La misma métrica no tiene la misma etiqueta en todas las empresas. SOFI es un banco: su ingreso total está en `RevenuesNetOfInterestExpense`, y en la etiqueta "de ingresos" de AMD solo pone las comisiones. Usarla no da error, da un número creíble y falso.

Cada tipo de empresa es una **plantilla**:

- un predicado que decide si la empresa es de ese tipo;
- por métrica, una lista ordenada de etiquetas de respaldo, o "no aplica".

`bank` coincide si hay facts de `RevenuesNetOfInterestExpense` **y** de `NoninterestIncome` dentro de la ventana. `standard` coincide siempre. Hay una tabla de excepciones por CIK, hoy vacía, para corregir una clasificación sin tocar el predicado.

La etiqueta se elige **por período**: gana la primera de la lista que tiene un fact con ese `start`/`end` exacto. Una resta pide la misma etiqueta en sus dos operandos.

### Qué se deriva y qué no

| Se deriva (en código) | Cómo | Por qué se puede |
|---|---|---|
| Q4 de ingresos, ganancia bruta, resultado operativo y ganancia neta | FY − 9M, solo si el Q4 no fue reportado | Son flujos: el año es la suma de sus trimestres. Ningún 10-Q trae el Q4 |
| Trimestres de flujo de caja | Q2 = 6M − 3M, Q3 = 9M − 6M, Q4 = FY − 9M | Viene solo acumulado en el año |
| Márgenes | numerador / ingresos × 100, 2 decimales | Se recalculan desde los montos; nunca se restan |

| No se deriva | Por qué |
|---|---|
| EPS | Es ganancia sobre acciones promedio, y las acciones cambian. En ELF, FY − 9M da −0,84 y el Q4 reportado es −0,82 |
| Acciones promedio | Un promedio no se resta: en AMD daría 4 M de acciones |
| Acciones en circulación | Son una foto a una fecha: se toma el balance al cierre (con la carátula `dei` como respaldo) |
| Ingresos de un Q2 o Q3 sin 3M | El design solo permite derivar el Q4 del estado de resultados |

### Tres estados por dato

Cada métrica de cada período es una de tres cosas, y un faltante **nunca** es `0` ni `null`:

- `value`: valor, unidad, origen (`reported` o `derived`), los facts usados (etiqueta, accn, formulario, presentación y período) y, si es derivado, la fórmula.
- `unavailable` con motivo:
  - `NOT_DERIVABLE`: habría que derivarlo y no se puede (EPS del Q4, o falta un operando de la misma etiqueta);
  - `NOT_REPORTED`: no hay fact y no era de los que se derivan.
- `not_applicable`: la métrica no existe para ese tipo de empresa (ganancia bruta de un banco).

Los esquemas son estrictos: rechazan un `unavailable` con `value: 0`, un reportado con fórmula o un derivado sin fórmula.

### Crecimiento, y cuándo no se calcula

`(actual − anterior) / anterior × 100`, con 2 decimales y solo para las métricas de monto. El EPS, las acciones y los márgenes no tienen el campo. Las bases se buscan por período fiscal, no por fechas, así un año de 53 semanas no rompe la comparación:

- `yoy`: el mismo período del año fiscal anterior (FY2026-Q3 → FY2025-Q3, FY2025 → FY2024);
- `qoq`: el trimestre fiscal anterior (Q1 → Q4 del año anterior). Solo en trimestres.

Cada crecimiento lleva sus dos operandos con sus facts. Si un operando es derivado, también lleva su fórmula.

No se calcula, y queda con motivo, en este orden:

1. `MISSING_OPERAND`: falta el actual o el anterior.
2. `TAG_MISMATCH`: los dos salen de etiquetas distintas.
3. `NON_POSITIVE_BASE`: el anterior es cero o negativo.

Si la métrica no aplica, su crecimiento tampoco.

## Trampas → cómo se resuelven

| Trampa (de la exploración o encontrada acá) | Cómo se resuelve | Dónde | Test |
|---|---|---|---|
| `fy`/`fp` describen el documento, no el dato | Período por `start`/`end`; `fy`, `fp` y `frame` se descartan al leer | `company-facts`, `periods` | Q2 2025 de AMD una sola vez |
| Comparativos repetidos y reexpresiones | Una copia por período: la de `filed` más reciente; en empate, la `/A` | `periods` | AMD Q2 2025 → accn de 2026; SPAC de SOFI → 10-K/A |
| `DEF 14A` presentado después del 10-K | Filtro de formularios antes de deduplicar | `periods` | SOFI FY2025 y ELF FY2026 salen del 10-K |
| Trimestres de 14 semanas y años de 53 | Rangos de días: 3M = 84–105, 12M = 350–380 | `periods` | AMD Q4 2022 = 98 días = 3M |
| Año fiscal que cierra en marzo | Año desde los 12M, nombrado por el año de cierre | `periods` | ELF jul–sep 2026 = FY2027-Q2 |
| Trimestres que no terminan a fin de mes | Trimestre por días desde el inicio del año / 91 | `periods` | AMD 2026-06-28 → 09-26 = FY2026-Q3 |
| La SPAC de SOFI: un "6M" que empieza el 2020-07-10 | Los años salen de los 12M, no de los `start` de los acumulados | `periods` | ningún año ni período empieza el 2020-07-10 |
| SOFI: la etiqueta de ingresos de AMD da 163,4 M | Plantilla `bank` con `RevenuesNetOfInterestExpense` | `templates` | SOFI Q3 2026 = 1.385.099.000 |
| AMD tiene intereses netos y no es banco | El predicado pide `RevenuesNetOfInterestExpense` y `NoninterestIncome` | `templates` | AMD = `standard` |
| SOFI no tiene ganancia bruta ni resultado operativo (y sí facts viejos de la SPAC) | "No aplica" en la plantilla, sin mirar los facts | `templates` | `grossProfit` de SOFI = `not_applicable` |
| Etiquetas que cambian o se duplican (`…ContinuingOperations`) | Respaldo por período; misma etiqueta en una resta | `templates`, `derive` | sintético: FY y 9M de etiquetas distintas → `NOT_DERIVABLE` |
| No hay 10-Q del Q4 | Q4 = FY − 9M; si está reportado (ELF), gana el reportado | `derive` | AMD Q4 2025 derivado; ELF Q4 FY2026 reportado |
| Flujo de caja solo acumulado | Trimestre por diferencia de acumulados del mismo año | `derive` | ELF FY2027-Q2 = 6M − 3M |
| EPS y acciones promedio no se restan | Q4 sin reportar = `NOT_DERIVABLE` | `derive` | AMD Q4 2025: EPS y acciones `NOT_DERIVABLE` |
| Acciones del balance redondeadas vs. carátula exacta | Balance a la fecha de cierre; `dei` solo como respaldo | `derive` | AMD Q3 2026 = 1.640.000.000, no 1.640.087.251 |
| Pérdidas como base del crecimiento | `NON_POSITIVE_BASE`, sin valor | `growth` | ELF FY2027-Q1 `qoq`; SOFI FY2024-Q3 `yoy` |
| Base que es un Q4 derivado | El operando lleva su fórmula y sus dos facts | `growth` | AMD FY2026-Q1 `qoq` |
| El FY2022 de ELF cruza el inicio de la ventana | Q1–Q3 en `periodsBeforeWindow`, sin valores | `normalize` | FY2022-Q1…Q3 fuera; Q4 y año adentro |
| Bases anteriores a 2022 | Se normaliza todo y se recorta al final | `normalize` | AMD FY2022-Q1 `yoy` contra FY2021-Q1 |

## Números reales verificados

Todos salen de los tests sobre los fixtures.

**Ingresos de los últimos 4 trimestres** (igual que la tabla de la exploración):

| Empresa | Período | Fechas | Ingresos (USD) | Origen |
|---|---|---|---:|---|
| AMD | FY2025-Q4 | 2025-09-28 → 2025-12-27 | 10.270.000.000 | derivado |
| AMD | FY2026-Q1 | 2025-12-28 → 2026-03-28 | 10.253.000.000 | reportado |
| AMD | FY2026-Q2 | 2026-03-29 → 2026-06-27 | 11.536.000.000 | reportado |
| AMD | FY2026-Q3 | 2026-06-28 → 2026-09-26 | 13.377.000.000 | reportado |
| SOFI | FY2025-Q4 | 2025-10-01 → 2025-12-31 | 1.025.051.000 | derivado |
| SOFI | FY2026-Q1 | 2026-01-01 → 2026-03-31 | 1.100.368.000 | reportado |
| SOFI | FY2026-Q2 | 2026-04-01 → 2026-06-30 | 1.218.676.000 | reportado |
| SOFI | FY2026-Q3 | 2026-07-01 → 2026-09-30 | 1.385.099.000 | reportado |
| ELF | FY2026-Q3 | 2025-10-01 → 2025-12-31 | 489.505.000 | reportado (copia del 10-K) |
| ELF | FY2026-Q4 | 2026-01-01 → 2026-03-31 | 449.292.000 | reportado (10-K) |
| ELF | FY2027-Q1 | 2026-04-01 → 2026-06-30 | 479.373.000 | reportado |
| ELF | FY2027-Q2 | 2026-07-01 → 2026-09-30 | 520.816.000 | reportado |

**Derivaciones:**

- Q4 2025 de AMD = 34.639.000.000 (10-K `0000002488-26-000018`) − 24.369.000.000 (9M, 10-Q `0000002488-26-000191`) = **10.270.000.000**, fórmula `FY - 9M`.
- Resultado operativo de ELF FY2026-Q4 = 73.632.000 − 123.965.000 = **−50.333.000**, derivado: el 10-K no trae ese trimestre.
- Flujo de caja de ELF FY2027-Q2 = 126.310.000 − 111.665.000 = **14.645.000**, fórmula `6M - 3M`.
- EPS diluido de ELF FY2026-Q4 = **−0,82**, reportado. Las acciones promedio del mismo trimestre quedan `NOT_DERIVABLE`.

**Márgenes:**

- AMD FY2026-Q3: bruto 7.210 / 13.377 = **53,9 %**; operativo 2.832 / 13.377 = **21,17 %**.
- SOFI FY2026-Q3: neto 240.989.000 / 1.385.099.000 = **17,4 %**; bruto y operativo, `not_applicable`.

**Crecimiento:**

- Ingresos de AMD FY2026-Q3: `yoy` (13.377 − 9.246) / 9.246 = **44,68 %**; `qoq` (13.377 − 11.536) / 11.536 = **15,96 %**.
- Ingresos de AMD FY2026-Q1: `qoq` (10.253 − 10.270) / 10.270 = **−0,17 %**, contra el Q4 derivado.
- Ganancia neta de ELF FY2027-Q1: `qoq` = `NON_POSITIVE_BASE`, porque el FY2026-Q4 perdió 49.365.000.
- Ganancia neta de SOFI FY2024-Q3: `yoy` = `NON_POSITIVE_BASE`, porque el FY2023-Q3 perdió 266.684.000.

**Calendario:** ELF FY2027 va de 2026-04-01 a 2027-03-31 (estimado). AMD FY2026 va de 2025-12-28 a 2026-12-26 (estimado a 52 semanas). Cierres en texto: "52/53 semanas, último sábado de diciembre" (AMD), "12-31" (SOFI) y "03-31" (ELF).

## Decisiones

- **Años fiscales desde los 12M, no desde los `start` compartidos.** El design decía que los acumulados de un año comparten `start`, el inicio del año fiscal. Es cierto en las tres empresas salvo en la SPAC de SOFI: un "6M" de 175 días que empieza el 2020-07-10 abriría un año falso. Los años salen de los anuales. Un acumulado cuenta solo si empieza el mismo día que su año, y solo sin anuales (una empresa nueva) se usa el inicio de los acumulados.
- **Los trimestres se arman también desde los acumulados.** Si solo existieran los facts de 3 meses, el Q4 de AMD y los Q2/Q3 de flujo de caja no tendrían período donde vivir.
- **`periodsBeforeWindow` en vez de exponer los períodos viejos.** La herramienta (sección 5) necesita saber que el FY2022-Q1 de ELF existe para decir "fuera del historial". Guardo solo la clave y las fechas, sin valores: el dataset no expone nada anterior a 2022.
- **`NOT_DERIVABLE` o `NOT_REPORTED`.** `NOT_DERIVABLE` cuando el dato había que derivarlo y no se pudo; `NOT_REPORTED` cuando no había nada que derivar. Lo confirmé con el usuario antes de escribir código.
- **`TAG_MISMATCH` antes que `NON_POSITIVE_BASE`.** Si los dos valores miden conceptos distintos, el signo de la base no importa.
- **Respaldo `dei` de las acciones:** la carátula del documento del período, que es la primera fecha dentro de los 100 días posteriores al cierre. En los fixtures nunca se usa: el balance cubre todos los cierres.
- **Sin aserciones de tipo.** Donde un `Object.fromEntries(...) as Record` era tentador, escribí el objeto con sus 13 claves: el compilador controla que no falte ninguna.

## Problemas

- **No hay ningún fact de 98 días en los fixtures.** El único trimestre de 14 semanas es el Q4 2022 de AMD, que es derivado. El test de "98 días = 3M" usa sus fechas reales (del 9M al anual).
- **La copia "más reciente" de un acumulado es un comparativo.** El 9M 2025 de AMD que usa el Q4 derivado no sale del 10-Q de 2025, sino del de 2026, que lo repite. Es correcto (así entran las reexpresiones), pero no es obvio al leer la procedencia: el accn es `…-26-000191`, no `…-25-000166`.
- **Un test mío estaba mal, no el código.** Puse 105 días como "fuera de rango" y el rango de 3M incluye el 105. Lo cambié por 110.
- **Warning de lint ajeno.** `npm run lint` marca `STEP_LIMIT_NOTICE` sin usar en `lib/agents/market-data/prompt.ts`. Ya estaba antes de esta sección y no lo toqué.

## Para recordar

- Un período se identifica por sus fechas y un año fiscal por sus anuales. Todo lo que dice el documento sobre sí mismo (`fy`, `fp`, `frame`) es una pista, no una clave.
- Un faltante tiene que viajar como un estado con motivo, nunca como un número. Así el modelo no puede confundir "no lo sé" con "es cero".

---

# 4b. Validación amplia, free cash flow y ventana móvil

## Qué se hizo

Antes de construir la herramienta quise comprobar que la normalización generaliza y no está ajustada a AMD, SOFI y ELF. La corrí en vivo, sin modelo, sobre diez empresas que nunca había mirado (PLTR, MELI, AAPL, JPM, WFC, OSCR, KO, CAT, PYPL y NU). Encontró cinco problemas reales, que corregí. Además sumé el free cash flow y una ventana de historial que se mueve con el año.

- `scripts/validate-normalization.ts`: por empresa muestra el tipo, la etiqueta usada en cada métrica, lo que no está disponible y por qué, los valores del último trimestre y del último año (ingresos, ganancia neta, capex y FCF), y al lado las etiquetas candidatas que **no** se eligieron. Esa última columna fue la que mostró los errores.
- `lib/filings/source/sec.ts`: timeout por endpoint (10 s el mapa, 30 s companyfacts).
- `lib/filings/schemas.ts`: `historyWindowStart(now)`, dos métricas nuevas (`capitalExpenditures`, `freeCashFlow`) y `ComputedMetricId`.
- `lib/filings/templates.ts`: orden nuevo de ingresos y ganancia neta, etiquetas de capex, y `freeCashFlow: "derived" | "notApplicable"` por plantilla.
- `lib/filings/derive.ts`: `resolveFreeCashFlow` y la carátula (`dei`) con fecha ≥ cierre.
- `lib/filings/normalize.ts`: `windowStart` obligatorio y un resultado tipado (`INVALID_BODY` / `UNSUPPORTED_FILER`) en vez de `null`.
- `scripts/gen-sec-fixtures.mjs` y `evals/fixtures/sec/`: etiquetas de capex, señuelos nuevos y corte por fecha de presentación.

## Conceptos clave

### Validación amplia

Es correr el código contra datos que no se usaron para escribirlo. Los tests de las secciones 3 y 4 prueban que la normalización hace bien lo que se le pidió con tres empresas. No prueban que esas tres representen a todas. Un error de etiqueta no tira error: da **un número creíble y falso**. Por eso el script muestra las alternativas: si `Revenues` dice 5.139 M y la etiqueta elegida dice 6,3 M, el problema salta a la vista.

### Free cash flow (FCF)

FCF = flujo de caja operativo − capex. Es la caja que deja el negocio después de invertir en activos fijos. No es una métrica GAAP: ninguna empresa lo reporta en XBRL. Por eso:

- siempre sale con `origin: "derived"`, la fórmula `operatingCashFlow - capitalExpenditures` y los facts de los dos operandos;
- el capex (`capitalExpenditures`) sí es una métrica reportada, de clase `cashFlow`: viene acumulado en el año y sus trimestres se derivan restando acumulados, con la misma etiqueta en los dos lados, igual que el flujo operativo;
- tiene crecimiento `yoy`/`qoq` como cualquier métrica de monto.

Ejemplo verificado, AMD FY2026-Q3:
- flujo operativo (6.523 − 5.321) = 1.202 M;
- capex (1.845 − 1.197) = 648 M;
- FCF **554 M**, con 4 facts en la procedencia;
- contra el Q3 2025 (1.901 M), `yoy` = **−70,86 %**; contra el Q2 2026 (1.558 M), `qoq` = **−64,44 %**.

### Ventana móvil

Antes la ventana era la constante 2022-01-01. Ahora es el 1 de enero de (año de la fecha de referencia − 4). La normalización no lee el reloj: recibe `windowStart` ya calculado. Así sigue siendo una función pura, y tests y evals pasan la fecha fija de los fixtures (2026-12-09 → 2022-01-01). Hoy ningún resultado cambia. El 1 de enero de 2027 la ventana pasa sola a 2023-01-01.

### Emisor no cubierto

NU presenta 20-F con normas IFRS. Su companyfacts solo tiene la taxonomía `ifrs-full`, sin ningún 10-K ni 10-Q. Antes la normalización devolvía `null` y la herramienta habría dicho "la fuente no está disponible", que es falso. Ahora devuelve `UNSUPPORTED_FILER`: no es una falla, es una empresa que esta fuente no cubre.

## Decisiones

- **`Revenues` primero en `standard`.** OSCR (aseguradora) pone en la etiqueta de contratos con clientes solo sus comisiones: 6,3 M contra 5.139,3 M de ingresos totales con primas. MELI deja afuera los ingresos financieros por crédito: 7.506 M contra 10.750 M. Es la misma trampa que SOFI, pero en empresas `standard`. Comprobé que AMD, SOFI y ELF no cambian ni un valor: comparé el dataset completo antes y después y salió idéntico.
- **Ganancia neta: `NetIncomeLossAvailableToCommonStockholdersBasic` antes que `ProfitLoss`.** CAT no informa `NetIncomeLoss`, y `ProfitLoss` incluye a los minoritarios. Solo se usa cuando falta `NetIncomeLoss`, así que no afecta a las empresas con preferidas que sí la informan (WFC).
- **Capex: una sola etiqueta por período, la amplia primero.** `PaymentsToAcquireProductiveAssets` (incluye intangibles y software) y después `PaymentsToAcquirePropertyPlantAndEquipment`.
  - **No sumo etiquetas.** Desde companyfacts no hay forma de saber si la línea principal ya incluye el software. Sumar `PaymentsForSoftware` podría contarlo dos veces y rompería la regla de "una etiqueta por operando".
  - **El software capitalizado entra** solo cuando la línea de capex de la empresa lo incluye (SOFI, MELI).
- **SOFI Q3 2026: capex `NOT_DERIVABLE`.** En ese 10-Q SOFI cambió de etiqueta: el 6M está en la vieja y el 9M en la nueva. Las dos valen 176,0 M en el 9M 2025, así que son el mismo concepto. Aun así, no inventé una regla de "etiquetas equivalentes" validada con un solo caso: el dato queda no disponible, que es honesto.
- **FCF `not_applicable` en bancos, capex sí aplica.** El flujo operativo de un banco incluye originar préstamos (SOFI: −9.217,6 M en 9 meses), así que restarle el capex no mide caja libre. El capex de un banco, en cambio, es un pago real.
- **`windowStart` obligatorio, sin valor por defecto.** Un valor por defecto con `new Date()` habría metido el reloj real en una función pura. Si un llamador lo olvida, el compilador avisa.
- **Fixtures cortados en `filed` ≤ 2026-12-09.** Regeneré el 2026-12-11. Sin el corte, un filing presentado entre medio habría movido valores esperados. Verifiqué que la regeneración solo **agregó** etiquetas: ningún fact existente cambió.
- **Timeout de 30 s para companyfacts.** JPM pesa 8,2 MB, y el primer pedido venció a los 10 s mientras bajaba el cuerpo. El mapa de tickers sigue en 10 s.

## Problemas

- **Los errores de etiqueta no se ven en los tests.** Pasaban todos y OSCR tenía ingresos de 6,3 M. Solo se vieron al poner al lado las etiquetas no elegidas.
- **JPM: acciones en circulación faltantes.** La carátula (`dei`) de JPM tiene la misma fecha que el cierre, y yo buscaba una fecha estrictamente posterior. Era un `>` que tenía que ser `>=`.
- **NU: CIK como texto.** La SEC manda el `cik` de NU como `"0001691493"` y la validación de la cabecera lo rechazaba. Ahora acepto número o texto numérico. Un test viejo esperaba que `"1"` fallara, y lo cambié a `"uno"`: es un cambio de comportamiento aprobado en el spec, no un ajuste para que pase.
- **Un reemplazo mío borró tests.** Al reescribir el final de `normalize.test.ts` corté sin querer los tests de `describeFiscalYearEnd`. Lo detectó el lint (un import sin usar) y los recuperé del commit anterior.
- **Observaciones sin cambio:**
  - JPM y WFC no informan capex: los Q1 y los años quedan `NOT_REPORTED`, y los Q2–Q4 `NOT_DERIVABLE` (no hay acumulados que restar). Es el mismo criterio que ya tenían las otras métricas de flujo.
  - MELI cambió la etiqueta de capex a fines de 2022: el crecimiento a través del cambio da `TAG_MISMATCH`.
  - El FCF de una fintech (MELI) o una aseguradora (OSCR) incluye en el flujo operativo plata de clientes y primas, así que oscila mucho. La fórmula es la misma; la lectura no.

## Para recordar

- Un test prueba que el código hace lo que pensé; una validación contra datos nuevos prueba que lo que pensé alcanza. La segunda encontró cinco problemas que la primera no podía ver.
- Cuando dos etiquetas pueden ser "la misma métrica", mostrar las dos lado a lado es más barato que adivinar cuál es la correcta.
