const test = require("node:test");
const assert = require("node:assert/strict");
const { createClosureTestDoubles } = require("./_closureFakes");
const {
  ClosureError,
  initiateSaleClosure,
} = require("../services/closureService");
const {
  PaymentError,
  buildWebhookSignaturePayload,
  computeWebhookSignature,
  processWebhook,
  verifyPayment,
} = require("../services/paymentService");

const WEBHOOK_SECRET = "h05-matrix-webhook-secret";
const ENV = {
  MYFATOORAH_ENVIRONMENT: "sandbox",
  MYFATOORAH_API_URL: "https://apitest.myfatoorah.com",
  MYFATOORAH_API_KEY: "h05-matrix-api-key",
  MYFATOORAH_WEBHOOK_SECRET: WEBHOOK_SECRET,
  MYFATOORAH_CALLBACK_URL: "https://shop.example.com/payment/return",
  MYFATOORAH_ERROR_URL: "https://shop.example.com/payment/return",
};
const LISTING_ID = "listing-h05";
const OWNER_ID = "owner-h05";
let referenceCounter = 0;

const setup = async ({ commissionAmountMinor = 5050 } = {}) => {
  const doubles = createClosureTestDoubles();
  const provider = doubles.provider();
  const deps = {
    Listing: doubles.Listing,
    ListingClosure: doubles.ListingClosure,
    Payment: doubles.Payment,
    CommissionSetting: doubles.CommissionSetting,
    env: ENV,
    myFatoorah: provider,
    now: doubles.now,
    generateReference: () => `PAY-H05-${++referenceCounter}`,
  };
  doubles.addListing({
    _id: LISTING_ID,
    userId: OWNER_ID,
    status: "approved",
    title: "H05 sandbox matrix listing",
  });
  doubles.addCommissionSetting({
    _id: "commission-h05",
    amountMinor: commissionAmountMinor,
    currency: "SAR",
    version: 1,
    isActive: true,
  });
  const started = await initiateSaleClosure(
    {
      listingId: LISTING_ID,
      userId: OWNER_ID,
      language: "en",
      payer: { name: "H05 Owner", email: "owner@example.com" },
    },
    deps,
  );
  return { doubles, provider, deps, payment: started.payment };
};

const statusFor = (payment, status, overrides = {}) => ({
  invoiceId: payment.invoiceId,
  status,
  amountMinor: payment.amountMinor,
  amountMajor: payment.amountMinor / 100,
  currency: "SAR",
  currencyCandidates: ["SAR"],
  customerReference: payment.internalReference,
  paymentId: status === "paid" ? `mf-${payment.invoiceId}` : null,
  transactions:
    status === "paid"
      ? [
          {
            paymentId: `mf-${payment.invoiceId}`,
            status: "success",
            paymentGateway: "MADA",
            trackId: "track-h05",
            referenceId: "ref-h05",
            amountMajor: payment.amountMinor / 100,
            currency: "SAR",
          },
        ]
      : status === "failed"
        ? [{ status: "failed", errorCode: "MF002", error: "Card declined" }]
        : [],
  ...overrides,
});

const webhookBodyFor = (payment, reference = "WH-H05-1") => ({
  Event: {
    Code: 1,
    Name: "PAYMENT_STATUS_CHANGED",
    CountryIsoCode: "SAU",
    CreationDate: "2026-12-20T10:00:00.000Z",
    Reference: reference,
  },
  Data: {
    Invoice: {
      Id: payment.invoiceId,
      Status: "PAID",
      ExternalIdentifier: payment.internalReference,
    },
    Transaction: {
      Status: "SUCCESS",
      PaymentId: `mf-${payment.invoiceId}`,
    },
  },
});

const signedWebhook = (payment, reference) => {
  const body = webhookBodyFor(payment, reference);
  const signature = computeWebhookSignature(
    buildWebhookSignaturePayload(body),
    WEBHOOK_SECRET,
  );
  return { body, signature };
};

const assertActiveState = (ctx) => {
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
  const paid = ctx.doubles.getPayments().filter((item) => item.status === "paid");
  assert.equal(paid.length, 0);
};

test("H05 matrix: verified paid webhook closes once and duplicate callbacks are idempotent", async () => {
  const ctx = await setup();
  ctx.provider.nextStatus = statusFor(ctx.payment, "paid");
  const payload = signedWebhook(ctx.payment, "WH-H05-SUCCESS");

  const result = await processWebhook(payload, ctx.deps);
  assert.equal(result.outcome, "paid");
  assert.equal(result.payment.status, "paid");
  assert.equal(result.closure.status, "closed");
  assert.equal(result.listing.status, "closed");
  assert.equal(result.payment.webhookEventReference, "WH-H05-SUCCESS");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "closed");
  assert.equal(ctx.doubles.getClosures().length, 1);
  assert.equal(ctx.doubles.getPayments().length, 1);
  assert.equal(ctx.provider.statusCalls.length, 1);

  const duplicate = await processWebhook(payload, ctx.deps);
  assert.equal(duplicate.outcome, "already_processed");
  assert.equal(duplicate.payment.status, "paid");
  assert.equal(duplicate.closure.status, "closed");
  assert.equal(duplicate.listing.status, "closed");
  assert.equal(ctx.doubles.getClosures().length, 1);
  assert.equal(ctx.doubles.getPayments().length, 1);
  assert.equal(ctx.provider.statusCalls.length, 2);
});

test("H05 matrix: browser return verification closes only from provider status and is idempotent", async () => {
  const ctx = await setup();
  ctx.provider.nextStatus = statusFor(ctx.payment, "paid");

  const result = await verifyPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  assert.equal(result.outcome, "paid");
  assert.equal(result.listing.status, "closed");
  assert.equal(ctx.provider.statusCalls.length, 1);
  assert.deepEqual(ctx.provider.statusCalls[0], {
    key: ctx.payment.invoiceId,
    keyType: "InvoiceId",
  });

  ctx.doubles.setNow("2026-12-20T10:15:00.000Z");
  const duplicate = await verifyPayment(
    { listingId: LISTING_ID, userId: "admin-h05", isAdmin: true },
    ctx.deps,
  );
  assert.equal(duplicate.outcome, "already_processed");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "closed");
  assert.equal(ctx.doubles.getClosures().length, 1);
  assert.equal(ctx.doubles.getPayments().length, 1);
});

test("H05 matrix: pending, failed and canceled keep listing active; repeated attempts can succeed later", async () => {
  const cases = [
    ["pending", "pending", "awaiting_payment"],
    ["failed", "failed", "payment_failed"],
    ["canceled", "canceled", "payment_canceled"],
  ];

  for (const [providerState, paymentStatus, closureStatus] of cases) {
    const ctx = await setup();
    ctx.provider.nextStatus = statusFor(ctx.payment, providerState);
    const payload = signedWebhook(ctx.payment, `WH-H05-${providerState}`);
    const result = await processWebhook(payload, ctx.deps);
    assert.equal(result.outcome, providerState, providerState);
    assert.equal(result.payment.status, paymentStatus, providerState);
    assert.equal(result.closure.status, closureStatus, providerState);
    assert.equal(result.listing.status, "approved", providerState);
    assertActiveState(ctx);

    if (providerState === "pending") continue;

    // A duplicate failure/cancel callback is idempotent and keeps state.
    const duplicate = await processWebhook(payload, ctx.deps);
    assert.equal(duplicate.outcome, "already_processed", providerState);
    assert.equal(duplicate.payment.status, paymentStatus, providerState);
    assert.equal(duplicate.closure.status, closureStatus, providerState);
    assertActiveState(ctx);

    // Repeated closure attempt after failure/cancel reuses the committed
    // commission snapshot and starts a fresh pending payment.
    const originalSnapshot = {
      amountMinor: ctx.doubles.getClosures()[0].commissionAmountMinor,
      version: ctx.doubles.getClosures()[0].commissionVersion,
    };
    const retry = await initiateSaleClosure(
      {
        listingId: LISTING_ID,
        userId: OWNER_ID,
        language: "en",
        payer: { name: "H05 Owner", email: "owner@example.com" },
      },
      ctx.deps,
    );
    assert.equal(retry.payment.status, "pending", providerState);
    assert.equal(retry.payment.amountMinor, originalSnapshot.amountMinor);
    assert.equal(retry.closure.status, "awaiting_payment", providerState);
    assert.equal(retry.closure.commissionVersion, originalSnapshot.version);
    assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
    const payments = ctx.doubles
      .getPayments()
      .filter((item) => item.listing === LISTING_ID);
    assert.equal(payments.length, 2, providerState);
    assert.equal(payments[0].status, paymentStatus);
    assert.equal(payments[1].status, "pending");
    assert.notEqual(payments[0].internalReference, payments[1].internalReference);

    // The second attempt can still be verified paid and closes once.
    ctx.provider.nextStatus = statusFor(retry.payment, "paid");
    const successPayload = signedWebhook(
      retry.payment,
      `WH-H05-RETRY-${providerState}`,
    );
    const paidResult = await processWebhook(successPayload, ctx.deps);
    assert.equal(paidResult.outcome, "paid", providerState);
    assert.equal(paidResult.payment._id, retry.payment._id);
    assert.equal(paidResult.closure.status, "closed", providerState);
    assert.equal(paidResult.listing.status, "closed", providerState);
    assert.equal(ctx.doubles.getListing(LISTING_ID).status, "closed");
    assert.equal(ctx.doubles.getClosures().length, 1);
    assert.equal(ctx.doubles.getPayments().length, 2);
  }
});

test("H05 matrix: invalid signatures are rejected before provider calls or state changes", async () => {
  const ctx = await setup();
  ctx.provider.nextStatus = statusFor(ctx.payment, "paid");
  const payload = signedWebhook(ctx.payment, "WH-H05-BAD-SIGNATURE");

  await assert.rejects(
    () =>
      processWebhook(
        { body: payload.body, signature: "invalid-signature" },
        ctx.deps,
      ),
    (error) =>
      error instanceof PaymentError &&
      error.code === "INVALID_WEBHOOK_SIGNATURE" &&
      error.status === 401,
  );
  assert.equal(ctx.provider.statusCalls.length, 0);
  assert.equal(ctx.doubles.getPayments()[0].status, "pending");
  assert.equal(ctx.doubles.getClosures()[0].status, "awaiting_payment");
  assertActiveState(ctx);
});

test("H05 matrix: wrong amount or currency is rejected without closing", async () => {
  const cases = [
    [
      "amount",
      (payment) => statusFor(payment, "paid", { amountMinor: payment.amountMinor + 1 }),
      "PAYMENT_AMOUNT_MISMATCH",
    ],
    [
      "currency",
      (payment) =>
        statusFor(payment, "paid", {
          currency: "KWD",
          currencyCandidates: ["KWD"],
        }),
      "PAYMENT_CURRENCY_MISMATCH",
    ],
  ];

  for (const [label, buildStatus, expectedCode] of cases) {
    const ctx = await setup();
    ctx.provider.nextStatus = buildStatus(ctx.payment);
    const payload = signedWebhook(ctx.payment, `WH-H05-WRONG-${label}`);
    await assert.rejects(
      () => processWebhook(payload, ctx.deps),
      (error) => error instanceof ClosureError && error.code === expectedCode,
    );
    assert.equal(ctx.doubles.getPayments()[0].status, "pending", label);
    assert.equal(
      ctx.doubles.getClosures()[0].status,
      "awaiting_payment",
      label,
    );
    assertActiveState(ctx);
  }
});
