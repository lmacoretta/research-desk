# 8. Verificación integral

## Qué se hizo
- Corrí todo el control de calidad junto: `npx tsc --noEmit`, `npm run lint`, `npm test` (243 + 18 tests), `npm run build` y `npm run eval` (10/10 con `gpt-5-4-mini`, 0 requests a Finnhub). Todo pasó.
- Hice un recorrido en vivo contra Finnhub: levanté `next start` con `MARKET_DATA_SOURCE=live` y le mandé al endpoint tres preguntas (precio de AAPL, P/E y margen neto de MSFT, cierres de NVDA de la última semana) con un script de Node que resume el stream.
- Revisé `cross-spawn` y, por decisión del usuario, no lo actualicé: el riesgo aceptado sigue y pasa al próximo change, con un issue como recordatorio. Quedó anotado en la tarea 8.3 y en el design.

## Conceptos clave
- **Verificación integral:** cada sección ya tenía sus verificaciones, pero correr todo junto al final detecta lo que se rompe entre secciones (un tipo que cambió, un test que dependía de otro orden, el build de producción).
- **Fixtures vs. en vivo:** las evals usan fixtures para ser reproducibles y gratis en Finnhub; el recorrido en vivo es lo único que prueba el proveedor real, con su plan, sus límites y sus datos de hoy.
- **Riesgo aceptado:** una vulnerabilidad conocida que se decide no corregir todavía, con el motivo, la fecha y cuándo se revisa por escrito, en lugar de olvidarla.

## Decisiones
- **Recorrido en vivo por el endpoint, no por el script del agente.** `scripts/try-market-data-agent.ts` usa fixtures; pasar por `POST /api/agents/market-data` prueba también la validación, el stream de UI y el log del servidor.
- **`MARKET_DATA_SOURCE=live` en el entorno del proceso.** Next no pisa con `.env.local` una variable que ya está en el entorno, así que el modo queda fijado sin depender del archivo.
- **No actualizar `cross-spawn` ahora** (decisión del usuario). La 7.1.2 lleva tres días publicada y salió una 8.0.0 el mismo día: la regla de esperar una semana sin reportes no se cumple. Además, solo la ejecutan herramientas de desarrollo y el build de producción no la contiene.

## Problemas
- **Los históricos no funcionan en vivo.** Finnhub responde 403 a `/stock/candle` con el plan gratuito, y `getHistoricalPrices` devuelve `ACCESS_DENIED`. Ya estaba previsto como Open Question: el agente lo manejó bien (no inventó cierres, dejó el dato en `unavailable` con el motivo en español) y el log registró solo el endpoint y el status. La Open Question quedó respondida en el design; para tener históricos reales hay que cambiar de plan o de proveedor.

## Para recordar
- Que las evals pasen con fixtures no dice nada del plan del proveedor: hace falta al menos un recorrido en vivo antes de cerrar.
- Una decisión de no actualizar vale si queda escrita con fecha, motivo y un recordatorio con dueño (acá, el issue y el próximo change).
