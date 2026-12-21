const test = require("node:test");
const assert = require("node:assert/strict");
const {
  SANDBOX_BASE_URL,
  PRODUCTION_BASE_URL,
  PAYMENT_CURRENCY,
  ENDPOINTS,
  resolveMyFatoorahConfig,
  assertMyFatoorahConfigured,
  MyFatoorahConfigurationError,
} = require("../config/myfatoorah");

const VALID_ENV = {
  MYFATOORAH_ENVIRONMENT: "sandbox",
  MYFATOORAH_API_URL: "https://apitest.myfatoorah.com",
  MYFATOORAH_API_KEY: "test-api-key",
  MYFATOORAH_WEBHOOK_SECRET: "test-webhook-secret",
  MYFATOORAH_CALLBACK_URL: "https://example.com/payment/callback",
  MYFATOORAH_ERROR_URL: "https://example.com/payment/callback",
};

test("resolveMyFatoorahConfig accepts documented sandbox configuration", () => {
  const config = resolveMyFatoorahConfig(VALID_ENV);
  assert.equal(config.configured, true);
  assert.equal(config.environment, "sandbox");
  assert.equal(config.apiUrl, SANDBOX_BASE_URL);
  assert.equal(config.apiKey, "test-api-key");
  assert.equal(config.webhookConfigured, true);
  assert.equal(config.currency, PAYMENT_CURRENCY);
  assert.equal(config.currency, "SAR");
  assert.equal(config.endpoints.sendPayment, "/v2/SendPayment");
  assert.equal(config.endpoints.getPaymentStatus, "/v2/GetPaymentStatus");
  assert.equal(ENDPOINTS.sendPayment, "/v2/SendPayment");
  assert.equal(config.timeoutMs, 20000);
  assert.deepEqual(config.errors, []);
});

test("resolveMyFatoorahConfig accepts documented production configuration", () => {
  const config = resolveMyFatoorahConfig({
    ...VALID_ENV,
    MYFATOORAH_ENVIRONMENT: "production",
    MYFATOORAH_API_URL: "https://api-sa.myfatoorah.com/",
  });
  assert.equal(config.configured, true);
  assert.equal(config.environment, "production");
  assert.equal(config.apiUrl, PRODUCTION_BASE_URL);
});

test("resolveMyFatoorahConfig derives the default HTTPS base URL per environment", () => {
  const sandbox = resolveMyFatoorahConfig({
    MYFATOORAH_API_KEY: "key",
  });
  assert.equal(sandbox.environment, "sandbox");
  assert.equal(sandbox.apiUrl, SANDBOX_BASE_URL);
  assert.equal(sandbox.configured, true);

  const production = resolveMyFatoorahConfig({
    MYFATOORAH_ENVIRONMENT: "production",
    MYFATOORAH_API_KEY: "key",
  });
  assert.equal(production.apiUrl, PRODUCTION_BASE_URL);
  assert.equal(production.configured, true);
});

test("missing API key fails closed and assert throws a typed error", () => {
  const config = resolveMyFatoorahConfig({
    ...VALID_ENV,
    MYFATOORAH_API_KEY: "   ",
  });
  assert.equal(config.configured, false);
  assert.ok(
    config.errors.some((message) => /MYFATOORAH_API_KEY/.test(message)),
  );
  assert.throws(
    () => assertMyFatoorahConfigured({ ...VALID_ENV, MYFATOORAH_API_KEY: "" }),
    (error) => {
      assert.ok(error instanceof MyFatoorahConfigurationError);
      assert.equal(error.code, "MYFATOORAH_NOT_CONFIGURED");
      assert.match(error.message, /MYFATOORAH_API_KEY/);
      // The error must never leak any configured secret value.
      assert.doesNotMatch(error.message, /test-webhook-secret/);
      return true;
    },
  );
});

test("invalid environment, non-https URL and mismatched host are rejected", () => {
  const invalidEnvironment = resolveMyFatoorahConfig({
    ...VALID_ENV,
    MYFATOORAH_ENVIRONMENT: "staging",
  });
  assert.equal(invalidEnvironment.configured, false);
  assert.ok(
    invalidEnvironment.errors.some((message) =>
      /MYFATOORAH_ENVIRONMENT/.test(message),
    ),
  );

  const nonHttps = resolveMyFatoorahConfig({
    ...VALID_ENV,
    MYFATOORAH_API_URL: "http://apitest.myfatoorah.com",
  });
  assert.equal(nonHttps.configured, false);
  assert.ok(nonHttps.errors.some((message) => /https/.test(message)));

  const mismatchedHost = resolveMyFatoorahConfig({
    ...VALID_ENV,
    MYFATOORAH_ENVIRONMENT: "sandbox",
    MYFATOORAH_API_URL: "https://api-sa.myfatoorah.com",
  });
  assert.equal(mismatchedHost.configured, false);
  assert.ok(
    mismatchedHost.errors.some((message) => /host must be/i.test(message)),
  );

  assert.throws(
    () =>
      assertMyFatoorahConfigured({
        ...VALID_ENV,
        MYFATOORAH_API_URL: "https://evil.example.com",
      }),
    (error) => error.code === "MYFATOORAH_NOT_CONFIGURED",
  );
});

test("webhook configuration is reported separately from API configuration", () => {
  const config = resolveMyFatoorahConfig({
    ...VALID_ENV,
    MYFATOORAH_WEBHOOK_SECRET: "",
  });
  assert.equal(config.configured, true);
  assert.equal(config.webhookConfigured, false);
  assert.equal(config.webhookSecret, "");
});

test("timeout parsing clamps invalid and out-of-range values", () => {
  assert.equal(resolveMyFatoorahConfig(VALID_ENV).timeoutMs, 20000);
  assert.equal(
    resolveMyFatoorahConfig({ ...VALID_ENV, MYFATOORAH_TIMEOUT_MS: "15000" })
      .timeoutMs,
    15000,
  );
  assert.equal(
    resolveMyFatoorahConfig({ ...VALID_ENV, MYFATOORAH_TIMEOUT_MS: "nope" })
      .timeoutMs,
    20000,
  );
  assert.equal(
    resolveMyFatoorahConfig({ ...VALID_ENV, MYFATOORAH_TIMEOUT_MS: "10" })
      .timeoutMs,
    20000,
  );
  assert.equal(
    resolveMyFatoorahConfig({ ...VALID_ENV, MYFATOORAH_TIMEOUT_MS: "999999" })
      .timeoutMs,
    20000,
  );
});
