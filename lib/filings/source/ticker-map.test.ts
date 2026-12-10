import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { tickerSchema } from "@/lib/tools/ticker";
import { cikResourceName, parseTickerMap } from "@/lib/filings/source/ticker-map";
import { cikSchema } from "@/lib/filings/source/types";

describe("parseTickerMap", () => {
  it("reads the SEC shape and translates class dashes to dots", () => {
    const map = parseTickerMap({
      "0": { cik_str: 1067983, ticker: "BRK-B", title: "BERKSHIRE HATHAWAY INC" },
      "1": { cik_str: 2488, ticker: "AMD", title: "ADVANCED MICRO DEVICES INC" },
    });
    assert.ok(map);
    assert.equal(map.get(tickerSchema.parse("BRK.B"))?.cik, 1067983);
    assert.equal(map.get(tickerSchema.parse("AMD"))?.name, "ADVANCED MICRO DEVICES INC");
  });

  it("skips entries with an invalid ticker, CIK or name, and keeps the first duplicate", () => {
    const map = parseTickerMap({
      "0": { cik_str: 2488, ticker: "AMD", title: "ADVANCED MICRO DEVICES INC" },
      "1": { cik_str: 999, ticker: "AMD", title: "DUPLICATE" },
      "2": { cik_str: "2488", ticker: "STR", title: "CIK as text" },
      "3": { cik_str: 1, ticker: "../X", title: "path" },
      "4": { cik_str: 2, ticker: "lower", title: "lowercase" },
      "5": { cik_str: 3, ticker: "EMPTY", title: " " },
      "6": "not an object",
    });
    assert.ok(map);
    assert.deepEqual([...map.keys()], ["AMD"]);
    assert.equal(map.get(tickerSchema.parse("AMD"))?.cik, 2488);
  });

  it("returns null for a body without the map shape or with no valid entry", () => {
    assert.equal(parseTickerMap(null), null);
    assert.equal(parseTickerMap([{ cik_str: 2488, ticker: "AMD", title: "AMD" }]), null);
    assert.equal(parseTickerMap({}), null);
    assert.equal(parseTickerMap({ "0": { cik_str: -1, ticker: "AMD", title: "AMD" } }), null);
  });
});

describe("cikResourceName", () => {
  it("pads the CIK to 10 digits", () => {
    assert.equal(cikResourceName(cikSchema.parse(2488)), "CIK0000002488");
    assert.equal(cikResourceName(cikSchema.parse(1818874)), "CIK0001818874");
  });
});
