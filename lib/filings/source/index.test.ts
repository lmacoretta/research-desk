import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { inspect } from "node:util";

import { EnvError } from "@/lib/env";
import { getFilingsSource } from "@/lib/filings/source";

const SEC_USER_AGENT = "Sentinel Person sentinel.person@example.com";

describe("getFilingsSource", () => {
  const realFetch = globalThis.fetch;
  let fetchCalls = 0;

  before(() => {
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error("no requests while choosing the source");
    };
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  it("uses the SEC when FILINGS_SOURCE is live or unset", () => {
    assert.equal(getFilingsSource({ FILINGS_SOURCE: "live", SEC_USER_AGENT }).provider, "sec");
    assert.equal(getFilingsSource({ SEC_USER_AGENT }).provider, "sec");
    assert.equal(getFilingsSource({ FILINGS_SOURCE: "", SEC_USER_AGENT }).provider, "sec");
  });

  it("uses fixtures without needing SEC_USER_AGENT", () => {
    assert.equal(getFilingsSource({ FILINGS_SOURCE: "fixtures" }).provider, "fixture");
  });

  it("fails naming SEC_USER_AGENT in live mode without it, before any request", () => {
    assert.throws(
      () => getFilingsSource({ FILINGS_SOURCE: "live" }),
      (error) => error instanceof EnvError && /SEC_USER_AGENT \(missing\)/.test(error.message),
    );
    assert.equal(fetchCalls, 0);
  });

  it("fails without echoing a user agent that has no email", () => {
    const value = "SENTINEL_NO_EMAIL agent";
    assert.throws(
      () => getFilingsSource({ SEC_USER_AGENT: value }),
      (error) =>
        error instanceof EnvError &&
        /SEC_USER_AGENT \(invalid\)/.test(error.message) &&
        !inspect(error).includes("SENTINEL_NO_EMAIL"),
    );
    assert.equal(fetchCalls, 0);
  });

  it("fails for an unknown FILINGS_SOURCE without echoing it", () => {
    assert.throws(
      () => getFilingsSource({ FILINGS_SOURCE: "SENTINEL_SOURCE", SEC_USER_AGENT }),
      (error) =>
        error instanceof EnvError &&
        /FILINGS_SOURCE \(invalid\)/.test(error.message) &&
        !inspect(error).includes("SENTINEL_SOURCE") &&
        !inspect(error).includes(SEC_USER_AGENT),
    );
  });
});
