const test = require("node:test");
const assert = require("node:assert/strict");
const { createClosureTestDoubles } = require("./_closureFakes");
const {
  ClosureError,
  initiateSaleClosure,
  initiatePrepaidPayment,
  applyProviderStatus,
  serializePayment,
} = require("../services/closureService");
const {
  processWebhook,
  verifyPayment,
  buildWebhookSignaturePayload,
  computeWebhookSignature,
} = require("../services/paymentService");
const { MyFatoorahError, ERROR_CODES } = require("../services/myfatoorahService");
const { createLogger } = require("../utils/logger");
const { createPaymentLogger } = require("../utils/paymentLogger");
const { buildPrepaidPricingSnapshot } = require("../utils/pricing");

const LISTING_ID = "listing-1";
const OWNER_ID = "owner-1";
const WEBHOOK_SECRET = "diagnostics-webhook-secret";
const ENV = {
  MYFATOORAH_ENVIRONMENT: "sandbox",
  MYFATOORAH_API_URL: "https://apitest.myfatoorah.com",
  MYFATOORAH_API_KEY: "diagnostics-api-key",
  MYFATOORAH_WEBHOOK_SECRET: WEBHOOK_SECRET,
  MYFATOORAH_CALLBACK_URL: "https://shop.example.com/payment/return",
  MYFATOORAH_ERROR_URL: "https://shop.example.com/payment/return",
};

const createCapture = () => {
  const entries = [];
  const structured = createLogger({
    sink: (level, entry) => entries.push(entry),
    now: () => new Date("2026-12-22T12:00:00.000Z"),
  });
  const logger = createPaymentLogger({ logger: structured });
  return { entries, logger };
};

const setup = ({ listing = {}, commission = true } = {}) => {
  const doubles = createClosureTestDoubles();
  const provider = doubles.provider();
  const capture = createCapture();
  let referenceCounter = 0;
  const deps = {
    Listing: doubles.Listing,
    ListingClosure: doubles.ListingClosure,
    Payment: doubles.Payment,
    CommissionSetting: doubles.CommissionSetting,
    env: ENV,
    myFatoorah: provider,
    logger: capture.logger,
    generateReference: () => `DIAG-TEST-${++referenceCounter}`,
    now: doubles.now,
  };
  doubles.addListing({
    _id: LISTING_ID,
    userId: OWNER_ID,
    status: "approved",
    title: "Diagnostics listing",
    ...listing,
  });
  if (commission) {
    doubles.addCommissionSetting({
      _id: "commission-1",
      amountMinor: 5050,
      currency: "SAR",
      version: 2,
      isActive: true,
    });
  }
  return { doubles, provider, capture, deps };
};

const paidStatusFor = (payment, overrides = {}) => ({
  invoiceId: payment.invoiceId,
  status: "paid",
  amountMinor: payment.amountMinor,
  amountMajor: payment.amountMinor / 100,
  currency: "SAR",
  currencyCandidates: ["SAR"],
  customerReference: payment.internalReference,
  paymentId: "mf-payment-1",
  transactionStatus: "success",
  transactions: [
    {
      paymentId: "mf-payment-1",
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

const webhookBody = (payment, overrides = {}) => ({
  Event: {
    Code: 1,
    Name: "PAYMENT_STATUS_CHANGED",
    CountryIsoCode: "SAU",
    CreationDate: "2026-12-20T10:00:00.000Z",
    Reference: "WH-EVENT-1",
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
      PaymentId: "mf-payment-1",
      ...(overrides.Transaction || {}),
    },
    Amount: {
      BaseCurrency: "SAR",
      ValueInBaseCurrency: String(payment.amountMinor / 100),
    },
  },
});

const signBody = (body, secret = WEBHOOK_SECRET) =>
  computeWebhookSignature(buildWebhookSignaturePayload(body), secret);

const assertClosureError = (error, code) => {
  assert.ok(error instanceof ClosureError, `expected ClosureError, got ${error}`);
  assert.equal(error.code, code);
  return true;
};

const providerHttpError = (status, message) =>
  new MyFatoorahError(message, {
    code: ERROR_CODES.HTTP_ERROR,
    status,
  });

test("initiation failure persists failureHttpStatus and diagnostics for HTTP errors", async () => {
  for (const status of [401, 400, 422, 500]) {
    const { doubles, provider, capture, deps } = setup();
    provider.failNext = providerHttpError(
      status,
      `Provider rejected request apiKey=secret-key-${status} Bearer leaked-bearer`,
    );

    await assert.rejects(
      () =>
        initiateSaleClosure(
          { listingId: LISTING_ID, userId: OWNER_ID, language: "en" },
          deps,
        ),
      (error) => assertClosureError(error, "PAYMENT_INIT_FAILED"),
      `status=${status}`,
    );

    const payment = doubles.getPayments()[0];
    assert.equal(payment.status, "failed");
    assert.equal(payment.failureHttpStatus, status);
    assert.equal(payment.failureCode, ERROR_CODES.HTTP_ERROR);
    assert.match(payment.failureReason, /Provider rejected request/);
    assert.ok(!payment.failureReason.includes(`secret-key-${status}`));
    assert.ok(!payment.failureReason.includes("leaked-bearer"));
    assert.equal(typeof payment.correlationId, "string");
    assert.ok(payment.correlationId.length >= 16);
    assert.ok(payment.lastFailureAt instanceof Date);
    assert.equal(payment.failureHttpStatus, status);

    const serialized = serializePayment(payment);
    assert.equal(serialized.failureHttpStatus, status);
    assert.equal(serialized.correlationId, payment.correlationId);
    assert.equal(serialized.lastFailureAt, payment.lastFailureAt);

    const outcomeLogs = capture.entries.filter(
      (entry) => entry.correlationId === payment.correlationId,
    );
    const events = outcomeLogs.map((entry) => entry.event);
    assert.ok(events.includes("payment.request.received"));
    assert.ok(events.includes("payment.request.validation.started"));
    assert.ok(events.includes("payment.pricing.calculated"));
    assert.ok(events.includes("payment.request.validation.completed"));
    assert.ok(events.includes("payment.attempt.created"));
    assert.ok(events.includes("payment.provider.error"));
    assert.ok(events.includes("payment.status.transition"));
    assert.ok(events.includes("payment.initiation.failed"));

    const failedLog = outcomeLogs.find(
      (entry) => entry.event === "payment.initiation.failed",
    );
    assert.equal(failedLog.level, "error");
    assert.equal(failedLog.stage, "final_outcome");
    assert.equal(failedLog.success, false);
    assert.equal(failedLog.httpStatus, status);
    assert.equal(failedLog.paymentId, payment._id);
    assert.equal(failedLog.listingId, LISTING_ID);
    assert.equal(failedLog.userId, OWNER_ID);
    assert.equal(failedLog.paymentPurpose, "SALE_COMMISSION");
    assert.equal(failedLog.amountMinor, 5050);
    assert.equal(failedLog.currency, "SAR");
    assert.equal(failedLog.provider, "myfatoorah");
    assert.equal(typeof failedLog.durationMs, "number");

    const providerErrorLog = outcomeLogs.find(
      (entry) => entry.event === "payment.provider.error",
    );
    assert.equal(providerErrorLog.httpStatus, status);
    assert.equal(providerErrorLog.errorCode, ERROR_CODES.HTTP_ERROR);

    const rawLogs = JSON.stringify(capture.entries);
    assert.ok(!rawLogs.includes(`secret-key-${status}`));
    assert.ok(!rawLogs.includes("leaked-bearer"));
  }
});

test("network/timeout/validation initiation failures persist null failureHttpStatus", async () => {
  const cases = [
    new MyFatoorahError("Unable to reach MyFatoorah", {
      code: ERROR_CODES.NETWORK_ERROR,
    }),
    new MyFatoorahError("MyFatoorah request timed out", {
      code: ERROR_CODES.TIMEOUT,
    }),
    new MyFatoorahError("customerName is required", {
      code: ERROR_CODES.INVALID_REQUEST,
    }),
    providerHttpError(0, "Non-HTTP failure"),
    providerHttpError(999, "Out-of-range status"),
  ];

  for (const error of cases) {
    const { doubles, provider, deps } = setup();
    provider.failNext = error;
    await assert.rejects(
      () =>
        initiateSaleClosure(
          { listingId: LISTING_ID, userId: OWNER_ID, language: "ar" },
          deps,
        ),
      (thrown) => assertClosureError(thrown, "PAYMENT_INIT_FAILED"),
    );
    const payment = doubles.getPayments()[0];
    assert.equal(payment.status, "failed");
    assert.equal(payment.failureHttpStatus, null);
    assert.equal(payment.correlationId.length >= 16, true);
    assert.ok(payment.lastFailureAt instanceof Date);
  }
});

test("retry after failure creates a new correlationId while retaining payment/closure links", async () => {
  const { doubles, provider, capture, deps } = setup();
  provider.failNext = providerHttpError(401, "Unauthorized");
  await assert.rejects(
    () =>
      initiateSaleClosure(
        { listingId: LISTING_ID, userId: OWNER_ID, language: "en" },
        deps,
      ),
    (error) => assertClosureError(error, "PAYMENT_INIT_FAILED"),
  );

  const firstPayment = doubles.getPayments()[0];
  const firstCorrelationId = firstPayment.correlationId;
  assert.equal(firstPayment.failureHttpStatus, 401);
  assert.equal(doubles.getClosures()[0].status, "payment_failed");

  const retry = await initiateSaleClosure(
    { listingId: LISTING_ID, userId: OWNER_ID, language: "en" },
    deps,
  );
  const secondPayment = retry.payment;
  assert.equal(secondPayment.status, "pending");
  assert.equal(secondPayment.failureHttpStatus, null);
  assert.notEqual(secondPayment.correlationId, firstCorrelationId);
  assert.ok(secondPayment.correlationId);
  assert.equal(secondPayment.closure, firstPayment.closure);
  assert.equal(secondPayment.listing, firstPayment.listing);
  assert.equal(doubles.getClosures()[0].lastPayment, secondPayment._id);

  const preservedFirst = doubles.getPayments().find((p) => p._id === firstPayment._id);
  assert.equal(preservedFirst.failureHttpStatus, 401);
  assert.equal(preservedFirst.failureCode, ERROR_CODES.HTTP_ERROR);
  assert.equal(preservedFirst.correlationId, firstCorrelationId);

  const retryLogs = capture.entries.filter(
    (entry) => entry.correlationId === secondPayment.correlationId,
  );
  assert.ok(retryLogs.some((entry) => entry.event === "payment.attempt.created"));
  assert.ok(
    retryLogs.some(
      (entry) =>
        entry.event === "payment.initiation.succeeded" &&
        entry.success === true &&
        entry.stage === "final_outcome",
    ),
  );
  assert.equal(
    capture.entries.some(
      (entry) =>
        entry.correlationId === firstCorrelationId &&
        entry.event === "payment.attempt.created",
    ),
    true,
  );
});

test("post-sale and prepaid initiation failures also persist failureHttpStatus and correlationId", async () => {
  const postSale = setup({
    commission: false,
    listing: {
      pricingModel: "POST_SALE_COMMISSION",
      amanahAcknowledged: true,
    },
  });
  postSale.provider.failNext = providerHttpError(422, "Validation failed");
  await assert.rejects(
    () =>
      initiateSaleClosure(
        {
          listingId: LISTING_ID,
          userId: OWNER_ID,
          language: "ar",
          salePrice: "1000.00",
          saleConfirmed: true,
        },
        postSale.deps,
      ),
    (error) => assertClosureError(error, "PAYMENT_INIT_FAILED"),
  );
  const postSalePayment = postSale.doubles.getPayments()[0];
  assert.equal(postSalePayment.failureHttpStatus, 422);
  assert.ok(postSalePayment.correlationId);
  assert.ok(
    postSale.capture.entries.some(
      (entry) =>
        entry.event === "payment.pricing.calculated" &&
        entry.correlationId === postSalePayment.correlationId &&
        entry.calculation === "post_sale_commission",
    ),
  );

  const prepaid = setup({
    commission: false,
    listing: {
      status: "pending",
      pricingModel: "PREPAID",
      prepaidPricing: { ...buildPrepaidPricingSnapshot() },
      activatedAt: null,
      expiresAt: null,
      prepaidPayment: null,
    },
  });
  prepaid.provider.failNext = providerHttpError(500, "Provider outage");
  await assert.rejects(
    () =>
      initiatePrepaidPayment(
        { listingId: LISTING_ID, userId: OWNER_ID, language: "ar" },
        prepaid.deps,
      ),
    (error) => assertClosureError(error, "PAYMENT_INIT_FAILED"),
  );
  const prepaidPayment = prepaid.doubles.getPayments()[0];
  assert.equal(prepaidPayment.failureHttpStatus, 500);
  assert.ok(prepaidPayment.correlationId);
  assert.ok(
    prepaid.capture.entries.some(
      (entry) =>
        entry.event === "payment.pricing.calculated" &&
        entry.correlationId === prepaidPayment.correlationId &&
        entry.calculation === "prepaid_plus_vat" &&
        entry.amountMinor === 11500,
    ),
  );
});

test("paid transition resets failureHttpStatus and logs state transition/outcome", async () => {
  const { doubles, capture, deps } = setup();
  const started = await initiateSaleClosure(
    { listingId: LISTING_ID, userId: OWNER_ID, language: "en" },
    deps,
  );
  const payment = started.payment;
  assert.ok(payment.correlationId);

  await doubles.Payment.findOneAndUpdate(
    { _id: payment._id },
    {
      $set: {
        failureHttpStatus: 400,
        failureCode: "OLD_CODE",
        failureReason: "Old failure",
      },
    },
    { new: true },
  );
  capture.entries.length = 0;

  const applied = await applyProviderStatus(
    {
      paymentId: payment._id,
      providerStatus: paidStatusFor(payment),
      source: { sourceType: "status_verification" },
    },
    deps,
  );
  assert.equal(applied.outcome, "paid");
  assert.equal(applied.payment.status, "paid");
  assert.equal(applied.payment.failureHttpStatus, null);
  assert.equal(applied.payment.failureCode, "");
  assert.equal(applied.payment.failureReason, "");

  const serialized = serializePayment(applied.payment);
  assert.equal(serialized.failureHttpStatus, null);
  assert.equal(serialized.correlationId, payment.correlationId);
  assert.equal(serialized.status, "paid");

  const stateLogs = capture.entries.filter(
    (entry) => entry.correlationId === payment.correlationId,
  );
  assert.ok(
    stateLogs.some(
      (entry) =>
        entry.event === "payment.status.transition" &&
        entry.stage === "state_transition" &&
        entry.previousStatus === "pending" &&
        entry.newStatus === "paid" &&
        entry.source === "status_verification",
    ),
  );
  assert.ok(
    stateLogs.some(
      (entry) =>
        entry.event === "payment.completed" &&
        entry.stage === "final_outcome" &&
        entry.success === true &&
        entry.listingStatus === "closed",
    ),
  );
});

test("paid provider failure transitions log previous/new status and outcome", async () => {
  const { doubles, capture, deps } = setup();
  const started = await initiateSaleClosure(
    { listingId: LISTING_ID, userId: OWNER_ID, language: "en" },
    deps,
  );
  const payment = started.payment;
  capture.entries.length = 0;

  const applied = await applyProviderStatus(
    {
      paymentId: payment._id,
      providerStatus: paidStatusFor(payment, {
        status: "failed",
        transactions: [
          {
            status: "failed",
            errorCode: "MF002",
            error: "Insufficient funds",
          },
        ],
      }),
      source: { sourceType: "webhook", webhookReference: "WH-FAIL-1" },
    },
    deps,
  );
  assert.equal(applied.outcome, "failed");
  const failedLog = capture.entries.find(
    (entry) => entry.event === "payment.failed",
  );
  assert.ok(failedLog);
  assert.equal(failedLog.level, "warn");
  assert.equal(failedLog.stage, "final_outcome");
  assert.equal(failedLog.correlationId, payment.correlationId);
  assert.equal(failedLog.errorCode, "MF002");
  assert.equal(failedLog.errorMessage, "Insufficient funds");
});

test("webhook lifecycle logs are searchable by payment correlationId and never log raw payload", async () => {
  const { provider, capture, deps } = setup();
  const started = await initiateSaleClosure(
    { listingId: LISTING_ID, userId: OWNER_ID, language: "en" },
    deps,
  );
  const payment = started.payment;
  assert.ok(payment.correlationId);
  capture.entries.length = 0;

  provider.nextStatus = paidStatusFor(payment);
  const body = webhookBody(payment);
  body.Data.Invoice.CustomerName = "Sensitive Buyer";
  body.Data.Invoice.Mobile = "0555555555";
  body.Data.Transaction.CardNumber = "4111 1111 1111 1111";
  body.Data.Transaction.CVV = "123";
  const signature = signBody(body);

  const result = await processWebhook(
    { body, signature },
    { ...deps, correlationId: "webhook-request-1" },
  );
  assert.equal(result.outcome, "paid");

  const events = capture.entries.map((entry) => entry.event);
  for (const expected of [
    "payment.webhook.received",
    "payment.webhook.signature.verification.started",
    "payment.webhook.signature.verified",
    "payment.webhook.event.parsed",
    "payment.webhook.payment_lookup.started",
    "payment.webhook.payment_lookup.completed",
    "payment.webhook.processing.started",
    "payment.status.transition",
    "payment.webhook.completed",
  ]) {
    assert.ok(events.includes(expected), `missing ${expected}`);
  }

  const received = capture.entries.find(
    (entry) => entry.event === "payment.webhook.received",
  );
  assert.equal(received.correlationId, "webhook-request-1");
  assert.equal(received.stage, "webhook_received");
  assert.equal(received.eventName, "PAYMENT_STATUS_CHANGED");
  assert.equal(received.hasInvoiceReference, true);

  const completed = capture.entries.find(
    (entry) => entry.event === "payment.webhook.completed",
  );
  assert.equal(completed.correlationId, payment.correlationId);
  assert.equal(completed.webhookCorrelationId, "webhook-request-1");
  assert.equal(completed.stage, "final_outcome");
  assert.equal(completed.success, true);
  assert.equal(completed.paymentId, payment._id);
  assert.equal(completed.internalReference, payment.internalReference);
  assert.equal(completed.listingId, LISTING_ID);
  assert.equal(completed.userId, OWNER_ID);
  assert.equal(completed.paymentPurpose, "SALE_COMMISSION");
  assert.equal(completed.amountMinor, 5050);
  assert.equal(completed.currency, "SAR");
  assert.equal(completed.provider, "myfatoorah");

  const rawLogs = JSON.stringify(capture.entries);
  assert.ok(!rawLogs.includes("Sensitive Buyer"));
  assert.ok(!rawLogs.includes("0555555555"));
  assert.ok(!rawLogs.includes("4111 1111 1111 1111"));
  assert.ok(!rawLogs.includes(WEBHOOK_SECRET));
  assert.ok(!rawLogs.includes("diagnostics-api-key"));
  assert.ok(!rawLogs.includes("PAYMENT_STATUS_CHANGED\"," + "PAYLOAD"));
});

test("webhook invalid signature is rejected and logged without mutating payment", async () => {
  const { doubles, provider, capture, deps } = setup();
  const started = await initiateSaleClosure(
    { listingId: LISTING_ID, userId: OWNER_ID, language: "en" },
    deps,
  );
  const payment = started.payment;
  capture.entries.length = 0;
  const body = webhookBody(payment);
  provider.nextStatus = paidStatusFor(payment);

  await assert.rejects(
    () =>
      processWebhook(
        { body, signature: "invalid-signature" },
        { ...deps, correlationId: "webhook-invalid-1" },
      ),
    (error) => error.code === "INVALID_WEBHOOK_SIGNATURE",
  );

  const rejected = capture.entries.find(
    (entry) => entry.event === "payment.webhook.signature.rejected",
  );
  assert.ok(rejected);
  assert.equal(rejected.level, "error");
  assert.equal(rejected.correlationId, "webhook-invalid-1");
  assert.equal(rejected.errorCode, "INVALID_WEBHOOK_SIGNATURE");
  const finalRejected = capture.entries.find(
    (entry) =>
      entry.event === "payment.webhook.rejected" &&
      entry.stage === "final_outcome",
  );
  assert.ok(finalRejected);
  assert.equal(finalRejected.success, false);
  assert.equal(provider.statusCalls.length, 0);
  assert.equal(doubles.getPayments()[0].status, "pending");
  assert.equal(doubles.getListing(LISTING_ID).status, "approved");
});

test("webhook duplicate and processing failures are logged with correlationId", async () => {
  const { provider, capture, deps } = setup();
  const started = await initiateSaleClosure(
    { listingId: LISTING_ID, userId: OWNER_ID, language: "en" },
    deps,
  );
  const payment = started.payment;
  provider.nextStatus = paidStatusFor(payment);
  const body = webhookBody(payment);
  const signature = signBody(body);

  await processWebhook({ body, signature }, deps);
  capture.entries.length = 0;
  const duplicate = await processWebhook({ body, signature }, deps);
  assert.equal(duplicate.outcome, "already_processed");
  assert.ok(
    capture.entries.some(
      (entry) =>
        entry.event === "payment.webhook.duplicate_detected" &&
        entry.level === "warn" &&
        entry.correlationId === payment.correlationId &&
        entry.duplicate === true,
    ),
  );
  assert.ok(
    capture.entries.some(
      (entry) =>
        entry.event === "payment.completed" &&
        entry.correlationId === payment.correlationId &&
        entry.outcome === "already_processed",
    ),
  );

  const failureSetup = setup();
  const failingStarted = await initiateSaleClosure(
    { listingId: LISTING_ID, userId: OWNER_ID, language: "en" },
    failureSetup.deps,
  );
  const failingPayment = failingStarted.payment;
  failureSetup.capture.entries.length = 0;
  failureSetup.provider.nextStatus = paidStatusFor(failingPayment, {
    amountMinor: 1,
    amountMajor: 0.01,
  });
  const failingBody = webhookBody(failingPayment);
  await assert.rejects(
    () =>
      processWebhook(
        { body: failingBody, signature: signBody(failingBody) },
        failureSetup.deps,
      ),
    (error) => error.code === "PAYMENT_AMOUNT_MISMATCH",
  );
  const processingFailed = failureSetup.capture.entries.find(
    (entry) => entry.event === "payment.webhook.processing.failed",
  );
  assert.ok(processingFailed);
  assert.equal(processingFailed.level, "error");
  assert.equal(processingFailed.correlationId, failingPayment.correlationId);
  assert.equal(processingFailed.errorCode, "PAYMENT_AMOUNT_MISMATCH");
  assert.equal(
    failureSetup.doubles.getPayments()[0].status,
    "pending",
  );
});

test("verify lifecycle logs share the payment attempt correlationId and include request correlation", async () => {
  const { provider, capture, deps } = setup();
  const started = await initiateSaleClosure(
    { listingId: LISTING_ID, userId: OWNER_ID, language: "en" },
    deps,
  );
  const payment = started.payment;
  capture.entries.length = 0;
  provider.nextStatus = paidStatusFor(payment);

  const result = await verifyPayment(
    { listingId: LISTING_ID, userId: OWNER_ID },
    { ...deps, correlationId: "verify-request-1" },
  );
  assert.equal(result.outcome, "paid");

  const events = capture.entries.map((entry) => entry.event);
  for (const expected of [
    "payment.verify.request_received",
    "payment.verify.validation.completed",
    "payment.verify.payment_lookup.started",
    "payment.verify.payment_lookup.completed",
    "payment.verify.authorization.completed",
    "payment.verify.completed",
  ]) {
    assert.ok(events.includes(expected), `missing ${expected}`);
  }
  const requestLog = capture.entries.find(
    (entry) => entry.event === "payment.verify.request_received",
  );
  assert.equal(requestLog.correlationId, "verify-request-1");
  assert.equal(requestLog.stage, "request");
  assert.equal(requestLog.lookupType, "listingId");
  const completed = capture.entries.find(
    (entry) => entry.event === "payment.verify.completed",
  );
  assert.equal(completed.correlationId, payment.correlationId);
  assert.equal(completed.verifyCorrelationId, "verify-request-1");
  assert.equal(completed.stage, "final_outcome");
  assert.equal(completed.success, true);
  assert.equal(completed.paymentId, payment._id);
  assert.equal(completed.userId, OWNER_ID);
  assert.equal(completed.actorUserId, OWNER_ID);
  assert.equal(completed.listingId, LISTING_ID);
  assert.equal(completed.paymentPurpose, "SALE_COMMISSION");
  assert.equal(completed.pricingModel, null);
});

test("verification validation failure and unauthorized lookup are logged as errors", async () => {
  const { capture, deps } = setup();
  const started = await initiateSaleClosure(
    { listingId: LISTING_ID, userId: OWNER_ID, language: "en" },
    deps,
  );
  capture.entries.length = 0;

  await assert.rejects(
    () => verifyPayment({}, { ...deps, correlationId: "verify-missing" }),
    (error) => error.code === "LOOKUP_REQUIRED",
  );
  const validationFailed = capture.entries.find(
    (entry) => entry.event === "payment.verify.validation.failed",
  );
  assert.ok(validationFailed);
  assert.equal(validationFailed.level, "error");
  assert.equal(validationFailed.correlationId, "verify-missing");
  assert.ok(
    capture.entries.some(
      (entry) =>
        entry.event === "payment.verification.failed" &&
        entry.level === "error" &&
        entry.errorCode === "LOOKUP_REQUIRED",
    ),
  );

  capture.entries.length = 0;
  await assert.rejects(
    () =>
      verifyPayment(
        { listingId: LISTING_ID, userId: "other-user" },
        { ...deps, correlationId: "verify-other" },
      ),
    (error) => error.code === "PAYMENT_NOT_ALLOWED",
  );
  assert.ok(
    capture.entries.some(
      (entry) =>
        entry.event === "payment.verify.authorization_failed" &&
        entry.level === "error" &&
        entry.correlationId === started.payment.correlationId &&
        entry.errorCode === "PAYMENT_NOT_ALLOWED",
    ),
  );
  assert.ok(
    capture.entries.some(
      (entry) =>
        entry.event === "payment.verification.failed" &&
        entry.level === "error" &&
        entry.errorCode === "PAYMENT_NOT_ALLOWED",
    ),
  );
});

test("logging sink failures never break payment initiation or webhook processing", async () => {
  const { provider, doubles, deps } = setup();
  const brokenLogger = createPaymentLogger({
    logger: {
      log: () => {
        throw new Error("logging backend unavailable");
      },
    },
  });
  const brokenDeps = { ...deps, logger: brokenLogger };

  const started = await initiateSaleClosure(
    { listingId: LISTING_ID, userId: OWNER_ID, language: "en" },
    brokenDeps,
  );
  assert.equal(started.payment.status, "pending");
  assert.ok(started.payment.correlationId);

  provider.nextStatus = paidStatusFor(started.payment);
  const body = webhookBody(started.payment);
  const result = await processWebhook(
    { body, signature: signBody(body) },
    brokenDeps,
  );
  assert.equal(result.outcome, "paid");
  assert.equal(doubles.getListing(LISTING_ID).status, "closed");
});
