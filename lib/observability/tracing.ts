import "server-only";
import { LangfuseSpanProcessor, type MaskFunction } from "@langfuse/otel";
import { LangfuseVercelAiSdkIntegration } from "@langfuse/vercel-ai-sdk";
import {
  defaultResource,
  resourceFromAttributes,
  type Resource,
} from "@opentelemetry/resources";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { registerTelemetry } from "ai";

import {
  getLangfuseEnv,
  getSecretValues,
  type EnvProblem,
  type EnvSource,
} from "@/lib/env";
import { createAgentSpanNameProcessor } from "@/lib/observability/agent-span-names";

/*
 * Tracing con Langfuse para AI SDK 7 (Decisión 9 del design).
 *
 * Tres piezas, en este orden (más el procesador de nombres de
 * agent-span-names.ts, que corre antes que el de Langfuse):
 * 1. `LangfuseSpanProcessor`: recibe los spans terminados, aplica `mask` y los
 *    exporta en lote a Langfuse. Usa su filtro por defecto (spans de Langfuse,
 *    con atributos `gen_ai.*` o de instrumentadores LLM conocidos), así que los
 *    spans HTTP de Next.js no salen. No se pasa `shouldExportSpan` porque
 *    reemplazaría ese filtro en lugar de sumarse.
 * 2. `NodeTracerProvider` + `register()`: lo deja como proveedor global de
 *    `@opentelemetry/api` e instala el context manager de AsyncLocalStorage.
 *    Ese contexto es el que hace que los spans del AI SDK queden anidados bajo
 *    la observación raíz que abre `run.ts`.
 * 3. `registerTelemetry(new LangfuseVercelAiSdkIntegration())`: sin una
 *    integración registrada, AI SDK 7 no emite spans.
 *
 * Estado global y no de módulo: Next compila `instrumentation.ts` y el route
 * handler en bundles distintos, así que este archivo puede evaluarse dos
 * veces. `registerTelemetry` guarda en `globalThis` y hace `push` sin
 * deduplicar: una segunda llamada duplicaría cada span. Por eso el procesador
 * vive en `globalThis` (con una clave `Symbol.for`), `setupTracing()` es
 * idempotente y `forceFlush()` lo encuentra desde cualquier bundle.
 *
 * Una sola versión de OpenTelemetry (Risks del design): `sdk-trace-node` fija
 * con versión exacta `core` y `sdk-trace-base`, y `@langfuse/otel` los pide
 * como peer con rango. Con `sdk-trace-node` y `resources` en la misma patch
 * (2.12.1) que resuelve ese rango, npm deja una sola copia de cada paquete.
 * Al actualizar, mantenerlos alineados y verificar con `npm ls`.
 */

export const REDACTED = "[REDACTED]";

// Patrones que se enmascaran aunque el valor no esté entre las claves
// configuradas: un header de autorización y el formato de token de Neon.
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/g;
const NEON_TOKEN_PATTERN = /\bnt_live_[A-Za-z0-9_-]+/g;

// Un valor muy corto reemplazaría texto legítimo (por ejemplo, "AAPL"); las
// claves reales son mucho más largas.
const MIN_SECRET_LENGTH = 8;

function maskString(text: string, secrets: readonly string[]): string {
  let masked = text;
  for (const secret of secrets) {
    masked = masked.split(secret).join(REDACTED);
  }
  return masked
    .replace(BEARER_PATTERN, `Bearer ${REDACTED}`)
    .replace(NEON_TOKEN_PATTERN, REDACTED);
}

function maskValue(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") {
    return maskString(value, secrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskValue(item, secrets));
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, maskValue(item, secrets)]),
    );
  }
  return value;
}

/**
 * Máscara del `LangfuseSpanProcessor`. Langfuse la aplica al input, al output
 * y a cada valor de metadata de cada observación; puede recibir el JSON como
 * texto o el valor ya decodificado, así que recorre strings, arrays y objetos.
 *
 * Es una segunda barrera: el diseño ya evita que las claves lleguen a los
 * argumentos (la de Finnhub va en un header, el token del gateway lo maneja el
 * provider). La metadata de traza que se propaga con `propagateAttributes` no
 * pasa por acá (lo dice el tipo `MaskFunction`): ahí solo van valores propios.
 */
export function createMask(secretValues: readonly string[]): MaskFunction {
  const secrets = secretValues.filter(
    (value) => value.length >= MIN_SECRET_LENGTH,
  );
  return ({ data }: { data: unknown }) => maskValue(data, secrets);
}

// --- Resource ----------------------------------------------------------------

export const SERVICE_NAME = "research-desk";

/**
 * Atributos del proceso que acompañan a cada span. Sin esto, `service.name`
 * sale como `unknown_service:<ruta de node>`: `NodeTracerProvider` usa
 * `defaultResource()`, que no lee `OTEL_SERVICE_NAME`. Pasar `resource`
 * reemplaza al default en lugar de combinarse, así que se parte de
 * `defaultResource()` (atributos `telemetry.sdk.*`) y se le suma el nombre;
 * en `merge`, los atributos que entran pisan a los existentes.
 */
export function createTracingResource(): Resource {
  return defaultResource().merge(
    resourceFromAttributes({ "service.name": SERVICE_NAME }),
  );
}

// --- Estado global -----------------------------------------------------------

const TRACING_STATE = Symbol.for("research-desk.observability.tracing");

type TracingState = {
  spanProcessor: LangfuseSpanProcessor;
  mask: MaskFunction;
};

const globalStore = globalThis as typeof globalThis & {
  [TRACING_STATE]?: TracingState;
};

// --- Setup -------------------------------------------------------------------

export type SetupTracingOptions = {
  /** Pisa `LANGFUSE_TRACING_ENVIRONMENT` (las evals usan `eval`). */
  environment?: string;
  /** Fuente de variables; por defecto `process.env`. Para tests. */
  source?: EnvSource;
};

export type SetupTracingResult =
  | { enabled: true; spanProcessor: LangfuseSpanProcessor }
  | { enabled: false; problems: readonly EnvProblem[] };

/**
 * Configura el tracing una sola vez por proceso. Si faltan variables de
 * Langfuse no lanza ni registra nada: devuelve qué falta para que quien llama
 * avise. Sin integración registrada, el AI SDK no emite telemetría y las
 * llamadas de `@langfuse/tracing` de `run.ts` no hacen nada.
 */
export function setupTracing({
  environment,
  source = process.env,
}: SetupTracingOptions = {}): SetupTracingResult {
  const existing = globalStore[TRACING_STATE];
  if (existing) {
    return { enabled: true, spanProcessor: existing.spanProcessor };
  }

  const langfuse = getLangfuseEnv(source);
  if (!langfuse.configured) {
    return { enabled: false, problems: langfuse.problems };
  }

  const mask = createMask(getSecretValues(source));
  const spanProcessor = new LangfuseSpanProcessor({
    publicKey: langfuse.env.publicKey,
    secretKey: langfuse.env.secretKey,
    baseUrl: langfuse.env.baseUrl,
    environment:
      environment ??
      langfuse.env.environment ??
      (source.NODE_ENV === "production" ? "production" : "development"),
    mask,
  });

  // El de nombres va primero: renombra al iniciar el span, antes de que
  // Langfuse lo procese (ver agent-span-names.ts).
  const tracerProvider = new NodeTracerProvider({
    resource: createTracingResource(),
    spanProcessors: [createAgentSpanNameProcessor(), spanProcessor],
  });
  tracerProvider.register();

  registerTelemetry(new LangfuseVercelAiSdkIntegration());

  globalStore[TRACING_STATE] = { spanProcessor, mask };
  return { enabled: true, spanProcessor };
}

/**
 * Exporta los spans pendientes. Lo llama el route handler en `after()` (sin
 * demorar la respuesta) y las evals antes de salir. Sin tracing configurado no
 * hace nada. Nunca lanza: un Langfuse caído no puede romper una consulta.
 */
export async function forceFlush(): Promise<void> {
  const state = globalStore[TRACING_STATE];
  if (!state) {
    return;
  }
  try {
    await state.spanProcessor.forceFlush();
  } catch (error) {
    console.warn("[tracing] Langfuse flush failed", {
      error: describeExportError(error, state.mask),
    });
  }
}

/**
 * Nombre, mensaje y código HTTP del error de exportación, con la máscara
 * aplicada. Sin `data` (el error del exportador OTLP guarda ahí el cuerpo de
 * la respuesta) ni `cause` completo. Con un host inexistente, por ejemplo, el
 * mensaje dice que no resuelve; con claves inválidas, el status.
 */
export function describeExportError(
  error: unknown,
  mask: MaskFunction,
): { name: string; message?: string; code?: number; cause?: string } {
  if (!(error instanceof Error)) {
    return { name: "unknown" };
  }
  const code =
    "code" in error && typeof error.code === "number" ? error.code : undefined;
  const cause =
    error.cause instanceof Error
      ? String(mask({ data: `${error.cause.name}: ${error.cause.message}` }))
      : undefined;
  return {
    name: error.name,
    message: String(mask({ data: error.message })),
    code,
    cause,
  };
}

/** Solo para tests: apaga el procesador y olvida el estado global. */
export async function resetTracingForTests(): Promise<void> {
  const state = globalStore[TRACING_STATE];
  delete globalStore[TRACING_STATE];
  globalThis.AI_SDK_TELEMETRY_INTEGRATIONS = undefined;
  await state?.spanProcessor.shutdown();
}
