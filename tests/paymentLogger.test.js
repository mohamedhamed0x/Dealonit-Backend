const test = require("node:test");
const assert = require("node:assert/strict");
const {
  REDACTED,
  sanitizeString,
  sanitizeLogFields,
  sanitizeErrorObject,
  createLogger,
} = require("../utils/logger");
const {
  createPaymentLogger,
  describePaymentError,
  generateCorrelationId,
  toFailureHttpStatus,
} = require("../utils/paymentLogger");
const {
  ERROR_CODES,
  createMyFatoorahService,
  MyFatoorahError,
} = require("../services/myfatoorahService");

const ENV = {
  MYFATOORAH_ENVIRONMENT: "sandbox",
  MYFATOORAH_API_URL: "https://apitest.myfatoorah.com",
  MYFATOORAH_API_KEY: "super-secret-api-key-value",
  MYFATOORAH_WEBHOOK_SECRET: "super-secret-webhook-secret",
  MYFATOORAH_CALLBACK_URL:
    "https://shop.example.com/payment/callback?token=callback-secret-token",
  MYFATOORAH_ERROR_URL:
    "https://shop.example.com/payment/error?token=error-secret-token",
};

const PAYMENT_INPUT = {
  amountMinor: 5050,
  customerName: "Ahmed Ali",
  customerEmail: "ahmed@example.com",
  customerReference: "PAY-REF-1",
  language: "ar",
};

const jsonResponse = (body, { ok = true, status = 200 } = {}) => ({
  ok,
  status,
  json: async () => body,
});

const captureLogger = (baseFields = {}) => {
  const entries = [];
  const logger = createLogger({
    sink: (level, entry) => entries.push({ ...entry, level }),
    now: () => new Date("2026-12-22T10:00:00.000Z"),
  });
  const paymentLogger = createPaymentLogger({ logger, baseFields });
  return { entries, logger, paymentLogger };
};

const createProvider = (fetchImpl, envOverrides = {}) => {
  const capture = captureLogger({
    correlationId: "corr-provider-1",
    listingId: "listing-1",
    userId: "user-1",
    paymentPurpose: "LISTING_ACTIVATION",
  });
  const service = createMyFatoorahService({
    env: { ...ENV, ...envOverrides },
    fetchImpl,
    logger: capture.paymentLogger,
  });
  return { ...capture, service };
};

const serialized = (entries) => JSON.stringify(entries);

test("sanitizeString redacts tokens, JWTs, secrets, card numbers and CVV", () => {
  const bearer = sanitizeString("Authorization: Bearer abc.def-123_secret");
  assert.ok(!bearer.includes("abc.def-123_secret"));
  assert.ok(bearer.includes("Bearer [REDACTED]"));

  const jwt =
    "jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturePart_123";
  const sanitizedJwt = sanitizeString(jwt);
  assert.ok(!sanitizedJwt.includes("eyJhbGciOiJIUzI1NiJ9"));
  assert.ok(sanitizedJwt.includes("[REDACTED_JWT]"));

  const keyValue = sanitizeString("apiKey=super-secret-key&foo=bar");
  assert.ok(!keyValue.includes("super-secret-key"));
  assert.ok(keyValue.includes(REDACTED));

  const card = sanitizeString(
    "Card 4111 1111 1111 1111 declined with CVV 123",
  );
  assert.ok(!card.includes("4111 1111 1111 1111"));
  assert.ok(!card.includes("CVV 123"));
  assert.ok(card.includes("[REDACTED_CARD]"));
  assert.ok(card.includes(REDACTED));
});

test("sanitizeLogFields redacts sensitive keys deeply and flattens Errors", () => {
  const error = new Error("Bearer leaked-token-value");
  error.code = "SOME_CODE";
  error.status = 401;
  error.stack = "Error: Bearer leaked-token-value\n    at test";

  const sanitized = sanitizeLogFields({
    event: "test.event",
    apiKey: "secret-api-key",
    authorization: "Bearer secret",
    password: "pw",
    nested: {
      token: "jwt-token",
      cardNumber: "4111111111111111",
      cvv: "123",
      customerEmail: "a@example.com",
      safe: "value",
    },
    error,
    list: [{ webhookSecret: "hook-secret", ok: true }],
  });

  assert.equal(sanitized.apiKey, REDACTED);
  assert.equal(sanitized.authorization, REDACTED);
  assert.equal(sanitized.password, REDACTED);
  assert.equal(sanitized.nested.token, REDACTED);
  assert.equal(sanitized.nested.cardNumber, REDACTED);
  assert.equal(sanitized.nested.cvv, REDACTED);
  assert.equal(sanitized.nested.customerEmail, REDACTED);
  assert.equal(sanitized.nested.safe, "value");
  assert.equal(sanitized.list[0].webhookSecret, REDACTED);
  assert.equal(sanitized.list[0].ok, true);
  assert.equal(sanitized.error.errorName, "Error");
  assert.equal(sanitized.error.errorCode, "SOME_CODE");
  assert.equal(sanitized.error.httpStatus, 401);
  assert.ok(!sanitized.error.errorMessage.includes("leaked-token-value"));
  assert.ok(!sanitized.error.stack.includes("leaked-token-value"));
});

test("sanitizeErrorObject never returns a raw Error instance and sanitizes values", () => {
  const error = new Error("password=secret-password");
  const safe = sanitizeErrorObject(error);
  assert.equal(Object.getPrototypeOf(safe), Object.prototype);
  assert.ok(!JSON.stringify(safe).includes("secret-password"));
});

test("createLogger emits JSON-safe entries and swallows sink failures", () => {
  const entries = [];
  const logger = createLogger({
    sink: (level, entry) => entries.push({ level, ...entry }),
    now: () => new Date("2026-12-22T10:00:00.000Z"),
  });
  logger.info("test.event", {
    password: "secret",
    nested: { token: "abc" },
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].timestamp, "2026-12-22T10:00:00.000Z");
  assert.equal(entries[0].level, "info");
  assert.equal(entries[0].event, "test.event");
  assert.equal(entries[0].password, REDACTED);
  assert.equal(entries[0].nested.token, REDACTED);

  const throwingLogger = createLogger({
    sink: () => {
      throw new Error("log sink down");
    },
  });
  assert.doesNotThrow(() => throwingLogger.error("test.event", { a: 1 }));
});

test("payment logger helper utilities validate HTTP status, errors and IDs", () => {
  assert.equal(toFailureHttpStatus(401), 401);
  assert.equal(toFailureHttpStatus(599), 599);
  assert.equal(toFailureHttpStatus(99), null);
  assert.equal(toFailureHttpStatus(600), null);
  assert.equal(toFailureHttpStatus(0), null);
  assert.equal(toFailureHttpStatus("500"), 500);
  assert.equal(toFailureHttpStatus("abc"), null);

  const providerError = new MyFatoorahError("Provider down", {
    code: ERROR_CODES.HTTP_ERROR,
    status: 502,
  });
  const wrapped = new Error("outer");
  wrapped.code = "PAYMENT_INIT_FAILED";
  wrapped.cause = providerError;
  const described = describePaymentError(wrapped);
  assert.equal(described.errorCode, ERROR_CODES.HTTP_ERROR);
  assert.equal(described.publicErrorCode, "PAYMENT_INIT_FAILED");
  assert.equal(described.failureHttpStatus, 502);

  const first = generateCorrelationId();
  const second = generateCorrelationId();
  assert.equal(typeof first, "string");
  assert.ok(first.length >= 16);
  assert.notEqual(first, second);
});

test("payment logger swallows failures from a throwing underlying logger", async () => {
  const throwingLogger = {
    log: () => {
      throw new Error("logger unavailable");
    },
  };
  const paymentLogger = createPaymentLogger({ logger: throwingLogger });
  assert.doesNotThrow(() =>
    paymentLogger.info("payment.test", { correlationId: "corr-1" }),
  );

  // Even when the logger fails, a real MyFatoorah request succeeds.
  const service = createMyFatoorahService({
    env: ENV,
    fetchImpl: async () =>
      jsonResponse({
        IsSuccess: true,
        Message: "ok",
        Data: {
          InvoiceId: 10,
          InvoiceURL: "https://demo.myfatoorah.com/ie/10",
        },
      }),
    logger: paymentLogger,
  });
  const result = await service.createPayment(PAYMENT_INPUT);
  assert.equal(result.invoiceId, "10");

  // A raw logger whose methods throw must also never break provider calls.
  const throwingRawLogger = {
    info: () => {
      throw new Error("info failed");
    },
    warn: () => {
      throw new Error("warn failed");
    },
    error: () => {
      throw new Error("error failed");
    },
  };
  const rawLoggerService = createMyFatoorahService({
    env: ENV,
    fetchImpl: async () =>
      jsonResponse({
        IsSuccess: true,
        Message: "ok",
        Data: {
          InvoiceId: 11,
          InvoiceURL: "https://demo.myfatoorah.com/ie/11",
        },
      }),
    logger: throwingRawLogger,
  });
  const rawResult = await rawLoggerService.createPayment(PAYMENT_INPUT);
  assert.equal(rawResult.invoiceId, "11");
});

test("successful SendPayment logs safe request metadata and response summary", async () => {
  let capturedRequest = null;
  const { service, entries } = createProvider(async (url, options) => {
    capturedRequest = { url, options };
    return jsonResponse({
      IsSuccess: true,
      Message: "Invoice Created Successfully!",
      ValidationErrors: null,
      Data: {
        InvoiceId: 300034,
        InvoiceURL: "https://demo.myfatoorah.com/ie/0106230003434",
        CustomerReference: "PAY-REF-1",
      },
    });
  });

  const result = await service.createPayment(PAYMENT_INPUT);
  assert.equal(result.invoiceId, "300034");
  assert.ok(capturedRequest);

  const events = entries.map((entry) => entry.event);
  assert.ok(events.includes("payment.provider.request.started"));
  assert.ok(events.includes("payment.provider.request.completed"));

  const started = entries.find(
    (entry) => entry.event === "payment.provider.request.started",
  );
  assert.equal(started.stage, "provider_request");
  assert.equal(started.correlationId, "corr-provider-1");
  assert.equal(started.provider, "myfatoorah");
  assert.equal(started.environment, "sandbox");
  assert.equal(started.providerHost, "apitest.myfatoorah.com");
  assert.equal(started.httpMethod, "POST");
  assert.equal(started.endpoint, "/v2/SendPayment");
  assert.equal(started.requestType, "SendPayment");
  assert.equal(started.amountMinor, 5050);
  assert.equal(started.amountMajor, 50.5);
  assert.equal(started.currency, "SAR");
  assert.equal(started.customerLanguage, "AR");
  assert.equal(started.customerReference, "PAY-REF-1");
  assert.equal(started.paymentPurpose, "LISTING_ACTIVATION");
  assert.equal(started.callbackUrlHost, "shop.example.com");
  assert.equal(started.errorUrlHost, "shop.example.com");

  const completed = entries.find(
    (entry) => entry.event === "payment.provider.request.completed",
  );
  assert.equal(completed.level, "info");
  assert.equal(completed.stage, "provider_response");
  assert.equal(completed.httpStatus, 200);
  assert.equal(completed.success, true);
  assert.equal(completed.providerIsSuccess, true);
  assert.equal(completed.providerMessage, "Invoice Created Successfully!");
  assert.equal(typeof completed.durationMs, "number");

  const output = serialized(entries);
  assert.ok(!output.includes("super-secret-api-key-value"));
  assert.ok(!output.includes("super-secret-webhook-secret"));
  assert.ok(!output.includes("callback-secret-token"));
  assert.ok(!output.includes("error-secret-token"));
  assert.ok(!output.includes("Bearer super-secret"));
  // Never log the full callback URL or customer PII.
  assert.ok(!output.includes("/payment/callback"));
  assert.ok(!output.includes("ahmed@example.com"));
  assert.ok(!output.includes("Ahmed Ali"));
});

test("successful GetPaymentStatus logs lookup type and resolved status safely", async () => {
  const { service, entries } = createProvider(async () =>
    jsonResponse({
      IsSuccess: true,
      Message: "",
      Data: {
        InvoiceId: "inv-123",
        InvoiceStatus: "Paid",
        InvoiceValue: 50.5,
        Currency: "SAR",
        InvoiceTransactions: [
          {
            PaymentId: "mf-payment-1",
            TransactionStatus: "Succss",
            TransationValue: 50.5,
            Currency: "SAR",
          },
        ],
      },
    }),
  );

  const status = await service.getPaymentStatus({
    key: "inv-123",
    keyType: "InvoiceId",
  });
  assert.equal(status.status, "paid");

  const started = entries.find(
    (entry) => entry.event === "payment.provider.request.started",
  );
  assert.equal(started.requestType, "GetPaymentStatus");
  assert.equal(started.lookupKeyType, "InvoiceId");
  assert.equal(started.endpoint, "/v2/GetPaymentStatus");

  const resolvedEntry = entries.find(
    (entry) => entry.event === "payment.provider.status.resolved",
  );
  assert.equal(resolvedEntry.providerInvoiceStatus, "paid");
  assert.equal(resolvedEntry.providerIsPaid, true);
  assert.equal(resolvedEntry.lookupKeyType, "InvoiceId");
  assert.equal(resolvedEntry.amountMinor, 5050);
  assert.equal(resolvedEntry.currency, "SAR");
  assert.ok(!serialized(entries).includes("super-secret-api-key-value"));
});

test("provider HTTP 401 is logged with status and sanitized message", async () => {
  const { service, entries } = createProvider(async () =>
    jsonResponse(
      {
        IsSuccess: false,
        Message: "Unauthorized: apiKey=super-secret-api-key-value",
        ValidationErrors: [{ Name: "ApiKey", Error: "Invalid token" }],
      },
      { ok: false, status: 401 },
    ),
  );

  await assert.rejects(
    () => service.createPayment(PAYMENT_INPUT),
    (error) =>
      error instanceof MyFatoorahError &&
      error.code === ERROR_CODES.HTTP_ERROR &&
      error.status === 401,
  );

  const failed = entries.find(
    (entry) =>
      entry.event === "payment.provider.request.failed" &&
      entry.httpStatus === 401,
  );
  assert.ok(failed);
  assert.equal(failed.level, "error");
  assert.equal(failed.success, false);
  assert.equal(failed.httpStatus, 401);
  assert.equal(failed.errorCode, ERROR_CODES.HTTP_ERROR);
  assert.ok(
    failed.validationErrors.some((entry) => /ApiKey/.test(entry)),
  );
  assert.ok(failed.providerMessage.includes("Unauthorized"));
  assert.equal(typeof failed.durationMs, "number");

  const output = serialized(entries);
  assert.ok(!output.includes("super-secret-api-key-value"));
  assert.ok(!output.includes("Bearer super"));
});

test("provider HTTP 400 and 422 validation errors are logged safely", async () => {
  for (const status of [400, 422]) {
    const { service, entries } = createProvider(async () =>
      jsonResponse(
        {
          IsSuccess: false,
          Message: "Validation failed",
          ValidationErrors: [
            { Name: "InvoiceValue", Error: "Amount too low" },
            { Name: "CustomerMobile", Error: "Invalid mobile" },
          ],
        },
        { ok: false, status },
      ),
    );

    await assert.rejects(
      () => service.createPayment(PAYMENT_INPUT),
      (error) => error.code === ERROR_CODES.HTTP_ERROR && error.status === status,
    );

    const failed = entries.find(
      (entry) => entry.event === "payment.provider.request.failed",
    );
    assert.equal(failed.httpStatus, status);
    assert.deepEqual(failed.validationErrors, [
      "InvoiceValue: Amount too low",
      "CustomerMobile: Invalid mobile",
    ]);
    assert.ok(failed.providerMessage.includes("Validation failed"));
    assert.ok(failed.providerMessage.includes("Amount too low"));
  }
});

test("provider HTTP 500 is logged as an error with the original status", async () => {
  const { service, entries } = createProvider(async () =>
    jsonResponse(
      {
        IsSuccess: false,
        Message: "Provider temporarily unavailable",
      },
      { ok: false, status: 500 },
    ),
  );

  await assert.rejects(
    () => service.createPayment(PAYMENT_INPUT),
    (error) =>
      error.code === ERROR_CODES.HTTP_ERROR && error.status === 500,
  );
  const failed = entries.find(
    (entry) => entry.event === "payment.provider.request.failed",
  );
  assert.equal(failed.level, "error");
  assert.equal(failed.httpStatus, 500);
  assert.equal(failed.providerMessage, "Provider temporarily unavailable");
});

test("provider IsSuccess=false (HTTP 200) is logged with safe ValidationErrors", async () => {
  const { service, entries } = createProvider(async () =>
    jsonResponse({
      IsSuccess: false,
      Message: "Validation failed",
      ValidationErrors: [{ Name: "InvoiceValue", Error: "Amount too low" }],
      Data: null,
    }),
  );

  await assert.rejects(
    () => service.createPayment(PAYMENT_INPUT),
    (error) =>
      error.code === ERROR_CODES.PROVIDER_ERROR &&
      error.status === 200,
  );

  const rejected = entries.find(
    (entry) => entry.event === "payment.provider.response.rejected",
  );
  assert.ok(rejected);
  assert.equal(rejected.level, "error");
  assert.equal(rejected.httpStatus, 200);
  assert.equal(rejected.providerIsSuccess, false);
  assert.equal(rejected.errorCode, ERROR_CODES.PROVIDER_ERROR);
  assert.deepEqual(rejected.validationErrors, [
    "InvoiceValue: Amount too low",
  ]);
});

test("provider card data in error messages is redacted before logging", async () => {
  const { service, entries } = createProvider(async () =>
    jsonResponse(
      {
        IsSuccess: false,
        Message:
          "Card 4111 1111 1111 1111 declined, CVV 123, apiKey=super-secret-api-key-value",
      },
      { ok: false, status: 422 },
    ),
  );

  await assert.rejects(
    () => service.createPayment(PAYMENT_INPUT),
    (error) => error.code === ERROR_CODES.HTTP_ERROR && error.status === 422,
  );

  const failed = entries.find(
    (entry) => entry.event === "payment.provider.request.failed",
  );
  const raw = JSON.stringify(failed);
  assert.ok(!raw.includes("4111 1111 1111 1111"));
  assert.ok(!raw.includes("CVV 123"));
  assert.ok(!raw.includes("super-secret-api-key-value"));
  assert.ok(raw.includes("[REDACTED_CARD]"));
  assert.ok(raw.includes(REDACTED));
});

test("network and timeout errors are logged with safe connectivity details", async () => {
  const network = createProvider(async () => {
    const error = new Error("getaddrinfo ENOTFOUND apitest.myfatoorah.com");
    error.code = "ENOTFOUND";
    error.name = "FetchError";
    throw error;
  });
  await assert.rejects(
    () => network.service.createPayment(PAYMENT_INPUT),
    (error) =>
      error instanceof MyFatoorahError &&
      error.code === ERROR_CODES.NETWORK_ERROR,
  );
  const networkLog = network.entries.find(
    (entry) => entry.event === "payment.provider.request.failed",
  );
  assert.equal(networkLog.level, "error");
  assert.equal(networkLog.success, false);
  assert.equal(networkLog.errorCode, ERROR_CODES.NETWORK_ERROR);
  assert.equal(networkLog.httpStatus, null);
  assert.equal(networkLog.networkErrorCode, "ENOTFOUND");
  assert.equal(networkLog.networkErrorName, "FetchError");
  assert.equal(networkLog.timeout, false);
  assert.ok(networkLog.networkErrorMessage.includes("ENOTFOUND"));

  const timeout = createProvider(async () => {
    const error = new Error("The operation was aborted");
    error.name = "AbortError";
    throw error;
  });
  await assert.rejects(
    () => timeout.service.createPayment(PAYMENT_INPUT),
    (error) =>
      error instanceof MyFatoorahError &&
      error.code === ERROR_CODES.TIMEOUT,
  );
  const timeoutLog = timeout.entries.find(
    (entry) => entry.event === "payment.provider.request.failed",
  );
  assert.equal(timeoutLog.errorCode, ERROR_CODES.TIMEOUT);
  assert.equal(timeoutLog.timeout, true);
  assert.equal(timeoutLog.httpStatus, null);
});

test("invalid JSON and malformed provider responses are logged as errors", async () => {
  const invalidJson = createProvider(async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError("Unexpected token < in JSON");
    },
  }));
  await assert.rejects(
    () => invalidJson.service.createPayment(PAYMENT_INPUT),
    (error) => error.code === ERROR_CODES.INVALID_RESPONSE,
  );
  const events = invalidJson.entries.map((entry) => entry.event);
  assert.ok(events.includes("payment.provider.response.parse_failed"));
  assert.ok(events.includes("payment.provider.response.invalid"));
  const parseFailed = invalidJson.entries.find(
    (entry) => entry.event === "payment.provider.response.parse_failed",
  );
  assert.equal(parseFailed.level, "warn");
  assert.equal(parseFailed.httpStatus, 200);

  const unexpectedShape = createProvider(async () =>
    jsonResponse({
      IsSuccess: true,
      Data: { InvoiceId: 1, InvoiceURL: "http://insecure.example.com/pay" },
    }),
  );
  await assert.rejects(
    () => unexpectedShape.service.createPayment(PAYMENT_INPUT),
    (error) => error.code === ERROR_CODES.INVALID_RESPONSE,
  );
  const invalid = unexpectedShape.entries.find(
    (entry) => entry.event === "payment.provider.response.invalid",
  );
  assert.ok(invalid);
  assert.equal(invalid.level, "error");
  assert.equal(invalid.success, false);
});

test("sanitizeString redacts free-form emails and phone numbers while preserving diagnostics", () => {
  const email = sanitizeString("customerEmail=ahmed@example.com");
  assert.ok(!email.includes("ahmed@example.com"));
  assert.ok(email.includes("customerEmail="));
  assert.ok(email.includes(REDACTED));

  const proseEmail = sanitizeString(
    "Contact Ahmed.Ali+pay@sub.example.co.uk for details.",
  );
  assert.ok(!proseEmail.includes("Ahmed.Ali+pay@sub.example.co.uk"));
  assert.ok(proseEmail.includes(REDACTED));

  assert.equal(
    sanitizeString("CustomerMobile: 966512345678"),
    `CustomerMobile: ${REDACTED}`,
  );
  assert.equal(
    sanitizeString("CustomerMobile: +966 51 234 5678"),
    `CustomerMobile: ${REDACTED}`,
  );
  assert.equal(
    sanitizeString("Phone: +1 (555) 123-4567"),
    `Phone: ${REDACTED}`,
  );
  assert.equal(
    sanitizeString("mobile_number=0501234567"),
    `mobile_number=${REDACTED}`,
  );
  assert.equal(
    sanitizeString("CustomerMobile is 966-51-234-5678"),
    `CustomerMobile is ${REDACTED}`,
  );
  assert.equal(
    sanitizeString("Call +966 55 123 4567 now"),
    `Call ${REDACTED} now`,
  );
  assert.equal(
    sanitizeString('{"CustomerMobile":"966512345678"}'),
    `{"CustomerMobile":"${REDACTED}"}`,
  );

  // Validation wording and non-sensitive numeric diagnostics must stay intact.
  assert.equal(
    sanitizeString(
      "Provider validation: CustomerMobile: Invalid mobile; InvoiceValue: Amount too low",
    ),
    "Provider validation: CustomerMobile: Invalid mobile; InvoiceValue: Amount too low",
  );
  const diagnostics =
    "httpStatus=401 errorCode=MYFATOORAH_HTTP_ERROR amountMinor=5050 durationMs=42 InvoiceId=300034 date=2026-12-22 time=2026-12-22T10:00:00.000Z";
  assert.equal(sanitizeString(diagnostics), diagnostics);

  // A UUID whose leading digit groups are all numeric must stay intact for
  // correlation tracing rather than being mistaken for a grouped card number.
  const correlationId = "62887166-1426-4522-8f1b-e436ec8f7a9f";
  assert.equal(
    sanitizeString(`correlationId: ${correlationId}`),
    `correlationId: ${correlationId}`,
  );
  assert.equal(
    sanitizeString("Card 4111-1111-1111-1111 declined"),
    "Card [REDACTED_CARD] declined",
  );
});

test("sanitizeString redacts sensitive URL query values across naming conventions", () => {
  const url =
    "https://shop.example.com/payment/callback?email=ahmed@example.com&mobile=966512345678&phone=0501234567&customerName=Ahmed%20Ali&token=callback-secret-token&apiKey=super-secret-key&amount=5050&status=200&currency=SAR";
  const sanitizedUrl = sanitizeString(url);
  for (const secret of [
    "ahmed@example.com",
    "966512345678",
    "0501234567",
    "Ahmed%20Ali",
    "callback-secret-token",
    "super-secret-key",
  ]) {
    assert.ok(
      !sanitizedUrl.includes(secret),
      `query secret leaked: ${secret}`,
    );
  }
  assert.ok(
    sanitizedUrl.startsWith("https://shop.example.com/payment/callback?"),
  );
  for (const key of [
    "email",
    "mobile",
    "phone",
    "customerName",
    "token",
    "apiKey",
  ]) {
    assert.ok(
      sanitizedUrl.includes(`${key}=${REDACTED}`),
      `query key should be preserved and redacted: ${key}`,
    );
  }
  assert.ok(sanitizedUrl.includes("&amount=5050&status=200&currency=SAR"));

  const variants =
    "https://shop.example.com/cb?customer_name=SecretName&CustomerName=SecretOtherName&customer_email=variant-email%40example.com&customer_mobile=%2B966501234567&access_token=variant-token-secret&api_key=variant-api-key-secret&X-Api-Key=variant-x-api-key-secret&CustomerName=SecretNameAgain&page=2";
  const sanitizedVariants = sanitizeString(variants);
  for (const secret of [
    "SecretName",
    "SecretOtherName",
    "SecretNameAgain",
    "variant-email%40example.com",
    "%2B966501234567",
    "variant-token-secret",
    "variant-api-key-secret",
    "variant-x-api-key-secret",
  ]) {
    assert.ok(
      !sanitizedVariants.includes(secret),
      `variant query secret leaked: ${secret}`,
    );
  }
  assert.ok(sanitizedVariants.includes("&page=2"));
});

test("sensitive field names are redacted in nested objects, arrays and Errors", () => {
  const error = new Error(
    "provider failed for customerEmail=ahmed@example.com CustomerMobile: +966 51 234 5678 callback=https://shop.example.com/cb?email=ahmed@example.com&token=secret-token&apiKey=secret-key&customerName=Ahmed%20Ali&status=422",
  );
  error.code = "MYFATOORAH_HTTP_ERROR";
  error.status = 422;
  error.stack = `Error: provider failed for customerEmail=ahmed@example.com phone: +966 51 234 5678\nhttps://shop.example.com/cb?token=stack-secret-token`;

  const sanitized = sanitizeLogFields({
    customerEmail: "ahmed@example.com",
    customer_email: "ahmed@example.com",
    CustomerEmail: "ahmed@example.com",
    customerMobile: "+966 51 234 5678",
    customer_mobile: "+966 51 234 5678",
    CustomerMobile: "+966 51 234 5678",
    phoneNumber: "0501234567",
    phone_number: "0501234567",
    PhoneNumber: "0501234567",
    customerName: "Ahmed Ali",
    customer_name: "Ahmed Ali",
    CustomerName: "Ahmed Ali",
    apiKey: "secret-api-key",
    api_key: "secret-api-key",
    ApiKey: "secret-api-key",
    token: "secret-token",
    access_token: "secret-token",
    AccessToken: "secret-token",
    httpStatus: 401,
    errorCode: "MYFATOORAH_HTTP_ERROR",
    amountMinor: 5050,
    durationMs: 42,
    safe: "value",
    nested: {
      customerEmail: "ahmed@example.com",
      contact: {
        CustomerMobile: "+966 51 234 5678",
        list: [
          {
            token: "nested-token",
            CustomerName: "Nested Name",
            safe: "nested-ok",
            note: "customerEmail=ahmed@example.com phone: +966 51 234 5678",
          },
          [
            "ahmed@example.com",
            "https://shop.example.com/cb?token=array-token&mobile=966512345678&customerName=Array%20Name",
          ],
        ],
      },
    },
    errors: [error],
  });

  for (const key of [
    "customerEmail",
    "customer_email",
    "CustomerEmail",
    "customerMobile",
    "customer_mobile",
    "CustomerMobile",
    "phoneNumber",
    "phone_number",
    "PhoneNumber",
    "customerName",
    "customer_name",
    "CustomerName",
    "apiKey",
    "api_key",
    "ApiKey",
    "token",
    "access_token",
    "AccessToken",
  ]) {
    assert.equal(sanitized[key], REDACTED, `${key} should be redacted`);
  }
  assert.equal(sanitized.httpStatus, 401);
  assert.equal(sanitized.errorCode, "MYFATOORAH_HTTP_ERROR");
  assert.equal(sanitized.amountMinor, 5050);
  assert.equal(sanitized.durationMs, 42);
  assert.equal(sanitized.safe, "value");

  assert.equal(sanitized.nested.customerEmail, REDACTED);
  assert.equal(sanitized.nested.contact.CustomerMobile, REDACTED);
  assert.equal(sanitized.nested.contact.list[0].token, REDACTED);
  assert.equal(sanitized.nested.contact.list[0].CustomerName, REDACTED);
  assert.equal(sanitized.nested.contact.list[0].safe, "nested-ok");
  assert.equal(sanitized.nested.contact.list[0].note, `customerEmail=${REDACTED} phone: ${REDACTED}`);
  assert.equal(sanitized.nested.contact.list[1][0], REDACTED);
  assert.equal(
    sanitized.nested.contact.list[1][1],
    `https://shop.example.com/cb?token=${REDACTED}&mobile=${REDACTED}&customerName=${REDACTED}`,
  );

  assert.equal(sanitized.errors[0].errorName, "Error");
  assert.equal(sanitized.errors[0].errorCode, "MYFATOORAH_HTTP_ERROR");
  assert.equal(sanitized.errors[0].httpStatus, 422);
  const serialized = JSON.stringify(sanitized);
  for (const leaked of [
    "ahmed@example.com",
    "966 51 234 5678",
    "966512345678",
    "0501234567",
    "secret-token",
    "secret-api-key",
    "secret-key",
    "nested-token",
    "array-token",
    "stack-secret-token",
    "Ahmed%20Ali",
    "Ahmed Ali",
    "Nested Name",
    "Array%20Name",
  ]) {
    assert.ok(!serialized.includes(leaked), `sensitive value leaked: ${leaked}`);
  }
  assert.ok(serialized.includes(REDACTED));
});

test("createLogger structured JSON output redacts free-form PII and stays failure safe", () => {
  const entries = [];
  const logger = createLogger({
    sink: (level, entry) => entries.push({ ...entry, level }),
    now: () => new Date("2026-12-22T10:00:00.000Z"),
  });
  const correlationId = "62887166-1426-4522-8f1b-e436ec8f7a9f";
  logger.error("payment.provider.request.failed", {
    correlationId,
    providerMessage:
      "Invalid customerEmail=ahmed@example.com CustomerMobile: +966 51 234 5678 callback=https://shop.example.com/cb?token=secret-token&apiKey=secret-key&customerName=Ahmed%20Ali&status=422",
    customerEmail: "ahmed@example.com",
    nested: {
      list: [{ phone: "0501234567", note: "Phone: +966 55 123 4567" }],
    },
    error: new Error(
      "customerEmail=ahmed@example.com phone: +966 51 234 5678 https://shop.example.com/cb?token=exception-secret",
    ),
    httpStatus: 422,
    errorCode: "MYFATOORAH_HTTP_ERROR",
    amountMinor: 5050,
  });

  assert.equal(entries.length, 1);
  const [entry] = entries;
  assert.equal(entry.timestamp, "2026-12-22T10:00:00.000Z");
  assert.equal(entry.level, "error");
  assert.equal(entry.service, "dealonit-backend");
  assert.equal(entry.event, "payment.provider.request.failed");
  assert.equal(entry.correlationId, correlationId);
  assert.equal(entry.httpStatus, 422);
  assert.equal(entry.errorCode, "MYFATOORAH_HTTP_ERROR");
  assert.equal(entry.amountMinor, 5050);
  assert.equal(entry.customerEmail, REDACTED);
  assert.equal(entry.nested.list[0].phone, REDACTED);
  assert.equal(entry.nested.list[0].note, `Phone: ${REDACTED}`);
  assert.equal(entry.error.httpStatus, undefined);
  assert.ok(!entry.providerMessage.includes("ahmed@example.com"));
  assert.ok(entry.providerMessage.includes("Invalid "));
  assert.ok(entry.providerMessage.includes("customerEmail=[REDACTED]"));
  assert.ok(entry.providerMessage.includes("CustomerMobile: [REDACTED]"));
  assert.ok(entry.error.errorMessage.includes("customerEmail=[REDACTED]"));

  const output = JSON.stringify(entry);
  for (const leaked of [
    "ahmed@example.com",
    "966 51 234 5678",
    "0501234567",
    "secret-token",
    "secret-key",
    "exception-secret",
    "Ahmed%20Ali",
  ]) {
    assert.ok(!output.includes(leaked), `log entry leaked: ${leaked}`);
  }
  // The emitted entry remains valid structured JSON with the same fields.
  const reparsed = JSON.parse(output);
  assert.equal(reparsed.event, "payment.provider.request.failed");
  assert.equal(reparsed.level, "error");

  const throwingLogger = createLogger({
    sink: () => {
      throw new Error("log sink down");
    },
  });
  assert.doesNotThrow(() =>
    throwingLogger.error("payment.provider.request.failed", {
      customerEmail: "ahmed@example.com",
      customerMobile: "+966 51 234 5678",
      error: new Error("customerEmail=ahmed@example.com"),
    }),
  );
});

test("provider failures with PII in messages are sanitized in logs without mutating errors", async () => {
  const providerMessage =
    "Invalid customer details: customerEmail=ahmed@example.com CustomerMobile: +966 51 234 5678 callback=https://shop.example.com/payment/callback?token=callback-secret-token&apiKey=super-secret-api-key-value&customerName=Ahmed%20Ali&status=422";
  const { service, entries } = createProvider(async () =>
    jsonResponse(
      {
        IsSuccess: false,
        Message: providerMessage,
      },
      { ok: false, status: 422 },
    ),
  );

  let thrown;
  await assert.rejects(
    () => service.createPayment(PAYMENT_INPUT),
    (error) => {
      thrown = error;
      return (
        error instanceof MyFatoorahError &&
        error.code === ERROR_CODES.HTTP_ERROR &&
        error.status === 422
      );
    },
  );
  // Sanitization happens in logging only; the original provider error message
  // used by existing payment flows stays unchanged.
  assert.equal(thrown.message, providerMessage);

  const failed = entries.find(
    (entry) => entry.event === "payment.provider.request.failed",
  );
  assert.ok(failed);
  assert.equal(failed.level, "error");
  assert.equal(failed.httpStatus, 422);
  assert.equal(failed.errorCode, ERROR_CODES.HTTP_ERROR);
  assert.ok(failed.providerMessage.includes("Invalid customer details"));
  assert.ok(failed.providerMessage.includes("customerEmail=[REDACTED]"));
  assert.ok(failed.providerMessage.includes("CustomerMobile: [REDACTED]"));
  assert.ok(failed.providerMessage.includes("token=[REDACTED]"));
  assert.ok(failed.providerMessage.includes("apiKey=[REDACTED]"));
  assert.ok(failed.providerMessage.includes("customerName=[REDACTED]"));
  assert.ok(failed.providerMessage.includes("status=422"));

  const output = serialized(entries);
  for (const leaked of [
    "ahmed@example.com",
    "966 51 234 5678",
    "966512345678",
    "callback-secret-token",
    "super-secret-api-key-value",
    "Ahmed%20Ali",
  ]) {
    assert.ok(!output.includes(leaked), `provider log leaked: ${leaked}`);
  }
  assert.ok(output.includes(REDACTED));
});
