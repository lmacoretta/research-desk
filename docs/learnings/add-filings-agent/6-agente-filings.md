# 6. Agente de Filings (`filings-agent`)

## Qué se hizo

Armé el agente de Filings sobre el harness de la sección 2. El harness ya ponía el loop, los límites, el último paso sin herramientas, el trace y el stream. Lo que aporta el agente es lo propio del dominio:

- `lib/agents/filings/prompt.ts`: las reglas de comportamiento (terminología, solo GAAP, calendario fiscal, nada de cálculos, crecimiento, historial y errores).
- `lib/agents/filings/output-schema.ts`: lo que escribe el modelo (una cita por celda) y la respuesta final que arma el servidor.
- `lib/agents/filings/verify-sources.ts` y `labels.ts`: la verificación por celda y las etiquetas en español generadas por código.
- `lib/agents/filings/definition.ts`, `agent.ts`, `run.ts`, `config.ts` y `ui-message.ts`: la definición para el harness y el tipo `FilingsUIMessage` que va a usar el router.
- `lib/agents/core/agent.ts` y `definition.ts`: `citable` acepta ahora una vista por herramienta (`modelViews`), así el modelo ve el resultado sin los facts de la SEC.

Tests: 50 en `lib/agents/filings/` y 5 en `lib/agents/core/agent.test.ts`. Los de Market Data pasan sin cambios.

### En palabras simples

La herramienta de la sección 5 es el empleado que fotocopia la planilla de la empresa. El agente es quien responde la pregunta con esas fotocopias. Pero no le creemos ningún número que no podamos rastrear:

1. **El modelo lee una fotocopia sin comprobantes** (la vista de `toModelView`): los números, de dónde salen y con qué se compara cada crecimiento.
2. **Responde citando celdas, no escribiendo datos.** En vez de "Ingresos: 13.377 M (10-Q de noviembre)", escribe "de la llamada `call-1`, AMD, ingresos, FY2026-Q3, valor, 13.377.000.000".
3. **El servidor busca esa celda en la planilla original**, la que sí tiene los comprobantes. Si el número coincide, el servidor escribe el dato completo: el nombre en español, la unidad, el período con sus fechas, si es reportado o calculado, y los documentos de la SEC de donde sale.
4. **Si no coincide, el dato no pasa.** Si la celda dice "no aplica" o "no disponible", el dato va a la lista de lo que falta con ese motivo. Si directamente no coincide, va como "no verificado".

| Paso | En palabras simples | Dónde |
|---|---|---|
| Vista del modelo | La fotocopia sin comprobantes | `citable` + `modelViews` |
| Cita | "Celda tal, valor tal" | `modelDataPointSchema` |
| Buscar la celda | Fila (`periodKey`), columna (`metric`) y valor o crecimiento (`measure`) | `locate` en `verify-sources.ts` |
| Dato verificado | El servidor escribe etiqueta, unidad, período, origen y fuente | `toVerified` + `labels.ts` |
| Descartado | A `unavailable`, con el motivo de la celda o "no verificado" | `verifyCitations` del harness |

### El flujo de una consulta

```
pregunta ─► runAgent (harness): trace "answer-filings-question"
  │
  ▼
modelo ─► getFinancials { ticker, metrics, periodType, fiscalYear, limit }
  │         resultado completo ─► toolResults, UI, trace
  │         toModelView(resultado) + toolCallId ─► lo que lee el modelo
  ▼
modelo ─► { summary, dataPoints: [{ toolCallId, ticker, metric, periodKey, measure, value }], unavailable }
  ▼
verifyFilingsSources (finalize)
  │ por cada cita: resultado ok del mismo ticker → período → celda
  │   value y número igual ─► dato verificado (etiqueta, unidad, período, origen, fuente)
  │   unavailable / not_applicable ─► unavailable con motivo fijo
  │   cualquier otra cosa ─► unavailable "no verificado"
  ▼
{ summary, dataPoints, isPartial (harness), unavailable } ─► filingsAnswerSchema
```

## Conceptos clave

### Verificación por celda

En Market Data el modelo cita un campo (`metrics.peRatio`). Acá la unidad es una **celda**: período × métrica × medida. `measure` dice si se cita el valor de la métrica (`value`) o su crecimiento (`yoy`, `qoq`). Que el crecimiento sea una celda más es lo que permite verificarlo igual que un valor: el 44,68 % de AMD se acepta porque está en `growth.revenue.yoy` del FY2026-Q3, no porque el modelo lo haya calculado bien.

Una celda que no existe (crecimiento de EPS, `qoq` de un año, una métrica que no se pidió) da "no verificado": el modelo citó algo que la herramienta nunca dio.

### Etiquetas generadas por código

El modelo no escribe la etiqueta. Si la escribiera, podría poner "Ingreso neto" al lado de la ganancia neta, o al lado de los ingresos. Con la etiqueta generada desde `metric`, el número siempre llega con el nombre de lo que es.

El período se escribe "Q3 2026" si coincide con el calendario (mismo año y trimestre calendario que su fecha de cierre) y "Q2 FY2027" si no. Así, el trimestre julio–septiembre 2026 de ELF no se lee como un trimestre de 2027. Y su Q4 del FY2026 (enero–marzo 2026) no se confunde con un cuarto trimestre calendario.

### La vista del modelo, conectada al harness

`citable` reemplazaba cualquier `toModelOutput` por `{ toolCallId, result }` con el output entero. Ahora recibe una vista opcional por herramienta. La definición de cada agente la declara en `modelViews`, y Filings declara `{ getFinancials: toModelView }`. `toModelOutput` solo cambia lo que lee el modelo: `toolResults`, el stream de UI, el trace y la verificación siguen viendo el resultado completo, con los facts.

### Reglas del prompt

- **Terminología:** "ingresos" es revenue y "ganancia neta" es net income. "Ingreso neto" aparece una sola vez en el prompt: en la regla que lo prohíbe.
- **Nada de cálculos:** ni Q4, ni márgenes, ni crecimientos, ni free cash flow. El crecimiento sale de `growth`, interanual si la pregunta no dice contra qué.
- **Solo GAAP consolidado:** lo ajustado y los segmentos van a `unavailable`. El free cash flow se cita de la herramienta y se aclara que es un cálculo.
- **Historial:** el inicio sale de `windowStart` del resultado. No hay ningún año escrito en el prompt.
- **Calendario fiscal:** `fiscalYear` y `fiscalPeriod` del resultado, nunca inferidos de las fechas.

## Decisiones

- **Una vista por herramienta en el harness, en vez de recortar el resultado.** Recortarlo rompería la verificación, que necesita los facts. La vista es opcional, así Market Data sigue mandando exactamente el mismo texto (un test lo compara carácter por carácter).
- **6 pasos y 4096 tokens de salida** (acordados en la revisión). Casi siempre alcanza una llamada a `getFinancials`. En cambio, una respuesta con muchos datos puede cortarse a mitad del JSON, y entonces la consulta falla entera. El test de 3 empresas × 4 trimestres × 3 métricas (36 datos) estima unos 1.800 tokens, la mitad del tope.
- **Motivo de `NOT_DERIVABLE`: "no se puede derivar para este período"**, no "para el Q4". El mismo motivo aparece en el capex del Q3 de SOFI (cambio de etiqueta a mitad de año).
- **Un crecimiento verificado tiene siempre `origin: "derived"`**, y su fuente junta los facts de los dos operandos más `operands` con el período y el valor de cada uno.
- **Ajustes de la revisión del plan:** sumé la regla del año fiscal sin datos (`periods` vacío: decir que ese año todavía no se presentó y nombrar `latestPeriodKey`) y "millones"/"miles de millones" en vez de "billones", que en español es un millón de millones.

## Problemas

- **El `functionId` no se puede ver en los spans de un test.** Sin la integración de Langfuse registrada, el AI SDK no emite spans propios: solo aparece la observación raíz del harness. El test del trace comprueba la raíz (`answer-filings-question`, tag `filings-agent`), y el `functionId` se comprueba en los settings del `ToolLoopAgent`.
- **`toModelOutput` puede devolver una promesa** y un `ToolResultOutput` de varios tipos. El test tiene que hacer `await` y comprobar `type === "text"` antes de leer `value`.
- **El `await` de nivel superior en un test no corre con `tsx`** (ya estaba en hallazgos). Lo resolví con un `before` que precalcula los resultados.

## Prueba con el modelo real (6.4)

La corrí con el modelo de `MODEL_FILINGS`, los fixtures y la fecha de referencia 2026-12-09:

| Pregunta | Llamada | Dato verificado | Fuente |
|---|---|---|---|
| Ingresos de SOFI del último trimestre | SOFI, `revenue`, `limit: 1` | Ingresos Q3 2026: 1.385.099.000 USD, reportado | 10-Q |
| Cuánto facturó AMD en el Q4 2025 | AMD, `revenue`, `fiscalYear: 2025` | Ingresos Q4 2025: 10.270.000.000 USD, derivado (`FY - 9M`) | 10-K + 10-Q |
| Ingresos de ELF de julio a septiembre de 2026 | ELF, `revenue`, `fiscalYear: 2027` | Ingresos Q2 FY2027: 520.816.000 USD, reportado | 10-Q |
| Cuánto crecieron los ingresos de AMD el último trimestre | AMD, `revenue`, `limit: 1` | Crecimiento interanual 44,68 % (vs. Q3 2025) | 10-Q de los dos períodos |

Las cuatro respuestas validan, todas las fuentes son `fixture`, ninguna es parcial y cada una usó 2 pasos (unos 5.000 tokens de entrada y 165 de salida). No ajusté el prompt: ninguna regla del spec falló.

Lo que noté y no es una regla del spec, para mirar en las evals de la sección 8:
- Los resúmenes nombran el período con la clave (`FY2026-Q3`, `FY2027-Q2`) en vez de "Q2 del año fiscal 2027". Para ELF dice la clave y las fechas calendario, que alcanza para identificarlo, pero se lee poco natural.
- El formato de los montos varía: "1,385.10 millones" (separadores en inglés) y "520.816.000 USD" (sin pasar a millones, aunque el prompt lo pide).

## Para recordar

- El modelo no escribe datos: cita celdas. Todo lo que acompaña al número (nombre, unidad, período, fuente) lo escribe el código desde el resultado real.
- Una herramienta puede tener dos lectores con dos vistas: el modelo lee la liviana, y el servidor verifica contra la completa.
