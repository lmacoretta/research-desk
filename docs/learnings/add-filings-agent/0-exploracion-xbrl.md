# 0. Exploración de XBRL y companyfacts de la SEC

## Qué se hizo
- Agregué `SEC_USER_AGENT` a `.env.example`. La SEC rechaza pedidos sin un User-Agent con nombre y email de contacto.
- Con scripts temporales en Node (sin dependencias, fuera del repo) bajé `companyfacts` de AMD, SOFI y ELF. El CIK de cada una lo saqué del listado oficial `company_tickers.json` de la SEC. Los únicos hosts consultados fueron `sec.gov` y `data.sec.gov`.
- Recorrí los JSON para entender la estructura, qué etiquetas usa cada empresa, cómo vienen los períodos y qué casos raros aparecen. Datos bajados el 2026-12-09.

## Conceptos clave

### Qué es XBRL
Las empresas que cotizan en EE. UU. presentan sus estados contables a la SEC, el regulador. Desde hace años, además del documento legible, cada número va **etiquetado** en un formato estructurado, XBRL (eXtensible Business Reporting Language). Por ejemplo, en vez de un "Revenue: 13,377" suelto en una tabla, el dato dice "esto es `RevenueFromContractWithCustomerExcludingAssessedTax`, en USD, del 2026-06-28 al 2026-09-26, y vale 13.377.000.000".

Las etiquetas salen de un diccionario estándar llamado **taxonomía**. La principal es `us-gaap`, con miles de conceptos contables. Que dos empresas usen la misma etiqueta no garantiza que midan lo mismo, porque cada una elige la que mejor le parece (ver SOFI más abajo).

### Qué es companyfacts
`https://data.sec.gov/api/xbrl/companyfacts/CIK##########.json` devuelve **todos los datos XBRL que una empresa presentó en su historia**, en un solo JSON. Pesa 1,7 MB (SOFI), 2,2 MB (ELF) y 3,7 MB (AMD). El CIK es el ID de la empresa en la SEC, con ceros a la izquierda hasta 10 dígitos.

### Cómo está organizado el JSON
```
{ cik, entityName,
  facts: {
    "<taxonomía>": {
      "<Etiqueta>": {
        label, description,
        units: {
          "<unidad>": [ { start?, end, val, accn, fy, fp, form, filed, frame? }, ... ]
        } } } } }
```
- **Taxonomías** que aparecieron: `us-gaap` (estados contables: entre 356 y 789 etiquetas según la empresa), `dei` (datos de la carátula del documento, como acciones en circulación), `srt`, `invest`, `ecd` (compensación de ejecutivos) y `ffd` (tasas de presentación). No aparecen las etiquetas propias que inventa cada empresa: companyfacts solo trae taxonomías estándar.
- **Unidades:** `USD` para montos, `shares` para cantidades de acciones, `USD/shares` para el EPS (ganancia por acción), `pure` para ratios y otras raras (`segment`, `Employee`).
- **Períodos:**
  - Si el dato tiene `start` y `end`, es un **flujo** a lo largo de un período (ingresos, ganancia).
  - Si solo tiene `end`, es una **foto** en un instante (acciones en circulación, caja).
- **Cada dato (fact)** trae:
  - `val`: el valor.
  - `accn`: el número del documento presentado.
  - `form`: el tipo de documento.
  - `filed`: la fecha de presentación.
  - `fy` / `fp`: año y período fiscal **del documento**, no del dato (ver Problemas).
  - `frame`: un período calendario normalizado, como `CY2026Q3`, o `CY2026Q3I` para instantes.
- **Formularios:**
  - `10-K`: informe anual.
  - `10-Q`: informe trimestral. Hay solo tres por año: **no existe 10-Q del cuarto trimestre**.
  - `10-K/A`: corrección de un 10-K.
  - `DEF 14A`: convocatoria a la asamblea, con datos de compensación.
  - El comunicado de resultados (8-K) no trae estos datos. Por eso el trimestre recién aparece cuando se presenta el 10-Q. Por ejemplo, AMD cerró el Q3 el 2026-09-26 y presentó el 10-Q el 2026-11-04.

### Duraciones dentro de un mismo documento
Cada informe trae el período actual y los comparativos del año anterior. Para un mismo número vienen varias duraciones:

| Documento | Estado de resultados (ingresos, ganancias, EPS, acciones promedio) | Flujo de caja |
|---|---|---|
| 10-Q Q1 | 3 meses | 3 meses |
| 10-Q Q2 | 3 meses **y** 6 meses acumulados | solo 6 meses acumulados |
| 10-Q Q3 | 3 meses **y** 9 meses acumulados | solo 9 meses acumulados |
| 10-K | 12 meses (ELF además trae 3 meses del Q4 en algunas etiquetas) | 12 meses |

## Etiquetas por empresa

| Métrica | AMD | SOFI | ELF |
|---|---|---|---|
| Ingresos | `RevenueFromContractWithCustomerExcludingAssessedTax` | **`RevenuesNetOfInterestExpense`** | `RevenueFromContractWithCustomerExcludingAssessedTax` |
| Ingreso neto | `NetIncomeLoss` | `NetIncomeLoss` | `NetIncomeLoss` |
| Ganancia bruta | `GrossProfit` | **no existe** | `GrossProfit` |
| Ingreso operativo | `OperatingIncomeLoss` | **no existe** (desde 2021). Lo más cercano es el resultado antes de impuestos: `IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest` | `OperatingIncomeLoss` |
| Flujo de caja operativo | `NetCashProvidedByUsedInOperatingActivities` | ídem | ídem |
| EPS | `EarningsPerShareBasic` / `EarningsPerShareDiluted` (USD/shares) | ídem | ídem |
| Acciones promedio del período | `WeightedAverageNumberOfSharesOutstandingBasic` / `WeightedAverageNumberOfDilutedSharesOutstanding` | ídem | ídem |
| Acciones en circulación (foto) | `CommonStockSharesOutstanding` (balance) y `dei:EntityCommonStockSharesOutstanding` (carátula) | ídem | ídem |

Diferencias que importan:
- **SOFI es un banco.** Su ingreso total es ingreso neto por intereses más ingresos no financieros. En el Q3 2026: 929,5 M + 455,6 M = 1.385,1 M, que es `RevenuesNetOfInterestExpense`. SOFI también usa `RevenueFromContractWithCustomerExcludingAssessedTax`, pero ahí solo pone las comisiones (163,4 M en el mismo trimestre). Si se usa "la etiqueta de ingresos de AMD" para SOFI, el ingreso sale casi 9 veces más chico **sin ningún error visible**.
- **SOFI no tiene ganancia bruta ni ingreso operativo**, porque el formato bancario no los usa. Hay que devolverlos como "no aplica", no como cero.
- **Las etiquetas cambian con el tiempo.** Antes de 2018 (norma ASC 606), AMD y ELF usaban `SalesRevenueNet` (y AMD `Revenues`). Una serie histórica larga necesita una lista de etiquetas de respaldo.
- **AMD publica las acciones del balance redondeadas a millones** (1.640.000.000), mientras que la carátula (`dei`) trae el número exacto (1.640.087.251) a una fecha posterior al cierre (2026-10-28).
- **SOFI tiene dos "ingresos netos":** `NetIncomeLoss` y `NetIncomeLossAvailableToCommonStockholdersBasic`. Difieren cuando hay acciones preferidas (en 2023: −341,2 M contra −300,7 M), y el EPS se calcula sobre el segundo.

## Cómo vienen los trimestres
- **Estado de resultados:** los tres 10-Q traen el trimestre suelto de 3 meses. El **Q4 no viene en ningún 10-Q**, así que hay que derivarlo como **FY − 9M** (el anual menos el acumulado a 9 meses, que empiezan el mismo día).
  - **AMD y SOFI:** siempre se deriva. Comprobado: AMD 2025 da FY 34.639 − 9M 24.369 = **10.270 M**, igual a FY − Q1 − Q2 − Q3.
  - **ELF:** su 10-K trae el Q4 de 3 meses para ingresos, ingreso neto, ganancia bruta y EPS. El derivado coincide con el reportado (449,292 M en ambos casos). Para **ingreso operativo y acciones promedio no lo trae**, y el ingreso operativo hay que derivarlo.
- **Flujo de caja:** viene solo **acumulado en el año** en las tres empresas. Q1 = 3M, **Q2 = 6M − 3M, Q3 = 9M − 6M, Q4 = 12M − 9M**.
- **Lo que no se puede restar:**
  - **EPS:** es ganancia dividida por acciones promedio, y la cantidad de acciones cambia de un período a otro. En AMD, FY 2,65 − 9M 1,73 = 0,92 parece razonable pero no es el dato real. En ELF el Q4 reportado es **−0,82** y el derivado da **−0,84**. Lo correcto es tomar el EPS reportado, o dejarlo vacío si no existe.
  - **Acciones promedio ponderadas:** en AMD, FY 1.636 M − 9M 1.632 M = **4 M de acciones**, un absurdo. Un promedio no se resta.
  - **Datos puntuales (acciones en circulación, caja):** no son flujos. Se toma el valor a la fecha de cierre, no se resta nada.
  - Tampoco se restan los ratios y márgenes: se recalculan a partir de los montos derivados.

## Año fiscal de cada empresa
- **AMD:** año de **52/53 semanas**, que cierra el último sábado de diciembre (FY 2025: 2024-12-29 → 2025-12-27). Los trimestres terminan en sábado, así que las fechas no coinciden con fin de mes. Algunos años tienen 53 semanas (2011, 2016 y 2022, de 371 días). En 2016 el Q4 duró 98 días en lugar de 91, y ese trimestre no es comparable directamente.
- **SOFI:** año calendario, cierra el 31 de diciembre.
- **ELF:** cierra el **31 de marzo**, y el año fiscal se nombra por el año en que termina: abril 2026 – marzo 2027 es el **fiscal 2027**. Por eso el trimestre julio–septiembre 2026 es su **Q2**, no su Q3. Además, **ELF cambió de año fiscal**: hasta 2018 cerraba en diciembre, presentó un período de transición de 3 meses (enero–marzo 2019) y desde abril 2019 cierra en marzo. Cualquier serie anterior a 2019 mezcla dos calendarios.

## Ingresos de los últimos 4 trimestres (para validar)
En millones de USD. "Derivado" quiere decir FY − 9M.

| Empresa | Trimestre fiscal | Período | Ingresos | Origen |
|---|---|---|---:|---|
| AMD | Q4 2025 | 2025-09-28 → 2025-12-27 | 10.270 | derivado |
| AMD | Q1 2026 | 2025-12-28 → 2026-03-28 | 10.253 | 10-Q |
| AMD | Q2 2026 | 2026-03-29 → 2026-06-27 | 11.536 | 10-Q |
| AMD | Q3 2026 | 2026-06-28 → 2026-09-26 | 13.377 | 10-Q |
| SOFI | Q4 2025 | 2025-10-01 → 2025-12-31 | 1.025,1 | derivado |
| SOFI | Q1 2026 | 2026-01-01 → 2026-03-31 | 1.100,4 | 10-Q |
| SOFI | Q2 2026 | 2026-04-01 → 2026-06-30 | 1.218,7 | 10-Q |
| SOFI | Q3 2026 | 2026-07-01 → 2026-09-30 | 1.385,1 | 10-Q |
| ELF | Q3 FY2026 | 2025-10-01 → 2025-12-31 | 489,5 | 10-Q (repetido en el 10-K) |
| ELF | Q4 FY2026 | 2026-01-01 → 2026-03-31 | 449,3 | 10-K (coincide con el derivado) |
| ELF | Q1 FY2027 | 2026-04-01 → 2026-06-30 | 479,4 | 10-Q |
| ELF | Q2 FY2027 | 2026-07-01 → 2026-09-30 | 520,8 | 10-Q |

## Problemas y casos raros
- **`fy` y `fp` describen el documento, no el dato.** El ingreso de AMD del Q2 2025 aparece dos veces: con `fy=2025` en el 10-Q de 2025 y con `fy=2026` en el 10-Q de 2026, donde es comparativo. Si se filtra por `fy=2026, fp=Q2`, se mezclan los dos años. **El período se identifica por `start` y `end`.**
- **El mismo dato aparece repetido en muchos documentos.** Por ejemplo, ELF repite cada trimestre en hasta tres 10-K. Hay que quedarse con uno por (`start`, `end`), el presentado más recientemente.
- **Hay reexpresiones.** A veces el mismo período cambia de valor en un documento posterior. El EPS 2017 de AMD pasó de 0,04 a −0,03 en el 10-K siguiente, y su flujo operativo de 2018 también cambió. Por eso conviene quedarse con el valor más reciente.
- **`frame` está solo en una de las copias**, y no en todos los datos. Sirve como pista, pero no puede ser la única forma de ubicar un período.
- **El pasado de SOFI como SPAC.** SOFI salió a bolsa fusionándose con una SPAC (una empresa vacía creada para comprar otra), y los datos de antes de mediados de 2021 mezclan los de esa SPAC. Ejemplos: `OperatingIncomeLoss` existe solo para 2020–2021, con valores chicos de una empresa vacía. El flujo operativo del Q1 2021 figura como −1,7 M en el 10-Q original y como +340 M en el del año siguiente. Antes de 2021 los datos de SOFI no son confiables.
- **El flujo de caja operativo de SOFI es enormemente negativo** (−3.742 M en 2025, −2.315 M en el Q1 2026). Por su negocio de préstamos, no se puede comparar con el de una empresa industrial.
- **Hay datos de documentos que no son contables:** el `DEF 14A` trae `NetIncomeLoss` anuales con `fy` y `fp` en `null`. Hay que filtrar por formulario (`10-K`, `10-Q` y sus `/A`).
- **AMD tiene etiquetas duplicadas:** desde 2024 usa también `NetCashProvidedByUsedInOperatingActivitiesContinuingOperations`, con el mismo valor.
- **companyfacts no trae datos por segmento**, solo los consolidados.
- **Requisitos de la SEC:** el User-Agent es obligatorio y hay un tope de 10 pedidos por segundo. Como los JSON pesan varios MB y cambian unas pocas veces por año, conviene cachearlos.

## Para recordar
- La misma métrica no tiene la misma etiqueta en todas las empresas (SOFI vs. AMD), y una etiqueta equivocada no da error: da un número creíble y falso.
- Los períodos se identifican por fechas, no por `fy`/`fp`. Los flujos se derivan restando acumulados, pero EPS, acciones y datos puntuales nunca se restan.
