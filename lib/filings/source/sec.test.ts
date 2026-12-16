import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspect } from "node:util";

import { tickerSchema } from "@/lib/tools/ticker";
import {
  createSecSource,
  SEC_TIMEOUTS_MS,
  type SecEndpoint,
  type FetchLike,
  type SecLogEvent,
} from "@/lib/filings/source/sec";
import type { RateLimiter } from "@/lib/filings/source/rate-limit";
import { lookupCompany } from "@/lib/filings/source/ticker-map";
import { cikSchema } from "@/lib/filings/source/types";

// Valor centinela: si aparece en un log o en un resultado, el test falla.
const USER_AGENT = "Sentinel Person sentinel.person@example.com";
const FIXED_NOW = new Date("2026-12-09T15:00:00.000Z");

const TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";
const AMD_FACTS_URL = "https://data.sec.gov/api/xbrl/companyfacts/CIK0000002488.json";

const TICKER_MAP_BODY = {
  "0": { cik_str: 2488, ticker: "AMD", title: "ADVANCED MICRO DEVICES INC" },
  "1": { cik_str: 1818874, ticker: "SOFI", title: "SoFi Technologies, Inc." },
};

type Call = { url: URL; init: RequestInit };

function fakeFetch(respond: (url: URL) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return respond(url);
  };
  return { fetch, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// Sin esperas: el limitador tiene sus propios tests en rate-limit.test.ts.
const noWait: RateLimiter = { acquire: async () => true };

function source(
  fetch: FetchLike,
  logs: SecLogEvent[] = [],
  timeouts?: Partial<Record<SecEndpoint, number>>,
) {
  return createSecSource({
    userAgent: USER_AGENT,
    fetch,
    now: () => FIXED_NOW,
    limiter: noWait,
    log: (event) => logs.push(event),
    timeouts,
  });
}

const AMD_CIK = cikSchema.parse(2488);

describe("createSecSource requests", () => {
  it("asks only for the fixed ticker map URL, with the User-Agent header", async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse(TICKER_MAP_BODY));
    const result = await source(fetch).tickerMap();

    assert.equal(calls.length, 1);
    const [{ url, init }] = calls;
    assert.equal(url.href, TICKERS_URL);
    const headers = new Headers(init.headers);
    assert.equal(headers.get("User-Agent"), USER_AGENT);
    assert.equal(headers.get("Accept-Encoding"), "gzip, deflate");
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.ok(init.signal instanceof AbortSignal);

    assert.ok(result.ok);
    assert.equal(result.provider, "sec");
    assert.equal(result.fetchedAt, FIXED_NOW.toISOString());
    assert.deepEqual(result.data.get(tickerSchema.parse("AMD")), {
      ticker: "AMD",
      cik: 2488,
      name: "ADVANCED MICRO DEVICES INC",
    });
  });

  it("asks for companyfacts with the CIK padded to 10 digits", async () => {
    const body = { cik: 2488, entityName: "ADVANCED MICRO DEVICES INC", facts: {} };
    const { fetch, calls } = fakeFetch(() => jsonResponse(body));
    const result = await source(fetch).companyFacts(AMD_CIK);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url.href, AMD_FACTS_URL);
    assert.equal(new Headers(calls[0].init.headers).get("User-Agent"), USER_AGENT);
    assert.equal(calls[0].init.redirect, "error");
    assert.deepEqual(result, {
      ok: true,
      data: body,
      provider: "sec",
      fetchedAt: FIXED_NOW.toISOString(),
    });
  });

  it("uses 10 seconds for the ticker map and 30 for companyfacts by default", () => {
    assert.deepEqual(SEC_TIMEOUTS_MS, { tickers: 10_000, companyfacts: 30_000 });
  });

  it("gives each endpoint its own timeout, for the request and for the rate limiter wait", async () => {
    const signalTimeouts: number[] = [];
    const waits: number[] = [];
    const logs: SecLogEvent[] = [];
    const { fetch } = fakeFetch((url) =>
      url.href === TICKERS_URL ? jsonResponse(TICKER_MAP_BODY) : jsonResponse({}, 503),
    );
    const sec = createSecSource({
      userAgent: USER_AGENT,
      fetch,
      now: () => FIXED_NOW,
      limiter: {
        acquire: async (maxWaitMs) => {
          waits.push(maxWaitMs);
          return true;
        },
      },
      timeoutSignal: (ms) => {
        signalTimeouts.push(ms);
        return AbortSignal.timeout(ms);
      },
      log: (event) => logs.push(event),
    });

    await sec.tickerMap();
    await sec.companyFacts(AMD_CIK);

    assert.deepEqual(signalTimeouts, [10_000, 30_000]);
    assert.deepEqual(waits, [10_000, 30_000]);
    assert.ok(!inspect(logs).includes(USER_AGENT));
    assert.ok(!inspect(logs).includes("data.sec.gov"));
  });
});

describe("lookupCompany with the SEC source", () => {
  it("returns NOT_FOUND for a ticker outside the map without asking for companyfacts", async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse(TICKER_MAP_BODY));
    const result = await lookupCompany(source(fetch), tickerSchema.parse("ZZZZ"));

    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.error.code, "NOT_FOUND");
    assert.deepEqual(
      calls.map((call) => call.url.href),
      [TICKERS_URL],
    );
  });

  it("returns the company with its CIK from the map", async () => {
    const { fetch } = fakeFetch(() => jsonResponse(TICKER_MAP_BODY));
    const result = await lookupCompany(source(fetch), tickerSchema.parse("SOFI"));
    assert.deepEqual(result, {
      ok: true,
      company: { ticker: "SOFI", cik: 1818874, name: "SoFi Technologies, Inc." },
    });
  });

  it("passes on a ticker map error", async () => {
    const { fetch } = fakeFetch(() => jsonResponse({}, 429));
    const result = await lookupCompany(source(fetch), tickerSchema.parse("AMD"));
    assert.equal(!result.ok && result.error.code, "RATE_LIMITED");
  });
});

describe("createSecSource error mapping", () => {
  const statusCases: [number, string][] = [
    [404, "NOT_FOUND"],
    [429, "RATE_LIMITED"],
    [401, "ACCESS_DENIED"],
    [403, "ACCESS_DENIED"],
    [500, "UPSTREAM_UNAVAILABLE"],
    [503, "UPSTREAM_UNAVAILABLE"],
  ];

  for (const [status, code] of statusCases) {
    it(`maps companyfacts HTTP ${status} to ${code} and logs only the status`, async () => {
      const logs: SecLogEvent[] = [];
      const { fetch } = fakeFetch(() => jsonResponse({ message: "SEC text" }, status));
      const result = await source(fetch, logs).companyFacts(AMD_CIK);

      assert.equal(result.ok, false);
      assert.equal(!result.ok && result.error.code, code);
      assert.ok(!inspect(result).includes("SEC text"));
      assert.deepEqual(logs, [{ endpoint: "companyfacts", status }]);
    });
  }

  it("maps a 404 of the ticker map to UPSTREAM_UNAVAILABLE, not NOT_FOUND", async () => {
    const { fetch } = fakeFetch(() => jsonResponse({}, 404));
    const result = await source(fetch).tickerMap();
    assert.equal(!result.ok && result.error.code, "UPSTREAM_UNAVAILABLE");
  });

  it("maps a timeout to UPSTREAM_UNAVAILABLE", async () => {
    const logs: SecLogEvent[] = [];
    // Un fetch que solo termina cuando la señal lo corta, como una SEC que no responde.
    const fetch: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    // El timer de `AbortSignal.timeout` no mantiene vivo el proceso: este sí,
    // mientras el test espera el corte.
    const keepAlive = setTimeout(() => undefined, 5_000);
    const result = await source(fetch, logs, { companyfacts: 20 }).companyFacts(AMD_CIK);
    clearTimeout(keepAlive);

    assert.equal(!result.ok && result.error.code, "UPSTREAM_UNAVAILABLE");
    assert.deepEqual(logs, [{ endpoint: "companyfacts", errorName: "TimeoutError" }]);
  });

  it("maps a network error or a rejected redirect to UPSTREAM_UNAVAILABLE", async () => {
    const logs: SecLogEvent[] = [];
    const fetch: FetchLike = async () => {
      throw new TypeError("fetch failed: redirect mode is set to error");
    };
    const result = await source(fetch, logs).companyFacts(AMD_CIK);
    assert.equal(!result.ok && result.error.code, "UPSTREAM_UNAVAILABLE");
    assert.deepEqual(logs, [{ endpoint: "companyfacts", errorName: "TypeError" }]);
  });

  it("maps an invalid JSON body to UPSTREAM_UNAVAILABLE", async () => {
    const logs: SecLogEvent[] = [];
    const { fetch } = fakeFetch(() => new Response("<html>not json</html>", { status: 200 }));
    const result = await source(fetch, logs).companyFacts(AMD_CIK);
    assert.equal(!result.ok && result.error.code, "UPSTREAM_UNAVAILABLE");
    assert.deepEqual(logs, [{ endpoint: "companyfacts", status: 200, errorName: "SyntaxError" }]);
  });

  it("maps a ticker map without the SEC shape to UPSTREAM_UNAVAILABLE", async () => {
    const logs: SecLogEvent[] = [];
    const { fetch } = fakeFetch(() => jsonResponse([1, 2, 3]));
    const result = await source(fetch, logs).tickerMap();
    assert.equal(!result.ok && result.error.code, "UPSTREAM_UNAVAILABLE");
    assert.deepEqual(logs, [{ endpoint: "tickers", errorName: "InvalidBody" }]);
  });
});

describe("SEC_USER_AGENT never leaves the request header", () => {
  it("is not in any log event or result, on success or failure", async () => {
    const logs: SecLogEvent[] = [];
    const responses = [
      () => jsonResponse(TICKER_MAP_BODY),
      () => jsonResponse({ facts: {} }),
      () => jsonResponse({}, 403),
      () => jsonResponse({}, 404),
      () => new Response("{", { status: 200 }),
    ];
    const outputs: unknown[] = [];
    for (const respond of responses) {
      const { fetch } = fakeFetch(respond);
      const sec = source(fetch, logs);
      outputs.push(await sec.tickerMap(), await sec.companyFacts(AMD_CIK));
    }
    const failing: FetchLike = async () => {
      throw new Error(`failed with ${USER_AGENT}`);
    };
    outputs.push(await source(failing, logs).companyFacts(AMD_CIK));

    assert.ok(logs.length > 0);
    const text = inspect({ logs, outputs }, { depth: null });
    assert.ok(!text.includes(USER_AGENT));
    assert.ok(!text.includes("sentinel.person"));
    // Tampoco las URLs: el log nombra el endpoint lógico.
    assert.ok(!inspect(logs, { depth: null }).includes("sec.gov"));
  });

  it("is not in the default log line", async (t) => {
    const lines: string[] = [];
    t.mock.method(console, "error", (...args: unknown[]) => {
      lines.push(args.map((arg) => inspect(arg, { depth: null })).join(" "));
    });
    const sec = createSecSource({
      userAgent: USER_AGENT,
      fetch: async () => jsonResponse({}, 403),
    });
    await sec.companyFacts(AMD_CIK);

    assert.equal(lines.length, 1);
    assert.match(lines[0], /\[filings\] sec request failed/);
    assert.ok(!lines[0].includes(USER_AGENT));
    assert.ok(!lines[0].includes("sec.gov"));
  });
});
