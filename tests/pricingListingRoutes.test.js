const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const jwt = require("jsonwebtoken");
const { createClosureTestDoubles } = require("./_closureFakes");
const {
  OWNER_ONLY_PRICING_FIELDS,
} = require("../utils/listingPrivacy");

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
    favorites: [],
  },
  "u-other": {
    _id: "u-other",
    name: "Other User",
    email: "other@example.com",
    role: "user",
    emailVerified: true,
    favorites: [],
  },
  "u-admin": {
    _id: "u-admin",
    name: "Admin User",
    email: "admin@example.com",
    role: "ADMIN",
    emailVerified: true,
    favorites: [],
  },
};

const buildFakeUser = (id) => {
  const base = fakeUsers[String(id)];
  if (!base) return null;
  return {
    ...base,
    favorites: Array.isArray(base.favorites) ? [...base.favorites] : [],
    async save() {
      base.favorites = [...(this.favorites || [])];
      return this;
    },
  };
};

const userModelPath = require.resolve("../models/User");
require.cache[userModelPath] = {
  id: userModelPath,
  filename: userModelPath,
  loaded: true,
  exports: {
    findById(id) {
      const resolve = () => buildFakeUser(id);
      const query = {
        select: async () => resolve(),
        populate: async () => {
          const doc = resolve();
          if (!doc) return null;
          doc.favorites = (doc.favorites || [])
            .map((entry) => {
              const listingId =
                entry && typeof entry === "object" ? entry._id : entry;
              return doubles.getListing(listingId);
            })
            .filter(Boolean);
          return doc;
        },
        then: (onFulfilled, onRejected) =>
          Promise.resolve(resolve()).then(onFulfilled, onRejected),
        catch: (onRejected) =>
          Promise.resolve(resolve()).catch(onRejected),
        finally: (onFinally) =>
          Promise.resolve(resolve()).finally(onFinally),
      };
      return query;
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

const nodeFetchPath = require.resolve("node-fetch");
const originalNodeFetch = require("node-fetch");
let fetchCalls = [];
const mockFetch = async (url, options = {}) => {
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
require.cache[nodeFetchPath].exports = mockFetch;

const express = require("express");
const listingRoutes = require("../routes/listings");
const userRoutes = require("../routes/users");
const adminRoutes = require("../routes/admin");

const ioEmits = [];
const fakeIo = {
  emit(event, payload) {
    ioEmits.push({ room: "broadcast", event, payload });
  },
  to(room) {
    return {
      emit(event, payload) {
        ioEmits.push({ room, event, payload });
      },
    };
  },
};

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
  doubles.Listing.db = { readyState: 1 };
  const app = express();
  app.set("io", fakeIo);
  app.use(express.json());
  app.use("/api/listings", listingRoutes);
  app.use("/api/users", userRoutes);
  app.use("/api/admin", adminRoutes);
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    return res.status(500).json({ success: false, error: err.message });
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});

test.after(async () => {
  require.cache[nodeFetchPath].exports = originalNodeFetch;
  if (server) await new Promise((resolve) => server.close(resolve));
});

test.beforeEach(() => {
  doubles.reset();
  notifications.length = 0;
  ioEmits.length = 0;
  fetchCalls = [];
  for (const user of Object.values(fakeUsers)) {
    user.favorites = [];
  }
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

test("POST and PUT listings enforce the 10 SAR minimum product price with localized errors", async () => {
  const baseBody = (price) =>
    validListingBody({
      price,
      pricingModel: "POST_SALE_COMMISSION",
      amanahAcknowledged: true,
    });

  for (const [price, expectedMessage] of [
    ["9.99", "The minimum product price is 10 SAR."],
    ["0.01", "The minimum product price is 10 SAR."],
    ["-5", "Value must be a number"],
    ["abc", "Value must be a number"],
  ]) {
    const res = await requestJson("POST", "/listings", {
      token: ownerToken,
      body: baseBody(price),
    });
    assert.equal(res.status, 400, `POST price ${price}`);
    assert.equal(res.body.success, false);
    assert.equal(res.body.errors[0].param, "price");
    assert.equal(res.body.errors[0].msg, expectedMessage);
    assert.equal((await doubles.Listing.find({}).run()).length, 0);
  }

  const belowAr = await requestJson("POST", "/listings?lang=ar", {
    token: ownerToken,
    body: baseBody("9.99"),
  });
  assert.equal(belowAr.status, 400);
  assert.equal(
    belowAr.body.errors[0].msg,
    "أقل سعر مسموح للمنتج هو 10 ريال سعودي.",
  );

  const created = await requestJson("POST", "/listings", {
    token: ownerToken,
    body: baseBody("10"),
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.success, true);
  assert.equal(created.body.data.status, "approved");

  const above = await requestJson("POST", "/listings", {
    token: ownerToken,
    body: baseBody("10.01"),
  });
  assert.equal(above.status, 201);
  assert.equal((await doubles.Listing.find({}).run()).length, 2);

  doubles.addListing({
    _id: "listing-update-price",
    userId: "u-owner",
    title: "Update price listing",
    description: "Description",
    price: 250,
    category: "cat-cars",
    condition: "used",
    listingType: "sale",
    city: "riyadh",
    status: "approved",
    pricingModel: "POST_SALE_COMMISSION",
  });
  for (const price of ["9.99", "0.49", "1"]) {
    const update = await requestJson(
      "PUT",
      "/listings/listing-update-price",
      {
        token: ownerToken,
        body: { price },
      },
    );
    assert.equal(update.status, 400, `PUT price ${price}`);
    assert.equal(update.body.errors[0].param, "price");
    assert.equal(
      update.body.errors[0].msg,
      "The minimum product price is 10 SAR.",
    );
    assert.equal(doubles.getListing("listing-update-price").price, 250);
  }

  const updateBelowAr = await requestJson(
    "PUT",
    "/listings/listing-update-price?lang=ar",
    { token: ownerToken, body: { price: "9.99" } },
  );
  assert.equal(updateBelowAr.status, 400);
  assert.equal(
    updateBelowAr.body.errors[0].msg,
    "أقل سعر مسموح للمنتج هو 10 ريال سعودي.",
  );

  const updateAtMinimum = await requestJson(
    "PUT",
    "/listings/listing-update-price",
    { token: ownerToken, body: { price: "10" } },
  );
  assert.equal(updateAtMinimum.status, 200);
  assert.equal(doubles.getListing("listing-update-price").price, "10");

  const updateAbove = await requestJson(
    "PUT",
    "/listings/listing-update-price",
    { token: ownerToken, body: { price: "10.01" } },
  );
  assert.equal(updateAbove.status, 200);
  assert.equal(doubles.getListing("listing-update-price").price, "10.01");
});

test("admin approval rejects publishing listings priced below 10 SAR", async () => {
  doubles.addListing({
    _id: "admin-low-price",
    userId: "u-owner",
    title: "Low price pending",
    price: "9.99",
    status: "pending",
    pricingModel: "POST_SALE_COMMISSION",
  });
  const res = await requestJson("PUT", "/admin/listings/admin-low-price/approved", {
    token: adminToken,
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, "PRODUCT_PRICE_BELOW_MINIMUM");
  assert.equal(res.body.message, "The minimum product price is 10 SAR.");
  assert.equal(doubles.getListing("admin-low-price").status, "pending");

  const arabic = await requestJson(
    "PUT",
    "/admin/listings/admin-low-price/approved?lang=ar",
    { token: adminToken },
  );
  assert.equal(arabic.status, 400);
  assert.equal(
    arabic.body.message,
    "أقل سعر مسموح للمنتج هو 10 ريال سعودي.",
  );

  doubles.addListing({
    _id: "admin-min-price",
    userId: "u-owner",
    title: "Minimum price pending",
    price: "10",
    status: "pending",
    pricingModel: "POST_SALE_COMMISSION",
  });
  const approved = await requestJson(
    "PUT",
    "/admin/listings/admin-min-price/approved",
    { token: adminToken },
  );
  assert.equal(approved.status, 200);
  assert.equal(doubles.getListing("admin-min-price").status, "approved");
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
    price: 250,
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

test("prepaid payment initiation rejects legacy unpaid listings priced below 10 SAR without creating a payment", async () => {
  doubles.addListing({
    _id: "listing-prepaid-low",
    userId: "u-owner",
    title: "Legacy low price prepaid",
    price: "9.99",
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

  const res = await requestJson(
    "POST",
    "/listings/listing-prepaid-low/prepaid-payment",
    { token: ownerToken },
  );
  assert.equal(res.status, 400);
  assert.equal(res.body.code, "PRODUCT_PRICE_BELOW_MINIMUM");
  assert.equal(res.body.message, "The minimum product price is 10 SAR.");

  const arabic = await requestJson(
    "POST",
    "/listings/listing-prepaid-low/prepaid-payment?lang=ar",
    { token: ownerToken },
  );
  assert.equal(arabic.status, 400);
  assert.equal(
    arabic.body.message,
    "أقل سعر مسموح للمنتج هو 10 ريال سعودي.",
  );
  assert.equal(doubles.getPayments().length, 0);
  assert.equal(fetchCalls.length, 0);
  assert.equal(doubles.getListing("listing-prepaid-low").status, "pending");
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

test("POST_SALE closure route enforces the 1 SAR minimum and ignores client-supplied amount fields", async () => {
  doubles.addListing({
    _id: "listing-sale-min",
    userId: "u-owner",
    title: "Low price sale",
    price: 50,
    status: "approved",
    pricingModel: "POST_SALE_COMMISSION",
    amanahAcknowledged: true,
    amanahAcknowledgedAt: new Date("2026-12-01T09:00:00.000Z"),
  });

  const created = await requestJson(
    "POST",
    "/listings/listing-sale-min/closure",
    {
      token: ownerToken,
      body: {
        sold: true,
        salePrice: "50.00",
        saleConfirmed: true,
        // Tampered client amounts must never affect the backend calculation.
        commissionAmountMinor: 1,
        amountMinor: 1,
        commissionRatePercent: 50,
      },
    },
  );
  assert.equal(created.status, 201);
  assert.equal(created.body.data.closure.actualSalePriceMinor, 5000);
  assert.equal(created.body.data.closure.commissionAmountMinor, 100);
  assert.equal(created.body.data.closure.minimumCommissionApplied, true);
  assert.equal(created.body.data.payment.amountMinor, 100);
  assert.equal(created.body.data.payment.commissionAmountMinor, 100);
  assert.equal(created.body.data.payment.minimumCommissionApplied, true);
  const providerBody = JSON.parse(fetchCalls[0].options.body);
  assert.equal(providerBody.InvoiceValue, 1);
  assert.equal(providerBody.DisplayCurrencyIso, "SAR");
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

const addProtectedListing = (overrides = {}) =>
  doubles.addListing({
    title: "Protected listing",
    description: "Public description",
    price: 1234,
    status: "approved",
    images: ["photo.jpg"],
    userId: "u-owner",
    category: "cat-cars",
    condition: "used",
    city: "riyadh",
    pricingModel: "POST_SALE_COMMISSION",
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
    amanahAcknowledged: true,
    amanahAcknowledgedAt: new Date("2026-12-01T09:00:00.000Z"),
    amanahAcknowledgementVersion: "amanah-v1",
    activatedAt: new Date("2026-12-20T09:00:00.000Z"),
    expiresAt: new Date("2027-03-30T09:00:00.000Z"),
    prepaidPayment: "payment-protected",
    ...overrides,
  });

const assertNoProtectedFields = (value, label) => {
  for (const field of OWNER_ONLY_PRICING_FIELDS) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(value, field),
      false,
      `${label} must not expose ${field}`,
    );
  }
};

const assertProtectedAbsent = (listing, label) => {
  assertNoProtectedFields(listing, label);
  assert.ok(listing._id);
  assert.ok(listing.title);
  assert.ok(listing.price !== undefined);
  assert.ok(listing.status);
  assert.ok(Array.isArray(listing.images));
};

test("public collection and detail endpoints hide all owner-only pricing fields for anonymous, non-owner and admin viewers, while the owner keeps them", async () => {
  const listing = addProtectedListing({ _id: "privacy-detail" });

  for (const [label, options] of [
    ["anonymous collection", {}],
    ["non-owner collection", { token: otherToken }],
    ["admin collection", { token: adminToken }],
  ]) {
    const res = await requestJson("GET", "/listings?limit=50", options);
    assert.equal(res.status, 200);
    const item = res.body.data.find((entry) => entry._id === listing._id);
    assert.ok(item, `${label} should include the listing`);
    assertProtectedAbsent(item, label);
    assert.equal(Number(item.price), 1234);
  }

  for (const [label, options] of [
    ["anonymous detail", {}],
    ["non-owner detail", { token: otherToken }],
    ["admin detail via public endpoint", { token: adminToken }],
  ]) {
    const res = await requestJson("GET", `/listings/${listing._id}`, options);
    assert.equal(res.status, 200);
    assertProtectedAbsent(res.body.data, label);
    assert.equal(Number(res.body.data.price), 1234);
    assert.equal(res.body.data.title, "Protected listing");
  }

  const ownerDetail = await requestJson("GET", `/listings/${listing._id}`, {
    token: ownerToken,
  });
  assert.equal(ownerDetail.status, 200);
  assert.equal(ownerDetail.body.data.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(ownerDetail.body.data.prepaidPricing.totalAmountMinor, 11500);
  assert.equal(ownerDetail.body.data.amanahAcknowledged, true);
  assert.equal(
    ownerDetail.body.data.amanahAcknowledgedAt,
    "2026-12-01T09:00:00.000Z",
  );
  assert.equal(ownerDetail.body.data.amanahAcknowledgementVersion, "amanah-v1");
  assert.equal(
    ownerDetail.body.data.activatedAt,
    "2026-12-20T09:00:00.000Z",
  );
  assert.equal(ownerDetail.body.data.expiresAt, "2027-03-30T09:00:00.000Z");
  assert.equal(ownerDetail.body.data.prepaidPayment, "payment-protected");
});

test("profile listings keep owner pricing for the owner and hide pending/prepaid details from anonymous, non-owner and admin viewers", async () => {
  addProtectedListing({ _id: "profile-owner" });
  addProtectedListing({
    _id: "profile-pending-prepaid",
    title: "Pending prepaid",
    status: "pending",
    pricingModel: "PREPAID",
    activatedAt: null,
    expiresAt: null,
    prepaidPayment: null,
  });
  addProtectedListing({
    _id: "profile-other",
    title: "Other seller listing",
    userId: "u-other",
  });

  for (const [label, options] of [
    ["anonymous profile", {}],
    ["non-owner profile", { token: otherToken }],
    ["admin public profile", { token: adminToken }],
  ]) {
    const res = await requestJson("GET", "/users/u-owner/listings", options);
    assert.equal(res.status, 200);
    const ids = res.body.data.map((item) => item._id);
    assert.ok(ids.includes("profile-owner"), `${label} sees public owner listing`);
    assert.equal(
      ids.includes("profile-pending-prepaid"),
      false,
      `${label} must not see unpaid prepaid listings`,
    );
    assert.equal(
      ids.includes("profile-other"),
      false,
      `${label} must only see listings belonging to the requested profile`,
    );
    for (const item of res.body.data) {
      assertProtectedAbsent(item, `${label} owner listing`);
    }

    const otherProfile = await requestJson("GET", "/users/u-other/listings", options);
    assert.equal(otherProfile.status, 200);
    const otherIds = otherProfile.body.data.map((item) => item._id);
    assert.deepEqual(otherIds, ["profile-other"]);
    if (label === "non-owner profile") {
      // u-other is the owner of profile-other, so their own profile keeps
      // their owner-only pricing metadata.
      assert.equal(otherProfile.body.data[0].pricingModel, "POST_SALE_COMMISSION");
      assert.equal(
        otherProfile.body.data[0].prepaidPricing.totalAmountMinor,
        11500,
      );
    } else {
      assertProtectedAbsent(
        otherProfile.body.data[0],
        `${label} listing on another seller's profile`,
      );
    }
  }

  const ownerRes = await requestJson("GET", "/users/u-owner/listings", {
    token: ownerToken,
  });
  assert.equal(ownerRes.status, 200);
  const ownerIds = ownerRes.body.data.map((item) => item._id);
  assert.ok(ownerIds.includes("profile-owner"));
  assert.ok(ownerIds.includes("profile-pending-prepaid"));
  const own = ownerRes.body.data.find((item) => item._id === "profile-owner");
  assert.equal(own.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(own.prepaidPricing.totalAmountMinor, 11500);
  assert.equal(own.amanahAcknowledged, true);
  assert.equal(own.prepaidPayment, "payment-protected");
  assert.ok(own.activatedAt);
  assert.ok(own.expiresAt);
});

test("favorites serialize each listing for its own owner and exclude non-public listings", async () => {
  addProtectedListing({ _id: "fav-own", title: "Owner favorite" });
  addProtectedListing({
    _id: "fav-other",
    title: "Other favorite",
    userId: "u-other",
  });
  addProtectedListing({
    _id: "fav-closed",
    title: "Closed favorite",
    status: "closed",
  });
  addProtectedListing({
    _id: "fav-pending-prepaid",
    title: "Unpaid prepaid favorite",
    status: "pending",
    pricingModel: "PREPAID",
    expiresAt: null,
  });
  addProtectedListing({
    _id: "fav-expired-prepaid",
    title: "Expired prepaid favorite",
    status: "approved",
    pricingModel: "PREPAID",
    expiresAt: new Date(Date.now() - 86400000),
  });

  fakeUsers["u-owner"].favorites = [
    "fav-own",
    "fav-other",
    "fav-closed",
    "fav-pending-prepaid",
    "fav-expired-prepaid",
  ];
  const ownerFavorites = await requestJson("GET", "/users/favorites", {
    token: ownerToken,
  });
  assert.equal(ownerFavorites.status, 200);
  assert.deepEqual(
    ownerFavorites.body.data.map((item) => item._id).sort(),
    ["fav-other", "fav-own"],
  );
  const ownFavorite = ownerFavorites.body.data.find(
    (item) => item._id === "fav-own",
  );
  assert.equal(ownFavorite.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(ownFavorite.prepaidPricing.totalAmountMinor, 11500);
  assert.equal(ownFavorite.amanahAcknowledged, true);
  assert.equal(ownFavorite.prepaidPayment, "payment-protected");
  assert.ok(ownFavorite.expiresAt);
  const otherFavorite = ownerFavorites.body.data.find(
    (item) => item._id === "fav-other",
  );
  assertProtectedAbsent(otherFavorite, "non-owner listing in owner favorites");
  assert.equal(Number(otherFavorite.price), 1234);

  fakeUsers["u-other"].favorites = ["fav-own"];
  const otherFavorites = await requestJson("GET", "/users/favorites", {
    token: otherToken,
  });
  assert.equal(otherFavorites.status, 200);
  assert.equal(otherFavorites.body.data.length, 1);
  assertProtectedAbsent(
    otherFavorites.body.data[0],
    "non-owner viewer favorites",
  );
  assert.equal(Number(otherFavorites.body.data[0].price), 1234);
});

test("create and update responses and Socket.IO listing events expose pricing only to the authorized owner", async () => {
  const created = await requestJson("POST", "/listings", {
    token: ownerToken,
    body: validListingBody({
      pricingModel: "POST_SALE_COMMISSION",
      amanahAcknowledged: true,
    }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(created.body.data.amanahAcknowledged, true);
  assert.ok(created.body.data.amanahAcknowledgedAt);
  assert.equal(created.body.data.amanahAcknowledgementVersion, "amanah-v1");

  const newListingEmits = ioEmits.filter((entry) => entry.event === "newListing");
  assert.equal(newListingEmits.length, 1);
  assert.equal(newListingEmits[0].room, "broadcast");
  const publicPayload = newListingEmits[0].payload.listing;
  assertProtectedAbsent(publicPayload, "public newListing socket payload");
  assert.equal(Number(publicPayload.price), 250);
  assert.equal(
    Object.prototype.hasOwnProperty.call(publicPayload, "amanahAcknowledged"),
    false,
  );

  const adminNotificationEmits = ioEmits.filter(
    (entry) => entry.event === "adminNotification",
  );
  assert.equal(adminNotificationEmits.length, 1);
  assert.equal(adminNotificationEmits[0].room, "admins");
  assertNoProtectedFields(
    adminNotificationEmits[0].payload,
    "adminNotification payload",
  );
  assert.equal(adminNotificationEmits[0].payload.type, "new_listing");
  assert.equal(
    typeof adminNotificationEmits[0].payload.listing,
    "string",
    "notifications must reference the listing by id rather than embed pricing data",
  );
  assert.equal(
    JSON.stringify(adminNotificationEmits[0].payload).includes("11500"),
    false,
  );
  assert.equal(
    JSON.stringify(adminNotificationEmits[0].payload).includes("amanah"),
    false,
  );

  const prepaid = await requestJson("POST", "/listings", {
    token: ownerToken,
    body: validListingBody({ pricingModel: "PREPAID" }),
  });
  assert.equal(prepaid.status, 201);
  assert.equal(prepaid.body.data.pricingModel, "PREPAID");
  assert.equal(prepaid.body.data.prepaidPricing.totalAmountMinor, 11500);
  assert.equal(prepaid.body.data.status, "pending");
  assert.equal(
    ioEmits.filter((entry) => entry.event === "newListing").length,
    1,
    "unpaid prepaid listings must not be broadcast publicly",
  );

  addProtectedListing({ _id: "update-owner" });
  const ownerUpdate = await requestJson("PUT", "/listings/update-owner", {
    token: ownerToken,
    body: { title: "Owner updated", category: "cat-cars", condition: "used" },
  });
  assert.equal(ownerUpdate.status, 200);
  assert.equal(ownerUpdate.body.data.title, "Owner updated");
  assert.equal(ownerUpdate.body.data.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(ownerUpdate.body.data.prepaidPricing.totalAmountMinor, 11500);
  assert.equal(ownerUpdate.body.data.prepaidPayment, "payment-protected");
  assert.ok(ownerUpdate.body.data.expiresAt);

  const nonOwnerUpdate = await requestJson("PUT", "/listings/update-owner", {
    token: otherToken,
    body: { title: "Should fail", category: "cat-cars", condition: "used" },
  });
  assert.equal(nonOwnerUpdate.status, 403);

  const adminUpdate = await requestJson("PUT", "/listings/update-owner", {
    token: adminToken,
    body: { title: "Admin updated", category: "cat-cars", condition: "used" },
  });
  assert.equal(adminUpdate.status, 200);
  assert.equal(adminUpdate.body.data.title, "Admin updated");
  assertProtectedAbsent(
    adminUpdate.body.data,
    "non-owner admin update response",
  );
  const storedAfterAdmin = doubles.getListing("update-owner");
  assert.equal(storedAfterAdmin.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(storedAfterAdmin.prepaidPayment, "payment-protected");
});

test("admin listing endpoint returns financial data only to authorized admins", async () => {
  addProtectedListing({ _id: "admin-listing", title: "Admin protected" });

  const anonymous = await requestJson("GET", "/admin/listings");
  assert.equal(anonymous.status, 401);

  const nonAdmin = await requestJson("GET", "/admin/listings", {
    token: otherToken,
  });
  assert.equal(nonAdmin.status, 403);

  const admin = await requestJson("GET", "/admin/listings", {
    token: adminToken,
  });
  assert.equal(admin.status, 200);
  const item = admin.body.data.find((entry) => entry._id === "admin-listing");
  assert.ok(item);
  assert.equal(item.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(item.prepaidPricing.totalAmountMinor, 11500);
  assert.equal(item.amanahAcknowledged, true);
  assert.equal(item.prepaidPayment, "payment-protected");
  assert.ok(item.activatedAt);
  assert.ok(item.expiresAt);
  assert.equal(item.financialSummary.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(item.financialSummary.prepaidPricing.totalAmountMinor, 11500);
  assert.equal(item.financialSummary.amanahAcknowledged, true);
  assert.ok(item.financialSummary.activatedAt);
  assert.ok(item.financialSummary.expiresAt);
});

test("payment state remains restricted to the owner and authorized admin", async () => {
  addProtectedListing({
    _id: "payment-state-listing",
    status: "pending",
    pricingModel: "PREPAID",
    activatedAt: null,
    expiresAt: null,
    prepaidPayment: null,
  });

  const anonymous = await requestJson(
    "GET",
    "/listings/payment-state-listing/payment-state",
  );
  assert.equal(anonymous.status, 401);

  const other = await requestJson(
    "GET",
    "/listings/payment-state-listing/payment-state",
    { token: otherToken },
  );
  assert.equal(other.status, 403);

  for (const [label, token] of [
    ["owner", ownerToken],
    ["admin", adminToken],
  ]) {
    const res = await requestJson(
      "GET",
      "/listings/payment-state-listing/payment-state",
      { token },
    );
    assert.equal(res.status, 200, `${label} payment state`);
    assert.equal(res.body.data.listing.pricingModel, "PREPAID");
    assert.equal(res.body.data.listing.prepaidPricing.totalAmountMinor, 11500);
    assert.equal(res.body.data.listing.amanahAcknowledged, true);
  }
});
