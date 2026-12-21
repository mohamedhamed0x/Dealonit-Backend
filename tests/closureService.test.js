const test = require("node:test");
const assert = require("node:assert/strict");
const { createClosureTestDoubles } = require("./_closureFakes");
const {
  ClosureError,
  closeWithoutPayment,
  initiateSaleClosure,
  applyProviderStatus,
  getListingClosure,
  serializeClosure,
  serializePayment,
} = require("../services/closureService");

const LISTING_ID = "listing-1";
const OWNER_ID = "owner-1";

const setup = ({ commission = true, listing = {} } = {}) => {
  const doubles = createClosureTestDoubles();
  const provider = doubles.provider();
  let referenceCounter = 0;
  const deps = {
    Listing: doubles.Listing,
    ListingClosure: doubles.ListingClosure,
    Payment: doubles.Payment,
    CommissionSetting: doubles.CommissionSetting,
    myFatoorah: provider,
    generateReference: () => `PAY-TEST-${++referenceCounter}`,
    now: doubles.now,
  };
  doubles.addListing({
    _id: LISTING_ID,
    userId: OWNER_ID,
    status: "approved",
    title: "Used car for sale",
    ...listing,
  });
  if (commission) {
    doubles.addCommissionSetting({
      _id: "commission-1",
      amountMinor: 5050,
      currency: "SAR",
      version: 3,
      isActive: true,
    });
  }
  return { doubles, provider, deps };
};

const saleInput = (overrides = {}) => ({
  listingId: LISTING_ID,
  userId: OWNER_ID,
  language: "ar",
  payer: { name: "Ahmed Owner", email: "owner@example.com" },
  ...overrides,
});

const initPendingSale = async (ctx, overrides = {}) => {
  const result = await initiateSaleClosure(saleInput(overrides), ctx.deps);
  return result;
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

const assertClosureError = (error, code) => {
  assert.ok(error instanceof ClosureError, `expected ClosureError, got ${error}`);
  assert.equal(error.code, code);
  return true;
};

// ---------------- NO branch ----------------

test("NO closure closes a listing once without creating payment", async () => {
  const ctx = setup();
  const result = await closeWithoutPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );

  assert.equal(result.closure.closureType, "no_sale");
  assert.equal(result.closure.status, "closed");
  assert.ok(result.closure.closedAt instanceof Date);
  assert.equal(result.closure.commissionAmountMinor, null);
  assert.equal(result.listing.status, "closed");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "closed");
  assert.equal(ctx.doubles.getClosures().length, 1);
  assert.equal(ctx.doubles.getPayments().length, 0);
  assert.equal(ctx.provider.calls.length, 0);

  await assert.rejects(
    () =>
      closeWithoutPayment(
        { listingId: LISTING_ID, userId: OWNER_ID },
        ctx.deps,
      ),
    (error) => assertClosureError(error, "LISTING_ALREADY_CLOSED"),
  );
  assert.equal(ctx.doubles.getClosures().length, 1);
});

test("NO closure rejects non-owners, missing listings and non-active listings", async () => {
  const ctx = setup();
  await assert.rejects(
    () =>
      closeWithoutPayment(
        { listingId: "missing", userId: OWNER_ID },
        ctx.deps,
      ),
    (error) => assertClosureError(error, "LISTING_NOT_FOUND"),
  );
  await assert.rejects(
    () =>
      closeWithoutPayment(
        { listingId: LISTING_ID, userId: "attacker" },
        ctx.deps,
      ),
    (error) => assertClosureError(error, "NOT_OWNER"),
  );
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
  assert.equal(ctx.doubles.getClosures().length, 0);

  const pendingCtx = setup({ listing: { status: "pending" } });
  await assert.rejects(
    () =>
      closeWithoutPayment(
        { listingId: LISTING_ID, userId: OWNER_ID },
        pendingCtx.deps,
      ),
    (error) => assertClosureError(error, "LISTING_NOT_ACTIVE"),
  );
  await assert.rejects(
    () =>
      closeWithoutPayment(
        { listingId: LISTING_ID, userId: OWNER_ID },
        pendingCtx.deps,
      ),
    (error) => assertClosureError(error, "LISTING_NOT_ACTIVE"),
  );
  assert.equal(pendingCtx.doubles.getClosures().length, 0);
});

test("concurrent NO closure requests close exactly once", async () => {
  const ctx = setup();
  const results = await Promise.allSettled([
    closeWithoutPayment({ listingId: LISTING_ID, userId: OWNER_ID }, ctx.deps),
    closeWithoutPayment({ listingId: LISTING_ID, userId: OWNER_ID }, ctx.deps),
  ]);
  const fulfilled = results.filter((result) => result.status === "fulfilled");
  const rejected = results.filter((result) => result.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assertClosureError(rejected[0].reason, "LISTING_ALREADY_CLOSED");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "closed");
  assert.equal(ctx.doubles.getClosures().length, 1);
  assert.equal(ctx.doubles.getPayments().length, 0);
});

// ---------------- YES branch ----------------

test("YES closure rejects when commission is not configured", async () => {
  const ctx = setup({ commission: false });
  await assert.rejects(
    () => initiateSaleClosure(saleInput(), ctx.deps),
    (error) => assertClosureError(error, "COMMISSION_NOT_CONFIGURED"),
  );
  assert.equal(ctx.doubles.getClosures().length, 0);
  assert.equal(ctx.doubles.getPayments().length, 0);
  assert.equal(ctx.provider.calls.length, 0);
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
});

test("YES closure rejects when MyFatoorah is not configured without partial records", async () => {
  const ctx = setup();
  const deps = { ...ctx.deps, myFatoorah: null, env: {} };
  await assert.rejects(
    () => initiateSaleClosure(saleInput(), deps),
    (error) => assertClosureError(error, "PAYMENT_NOT_CONFIGURED"),
  );
  assert.equal(ctx.doubles.getClosures().length, 0);
  assert.equal(ctx.doubles.getPayments().length, 0);
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
});

test("YES closure snapshots commission and creates a pending payment without closing the listing", async () => {
  const ctx = setup();
  const result = await initPendingSale(ctx);

  assert.equal(result.closure.closureType, "sold");
  assert.equal(result.closure.status, "awaiting_payment");
  assert.equal(result.closure.commissionSetting, "commission-1");
  assert.equal(result.closure.commissionAmountMinor, 5050);
  assert.equal(result.closure.commissionCurrency, "SAR");
  assert.equal(result.closure.commissionVersion, 3);
  assert.equal(result.closure.closedAt, null);
  assert.equal(result.closure.lastPayment, result.payment._id);

  assert.equal(result.payment.status, "pending");
  assert.equal(result.payment.amountMinor, 5050);
  assert.equal(result.payment.currency, "SAR");
  assert.equal(result.payment.provider, "myfatoorah");
  assert.equal(result.payment.environment, "sandbox");
  assert.equal(result.payment.invoiceId, "invoice-1");
  assert.equal(
    result.payment.invoiceUrl,
    "https://checkout.myfatoorah.test/pay/1",
  );
  assert.equal(result.payment.internalReference, "PAY-TEST-1");
  assert.equal(result.listing.status, "approved");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");

  assert.equal(ctx.provider.calls.length, 1);
  assert.deepEqual(ctx.provider.calls[0], {
    amountMinor: 5050,
    customerName: "Ahmed Owner",
    customerEmail: "owner@example.com",
    customerReference: "PAY-TEST-1",
    language: "ar",
    userDefinedField: "PAY-TEST-1",
  });
  assert.equal(ctx.doubles.getPayments().length, 1);
  assert.equal(ctx.doubles.getClosures().length, 1);

  const serialized = serializePayment(result.payment);
  assert.equal(serialized.amountMinor, 5050);
  assert.equal(serialized.currency, "SAR");
  assert.equal(serializeClosure(result.closure).commissionVersion, 3);
});

test("YES closure rejects duplicate initiation while payment is pending", async () => {
  const ctx = setup();
  await initPendingSale(ctx);
  await assert.rejects(
    () => initiateSaleClosure(saleInput(), ctx.deps),
    (error) => assertClosureError(error, "CLOSURE_PAYMENT_PENDING"),
  );
  assert.equal(ctx.provider.calls.length, 1);
  assert.equal(ctx.doubles.getPayments().length, 1);
  assert.equal(ctx.doubles.getClosures().length, 1);
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
});

test("concurrent YES closure requests start exactly one payment", async () => {
  const ctx = setup();
  const results = await Promise.allSettled([
    initiateSaleClosure(saleInput(), ctx.deps),
    initiateSaleClosure(saleInput(), ctx.deps),
  ]);
  const fulfilled = results.filter((result) => result.status === "fulfilled");
  const rejected = results.filter((result) => result.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assertClosureError(rejected[0].reason, "CLOSURE_PAYMENT_PENDING");
  assert.equal(ctx.provider.calls.length, 1);
  assert.equal(ctx.doubles.getPayments().length, 1);
  assert.equal(ctx.doubles.getClosures().length, 1);
});

test("YES closure provider failure keeps listing active and allows a retry with the original snapshot", async () => {
  const ctx = setup();
  const providerError = new Error("Provider is down");
  providerError.code = "MYFATOORAH_HTTP_ERROR";
  ctx.provider.failNext = providerError;
  ctx.doubles.setNow("2026-12-20T09:05:00.000Z");

  await assert.rejects(
    () => initiateSaleClosure(saleInput(), ctx.deps),
    (error) => assertClosureError(error, "PAYMENT_INIT_FAILED"),
  );

  const failedPayments = ctx.doubles.getPayments();
  assert.equal(failedPayments.length, 1);
  assert.equal(failedPayments[0].status, "failed");
  assert.equal(failedPayments[0].failureCode, "MYFATOORAH_HTTP_ERROR");
  assert.equal(failedPayments[0].failureReason, "Provider is down");
  assert.ok(failedPayments[0].failedAt instanceof Date);
  const failedClosure = ctx.doubles.getClosures()[0];
  assert.equal(failedClosure.status, "payment_failed");
  assert.equal(failedClosure.lastPayment, failedPayments[0]._id);
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");

  // Commission changes while the failed attempt is retried.
  ctx.doubles.addCommissionSetting({
    _id: "commission-2",
    amountMinor: 9900,
    currency: "SAR",
    version: 4,
    isActive: true,
  });
  ctx.doubles.setNow("2026-12-20T09:10:00.000Z");
  const retry = await initiateSaleClosure(saleInput(), ctx.deps);

  assert.equal(retry.closure.status, "awaiting_payment");
  assert.equal(retry.closure.commissionAmountMinor, 5050);
  assert.equal(retry.closure.commissionVersion, 3);
  assert.equal(retry.closure.commissionSetting, "commission-1");
  assert.equal(retry.payment.amountMinor, 5050);
  assert.equal(retry.payment.status, "pending");
  assert.equal(retry.payment.internalReference, "PAY-TEST-2");
  assert.equal(ctx.provider.calls.length, 2);
  assert.equal(ctx.provider.calls[1].amountMinor, 5050);
  assert.equal(ctx.doubles.getPayments().length, 2);
  assert.equal(ctx.doubles.getClosures().length, 1);
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
});

// ---------------- Provider status application ----------------

test("verified paid status closes the listing and closure once and is idempotent", async () => {
  const ctx = setup();
  const started = await initPendingSale(ctx);
  ctx.doubles.setNow("2026-12-20T09:20:00.000Z");

  const paid = await applyProviderStatus(
    {
      paymentId: started.payment._id,
      providerStatus: paidStatusFor(started.payment),
      source: { webhookReference: "WH-1", webhookReceivedAt: new Date("2026-12-20T09:21:00.000Z") },
    },
    ctx.deps,
  );

  assert.equal(paid.outcome, "paid");
  assert.equal(paid.payment.status, "paid");
  assert.ok(paid.payment.paidAt instanceof Date);
  assert.equal(paid.payment.paymentId, "mf-payment-1");
  assert.equal(paid.payment.method, "VISA/MASTER");
  assert.equal(paid.payment.transactionReference, "ref-1");
  assert.equal(paid.payment.trackId, "track-1");
  assert.equal(paid.payment.webhookEventReference, "WH-1");
  assert.equal(paid.closure.status, "closed");
  assert.ok(paid.closure.closedAt instanceof Date);
  assert.equal(paid.closure.commissionAmountMinor, 5050);
  assert.equal(paid.listing.status, "closed");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "closed");
  assert.equal(ctx.doubles.getClosures().length, 1);
  assert.equal(ctx.doubles.getPayments().length, 1);

  const paidAt = paid.payment.paidAt;
  ctx.doubles.setNow("2026-12-20T09:30:00.000Z");
  const duplicate = await applyProviderStatus(
    {
      paymentId: started.payment._id,
      providerStatus: paidStatusFor(started.payment),
    },
    ctx.deps,
  );
  assert.equal(duplicate.outcome, "already_processed");
  assert.equal(duplicate.payment.status, "paid");
  assert.deepEqual(duplicate.payment.paidAt, paidAt);
  assert.equal(duplicate.closure.status, "closed");
  assert.equal(ctx.doubles.getPayments().length, 1);
  assert.equal(ctx.doubles.getClosures().length, 1);
});

test("paid status with mismatched amount, currency or reference is rejected without state changes", async () => {
  const ctx = setup();
  const started = await initPendingSale(ctx);

  const cases = [
    [{ amountMinor: 5000 }, "PAYMENT_AMOUNT_MISMATCH"],
    [{ currency: "KWD", currencyCandidates: ["KWD"] }, "PAYMENT_CURRENCY_MISMATCH"],
    [{ currency: "", currencyCandidates: [] }, "PAYMENT_CURRENCY_MISMATCH"],
    [{ invoiceId: "invoice-other" }, "PAYMENT_REFERENCE_MISMATCH"],
    [{ invoiceId: null }, "PAYMENT_REFERENCE_MISMATCH"],
    [{ customerReference: "PAY-OTHER" }, "PAYMENT_REFERENCE_MISMATCH"],
    [{ amountMinor: null }, "PAYMENT_AMOUNT_MISMATCH"],
  ];

  for (const [overrides, expectedCode] of cases) {
    await assert.rejects(
      () =>
        applyProviderStatus(
          {
            paymentId: started.payment._id,
            providerStatus: paidStatusFor(started.payment, overrides),
          },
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

test("pending status keeps payment pending, closure awaiting payment and listing active", async () => {
  const ctx = setup();
  const started = await initPendingSale(ctx);
  ctx.doubles.setNow("2026-12-20T09:25:00.000Z");

  const result = await applyProviderStatus(
    {
      paymentId: started.payment._id,
      providerStatus: {
        invoiceId: started.payment.invoiceId,
        status: "pending",
        amountMinor: 5050,
        currency: "SAR",
        currencyCandidates: ["SAR"],
        customerReference: started.payment.internalReference,
        transactions: [
          {
            status: "failed",
            errorCode: "MF002",
            error: "Insufficient funds",
          },
        ],
      },
    },
    ctx.deps,
  );

  assert.equal(result.outcome, "pending");
  assert.equal(result.payment.status, "pending");
  assert.equal(result.payment.failureCode, "MF002");
  assert.equal(result.payment.failureReason, "Insufficient funds");
  assert.equal(result.payment.invoiceId, started.payment.invoiceId);
  assert.equal(result.payment.paymentId, null);
  assert.ok(result.payment.lastVerifiedAt instanceof Date);
  assert.equal(ctx.doubles.getClosures()[0].status, "awaiting_payment");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
});

test("canceled status cancels payment and closure while keeping the listing active", async () => {
  const ctx = setup();
  const started = await initPendingSale(ctx);
  const result = await applyProviderStatus(
    {
      paymentId: started.payment._id,
      providerStatus: {
        invoiceId: started.payment.invoiceId,
        status: "canceled",
        amountMinor: 5050,
        currency: "SAR",
        currencyCandidates: ["SAR"],
      },
    },
    ctx.deps,
  );

  assert.equal(result.outcome, "canceled");
  assert.equal(result.payment.status, "canceled");
  assert.ok(result.payment.canceledAt instanceof Date);
  assert.equal(result.closure.status, "payment_canceled");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");

  const duplicate = await applyProviderStatus(
    {
      paymentId: started.payment._id,
      providerStatus: { status: "canceled", invoiceId: started.payment.invoiceId },
    },
    ctx.deps,
  );
  assert.equal(duplicate.outcome, "already_processed");
  assert.equal(ctx.doubles.getPayments()[0].status, "canceled");
});

test("failed status fails payment and closure while keeping the listing active", async () => {
  const ctx = setup();
  const started = await initPendingSale(ctx);
  const result = await applyProviderStatus(
    {
      paymentId: started.payment._id,
      providerStatus: {
        invoiceId: started.payment.invoiceId,
        status: "failed",
        transactions: [
          { status: "failed", errorCode: "MF002", error: "Card declined" },
        ],
      },
    },
    ctx.deps,
  );

  assert.equal(result.outcome, "failed");
  assert.equal(result.payment.status, "failed");
  assert.equal(result.payment.failureCode, "MF002");
  assert.equal(result.payment.failureReason, "Card declined");
  assert.ok(result.payment.failedAt instanceof Date);
  assert.equal(result.closure.status, "payment_failed");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
  assert.equal(result.closure.closedAt, null);

  await assert.rejects(
    () =>
      applyProviderStatus(
        {
          paymentId: started.payment._id,
          providerStatus: paidStatusFor(started.payment),
        },
        ctx.deps,
      ),
    (error) => assertClosureError(error, "PAYMENT_STATE_CONFLICT"),
  );
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
});

test("expired and unknown provider statuses are handled safely", async () => {
  const ctx = setup();
  const started = await initPendingSale(ctx);
  const expired = await applyProviderStatus(
    {
      paymentId: started.payment._id,
      providerStatus: { status: "expired", invoiceId: started.payment.invoiceId },
    },
    ctx.deps,
  );
  assert.equal(expired.outcome, "failed");
  assert.equal(expired.payment.status, "failed");
  assert.equal(expired.payment.failureCode, "EXPIRED");
  assert.equal(expired.closure.status, "payment_failed");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");

  await assert.rejects(
    () =>
      applyProviderStatus(
        { paymentId: started.payment._id, providerStatus: { status: "unknown" } },
        ctx.deps,
      ),
    (error) => assertClosureError(error, "INVALID_PAYMENT_STATUS"),
  );
  await assert.rejects(
    () =>
      applyProviderStatus(
        { paymentId: "missing-payment", providerStatus: { status: "paid" } },
        ctx.deps,
      ),
    (error) => assertClosureError(error, "PAYMENT_NOT_FOUND"),
  );
});

test("getListingClosure returns closure and payment to owner or admin only", async () => {
  const ctx = setup();
  const started = await initPendingSale(ctx);

  const ownerResult = await getListingClosure(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  assert.equal(ownerResult.closure._id, started.closure._id);
  assert.equal(ownerResult.payment._id, started.payment._id);

  const adminResult = await getListingClosure(
    { listingId: LISTING_ID, userId: "admin-1", isAdmin: true },
    ctx.deps,
  );
  assert.equal(adminResult.payment.status, "pending");

  await assert.rejects(
    () =>
      getListingClosure(
        { listingId: LISTING_ID, userId: "other-user" },
        ctx.deps,
      ),
    (error) => assertClosureError(error, "NOT_OWNER"),
  );
  await assert.rejects(
    () =>
      getListingClosure(
        { listingId: "listing-without-closure", userId: OWNER_ID },
        ctx.deps,
      ),
    (error) => assertClosureError(error, "CLOSURE_NOT_FOUND"),
  );
});
