import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { isDefaultExportSpan } from "@langfuse/otel";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

import {
  createMask,
  createTracingResource,
  describeExportError,
  forceFlush,
  REDACTED,
  resetTracingForTests,
  setupTracing,
} from "@/lib/observability/tracing";

const FINNHUB_KEY = "SENTINEL_FINNHUB_KEY_123";
const NEON_TOKEN = "nt_live_SENTINEL_NEON_TOKEN";
const LANGFUSE_SECRET = "sk-lf-SENTINEL_SECRET";

const mask = createMask([FINNHUB_KEY, NEON_TOKEN, LANGFUSE_SECRET]);

describe("createMask", () => {
  it("redacts configured secret values inside strings", () => {
    assert.equal(
      mask({ data: `key=${FINNHUB_KEY}&secret=${LANGFUSE_SECRET}` }),
      `key=${REDACTED}&secret=${REDACTED}`,
    );
  });

  it("redacts inside JSON text, as Langfuse may pass input/output encoded", () => {
    const json = JSON.stringify({ headers: { "X-Finnhub-Token": FINNHUB_KEY } });
    const masked = mask({ data: json });
    assert.equal(typeof masked, "string");
    assert.ok(!String(masked).includes(FINNHUB_KEY));
    assert.deepEqual(JSON.parse(String(masked)), {
      headers: { "X-Finnhub-Token": REDACTED },
    });
  });

  it("walks nested objects and arrays and keeps non-string values", () => {
    const data = {
      ticker: "AAPL",
      price: 236.1,
      ok: true,
      missing: null,
      steps: [{ note: `token ${NEON_TOKEN}` }, 3],
    };
    assert.deepEqual(mask({ data }), {
      ticker: "AAPL",
      price: 236.1,
      ok: true,
      missing: null,
      steps: [{ note: `token ${REDACTED}` }, 3],
    });
  });

  it("redacts Bearer values even when the token is not configured", () => {
    assert.equal(
      mask({ data: "Authorization: Bearer abc.DEF-123_xyz=" }),
      `Authorization: Bearer ${REDACTED}`,
    );
  });

  it("redacts any nt_live_ token, configured or not", () => {
    assert.equal(
      mask({ data: "leaked nt_live_OTHER-token_99 here" }),
      `leaked ${REDACTED} here`,
    );
  });

  it("leaves data without secrets unchanged", () => {
    const data = { summary: "AAPL cerró en $236.10", tickers: ["AAPL", "MSFT"] };
    assert.deepEqual(mask({ data }), data);
  });

  it("ignores empty and very short configured values", () => {
    const lenient = createMask(["", "AAPL"]);
    assert.equal(lenient({ data: "AAPL" }), "AAPL");
  });
});

describe("isDefaultExportSpan (filtro por defecto de LangfuseSpanProcessor)", () => {
  // Spans reales de un proveedor local (sin registrar global ni exportar),
  // para no depender de la forma interna de ReadableSpan.
  function endedSpan(
    scope: string,
    name: string,
    attributes: Record<string, string | number>,
  ) {
    const ended: Parameters<typeof isDefaultExportSpan>[0][] = [];
    const provider = new NodeTracerProvider({
      spanProcessors: [
        {
          onStart: () => {},
          onEnd: (span) => {
            ended.push(span);
          },
          forceFlush: async () => {},
          shutdown: async () => {},
        },
      ],
    });
    provider.getTracer(scope).startSpan(name, { attributes }).end();
    const span = ended[0];
    assert.ok(span, "expected an ended span");
    return span;
  }

  it("rejects a Next.js HTTP span", () => {
    const span = endedSpan("next.js", "POST /api/agents/market-data", {
      "next.span_type": "BaseServer.handleRequest",
      "http.method": "POST",
      "http.target": "/api/agents/market-data",
      "http.status_code": 200,
    });
    assert.equal(isDefaultExportSpan(span), false);
  });

  it("rejects a generic HTTP client span", () => {
    const span = endedSpan("@opentelemetry/instrumentation-http", "GET", {
      "http.method": "GET",
      "http.url": "https://finnhub.io/api/v1/quote?symbol=AAPL",
    });
    assert.equal(isDefaultExportSpan(span), false);
  });

  it("accepts an AI SDK GenAI span (control)", () => {
    const span = endedSpan("ai", "chat gpt-5-4-nano", {
      "gen_ai.operation.name": "chat",
    });
    assert.equal(isDefaultExportSpan(span), true);
  });
});

describe("describeExportError", () => {
  it("keeps name, message and HTTP code, masks secrets and drops the response body", () => {
    const error = Object.assign(new Error(`Unauthorized for ${LANGFUSE_SECRET}`), {
      name: "OTLPExporterError",
      code: 401,
      data: `{"echo":"${FINNHUB_KEY}"}`,
    });
    const described = describeExportError(error, mask);
    assert.deepEqual(described, {
      name: "OTLPExporterError",
      message: `Unauthorized for ${REDACTED}`,
      code: 401,
      cause: undefined,
    });
    assert.ok(!JSON.stringify(described).includes(FINNHUB_KEY));
  });

  it("summarizes the cause of a network failure", () => {
    const error = new Error("fetch failed", {
      cause: new Error("getaddrinfo ENOTFOUND langfuse-does-not-exist.invalid"),
    });
    assert.equal(
      describeExportError(error, mask).cause,
      "Error: getaddrinfo ENOTFOUND langfuse-does-not-exist.invalid",
    );
  });
});

describe("createTracingResource", () => {
  it("names the service and keeps the default SDK attributes", () => {
    const { attributes } = createTracingResource();
    assert.equal(attributes["service.name"], "research-desk");
    assert.equal(attributes["telemetry.sdk.name"], "opentelemetry");
    assert.equal(attributes["telemetry.sdk.language"], "nodejs");
  });
});

describe("setupTracing", () => {
  after(resetTracingForTests);

  it("does not register anything when Langfuse variables are missing", async () => {
    await resetTracingForTests();
    const result = setupTracing({ source: {} });
    assert.equal(result.enabled, false);
    assert.equal(globalThis.AI_SDK_TELEMETRY_INTEGRATIONS, undefined);
    // Sin tracing, el flush es un no-op que no lanza.
    await forceFlush();
  });

  it("registers the AI SDK integration once, even if called twice", async () => {
    await resetTracingForTests();
    const source = {
      LANGFUSE_PUBLIC_KEY: "pk-lf-test",
      LANGFUSE_SECRET_KEY: LANGFUSE_SECRET,
      // Dominio reservado: nunca resuelve. No se crean spans, así que no hay export.
      LANGFUSE_BASE_URL: "https://langfuse.invalid",
    };
    const first = setupTracing({ source });
    const second = setupTracing({ source });
    assert.ok(first.enabled && second.enabled);
    assert.equal(first.spanProcessor, second.spanProcessor);
    assert.equal(globalThis.AI_SDK_TELEMETRY_INTEGRATIONS?.length, 1);
  });
});
