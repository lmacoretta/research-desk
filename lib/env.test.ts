import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspect } from "node:util";

import {
  EnvError,
  getFilingsModelId,
  getFilingsSourceKind,
  getFinnhubEnv,
  getLangfuseEnv,
  getMarketDataModelId,
  getMarketDataSourceKind,
  getNeonGatewayEnv,
  getSecEnv,
  getSecretValues,
  type EnvSource,
} from "@/lib/env";
import { createMask, REDACTED } from "@/lib/observability/tracing";

// Valores centinela: si alguno aparece en un mensaje de error, el test falla.
const SECRETS = {
  NEON_AI_GATEWAY_TOKEN: "nt_live_SENTINEL_NEON_TOKEN",
  FINNHUB_API_KEY: "SENTINEL_FINNHUB_KEY",
  LANGFUSE_PUBLIC_KEY: "pk-lf-SENTINEL_PUBLIC",
  LANGFUSE_SECRET_KEY: "sk-lf-SENTINEL_SECRET",
  SEC_USER_AGENT: "Sentinel Person sentinel.person@example.com",
} as const;

const VALID: EnvSource = {
  ...SECRETS,
  NEON_AI_GATEWAY_BASE_URL: "https://br-example-api.ai.us-east-2.aws.neon.tech",
  LANGFUSE_BASE_URL: "https://us.cloud.langfuse.com",
  MODEL_MARKET_DATA: "gpt-5-4-nano",
};

function without(source: EnvSource, ...keys: string[]): EnvSource {
  return Object.fromEntries(
    Object.entries(source).filter(([key]) => !keys.includes(key)),
  );
}

function captureEnvError(fn: () => unknown): EnvError {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof EnvError, "expected an EnvError");
    return error;
  }
  assert.fail("expected the call to throw");
}

function assertNoSecrets(text: string, extra: readonly string[] = []): void {
  for (const value of [...Object.values(SECRETS), ...extra]) {
    assert.ok(!text.includes(value), `leaked value: ${value.slice(0, 6)}…`);
  }
}

describe("getNeonGatewayEnv", () => {
  it("returns the gateway config when both variables are valid", () => {
    assert.deepEqual(getNeonGatewayEnv(VALID), {
      baseURL: VALID.NEON_AI_GATEWAY_BASE_URL,
      token: SECRETS.NEON_AI_GATEWAY_TOKEN,
    });
  });

  it("throws naming the missing token without leaking other values", () => {
    const error = captureEnvError(() =>
      getNeonGatewayEnv(without(VALID, "NEON_AI_GATEWAY_TOKEN")),
    );
    assert.deepEqual(error.problems, [
      { variable: "NEON_AI_GATEWAY_TOKEN", reason: "missing" },
    ]);
    assert.match(error.message, /NEON_AI_GATEWAY_TOKEN \(missing\)/);
    assertNoSecrets(inspect(error));
  });

  it("treats an empty value as missing", () => {
    const error = captureEnvError(() =>
      getNeonGatewayEnv({ ...VALID, NEON_AI_GATEWAY_TOKEN: "   " }),
    );
    assert.equal(error.problems[0]?.reason, "missing");
  });

  it("rejects a non-https base URL without echoing it", () => {
    const badUrl = "http://SENTINEL_BAD_URL.example";
    const error = captureEnvError(() =>
      getNeonGatewayEnv({ ...VALID, NEON_AI_GATEWAY_BASE_URL: badUrl }),
    );
    assert.deepEqual(error.problems, [
      { variable: "NEON_AI_GATEWAY_BASE_URL", reason: "invalid" },
    ]);
    assertNoSecrets(inspect(error), [badUrl, "SENTINEL_BAD_URL"]);
  });
});

describe("getMarketDataModelId", () => {
  it("returns the configured model id", () => {
    assert.equal(getMarketDataModelId(VALID), "gpt-5-4-nano");
  });

  it("throws naming MODEL_MARKET_DATA when it is missing", () => {
    const error = captureEnvError(() =>
      getMarketDataModelId(without(VALID, "MODEL_MARKET_DATA")),
    );
    assert.match(error.message, /MODEL_MARKET_DATA \(missing\)/);
    assertNoSecrets(inspect(error));
  });
});

describe("getMarketDataSourceKind", () => {
  it("defaults to live when unset or empty", () => {
    assert.equal(getMarketDataSourceKind({}), "live");
    assert.equal(getMarketDataSourceKind({ MARKET_DATA_SOURCE: "" }), "live");
  });

  it("accepts fixtures", () => {
    assert.equal(
      getMarketDataSourceKind({ MARKET_DATA_SOURCE: "fixtures" }),
      "fixtures",
    );
  });

  it("rejects unknown values without echoing them", () => {
    const error = captureEnvError(() =>
      getMarketDataSourceKind({ MARKET_DATA_SOURCE: "SENTINEL_SOURCE" }),
    );
    assert.deepEqual(error.problems, [
      { variable: "MARKET_DATA_SOURCE", reason: "invalid" },
    ]);
    assertNoSecrets(inspect(error), ["SENTINEL_SOURCE"]);
  });
});

describe("getFilingsModelId", () => {
  it("returns the configured model id", () => {
    assert.equal(getFilingsModelId({ ...VALID, MODEL_FILINGS: "gpt-5-4-mini" }), "gpt-5-4-mini");
  });

  it("throws naming MODEL_FILINGS when it is missing", () => {
    const error = captureEnvError(() => getFilingsModelId(VALID));
    assert.deepEqual(error.problems, [{ variable: "MODEL_FILINGS", reason: "missing" }]);
    assertNoSecrets(inspect(error));
  });
});

describe("getFilingsSourceKind", () => {
  it("defaults to live when unset or empty", () => {
    assert.equal(getFilingsSourceKind({}), "live");
    assert.equal(getFilingsSourceKind({ FILINGS_SOURCE: "  " }), "live");
  });

  it("accepts fixtures", () => {
    assert.equal(getFilingsSourceKind({ FILINGS_SOURCE: "fixtures" }), "fixtures");
  });

  it("rejects unknown values without echoing them", () => {
    const error = captureEnvError(() =>
      getFilingsSourceKind({ FILINGS_SOURCE: "SENTINEL_SOURCE" }),
    );
    assert.deepEqual(error.problems, [{ variable: "FILINGS_SOURCE", reason: "invalid" }]);
    assertNoSecrets(inspect(error), ["SENTINEL_SOURCE"]);
  });
});

describe("getSecEnv", () => {
  it("returns the trimmed user agent", () => {
    assert.deepEqual(getSecEnv({ SEC_USER_AGENT: `  ${SECRETS.SEC_USER_AGENT} ` }), {
      userAgent: SECRETS.SEC_USER_AGENT,
    });
  });

  it("throws naming SEC_USER_AGENT when it is missing or blank", () => {
    for (const source of [{}, { SEC_USER_AGENT: "   " }]) {
      const error = captureEnvError(() => getSecEnv(source));
      assert.deepEqual(error.problems, [{ variable: "SEC_USER_AGENT", reason: "missing" }]);
      assert.match(error.message, /SEC_USER_AGENT \(missing\)/);
    }
  });

  it("rejects a value without a name and an email, without echoing it", () => {
    const invalid = [
      "sentinel.person@example.com", // solo email
      "Sentinel Person", // sin email
      "Sentinel @ example", // `@` suelto, no es un email
    ];
    for (const value of invalid) {
      const error = captureEnvError(() => getSecEnv({ SEC_USER_AGENT: value }));
      assert.deepEqual(error.problems, [{ variable: "SEC_USER_AGENT", reason: "invalid" }]);
      assertNoSecrets(inspect(error), [value, "sentinel.person", "Sentinel"]);
    }
  });
});

describe("getFinnhubEnv", () => {
  it("returns the api key", () => {
    assert.deepEqual(getFinnhubEnv(VALID), { apiKey: SECRETS.FINNHUB_API_KEY });
  });

  it("throws naming FINNHUB_API_KEY when it is missing", () => {
    const error = captureEnvError(() => getFinnhubEnv({ ...VALID, FINNHUB_API_KEY: "" }));
    assert.match(error.message, /FINNHUB_API_KEY \(missing\)/);
    assertNoSecrets(inspect(error));
  });
});

describe("getLangfuseEnv", () => {
  it("is configured when all three variables are valid", () => {
    assert.deepEqual(getLangfuseEnv(VALID), {
      configured: true,
      env: {
        publicKey: SECRETS.LANGFUSE_PUBLIC_KEY,
        secretKey: SECRETS.LANGFUSE_SECRET_KEY,
        baseUrl: VALID.LANGFUSE_BASE_URL,
        environment: undefined,
      },
    });
  });

  it("reads an optional tracing environment", () => {
    const result = getLangfuseEnv({ ...VALID, LANGFUSE_TRACING_ENVIRONMENT: "eval" });
    assert.equal(result.configured && result.env.environment, "eval");
  });

  it("rejects an environment Langfuse would not accept", () => {
    for (const value of ["Prod", "langfuse-dev", "has space"]) {
      const result = getLangfuseEnv({ ...VALID, LANGFUSE_TRACING_ENVIRONMENT: value });
      assert.deepEqual(result, {
        configured: false,
        problems: [{ variable: "LANGFUSE_TRACING_ENVIRONMENT", reason: "invalid" }],
      });
    }
  });

  it("does not throw when variables are missing and reports their names only", () => {
    const result = getLangfuseEnv(without(VALID, "LANGFUSE_SECRET_KEY"));
    assert.deepEqual(result, {
      configured: false,
      problems: [{ variable: "LANGFUSE_SECRET_KEY", reason: "missing" }],
    });
    assertNoSecrets(inspect(result));
  });

  it("reports all three required variables when none is set", () => {
    const result = getLangfuseEnv({});
    assert.equal(result.configured, false);
    if (!result.configured) {
      assert.deepEqual(
        result.problems.map((problem) => problem.variable).sort(),
        ["LANGFUSE_BASE_URL", "LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"],
      );
    }
  });
});

describe("getSecretValues", () => {
  it("returns the configured secret values, skipping blank ones", () => {
    assert.deepEqual(
      getSecretValues({ ...VALID, FINNHUB_API_KEY: "  " }).sort(),
      [
        SECRETS.LANGFUSE_SECRET_KEY,
        SECRETS.NEON_AI_GATEWAY_TOKEN,
        SECRETS.SEC_USER_AGENT,
      ].sort(),
    );
  });

  it("does not treat public values as secrets", () => {
    const values = getSecretValues(VALID);
    assert.ok(!values.includes(SECRETS.LANGFUSE_PUBLIC_KEY));
    assert.ok(!values.includes(String(VALID.MODEL_MARKET_DATA)));
  });
});

describe("SEC_USER_AGENT in the tracing mask", () => {
  it("is replaced wherever it appears in a traced value", () => {
    const mask = createMask(getSecretValues(VALID));
    const masked = mask({
      data: {
        log: `request failed with User-Agent ${SECRETS.SEC_USER_AGENT}`,
        headers: [{ "user-agent": SECRETS.SEC_USER_AGENT }],
      },
    });
    const text = JSON.stringify(masked);
    assert.ok(!text.includes(SECRETS.SEC_USER_AGENT));
    assert.ok(text.includes(REDACTED));
  });
});
