const test = require("node:test");
const assert = require("node:assert/strict");
const { createClosureTestDoubles } = require("./_closureFakes");
const {
  ClosureError,
  closeWithoutPayment,
  initiateSaleClosure,
  applyProviderStatus,
  getListingClosure,
} = require("../services/closureService");

const LISTING_ID = "listing-1";
const OWNER_ID = "owner-1";
const OTHER_ID = "owner-2";

const setup = ({ listing = {}, commission = true } = {}) => {
  const doubles = createClosureTestDoubles();
  const provider = doubles.provider();
  let referenceCounter = 0;
  const deps = {
    Listing: doubles.Listing,
    ListingClosure: doubles.ListingClosure,
    Payment: doubles.Payment,
    CommissionSetting: doubles.CommissionSetting,
    myFatoorah: provider,
    generateReference: () => `SALE-TEST-${++referenceCounter}`,
    now: doubles.now,
  };
  doubles.addListing({
    _id: LISTING_ID,
    userId: OWNER_ID,
    title: "Post-sale listing",
    price: 25000,
    status: "approved",
    pricingModel: "POST_SALE_COMMISSION",
    amanahAcknowledged: true,
    amanahAcknowledgedAt: new Date("2026-12-01T09:00:00.000Z"),
    amanahAcknowledgementVersion: "amanah-v1",
    activatedAt: null,
    expiresAt: null,
    prepaidPayment: null,
    ...listing,
  });
  if (commission) {
    doubles.addCommissionSetting({
      _id: "commission-1",
      amountMinor: 5050,
      currency: "SAR",
      version: 1,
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
  salePrice: "1500.50",
  saleConfirmed: true,
  ...overrides,
});

const paidStatus = (payment, overrides = {}) => ({
  invoiceId: payment.invoiceId,
  status: "paid",
  amountMinor: payment.amountMinor,
  amountMajor: payment.amountMinor / 100,
  currency: "SAR",
  currencyCandidates: ["SAR"],
  customerReference: payment.internalReference,
  paymentId: `mf-${payment._id}`,
  transactionStatus: "success",
  transactions: [
    {
      paymentId: `mf-${payment._id}`,
      status: "success",
      paymentGateway: "MADA",
      trackId: "track-1",
      referenceId: "ref-1",
      amountMajor: payment.amountMinor / 100,
      currency: "SAR",
    },
  ],
  ...overrides,
});

const assertCode = (error, code) => {
  assert.ok(error instanceof ClosureError, `expected ClosureError, got ${error}`);
  assert.equal(error.code, code);
  return true;
};

test("POST_SALE commission closure computes 1% of actual sale price in halalas and ignores fixed commission settings", async () => {
  const ctx = setup();
  const result = await initiateSaleClosure(saleInput(), ctx.deps);

  assert.equal(result.paymentRequired, true);
  const closure = result.closure;
  assert.equal(closure.closureType, "sold");
  assert.equal(closure.status, "awaiting_payment");
  assert.equal(closure.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(closure.actualSalePriceMinor, 150050);
  assert.equal(closure.commissionRatePercent, 1);
  // 150050 * 1% = 1500.5 -> half-up 1501 halalas (15.01 SAR)
  assert.equal(closure.commissionAmountMinor, 1501);
  assert.equal(closure.minimumCommissionApplied, false);
  assert.equal(closure.commissionCurrency, "SAR");
  assert.equal(closure.commissionSetting, null);
  assert.equal(closure.commissionVersion, null);

  const payment = result.payment;
  assert.equal(payment.status, "pending");
  assert.equal(payment.currency, "SAR");
  assert.equal(payment.amountMinor, 1501);
  assert.equal(payment.salePriceMinor, 150050);
  assert.equal(payment.commissionRatePercent, 1);
  assert.equal(payment.commissionAmountMinor, 1501);
  assert.equal(payment.minimumCommissionApplied, false);
  assert.equal(payment.paymentPurpose, "SALE_COMMISSION");
  assert.equal(payment.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(payment.activeAttempt, true);
  assert.equal(String(payment.closure), String(closure._id));
  assert.equal(String(payment.listing), LISTING_ID);
  assert.equal(String(payment.user), OWNER_ID);
  assert.equal(payment.invoiceId, "invoice-1");

  assert.equal(ctx.provider.calls.length, 1);
  assert.equal(ctx.provider.calls[0].amountMinor, 1501);
  assert.equal(ctx.provider.calls[0].customerReference, payment.internalReference);

  // Listing remains open and visible until the commission payment is verified.
  const listing = ctx.doubles.getListing(LISTING_ID);
  assert.equal(listing.status, "approved");
  assert.equal(ctx.doubles.getPayments().length, 1);
});

test("POST_SALE closure requires stored Amanah acknowledgement", async () => {
  for (const listing of [
    { amanahAcknowledged: false },
    { amanahAcknowledged: undefined },
  ]) {
    const ctx = setup({ listing });
    await assert.rejects(
      () => initiateSaleClosure(saleInput(), ctx.deps),
      (error) => assertCode(error, "AMANAH_ACKNOWLEDGEMENT_REQUIRED"),
    );
    assert.equal(ctx.doubles.getClosures().length, 0);
    assert.equal(ctx.doubles.getPayments().length, 0);
    assert.equal(ctx.provider.calls.length, 0);
  }
});

test("POST_SALE closure requires explicit confirmation and a positive SAR sale price", async () => {
  const unconfirmed = setup();
  for (const saleConfirmed of [undefined, false, "true", 1]) {
    await assert.rejects(
      () => initiateSaleClosure(saleInput({ saleConfirmed }), unconfirmed.deps),
      (error) => assertCode(error, "SALE_CONFIRMATION_REQUIRED"),
      String(saleConfirmed),
    );
  }
  assert.equal(unconfirmed.doubles.getClosures().length, 0);
  assert.equal(unconfirmed.provider.calls.length, 0);

  const missing = setup();
  for (const salePrice of [undefined, null, "", "   "]) {
    await assert.rejects(
      () => initiateSaleClosure(saleInput({ salePrice }), missing.deps),
      (error) => assertCode(error, "SALE_PRICE_REQUIRED"),
      String(salePrice),
    );
  }
  assert.equal(missing.doubles.getClosures().length, 0);
  assert.equal(missing.provider.calls.length, 0);

  const invalid = setup();
  for (const salePrice of [
    "0",
    "-100",
    "abc",
    "10.123",
    "1,500",
    0,
    -5,
  ]) {
    await assert.rejects(
      () => initiateSaleClosure(saleInput({ salePrice }), invalid.deps),
      (error) => assertCode(error, "SALE_PRICE_INVALID"),
      String(salePrice),
    );
  }
  assert.equal(invalid.doubles.getClosures().length, 0);
  assert.equal(invalid.doubles.getPayments().length, 0);
});

test("POST_SALE commission is clamped to the 1 SAR minimum and flags only raw amounts below 1 SAR", async () => {
  for (const [salePrice, expectedCommission, expectedMinimumApplied] of [
    ["0.49", 100, true],
    ["50.00", 100, true],
    ["99.49", 100, true],
    ["99.50", 100, false],
    ["100.00", 100, false],
    ["150.00", 150, false],
  ]) {
    const ctx = setup();
    const result = await initiateSaleClosure(
      saleInput({ salePrice }),
      ctx.deps,
    );
    assert.equal(
      result.closure.commissionAmountMinor,
      expectedCommission,
      `closure ${salePrice}`,
    );
    assert.equal(
      result.payment.amountMinor,
      expectedCommission,
      `payment ${salePrice}`,
    );
    assert.equal(
      result.payment.commissionAmountMinor,
      expectedCommission,
      `payment commission ${salePrice}`,
    );
    assert.equal(
      result.closure.minimumCommissionApplied,
      expectedMinimumApplied,
      `closure flag ${salePrice}`,
    );
    assert.equal(
      result.payment.minimumCommissionApplied,
      expectedMinimumApplied,
      `payment flag ${salePrice}`,
    );
    assert.equal(
      ctx.provider.calls[0].amountMinor,
      expectedCommission,
      `invoice amount ${salePrice}`,
    );
  }
});

test("retry of a legacy failed POST_SALE closure below the minimum recomputes 1 SAR from the immutable sale price", async () => {
  const ctx = setup();
  await ctx.doubles.ListingClosure.create({
    listing: LISTING_ID,
    user: OWNER_ID,
    closureType: "sold",
    status: "payment_failed",
    pricingModel: "POST_SALE_COMMISSION",
    actualSalePriceMinor: 49,
    commissionRatePercent: 1,
    commissionAmountMinor: 1,
    commissionCurrency: "SAR",
    commissionSetting: null,
    commissionVersion: null,
  });

  const retry = await initiateSaleClosure(
    saleInput({ salePrice: "0.49" }),
    ctx.deps,
  );
  assert.equal(retry.closure.actualSalePriceMinor, 49);
  assert.equal(retry.closure.commissionAmountMinor, 100);
  assert.equal(retry.closure.minimumCommissionApplied, true);
  assert.equal(retry.payment.amountMinor, 100);
  assert.equal(retry.payment.commissionAmountMinor, 100);
  assert.equal(retry.payment.minimumCommissionApplied, true);
  assert.equal(ctx.provider.calls[0].amountMinor, 100);
});

test("POST_SALE closure rejects duplicate attempts while payment is awaiting or pending", async () => {
  const ctx = setup();
  const first = await initiateSaleClosure(saleInput(), ctx.deps);
  await assert.rejects(
    () => initiateSaleClosure(saleInput(), ctx.deps),
    (error) => assertCode(error, "CLOSURE_PAYMENT_PENDING"),
  );
  assert.equal(ctx.doubles.getClosures().length, 1);
  assert.equal(ctx.doubles.getPayments().length, 1);
  assert.equal(ctx.provider.calls.length, 1);
  assert.equal(ctx.doubles.getClosures()[0]._id, first.closure._id);
});

test("failed POST_SALE payment keeps listing open, preserves record and retries with immutable price snapshot", async () => {
  const ctx = setup();
  const first = await initiateSaleClosure(saleInput(), ctx.deps);
  const failed = await applyProviderStatus(
    {
      paymentId: first.payment._id,
      providerStatus: {
        status: "failed",
        invoiceId: first.payment.invoiceId,
        failureReason: "Insufficient funds",
      },
    },
    ctx.deps,
  );
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.payment.status, "failed");
  assert.equal(failed.payment.activeAttempt, false);
  assert.ok(failed.payment.failedAt instanceof Date);
  assert.equal(failed.closure.status, "payment_failed");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");

  // Retrying with a different sale price is rejected and keeps snapshot intact.
  await assert.rejects(
    () =>
      initiateSaleClosure(
        saleInput({ salePrice: "2000", salePriceMinor: 200000 }),
        ctx.deps,
      ),
    (error) => assertCode(error, "SALE_PRICE_MISMATCH"),
  );
  assert.equal(ctx.doubles.getPayments().length, 1);

  // Retry without repeating the price uses the stored sale declaration snapshot.
  await assert.rejects(
    () =>
      initiateSaleClosure(
        saleInput({ salePrice: undefined, saleConfirmed: false }),
        ctx.deps,
      ),
    (error) => assertCode(error, "SALE_CONFIRMATION_REQUIRED"),
  );
  assert.equal(ctx.doubles.getClosures()[0].status, "payment_failed");

  const retry = await initiateSaleClosure(
    saleInput({ salePrice: undefined }),
    ctx.deps,
  );
  assert.equal(retry.closure._id, first.closure._id);
  assert.equal(retry.closure.status, "awaiting_payment");
  assert.equal(retry.closure.actualSalePriceMinor, 150050);
  assert.equal(retry.closure.commissionAmountMinor, 1501);
  assert.equal(retry.closure.minimumCommissionApplied, false);
  assert.notEqual(retry.payment._id, first.payment._id);
  assert.equal(retry.payment.amountMinor, 1501);
  assert.equal(retry.payment.salePriceMinor, 150050);
  assert.equal(retry.payment.commissionAmountMinor, 1501);
  assert.equal(ctx.doubles.getPayments().length, 2);
  assert.equal(ctx.provider.calls.length, 2);
  assert.equal(
    ctx.doubles.getPayments().filter((payment) => payment.status === "failed")
      .length,
    1,
  );

  const paid = await applyProviderStatus(
    {
      paymentId: retry.payment._id,
      providerStatus: paidStatus(retry.payment),
    },
    ctx.deps,
  );
  assert.equal(paid.outcome, "paid");
  assert.equal(paid.payment.status, "paid");
  assert.equal(paid.closure.status, "closed");
  assert.ok(paid.closure.closedAt instanceof Date);
  assert.equal(paid.closure.actualSalePriceMinor, 150050);
  assert.equal(paid.closure.commissionRatePercent, 1);
  assert.equal(paid.closure.commissionAmountMinor, 1501);
  assert.equal(paid.closure.minimumCommissionApplied, false);
  assert.equal(paid.listing.status, "closed");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "closed");
  assert.equal(ctx.doubles.getPayments().length, 2);
});

test("canceled POST_SALE payment keeps listing open and allows retry", async () => {
  const ctx = setup();
  const first = await initiateSaleClosure(saleInput(), ctx.deps);
  const canceled = await applyProviderStatus(
    {
      paymentId: first.payment._id,
      providerStatus: {
        status: "canceled",
        invoiceId: first.payment.invoiceId,
      },
    },
    ctx.deps,
  );
  assert.equal(canceled.outcome, "canceled");
  assert.equal(canceled.payment.status, "canceled");
  assert.ok(canceled.payment.canceledAt instanceof Date);
  assert.equal(canceled.closure.status, "payment_canceled");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");

  const retry = await initiateSaleClosure(saleInput(), ctx.deps);
  assert.equal(retry.closure._id, first.closure._id);
  assert.equal(retry.closure.status, "awaiting_payment");
  assert.notEqual(retry.payment._id, first.payment._id);
  assert.equal(ctx.doubles.getPayments().length, 2);
});

test("payment provider failure during POST_SALE initiation leaves listing open and records retryable failure", async () => {
  const ctx = setup();
  ctx.provider.failNext = new Error("Provider unavailable");
  await assert.rejects(
    () => initiateSaleClosure(saleInput(), ctx.deps),
    (error) => assertCode(error, "PAYMENT_INIT_FAILED"),
  );
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
  const failedPayment = ctx.doubles.getPayments()[0];
  assert.equal(failedPayment.status, "failed");
  assert.equal(failedPayment.activeAttempt, false);
  assert.equal(ctx.doubles.getClosures()[0].status, "payment_failed");

  const retry = await initiateSaleClosure(saleInput(), ctx.deps);
  assert.equal(retry.payment.status, "pending");
  assert.equal(ctx.doubles.getPayments().length, 2);
  assert.equal(ctx.doubles.getClosures().length, 1);
});

test("pending POST_SALE payment keeps closure awaiting payment and listing open", async () => {
  const ctx = setup();
  const initiated = await initiateSaleClosure(saleInput(), ctx.deps);
  const applied = await applyProviderStatus(
    {
      paymentId: initiated.payment._id,
      providerStatus: {
        status: "pending",
        invoiceId: initiated.payment.invoiceId,
      },
    },
    ctx.deps,
  );
  assert.equal(applied.outcome, "pending");
  assert.equal(applied.payment.status, "pending");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
  assert.equal(ctx.doubles.getClosures()[0].status, "awaiting_payment");
});

test("paid verification closes POST_SALE listing and duplicate notifications are idempotent", async () => {
  const ctx = setup();
  const initiated = await initiateSaleClosure(saleInput(), ctx.deps);
  const paid = await applyProviderStatus(
    {
      paymentId: initiated.payment._id,
      providerStatus: paidStatus(initiated.payment),
      source: { webhookReference: "evt-1", webhookReceivedAt: ctx.doubles.now() },
    },
    ctx.deps,
  );
  assert.equal(paid.outcome, "paid");
  assert.equal(paid.payment.webhookEventReference, "evt-1");
  assert.equal(paid.payment.transactionReference, "ref-1");
  assert.equal(paid.listing.status, "closed");

  const duplicate = await applyProviderStatus(
    {
      paymentId: initiated.payment._id,
      providerStatus: paidStatus(initiated.payment),
    },
    ctx.deps,
  );
  assert.equal(duplicate.outcome, "already_processed");
  assert.equal(duplicate.listing.status, "closed");
  assert.equal(duplicate.closure.status, "closed");
  assert.equal(ctx.doubles.getClosures().length, 1);
  assert.equal(ctx.doubles.getPayments().length, 1);
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "closed");
});

test("paid POST_SALE verification rejects amount, currency and reference mismatches without closing", async () => {
  const cases = [
    [{ amountMinor: 1500, amountMajor: 15 }, "PAYMENT_AMOUNT_MISMATCH"],
    [{ currency: "USD", currencyCandidates: ["USD"] }, "PAYMENT_CURRENCY_MISMATCH"],
    [{ invoiceId: "wrong-invoice" }, "PAYMENT_REFERENCE_MISMATCH"],
    [{ customerReference: "WRONG" }, "PAYMENT_REFERENCE_MISMATCH"],
  ];
  for (const [overrides, expectedCode] of cases) {
    const ctx = setup();
    const initiated = await initiateSaleClosure(saleInput(), ctx.deps);
    await assert.rejects(
      () =>
        applyProviderStatus(
          {
            paymentId: initiated.payment._id,
            providerStatus: paidStatus(initiated.payment, overrides),
          },
          ctx.deps,
        ),
      (error) => assertCode(error, expectedCode),
      JSON.stringify(overrides),
    );
    assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
    assert.equal(ctx.doubles.getClosures()[0].status, "awaiting_payment");
    assert.equal(ctx.doubles.getPayments()[0].status, "pending");
  }
});

test("closing a POST_SALE listing as not sold closes it without payment or commission", async () => {
  const ctx = setup();
  const closed = await closeWithoutPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  assert.equal(closed.closure.closureType, "no_sale");
  assert.equal(closed.closure.status, "closed");
  assert.equal(closed.closure.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(closed.closure.actualSalePriceMinor ?? null, null);
  assert.equal(closed.closure.commissionAmountMinor ?? null, null);
  assert.equal(closed.listing.status, "closed");
  assert.equal(ctx.doubles.getPayments().length, 0);
  assert.equal(ctx.provider.calls.length, 0);

  await assert.rejects(
    () => initiateSaleClosure(saleInput(), ctx.deps),
    (error) => assertCode(error, "LISTING_ALREADY_CLOSED"),
  );
  assert.equal(ctx.doubles.getPayments().length, 0);
});

test("POST_SALE closure enforces ownership while admin can inspect closure state", async () => {
  const ctx = setup();
  await assert.rejects(
    () => initiateSaleClosure(saleInput({ userId: OTHER_ID }), ctx.deps),
    (error) => assertCode(error, "NOT_OWNER"),
  );
  assert.equal(ctx.doubles.getClosures().length, 0);

  const initiated = await initiateSaleClosure(saleInput(), ctx.deps);
  const ownerView = await getListingClosure(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  assert.equal(ownerView.closure._id, initiated.closure._id);
  assert.equal(ownerView.payment._id, initiated.payment._id);
  assert.equal(ownerView.listing.pricingModel, "POST_SALE_COMMISSION");

  await assert.rejects(
    () =>
      getListingClosure(
        { listingId: LISTING_ID, userId: OTHER_ID },
        ctx.deps,
      ),
    (error) => assertCode(error, "NOT_OWNER"),
  );

  const adminView = await getListingClosure(
    { listingId: LISTING_ID, userId: "admin-1", isAdmin: true },
    ctx.deps,
  );
  assert.equal(adminView.closure._id, initiated.closure._id);
});

test("legacy listings without pricingModel keep the historical fixed-commission closure flow", async () => {
  const ctx = setup({
    listing: {
      pricingModel: undefined,
      amanahAcknowledged: undefined,
      amanahAcknowledgedAt: undefined,
    },
  });
  // Legacy listings ignore the new fields and continue using the active setting.
  const result = await initiateSaleClosure(
    saleInput({ salePrice: undefined, saleConfirmed: undefined }),
    ctx.deps,
  );
  assert.equal(result.closure.pricingModel, undefined);
  assert.equal(result.closure.commissionAmountMinor, 5050);
  assert.equal(result.closure.commissionSetting, "commission-1");
  assert.equal(result.closure.commissionVersion, 1);
  assert.equal(result.payment.amountMinor, 5050);
  assert.equal(result.payment.paymentPurpose, undefined);
  assert.equal(result.closure.actualSalePriceMinor ?? null, null);
  assert.equal(result.closure.minimumCommissionApplied ?? null, null);
  assert.equal(result.payment.minimumCommissionApplied ?? null, null);
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
});
