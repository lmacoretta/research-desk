This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Fuente de market data

`MARKET_DATA_SOURCE` (en `.env.local`) elige de dónde sacan los datos las herramientas:

| Valor | Fuente |
|---|---|
| `live` (por defecto) | Finnhub en vivo; requiere `FINNHUB_API_KEY` |
| `fixtures` | los JSON de `evals/fixtures/finnhub/` (AAPL, MSFT y NVDA, foto sintética del 2025-01-31), sin red y sin `FINNHUB_API_KEY` |

Con `fixtures`, el agente igual usa el modelo real del gateway, pero la fecha de hoy sigue siendo la real: preguntas como "¿cómo cerró ayer?" no van a tener datos. Las evals no dependen de esta variable: inyectan la fuente de fixtures y una fecha fija.

## Tests

```bash
npm test
```

Corre los tests unitarios con `node:test` y `tsx`, sin red ni créditos (el modelo se simula con `ai/test`): primero `test:server` (`lib/` y `evals/`) y después `test:ui` (`app/`). Se pueden correr por separado con `npm run test:server` y `npm run test:ui`.

## Evals

```bash
npm run eval
```

Corre las 10 preguntas de `evals/cases.ts` contra el agente con el **modelo real** de `MODEL_MARKET_DATA` y la fuente de fixtures, con la fecha de referencia fija 2025-01-31. No hace requests a Finnhub: el script rechaza y cuenta cualquier request a `finnhub.io`, y funciona con `FINNHUB_API_KEY` vacía. Necesita las variables del gateway y `MODEL_MARKET_DATA` en `.env.local`.

- **Qué chequea:** con checks deterministas, sin otro modelo y sin mirar el texto del resumen: las herramientas llamadas, los números esperados (con tolerancia y fuente `fixture`), los datos no disponibles, los errores esperados, `isPartial`, que ningún dato quede "no verificado" y que cada número esté en el resultado que cita.
- **Reporte:** una tabla por caso (pasos, tokens, tiempo), el motivo de cada falla con su `correlationId`, el total `N/10`, los tokens y los requests a Finnhub. Sale con código 1 si algún caso falla.
- **Costo:** cada corrida usa unos 46 000–48 000 tokens de entrada y 2 000 de salida (dos pasos por caso). Según Langfuse (con los tokens en caché), son unos USD 0.007 con `gpt-5-4-nano` y USD 0.017 con `gpt-5-4-mini`. Cambia con el modelo, el largo del prompt y las preguntas.
- **Variabilidad:** el modelo no es determinista; una corrida puede variar en algún caso. Los checks sí son deterministas: la misma respuesta da siempre el mismo veredicto.
- **Trazas:** si están las variables de Langfuse, cada caso deja un trace `answer-market-data-question` en el entorno `eval`, separado de los de desarrollo. Para revisar una falla, buscar el trace por el `correlationId` del reporte (está en la metadata).

## Tracing con Langfuse

El tracing es opcional. Se activa si `.env.local` tiene las tres variables de Langfuse; si falta alguna, el servidor arranca igual y avisa en el log con el nombre de la variable.

| Variable | Obligatoria | Para qué |
|---|---|---|
| `LANGFUSE_PUBLIC_KEY` | sí | clave pública del proyecto |
| `LANGFUSE_SECRET_KEY` | sí | clave secreta del proyecto |
| `LANGFUSE_BASE_URL` | sí | región o instancia (https) |
| `LANGFUSE_TRACING_ENVIRONMENT` | no | `development`, `production`, `eval`… Por defecto, `production` con `NODE_ENV=production` y `development` en otro caso |

Cada consulta genera un trace `answer-market-data-question` (input: la pregunta; output: la respuesta verificada; `correlationId` en metadata). Adentro: `invoke_agent market-data-agent` → un `step n` por paso, y en cada paso la `generation` `chat market-data-agent` (modelo, tokens y costo) y una observación `tool` por herramienta. El código está en `lib/observability/` e `instrumentation.ts`.

### Costo del modelo

Langfuse calcula el costo cruzando el modelo de cada `generation` con sus definiciones de modelo. El Neon AI Gateway informa el modelo como `system.ai.<id>` y ninguna definición administrada por Langfuse lo reconoce, así que se carga una propia por cada modelo de `MODEL_MARKET_DATA`, con los precios de `pricing` en `GET $NEON_AI_GATEWAY_BASE_URL/v1/models` (o de models.dev si vienen en `null`):

| Definición | `matchPattern` | Precios por token (USD) |
|---|---|---|
| `neon-gateway/gpt-5-4-nano` | `(?i)^(system\.ai\.)?gpt-5-4-nano$` | `input` 0.0000002 · `output` 0.00000125 · `input_cached_tokens` 0.00000002 |
| `neon-gateway/gpt-5-4-mini` | `(?i)^(system\.ai\.)?gpt-5-4-mini$` | `input` 0.00000075 · `output` 0.0000045 · `input_cached_tokens` 0.000000075 |

Las claves de precio tienen que coincidir con las de uso que llegan en la `generation` (`input`, `output`, `input_cached_tokens`). Se carga desde **Project Settings > Models** o con el CLI:

```bash
npx langfuse-cli api models create --body-file model.json
```

Al cambiar de modelo o si el gateway cambia los precios, crear la definición nueva. El costo se calcula al ingerir, así que no se recalcula sobre traces anteriores.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
