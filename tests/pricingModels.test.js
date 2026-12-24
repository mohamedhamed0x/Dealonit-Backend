const test = require("node:test");
const assert = require("node:assert/strict");
const Listing = require("../models/Listing");
const Payment = require("../models/Payment");
const ListingClosure = require("../models/ListingClosure");
const { buildPrepaidPricingSnapshot } = require("../utils/pricing");

const LISTING_ID = "507f1f77bcf86cd799439011";
const USER_ID = "507f1f77bcf86cd799439012";

const makeListing = (overrides = {}) =>
  new Listing({
    title: "Listing",
    price: 1000,
    listingType: "sale",
    userId: USER_ID,
    ...overrides,
  });

test("Listing pricingModel is optional for legacy records and bounded to the two new models", async () => {
  const legacy = makeListing();
  await legacy.validate();
  assert.equal(legacy.pricingModel, undefined);
  assert.equal(legacy.prepaidPricing, undefined);
  assert.equal(legacy.amanahAcknowledged, undefined);
  assert.equal(legacy.activatedAt, null);
  assert.equal(legacy.expiresAt, null);
  assert.equal(legacy.prepaidPayment, null);

  for (const pricingModel of ["PREPAID", "POST_SALE_COMMISSION"]) {
    const valid = makeListing({ pricingModel });
    await valid.validate();
    assert.equal(valid.pricingModel, pricingModel);
  }

  for (const pricingModel of ["prepaid", "FREE", "LEGACY", ""]) {
    const invalid = makeListing({ pricingModel });
    await assert.rejects(() => invalid.validate(), /pricingModel/);
  }
});

test("Listing prepaidPricing subdocument stores base, VAT and total separately", async () => {
  const snapshot = { ...buildPrepaidPricingSnapshot() };
  const listing = makeListing({
    pricingModel: "PREPAID",
    prepaidPricing: snapshot,
    status: "pending",
  });
  await listing.validate();
  assert.equal(listing.prepaidPricing.baseAmountMinor, 10000);
  assert.equal(listing.prepaidPricing.vatRatePercent, 15);
  assert.equal(listing.prepaidPricing.vatAmountMinor, 1500);
  assert.equal(listing.prepaidPricing.totalAmountMinor, 11500);
  assert.equal(listing.prepaidPricing.currency, "SAR");
  assert.equal(listing.prepaidPricing.paidDays, 90);
  assert.equal(listing.prepaidPricing.freeDays, 10);
  assert.equal(listing.prepaidPricing.totalDays, 100);
  assert.equal(listing.prepaidPricing._id, undefined);

  for (const broken of [
    { ...snapshot, baseAmountMinor: 0 },
    { ...snapshot, vatRatePercent: -1 },
    { ...snapshot, vatAmountMinor: -1 },
    { ...snapshot, totalAmountMinor: 0 },
    { ...snapshot, currency: "USD" },
    { ...snapshot, paidDays: 0 },
    { ...snapshot, totalDays: 0 },
  ]) {
    const invalid = makeListing({
      pricingModel: "PREPAID",
      prepaidPricing: broken,
    });
    await assert.rejects(
      () => invalid.validate(),
      /prepaidPricing/,
      JSON.stringify(broken),
    );
  }
});

test("Listing stores Amanah acknowledgement with timestamp and expiry dates", async () => {
  const acknowledgedAt = new Date("2026-12-20T09:00:00.000Z");
  const activatedAt = new Date("2026-12-21T09:00:00.000Z");
  const expiresAt = new Date("2027-03-31T09:00:00.000Z");
  const listing = makeListing({
    pricingModel: "POST_SALE_COMMISSION",
    status: "approved",
    amanahAcknowledged: true,
    amanahAcknowledgedAt: acknowledgedAt,
    amanahAcknowledgementVersion: "amanah-v1",
    activatedAt,
    expiresAt,
    prepaidPayment: LISTING_ID,
  });
  await listing.validate();
  assert.equal(listing.amanahAcknowledged, true);
  assert.equal(
    listing.amanahAcknowledgedAt.toISOString(),
    acknowledgedAt.toISOString(),
  );
  assert.equal(listing.amanahAcknowledgementVersion, "amanah-v1");
  assert.equal(listing.activatedAt.toISOString(), activatedAt.toISOString());
  assert.equal(listing.expiresAt.toISOString(), expiresAt.toISOString());
  assert.equal(String(listing.prepaidPayment), LISTING_ID);
});

const makePayment = (overrides = {}) =>
  new Payment({
    user: USER_ID,
    listing: LISTING_ID,
    internalReference: `PAY-${Math.random().toString(36).slice(2, 10)}`,
    environment: "sandbox",
    amountMinor: 11500,
    currency: "SAR",
    ...overrides,
  });

test("Payment keeps legacy documents valid without any new pricing fields", async () => {
  const legacy = makePayment({ amountMinor: 5050 });
  await legacy.validate();
  assert.equal(legacy.paymentPurpose, undefined);
  assert.equal(legacy.pricingModel, undefined);
  assert.equal(legacy.activeAttempt, undefined);
  assert.equal(legacy.baseAmountMinor, null);
  assert.equal(legacy.vatRatePercent, null);
  assert.equal(legacy.vatAmountMinor, null);
  assert.equal(legacy.salePriceMinor, null);
  assert.equal(legacy.commissionRatePercent, null);
  assert.equal(legacy.commissionAmountMinor, null);
  assert.equal(legacy.closure, null);
});

test("Payment stores prepaid breakdown and post-sale commission snapshots", async () => {
  const prepaid = makePayment({
    paymentPurpose: "LISTING_ACTIVATION",
    pricingModel: "PREPAID",
    activeAttempt: true,
    amountMinor: 11500,
    baseAmountMinor: 10000,
    vatRatePercent: 15,
    vatAmountMinor: 1500,
  });
  await prepaid.validate();
  assert.equal(prepaid.paymentPurpose, "LISTING_ACTIVATION");
  assert.equal(prepaid.pricingModel, "PREPAID");
  assert.equal(prepaid.activeAttempt, true);
  assert.equal(prepaid.baseAmountMinor + prepaid.vatAmountMinor, prepaid.amountMinor);

  const postSale = makePayment({
    paymentPurpose: "SALE_COMMISSION",
    pricingModel: "POST_SALE_COMMISSION",
    activeAttempt: true,
    amountMinor: 1501,
    salePriceMinor: 150050,
    commissionRatePercent: 1,
    commissionAmountMinor: 1501,
    minimumCommissionApplied: false,
    closure: LISTING_ID,
  });
  await postSale.validate();
  assert.equal(postSale.salePriceMinor, 150050);
  assert.equal(postSale.commissionRatePercent, 1);
  assert.equal(postSale.commissionAmountMinor, 1501);
  assert.equal(postSale.minimumCommissionApplied, false);
  assert.equal(String(postSale.closure), LISTING_ID);
});

test("Payment rejects invalid pricing purposes, models and breakdown amounts", async () => {
  for (const overrides of [
    { paymentPurpose: "OTHER" },
    { pricingModel: "LEGACY" },
    { baseAmountMinor: -1 },
    { baseAmountMinor: 10.5 },
    { vatRatePercent: 101 },
    { vatAmountMinor: -5 },
    { salePriceMinor: 10.5 },
    { commissionRatePercent: -1 },
    { commissionAmountMinor: -100 },
  ]) {
    const payment = makePayment(overrides);
    await assert.rejects(
      () => payment.validate(),
      /./,
      JSON.stringify(overrides),
    );
  }
});

test("Payment schema enforces one active attempt per listing and purpose without affecting legacy records", () => {
  const indexes = Payment.schema.indexes();
  const activeIndex = indexes.find(
    ([definition, options]) =>
      definition.listing === 1 &&
      definition.paymentPurpose === 1 &&
      options &&
      options.unique === true &&
      options.partialFilterExpression &&
      options.partialFilterExpression.activeAttempt === true,
  );
  assert.ok(activeIndex, "expected partial unique active attempt index");
  assert.ok(Array.isArray(Payment.PAYMENT_PURPOSES));
  assert.deepEqual(Payment.PAYMENT_PURPOSES, [
    "LISTING_ACTIVATION",
    "SALE_COMMISSION",
  ]);
});

test("ListingClosure supports POST_SALE_COMMISSION sold closures with a 1% snapshot", async () => {
  const valid = new ListingClosure({
    listing: LISTING_ID,
    user: USER_ID,
    closureType: "sold",
    status: "awaiting_payment",
    pricingModel: "POST_SALE_COMMISSION",
    actualSalePriceMinor: 150050,
    commissionRatePercent: 1,
    commissionAmountMinor: 1501,
    minimumCommissionApplied: false,
    commissionCurrency: "SAR",
    commissionSetting: null,
    commissionVersion: null,
  });
  await valid.validate();
  assert.equal(valid.actualSalePriceMinor, 150050);
  assert.equal(valid.commissionRatePercent, 1);
  assert.equal(valid.minimumCommissionApplied, false);
  assert.equal(valid.commissionVersion, null);

  for (const overrides of [
    { actualSalePriceMinor: null },
    { actualSalePriceMinor: 0 },
    { actualSalePriceMinor: 100.5 },
    { commissionRatePercent: 2 },
    { commissionRatePercent: null },
    { commissionAmountMinor: 0 },
    { commissionAmountMinor: null },
    { commissionCurrency: "USD" },
    { commissionVersion: 1 },
  ]) {
    const invalid = new ListingClosure({
      listing: LISTING_ID,
      user: USER_ID,
      closureType: "sold",
      status: "awaiting_payment",
      pricingModel: "POST_SALE_COMMISSION",
      actualSalePriceMinor: 150050,
      commissionRatePercent: 1,
      commissionAmountMinor: 1501,
      commissionCurrency: "SAR",
      ...overrides,
    });
    await assert.rejects(
      () => invalid.validate(),
      /commission|sale price|rate/i,
      JSON.stringify(overrides),
    );
  }
});

test("ListingClosure PREPAID sold closure records no commission and rejects one", async () => {
  const valid = new ListingClosure({
    listing: LISTING_ID,
    user: USER_ID,
    closureType: "sold",
    status: "closed",
    pricingModel: "PREPAID",
    closedAt: new Date("2026-12-20T09:00:00.000Z"),
  });
  await valid.validate();
  assert.equal(valid.commissionAmountMinor, null);
  assert.equal(valid.commissionCurrency, null);
  assert.equal(valid.commissionVersion, null);
  assert.equal(valid.commissionRatePercent, null);
  assert.equal(valid.actualSalePriceMinor, null);

  const invalid = new ListingClosure({
    listing: LISTING_ID,
    user: USER_ID,
    closureType: "sold",
    status: "closed",
    pricingModel: "PREPAID",
    commissionAmountMinor: 5050,
    commissionCurrency: "SAR",
  });
  await assert.rejects(() => invalid.validate(), /commission/i);
});

test("ListingClosure pricingModel enum excludes legacy or unknown values", async () => {
  for (const pricingModel of ["LEGACY", "PREPAID_V2", ""]) {
    const invalid = new ListingClosure({
      listing: LISTING_ID,
      user: USER_ID,
      closureType: "no_sale",
      status: "closed",
      pricingModel,
    });
    await assert.rejects(() => invalid.validate(), /pricingModel/);
  }
});
