const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isPublicHttpsUrl,
  buildReadinessReport,
  formatReadinessReport,
} = require("../scripts/checkMyFatoorahReadiness");

const READY_ENV = {
  MYFATOORAH_ENVIRONMENT: "sandbox",
  MYFATOORAH_API_URL: "https://apitest.myfatoorah.com",
  MYFATOORAH_API_KEY: "test-key-value",
  MYFATOORAH_WEBHOOK_SECRET: "test-secret-value",
  MYFATOORAH_CALLBACK_URL: "https://shop.example.com/payment/return",
  MYFATOORAH_ERROR_URL: "https://shop.example.com/payment/return",
};

test("readiness report marks missing credentials and URLs as BLOCKED", () => {
  const report = buildReadinessReport({});
  assert.equal(report.ready, false);
  assert.equal(report.apiKeyPresent, false);
  assert.equal(report.webhookSecretPresent, false);
  assert.ok(report.blockers.some((item) => item.includes("MYFATOORAH_API_KEY")));
  assert.ok(
    report.blockers.some((item) => item.includes("MYFATOORAH_WEBHOOK_SECRET")),
  );
  assert.ok(
    report.blockers.some((item) => item.includes("MYFATOORAH_CALLBACK_URL")),
  );
  const text = formatReadinessReport(report);
  assert.match(text, /BLOCKED/);
  assert.doesNotMatch(text, /test-key-value|test-secret-value/);
});

test("readiness report accepts a fully configured sandbox environment without printing secrets", () => {
  const report = buildReadinessReport(READY_ENV);
  assert.equal(report.ready, true);
  assert.deepEqual(report.blockers, []);
  const text = formatReadinessReport(report);
  assert.match(text, /live sandbox prerequisites: READY \(not executed\)/);
  assert.doesNotMatch(text, /test-key-value|test-secret-value/);
});

test("readiness report requires sandbox environment and public HTTPS URLs", () => {
  assert.equal(isPublicHttpsUrl("https://shop.example.com/payment/return"), true);
  assert.equal(isPublicHttpsUrl("http://shop.example.com/payment/return"), false);
  assert.equal(isPublicHttpsUrl("https://localhost/payment/return"), false);
  assert.equal(isPublicHttpsUrl("https://127.0.0.1/payment/return"), false);
  assert.equal(isPublicHttpsUrl("not-a-url"), false);

  const production = buildReadinessReport({
    ...READY_ENV,
    MYFATOORAH_ENVIRONMENT: "production",
    MYFATOORAH_API_URL: "https://api-sa.myfatoorah.com",
  });
  assert.equal(production.ready, false);
  assert.ok(production.blockers.some((item) => item.includes("sandbox")));

  const localCallback = buildReadinessReport({
    ...READY_ENV,
    MYFATOORAH_CALLBACK_URL: "https://localhost/payment/return",
  });
  assert.equal(localCallback.ready, false);
  assert.equal(localCallback.callbackUrlValid, false);
});
