# Proposal: add-filings-agent

## Why

Research Desk hoy solo responde sobre precios y métricas TTM de Finnhub. Falta el segundo pilar del análisis: los estados contables (ingresos, ganancias, márgenes, flujo de caja, EPS, acciones) por trimestre y por año, tomados de la fuente primaria, que es la SEC. La exploración de `companyfacts` (`docs/learnings/add-filings-agent/0-exploracion-xbrl.md`) mostró que estos datos tienen trampas que no dan error: etiquetas distintas según la empresa (SOFI), un Q4 que no se reporta, EPS que no se puede restar, años fiscales que no son calendario (ELF). Por eso el agente necesita normalización en código y la misma verificación de fuentes que Market Data.

Es también el momento de separar la maquinaria común de los agentes. Market Data resolvió problemas que Filings va a volver a tener: el loop con límites, la cita del `toolCallId`, la verificación, el tracing, el streaming y las evals. Copiarlos dejaría dos implementaciones que se separan con el tiempo, justo antes del cambio del router, que va a sumar más agentes.

## What Changes

- **Harness compartido de agentes** (`lib/agents/core/`): se extrae de Market Data lo que no depende del dominio. Eso incluye el loop con límite de pasos y de tokens, el aviso del último paso, el wrapper que hace citable el `toolCallId`, la ejecución con trace raíz, la base de la verificación de fuentes, el stream de UI con redacción de errores, el armado del endpoint (correlación, errores genéricos, flush del tracing) y el runner de evals. Cada agente aporta solo su prompt, sus herramientas, su esquema de salida, su verificación y sus casos de eval.
- **Migración de Market Data al harness**, como refactor sin cambio de comportamiento. La prueba es que sus evals den el mismo resultado antes y después (3/3 en los casos de datos inventados, ≥2/3 en el resto).
- **Datos de filings** (`lib/filings/`):
  - Un cliente de la SEC con las mismas reglas que el de Finnhub: host fijo, `SEC_USER_AGENT` obligatorio, timeout, errores como valores, límite de pedidos y caché.
  - Una normalización en código de `companyfacts`: mapa de métricas → etiquetas con respaldos según el tipo de empresa (estándar y banco, extensible), deduplicación por período, derivación de Q4 y de trimestres de flujo de caja, calendario fiscal por empresa y procedencia de cada dato.
  - Crecimiento interanual y trimestral de las métricas de monto, calculado en código como los `changes` de Market Data y con la procedencia de los dos valores. Es la pregunta más común que se le va a hacer al agente. Si falta un valor o el anterior es cero o negativo, queda como no calculable, nunca como cero.
  - Fuente de fixtures para evals.
- **Agente de Filings** (`lib/agents/filings/`): prompt, herramientas, esquema de salida y verificación de fuentes sobre el harness. Tiene tres estados por dato (valor, no disponible, no aplica), solo usa datos GAAP de la SEC y usa terminología en español sin ambigüedad.
- **Exposición del agente** sin router: endpoint propio y script de prueba, sin UI (Decisión 14 del design).
- **Modelo por variable de entorno:** `MODEL_FILINGS`.
- **Evals de Filings** con fixtures recortados de AMD, SOFI y ELF y casos para cada trampa de la exploración. `npm run eval` pasa a correr por agente.
- **Dependencias:** actualizar `cross-spawn` (dependencia transitiva, issue #1) a una versión sin los avisos críticos de `npm audit`, siguiendo las reglas de AGENTS.md.

Fuera de alcance:
- El router, el registro de agentes y la UI con varios agentes (cambio siguiente).
- RAG sobre el texto de los filings.
- Métricas ajustadas (no-GAAP) y datos por segmento.
- Variaciones distintas del crecimiento interanual y trimestral (tasas compuestas, varios años, crecimiento de EPS, acciones o márgenes).
- La UI del agente de Filings.

## Capabilities

### New Capabilities
- `agent-harness`: la maquinaria común que comparte cualquier agente. Cubre el loop acotado, el aviso del último paso, la cita verificable del `toolCallId`, la respuesta parcial, el trace por consulta, el stream de UI sin texto crudo ni errores del SDK, el endpoint con errores genéricos y el contrato de lo que aporta cada agente.
- `filings-data`: la obtención y normalización de los datos XBRL de la SEC. Cubre el cliente de la SEC, la caché, el mapa de métricas por tipo de empresa, los períodos y la deduplicación, las derivaciones permitidas y prohibidas, el crecimiento, el calendario fiscal, la procedencia y las herramientas que exponen métricas normalizadas.
- `filings-agent`: el agente que responde preguntas sobre estados contables con datos citados y verificados. Cubre los tres estados por dato, solo GAAP, la terminología, el modelo configurable y su endpoint.

### Modified Capabilities
- `agent-evals`: deja de ser un conjunto único de 10 preguntas de Market Data. Cada agente tiene su conjunto de casos y sus fixtures, `npm run eval` corre por agente, ninguna corrida hace requests a Finnhub ni a la SEC, y el criterio de aceptación se aplica por agente, incluida la migración de Market Data.
- `agent-observability`: la regla de no exponer secretos se extiende al `SEC_USER_AGENT`, que contiene un email de contacto.

## Impact

- **Código nuevo:** `lib/agents/core/`, `lib/agents/filings/`, `lib/filings/`, `app/api/agents/filings/route.ts`, `scripts/try-filings-agent.ts`, `evals/filings/` y `evals/fixtures/sec/`.
- **Código migrado:** `lib/agents/market-data/*`, `app/api/agents/market-data/route.ts`, `scripts/eval.ts` y `evals/*`. Se mueve código sin cambiar comportamiento. Lo genérico de `lib/market-data/` (códigos de error de herramienta, ticker, reloj) pasa a un módulo compartido.
- **Configuración:** `MODEL_FILINGS` y `SEC_USER_AGENT` (ya en `.env.example`), y `FILINGS_SOURCE` (live/fixtures), análoga a `MARKET_DATA_SOURCE`. Las tres se validan en `lib/env.ts`.
- **Sistemas externos:** solo `www.sec.gov` (mapa ticker → CIK) y `data.sec.gov` (companyfacts). Todos los datos son públicos y no se manda nada a ningún otro servicio.
- **Dependencias:** ninguna nueva. Solo se actualiza `cross-spawn` dentro del lockfile. La caché va en memoria, así que no hace falta un driver de Postgres. El aviso bajo de `minimatch` queda fuera del cambio.
- **Evals:** se suman créditos del gateway por los casos de Filings, y Market Data necesita 3 corridas para validar la migración.
