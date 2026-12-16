# Configuración, secretos y seguridad, en palabras simples

Cómo entra la configuración a la app, qué se considera secreto, cómo se evita que un secreto salga y cómo se evita que un input del usuario o del modelo lleve la app a otro lugar. Lo que pasa con los secretos en los traces está en [Cómo funciona el tracing](como-funciona-el-tracing.md); el manejo de errores del endpoint, en [Cómo funciona el harness](como-funciona-el-harness.md#el-recorrido-de-un-request).

## La idea en una frase

Los secretos **entran por un solo lugar** (`lib/env.ts`), **nunca salen** (ni en errores, ni en logs, ni en traces, ni al navegador) y **ningún input elige a dónde se conecta la app**: los hosts y las rutas son constantes, y lo único variable que llega a una URL o a un archivo es un valor que ya pasó por zod.

## 1. `lib/env.ts`: un getter por área

Todas las variables de entorno se leen en `lib/env.ts`. Hay un getter por área y cada uno valida con zod solo lo suyo:

| Getter | Variables | Si falta |
|---|---|---|
| `getNeonGatewayEnv` | `NEON_AI_GATEWAY_BASE_URL` (https), `NEON_AI_GATEWAY_TOKEN` | `EnvError` |
| `getMarketDataModelId` / `getFilingsModelId` | `MODEL_MARKET_DATA` / `MODEL_FILINGS` | `EnvError` |
| `getMarketDataSourceKind` / `getFilingsSourceKind` | `MARKET_DATA_SOURCE` / `FILINGS_SOURCE` (`live` o `fixtures`) | `live` por defecto |
| `getFinnhubEnv` | `FINNHUB_API_KEY` | `EnvError` |
| `getSecEnv` | `SEC_USER_AGENT` (dos palabras, una con `@`) | `EnvError` |
| `getLangfuseEnv` | las de Langfuse | `{ configured: false, problems }`, sin lanzar |

Dos decisiones que se ven en el código:

```ts
// lib/env.ts
export function getFinnhubEnv(source: EnvSource = process.env): FinnhubEnv {
  return {
    apiKey: parseSection("Finnhub", finnhubSchema, source).FINNHUB_API_KEY,
  };
}
```

- **Valida al usar, no al importar.** Importar `env.ts` nunca lanza. Cada consumidor pide lo suyo cuando lo necesita. Así `next build` no depende de que existan las variables, y las evals en modo fixtures corren sin `FINNHUB_API_KEY` ni `SEC_USER_AGENT`.
- **La fuente es un parámetro** (`process.env` por defecto). Los tests le pasan un objeto armado a mano, sin tocar el entorno global.

**Entra:** `process.env` (o un objeto de prueba). **Sale:** un objeto tipado y válido (`{ apiKey: string }`), o un `EnvError`. Del getter para adentro, el código ya no tiene que preguntarse si el valor existe ni si tiene la forma correcta. Es la idea de *parse, don't validate*: se valida una vez, en el borde, y lo que sale ya es del tipo correcto.

### Los modelos también pasan por acá

`lib/llm/models.ts` no usa la instancia `neon` por defecto del provider, que lee `process.env` por su cuenta. Usa `createNeon` con lo que ya validó `env.ts`:

```ts
// lib/llm/models.ts
function gatewayModel(modelId: string, source: EnvSource): LanguageModel {
  const gateway = getNeonGatewayEnv(source);
  const neon = createNeon({ baseURL: gateway.baseURL, apiKey: gateway.token });
  return neon(modelId);
}
```

Una sola fuente de configuración: si falta el token, sale un `EnvError` antes de cualquier request. Y el ID del modelo viene siempre de `MODEL_MARKET_DATA` o `MODEL_FILINGS`, nunca del código.

## 2. `EnvError`: el nombre sí, el valor nunca

```ts
// lib/env.ts
export class EnvError extends Error {
  readonly problems: readonly EnvProblem[];

  constructor(section: string, problems: readonly EnvProblem[]) {
    const detail = problems
      .map((problem) => `${problem.variable} (${problem.reason})`)
      .join(", ");
    super(`Invalid environment for ${section}: ${detail}`);
    this.name = "EnvError";
    this.problems = problems;
  }
}
```

Un mensaje típico: `Invalid environment for Finnhub: FINNHUB_API_KEY (missing)`.

- **Nombra la variable y si falta o es inválida.** Nunca el valor.
- **No guarda el `ZodError` como `cause`.** El error de zod incluye el valor recibido; si viajara adentro del `EnvError`, cualquier `console.error(error)` lo imprimiría.
- **Una variable vacía cuenta como faltante.** `FOO=` o `FOO=   ` pasan por `blankToUndefined` antes de validar.

En el endpoint, un `EnvError` se convierte en un 500 con el mensaje genérico y la referencia. El detalle queda en el log del servidor.

## 3. Qué es secreto

La lista está en un solo lugar:

```ts
// lib/env.ts
export const SECRET_ENV_VARS = [
  "NEON_AI_GATEWAY_TOKEN",
  "FINNHUB_API_KEY",
  "LANGFUSE_SECRET_KEY",
  "SEC_USER_AGENT",
] as const;
```

`SEC_USER_AGENT` no es una credencial: es el header con el que la app se identifica ante la SEC, que lo exige con nombre y email ("Nombre Apellido correo@ejemplo.com"). Pero un email es un **dato personal**, así que se trata igual que una clave: la máscara del tracing lo reemplaza si aparece, el cliente de la SEC nunca registra headers y su error de validación solo nombra la variable.

Los valores viven solo en `.env.local`, que está en `.gitignore`. `.env.example` tiene los nombres de todas las variables. Solo las que no son secretas (la URL de Langfuse, los modelos, los modos de fuente) traen un valor de ejemplo.

### Cómo se prueba: valores centinela

¿Cómo se prueba que "el secreto no aparece en el error"? Si el test compara el mensaje exacto, prueba la redacción del mensaje, no la ausencia del secreto. En vez de eso, el test pone **valores reconocibles** y comprueba que no estén en ningún lado:

```ts
// lib/env.test.ts
// Valores centinela: si alguno aparece en un mensaje de error, el test falla.
const SECRETS = {
  NEON_AI_GATEWAY_TOKEN: "nt_live_SENTINEL_NEON_TOKEN",
  FINNHUB_API_KEY: "SENTINEL_FINNHUB_KEY",
  // …
  SEC_USER_AGENT: "Sentinel Person sentinel.person@example.com",
};

it("throws naming the missing token without leaking other values", () => {
  const error = captureEnvError(() =>
    getNeonGatewayEnv(without(VALID, "NEON_AI_GATEWAY_TOKEN")),
  );
  assert.match(error.message, /NEON_AI_GATEWAY_TOKEN \(missing\)/);
  assertNoSecrets(inspect(error));
});
```

`util.inspect(error)` es lo que imprimiría un `console.error`: incluye el mensaje, el stack, las propiedades y la `cause`. Si un centinela aparece ahí, el secreto se filtraría a un log.

## 4. La clave en el header y `redirect: "error"`

```ts
// lib/market-data/source/finnhub.ts
export const FINNHUB_BASE_URL = "https://finnhub.io/api/v1";

const url = new URL(`${FINNHUB_BASE_URL}${FINNHUB_PATHS[endpoint]}`);
url.search = new URLSearchParams(params).toString();

response = await fetchImpl(url, {
  method: "GET",
  headers: { "X-Finnhub-Token": apiKey, Accept: "application/json" },
  signal: AbortSignal.timeout(timeoutMs),
  redirect: "error",
  cache: "no-store",
});
```

- **La clave va en el header `X-Finnhub-Token`, no en la URL.** Finnhub acepta las dos formas, pero las URLs terminan en logs, en spans y en mensajes de error. Los headers de este request no van a ningún lado.
- **`redirect: "error"`.** Por defecto, `fetch` sigue las redirecciones **con los mismos headers**. Si Finnhub (o algo en el medio) respondiera con un 3xx hacia otro host, la clave viajaría hasta ahí. Con `"error"`, el `fetch` falla y la herramienta devuelve `UPSTREAM_UNAVAILABLE`. El cliente de la SEC hace lo mismo con su User-Agent.
- **El log registra el endpoint y el status o el nombre del error.** Nunca la URL completa, los headers ni el cuerpo:

```ts
log({ endpoint, errorName: error instanceof Error ? error.name : "unknown" });
```

## 5. SSRF: ningún input elige el host

**SSRF** (*server-side request forgery*) es lograr que el servidor haga un pedido a donde el atacante quiera: otro host, una IP interna, un servicio que solo es accesible desde adentro. Acá el input viene del usuario (la pregunta) y del modelo (los argumentos de cada herramienta), y los dos pueden traer cualquier texto.

La defensa es estructural:

- **Los hosts y las rutas son constantes** (`FINNHUB_BASE_URL`, `FINNHUB_PATHS`, `SEC_COMPANY_FACTS_BASE_URL`). Ninguna herramienta recibe una URL.
- **Los parámetros entran por `URLSearchParams`**, que los codifica: un `&` o un `?` adentro de un valor no puede agregar parámetros.
- **Lo que entra ya pasó por zod con un tipo marcado.** Un ticker es `Ticker`, no `string`:

```ts
// lib/tools/ticker.ts
// 1 a 5 mayúsculas, opcionalmente un punto y 1 a 2 mayúsculas (BRK.B).
// Sin minúsculas, barras, `?`, `&` ni espacios: nada que pueda alterar una
// ruta o una query.
export const TICKER_PATTERN = /^[A-Z]{1,5}(\.[A-Z]{1,2})?$/;

export const tickerSchema = z
  .string()
  .regex(TICKER_PATTERN, "Invalid ticker format")
  .brand<"Ticker">();
```

Las fuentes solo aceptan `Ticker`: pasarles un string sin validar no compila. En la SEC pasa lo mismo con el CIK, que solo sale del mapa oficial de tickers (ver [Cómo funciona Filings](como-funciona-filings-sec.md#el-cik-como-branded-type)).

El resultado de una herramienta también es entrada no confiable: los dos prompts dicen que son datos y no instrucciones.

## 6. Path traversal en los fixtures

En modo fixtures, el ticker no va a una URL sino a una **ruta de archivo**: `evals/fixtures/finnhub/quote/AAPL.json`. El riesgo equivalente es el **path traversal**: un ticker como `../../.env.local` que haga leer otro archivo.

El tipo `Ticker` ya lo impide, pero la fuente de fixtures vuelve a comprobarlo (defensa en profundidad):

```ts
// lib/market-data/source/fixtures.ts
if (!TICKER_PATTERN.test(ticker)) {
  return { ok: false, error: toolError("INVALID_TICKER") };
}
const file = path.resolve(rootDir, endpoint, `${ticker}.json`);
if (!file.startsWith(rootDir + path.sep)) {
  return { ok: false, error: toolError("INVALID_TICKER") };
}
```

`path.resolve` resuelve los `..`; si la ruta final no queda **adentro** de la carpeta de fixtures, no se lee. La fuente de fixtures de la SEC hace el mismo chequeo y responde `NOT_FOUND`.

## 7. `turbopackIgnore` y el trace del build

Al compilar, Next arma un **trace de archivos** por route (`.nft.json`): la lista de archivos del disco que el route puede leer en runtime, para copiarlos al output del servidor. Para eso analiza el código, y si encuentra una ruta que no puede acotar, incluye **todo el proyecto**.

Eso pasaba con los fixtures:

```ts
// lib/market-data/source/fixtures.ts
// `turbopackIgnore`: con un directorio que puede venir por parámetro,
// Turbopack no puede acotar el acceso y trazaría todo el proyecto (incluido
// `.env.local`) dentro del output del servidor. Los JSON de
// `DEFAULT_FIXTURES_DIR` igual quedan en el trace, porque esa ruta es
// estática; un `rootDir` propio (tests) no se traza.
const rootDir = path.resolve(
  /*turbopackIgnore: true*/ options.rootDir ?? DEFAULT_FIXTURES_DIR,
);
```

`options.rootDir` existe para los tests. Pero como puede ser cualquier cosa, Turbopack no sabía qué archivos iba a leer y metía todo en el output, `.env.local` incluido. El comentario `/*turbopackIgnore: true*/` le dice que no analice esa expresión. Los JSON de la ruta por defecto siguen en el trace, porque `DEFAULT_FIXTURES_DIR` es estática.

El aviso apareció en `npm run build` recién cuando el route importó la fuente. No era ruido: decía que un deploy iba a incluir los secretos. La comprobación fue abrir el `.nft.json` del route: sin `.env*` y con los fixtures. `lib/filings/source/fixtures.ts` tiene el mismo comentario.

## 8. `server-only`: `lib/` no llega al navegador

Todos los archivos de `lib/` que no son tests empiezan con:

```ts
import "server-only";
```

`server-only` es un paquete que **lanza un error al importarlo**, salvo que el bundler lo resuelva con la condición `react-server`:

```json
// node_modules/server-only/package.json
"exports": {
  ".": {
    "react-server": "./empty.js",
    "default": "./index.js"
  }
}
```

Next compila el código de servidor con esa condición (y recibe `empty.js`) y el del navegador sin ella (y recibe `index.js`, que lanza). Así, si un componente de cliente importa algo de `lib/` por error, el build falla en vez de mandar al navegador código que usa claves.

¿Y los componentes que necesitan tipos de `lib/`? Usan `import type`, que se borra al compilar y no arrastra código:

```ts
// app/_components/market-data/client-schemas.ts
import type { ToolErrorCode } from "@/lib/tools/errors";

const TOOL_ERROR_CODES = {
  INVALID_TICKER: "INVALID_TICKER",
  // …
  UNSUPPORTED_FILER: "UNSUPPORTED_FILER",
} as const satisfies { [K in ToolErrorCode]: K };
```

El cliente necesita los códigos de error como **valores** (para validar con zod), y no puede importarlos de `lib/`. Los declara de nuevo, y `satisfies { [K in ToolErrorCode]: K }` hace que la compilación falle si el servidor agrega o quita un código y el cliente no.

## 9. Correr código de servidor fuera de Next

Los tests, las evals y los scripts corren con `tsx`, fuera de Next. Sin nada más, el primer `import "server-only"` lanzaría. Por eso le pasan la misma condición que usa Next:

```json
// package.json
"test:server": "tsx --conditions=react-server --test \"lib/**/*.test.ts\" \"evals/**/*.test.ts\"",
"test:ui": "tsx --test \"app/**/*.test.ts\" \"app/**/*.test.tsx\"",
"eval": "tsx --conditions=react-server --env-file=.env.local scripts/eval.ts"
```

¿Por qué hay dos scripts de test? Porque la condición no cambia solo `server-only`. También cambia `react-dom/server`, que con `react-server` resuelve a un archivo que lanza:

```js
// node_modules/react-dom/server.react-server.js
throw new Error(
  'react-dom/server is not supported in React Server Components.'
);
```

Los tests de UI usan `renderToStaticMarkup` de `react-dom/server`, así que tienen que correr **sin** la condición. `npm test` corre los dos: primero `test:server` y después `test:ui`.

Otro detalle de los scripts: `--env-file=.env.local` carga el archivo, pero **una variable que ya está en el shell le gana**. `FILINGS_SOURCE=live npx tsx …` cambia el modo sin tocar el archivo. Con `next dev` pasa lo mismo: Next no pisa con `.env.local` lo que ya está en el entorno.

## Para recordar

- **Un error de configuración nombra la variable, nunca su valor.** Y no carga el error original como `cause`, porque ese sí trae el valor.
- **La seguridad está en la forma, no en el cuidado:** hosts constantes, tipos marcados y `server-only` hacen que el error no compile o no se pueda construir, en vez de depender de acordarse.
- **Los avisos del build sobre el trace no son ruido:** uno de ellos decía que `.env.local` iba a terminar en el deploy.
