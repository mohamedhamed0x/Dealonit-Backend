const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const jwt = require("jsonwebtoken");
const { createClosureTestDoubles } = require("./_closureFakes");

const SECRET = "payment-routes-test-secret";
const WEBHOOK_SECRET = "payment-routes-webhook-secret";
process.env.JWT_SECRET = SECRET;
process.env.MYFATOORAH_ENVIRONMENT = "sandbox";
process.env.MYFATOORAH_API_URL = "https://apitest.myfatoorah.com";
process.env.MYFATOORAH_API_KEY = "routes-api-key";
process.env.MYFATOORAH_WEBHOOK_SECRET = WEBHOOK_SECRET;
process.env.MYFATOORAH_CALLBACK_URL =
  "https://shop.example.com/payment/return";
process.env.MYFATOORAH_ERROR_URL = "https://shop.example.com/payment/return";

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

const {
  buildWebhookSignaturePayload,
  computeWebhookSignature,
} = require("../services/paymentService");
const { initiateSaleClosure } = require("../services/closureService");
const express = require("express");
const paymentRoutes = require("../routes/payments");

const nodeFetchPath = require.resolve("node-fetch");
const originalNodeFetch = require("node-fetch");
let fetchCalls = [];
let fetchMode = "ok";
let providerData = null;

const mockFetch = async (url, options = {}) => {
  const body = options.body ? JSON.parse(options.body) : {};
  fetchCalls.push({ url, options, body });
  if (fetchMode === "network-error") {
    throw new TypeError("fetch failed");
  }
  if (fetchMode === "http-error") {
    return {
      ok: false,
      status: 500,
      json: async () => ({
        IsSuccess: false,
        Message: "Provider temporarily unavailable",
      }),
    };
  }
  const data =
    typeof providerData === "function" ? providerData(body) : providerData;
  return {
    ok: true,
    status: 200,
    json: async () => ({
      IsSuccess: true,
      Message: "",
      ValidationErrors: null,
      Data: data,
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

test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/payments", paymentRoutes);
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    return res.status(500).json({ success: false, error: err.message });
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}/api/payments`;
});

test.after(async () => {
  require.cache[nodeFetchPath].exports = originalNodeFetch;
  if (server) await new Promise((resolve) => server.close(resolve));
});

let referenceCounter = 0;

const initPendingSale = async (
  listingId = "listing-1",
  userId = "u-owner",
  amountMinor = 5050,
) => {
  doubles.addListing({
    _id: listingId,
    userId,
    status: "approved",
    title: `Listing ${listingId}`,
  });
  doubles.addCommissionSetting({
    _id: `commission-${listingId}`,
    amountMinor,
    currency: "SAR",
    version: 1,
    isActive: true,
  });
  const fakeProvider = doubles.provider();
  const baseCreatePayment = fakeProvider.createPayment;
  fakeProvider.createPayment = async (input) => {
    const invoice = await baseCreatePayment(input);
    return { ...invoice, invoiceId: `${listingId}-${invoice.invoiceId}` };
  };
  const result = await initiateSaleClosure(
    {
      listingId,
      userId,
      language: "en",
      payer: { name: "Owner User", email: "owner@example.com" },
    },
    {
      Listing: doubles.Listing,
      ListingClosure: doubles.ListingClosure,
      Payment: doubles.Payment,
      CommissionSetting: doubles.CommissionSetting,
      myFatoorah: fakeProvider,
      now: doubles.now,
      generateReference: () => `PAY-ROUTE-${++referenceCounter}`,
    },
  );
  return result.payment;
};

const paidProviderData = (payment, overrides = {}) => ({
  InvoiceId: payment.invoiceId,
  InvoiceStatus: "Paid",
  InvoiceValue: payment.amountMinor / 100,
  Currency: "SAR",
  CustomerReference: payment.internalReference,
  InvoiceTransactions: [
    {
      PaymentId: "provider-payment-123",
      TransactionStatus: "Success",
      TransationValue: payment.amountMinor / 100,
      Currency: "SAR",
      PaidCurrency: "SAR",
      PaymentGateway: "VISA/MASTER",
      TrackId: "provider-track-1",
      ReferenceId: "provider-ref-1",
    },
  ],
  ...overrides,
});

const webhookBodyFor = (payment, overrides = {}) => ({
  Event: {
    Code: 1,
    Name: "PAYMENT_STATUS_CHANGED",
    CountryIsoCode: "SAU",
    CreationDate: "2026-12-20T10:00:00.000Z",
    Reference: "WH-ROUTE-1",
    ...(overrides.Event || {}),
  },
  Data: {
    Invoice: {
      Id: payment.invoiceId,
      Status: "PAID",
      ExternalIdentifier: payment.internalReference,
      ...(overrides.Invoice || {}),
    },
    Transaction: {
      Status: "SUCCESS",
      PaymentId: "provider-payment-123",
      ...(overrides.Transaction || {}),
    },
  },
});

const signWebhook = (body, secret = WEBHOOK_SECRET) =>
  computeWebhookSignature(buildWebhookSignaturePayload(body), secret);

test.beforeEach(() => {
  doubles.reset();
  fetchCalls = [];
  fetchMode = "ok";
  providerData = null;
  referenceCounter = 0;
});

test("webhook rejects missing/invalid signatures and unconfigured secrets without side effects", async () => {
  const payment = await initPendingSale();
  const body = webhookBodyFor(payment);
  const signature = signWebhook(body);
  providerData = paidProviderData(payment);

  const missing = await requestJson("POST", "/myfatoorah/webhook", { body });
  assert.equal(missing.status, 401);
  assert.equal(missing.body.code, "INVALID_WEBHOOK_SIGNATURE");

  const invalid = await requestJson("POST", "/myfatoorah/webhook", {
    body,
    headers: { "myfatoorah-signature": "invalid-signature" },
  });
  assert.equal(invalid.status, 401);
  assert.equal(invalid.body.success, false);
  assert.equal(fetchCalls.length, 0);
  assert.equal(doubles.getPayments()[0].status, "pending");
  assert.equal(doubles.getListing("listing-1").status, "approved");

  delete process.env.MYFATOORAH_WEBHOOK_SECRET;
  try {
    const noSecret = await requestJson("POST", "/myfatoorah/webhook", {
      body,
      headers: { "myfatoorah-signature": signature },
    });
    assert.equal(noSecret.status, 503);
    assert.equal(noSecret.body.code, "WEBHOOK_NOT_CONFIGURED");
  } finally {
    process.env.MYFATOORAH_WEBHOOK_SECRET = WEBHOOK_SECRET;
  }
  assert.equal(fetchCalls.length, 0);
  assert.equal(doubles.getListing("listing-1").status, "approved");

  const savedKey = process.env.MYFATOORAH_API_KEY;
  delete process.env.MYFATOORAH_API_KEY;
  try {
    const unconfigured = await requestJson("POST", "/myfatoorah/webhook", {
      body,
      headers: { "myfatoorah-signature": signature },
    });
    assert.equal(unconfigured.status, 503);
    assert.equal(unconfigured.body.code, "PAYMENT_NOT_CONFIGURED");
  } finally {
    process.env.MYFATOORAH_API_KEY = savedKey;
  }
  assert.equal(fetchCalls.length, 0);
  assert.equal(doubles.getListing("listing-1").status, "approved");
});

test("valid paid webhook re-queries MyFatoorah and closes the listing once", async () => {
  const payment = await initPendingSale();
  providerData = paidProviderData(payment);
  const body = webhookBodyFor(payment);

  const res = await requestJson("POST", "/myfatoorah/webhook?lang=ar", {
    body,
    headers: { "myfatoorah-signature": signWebhook(body) },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.outcome, "paid");
  assert.equal(res.body.paymentStatus, "paid");
  assert.equal(res.body.closureStatus, "closed");

  assert.equal(fetchCalls.length, 1);
  assert.equal(
    fetchCalls[0].url,
    "https://apitest.myfatoorah.com/v2/GetPaymentStatus",
  );
  assert.equal(fetchCalls[0].options.method, "POST");
  assert.equal(
    fetchCalls[0].options.headers.Authorization,
    "Bearer routes-api-key",
  );
  assert.deepEqual(fetchCalls[0].body, {
    Key: payment.invoiceId,
    KeyType: "InvoiceId",
  });
  assert.equal(doubles.getListing("listing-1").status, "closed");
  assert.equal(doubles.getClosures()[0].status, "closed");
  const stored = doubles.getPayments()[0];
  assert.equal(stored.status, "paid");
  assert.equal(stored.paymentId, "provider-payment-123");
  assert.equal(stored.webhookEventReference, "WH-ROUTE-1");

  const duplicate = await requestJson("POST", "/myfatoorah/webhook", {
    body,
    headers: { "myfatoorah-signature": signWebhook(body) },
  });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.outcome, "already_processed");
  assert.equal(fetchCalls.length, 2);
  assert.equal(doubles.getClosures().length, 1);
  assert.equal(doubles.getPayments().length, 1);
  assert.equal(doubles.getListing("listing-1").status, "closed");
});

test("webhook with mismatched amount or currency rejects without closing", async () => {
  const amountPayment = await initPendingSale();
  providerData = paidProviderData(amountPayment, {
    InvoiceValue: 50,
  });
  const amountBody = webhookBodyFor(amountPayment);
  const amountRes = await requestJson("POST", "/myfatoorah/webhook", {
    body: amountBody,
    headers: { "myfatoorah-signature": signWebhook(amountBody) },
  });
  assert.equal(amountRes.status, 400);
  assert.equal(amountRes.body.code, "PAYMENT_AMOUNT_MISMATCH");
  assert.equal(doubles.getListing("listing-1").status, "approved");
  assert.equal(doubles.getPayments()[0].status, "pending");
  assert.equal(doubles.getClosures()[0].status, "awaiting_payment");

  doubles.reset();
  fetchCalls = [];
  referenceCounter = 0;
  const currencyPayment = await initPendingSale("listing-2");
  providerData = paidProviderData(currencyPayment, {
    Currency: "KWD",
    InvoiceTransactions: [],
  });
  const currencyBody = webhookBodyFor(currencyPayment);
  const currencyRes = await requestJson("POST", "/myfatoorah/webhook", {
    body: currencyBody,
    headers: { "myfatoorah-signature": signWebhook(currencyBody) },
  });
  assert.equal(currencyRes.status, 400);
  assert.equal(currencyRes.body.code, "PAYMENT_CURRENCY_MISMATCH");
  assert.equal(doubles.getListing("listing-2").status, "approved");
  assert.equal(doubles.getPayments()[0].status, "pending");
});

test("webhook pending, failed and canceled statuses keep listing active", async () => {
  const pendingPayment = await initPendingSale("listing-pending");
  providerData = paidProviderData(pendingPayment, {
    InvoiceStatus: "Pending",
    InvoiceTransactions: [],
  });
  const pendingBody = webhookBodyFor(pendingPayment);
  const pendingRes = await requestJson("POST", "/myfatoorah/webhook", {
    body: pendingBody,
    headers: { "myfatoorah-signature": signWebhook(pendingBody) },
  });
  assert.equal(pendingRes.status, 200);
  assert.equal(pendingRes.body.outcome, "pending");
  assert.equal(doubles.getListing("listing-pending").status, "approved");
  assert.equal(doubles.getPayments()[0].status, "pending");
  assert.equal(doubles.getClosures()[0].status, "awaiting_payment");

  const failedPayment = await initPendingSale("listing-failed");
  providerData = paidProviderData(failedPayment, {
    InvoiceStatus: "Failed",
    InvoiceTransactions: [
      {
        PaymentId: "failed-payment-1",
        TransactionStatus: "Failed",
        ErrorCode: "MF002",
        Error: "Card declined",
      },
    ],
  });
  const failedBody = webhookBodyFor(failedPayment);
  const failedRes = await requestJson("POST", "/myfatoorah/webhook", {
    body: failedBody,
    headers: { "myfatoorah-signature": signWebhook(failedBody) },
  });
  assert.equal(failedRes.status, 200);
  assert.equal(failedRes.body.outcome, "failed");
  const failedStored = doubles
    .getPayments()
    .find((item) => item.listing === "listing-failed");
  assert.equal(failedStored.status, "failed");
  assert.equal(failedStored.failureCode, "MF002");
  assert.equal(doubles.getListing("listing-failed").status, "approved");

  const canceledPayment = await initPendingSale("listing-canceled");
  providerData = paidProviderData(canceledPayment, {
    InvoiceStatus: "Canceled",
    InvoiceTransactions: [],
  });
  const canceledBody = webhookBodyFor(canceledPayment);
  const canceledRes = await requestJson("POST", "/myfatoorah/webhook", {
    body: canceledBody,
    headers: { "myfatoorah-signature": signWebhook(canceledBody) },
  });
  assert.equal(canceledRes.status, 200);
  assert.equal(canceledRes.body.outcome, "canceled");
  const canceledStored = doubles
    .getPayments()
    .find((item) => item.listing === "listing-canceled");
  assert.equal(canceledStored.status, "canceled");
  assert.equal(doubles.getListing("listing-canceled").status, "approved");
});

test("webhook unknown payment and unsupported event are acknowledged without provider calls", async () => {
  const unknown = {
    Event: {
      Code: 1,
      Name: "PAYMENT_STATUS_CHANGED",
      CreationDate: "2026-12-20T10:00:00.000Z",
      Reference: "WH-UNKNOWN",
    },
    Data: {
      Invoice: { Id: "missing-invoice", Status: "PAID", ExternalIdentifier: "X" },
      Transaction: { Status: "SUCCESS", PaymentId: "missing-payment" },
    },
  };
  const unknownRes = await requestJson("POST", "/myfatoorah/webhook", {
    body: unknown,
    headers: { "myfatoorah-signature": signWebhook(unknown) },
  });
  assert.equal(unknownRes.status, 200);
  assert.equal(unknownRes.body.ignored, true);
  assert.equal(unknownRes.body.reason, "unknown_payment");
  assert.equal(fetchCalls.length, 0);

  const unsupported = {
    Event: {
      Code: 2,
      Name: "REFUND_STATUS_CHANGED",
      CreationDate: "2026-12-20T10:00:00.000Z",
      Reference: "WH-REFUND",
    },
    Data: {},
  };
  const unsupportedRes = await requestJson("POST", "/myfatoorah/webhook", {
    body: unsupported,
    headers: { "myfatoorah-signature": signWebhook(unsupported) },
  });
  assert.equal(unsupportedRes.status, 200);
  assert.equal(unsupportedRes.body.ignored, true);
  assert.equal(unsupportedRes.body.reason, "unsupported_event");
  assert.equal(fetchCalls.length, 0);
});

test("browser verify requires authentication and ownership; client status fields are ignored", async () => {
  const payment = await initPendingSale();
  providerData = paidProviderData(payment);

  const noToken = await requestJson("POST", "/verify", {
    body: { listingId: "listing-1" },
  });
  assert.equal(noToken.status, 401);
  assert.equal(fetchCalls.length, 0);

  const otherUser = await requestJson("POST", "/verify", {
    token: otherToken,
    body: { listingId: "listing-1" },
  });
  assert.equal(otherUser.status, 403);
  assert.equal(otherUser.body.code, "PAYMENT_NOT_ALLOWED");
  assert.equal(fetchCalls.length, 0);
  assert.equal(doubles.getListing("listing-1").status, "approved");

  const missingLookup = await requestJson("POST", "/verify", {
    token: ownerToken,
    body: {},
  });
  assert.equal(missingLookup.status, 400);
  assert.equal(missingLookup.body.code, "LOOKUP_REQUIRED");

  // Client-supplied paid status/amount/currency/reference are ignored.
  const res = await requestJson("POST", "/verify?lang=ar", {
    token: ownerToken,
    body: {
      listingId: "listing-1",
      status: "canceled",
      amountMinor: 1,
      currency: "KWD",
      invoiceId: "attacker-invoice",
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.message, "تم التحقق من حالة الدفع");
  assert.equal(res.body.data.outcome, "paid");
  assert.equal(res.body.data.payment.status, "paid");
  assert.equal(res.body.data.closure.status, "closed");
  assert.equal(res.body.data.listing.status, "closed");
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].body.Key, payment.invoiceId);
  assert.equal(fetchCalls[0].body.KeyType, "InvoiceId");
  assert.equal(doubles.getListing("listing-1").status, "closed");
});

test("browser return by provider paymentId resolves and verifies the stored payment", async () => {
  const payment = await initPendingSale();
  providerData = paidProviderData(payment, {
    InvoiceTransactions: [
      {
        PaymentId: "return-payment-999",
        TransactionStatus: "Success",
        TransationValue: payment.amountMinor / 100,
        Currency: "SAR",
        PaidCurrency: "SAR",
        PaymentGateway: "MADA",
      },
    ],
  });

  const res = await requestJson("POST", "/verify", {
    token: ownerToken,
    body: { paymentId: "return-payment-999" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.outcome, "paid");
  assert.equal(res.body.data.payment.paymentId, "return-payment-999");
  assert.equal(res.body.data.listing.status, "closed");
  assert.equal(fetchCalls.length, 1);
  assert.deepEqual(fetchCalls[0].body, {
    Key: "return-payment-999",
    KeyType: "PaymentId",
  });
  assert.equal(doubles.getListing("listing-1").status, "closed");

  // The provider id is now bound to our Payment record; repeat is idempotent.
  const duplicate = await requestJson("POST", "/verify", {
    token: ownerToken,
    body: { paymentId: "return-payment-999" },
  });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.data.outcome, "already_processed");
  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[1].body.Key, payment.invoiceId);
  assert.equal(fetchCalls[1].body.KeyType, "InvoiceId");
  assert.equal(doubles.getClosures().length, 1);
  assert.equal(doubles.getPayments().length, 1);
});

test("browser verify returns localized mismatch/provider errors and leaves listing active", async () => {
  const payment = await initPendingSale();
  providerData = paidProviderData(payment, { InvoiceValue: 10 });

  const mismatch = await requestJson("POST", "/verify?lang=ar", {
    token: ownerToken,
    body: { listingId: "listing-1" },
  });
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.body.code, "PAYMENT_AMOUNT_MISMATCH");
  assert.match(mismatch.body.message, /[\u0600-\u06FF]/);
  assert.equal(doubles.getListing("listing-1").status, "approved");
  assert.equal(doubles.getPayments()[0].status, "pending");

  fetchMode = "network-error";
  const failed = await requestJson("POST", "/verify", {
    token: ownerToken,
    body: { listingId: "listing-1" },
  });
  assert.equal(failed.status, 502);
  assert.equal(failed.body.code, "VERIFICATION_FAILED");
  assert.equal(doubles.getListing("listing-1").status, "approved");
  assert.equal(doubles.getPayments()[0].status, "pending");
});
