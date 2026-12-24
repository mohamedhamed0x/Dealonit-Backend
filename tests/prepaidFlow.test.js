const test = require("node:test");
const assert = require("node:assert/strict");
const { createClosureTestDoubles } = require("./_closureFakes");
const {
  ClosureError,
  closeWithoutPayment,
  initiatePrepaidPayment,
  initiateSaleClosure,
  applyProviderStatus,
  getListingPaymentState,
} = require("../services/closureService");
const { buildPrepaidPricingSnapshot } = require("../utils/pricing");

const LISTING_ID = "listing-1";
const OWNER_ID = "owner-1";
const OTHER_ID = "owner-2";

const setNow = (doubles, value) => doubles.setNow(value);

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
    generateReference: () => `PREPAID-TEST-${++referenceCounter}`,
    now: doubles.now,
  };
  doubles.addListing({
    _id: LISTING_ID,
    userId: OWNER_ID,
    title: "Prepaid listing",
    price: 1000,
    status: "pending",
    pricingModel: "PREPAID",
    prepaidPricing: { ...buildPrepaidPricingSnapshot() },
    activatedAt: null,
    expiresAt: null,
    prepaidPayment: null,
    createdAt: new Date("2026-12-01T09:00:00.000Z"),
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
      paymentGateway: "VISA/MASTER",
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

test("prepaid listing creation snapshot keeps base, VAT and total separate", () => {
  const snapshot = { ...buildPrepaidPricingSnapshot() };
  assert.equal(snapshot.baseAmountMinor, 10000);
  assert.equal(snapshot.vatRatePercent, 15);
  assert.equal(snapshot.vatAmountMinor, 1500);
  assert.equal(snapshot.totalAmountMinor, 11500);
  assert.equal(snapshot.totalAmountMinor, 11500, "must not charge VAT twice (13225)");
  assert.equal(snapshot.currency, "SAR");
  assert.equal(snapshot.paidDays + snapshot.freeDays, 100);
});

test("initiating prepaid payment creates a linked SAR 115 MyFatoorah payment and keeps listing unpublished", async () => {
  const ctx = setup();
  const result = await initiatePrepaidPayment(
    { listingId: LISTING_ID, userId: OWNER_ID, language: "ar" },
    ctx.deps,
  );

  assert.equal(result.reused, false);
  assert.equal(result.closure, null);
  const payment = result.payment;
  assert.equal(payment.status, "pending");
  assert.equal(payment.provider, "myfatoorah");
  assert.equal(payment.environment, "sandbox");
  assert.equal(payment.paymentPurpose, "LISTING_ACTIVATION");
  assert.equal(payment.pricingModel, "PREPAID");
  assert.equal(payment.amountMinor, 11500);
  assert.equal(payment.baseAmountMinor, 10000);
  assert.equal(payment.vatRatePercent, 15);
  assert.equal(payment.vatAmountMinor, 1500);
  assert.equal(payment.currency, "SAR");
  assert.equal(payment.activeAttempt, true);
  assert.equal(payment.closure, null);
  assert.equal(payment.invoiceId, "invoice-1");
  assert.ok(payment.invoiceUrl.startsWith("https://checkout.myfatoorah.test/"));

  assert.equal(ctx.provider.calls.length, 1);
  assert.equal(ctx.provider.calls[0].amountMinor, 11500);

  const listing = ctx.doubles.getListing(LISTING_ID);
  assert.equal(listing.status, "pending");
  assert.equal(listing.activatedAt, null);
  assert.equal(listing.expiresAt, null);
  assert.equal(ctx.doubles.getPayments().length, 1);
  assert.equal(ctx.doubles.getClosures().length, 0);
});

test("repeating prepaid payment initiation while pending reuses the same invoice without duplicates", async () => {
  const ctx = setup();
  const first = await initiatePrepaidPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  const second = await initiatePrepaidPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.equal(second.payment._id, first.payment._id);
  assert.equal(second.invoiceUrl, first.invoiceUrl);
  assert.equal(ctx.provider.calls.length, 1);
  assert.equal(ctx.doubles.getPayments().length, 1);
});

test("prepaid payment initiation rejects listings priced below 10 SAR", async () => {
  for (const price of ["9.99", 9.99, 0, null]) {
    const ctx = setup({ listing: { price } });
    await assert.rejects(
      () =>
        initiatePrepaidPayment(
          { listingId: LISTING_ID, userId: OWNER_ID },
          ctx.deps,
        ),
      (error) => assertCode(error, "PRODUCT_PRICE_BELOW_MINIMUM"),
      String(price),
    );
    assert.equal(ctx.doubles.getPayments().length, 0);
    assert.equal(ctx.provider.calls.length, 0);
  }
  const tenSar = setup({ listing: { price: 10 } });
  const created = await initiatePrepaidPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    tenSar.deps,
  );
  assert.equal(created.payment.amountMinor, 11500);
});

test("verified paid prepaid payment still activates an existing legacy low-price pending listing", async () => {
  const ctx = setup({ listing: { price: 9.99, status: "pending" } });
  const payment = await ctx.doubles.Payment.create({
    user: OWNER_ID,
    listing: LISTING_ID,
    closure: null,
    paymentPurpose: "LISTING_ACTIVATION",
    pricingModel: "PREPAID",
    internalReference: "PREPAID-LEGACY-LOW-PRICE",
    provider: "myfatoorah",
    environment: "sandbox",
    amountMinor: 11500,
    currency: "SAR",
    status: "pending",
    invoiceId: "invoice-legacy-low-price",
    invoiceUrl: "https://checkout.myfatoorah.test/pay/legacy",
    baseAmountMinor: 10000,
    vatRatePercent: 15,
    vatAmountMinor: 1500,
  });
  const applied = await applyProviderStatus(
    {
      paymentId: payment._id,
      providerStatus: paidStatus(payment),
    },
    ctx.deps,
  );
  assert.equal(applied.outcome, "paid");
  assert.equal(applied.listing.status, "approved");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "approved");
});

test("prepaid payment initiation enforces ownership, listing state and pricing model", async () => {
  const ctx = setup();
  await assert.rejects(
    () =>
      initiatePrepaidPayment(
        { listingId: LISTING_ID, userId: OTHER_ID },
        ctx.deps,
      ),
    (error) => assertCode(error, "NOT_OWNER"),
  );
  await assert.rejects(
    () =>
      initiatePrepaidPayment(
        { listingId: "missing", userId: OWNER_ID },
        ctx.deps,
      ),
    (error) => assertCode(error, "LISTING_NOT_FOUND"),
  );
  assert.equal(ctx.doubles.getPayments().length, 0);

  const postSale = setup({
    listing: { pricingModel: "POST_SALE_COMMISSION", status: "approved" },
  });
  await assert.rejects(
    () =>
      initiatePrepaidPayment(
        { listingId: LISTING_ID, userId: OWNER_ID },
        postSale.deps,
      ),
    (error) => assertCode(error, "NOT_PREPAID_LISTING"),
  );

  const approvedPrepaid = setup({
    listing: {
      status: "approved",
      activatedAt: new Date("2026-12-20T09:00:00.000Z"),
      expiresAt: new Date("2027-03-30T09:00:00.000Z"),
      prepaidPayment: "payment-existing",
    },
  });
  await assert.rejects(
    () =>
      initiatePrepaidPayment(
        { listingId: LISTING_ID, userId: OWNER_ID },
        approvedPrepaid.deps,
      ),
    (error) => assertCode(error, "PREPAID_ALREADY_ACTIVATED"),
  );
  assert.equal(approvedPrepaid.doubles.getPayments().length, 0);
});

test("backend-verified paid status activates prepaid listing for 100 days from verification time", async () => {
  const ctx = setup();
  const initiated = await initiatePrepaidPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  // Activation must be measured from backend verification, not creation.
  setNow(ctx.doubles, "2026-12-25T12:30:00.000Z");
  const applied = await applyProviderStatus(
    {
      paymentId: initiated.payment._id,
      providerStatus: paidStatus(initiated.payment),
    },
    ctx.deps,
  );

  assert.equal(applied.outcome, "paid");
  assert.equal(applied.payment.status, "paid");
  assert.equal(applied.payment.currency, "SAR");
  assert.equal(applied.payment.amountMinor, 11500);
  assert.equal(applied.payment.paymentId, `mf-${initiated.payment._id}`);
  assert.equal(applied.payment.transactionReference, "ref-1");
  assert.equal(applied.payment.trackId, "track-1");
  assert.equal(applied.closure, null);

  const listing = applied.listing;
  assert.equal(listing.status, "approved");
  assert.equal(
    listing.activatedAt.toISOString(),
    "2026-12-25T12:30:00.000Z",
  );
  assert.equal(listing.expiresAt.toISOString(), "2027-04-04T12:30:00.000Z");
  assert.equal(
    listing.expiresAt.getTime() - listing.activatedAt.getTime(),
    100 * 24 * 60 * 60 * 1000,
  );
  assert.equal(String(listing.prepaidPayment), String(initiated.payment._id));
  assert.equal(ctx.doubles.getClosures().length, 0);
  assert.equal(ctx.doubles.getPayments().length, 1);
});

test("duplicate paid notifications for an activated prepaid listing are idempotent", async () => {
  const ctx = setup();
  const initiated = await initiatePrepaidPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  setNow(ctx.doubles, "2026-12-25T12:30:00.000Z");
  await applyProviderStatus(
    {
      paymentId: initiated.payment._id,
      providerStatus: paidStatus(initiated.payment),
    },
    ctx.deps,
  );
  const activatedListing = ctx.doubles.getListing(LISTING_ID);

  setNow(ctx.doubles, "2026-12-26T12:30:00.000Z");
  const duplicate = await applyProviderStatus(
    {
      paymentId: initiated.payment._id,
      providerStatus: paidStatus(initiated.payment),
    },
    ctx.deps,
  );
  assert.equal(duplicate.outcome, "already_processed");
  assert.equal(duplicate.payment.status, "paid");
  const listingAfter = ctx.doubles.getListing(LISTING_ID);
  assert.equal(
    listingAfter.activatedAt.toISOString(),
    activatedListing.activatedAt.toISOString(),
  );
  assert.equal(
    listingAfter.expiresAt.toISOString(),
    activatedListing.expiresAt.toISOString(),
  );
  assert.equal(ctx.doubles.getPayments().length, 1);
  assert.equal(ctx.doubles.getClosures().length, 0);
});

test("paid prepaid verification rejects amount, currency, invoice and reference mismatches", async () => {
  const mismatches = [
    [
      { amountMinor: 11499, amountMajor: 114.99 },
      "PAYMENT_AMOUNT_MISMATCH",
    ],
    [{ currency: "USD", currencyCandidates: ["USD"] }, "PAYMENT_CURRENCY_MISMATCH"],
    [{ invoiceId: "different-invoice" }, "PAYMENT_REFERENCE_MISMATCH"],
    [{ customerReference: "OTHER-REF" }, "PAYMENT_REFERENCE_MISMATCH"],
    [{ invoiceId: "" }, "PAYMENT_REFERENCE_MISMATCH"],
  ];
  for (const [overrides, expectedCode] of mismatches) {
    const ctx = setup();
    const initiated = await initiatePrepaidPayment(
      { listingId: LISTING_ID, userId: OWNER_ID },
      ctx.deps,
    );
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
    const listing = ctx.doubles.getListing(LISTING_ID);
    assert.equal(listing.status, "pending");
    assert.equal(listing.activatedAt, null);
    assert.equal(ctx.doubles.getPayments()[0].status, "pending");
  }
});

test("failed prepaid payment keeps listing unpublished and preserves record before safe retry", async () => {
  const ctx = setup();
  const first = await initiatePrepaidPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  const failed = await applyProviderStatus(
    {
      paymentId: first.payment._id,
      providerStatus: {
        status: "failed",
        invoiceId: first.payment.invoiceId,
        failureReason: "Card declined",
      },
    },
    ctx.deps,
  );
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.payment.status, "failed");
  assert.equal(failed.payment.activeAttempt, false);
  assert.ok(failed.payment.failedAt instanceof Date);
  assert.equal(failed.payment.failureReason, "Card declined");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "pending");
  assert.equal(ctx.doubles.getPayments().length, 1);

  setNow(ctx.doubles, "2026-12-22T10:00:00.000Z");
  const retry = await initiatePrepaidPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  assert.equal(retry.reused, false);
  assert.notEqual(retry.payment._id, first.payment._id);
  assert.equal(retry.payment.status, "pending");
  assert.equal(retry.payment.amountMinor, 11500);
  assert.equal(ctx.doubles.getPayments().length, 2);
  assert.equal(ctx.provider.calls.length, 2);
  const preserved = ctx.doubles
    .getPayments()
    .find((payment) => payment._id === first.payment._id);
  assert.equal(preserved.status, "failed");
  assert.equal(preserved.failureReason, "Card declined");

  const paid = await applyProviderStatus(
    {
      paymentId: retry.payment._id,
      providerStatus: paidStatus(retry.payment),
    },
    ctx.deps,
  );
  assert.equal(paid.outcome, "paid");
  const listing = ctx.doubles.getListing(LISTING_ID);
  assert.equal(listing.status, "approved");
  assert.equal(String(listing.prepaidPayment), String(retry.payment._id));
  assert.equal(listing.activatedAt.toISOString(), "2026-12-22T10:00:00.000Z");
  assert.equal(ctx.doubles.getPayments().length, 2);
});

test("canceled and expired prepaid payments keep listing unpublished and allow retry", async () => {
  for (const providerStatus of [
    { status: "canceled" },
    { status: "expired" },
  ]) {
    const ctx = setup();
    const first = await initiatePrepaidPayment(
      { listingId: LISTING_ID, userId: OWNER_ID },
      ctx.deps,
    );
    const applied = await applyProviderStatus(
      {
        paymentId: first.payment._id,
        providerStatus: { ...providerStatus, invoiceId: first.payment.invoiceId },
      },
      ctx.deps,
    );
    assert.equal(
      applied.outcome,
      providerStatus.status === "canceled" ? "canceled" : "failed",
    );
    assert.equal(applied.payment.activeAttempt, false);
    if (providerStatus.status === "canceled") {
      assert.equal(applied.payment.status, "canceled");
      assert.ok(applied.payment.canceledAt instanceof Date);
    } else {
      assert.equal(applied.payment.status, "failed");
      assert.equal(applied.payment.failureCode, "EXPIRED");
    }
    assert.equal(ctx.doubles.getListing(LISTING_ID).status, "pending");

    const retry = await initiatePrepaidPayment(
      { listingId: LISTING_ID, userId: OWNER_ID },
      ctx.deps,
    );
    assert.notEqual(retry.payment._id, first.payment._id);
    assert.equal(ctx.doubles.getPayments().length, 2);
  }
});

test("pending provider status leaves prepaid payment pending and listing unpublished", async () => {
  const ctx = setup();
  const initiated = await initiatePrepaidPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  const applied = await applyProviderStatus(
    {
      paymentId: initiated.payment._id,
      providerStatus: { status: "pending", invoiceId: initiated.payment.invoiceId },
    },
    ctx.deps,
  );
  assert.equal(applied.outcome, "pending");
  assert.equal(applied.payment.status, "pending");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "pending");
});

test("prepaid sold closure closes without any closing commission or extra payment", async () => {
  const ctx = setup();
  const initiated = await initiatePrepaidPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  await applyProviderStatus(
    {
      paymentId: initiated.payment._id,
      providerStatus: paidStatus(initiated.payment),
    },
    ctx.deps,
  );
  const callsBeforeClose = ctx.provider.calls.length;

  const result = await initiateSaleClosure(
    { listingId: LISTING_ID, userId: OWNER_ID, salePrice: "5000", saleConfirmed: true },
    ctx.deps,
  );
  assert.equal(result.paymentRequired, false);
  assert.equal(result.payment, null);
  assert.equal(result.closure.closureType, "sold");
  assert.equal(result.closure.status, "closed");
  assert.equal(result.closure.pricingModel, "PREPAID");
  assert.equal(result.closure.commissionAmountMinor, null);
  assert.equal(result.closure.commissionCurrency, null);
  assert.ok(result.closure.closedAt instanceof Date);
  assert.equal(result.listing.status, "closed");
  assert.equal(ctx.doubles.getListing(LISTING_ID).status, "closed");
  assert.equal(ctx.doubles.getPayments().length, 1);
  assert.equal(ctx.provider.calls.length, callsBeforeClose);
  assert.equal(ctx.doubles.getClosures().length, 1);

  await assert.rejects(
    () =>
      initiateSaleClosure(
        { listingId: LISTING_ID, userId: OWNER_ID },
        ctx.deps,
      ),
    (error) => assertCode(error, "LISTING_ALREADY_CLOSED"),
  );
  assert.equal(ctx.doubles.getPayments().length, 1);
});

test("prepaid no-sale closure closes without payment and unpaid prepaid cannot be closed as sold", async () => {
  const ctx = setup();
  await assert.rejects(
    () =>
      initiateSaleClosure(
        { listingId: LISTING_ID, userId: OWNER_ID },
        ctx.deps,
      ),
    (error) => assertCode(error, "LISTING_NOT_ACTIVE"),
  );

  const active = setup({
    listing: {
      status: "approved",
      activatedAt: new Date("2026-12-20T09:00:00.000Z"),
      expiresAt: new Date("2027-03-30T09:00:00.000Z"),
    },
  });
  const closed = await closeWithoutPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    active.deps,
  );
  assert.equal(closed.listing.status, "closed");
  assert.equal(closed.closure.closureType, "no_sale");
  assert.equal(closed.closure.status, "closed");
  assert.equal(closed.closure.pricingModel, "PREPAID");
  assert.equal(closed.closure.commissionAmountMinor, null);
  assert.equal(active.doubles.getPayments().length, 0);

  const pending = setup({ listing: { status: "pending" } });
  await assert.rejects(
    () =>
      closeWithoutPayment(
        { listingId: LISTING_ID, userId: OWNER_ID },
        pending.deps,
      ),
    (error) => assertCode(error, "LISTING_NOT_ACTIVE"),
  );
});

test("prepaid payment state endpoint returns latest payment to owner/admin only", async () => {
  const ctx = setup();
  const initiated = await initiatePrepaidPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  const ownerState = await getListingPaymentState(
    { listingId: LISTING_ID, userId: OWNER_ID },
    ctx.deps,
  );
  assert.equal(ownerState.payment._id, initiated.payment._id);
  assert.equal(ownerState.closure, null);
  assert.equal(ownerState.listing.status, "pending");

  const adminState = await getListingPaymentState(
    { listingId: LISTING_ID, userId: "admin-1", isAdmin: true },
    ctx.deps,
  );
  assert.equal(adminState.payment._id, initiated.payment._id);

  await assert.rejects(
    () =>
      getListingPaymentState(
        { listingId: LISTING_ID, userId: OTHER_ID },
        ctx.deps,
      ),
    (error) => assertCode(error, "NOT_OWNER"),
  );
});
