# 7. Evals

## Qué se hizo
- `evals/cases.ts`: 10 preguntas con respuesta conocida sobre los fixtures, con la fecha de referencia fija `EVAL_REFERENCE_DATE` (2025-01-31, la misma foto que los fixtures). Cada caso declara herramientas esperadas, números con tolerancia y de qué parte del fixture salen, datos no disponibles, errores esperados e `isPartial`.
- `evals/cases.test.ts`: recalcula cada número esperado desde el JSON crudo del fixture, sin pasar por las herramientas.
- `evals/checks.ts`: `checkCase()`, una función pura que da el veredicto y un motivo legible por falla. `evals/checks.test.ts` la prueba con respuestas armadas a mano.
- `scripts/eval.ts`: corre los casos con el modelo real y la fuente de fixtures, imprime la tabla, los motivos, `N/10`, los tokens y los requests a Finnhub, y sale con código 1 si algo falla. Con Langfuse configurado, las trazas van al entorno `eval`.
- Después de la primera corrida (7.5–7.7), cambios en el agente:
  - `output-schema.ts`: cada dato nombra su campo de origen (`field`, un enum con las rutas de cada herramienta, más `date` para las velas), y la respuesta del modelo suma `changes`, las variaciones sin número.
  - `verify-sources.ts`: verifica el campo exacto, trata el campo en `null` como no disponible, no duplica ítems de `unavailable`, calcula las variaciones y reemplaza los marcadores `{c1}` del resumen.
  - `prompt.ts`: no poner en `dataPoints` lo que no se obtuvo, no calcular variaciones, citar `field`/`date` y escribir los marcadores.
  - `run.ts` devuelve `toolResults` y le pasa la respuesta entera a `verifySources`.
- Después de las corridas de la 7.8 (7.9–7.10): el esquema exige `date` en los campos `candles.*`, el prompt es más corto y sin frases para copiar, la spec de `agent-evals` define el criterio de aceptación, y el modelo pasa a `gpt-5-4-mini` (decisión en el design).
- README: tests, evals, costo y `MARKET_DATA_SOURCE`; `.env.example` suma `MARKET_DATA_SOURCE=live`.

## Conceptos clave
- **Eval vs. test:** un test prueba código determinista y no gasta nada; una eval prueba el comportamiento del modelo, cuesta créditos y puede variar entre corridas. Por eso viven separados: `npm test` no llama al modelo, y `npm run eval` sí.
- **Check determinista:** el veredicto depende solo de la respuesta estructurada y de las llamadas, no de otro modelo ni del texto libre. La misma respuesta da siempre el mismo veredicto, aunque el modelo no sea determinista.
- **Ground truth desde el fixture:** el valor esperado se recalcula desde el dato crudo. Si alguien regenera los fixtures o copia mal un número, falla un test gratis y no una eval que le echaría la culpa al modelo.
- **Cita con ruta de campo:** que un dato diga de qué llamada salió no alcanza; tiene que decir de qué campo. Recién así el servidor puede comprobar el valor sin adivinar, y distinguir "el modelo inventó" de "el dato vino en `null`".
- **Que el modelo no haga cuentas:** el modelo elige qué calcular (qué cierres) y el servidor calcula. El texto libre también es salida del modelo: por eso el número va con un marcador que reemplaza el servidor.

## Decisiones
- **`toolsCalled` como `{ tools, ticker }`, con herramientas alternativas.** El caso "ayer" acepta `getQuote` o `getHistoricalPrices`: con la fecha 2025-01-31, el cierre anterior de la cotización y la vela del 2025-01-30 valen lo mismo, y las dos son respuestas correctas.
- **El ticker cuenta en `toolsCalled`.** Si no, `getKeyMetrics(MSFT)` cumpliría lo esperado para AAPL.
- **El rango invertido se espera corregido:** el agente pide el rango en orden y devuelve los tres cierres.
- **Campo exacto en lugar de "el valor en algún lugar del resultado"** (decisión del usuario). Mi primera propuesta buscaba el valor en todo el resultado; una coincidencia real (−13.27 % era la variación entre otros dos cierres) mostró que eso no alcanza.
- **`field` como enum y `date` aparte.** El enum limita las rutas en el propio JSON Schema que ve el modelo, sin patrones (no todos los modelos del gateway los respetan). Las velas necesitan la fecha, que no cabe en un enum.
- **`value` no es nullable.** `dataPoints` ya permite omitir un dato; un `null` le habría dado al modelo un lugar para el dato faltante. El esquema y el prompt dicen que se omita.
- **El resultado calculado entra como un dato verificado más** (`computed.percentChange`), así el stream y la UI no cambian.
- **Casos de a uno, guarda de `fetch` contra `finnhub.io` y `correlationId` en cada falla**, para que el orden sea estable, la ausencia de red sea comprobada y cada falla lleve a su traza.

## Problemas
- **Primera corrida: 8/10, repetida igual con `FINNHUB_API_KEY` vacía.** Las trazas mostraron dos fallas del agente: un error aritmético del modelo (−13.27 % en lugar de −13.19 %) y un valor de relleno (−1 o 0) para una métrica en `null`, citando la llamada real, que `verify-sources` dejaba pasar.
- **El marcador duplicó el `%`.** El modelo escribió `{c1}%` y el servidor agrega `%`: quedaba `-13.19%%`. El reemplazo ahora absorbe un `$` antes o un `%` después, y el prompt pide el marcador solo.
- **Tres corridas después de los cambios: 10/10, 8/10, 8/10. No es estable.** Las dos fallas originales pasaron las tres veces, pero aparecieron otras, que vi en sus trazas:
  - El modelo citó cierres con `candles.close` y `date: null`; el servidor los rechazó, que es lo correcto, pero la respuesta perdió los cierres.
  - Dos veces no llamó a ninguna herramienta para "ZZZZ" y dijo que el formato era inválido, aunque no lo es.
  - Una vez reportó `price` (el cierre de hoy) como cierre de ayer. La cita era real, así que solo lo detectó el número esperado de la eval.
  - El prompt creció (rutas, `changes`, marcadores) y el costo pasó de unos 42 000 a unos 53 000 tokens de entrada por corrida.
- **El grounding de valores calculados en las evals puede aceptar un número por casualidad.** Queda como red independiente y más laxa; la verificación fuerte ahora es la del servidor.

| Corrida | Antes (×2) | 7.8 – 1 | 7.8 – 2 | 7.8 – 3 | 7.9 – 1 | 7.9 – 2 | 7.9 – 3 |
|---|---|---|---|---|---|---|---|
| Total | 8/10 | 10/10 | 8/10 | 8/10 | 9/10 | 9/10 | 9/10 |
| Fallas | range-change, missing-metric | — | range-change (`date` null), unknown-ticker | yesterday-close, unknown-ticker | unknown-ticker | unknown-ticker | unknown-ticker |

- **Tercera ronda (7.9): el esquema exige la fecha de las velas** con una unión (`anyOf`), porque el modo estricto no admite reglas condicionales; tres reglas nuevas en el prompt; y un prompt 36 % más corto, al mover al esquema lo que describe campos. Los cierres sin fecha y "ayer" con `price` desaparecieron, pero `unknown-ticker` falló las tres veces: el modelo decide que "ZZZZ" no tiene formato válido y no consulta, aunque el prompt ahora se lo prohíbe. No inventa datos, pero el motivo que ve el usuario es falso. Con el criterio de aceptación (datos inventados 3 de 3), el cambio no se acepta todavía.
- **Antes de culpar a un cambio, compararlo.** Un A/B de `unknown-ticker` con nano (mismo arnés, solo cambia el texto) dio 1/5 con el prompt anterior y 3/5 con el actual: el recorte no era la causa. Con `gpt-5-4-mini` las evals dieron 10/10 tres veces, a unas 2.6 veces el costo. El límite estaba en el modelo, no en el prompt.
- **Decisión (7.10): se adopta `gpt-5-4-mini`.** Cumple el criterio (10/10 tres veces, y otras tres después de pasar a formato neutral los ejemplos del prompt). No se agregó protección en el servidor: ante un cambio de modelo, el control previo son las evals. Un ejemplo entre comillas en un prompt es una frase lista para copiar: nano devolvió tal cual "No data for this ticker." en una conversación en español. Describir la causa en lugar de citar una frase lo evita.
- **Confirmación en la verificación integral (8.1, 2026-12-02):** una cuarta corrida con mini dio 10/10, con unos 48 000 tokens de entrada (menos que los 53 000 de antes del recorte del prompt) y 0 requests a Finnhub.
- **Una regla en el prompt no garantiza un comportamiento.** El esquema estricto sí: la fecha de las velas dejó de fallar en cuanto la exigió el esquema, y la regla del ticker, que solo está en el prompt, no cambió nada.

## Para recordar
- Una sola corrida verde no prueba nada con un modelo no determinista: hay que correr varias veces y mirar qué casos fallan, no solo el total.
- La verificación del servidor garantiza que un dato salga de donde dice; que sea el dato correcto para la pregunta lo sigue cubriendo la eval.
