const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const jwt = require("jsonwebtoken");
const { createClosureTestDoubles } = require("./_closureFakes");

const SECRET = "closure-routes-test-secret";
process.env.JWT_SECRET = SECRET;
process.env.MYFATOORAH_ENVIRONMENT = "sandbox";
process.env.MYFATOORAH_API_URL = "https://apitest.myfatoorah.com";
process.env.MYFATOORAH_API_KEY = "route-test-api-key";
process.env.MYFATOORAH_WEBHOOK_SECRET = "route-test-webhook-secret";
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

const express = require("express");
const listingRoutes = require("../routes/listings");

const nodeFetchPath = require.resolve("node-fetch");
const originalNodeFetch = require("node-fetch");
let fetchMode = "ok";
let fetchCalls = [];
const mockFetch = async (url, options = {}) => {
  fetchCalls.push({ url, options });
  if (fetchMode === "network-error") {
    throw new TypeError("fetch failed");
  }
  if (fetchMode === "provider-error") {
    return {
      ok: false,
      status: 500,
      json: async () => ({
        IsSuccess: false,
        Message: "Provider temporarily unavailable",
      }),
    };
  }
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

test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/listings", listingRoutes);
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    return res.status(500).json({ success: false, error: err.message });
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}/api/listings`;
});

test.after(async () => {
  require.cache[nodeFetchPath].exports = originalNodeFetch;
  if (server) await new Promise((resolve) => server.close(resolve));
});

test.beforeEach(() => {
  doubles.reset();
  fetchCalls = [];
  fetchMode = "ok";
  doubles.addListing({
    _id: "listing-1",
    userId: "u-owner",
    status: "approved",
    title: "Owner listing",
  });
});

test("closure endpoints require authentication and a boolean sold value", async () => {
  const noToken = await requestJson("POST", "/listing-1/closure", {
    body: { sold: false },
  });
  assert.equal(noToken.status, 401);

  const missingSold = await requestJson("POST", "/listing-1/closure", {
    token: ownerToken,
    body: {},
  });
  assert.equal(missingSold.status, 400);
  assert.equal(missingSold.body.success, false);
  assert.equal(missingSold.body.errors[0].param, "sold");

  const stringSold = await requestJson("POST", "/listing-1/closure", {
    token: ownerToken,
    body: { sold: "false" },
  });
  assert.equal(stringSold.status, 400);

  const arabic = await requestJson(
    "POST",
    "/listing-1/closure?lang=ar",
    { token: ownerToken, body: {} },
  );
  assert.equal(arabic.status, 400);
  assert.match(arabic.body.errors[0].msg, /[\u0600-\u06FF]/);
  assert.equal(doubles.getListing("listing-1").status, "approved");
  assert.equal(doubles.getClosures().length, 0);
});

test("NO closure closes the listing once, hides it from public queries and rejects duplicates", async () => {
  const res = await requestJson("POST", "/listing-1/closure", {
    token: ownerToken,
    body: { sold: false },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.closure.closureType, "no_sale");
  assert.equal(res.body.data.closure.status, "closed");
  assert.equal(res.body.data.listing.status, "closed");
  assert.equal(res.body.message, "Advertisement closed successfully");
  assert.equal(doubles.getListing("listing-1").status, "closed");
  assert.equal(doubles.getClosures().length, 1);
  assert.equal(doubles.getPayments().length, 0);
  assert.equal(fetchCalls.length, 0);

  const publicDetail = await requestJson("GET", "/listing-1");
  assert.equal(publicDetail.status, 404);
  const publicList = await requestJson("GET", "/");
  assert.equal(publicList.status, 200);
  assert.deepEqual(publicList.body.data, []);
  assert.equal(publicList.body.pagination.total, 0);

  const duplicate = await requestJson("POST", "/listing-1/closure", {
    token: ownerToken,
    body: { sold: false },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, "LISTING_ALREADY_CLOSED");
  assert.equal(doubles.getClosures().length, 1);

  const secondSaleAttempt = await requestJson("POST", "/listing-1/closure", {
    token: ownerToken,
    body: { sold: true },
  });
  assert.equal(secondSaleAttempt.status, 409);
  assert.equal(secondSaleAttempt.body.code, "LISTING_ALREADY_CLOSED");
  assert.equal(fetchCalls.length, 0);
});

test("non-owner cannot close a listing", async () => {
  const res = await requestJson("POST", "/listing-1/closure", {
    token: otherToken,
    body: { sold: false },
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.code, "NOT_OWNER");
  assert.equal(doubles.getListing("listing-1").status, "approved");
  assert.equal(doubles.getClosures().length, 0);
});

test("YES closure rejects when commission is not configured in the requested language", async () => {
  const res = await requestJson(
    "POST",
    "/listing-1/closure?lang=ar",
    { token: ownerToken, body: { sold: true } },
  );
  assert.equal(res.status, 409);
  assert.equal(res.body.code, "COMMISSION_NOT_CONFIGURED");
  assert.match(res.body.message, /[\u0600-\u06FF]/);
  assert.equal(doubles.getListing("listing-1").status, "approved");
  assert.equal(doubles.getClosures().length, 0);
  assert.equal(doubles.getPayments().length, 0);
  assert.equal(fetchCalls.length, 0);
});

test("YES closure creates a pending MyFatoorah payment, keeps listing active and prevents duplicates", async () => {
  doubles.addCommissionSetting({
    _id: "commission-1",
    amountMinor: 5050,
    currency: "SAR",
    version: 2,
    isActive: true,
  });

  const res = await requestJson("POST", "/listing-1/closure", {
    token: ownerToken,
    body: { sold: true },
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.closure.closureType, "sold");
  assert.equal(res.body.data.closure.status, "awaiting_payment");
  assert.equal(res.body.data.closure.commissionAmountMinor, 5050);
  assert.equal(res.body.data.closure.commissionCurrency, "SAR");
  assert.equal(res.body.data.closure.commissionVersion, 2);
  assert.equal(res.body.data.closure.commissionSetting, "commission-1");
  assert.equal(res.body.data.payment.status, "pending");
  assert.equal(res.body.data.payment.amountMinor, 5050);
  assert.equal(res.body.data.payment.currency, "SAR");
  assert.equal(res.body.data.payment.invoiceId, "invoice-1");
  assert.equal(
    res.body.data.payment.invoiceUrl,
    "https://demo.myfatoorah.com/ie/1",
  );
  assert.ok(res.body.data.payment.internalReference);
  assert.equal(res.body.data.listing.status, "approved");

  assert.equal(fetchCalls.length, 1);
  assert.equal(
    fetchCalls[0].url,
    "https://apitest.myfatoorah.com/v2/SendPayment",
  );
  assert.equal(
    fetchCalls[0].options.headers.Authorization,
    "Bearer route-test-api-key",
  );
  const providerBody = JSON.parse(fetchCalls[0].options.body);
  assert.equal(providerBody.InvoiceValue, 50.5);
  assert.equal(providerBody.DisplayCurrencyIso, "SAR");
  assert.equal(
    providerBody.CustomerReference,
    res.body.data.payment.internalReference,
  );
  assert.equal(
    providerBody.CallBackUrl,
    "https://shop.example.com/payment/callback",
  );

  // Listing is still publicly visible until payment is verified.
  assert.equal(doubles.getListing("listing-1").status, "approved");
  const publicDetail = await requestJson("GET", "/listing-1");
  assert.equal(publicDetail.status, 200);

  const duplicate = await requestJson("POST", "/listing-1/closure", {
    token: ownerToken,
    body: { sold: true },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, "CLOSURE_PAYMENT_PENDING");
  assert.equal(fetchCalls.length, 1);
  assert.equal(doubles.getPayments().length, 1);

  const ownerClosure = await requestJson("GET", "/listing-1/closure", {
    token: ownerToken,
  });
  assert.equal(ownerClosure.status, 200);
  assert.equal(ownerClosure.body.data.closure.status, "awaiting_payment");
  assert.equal(ownerClosure.body.data.payment.status, "pending");
  assert.equal(ownerClosure.body.data.payment.amountMinor, 5050);
  assert.equal(ownerClosure.body.data.listing.title, "Owner listing");
  assert.equal(ownerClosure.body.data.listing.status, "approved");

  const otherClosure = await requestJson("GET", "/listing-1/closure", {
    token: otherToken,
  });
  assert.equal(otherClosure.status, 403);
  assert.equal(otherClosure.body.code, "NOT_OWNER");

  const adminClosure = await requestJson("GET", "/listing-1/closure", {
    token: adminToken,
  });
  assert.equal(adminClosure.status, 200);
  assert.equal(adminClosure.body.data.payment.id, res.body.data.payment.id);
});

test("YES closure payment provider failure leaves the listing active and records failure", async () => {
  doubles.addCommissionSetting({
    _id: "commission-1",
    amountMinor: 5050,
    currency: "SAR",
    version: 2,
    isActive: true,
  });
  fetchMode = "provider-error";

  const res = await requestJson("POST", "/listing-1/closure", {
    token: ownerToken,
    body: { sold: true },
  });
  assert.equal(res.status, 502);
  assert.equal(res.body.success, false);
  assert.equal(res.body.code, "PAYMENT_INIT_FAILED");
  assert.equal(doubles.getListing("listing-1").status, "approved");
  const payment = doubles.getPayments()[0];
  assert.equal(payment.status, "failed");
  assert.equal(payment.failureCode, "MYFATOORAH_HTTP_ERROR");
  assert.match(payment.failureReason, /Provider temporarily unavailable/);
  assert.equal(doubles.getClosures()[0].status, "payment_failed");
  const publicDetail = await requestJson("GET", "/listing-1");
  assert.equal(publicDetail.status, 200);
});

test("closure status endpoint returns 404 when no closure exists", async () => {
  const res = await requestJson("GET", "/listing-1/closure", {
    token: ownerToken,
  });
  assert.equal(res.status, 404);
  assert.equal(res.body.code, "CLOSURE_NOT_FOUND");
});
