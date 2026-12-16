import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { toolError } from "@/lib/tools/errors";
import { tickerSchema } from "@/lib/tools/ticker";
import {
  cachedTickerMap,
  COMPANY_FACTS_TTL_MS,
  createFilingsCache,
  createTtlCache,
  MAX_CACHED_COMPANIES,
  TICKER_MAP_TTL_MS,
  type CacheableResult,
} from "@/lib/filings/source/cache";
import { createSecSource, type FetchLike } from "@/lib/filings/source/sec";
import { lookupCompany } from "@/lib/filings/source/ticker-map";
import { cikSchema, type SourceResult } from "@/lib/filings/source/types";

const HOUR_MS = 60 * 60 * 1000;
const START = Date.parse("2026-12-09T15:00:00.000Z");

function manualClock() {
  let current = START;
  return {
    now: () => new Date(current),
    advance(ms: number) {
      current += ms;
    },
  };
}

type Loaded = { ok: true; value: string } | { ok: false; error: ReturnType<typeof toolError> };

function counter(value: (call: number) => Loaded = () => ({ ok: true, value: "v" })) {
  let calls = 0;
  return {
    load: async (): Promise<Loaded> => {
      calls += 1;
      return value(calls);
    },
    get calls() {
      return calls;
    },
  };
}

/*
 * La SEC simulada: cuenta los pedidos de companyfacts y responde con un
 * cuerpo chico. El reloj del cliente es el de la caché, así `fetchedAt`
 * muestra cuándo se pidió.
 */
function secWithCounter(clock: ReturnType<typeof manualClock>) {
  const requested: string[] = [];
  const fetch: FetchLike = async (url) => {
    requested.push(url.pathname);
    await new Promise((resolve) => setImmediate(resolve));
    const body = url.hostname === "www.sec.gov"
      ? { "0": { cik_str: 2488, ticker: "AMD", title: "ADVANCED MICRO DEVICES INC" } }
      : { cik: 2488, facts: {} };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const sec = createSecSource({
    userAgent: "Sentinel Person sentinel.person@example.com",
    fetch,
    now: clock.now,
    limiter: { acquire: async () => true },
    log: () => undefined,
  });
  return { sec, requested };
}

const AMD_CIK = cikSchema.parse(2488);

describe("createTtlCache", () => {
  it("loads once and serves hits until the TTL ends, then loads again", async () => {
    const clock = manualClock();
    const cache = createTtlCache<Loaded>({ ttlMs: HOUR_MS, maxEntries: 10, now: clock.now });
    const loader = counter();

    await cache.get("AMD", loader.load);
    clock.advance(HOUR_MS - 1);
    await cache.get("AMD", loader.load);
    assert.equal(loader.calls, 1);

    clock.advance(1);
    await cache.get("AMD", loader.load);
    assert.equal(loader.calls, 2);
  });

  it("shares one load between simultaneous requests for the same key", async () => {
    const cache = createTtlCache<Loaded>({ ttlMs: HOUR_MS, maxEntries: 10 });
    const loader = counter();
    const [first, second] = await Promise.all([
      cache.get("AMD", loader.load),
      cache.get("AMD", loader.load),
    ]);
    assert.equal(loader.calls, 1);
    assert.equal(first, second);
  });

  it("evicts the least recently used entry beyond the maximum", async () => {
    const cache = createTtlCache<Loaded>({ ttlMs: HOUR_MS, maxEntries: 2 });
    const loads: Record<string, ReturnType<typeof counter>> = {
      A: counter(),
      B: counter(),
      C: counter(),
    };
    await cache.get("A", loads.A.load);
    await cache.get("B", loads.B.load);
    await cache.get("A", loads.A.load); // A pasa a ser la más reciente
    await cache.get("C", loads.C.load); // sale B
    assert.equal(cache.size, 2);

    await cache.get("A", loads.A.load);
    assert.equal(loads.A.calls, 1, "A stays cached");
    await cache.get("B", loads.B.load);
    assert.equal(loads.B.calls, 2, "B was evicted and loads again");
  });

  it("does not cache errors", async () => {
    const cache = createTtlCache<Loaded>({ ttlMs: HOUR_MS, maxEntries: 10 });
    const loader = counter((call) =>
      call === 1 ? { ok: false, error: toolError("RATE_LIMITED") } : { ok: true, value: "v" },
    );
    const first = await cache.get("AMD", loader.load);
    assert.equal(first.ok, false);
    const second = await cache.get("AMD", loader.load);
    assert.equal(second.ok, true);
    assert.equal(loader.calls, 2);
  });

  it("lets the next request load again after a load that throws", async () => {
    const cache = createTtlCache<CacheableResult>({ ttlMs: HOUR_MS, maxEntries: 10 });
    await assert.rejects(cache.get("AMD", async () => Promise.reject(new Error("bug"))));
    const result = await cache.get("AMD", async () => ({ ok: true }));
    assert.equal(result.ok, true);
  });
});

describe("filings cache with the SEC source", () => {
  it("uses 24 h for the ticker map, and 12 h and 50 companies for companyfacts", () => {
    assert.equal(TICKER_MAP_TTL_MS, 24 * HOUR_MS);
    assert.equal(COMPANY_FACTS_TTL_MS, 12 * HOUR_MS);
    assert.equal(MAX_CACHED_COMPANIES, 50);
  });

  it("makes one companyfacts request for two simultaneous queries about the same company", async () => {
    const clock = manualClock();
    const { sec, requested } = secWithCounter(clock);
    const cache = createFilingsCache<SourceResult<unknown>>({ now: clock.now });
    const load = () => sec.companyFacts(AMD_CIK);

    const [first, second] = await Promise.all([
      cache.companies.get(String(AMD_CIK), load),
      cache.companies.get(String(AMD_CIK), load),
    ]);
    assert.deepEqual(requested, ["/api/xbrl/companyfacts/CIK0000002488.json"]);
    assert.ok(first.ok && second.ok);
    assert.equal(first.fetchedAt, second.fetchedAt);
  });

  it("keeps the original fetchedAt on a hit and asks again once the TTL ends", async () => {
    const clock = manualClock();
    const { sec, requested } = secWithCounter(clock);
    const cache = createFilingsCache<SourceResult<unknown>>({ now: clock.now });
    const load = () => sec.companyFacts(AMD_CIK);

    const first = await cache.companies.get(String(AMD_CIK), load);
    clock.advance(3 * HOUR_MS);
    const hit = await cache.companies.get(String(AMD_CIK), load);
    assert.equal(requested.length, 1);
    assert.ok(first.ok && hit.ok);
    assert.equal(hit.fetchedAt, new Date(START).toISOString());

    clock.advance(COMPANY_FACTS_TTL_MS);
    const fresh = await cache.companies.get(String(AMD_CIK), load);
    assert.equal(requested.length, 2);
    assert.ok(fresh.ok);
    assert.equal(fresh.fetchedAt, new Date(START + 15 * HOUR_MS).toISOString());
  });

  it("reuses the ticker map across lookups for 24 h", async () => {
    const clock = manualClock();
    const { sec, requested } = secWithCounter(clock);
    const cache = createFilingsCache<SourceResult<unknown>>({ now: clock.now });
    const tickers = cachedTickerMap(sec, cache.tickerMap);

    await lookupCompany(tickers, tickerSchema.parse("AMD"));
    clock.advance(23 * HOUR_MS);
    const missing = await lookupCompany(tickers, tickerSchema.parse("ZZZZ"));
    assert.equal(!missing.ok && missing.error.code, "NOT_FOUND");
    assert.equal(requested.length, 1);

    clock.advance(HOUR_MS);
    await lookupCompany(tickers, tickerSchema.parse("AMD"));
    assert.equal(requested.length, 2);
  });
});
