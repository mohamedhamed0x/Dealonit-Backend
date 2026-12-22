const test = require("node:test");
const assert = require("node:assert/strict");
const Payment = require("../models/Payment");

const VALID_USER_ID = "507f1f77bcf86cd799439011";
const VALID_LISTING_ID = "507f1f77bcf86cd799439012";
const VALID_CLOSURE_ID = "507f1f77bcf86cd799439013";

const basePayment = (overrides = {}) => ({
  user: VALID_USER_ID,
  listing: VALID_LISTING_ID,
  closure: VALID_CLOSURE_ID,
  internalReference: "PAY-REF-0001",
  environment: "sandbox",
  amountMinor: 5000,
  currency: "SAR",
  ...overrides,
});

test("valid Payment document applies safe defaults and validates", async () => {
  const payment = new Payment(basePayment());
  await payment.validate();
  assert.equal(payment.provider, "myfatoorah");
  assert.equal(payment.status, "initiated");
  assert.equal(payment.currency, "SAR");
  assert.equal(payment.amountMinor, 5000);
  assert.equal(payment.method, "");
  assert.equal(payment.invoiceId, null);
  assert.equal(payment.paymentId, null);
  assert.equal(payment.paidAt, null);
  assert.equal(payment.failedAt, null);
  assert.equal(payment.canceledAt, null);
  assert.equal(payment.lastVerifiedAt, null);
  assert.equal(payment.webhookReceivedAt, null);
  assert.equal(payment.transactionReference, "");
  assert.equal(payment.webhookEventReference, "");
});

test("Payment schema accepts all bounded lifecycle statuses", async () => {
  for (const status of Payment.PAYMENT_STATUSES) {
    const payment = new Payment(basePayment({ status }));
    await payment.validate();
    assert.equal(payment.status, status);
  }
  assert.deepEqual(Payment.PAYMENT_STATUSES, [
    "initiated",
    "pending",
    "paid",
    "failed",
    "canceled",
    "expired",
  ]);
  await assert.rejects(
    () => new Payment(basePayment({ status: "refunded" })).validate(),
    /status/,
  );
});

test("Payment schema rejects invalid amounts", async () => {
  for (const amountMinor of [0, -1, -5000, 10.5, "5000.5", NaN]) {
    await assert.rejects(
      () => new Payment(basePayment({ amountMinor })).validate(),
      (error) => /amountMinor|amount/i.test(error.message),
      `amountMinor=${String(amountMinor)}`,
    );
  }
  await assert.rejects(
    () => new Payment(basePayment({ amountMinor: undefined })).validate(),
    /amountMinor/,
  );
  await assert.rejects(
    () => new Payment(basePayment({ amountMinor: 0 })).validate(),
    /amountMinor/,
  );
});

test("Payment schema enforces fixed SAR currency, provider and environment", async () => {
  await assert.rejects(
    () => new Payment(basePayment({ currency: "USD" })).validate(),
    /currency/,
  );
  await assert.rejects(
    () => new Payment(basePayment({ provider: "stripe" })).validate(),
    /provider/,
  );
  await assert.rejects(
    () => new Payment(basePayment({ environment: "staging" })).validate(),
    /environment/,
  );
  await assert.rejects(
    () => new Payment(basePayment({ environment: undefined })).validate(),
    /environment/,
  );
});

test("Payment schema requires owner, listing and reference identifiers", async () => {
  for (const field of ["user", "listing"]) {
    const data = basePayment();
    delete data[field];
    await assert.rejects(() => new Payment(data).validate(), new RegExp(field));
  }
  await assert.rejects(
    () => new Payment(basePayment({ internalReference: "" })).validate(),
    /internalReference/,
  );
  await assert.rejects(
    () => new Payment(basePayment({ internalReference: "   " })).validate(),
    /internalReference/,
  );
  await assert.rejects(
    () =>
      new Payment(basePayment({ internalReference: "x".repeat(101) })).validate(),
    /internalReference/,
  );
});

test("Payment schema normalizes blank provider references to null", () => {
  const payment = new Payment(
    basePayment({
      invoiceId: "   ",
      paymentId: "",
      invoiceUrl: "  ",
      transactionReference: "  REF-1  ",
    }),
  );
  assert.equal(payment.invoiceId, null);
  assert.equal(payment.paymentId, null);
  assert.equal(payment.invoiceUrl, null);
  assert.equal(payment.transactionReference, "REF-1");

  const withRefs = new Payment(
    basePayment({
      invoiceId: "300034",
      paymentId: "07075822968278532174",
      invoiceUrl: "https://demo.myfatoorah.com/ie/0106230003434",
      method: "VISA/MASTER",
      trackId: "11-06-2025_2785321",
      failureCode: "MF002",
      failureReason: "Insufficient funds",
      paidAt: new Date("2026-12-20T10:00:00Z"),
      lastVerifiedAt: new Date("2026-12-20T10:01:00Z"),
      webhookReceivedAt: new Date("2026-12-20T10:00:30Z"),
      webhookEventReference: "WH-1",
      transactionReference: "630220165146",
    }),
  );
  return withRefs.validate().then(() => {
    assert.equal(withRefs.invoiceId, "300034");
    assert.equal(withRefs.paymentId, "07075822968278532174");
    assert.equal(withRefs.method, "VISA/MASTER");
    assert.equal(withRefs.trackId, "11-06-2025_2785321");
    assert.equal(withRefs.failureCode, "MF002");
    assert.equal(withRefs.transactionReference, "630220165146");
    assert.ok(withRefs.paidAt instanceof Date);
  });
});

test("Payment schema persists failureHttpStatus bounds and diagnostic fields", async () => {
  const payment = new Payment(basePayment());
  await payment.validate();
  assert.equal(payment.failureHttpStatus, null);
  assert.equal(payment.correlationId, null);
  assert.equal(payment.lastFailureAt, null);

  for (const failureHttpStatus of [100, 400, 401, 422, 500, 599, null]) {
    const valid = new Payment(basePayment({ failureHttpStatus }));
    await valid.validate();
    assert.equal(valid.failureHttpStatus, failureHttpStatus);
  }

  for (const failureHttpStatus of [99, 0, -1, 600, 401.5, "abc", NaN]) {
    await assert.rejects(
      () => new Payment(basePayment({ failureHttpStatus })).validate(),
      /failureHttpStatus/,
      `failureHttpStatus=${String(failureHttpStatus)}`,
    );
  }

  const withDiagnostics = new Payment(
    basePayment({
      failureCode: "MYFATOORAH_HTTP_ERROR",
      failureReason: "Provider unavailable",
      failureHttpStatus: 502,
      correlationId: "corr-attempt-123456",
      lastFailureAt: new Date("2026-12-20T10:00:00Z"),
    }),
  );
  await withDiagnostics.validate();
  assert.equal(withDiagnostics.failureHttpStatus, 502);
  assert.equal(withDiagnostics.correlationId, "corr-attempt-123456");
  assert.ok(withDiagnostics.lastFailureAt instanceof Date);

  await assert.rejects(
    () =>
      new Payment(
        basePayment({ correlationId: "x".repeat(101) }),
      ).validate(),
    /correlationId/,
  );
  const indexes = Payment.schema.indexes();
  assert.ok(
    indexes.some(
      ([definition]) => JSON.stringify(definition) === JSON.stringify({ correlationId: 1 }),
    ),
    "correlationId should be indexed for log correlation",
  );
});

test("Payment schema defines unique reference and lookup indexes", () => {
  const indexes = Payment.schema.indexes();
  const findIndex = (fields) =>
    indexes.find(
      ([definition]) => JSON.stringify(definition) === JSON.stringify(fields),
    );

  const internalRefIndex = indexes.find(
    ([definition, options]) =>
      definition.internalReference === 1 && options?.unique === true,
  );
  assert.ok(internalRefIndex, "internalReference must be unique");

  const invoiceIndex = indexes.find(
    ([definition]) => definition.invoiceId === 1,
  );
  assert.ok(invoiceIndex);
  assert.equal(invoiceIndex[1].unique, true);
  assert.ok(invoiceIndex[1].partialFilterExpression);

  const paymentIndex = indexes.find(
    ([definition]) => definition.paymentId === 1,
  );
  assert.ok(paymentIndex);
  assert.equal(paymentIndex[1].unique, true);
  assert.ok(paymentIndex[1].partialFilterExpression);

  assert.ok(findIndex({ listing: 1, status: 1 }));
  assert.ok(findIndex({ user: 1, createdAt: -1 }));
  assert.ok(findIndex({ user: 1 }));
  assert.ok(findIndex({ listing: 1 }));
  assert.ok(findIndex({ closure: 1 }));
  assert.ok(findIndex({ status: 1 }));
});
