import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { installNetworkGuard, type NetworkGuard } from "@/evals/core/network-guard";

/*
 * Guard de red de las evals (tarea 2.7 de add-filings-agent): bloquea y
 * cuenta los requests a Finnhub y a la SEC, incluidos sus subdominios, y
 * deja pasar el resto. `fetch` se reemplaza por uno falso que nunca sale a
 * la red.
 */

describe("installNetworkGuard", () => {
  let realFetch: typeof globalThis.fetch;
  let passedThrough: string[];
  let guard: NetworkGuard;

  beforeEach(() => {
    realFetch = globalThis.fetch;
    passedThrough = [];
    globalThis.fetch = async (input) => {
      passedThrough.push(input instanceof Request ? input.url : String(input));
      return new Response("ok");
    };
    guard = installNetworkGuard();
  });

  afterEach(() => {
    guard.uninstall();
    globalThis.fetch = realFetch;
  });

  it("blocks and counts a request to data.sec.gov", async () => {
    await assert.rejects(fetch("https://data.sec.gov/api/xbrl/companyfacts/CIK0000002488.json"));
    assert.equal(guard.counts().get("sec.gov"), 1);
    assert.equal(guard.total(), 1);
    assert.deepEqual(passedThrough, []);
  });

  it("blocks www.sec.gov and finnhub.io, also as a Request object", async () => {
    await assert.rejects(fetch(new Request("https://www.sec.gov/files/company_tickers.json")));
    await assert.rejects(fetch("https://finnhub.io/api/v1/quote?symbol=AAPL"));
    assert.equal(guard.counts().get("sec.gov"), 1);
    assert.equal(guard.counts().get("finnhub.io"), 1);
    assert.equal(guard.total(), 2);
  });

  it("lets other hosts through, including look-alike names", async () => {
    await fetch("https://gateway.example.com/v1/chat");
    await fetch("https://notsec.gov.example.com/x");
    assert.equal(guard.total(), 0);
    assert.equal(passedThrough.length, 2);
  });
});
