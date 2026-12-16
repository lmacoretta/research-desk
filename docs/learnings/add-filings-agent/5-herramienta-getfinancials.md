# 5. Herramienta `getFinancials`

## Qué se hizo

Armé la herramienta que el agente de Filings le va a dar al modelo. Recibe un pedido chico (ticker, métricas, tipo de período, año o cantidad) y devuelve solo ese pedazo del dataset normalizado de la sección 4, con su procedencia:

- `lib/filings/tools.ts`: `createFilingsTools(source, { now, cache })` con `getFinancials`, el esquema de input (`createFilingsInputSchemas`), la caché compartida del proceso (`getSharedFilingsCache`) y `toModelView`, la versión sin facts para el modelo.
- `lib/filings/schemas.ts`: esquemas del resultado (`financialsResultSchema`, con `outsideWindow` y `latestPeriodKey`).
- `lib/tools/errors.ts`: el código nuevo `UNSUPPORTED_FILER`, con mensaje fijo. La UI de Market Data suma su entrada porque sus mapas tienen que cubrir todos los códigos.
- `lib/filings/tools.test.ts` (32 tests) y `lib/filings/decoupling.test.ts` (3).

### En palabras simples

La sección 4 dejó lista una planilla enorme por empresa: todas las filas (períodos) y todas las columnas (15 métricas), cada celda con su comprobante de la SEC. Esta herramienta es el empleado que atiende el mostrador:

1. **Revisa el pedido** (lo hace el AI SDK con el esquema, antes de que el empleado se entere). Si pide el año 2019 o un ticker como `../AMD`, se rechaza sin ir al archivo.
2. **Busca el número de legajo** (el CIK) en el mapa de tickers. Si la empresa no está, "no encontrada", sin pedir nada más.
3. **Trae la planilla de la empresa**: del cajón (la caché) si ya la tiene, o la pide a la SEC y la arma.
4. **Fotocopia solo lo pedido**: las filas (los últimos N, o un año fiscal) y las columnas (las métricas pedidas, con su crecimiento).
5. **Anota lo que no pudo dar y por qué**: "estos trimestres son anteriores al archivo" (`outsideWindow`) o "ese año todavía no se presentó; lo último que hay es el Q3" (`latestPeriodKey`).

Y al modelo le muestra la fotocopia **sin los comprobantes** pegados: los números, de dónde salen (reportado o calculado) y con qué se compara cada crecimiento. Los comprobantes quedan en el servidor, que es quien verifica.

| Paso | En palabras simples | Dónde |
|---|---|---|
| Esquema de input | Rechaza pedidos imposibles antes de ejecutar | `createFinancialsInputSchema` |
| `lookupCompany` | Ticker → CIK; si no está, `NOT_FOUND` | `source/ticker-map.ts` |
| `cache.companies.get` | Planilla de la empresa, del cajón o recién armada | `tools.ts` + `source/cache.ts` |
| `selectPeriods` | Elige las filas y anota las que quedan antes del historial | `tools.ts` |
| `pickMetrics` | Elige las columnas y su crecimiento | `tools.ts` |
| `toModelView` | Saca los comprobantes para el modelo | `tools.ts` |

### El flujo de punta a punta

```
modelo ─► { ticker, metrics, periodType, fiscalYear, limit }
  │ AI SDK: inputSchema (.strict, rango de años según el reloj)
  │   inválido ─► tool-error, execute no corre (la UI lo traduce a INVALID_INPUT / INVALID_TICKER)
  ▼
execute ─► guard (nunca lanza)
  │ windowStart = historyWindowStart(now())
  │ lookupCompany (mapa cacheado 24 h) ──► no está: NOT_FOUND
  ▼
caché "cik:windowStart" (12 h, 50 empresas, single-flight)
  │ vacía ─► companyFacts ─► normalizeCompanyFacts
  │            ├─ dataset            ─► se guarda
  │            ├─ UNSUPPORTED_FILER  ─► se guarda (dato de la empresa)
  │            ├─ INVALID_BODY       ─► UPSTREAM_UNAVAILABLE, no se guarda
  │            └─ 404 / 429 / timeout ─► su código, no se guarda
  ▼
selectPeriods ─► año entero antes de la ventana: INVALID_INPUT
  │              periods + outside
  ▼
{ ok, data: { company, windowStart, periods, outsideWindow?, latestPeriodKey? }, provenance }
  │                                            (resultado completo: verificación, UI)
  ▼
toModelView ─► sin sources ni operandos (lo que va a ver el modelo, desde la 6.3)
```

## Conceptos clave

### Una herramienta genérica en vez de una por métrica

Con una por métrica, "márgenes de AMD en los últimos 4 trimestres" serían 3 o 4 llamadas, cada una con pasos y tokens, y resultados repetidos de la misma empresa. Con una genérica sale en una sola llamada, y hay un solo esquema de resultado que verificar. El costo es un input más rico que el modelo puede armar mal, pero lo valida zod y el modelo ve el error y se corrige, como pasa en Market Data.

### Un esquema de input que depende del reloj

El rango de `fiscalYear` válido se mueve con la fecha: va desde (año de la ventana − 1) hasta (año actual + 1). Por eso el esquema es una fábrica que recibe el reloj, igual que el de precios históricos. El esquema solo rechaza lo imposible. El caso dudoso, un año fiscal que quizás cierra dentro de la ventana, se decide después con el dataset, que sabe cuándo cierra cada año de esa empresa.

`limit` va de 1 a 8, pero en años el máximo es 5. Esa regla cruza dos campos, así que va en un `superRefine`.

### Qué es "acotado"

- Filas: los últimos `limit` del tipo pedido, o todo un año fiscal (en ese caso `limit` se ignora).
- Columnas: solo las métricas pedidas, sin repetidas.
- Crecimiento: solo de las métricas de monto pedidas. Un pedido solo de EPS trae `growth: {}`.
- Nunca va el JSON de la SEC ni `periodsBeforeWindow`.

Las bases del crecimiento se buscaron en la sección 4 sobre todo el historial. Por eso, con `limit: 1`, el Q3 2026 de AMD trae su `yoy` contra el Q3 2025 aunque ese período no se devuelva.

### `outsideWindow` y `latestPeriodKey`: decir por qué falta algo

Un resultado vacío o corto puede tener tres explicaciones muy distintas, y el agente tiene que poder darlas:

| Situación | Qué devuelve | Ejemplo |
|---|---|---|
| Parte del pedido es anterior al historial | `outsideWindow: { windowStart, periodKeys }` | ELF FY2022 trimestral: el Q4 y, afuera, el Q1 a Q3 |
| El año entero es anterior al historial | `INVALID_INPUT` | AMD 2021 |
| El año todavía no tiene datos presentados | `periods: []` y `latestPeriodKey` | anual FY2026 de AMD → `"FY2026-Q3"` |

`windowStart` va siempre en `data`, así el prompt no tiene que tener la fecha escrita.

### Lo que ve el modelo (`toModelView`)

Cada valor lleva sus facts de la SEC (accn, etiqueta, formulario, fechas, valor), y cada crecimiento lleva los facts de sus dos operandos. Medido con los fixtures, 8 trimestres × 8 métricas de AMD:

| Variante | Bytes |
|---|---:|
| Resultado completo | 136.447 |
| Vista del modelo | 21.559 |

El modelo no necesita los facts para responder: cita `toolCallId` + métrica + período, y el servidor busca el valor y arma la fuente desde el resultado completo. La vista deja el valor, la unidad, el origen, la fórmula y, en el crecimiento, `previous: { periodKey, value }`, para que pueda decir "contra 9.246 M del Q3 2025".

### Una caché que sobrevive a la herramienta

El harness llama a `createFilingsTools` en cada consulta. Si la caché viviera adentro, se tiraría al terminar cada pregunta. Por eso vive en `globalThis` (igual que el limitador de la SEC), una por proveedor, y la herramienta la toma por defecto. Los tests y las evals inyectan la suya.

La clave es `cik:windowStart`: si cambia el año y se mueve la ventana, no se reusa el dataset viejo.

Qué se guarda: el dataset, y también el "esta empresa no está cubierta" (NU), porque no cambia de un día para otro. Los errores pasajeros (429, timeout, SEC caída, cuerpo roto) no se guardan, así el próximo pedido los reintenta. Como `createTtlCache` solo guarda resultados `ok`, el emisor no cubierto se guarda como un `ok` con `coverage: "unsupported"`, y la herramienta lo traduce al error.

### Ejemplo: "ingresos y FCF de AMD del Q3 2026"

Llamada: `{ ticker: "AMD", metrics: ["revenue", "freeCashFlow"], periodType: "quarter", fiscalYear: 2026, limit: 4 }`. Devuelve FY2026-Q3, Q2 y Q1. El Q3, como lo ve el modelo:

- Ingresos: 13.377 M USD, reportado. `yoy` +44,68 % contra FY2025-Q3 (9.246 M); `qoq` +15,96 % contra FY2026-Q2 (11.536 M).
- FCF: 554 M USD, derivado (`operatingCashFlow - capitalExpenditures`). `yoy` −70,86 % contra 1.901 M; `qoq` −64,44 % contra 1.558 M.

En el resultado completo, el FCF trae además sus 4 facts: el flujo operativo de 9 y de 6 meses y el capex de 9 y de 6 meses, de los 10-Q de noviembre y agosto.

## Decisiones

- **`periods: []` con `latestPeriodKey`, no `NOT_FOUND`, para un año sin datos.** El mensaje de `NOT_FOUND` dice que no hay datos del ticker, que es falso. Con el último período, el agente puede decir "el anual 2026 todavía no se presentó; lo último es el Q3 2026". Lo pidió el usuario en la revisión del plan.
- **Guardar `UNSUPPORTED_FILER` en la caché.** También fue un pedido del usuario. Es un dato de la empresa, como el dataset, así que la segunda pregunta por NU no vuelve a bajar companyfacts.
- **Vista del modelo aparte, en vez de recortar el resultado.** Recortar los facts del resultado rompería la verificación de la Decisión 11. Mandar todo al modelo cuesta unos 40.000 tokens en el peor caso. Por eso hay dos vistas del mismo resultado. Queda para la 6.3 conectarla en el harness: `citable` hoy reemplaza cualquier `toModelOutput`.
- **Firma `createFilingsTools(source, { now, cache })`** en vez de `(source, clock)` como decía la tarea: es la misma que Market Data, y deja inyectar la caché.
- **El año antes de la ventana se decide con datos, no con el número.** El número del año fiscal es el año en que cierra, así que con cierres a principios de enero un "FY2021" puede terminar en 2022. Con el número solo no alcanza.

## Problemas

- **Los inputs inválidos no llegan a `execute`.** El AI SDK los rechaza antes, así que "2019 da `INVALID_INPUT` sin consultar la fuente" no se puede probar llamando a `execute`. Lo probé de dos formas: contra el esquema con `toolErrorFromInputIssues`, que es lo que hace el redactor de la UI, y de punta a punta con un modelo simulado de `ai/test` que hace la llamada. Así comprobé que aparece un `tool-error` y que la fuente cuenta 0 pedidos.
- **`tool.description` puede ser una función** en esta versión del AI SDK (`string | (options) => string`). El test tiene que comprobar que es un string antes de buscar la fecha.
- **Sumar un código de error rompe la compilación de la UI**, a propósito: `client-schemas.ts` y `describe-step.ts` tienen que cubrir todos los códigos. Agregué la entrada aunque Market Data nunca lo emita.
- **Un script suelto con `await` de nivel superior no corre con `tsx`** en este proyecto, porque sin `"type": "module"` compila a CommonJS. Para medir los tamaños usé un `.mts` temporal, y lo borré.

## Para recordar

- Una herramienta tiene dos lectores: el modelo, que necesita poco, y el servidor, que verifica y necesita todo. Conviene darle a cada uno su vista del mismo resultado.
- "No hay datos" casi nunca alcanza. Conviene decir por qué: es anterior al historial, todavía no se presentó o la empresa no está cubierta.
