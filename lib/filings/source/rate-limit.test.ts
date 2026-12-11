import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createTokenBucket,
  getSecRateLimiter,
  SEC_BUCKET_CAPACITY,
  SEC_REQUESTS_PER_SECOND,
  type Sleep,
} from "@/lib/filings/source/rate-limit";
import { createSecSource, type FetchLike } from "@/lib/filings/source/sec";
import { cikSchema } from "@/lib/filings/source/types";

/*
 * Tiempo virtual: `sleep` no espera de verdad, registra un timer. `run`
 * avanza el reloj al timer más próximo, lo despierta y repite hasta que el
 * trabajo termina. Así una ráfaga de 2 s se prueba en milisegundos y los
 * tiempos son exactos.
 */
function virtualTime() {
  let current = 0;
  const timers: { at: number; wake: () => void }[] = [];
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

  const sleep: Sleep = (ms) =>
    new Promise<void>((resolve) => {
      timers.push({ at: current + ms, wake: resolve });
    });

  return {
    now: () => new Date(current),
    sleep,
    get ms() {
      return current;
    },
    advance(ms: number) {
      current += ms;
    },
    async run<T>(work: Promise<T>): Promise<T> {
      let done = false;
      const tracked = work.finally(() => {
        done = true;
      });
      await settle();
      while (!done) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift();
        assert.ok(next, "work is pending with no timer to wake it");
        current = next.at;
        next.wake();
        await settle();
      }
      return tracked;
    },
  };
}

function maxInAnySecond(times: readonly number[]): number {
  return Math.max(
    ...times.map((start) => times.filter((t) => t >= start && t < start + 1000).length),
  );
}

describe("createTokenBucket", () => {
  it("spaces a burst of 12 to one every 200 ms, never more than 5 in a second", async () => {
    const time = virtualTime();
    const bucket = createTokenBucket({
      ratePerSecond: 5,
      capacity: 1,
      now: time.now,
      sleep: time.sleep,
    });
    const starts: number[] = [];
    await time.run(
      Promise.all(
        Array.from({ length: 12 }, async () => {
          assert.equal(await bucket.acquire(10_000), true);
          starts.push(time.ms);
        }),
      ),
    );

    assert.deepEqual(starts, [0, 200, 400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200]);
    assert.equal(maxInAnySecond(starts), 5);
  });

  it("refuses without reserving when the wait would exceed the maximum", async () => {
    const time = virtualTime();
    const bucket = createTokenBucket({
      ratePerSecond: 5,
      capacity: 1,
      now: time.now,
      sleep: time.sleep,
    });
    const results = await time.run(
      Promise.all(Array.from({ length: 8 }, () => bucket.acquire(1_000))),
    );
    // Esperas de 0, 200, …, 1000 ms entran; 1200 ms no.
    assert.deepEqual(results, [true, true, true, true, true, true, false, false]);

    // Los rechazados no reservaron: a los 1200 ms el siguiente sale sin esperar.
    assert.equal(time.ms, 1000);
    time.advance(200);
    const before = time.ms;
    assert.equal(await time.run(bucket.acquire(0)), true);
    assert.equal(time.ms, before);
  });

  it("does not build a burst while idle: refills up to its capacity only", async () => {
    const time = virtualTime();
    const bucket = createTokenBucket({
      ratePerSecond: 5,
      capacity: 1,
      now: time.now,
      sleep: time.sleep,
    });
    await time.run(bucket.acquire(10_000));
    time.advance(10_000);

    const starts: number[] = [];
    await time.run(
      Promise.all(
        Array.from({ length: 3 }, async () => {
          await bucket.acquire(10_000);
          starts.push(time.ms);
        }),
      ),
    );
    assert.deepEqual(starts, [10_000, 10_200, 10_400]);
  });
});

describe("SEC rate limit", () => {
  it("is 5 requests per second with no burst, half the SEC limit", () => {
    assert.equal(SEC_REQUESTS_PER_SECOND, 5);
    assert.equal(SEC_BUCKET_CAPACITY, 1);
  });

  it("is a single limiter for the whole process", () => {
    assert.equal(getSecRateLimiter(), getSecRateLimiter());
  });

  it("spaces a burst of companyfacts requests for different companies", async () => {
    const time = virtualTime();
    const fetchTimes: number[] = [];
    const fetch: FetchLike = async () => {
      fetchTimes.push(time.ms);
      return new Response(JSON.stringify({ facts: {} }), { status: 200 });
    };
    const sec = createSecSource({
      userAgent: "Sentinel Person sentinel.person@example.com",
      fetch,
      now: time.now,
      limiter: createTokenBucket({
        ratePerSecond: SEC_REQUESTS_PER_SECOND,
        capacity: SEC_BUCKET_CAPACITY,
        now: time.now,
        sleep: time.sleep,
      }),
      log: () => undefined,
    });

    const results = await time.run(
      Promise.all(
        Array.from({ length: 12 }, (_, index) => sec.companyFacts(cikSchema.parse(1000 + index))),
      ),
    );

    assert.ok(results.every((result) => result.ok));
    assert.equal(fetchTimes.length, 12);
    assert.ok(maxInAnySecond(fetchTimes) <= 5, `too many in a second: ${fetchTimes.join(", ")}`);
    // `fetchedAt` es el momento real del pedido, después de esperar el turno.
    assert.deepEqual(
      results.map((result) => result.ok && Date.parse(result.fetchedAt)),
      fetchTimes,
    );
  });

  it("returns RATE_LIMITED without calling the SEC when the turn is beyond the timeout", async () => {
    let calls = 0;
    const logs: unknown[] = [];
    const sec = createSecSource({
      userAgent: "Sentinel Person sentinel.person@example.com",
      fetch: async () => {
        calls += 1;
        return new Response("{}", { status: 200 });
      },
      timeouts: { companyfacts: 1_000 },
      limiter: { acquire: async () => false },
      log: (event) => logs.push(event),
    });

    const result = await sec.companyFacts(cikSchema.parse(2488));
    assert.equal(!result.ok && result.error.code, "RATE_LIMITED");
    assert.equal(calls, 0);
    assert.deepEqual(logs, [{ endpoint: "companyfacts", errorName: "RateLimitWait" }]);
  });
});
