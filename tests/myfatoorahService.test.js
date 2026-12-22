const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const {
  resolveMyFatoorahConfig,
} = require("../config/myfatoorah");
const {
  ERROR_CODES,
  MyFatoorahError,
  formatMinorToMajorNumber,
  isPublicHttpsUrl,
  normalizeCurrency,
  normalizeInvoiceStatus,
  normalizeTransactionStatus,
  extractProviderMessage,
  getDefaultFetchImpl,
  resolveFetchImpl,
  createMyFatoorahService,
} = require("../services/myfatoorahService");

const ENV = {
  MYFATOORAH_ENVIRONMENT: "sandbox",
  MYFATOORAH_API_URL: "https://apitest.myfatoorah.com",
  MYFATOORAH_API_KEY: "super-secret-api-key",
  MYFATOORAH_WEBHOOK_SECRET: "webhook-secret",
  MYFATOORAH_CALLBACK_URL: "https://shop.example.com/payment/callback",
  MYFATOORAH_ERROR_URL: "https://shop.example.com/payment/callback",
};

const jsonResponse = (body, { ok = true, status = 200 } = {}) => ({
  ok,
  status,
  json: async () => body,
});

const PAYMENT_INPUT = {
  amountMinor: 5050,
  customerName: "Ahmed Ali",
  customerReference: "CLOSURE-PAY-1",
  language: "ar",
  customerEmail: "ahmed@example.com",
};

test("formatMinorToMajorNumber converts halalas exactly and rejects invalid amounts", () => {
  assert.equal(formatMinorToMajorNumber(1), 0.01);
  assert.equal(formatMinorToMajorNumber(5000), 50);
  assert.equal(formatMinorToMajorNumber(5050), 50.5);
  assert.equal(formatMinorToMajorNumber(123456), 1234.56);

  for (const value of [0, -1, 10.5, "5000", null, undefined, NaN]) {
    assert.throws(
      () => formatMinorToMajorNumber(value),
      (error) =>
        error instanceof MyFatoorahError &&
        error.code === ERROR_CODES.INVALID_REQUEST,
    );
  }
});

test("URL and currency helpers enforce safe values", () => {
  assert.equal(isPublicHttpsUrl("https://shop.example.com/return"), true);
  assert.equal(isPublicHttpsUrl("http://shop.example.com/return"), false);
  assert.equal(isPublicHttpsUrl("https://localhost/return"), false);
  assert.equal(isPublicHttpsUrl("https://127.0.0.1/return"), false);
  assert.equal(isPublicHttpsUrl("not a url"), false);
  assert.equal(isPublicHttpsUrl(""), false);

  assert.equal(normalizeCurrency("sr"), "SAR");
  assert.equal(normalizeCurrency("SAR"), "SAR");
  assert.equal(normalizeCurrency("KD"), "KWD");
  assert.equal(normalizeCurrency("kwd"), "KWD");
  assert.equal(normalizeCurrency(""), "");
});

test("status normalizers map documented provider values", () => {
  assert.equal(normalizeInvoiceStatus("Paid"), "paid");
  assert.equal(normalizeInvoiceStatus("Pending"), "pending");
  assert.equal(normalizeInvoiceStatus("Canceled"), "canceled");
  assert.equal(normalizeInvoiceStatus("something"), "unknown");
  assert.equal(normalizeTransactionStatus("Succss"), "success");
  assert.equal(normalizeTransactionStatus("SUCCESS"), "success");
  assert.equal(normalizeTransactionStatus("FAILED"), "failed");
  assert.equal(normalizeTransactionStatus("CANCELED"), "canceled");
  assert.equal(normalizeTransactionStatus("AUTHORIZE"), "authorized");
  assert.equal(normalizeTransactionStatus("InProgress"), "in_progress");
});

test("extractProviderMessage reads Message and ValidationErrors safely", () => {
  assert.equal(extractProviderMessage({ Message: "Bad request" }), "Bad request");
  assert.equal(
    extractProviderMessage({
      ValidationErrors: [{ Name: "InvoiceValue", Error: "Invalid amount" }],
    }),
    "InvoiceValue: Invalid amount",
  );
  assert.equal(extractProviderMessage(null), "");
  assert.equal(extractProviderMessage({ ValidationErrors: "Raw error" }), "Raw error");
});

test("service construction fails closed when the API key is missing", () => {
  assert.throws(
    () =>
      createMyFatoorahService({
        env: { ...ENV, MYFATOORAH_API_KEY: "" },
        fetchImpl: async () => jsonResponse({}),
      }),
    (error) =>
      error.name === "MyFatoorahConfigurationError" &&
      error.code === ERROR_CODES.NOT_CONFIGURED &&
      !error.message.includes("super-secret-api-key"),
  );
});

test("createPayment sends the documented request and normalizes the hosted link", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return jsonResponse({
      IsSuccess: true,
      Message: "Invoice Created Successfully!",
      ValidationErrors: null,
      Data: {
        InvoiceId: 300034,
        InvoiceURL: "https://demo.myfatoorah.com/ie/0106230003434",
        CustomerReference: "CLOSURE-PAY-1",
        UserDefinedField: "CLOSURE-PAY-1",
      },
    });
  };
  const service = createMyFatoorahService({ env: ENV, fetchImpl });
  const result = await service.createPayment(PAYMENT_INPUT);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://apitest.myfatoorah.com/v2/SendPayment");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(
    calls[0].options.headers.Authorization,
    "Bearer super-secret-api-key",
  );
  assert.equal(calls[0].options.headers["Content-Type"], "application/json");
  assert.ok(calls[0].options.signal instanceof AbortSignal);

  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.InvoiceValue, 50.5);
  assert.equal(body.CustomerName, "Ahmed Ali");
  assert.equal(body.NotificationOption, "LNK");
  assert.equal(body.DisplayCurrencyIso, "SAR");
  assert.equal(body.CallBackUrl, ENV.MYFATOORAH_CALLBACK_URL);
  assert.equal(body.ErrorUrl, ENV.MYFATOORAH_ERROR_URL);
  assert.equal(body.CustomerReference, "CLOSURE-PAY-1");
  assert.equal(body.Language, "AR");
  assert.equal(body.CustomerEmail, "ahmed@example.com");

  assert.deepEqual(result, {
    invoiceId: "300034",
    invoiceUrl: "https://demo.myfatoorah.com/ie/0106230003434",
    customerReference: "CLOSURE-PAY-1",
    userDefinedField: "CLOSURE-PAY-1",
    message: "Invoice Created Successfully!",
  });
});

test("createPayment validates missing names/references and callback URLs", async () => {
  const service = createMyFatoorahService({
    env: ENV,
    fetchImpl: async () => {
      throw new Error("fetch must not be called");
    },
  });

  await assert.rejects(
    () => service.createPayment({ ...PAYMENT_INPUT, customerName: "  " }),
    (error) => error.code === ERROR_CODES.INVALID_REQUEST,
  );
  await assert.rejects(
    () => service.createPayment({ ...PAYMENT_INPUT, customerReference: "" }),
    (error) => error.code === ERROR_CODES.INVALID_REQUEST,
  );
  await assert.rejects(
    () =>
      service.createPayment({
        ...PAYMENT_INPUT,
        callbackUrl: "http://localhost:5173/return",
      }),
    (error) => error.code === ERROR_CODES.INVALID_REQUEST,
  );
});

test("createPayment maps HTTP errors to typed MyFatoorahError", async () => {
  const service = createMyFatoorahService({
    env: ENV,
    fetchImpl: async () =>
      jsonResponse(
        {
          IsSuccess: false,
          Message: "Unauthorized",
          ValidationErrors: [{ Name: "ApiKey", Error: "Invalid token" }],
        },
        { ok: false, status: 401 },
      ),
  });

  await assert.rejects(
    () => service.createPayment(PAYMENT_INPUT),
    (error) =>
      error instanceof MyFatoorahError &&
      error.code === ERROR_CODES.HTTP_ERROR &&
      error.status === 401 &&
      /Unauthorized/.test(error.message) &&
      !error.message.includes("super-secret-api-key"),
  );
});

test("createPayment maps IsSuccess=false to a provider error", async () => {
  const service = createMyFatoorahService({
    env: ENV,
    fetchImpl: async () =>
      jsonResponse({
        IsSuccess: false,
        Message: "Validation failed",
        ValidationErrors: [{ Name: "InvoiceValue", Error: "Amount too low" }],
        Data: null,
      }),
  });

  await assert.rejects(
    () => service.createPayment(PAYMENT_INPUT),
    (error) =>
      error instanceof MyFatoorahError &&
      error.code === ERROR_CODES.PROVIDER_ERROR &&
      /Validation failed/.test(error.message) &&
      /InvoiceValue: Amount too low/.test(error.message),
  );
});

test("createPayment rejects malformed responses and unsafe invoice links", async () => {
  const cases = [
    { IsSuccess: true, Data: null },
    { IsSuccess: true, Data: { InvoiceId: 1, InvoiceURL: "" } },
    { IsSuccess: true, Data: { InvoiceId: 1, InvoiceURL: "http://demo.myfatoorah.com/x" } },
    { IsSuccess: true, Data: { InvoiceURL: "https://demo.myfatoorah.com/x" } },
  ];
  for (const payload of cases) {
    const service = createMyFatoorahService({
      env: ENV,
      fetchImpl: async () => jsonResponse(payload),
    });
    await assert.rejects(
      () => service.createPayment(PAYMENT_INPUT),
      (error) => error.code === ERROR_CODES.INVALID_RESPONSE,
    );
  }

  const nonJsonService = createMyFatoorahService({
    env: ENV,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token");
      },
    }),
  });
  await assert.rejects(
    () => nonJsonService.createPayment(PAYMENT_INPUT),
    (error) => error.code === ERROR_CODES.INVALID_RESPONSE,
  );
});

test("createPayment maps network failures and timeouts to typed errors", async () => {
  const networkService = createMyFatoorahService({
    env: ENV,
    fetchImpl: async () => {
      throw new TypeError("fetch failed");
    },
  });
  await assert.rejects(
    () => networkService.createPayment(PAYMENT_INPUT),
    (error) => error.code === ERROR_CODES.NETWORK_ERROR,
  );

  const baseConfig = resolveMyFatoorahConfig(ENV);
  const timeoutService = createMyFatoorahService({
    config: { ...baseConfig, timeoutMs: 10 },
    fetchImpl: (url, options) =>
      new Promise((resolve, reject) => {
        options.signal.addEventListener("abort", () => {
          const error = new Error("The operation was aborted");
          error.name = "AbortError";
          reject(error);
        });
      }),
  });
  await assert.rejects(
    () => timeoutService.createPayment(PAYMENT_INPUT),
    (error) => error.code === ERROR_CODES.TIMEOUT,
  );
});

test("getPaymentStatus sends Key/KeyType and normalizes a paid invoice", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return jsonResponse({
      IsSuccess: true,
      Message: "",
      Data: {
        InvoiceId: 5822968,
        InvoiceStatus: "Paid",
        InvoiceReference: "2025051959",
        CustomerReference: "CLOSURE-PAY-1",
        InvoiceValue: 50.5,
        InvoiceDisplayValue: "50.500 SAR",
        CreatedDate: "2025-06-11T11:39:00.1",
        ExpiryDate: "November 8, 2025",
        InvoiceTransactions: [
          {
            PaymentId: "07075822968278532174",
            TransactionId: "128633",
            TransactionStatus: "Succss",
            TransationValue: "50.5",
            Currency: "SR",
            PaidCurrency: "SR",
            Error: null,
            ErrorCode: "",
          },
        ],
      },
    });
  };
  const service = createMyFatoorahService({ env: ENV, fetchImpl });
  const result = await service.getPaymentStatus({
    key: "07075822968278532174",
    keyType: "paymentid",
  });

  assert.equal(calls[0].url, "https://apitest.myfatoorah.com/v2/GetPaymentStatus");
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.Key, "07075822968278532174");
  assert.equal(body.KeyType, "PaymentId");

  assert.equal(result.invoiceId, "5822968");
  assert.equal(result.status, "paid");
  assert.equal(result.isPaid, true);
  assert.equal(result.amountMajor, 50.5);
  assert.equal(result.amountMinor, 5050);
  assert.equal(result.currency, "SAR");
  assert.deepEqual(result.currencyCandidates, ["SAR"]);
  assert.equal(result.paymentId, "07075822968278532174");
  assert.equal(result.transactionStatus, "success");
  assert.equal(result.customerReference, "CLOSURE-PAY-1");
  assert.equal(result.transactions.length, 1);
});

test("getInvoiceStatus maps pending/canceled states and rejects malformed data", async () => {
  for (const [providerStatus, expected] of [
    ["Pending", "pending"],
    ["Canceled", "canceled"],
  ]) {
    const service = createMyFatoorahService({
      env: ENV,
      fetchImpl: async () =>
        jsonResponse({
          IsSuccess: true,
          Data: {
            InvoiceId: "123",
            InvoiceStatus: providerStatus,
            InvoiceValue: 50,
          },
        }),
    });
    const result = await service.getInvoiceStatus("123");
    assert.equal(result.status, expected);
    assert.equal(result.isPaid, false);
  }

  const malformedService = createMyFatoorahService({
    env: ENV,
    fetchImpl: async () =>
      jsonResponse({
        IsSuccess: true,
        Data: { InvoiceId: 123, InvoiceStatus: { bad: true } },
      }),
  });
  await assert.rejects(
    () => malformedService.getInvoiceStatus("123"),
    (error) => error.code === ERROR_CODES.INVALID_RESPONSE,
  );

  const service = createMyFatoorahService({
    env: ENV,
    fetchImpl: async () => jsonResponse({ IsSuccess: true, Data: {} }),
  });
  await assert.rejects(
    () => service.getPaymentStatus({ key: "" }),
    (error) => error.code === ERROR_CODES.INVALID_REQUEST,
  );
  await assert.rejects(
    () => service.getPaymentStatus({ key: "1", keyType: "Unknown" }),
    (error) => error.code === ERROR_CODES.INVALID_REQUEST,
  );
});

test("Node 16 default fetch uses node-fetch and preserves request/response handling without globalThis.fetch", async () => {
  assert.equal(typeof getDefaultFetchImpl(), "function");

  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      received.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          IsSuccess: true,
          Message: "Invoice Created Successfully!",
          ValidationErrors: null,
          Data: {
            InvoiceId: 300034,
            InvoiceURL: "https://demo.myfatoorah.com/ie/0106230003434",
            CustomerReference: "CLOSURE-PAY-1",
            UserDefinedField: "CLOSURE-PAY-1",
          },
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const originalFetch = globalThis.fetch;
  const hadGlobalFetch = Object.prototype.hasOwnProperty.call(
    globalThis,
    "fetch",
  );
  try {
    delete globalThis.fetch;
    assert.equal(globalThis.fetch, undefined);

    const baseConfig = resolveMyFatoorahConfig(ENV);
    const service = createMyFatoorahService({
      config: { ...baseConfig, apiUrl: `http://127.0.0.1:${port}` },
    });
    const result = await service.createPayment(PAYMENT_INPUT);

    assert.equal(received.length, 1);
    assert.equal(received[0].method, "POST");
    assert.equal(received[0].url, "/v2/SendPayment");
    assert.equal(received[0].headers.authorization, "Bearer super-secret-api-key");
    assert.equal(received[0].headers["content-type"], "application/json");
    assert.equal(received[0].headers.accept, "application/json");
    const body = JSON.parse(received[0].body);
    assert.equal(body.InvoiceValue, 50.5);
    assert.equal(body.CustomerName, "Ahmed Ali");
    assert.deepEqual(result, {
      invoiceId: "300034",
      invoiceUrl: "https://demo.myfatoorah.com/ie/0106230003434",
      customerReference: "CLOSURE-PAY-1",
      userDefinedField: "CLOSURE-PAY-1",
      message: "Invoice Created Successfully!",
    });
  } finally {
    if (hadGlobalFetch) globalThis.fetch = originalFetch;
    else delete globalThis.fetch;
    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }
    await new Promise((resolve) => server.close(resolve));
  }
});

test("node-fetch default handles timeout via AbortController and maps to MYFATOORAH_TIMEOUT", async () => {
  const server = http.createServer(() => {
    // Intentionally never respond so the client timeout aborts the request.
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const baseConfig = resolveMyFatoorahConfig(ENV);
    const service = createMyFatoorahService({
      config: {
        ...baseConfig,
        apiUrl: `http://127.0.0.1:${port}`,
        timeoutMs: 25,
      },
    });
    await assert.rejects(
      () => service.createPayment(PAYMENT_INPUT),
      (error) =>
        error instanceof MyFatoorahError &&
        error.code === ERROR_CODES.TIMEOUT,
    );
  } finally {
    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }
    await new Promise((resolve) => server.close(resolve));
  }
});

test("missing or invalid fetch is an infrastructure error, never MYFATOORAH_NOT_CONFIGURED", () => {
  assert.throws(
    () =>
      createMyFatoorahService({
        env: ENV,
        fetchImpl: "not-a-function",
      }),
    (error) =>
      error instanceof MyFatoorahError &&
      error.code === ERROR_CODES.FETCH_UNAVAILABLE &&
      error.code !== ERROR_CODES.NOT_CONFIGURED,
  );

  const nodeFetchPath = require.resolve("node-fetch");
  require(nodeFetchPath);
  const cacheEntry = require.cache[nodeFetchPath];
  const originalExports = cacheEntry.exports;
  try {
    cacheEntry.exports = {};
    assert.equal(getDefaultFetchImpl(), null);
    assert.throws(
      () => resolveFetchImpl(undefined),
      (error) =>
        error instanceof MyFatoorahError &&
        error.code === ERROR_CODES.FETCH_UNAVAILABLE &&
        error.code !== ERROR_CODES.NOT_CONFIGURED,
    );
    assert.throws(
      () => createMyFatoorahService({ env: ENV }),
      (error) =>
        error instanceof MyFatoorahError &&
        error.code === ERROR_CODES.FETCH_UNAVAILABLE &&
        error.code !== ERROR_CODES.NOT_CONFIGURED,
    );
  } finally {
    cacheEntry.exports = originalExports;
  }
});
