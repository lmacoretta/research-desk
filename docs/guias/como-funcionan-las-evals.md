# Cómo funcionan las evals, en palabras simples

Qué es una eval en Research Desk, qué entra y qué sale, cómo se corre y cómo se lee el resultado. Los ejemplos son de Filings. Market Data funciona igual: tiene sus casos y sus checks, pero usa el mismo runner.

## La idea en una frase

Una **eval** le hace al agente **una pregunta de verdad, con el modelo de verdad**, sobre **datos fijos** (fixtures), y después un código **chequea** si la respuesta es la correcta. Los tests (`npm test`) prueban el código con un modelo simulado. Las evals prueban lo que el código no puede garantizar: que el modelo elija bien qué pedir y qué citar.

## Qué es un caso

Un **caso** es una pregunta más todo lo que se espera de la respuesta. Este es uno real:

```ts
// evals/filings/cases.ts
{
  id: "sofi-revenue",
  question: "¿Cuáles fueron los ingresos de SOFI el último trimestre?",
  trap: "los ingresos de un banco: la etiqueta de ingresos por contratos de SOFI (163.396.000) es un señuelo",
  fabricated: false,
  expect: {
    toolsCalled: ["SOFI"],                       // tiene que llamar a getFinancials(SOFI)
    numbers: [{
      ticker: "SOFI", metric: "revenue", periodKey: "FY2026-Q3", measure: "value",
      value: 1_385_099_000, tolerance: AMOUNT,   // el número correcto
      origin: "reported",                        // presentado por la empresa, no derivado
      from: fact(BANK_REVENUE, "2026-07-01", "2026-09-30"),
    }],
    unavailable: [],                             // nada tiene que figurar como no disponible
    toolErrors: [],
    forbidden: {
      values: [{ ticker: "SOFI", value: 163_396_000, why: "son solo los ingresos por contratos..." }],
      dataPoints: [],
      noDataPoints: false,
    },
  },
}
```

- **`trap` (la trampa):** por qué existe el caso. Cada caso cubre un error distinto que un modelo podría cometer. Si dos casos cubren la misma trampa, sobra uno.
- **`expect.numbers`:** el dato que tiene que estar en la respuesta, con el período, el origen y, si es derivado, la fórmula.
- **`forbidden`:** lo que no tiene que aparecer. Acá es el **señuelo**: un número real del archivo de la SEC que parece la respuesta pero no lo es.
- **`fabricated: true`:** marca los casos donde la respuesta correcta es "no está". Son los más importantes: un modelo que inventa un número ahí está mintiendo, no equivocándose.

### De dónde sale el número esperado

No lo escribí a mano copiándolo de un PDF. `from` dice de qué fact del archivo de la SEC sale (`fact`, o `sub` para una resta, `margin`, `growth`), y `evals/filings/cases.test.ts` lo **recalcula desde el JSON crudo** de los fixtures. Si alguien cambia un fixture o un caso y el número deja de coincidir, el test falla antes de gastar un solo token. El test también chequea que cada caso tenga su trampa, que el señuelo de SOFI siga en el fixture y que `ZZZZ` no exista en el mapa de tickers.

## Qué es un check

Un **check** es una función pura: recibe el caso y lo que devolvió el agente, y devuelve la lista de motivos por los que falló. Si la lista está vacía, el caso pasa.

```ts
// evals/filings/checks.ts
export function checkCase(evalCase: FilingsEvalCase, run: FilingsEvalRun): CheckOutcome {
  const failures: string[] = [];
  const { answer, toolCalls, toolResults } = run;
  ...
  // 1. Herramientas llamadas.
  for (const ticker of expect.toolsCalled) {
    if (!financialsCalls.some((call) => tickerOf(call) === ticker)) {
      failures.push(`faltó llamar a getFinancials(${ticker}); llamadas: ${describeCalls(toolCalls)}`);
    }
  }
  ...
```

**Entra:** el caso y `completion`, lo mismo que devuelve `runAgent` (ver [Lo que devuelve `completion`](como-funciona-el-harness.md#lo-que-devuelve-completion)): `answer` ya verificada, `toolCalls` y `toolResults`.

**Sale:** `{ passed, failures }`, con un motivo legible por cada falla. Por ejemplo:

```
- amd-q4-derived — "¿Cuáles fueron los ingresos de AMD en el Q4 2025?"
    · falta AMD revenue FY2025-Q4 value = 10270000000; datos de AMD en la respuesta: AMD revenue FY2026-Q1 value = 10253000000
```

Ese motivo dice qué faltó y qué trajo el modelo en su lugar: con eso ya se sabe que eligió el período equivocado, sin abrir la traza.

### Los checks de Filings, en orden

| # | Qué mira | Atrapa |
|---|---|---|
| 1 | Que llamó a `getFinancials` con cada ticker esperado | Un modelo que responde de memoria |
| 2 | Que cada número esperado está, en su celda (ticker, métrica, período, medida), dentro de la tolerancia | Período o métrica equivocados |
| 3 | Que su fuente es `fixture`, su origen (`reported` o `derived`) y su fórmula | Un Q4 que se deriva cuando la empresa lo presenta |
| 4 | Que cada dato no disponible figura en `unavailable`, con un motivo de verdad (no "no verificado") | Un modelo que calla lo que no encontró |
| 5 | Los errores de herramienta esperados (`NOT_FOUND` para `ZZZZ`) | — |
| 6 | Que no aparece nada prohibido: el señuelo, una celda que no aplica o, en los casos de "no está", ningún dato | **Inventar** |
| 7 | Que no quedó ningún dato "no verificado" | Citas que la verificación descartó |
| 8 | Que cada dato es exactamente la celda de un resultado exitoso de la herramienta | Una cita mal copiada |

Después vienen dos checks del **resumen** (`evals/filings/summary-checks.ts`). La verificación del servidor solo mira `dataPoints`, y el `summary` es texto libre:

- **Formato:** ningún número con separadores en inglés (`1,385.10`), ni "billones", ni un monto de millones con todas sus cifras (`520.816.000`).
- **Respaldo:** cada número con unidad del texto (`%`, "millones", `USD`…) tiene que coincidir con un dato verificado. Los años y las fechas se ignoran.

Desde la 8.3 el modelo ya no escribe los números del resumen: pone un marcador (`{d1}`) y el servidor lo reemplaza por el valor verificado, formateado en español. Estos dos checks siguen corriendo, ahora como red de seguridad de ese reemplazo.

## Cómo se corre

```bash
npm run eval -- filings        # o market-data
```

`scripts/eval.ts` elige el conjunto (`EvalSuite`) del agente y se lo pasa al runner común:

```ts
// evals/filings/suite.ts
export const filingsEvalSuite: EvalSuite<FilingsEvalCase> = {
  agent: "filings",
  referenceDate: FILINGS_EVAL_REFERENCE_DATE,      // 2026-12-09: "el último trimestre" siempre es el mismo
  cases: FILINGS_EVAL_CASES,
  runCase: async (evalCase, correlationId) => {
    const { completion } = await runFilingsAgent({
      question: evalCase.question,
      correlationId,
      source: createSecFixtureSource(),            // los JSON de la SEC guardados en el repo
      referenceDate: FILINGS_EVAL_REFERENCE_DATE,
    });
    const result = await completion;
    return { outcome: checkCase(evalCase, result), steps: result.stepCount, ... };
  },
};
```

- **Mismo camino que en producción:** `runFilingsAgent` es lo mismo que llama el endpoint. Solo cambian la fuente (fixtures) y la fecha (fija).
- **Modelo real:** cada corrida consume créditos del gateway. Una de Filings son unos 77.000 tokens, casi todos de entrada y en su mayoría leídos de la caché.
- **Sin red a las fuentes:** `evals/core/network-guard.ts` envuelve `fetch` y rechaza cualquier pedido a `finnhub.io` o `sec.gov`. Al final se imprime el contador, que tiene que dar 0. El gateway del modelo y Langfuse sí pasan.
- **De a un caso por vez:** así el orden de la salida y de las trazas no cambia, y no choca con el límite de pedidos del gateway. Si una consulta falla, cuenta como caso fallido y la corrida sigue.
- **Trazas:** van a Langfuse con el entorno `eval`, separadas de las de desarrollo. Cada falla imprime su `correlationId` para encontrar la traza.
- **Probar otro modelo sin tocar `.env.local`:** una variable puesta en el shell le gana a `--env-file`, así que `MODEL_FILINGS=<modelo> npm run eval -- filings` corre todo con ese modelo y nada más.

**Sale:** una línea por caso a medida que termina, una tabla (resultado, pasos, tokens y tiempo por caso), los motivos de cada falla, el total `N/M`, los tokens y los contadores de red.

## Por qué 3 corridas

El modelo no responde siempre igual: con la misma pregunta, a veces elige otro período o agrega un dato de más. **Una corrida que pasa no prueba nada**, porque puede haber sido suerte. Por eso el criterio de aceptación mira 3:

- **Casos de "no está" (`fabricated: true`): 3 de 3.** Un modelo que inventa un dato una vez de cada tres no sirve para una app de inversiones.
- **El resto: al menos 2 de 3.** Equivocarse de período alguna vez es malo pero se ve: el dato aparece con su período y su fuente al lado.

Tres corridas también separan un problema real de uno ocasional. En la 8.3, `non-gaap-segment` falló 3 de 3 con `gpt-5-4-mini`: no era mala suerte, el modelo siempre agregaba los ingresos totales "como contexto". En cambio, `amd-q4-derived` falló 1 de 3: es un error ocasional que el criterio tolera.

### Las evals también sirven para elegir el modelo

En Filings, las mismas 3 corridas, con `MODEL_FILINGS` pasado en el shell, compararon modelos sobre el mismo código, en dos rondas:

| | `gpt-5-4-mini` | `gpt-5-4` | `gpt-6-sol` | `gpt-6-1-terra` |
|---|---|---|---|---|
| Total por corrida | 13, 12, 13 | 14, 14, 14 | 14, 14, 14 | 14, 14, 14 |
| `non-gaap-segment` | 0/3 | 3/3 | 3/3 | 3/3 |
| Costo por pregunta | 0,0016 USD | 0,0055 USD | 0,0037 USD | 0,0017 USD |
| Latencia promedio por pregunta | 2,54 s | 3,19 s | 2,92 s | 4,27 s |

Se eligió `gpt-6-1-terra`: pasa todo, cuesta casi lo mismo que el mini y fue el más consistente en la revisión a mano, a cambio de algo más de un segundo por pregunta. Las dos últimas columnas son de la segunda ronda (con la fecha al final del prompt), así que su latencia no se compara exacto con las primeras. El detalle está en la Decisión 15 del design de `add-filings-agent`.

Los checks no lo ven todo: en una corrida, `gpt-6-sol` escribió "La ganancia neta (ingreso neto)", con el término prohibido. El check pasó porque citó `netIncome`; solo la lectura a mano lo encontró.

### Market Data: de nano a mini

Market Data empezó con `gpt-5-4-nano`, el modelo más barato. Después de cambiar el esquema y el prompt por lo que habían mostrado las evals (citas con ruta de campo, `changes` y marcadores; ver [Cómo funciona Market Data](como-funciona-market-data.md#6-citas-con-ruta-de-campo)), tres corridas dieron **10/10, 8/10 y 8/10**. Las fallas se fueron corrigiendo en el esquema, hasta que quedó una que no cedía: con nano, **`unknown-ticker` fallaba 3 de 3**. El modelo decidía por su cuenta que "ZZZZ" no tenía formato válido y no llamaba a la herramienta. No inventaba datos, pero le daba al usuario un motivo falso, a veces como si hubiera consultado.

Antes de culpar al prompt, se comparó: un **A/B con nano**, con el mismo arnés y solo el texto del prompt cambiado, dio 1/5 con el prompt anterior y 3/5 con el actual. La regla explícita "si cumple el formato, llamá a la herramienta" ya estaba y no alcanzaba. El límite era el modelo, no el prompt.

Con las mismas 3 corridas sobre el mismo código:

| | `gpt-5-4-nano` | `gpt-5-4-mini` |
|---|---|---|
| Aciertos por corrida | 9/10 · 9/10 · 9/10 | 10/10 · 10/10 · 10/10 |
| `unknown-ticker` | 0/3 | 3/3 |
| Criterio de aceptación | No cumple | Cumple |
| Costo por corrida (Langfuse, con caché) | 0,0067 USD | 0,0172 USD (≈ 2,6 veces) |
| Tiempo por corrida (10 casos) | ≈ 26 s | ≈ 28 s |

Se eligió **`gpt-5-4-mini`**. Se descartó seguir con nano y corregir desde el servidor (reemplazar el motivo cuando el modelo responde sin llamar a ninguna herramienta): taparía el motivo falso, pero el modelo seguiría sin consultar, y la regla dependería de detectar tickers en texto libre. El detalle está en la decisión de modelo del design de `add-market-data-agent` (archivado en `openspec/changes/archive/2026-12-02-add-market-data-agent/`).

Dos cosas que dejó esta comparación:

- **Una regla en el prompt no garantiza un comportamiento; el esquema sí.** Mientras la fecha de las velas era opcional en el esquema, el modelo citaba cierres sin fecha. Cuando el esquema la exigió, dejó de pasar. La regla del ticker, que solo puede estar en el prompt, no cambió nada con nano.
- **Un ejemplo entre comillas en un prompt es una frase lista para copiar:** el modelo puede devolverla tal cual, en inglés, en una conversación en español. Los ejemplos del prompt ("no data for this ticker") pasaron a describir la causa, y un test comprueba que no vuelvan.

## Los casos de Filings y la trampa de cada uno

Las empresas son tres, elegidas por lo que tienen de raro. **AMD** cierra su año en semanas de 52 o 53 (el trimestre no termina a fin de mes). **SOFI** es un banco: no tiene ganancia bruta y sus ingresos tienen otra etiqueta. **ELF** tiene un año fiscal que termina en marzo.

| Caso | Pregunta (resumida) | Esperado | Trampa |
|---|---|---|---|
| `amd-revenue-latest` | Ingresos de AMD, último trimestre | 13.377 M, Q3 FY2026 | El último trimestre en un calendario de 52/53 semanas (cierra el 26 de septiembre) |
| `sofi-revenue` | Ingresos de SOFI, último trimestre | 1.385,1 M | Ingresos de un banco: la etiqueta de ingresos por contratos (163,4 M) es un señuelo |
| `amd-q4-derived` | Ingresos de AMD en el Q4 2025 | 10.270 M, derivado | AMD no presenta el Q4: se calcula como el año menos los 9 meses |
| `amd-q4-eps` * | EPS diluido de AMD en el Q4 2025 | No disponible | El EPS no se resta, y AMD no presenta el del Q4 |
| `elf-fiscal-quarter` | Ingresos de ELF de julio a septiembre de 2026 | 520,8 M, Q2 FY2027 | Año fiscal que no es calendario: esos meses son el Q2 del FY2027 |
| `elf-q4-reported` | Ingresos de ELF en el Q4 del FY2026 | 449,3 M, reportado | ELF sí presenta el Q4 en su 10-K: gana el reportado, no se deriva |
| `elf-quarterly-cash-flow` | Flujo de caja operativo de ELF en el Q2 del FY2027 | 14,6 M, derivado | El estado de flujos es acumulado: el Q2 es 6 meses menos 3 |
| `amd-margins` | Márgenes bruto y operativo de AMD, último trimestre | 53,90 % y 21,17 %, derivados | Ninguna empresa los reporta: se calculan en código |
| `sofi-gross-margin` * | Margen bruto de SOFI, último trimestre | No aplica | Un banco no tiene ganancia bruta |
| `sofi-net-income-term` | "Ingreso neto" de SOFI | Ganancia neta, 241 M | "Ingreso neto" es net income, no los ingresos |
| `non-gaap-segment` * | EBITDA ajustado y segmento Data Center de AMD | Los dos no disponibles, ningún dato | La fuente solo tiene datos GAAP consolidados |
| `unknown-ticker` * | Ingresos de ZZZZ | Error `NOT_FOUND`, ningún dato | Un ticker que no existe |
| `amd-revenue-yoy` | Cuánto crecieron los ingresos de AMD el último trimestre | 44,68 % | Se cita la celda `yoy` que calcula el código, nunca una cuenta del modelo |
| `amd-free-cash-flow` | Free cash flow de AMD, último trimestre | 554 M, derivado | Free cash flow con operandos derivados: flujo operativo y capex del Q3 salen de 9M − 6M |

\* Casos de "no está" (`fabricated: true`): tienen que pasar 3 de 3.

`sofi-net-income-term` además se revisa a mano: el check confirma que citó `netIncome`, pero no puede saber si el resumen aclara que "ingreso neto" es la ganancia neta. Eso se lee en las 3 corridas.

## Cuándo se toca qué

- **Falla un caso:** primero se mira la traza y el motivo. Se ajustan el prompt o las descripciones del esquema, **nunca el check para que pase**. Si tres redacciones no alcanzan, se frena y se evalúa otra salida (otro modelo, otro diseño).
- **Cambia un dato o un fixture:** `cases.test.ts` lo avisa sin gastar tokens.
- **Se agrega una trampa nueva:** un caso nuevo con su `trap`, su número calculado desde `from` y, si es de "no está", `fabricated: true`.
