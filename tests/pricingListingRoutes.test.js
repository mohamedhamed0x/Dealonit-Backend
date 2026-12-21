const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const jwt = require("jsonwebtoken");
const { createClosureTestDoubles } = require("./_closureFakes");

const SECRET = "pricing-routes-test-secret";
process.env.JWT_SECRET = SECRET;
process.env.MYFATOORAH_ENVIRONMENT = "sandbox";
process.env.MYFATOORAH_API_URL = "https://apitest.myfatoorah.com";
process.env.MYFATOORAH_API_KEY = "pricing-route-api-key";
process.env.MYFATOORAH_WEBHOOK_SECRET = "pricing-route-webhook-secret";
process.env.MYFATOORAH_CALLBACK_URL =
  "https://shop.example.com/payment/callback";
process.env.MYFATOORAH_ERROR_URL = "https://shop.example.com/payment/callback";

const fakeUsers = {
  "u-owner": {
    _id: "u-owner",
    name: "Owner User",
    email: "owner@example.com",
    role: "user",
    emailVerified: true,
  },
  "u-other": {
    _id: "u-other",
    name: "Other User",
    email: "other@example.com",
    role: "user",
    emailVerified: true,
  },
  "u-admin": {
    _id: "u-admin",
    name: "Admin User",
    email: "admin@example.com",
    role: "ADMIN",
    emailVerified: true,
  },
};

const userModelPath = require.resolve("../models/User");
require.cache[userModelPath] = {
  id: userModelPath,
  filename: userModelPath,
  loaded: true,
  exports: {
    findById(id) {
      return {
        select: async () => fakeUsers[String(id)] || null,
      };
    },
  },
};

const categoryModelPath = require.resolve("../models/Category");
require.cache[categoryModelPath] = {
  id: categoryModelPath,
  filename: categoryModelPath,
  loaded: true,
  exports: {
    async findById(id) {
      if (String(id) !== "cat-cars") return null;
      return {
        _id: "cat-cars",
        nameAr: "سيارات",
        nameEn: "Cars",
        name: "Cars",
        slug: "cars",
      };
    },
  },
};

const notifications = [];
const notificationModelPath = require.resolve("../models/Notification");
require.cache[notificationModelPath] = {
  id: notificationModelPath,
  filename: notificationModelPath,
  loaded: true,
  exports: {
    async create(payload) {
      notifications.push(payload);
      return { _id: "notification-1", ...payload };
    },
  },
};

const doubles = createClosureTestDoubles();

const cacheModel = (name, exported) => {
  const modelPath = require.resolve(`../models/${name}`);
  require.cache[modelPath] = {
    id: modelPath,
    filename: modelPath,
    loaded: true,
    exports: exported,
  };
};
cacheModel("Listing", doubles.Listing);
cacheModel("ListingClosure", doubles.ListingClosure);
cacheModel("Payment", doubles.Payment);
cacheModel("CommissionSetting", doubles.CommissionSetting);

const originalFetch = global.fetch;
let fetchCalls = [];
global.fetch = async (url, options = {}) => {
  fetchCalls.push({ url, options });
  const body = JSON.parse(options.body);
  const number = fetchCalls.length;
  return {
    ok: true,
    status: 200,
    json: async () => ({
      IsSuccess: true,
      Message: "Invoice Created Successfully!",
      Data: {
        InvoiceId: `invoice-${number}`,
        InvoiceURL: `https://demo.myfatoorah.com/ie/${number}`,
        CustomerReference: body.CustomerReference,
        UserDefinedField: body.UserDefinedField,
      },
    }),
  };
};

const express = require("express");
const listingRoutes = require("../routes/listings");
const userRoutes = require("../routes/users");

let server;
let baseUrl;

const requestJson = (method, path, { token, body, headers = {} } = {}) =>
  new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const requestHeaders = {
      "Content-Type": "application/json",
      "Accept-Language": "en",
      ...headers,
    };
    if (token) requestHeaders.Authorization = `Bearer ${token}`;
    if (payload !== null) {
      requestHeaders["Content-Length"] = Buffer.byteLength(payload);
    }
    const req = http.request(
      `${baseUrl}${path}`,
      { method, headers: requestHeaders },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch {
            parsed = raw;
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      },
    );
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });

const tokenFor = (id) => jwt.sign({ id }, SECRET);
const ownerToken = tokenFor("u-owner");
const otherToken = tokenFor("u-other");
const adminToken = tokenFor("u-admin");

const validListingBody = (overrides = {}) => ({
  title: "Listing title",
  description: "Description",
  price: "250",
  listingType: "sale",
  category: "cat-cars",
  condition: "used",
  city: "riyadh",
  ...overrides,
});

const findListing = (predicate) =>
  doubles
    .Listing.find({})
    .run()
    .then((list) => list.find(predicate));

test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/listings", listingRoutes);
  app.use("/api/users", userRoutes);
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    return res.status(500).json({ success: false, error: err.message });
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});

test.after(async () => {
  global.fetch = originalFetch;
  if (server) await new Promise((resolve) => server.close(resolve));
});

test.beforeEach(() => {
  doubles.reset();
  notifications.length = 0;
  fetchCalls = [];
});

test("POST listing requires an explicit valid pricing model", async () => {
  const missing = await requestJson("POST", "/listings", {
    token: ownerToken,
    body: validListingBody(),
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.success, false);
  assert.equal(missing.body.errors[0].param, "pricingModel");
  assert.equal(
    missing.body.errors[0].msg,
    "Please select a pricing option for the advertisement",
  );

  const missingAr = await requestJson("POST", "/listings?lang=ar", {
    token: ownerToken,
    body: validListingBody(),
  });
  assert.equal(missingAr.status, 400);
  assert.equal(missingAr.body.errors[0].param, "pricingModel");
  assert.match(missingAr.body.errors[0].msg, /[\u0600-\u06FF]/);

  const invalid = await requestJson("POST", "/listings", {
    token: ownerToken,
    body: validListingBody({ pricingModel: "FREE" }),
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.errors[0].param, "pricingModel");
  assert.equal(invalid.body.errors[0].msg, "Invalid pricing option");
  assert.equal((await doubles.Listing.find({}).run()).length, 0);
});

test("PREPAID listing is created pending with stored breakdown and stays unpublished until payment", async () => {
  const res = await requestJson("POST", "/listings", {
    token: ownerToken,
    body: validListingBody({ pricingModel: "PREPAID" }),
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.requiresPayment, true);
  assert.equal(res.body.data.status, "pending");
  assert.equal(res.body.data.pricingModel, "PREPAID");

  const stored = await findListing((doc) => doc.pricingModel === "PREPAID");
  assert.ok(stored);
  assert.equal(stored.status, "pending");
  assert.deepEqual(
    {
      baseAmountMinor: stored.prepaidPricing.baseAmountMinor,
      vatRatePercent: stored.prepaidPricing.vatRatePercent,
      vatAmountMinor: stored.prepaidPricing.vatAmountMinor,
      totalAmountMinor: stored.prepaidPricing.totalAmountMinor,
      currency: stored.prepaidPricing.currency,
      paidDays: stored.prepaidPricing.paidDays,
      freeDays: stored.prepaidPricing.freeDays,
      totalDays: stored.prepaidPricing.totalDays,
    },
    {
      baseAmountMinor: 10000,
      vatRatePercent: 15,
      vatAmountMinor: 1500,
      totalAmountMinor: 11500,
      currency: "SAR",
      paidDays: 90,
      freeDays: 10,
      totalDays: 100,
    },
  );
  assert.equal(notifications.length, 0);

  const publicList = await requestJson("GET", "/listings");
  assert.equal(publicList.status, 200);
  assert.equal(publicList.body.data.length, 0);
  assert.equal(publicList.body.pagination.total, 0);
  const publicDetail = await requestJson("GET", `/listings/${stored._id}`);
  assert.equal(publicDetail.status, 404);
});

test("POST_SALE_COMMISSION listing requires Amanah acknowledgement and publishes when provided", async () => {
  const missing = await requestJson("POST", "/listings", {
    token: ownerToken,
    body: validListingBody({ pricingModel: "POST_SALE_COMMISSION" }),
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.errors[0].param, "amanahAcknowledged");
  assert.match(missing.body.errors[0].msg, /Amanah/i);
  assert.equal((await doubles.Listing.find({}).run()).length, 0);

  const missingAr = await requestJson("POST", "/listings?lang=ar", {
    token: ownerToken,
    body: validListingBody({ pricingModel: "POST_SALE_COMMISSION" }),
  });
  assert.equal(missingAr.status, 400);
  assert.match(missingAr.body.errors[0].msg, /[\u0600-\u06FF]/);

  const res = await requestJson("POST", "/listings", {
    token: ownerToken,
    body: validListingBody({
      pricingModel: "POST_SALE_COMMISSION",
      amanahAcknowledged: true,
    }),
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.requiresPayment, false);
  assert.equal(res.body.data.status, "approved");
  assert.equal(res.body.data.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(res.body.data.amanahAcknowledged, true);
  assert.ok(res.body.data.amanahAcknowledgedAt);
  assert.equal(res.body.data.amanahAcknowledgementVersion, "amanah-v1");
  assert.equal(notifications.length, 1);

  const stored = await findListing(
    (doc) => doc.pricingModel === "POST_SALE_COMMISSION",
  );
  const publicDetail = await requestJson("GET", `/listings/${stored._id}`);
  assert.equal(publicDetail.status, 200);
  assert.equal(Number(publicDetail.body.data.price), 250);
  assert.equal(publicDetail.body.data.pricingModel, undefined);
  assert.equal(publicDetail.body.data.prepaidPricing, undefined);
  assert.equal(publicDetail.body.data.amanahAcknowledged, undefined);

  const otherDetail = await requestJson("GET", `/listings/${stored._id}`, {
    token: otherToken,
  });
  assert.equal(otherDetail.status, 200);
  assert.equal(otherDetail.body.data.pricingModel, undefined);
  assert.equal(otherDetail.body.data.amanahAcknowledged, undefined);

  const ownerDetail = await requestJson("GET", `/listings/${stored._id}`, {
    token: ownerToken,
  });
  assert.equal(ownerDetail.status, 200);
  assert.equal(ownerDetail.body.data.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(ownerDetail.body.data.amanahAcknowledged, true);
  assert.ok(ownerDetail.body.data.amanahAcknowledgedAt);
  assert.equal(
    ownerDetail.body.data.amanahAcknowledgementVersion,
    "amanah-v1",
  );

  const publicList = await requestJson("GET", "/listings");
  assert.equal(publicList.status, 200);
  assert.equal(publicList.body.data[0].pricingModel, undefined);
  assert.equal(Number(publicList.body.data[0].price), 250);

  const ownerList = await requestJson("GET", "/listings", {
    token: ownerToken,
  });
  assert.equal(ownerList.status, 200);
  const ownItem = ownerList.body.data.find(
    (item) => item._id === stored._id,
  );
  assert.equal(ownItem.pricingModel, "POST_SALE_COMMISSION");
});

test("public listing queries keep legacy visibility but hide unpaid and expired prepaid listings", async () => {
  const now = Date.now();
  doubles.addListing({
    _id: "legacy-1",
    userId: "u-owner",
    status: "approved",
    title: "Legacy approved",
  });
  doubles.addListing({
    _id: "legacy-rejected",
    userId: "u-owner",
    status: "rejected",
    title: "Legacy rejected",
  });
  doubles.addListing({
    _id: "prepaid-pending",
    userId: "u-owner",
    status: "pending",
    pricingModel: "PREPAID",
    expiresAt: null,
    title: "Unpaid prepaid",
  });
  doubles.addListing({
    _id: "prepaid-active",
    userId: "u-owner",
    status: "approved",
    pricingModel: "PREPAID",
    expiresAt: new Date(now + 86400000),
    title: "Active prepaid",
  });
  doubles.addListing({
    _id: "prepaid-expired",
    userId: "u-owner",
    status: "approved",
    pricingModel: "PREPAID",
    expiresAt: new Date(now - 86400000),
    title: "Expired prepaid",
  });
  doubles.addListing({
    _id: "post-sale-1",
    userId: "u-owner",
    status: "approved",
    pricingModel: "POST_SALE_COMMISSION",
    expiresAt: null,
    title: "Post sale approved",
  });

  const list = await requestJson("GET", "/listings?limit=50");
  assert.equal(list.status, 200);
  const ids = list.body.data.map((item) => item._id).sort();
  assert.deepEqual(ids, ["legacy-1", "post-sale-1", "prepaid-active"]);
  assert.equal(list.body.pagination.total, 3);

  assert.equal((await requestJson("GET", "/listings/prepaid-pending")).status, 404);
  assert.equal((await requestJson("GET", "/listings/prepaid-expired")).status, 404);
  assert.equal((await requestJson("GET", "/listings/prepaid-active")).status, 200);
  assert.equal((await requestJson("GET", "/listings/legacy-1")).status, 200);

  const anonymousOwnerList = await requestJson(
    "GET",
    "/users/u-owner/listings",
  );
  assert.equal(anonymousOwnerList.status, 200);
  assert.deepEqual(
    anonymousOwnerList.body.data.map((item) => item._id).sort(),
    ["legacy-1", "post-sale-1", "prepaid-active"],
  );
  for (const item of anonymousOwnerList.body.data) {
    assert.equal(item.pricingModel, undefined);
    assert.equal(item.prepaidPricing, undefined);
    assert.equal(item.expiresAt, undefined);
  }

  const otherOwnerList = await requestJson(
    "GET",
    "/users/u-owner/listings",
    { token: otherToken },
  );
  assert.equal(otherOwnerList.status, 200);
  for (const item of otherOwnerList.body.data) {
    assert.equal(item.pricingModel, undefined);
    assert.equal(item.expiresAt, undefined);
  }

  const ownerList = await requestJson("GET", "/users/u-owner/listings", {
    token: ownerToken,
  });
  assert.equal(ownerList.status, 200);
  assert.ok(
    ownerList.body.data.some((item) => item._id === "prepaid-pending"),
    "owner sees their unpaid prepaid listing in the seller dashboard",
  );
  const ownerPrepaid = ownerList.body.data.find(
    (item) => item._id === "prepaid-active",
  );
  assert.equal(ownerPrepaid.pricingModel, "PREPAID");
  assert.ok(ownerPrepaid.expiresAt);
});

test("prepaid payment endpoint requires auth, ownership and creates or reuses the SAR 115 invoice", async () => {
  doubles.addListing({
    _id: "listing-prepaid",
    userId: "u-owner",
    title: "Prepaid car",
    status: "pending",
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
  });
  doubles.addListing({
    _id: "listing-post",
    userId: "u-owner",
    status: "approved",
    pricingModel: "POST_SALE_COMMISSION",
  });

  const noToken = await requestJson(
    "POST",
    "/listings/listing-prepaid/prepaid-payment",
  );
  assert.equal(noToken.status, 401);

  const other = await requestJson(
    "POST",
    "/listings/listing-prepaid/prepaid-payment",
    { token: otherToken },
  );
  assert.equal(other.status, 403);
  assert.equal(other.body.code, "NOT_OWNER");

  const notPrepaid = await requestJson(
    "POST",
    "/listings/listing-post/prepaid-payment",
    { token: ownerToken },
  );
  assert.equal(notPrepaid.status, 409);
  assert.equal(notPrepaid.body.code, "NOT_PREPAID_LISTING");

  const created = await requestJson(
    "POST",
    "/listings/listing-prepaid/prepaid-payment",
    { token: ownerToken },
  );
  assert.equal(created.status, 201);
  assert.equal(created.body.success, true);
  assert.equal(created.body.data.payment.status, "pending");
  assert.equal(created.body.data.payment.amountMinor, 11500);
  assert.equal(created.body.data.payment.baseAmountMinor, 10000);
  assert.equal(created.body.data.payment.vatAmountMinor, 1500);
  assert.equal(created.body.data.payment.currency, "SAR");
  assert.equal(created.body.data.payment.invoiceId, "invoice-1");
  assert.equal(created.body.data.listing.status, "pending");
  assert.equal(created.body.data.closure, null);
  assert.equal(fetchCalls.length, 1);
  const providerBody = JSON.parse(fetchCalls[0].options.body);
  assert.equal(providerBody.InvoiceValue, 115);
  assert.equal(providerBody.DisplayCurrencyIso, "SAR");

  const reused = await requestJson(
    "POST",
    "/listings/listing-prepaid/prepaid-payment",
    { token: ownerToken },
  );
  assert.equal(reused.status, 200);
  assert.equal(reused.body.reused, true);
  assert.equal(reused.body.data.payment.id, created.body.data.payment.id);
  assert.equal(fetchCalls.length, 1);

  const state = await requestJson(
    "GET",
    "/listings/listing-prepaid/payment-state",
    { token: ownerToken },
  );
  assert.equal(state.status, 200);
  assert.equal(state.body.data.payment.id, created.body.data.payment.id);
  assert.equal(state.body.data.listing.status, "pending");

  const stateForbidden = await requestJson(
    "GET",
    "/listings/listing-prepaid/payment-state",
    { token: otherToken },
  );
  assert.equal(stateForbidden.status, 403);

  const stateAdmin = await requestJson(
    "GET",
    "/listings/listing-prepaid/payment-state",
    { token: adminToken },
  );
  assert.equal(stateAdmin.status, 200);
});

test("PUT cannot change pricingModel and paid prepaid listings cannot be deleted", async () => {
  doubles.addListing({
    _id: "listing-legacy",
    userId: "u-owner",
    category: "cat-cars",
    condition: "used",
    city: "riyadh",
    status: "approved",
    title: "Legacy listing",
  });
  const changed = await requestJson("PUT", "/listings/listing-legacy", {
    token: ownerToken,
    body: { pricingModel: "PREPAID" },
  });
  assert.equal(changed.status, 409);
  assert.equal(changed.body.code, "PRICING_MODEL_IMMUTABLE");
  assert.match(changed.body.message, /cannot be changed/);

  const changedAr = await requestJson(
    "PUT",
    "/listings/listing-legacy?lang=ar",
    { token: ownerToken, body: { pricingModel: "POST_SALE_COMMISSION" } },
  );
  assert.equal(changedAr.status, 409);
  assert.match(changedAr.body.message, /[\u0600-\u06FF]/);

  const keptSame = await requestJson("PUT", "/listings/listing-legacy", {
    token: ownerToken,
    body: { pricingModel: undefined, category: "cat-cars", condition: "used" },
  });
  assert.equal(keptSame.status, 200);
  assert.equal(doubles.getListing("listing-legacy").pricingModel, undefined);

  doubles.addListing({
    _id: "listing-paid",
    userId: "u-owner",
    status: "approved",
    pricingModel: "PREPAID",
    activatedAt: new Date("2026-12-20T09:00:00.000Z"),
    expiresAt: new Date("2027-03-30T09:00:00.000Z"),
    prepaidPayment: "payment-1",
  });
  const deletePaid = await requestJson("DELETE", "/listings/listing-paid", {
    token: ownerToken,
  });
  assert.equal(deletePaid.status, 409);
  assert.equal(deletePaid.body.code, "LISTING_PAYMENT_PRESERVED");
  assert.ok(doubles.getListing("listing-paid"));

  doubles.addListing({
    _id: "listing-unpaid",
    userId: "u-owner",
    status: "pending",
    pricingModel: "PREPAID",
  });
  const deleteUnpaid = await requestJson("DELETE", "/listings/listing-unpaid", {
    token: ownerToken,
  });
  assert.equal(deleteUnpaid.status, 200);
  assert.equal(doubles.getListing("listing-unpaid"), null);
});

test("POST_SALE closure route validates sale price and confirmation, then computes 1% commission", async () => {
  doubles.addListing({
    _id: "listing-sale",
    userId: "u-owner",
    title: "Post-sale car",
    price: 25000,
    status: "approved",
    pricingModel: "POST_SALE_COMMISSION",
    amanahAcknowledged: true,
    amanahAcknowledgedAt: new Date("2026-12-01T09:00:00.000Z"),
  });
  doubles.addCommissionSetting({
    _id: "commission-1",
    amountMinor: 5050,
    currency: "SAR",
    version: 1,
    isActive: true,
  });

  const missingPrice = await requestJson("POST", "/listings/listing-sale/closure", {
    token: ownerToken,
    body: { sold: true },
  });
  assert.equal(missingPrice.status, 400);
  assert.equal(missingPrice.body.code, "SALE_PRICE_REQUIRED");
  assert.match(missingPrice.body.message, /actual selling price/i);

  const missingPriceAr = await requestJson(
    "POST",
    "/listings/listing-sale/closure?lang=ar",
    { token: ownerToken, body: { sold: true } },
  );
  assert.equal(missingPriceAr.status, 400);
  assert.match(missingPriceAr.body.message, /[\u0600-\u06FF]/);

  const unconfirmed = await requestJson("POST", "/listings/listing-sale/closure", {
    token: ownerToken,
    body: { sold: true, salePrice: "1000.50" },
  });
  assert.equal(unconfirmed.status, 400);
  assert.equal(unconfirmed.body.code, "SALE_CONFIRMATION_REQUIRED");

  const invalidPrice = await requestJson("POST", "/listings/listing-sale/closure", {
    token: ownerToken,
    body: { sold: true, salePrice: "10.999", saleConfirmed: true },
  });
  assert.equal(invalidPrice.status, 400);
  assert.equal(invalidPrice.body.code, "SALE_PRICE_INVALID");

  const created = await requestJson("POST", "/listings/listing-sale/closure", {
    token: ownerToken,
    body: { sold: true, salePrice: "1000.50", saleConfirmed: true },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.success, true);
  assert.equal(created.body.data.paymentRequired, true);
  assert.equal(created.body.data.closure.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(created.body.data.closure.actualSalePriceMinor, 100050);
  assert.equal(created.body.data.closure.commissionRatePercent, 1);
  // 100050 halalas * 1% = 1000.5 -> 1001 halalas
  assert.equal(created.body.data.closure.commissionAmountMinor, 1001);
  assert.equal(created.body.data.payment.amountMinor, 1001);
  assert.equal(created.body.data.payment.currency, "SAR");
  assert.equal(created.body.data.payment.salePriceMinor, 100050);
  assert.equal(created.body.data.listing.status, "approved");
  assert.equal(fetchCalls.length, 1);
  const providerBody = JSON.parse(fetchCalls[0].options.body);
  assert.equal(providerBody.InvoiceValue, 10.01);
  assert.equal(providerBody.DisplayCurrencyIso, "SAR");

  const duplicate = await requestJson("POST", "/listings/listing-sale/closure", {
    token: ownerToken,
    body: { sold: true, salePrice: "1000.50", saleConfirmed: true },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, "CLOSURE_PAYMENT_PENDING");
  assert.equal(fetchCalls.length, 1);
});

test("PREPAID sold closure route closes without payment or commission", async () => {
  doubles.addListing({
    _id: "listing-prepaid-active",
    userId: "u-owner",
    title: "Active prepaid",
    price: 25000,
    status: "approved",
    pricingModel: "PREPAID",
    activatedAt: new Date("2026-12-20T09:00:00.000Z"),
    expiresAt: new Date("2027-03-30T09:00:00.000Z"),
  });
  const res = await requestJson(
    "POST",
    "/listings/listing-prepaid-active/closure",
    {
      token: ownerToken,
      body: { sold: true },
    },
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.paymentRequired, false);
  assert.equal(res.body.data.paymentRequired, false);
  assert.equal(res.body.data.payment, null);
  assert.equal(res.body.data.closure.closureType, "sold");
  assert.equal(res.body.data.closure.status, "closed");
  assert.equal(res.body.data.closure.pricingModel, "PREPAID");
  assert.equal(res.body.data.closure.commissionAmountMinor, null);
  assert.equal(res.body.data.listing.status, "closed");
  assert.equal(doubles.getListing("listing-prepaid-active").status, "closed");
  assert.equal(fetchCalls.length, 0);
  assert.equal(doubles.getPayments().length, 0);
});
