const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { createClosureTestDoubles } = require("./_closureFakes");
const { ClosureError, initiateSaleClosure } = require("../services/closureService");
const {
  PaymentError,
  buildWebhookSignaturePayload,
  computeWebhookSignature,
  verifyWebhookSignature,
  processWebhook,
  verifyPayment,
} = require("../services/paymentService");

const WEBHOOK_SECRET = "h04-webhook-secret";
const ENV = {
  MYFATOORAH_ENVIRONMENT: "sandbox",
  MYFATOORAH_API_URL: "https://apitest.myfatoorah.com",
  MYFATOORAH_API_KEY: "h04-api-key",
  MYFATOORAH_WEBHOOK_SECRET: WEBHOOK_SECRET,
  MYFATOORAH_CALLBACK_URL: "https://shop.example.com/payment/return",
  MYFATOORAH_ERROR_URL: "https://shop.example.com/payment/return",
};
const LISTING_ID = "listing-1";
const OWNER_ID = "owner-1";

const setup = async () => {
  const doubles = createClosureTestDoubles();
  const provider = doubles.provider();
  let refCounter = 0;
  const deps = {
    Listing: doubles.Listing,
    ListingClosure: doubles.ListingClosure,
    Payment: doubles.Payment,
    CommissionSetting: doubles.CommissionSetting,
    env: ENV,
    myFatoorah: provider,
    now: doubles.now,
    generateReference: () => `PAY-H04-${++refCounter}`,
  };
  doubles.addListing({
    _id: LISTING_ID,
    userId: OWNER_ID,
    status: "approved",
    title: "Listing for payment verification",
  });
  doubles.addCommissionSetting({
    _id: "commission-1",
    amountMinor: 5050,
    currency: "SAR",
    version: 1,
    isActive: true,
  });
  const started = await initiateSaleClosure(
    {
      listingId: LISTING_ID,
      userId: OWNER_ID,
      language: "en",
      payer: { name: "Owner Name", email: "owner@example.com" },
    },
    deps,
  );
  return { doubles, provider, deps, started, payment: started.payment };
};

const paidStatusFor = (payment, overrides = {}) => ({
  invoiceId: payment.invoiceId,
  status: "paid",
  amountMinor: payment.amountMinor,
  amountMajor: payment.amountMinor / 100,
  currency: "SAR",
  currencyCandidates: ["SAR"],
  customerReference: payment.internalReference,
  paymentId: "mf-payment-1",
  transactionStatus: "success",
  transactions: [
    {
      paymentId: "mf-payment-1",
      status: "success",
      paymentGateway: "VISA/MASTER",
      trackId: "track-1",
      referenceId: "ref-1",
      amountMajor: payment.amountMinor / 100,
      currency: "SAR",
    },
  ],
  ...overrides,
});

const webhookBody = (payment, overrides = {}) => {
  const event = {
    Code: 1,
    Name: "PAYMENT_STATUS_CHANGED",
    CountryIsoCode: "SAU",
    CreationDate: "2026-12-20T10:00:00.000Z",
    Reference: "WH-EVENT-1",
    ...(overrides.Event || {}),
  };
  const data = {
    Invoice: {
      Id: payment.invoiceId,
      Status: "PAID",
      ExternalIdentifier: payment.internalReference,
      ...(overrides.Invoice || {}),
    },
    Transaction: {
      Status: "SUCCESS",
      PaymentId: "mf-payment-1",
      ...(overrides.Transaction || {}),
    },
    Amount: { BaseCurrency: "SAR", ValueInBaseCurrency: String(payment.amountMinor / 100) },
  };
  return { Event: event, Data: data };
};

const signBody = (body, secret = WEBHOOK_SECRET) =>
  computeWebhookSignature(buildWebhookSignaturePayload(body), secret);

const assertPaymentError = (error, code) => {
  assert.ok(error instanceof PaymentError, `expected PaymentError, got ${error}`);
  assert.equal(error.code, code);
  return true;
};

const assertClosureError = (error, code) => {
  assert.ok(error instanceof ClosureError, `expected ClosureError, got ${error}`);
  assert.equal(error.code, code);
  return true;
};

test("webhook signature canonical string follows the documented order and null handling", () => {
  const body = {
    Data: {
      Invoice: {
        Id: "6409988",
        Status: "PAID",
        ExternalIdentifier: null,
      },
      Transaction: {
        Status: "SUCCESS",
        PaymentId: "07076409988323998875",
      },
    },
  };
  const canonical = buildWebhookSignaturePayload(body);
  assert.equal(
    canonical,
    "Invoice.Id=6409988,Invoice.Status=PAID,Transaction.Status=SUCCESS,Transaction.PaymentId=07076409988323998875,Invoice.ExternalIdentifier=",
  );

  const expected = crypto
    .createHmac("sha256", WEBHOOK_SECRET)
    .update(canonical, "utf8")
    .digest("base64");
  assert.equal(computeWebhookSignature(canonical, WEBHOOK_SECRET), expected);
  assert.equal(
    verifyWebhookSignature({ body, signature: expected, secret: WEBHOOK_SECRET }),
    true,
  );
  assert.throws(
    () =>
      verifyWebhookSignature({
        body: { ...body, Data: { ...body.Data, Invoice: { ...body.Data.Invoice, Status: "PENDING" } } },
        signature: expected,
        secret: WEBHOOK_SECRET,
      }),
    (error) => error instanceof PaymentError && error.code === "INVALID_WEBHOOK_SIGNATURE",
  );
});

test("webhook verification rejects missing signatures, tampering and missing secrets", async () => {
  const body = webhookBody({ invoiceId: "inv-1", internalReference: "PAY-1" });
  const signature = signBody(body);

  assert.throws(
    () => verifyWebhookSignature({ body, signature: "", secret: WEBHOOK_SECRET }),
    (error) => assertPaymentError(error, "INVALID_WEBHOOK_SIGNATURE"),
  );
  assert.throws(
    () =>
      verifyWebhookSignature({
        body,
        signature: `${signature.slice(0, -2)}AA`,
        secret: WEBHOOK_SECRET,
      }),
    (error) => assertPaymentError(error, "INVALID_WEBHOOK_SIGNATURE"),
  );
  assert.throws(
    () =>
      verifyWebhookSignature({
        body,
        signature,
        secret: "wrong-secret",
      }),
    (error) => assertPaymentError(error, "INVALID_WEBHOOK_SIGNATURE"),
  );
  assert.throws(
    () => verifyWebhookSignature({ body, signature, secret: "" }),
    (error) => assertPaymentError(error, "WEBHOOK_NOT_CONFIGURED"),
  );

  await (async () => {
    const ctx = await setup();
    const body = webhookBody(ctx.payment);
    await assert.rejects(
      () =>
        processWebhook(
          { body, signature: signBody(body) },
          {
            ...ctx.deps,
            env: { ...ENV, MYFATOORAH_API_KEY: "" },
            myFatoorah: null,
          },
        ),
      (error) => assertPaymentError(error, "PAYMENT_NOT_CONFIGURED"),
    );
    assert.equal(ctx.provider.statusCalls.length, 0);
    assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
  })();
});

test("valid paid webhook re-queries provider, closes once and is idempotent", async () => {
  const ctx = await setup();
  ctx.provider.nextStatus = paidStatusFor(ctx.payment);
  const body = webhookBody(ctx.payment);
  const signature = signBody(body);

  const result = await processWebhook({ body, signature }, ctx.deps);
  assert.equal(result.outcome, "paid");
  assert.equal(result.payment.status, "paid");
  assert.equal(result.closure.status, "closed");
  assert.equal(result.listing.status, "closed");
  assert.equal(result.payment.paymentId, "mf-payment-1");
  assert.equal(result.payment.webhookEventReference, "WH-EVENT-1");
  assert.ok(result.payment.webhookReceivedAt instanceof Date);
  assert.equal(ctx.provider.statusCalls.length, 1);
  assert.deepEqual(ctx.provider.statusCalls[0], {
    key: ctx.payment.invoiceId,
    keyType: "InvoiceId",
  });
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "closed");
  assert.equal(ctx.doubles.getClosures().length, 1);
  assert.equal(ctx.doubles.getPayments().length, 1);
  const paidAt = result.payment.paidAt;

  ctx.doubles.setNow("2026-12-20T10:10:00.000Z");
  ctx.provider.nextStatus = paidStatusFor(ctx.payment);
  const duplicate = await processWebhook({ body, signature }, ctx.deps);
  assert.equal(duplicate.outcome, "already_processed");
  assert.equal(duplicate.payment.status, "paid");
  assert.deepEqual(duplicate.payment.paidAt, paidAt);
  assert.equal(duplicate.closure.status, "closed");
  assert.equal(duplicate.listing.status, "closed");
  assert.equal(ctx.provider.statusCalls.length, 2);
  assert.equal(ctx.doubles.getPayments().length, 1);
  assert.equal(ctx.doubles.getClosures().length, 1);
});

test("invalid signature and malformed or unsupported webhook events do not mutate state", async () => {
  const ctx = await setup();
  ctx.provider.nextStatus = paidStatusFor(ctx.payment);
  const body = webhookBody(ctx.payment);

  await assert.rejects(
    () =>
      processWebhook(
        { body, signature: "not-a-valid-signature" },
        ctx.deps,
      ),
    (error) => assertPaymentError(error, "INVALID_WEBHOOK_SIGNATURE"),
  );
  assert.equal(ctx.provider.statusCalls.length, 0);
  assert.equal(ctx.doubles.getPayments()[0].status, "pending");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");

  const malformed = {};
  await assert.rejects(
    () =>
      processWebhook(
        { body: malformed, signature: signBody(malformed) },
        ctx.deps,
      ),
    (error) => assertPaymentError(error, "INVALID_WEBHOOK_EVENT"),
  );

  const unsupported = webhookBody(ctx.payment, {
    Event: { Code: 2, Name: "REFUND_STATUS_CHANGED" },
  });
  const ignoredEvent = await processWebhook(
    { body: unsupported, signature: signBody(unsupported) },
    ctx.deps,
  );
  assert.equal(ignoredEvent.ignored, true);
  assert.equal(ignoredEvent.reason, "unsupported_event");

  const unknown = webhookBody(
    { invoiceId: "unknown-invoice", internalReference: "PAY-X" },
  );
  const ignoredUnknown = await processWebhook(
    { body: unknown, signature: signBody(unknown) },
    ctx.deps,
  );
  assert.equal(ignoredUnknown.ignored, true);
  assert.equal(ignoredUnknown.reason, "unknown_payment");
  assert.equal(ctx.provider.statusCalls.length, 0);
  assert.equal(ctx.doubles.getPayments()[0].status, "pending");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
});

test("paid webhook with wrong amount, currency, invoice or reference leaves state unchanged", async () => {
  const cases = [
    [{ amountMinor: 5000 }, "PAYMENT_AMOUNT_MISMATCH"],
    [{ currency: "KWD", currencyCandidates: ["KWD"] }, "PAYMENT_CURRENCY_MISMATCH"],
    [{ currency: "", currencyCandidates: [] }, "PAYMENT_CURRENCY_MISMATCH"],
    [{ invoiceId: "invoice-other" }, "PAYMENT_REFERENCE_MISMATCH"],
    [{ customerReference: "PAY-OTHER" }, "PAYMENT_REFERENCE_MISMATCH"],
  ];

  for (const [overrides, expectedCode] of cases) {
    const ctx = await setup();
    ctx.provider.nextStatus = paidStatusFor(ctx.payment, overrides);
    const body = webhookBody(ctx.payment);
    await assert.rejects(
      () =>
        processWebhook(
          { body, signature: signBody(body) },
          ctx.deps,
        ),
      (error) => assertClosureError(error, expectedCode),
      JSON.stringify(overrides),
    );
    assert.equal(ctx.doubles.getPayments()[0].status, "pending");
    assert.equal(ctx.doubles.getClosures()[0].status, "awaiting_payment");
    assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
  }
});

test("webhook pending, failed and canceled statuses keep listing active and commission unpaid", async () => {
  const pendingCtx = await setup();
  pendingCtx.provider.nextStatus = paidStatusFor(pendingCtx.payment, {
    status: "pending",
    paymentId: null,
    transactions: [],
  });
  const pendingBody = webhookBody(pendingCtx.payment);
  const pending = await processWebhook(
    { body: pendingBody, signature: signBody(pendingBody) },
    pendingCtx.deps,
  );
  assert.equal(pending.outcome, "pending");
  assert.equal(pending.payment.status, "pending");
  assert.equal(pending.closure.status, "awaiting_payment");
  assert.equal(pending.listing.status, "approved");

  const failedCtx = await setup();
  failedCtx.provider.nextStatus = paidStatusFor(failedCtx.payment, {
    status: "failed",
    transactions: [
      { status: "failed", errorCode: "MF002", error: "Card declined" },
    ],
  });
  const failedBody = webhookBody(failedCtx.payment);
  const failed = await processWebhook(
    { body: failedBody, signature: signBody(failedBody) },
    failedCtx.deps,
  );
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.payment.status, "failed");
  assert.equal(failed.payment.failureCode, "MF002");
  assert.equal(failed.closure.status, "payment_failed");
  assert.equal(failed.listing.status, "approved");
  assert.equal(failedCtx.doubles.getListing(LISTING_ID).status, "approved");

  const canceledCtx = await setup();
  canceledCtx.provider.nextStatus = paidStatusFor(canceledCtx.payment, {
    status: "canceled",
    transactions: [],
  });
  const canceledBody = webhookBody(canceledCtx.payment);
  const canceled = await processWebhook(
    { body: canceledBody, signature: signBody(canceledBody) },
    canceledCtx.deps,
  );
  assert.equal(canceled.outcome, "canceled");
  assert.equal(canceled.payment.status, "canceled");
  assert.equal(canceled.closure.status, "payment_canceled");
  assert.equal(canceled.listing.status, "approved");
  assert.equal(canceledCtx.doubles.getListing(LISTING_ID).status, "approved");
});

test("browser verification re-queries by listing, enforces ownership and closes once", async () => {
  const ctx = await setup();
  ctx.provider.nextStatus = paidStatusFor(ctx.payment);

  await assert.rejects(
    () => verifyPayment({ listingId: LISTING_ID, userId: "attacker" }, ctx.deps),
    (error) => assertPaymentError(error, "PAYMENT_NOT_ALLOWED"),
  );
  assert.equal(ctx.provider.statusCalls.length, 0);
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");

  const ownerResult = await verifyPayment(
    { listingId: LISTING_ID, userId: OWNER_ID, isAdmin: false },
    ctx.deps,
  );
  assert.equal(ownerResult.outcome, "paid");
  assert.equal(ownerResult.payment.status, "paid");
  assert.equal(ownerResult.closure.status, "closed");
  assert.equal(ownerResult.listing.status, "closed");
  assert.deepEqual(ctx.provider.statusCalls[0], {
    key: ctx.payment.invoiceId,
    keyType: "InvoiceId",
  });

  ctx.doubles.setNow("2026-12-20T11:00:00.000Z");
  ctx.provider.nextStatus = paidStatusFor(ctx.payment);
  const duplicate = await verifyPayment(
    { listingId: LISTING_ID, userId: "admin-1", isAdmin: true },
    ctx.deps,
  );
  assert.equal(duplicate.outcome, "already_processed");
  assert.equal(ctx.doubles.getClosures().length, 1);
  assert.equal(ctx.doubles.getPayments().length, 1);
});

test("browser return by provider paymentId resolves the stored payment server-side", async () => {
  const ctx = await setup();
  ctx.provider.nextStatus = (input) => {
    assert.equal(input.keyType, "PaymentId");
    assert.equal(input.key, "return-payment-123");
    return paidStatusFor(ctx.payment, {
      paymentId: "return-payment-123",
      transactions: [
        {
          paymentId: "return-payment-123",
          status: "success",
          paymentGateway: "MADA",
          trackId: "track-return",
          referenceId: "ref-return",
          amountMajor: ctx.payment.amountMinor / 100,
          currency: "SAR",
        },
      ],
    });
  };

  const result = await verifyPayment(
    { providerPaymentId: "return-payment-123", userId: OWNER_ID },
    ctx.deps,
  );
  assert.equal(result.outcome, "paid");
  assert.equal(result.payment.status, "paid");
  assert.equal(result.payment.paymentId, "return-payment-123");
  assert.equal(result.closure.status, "closed");
  assert.equal(result.listing.status, "closed");
  assert.equal(ctx.provider.statusCalls.length, 1);

  // A client cannot use someone else's payment reference to verify/close it.
  const otherCtx = await setup();
  otherCtx.provider.nextStatus = paidStatusFor(otherCtx.payment, {
    paymentId: "return-payment-123",
  });
  await assert.rejects(
    () =>
      verifyPayment(
        { providerPaymentId: "return-payment-123", userId: "attacker" },
        otherCtx.deps,
      ),
    (error) => assertPaymentError(error, "PAYMENT_NOT_ALLOWED"),
  );
  assert.equal(otherCtx.doubles.getListing(LISTING_ID).status, "approved");
});

test("browser verification rejects missing lookups, mismatches and provider failures safely", async () => {
  const ctx = await setup();
  await assert.rejects(
    () => verifyPayment({ userId: OWNER_ID }, ctx.deps),
    (error) => assertPaymentError(error, "LOOKUP_REQUIRED"),
  );

  ctx.provider.nextStatus = paidStatusFor(ctx.payment, { amountMinor: 4000 });
  await assert.rejects(
    () => verifyPayment({ invoiceId: ctx.payment.invoiceId, userId: OWNER_ID }, ctx.deps),
    (error) => assertClosureError(error, "PAYMENT_AMOUNT_MISMATCH"),
  );
  assert.equal(ctx.doubles.getPayments()[0].status, "pending");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");

  ctx.provider.failNextStatus = new Error("Provider temporarily unavailable");
  await assert.rejects(
    () => verifyPayment({ listingId: LISTING_ID, userId: OWNER_ID }, ctx.deps),
    (error) => assertPaymentError(error, "VERIFICATION_FAILED"),
  );
  assert.equal(ctx.doubles.getPayments()[0].status, "pending");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");

  const unconfiguredEnv = { ...ENV, MYFATOORAH_API_KEY: "" };
  await assert.rejects(
    () =>
      verifyPayment(
        { listingId: LISTING_ID, userId: OWNER_ID },
        { ...ctx.deps, env: unconfiguredEnv, myFatoorah: null },
      ),
    (error) => assertPaymentError(error, "PAYMENT_NOT_CONFIGURED"),
  );
});
