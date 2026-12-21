const test = require("node:test");
const assert = require("node:assert/strict");

const state = {
  listings: [],
  payments: [],
  closures: [],
  paymentQueries: 0,
};

const queryResult = (getValue) => {
  let result;
  const resolve = () => {
    if (result === undefined) result = getValue();
    return result;
  };
  const query = {
    populate() {
      return query;
    },
    sort() {
      return query;
    },
    then(resolvePromise, rejectPromise) {
      return Promise.resolve(resolve()).then(resolvePromise, rejectPromise);
    },
  };
  return query;
};

const listingModelPath = require.resolve("../models/Listing");
require.cache[listingModelPath] = {
  id: listingModelPath,
  filename: listingModelPath,
  loaded: true,
  exports: {
    db: { readyState: 1 },
    find() {
      return queryResult(() => state.listings);
    },
  },
};

const paymentModelPath = require.resolve("../models/Payment");
require.cache[paymentModelPath] = {
  id: paymentModelPath,
  filename: paymentModelPath,
  loaded: true,
  exports: {
    find() {
      state.paymentQueries += 1;
      return queryResult(() => state.payments);
    },
  },
};

const closureModelPath = require.resolve("../models/ListingClosure");
require.cache[closureModelPath] = {
  id: closureModelPath,
  filename: closureModelPath,
  loaded: true,
  exports: {
    find() {
      return queryResult(() => state.closures);
    },
  },
};

const { getAdminListings } = require("../controllers/adminController");

const createRes = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

test("admin listings include pricing, VAT/commission breakdowns, payment refs and lifecycle fields", async () => {
  state.paymentQueries = 0;
  const now = new Date("2026-12-21T09:00:00.000Z");
  state.listings = [
    {
      _id: "listing-prepaid",
      title: "Prepaid ad",
      status: "approved",
      pricingModel: "PREPAID",
      prepaidPricing: {
        baseAmountMinor: 10000,
        vatRatePercent: 15,
        vatAmountMinor: 1500,
        totalAmountMinor: 11500,
        currency: "SAR",
        paidDays: 90,
        freeDays: 10,
        totalDays: 100,
      },
      activatedAt: now,
      expiresAt: new Date("2027-03-31T09:00:00.000Z"),
      prepaidPayment: "payment-1",
    },
    {
      _id: "listing-post",
      title: "Post-sale ad",
      status: "closed",
      pricingModel: "POST_SALE_COMMISSION",
      amanahAcknowledged: true,
      amanahAcknowledgedAt: new Date("2026-12-01T09:00:00.000Z"),
      amanahAcknowledgementVersion: "amanah-v1",
      activatedAt: null,
      expiresAt: null,
    },
    {
      _id: "listing-legacy",
      title: "Legacy ad",
      status: "closed",
      pricingModel: undefined,
    },
  ];
  state.payments = [
    {
      _id: "payment-1",
      listing: "listing-prepaid",
      user: "user-1",
      closure: null,
      paymentPurpose: "LISTING_ACTIVATION",
      pricingModel: "PREPAID",
      provider: "myfatoorah",
      environment: "sandbox",
      amountMinor: 11500,
      baseAmountMinor: 10000,
      vatRatePercent: 15,
      vatAmountMinor: 1500,
      currency: "SAR",
      status: "paid",
      invoiceId: "invoice-1",
      invoiceUrl: "https://demo.myfatoorah.com/ie/1",
      paymentId: "mf-pay-1",
      transactionReference: "txn-1",
      createdAt: now,
    },
    {
      _id: "payment-2",
      listing: "listing-post",
      user: "user-2",
      closure: "closure-2",
      paymentPurpose: "SALE_COMMISSION",
      pricingModel: "POST_SALE_COMMISSION",
      provider: "myfatoorah",
      environment: "sandbox",
      amountMinor: 1001,
      salePriceMinor: 100050,
      commissionRatePercent: 1,
      commissionAmountMinor: 1001,
      currency: "SAR",
      status: "paid",
      invoiceId: "invoice-2",
      invoiceUrl: "https://demo.myfatoorah.com/ie/2",
      paymentId: "mf-pay-2",
      transactionReference: "txn-2",
      createdAt: now,
    },
    {
      _id: "payment-legacy",
      listing: "listing-legacy",
      user: "user-3",
      closure: "closure-legacy",
      provider: "myfatoorah",
      environment: "sandbox",
      amountMinor: 5050,
      currency: "SAR",
      status: "paid",
      invoiceId: "invoice-3",
      paymentId: "mf-pay-3",
      createdAt: now,
    },
  ];
  state.closures = [
    {
      _id: "closure-2",
      listing: "listing-post",
      user: "user-2",
      closureType: "sold",
      status: "closed",
      pricingModel: "POST_SALE_COMMISSION",
      actualSalePriceMinor: 100050,
      commissionRatePercent: 1,
      commissionAmountMinor: 1001,
      commissionCurrency: "SAR",
      closedAt: now,
    },
    {
      _id: "closure-legacy",
      listing: "listing-legacy",
      user: "user-3",
      closureType: "sold",
      status: "closed",
      commissionSetting: "commission-1",
      commissionAmountMinor: 5050,
      commissionCurrency: "SAR",
      commissionVersion: 2,
      closedAt: now,
    },
  ];

  const res = createRes();
  let nextError = null;
  await getAdminListings(
    { query: { lang: "en" } },
    res,
    (error) => {
      nextError = error;
    },
  );
  assert.equal(nextError, null);
  assert.equal(res.statusCode, 200);
  assert.equal(state.paymentQueries, 1);
  assert.equal(res.body.data.length, 3);

  const prepaid = res.body.data.find((l) => l._id === "listing-prepaid");
  assert.equal(prepaid.financialSummary.pricingModel, "PREPAID");
  assert.equal(prepaid.financialSummary.prepaidPricing.baseAmountMinor, 10000);
  assert.equal(prepaid.financialSummary.prepaidPricing.vatAmountMinor, 1500);
  assert.equal(prepaid.financialSummary.prepaidPricing.totalAmountMinor, 11500);
  assert.equal(prepaid.financialSummary.prepaidPricing.currency, "SAR");
  assert.equal(prepaid.financialSummary.activatedAt, now);
  assert.equal(
    prepaid.financialSummary.expiresAt.toISOString(),
    "2027-03-31T09:00:00.000Z",
  );
  assert.equal(prepaid.financialSummary.latestPayment.status, "paid");
  assert.equal(prepaid.financialSummary.latestPayment.invoiceId, "invoice-1");
  assert.equal(prepaid.financialSummary.latestPayment.paymentId, "mf-pay-1");
  assert.equal(
    prepaid.financialSummary.latestPayment.transactionReference,
    "txn-1",
  );
  assert.equal(prepaid.financialSummary.payments.length, 1);
  assert.equal(prepaid.financialSummary.closure, null);

  const post = res.body.data.find((l) => l._id === "listing-post");
  assert.equal(post.financialSummary.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(post.financialSummary.amanahAcknowledged, true);
  assert.equal(post.financialSummary.closure.actualSalePriceMinor, 100050);
  assert.equal(post.financialSummary.closure.commissionRatePercent, 1);
  assert.equal(post.financialSummary.closure.commissionAmountMinor, 1001);
  assert.equal(post.financialSummary.closure.status, "closed");
  assert.equal(post.financialSummary.latestPayment.invoiceId, "invoice-2");
  assert.equal(post.financialSummary.latestPayment.paymentId, "mf-pay-2");
  assert.equal(post.financialSummary.latestPayment.salePriceMinor, 100050);
  assert.equal(post.financialSummary.latestPayment.commissionAmountMinor, 1001);

  const legacy = res.body.data.find((l) => l._id === "listing-legacy");
  assert.equal(legacy.financialSummary.pricingModel, null);
  assert.equal(legacy.financialSummary.prepaidPricing, null);
  assert.equal(legacy.financialSummary.amanahAcknowledged, null);
  assert.equal(legacy.financialSummary.closure.commissionAmountMinor, 5050);
  assert.equal(legacy.financialSummary.closure.commissionVersion, 2);
  assert.equal(legacy.financialSummary.closure.pricingModel, null);
  assert.equal(legacy.financialSummary.latestPayment.paymentPurpose, null);
  assert.equal(legacy.financialSummary.latestPayment.amountMinor, 5050);
});
