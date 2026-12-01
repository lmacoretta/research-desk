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
