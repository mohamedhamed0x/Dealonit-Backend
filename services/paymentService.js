/**
 * H04 – Server-side MyFatoorah payment verification.
 *
 * Every state change is driven by:
 * 1. an authenticated owner/admin browser-return request, or
 * 2. a MyFatoorah webhook whose v2 signature has been verified.
 *
 * In both cases the backend re-queries GetPaymentStatus server-to-server and
 * applies the normalized provider status through services/closureService.js.
 * Webhook payload status values and frontend query parameters are never
 * trusted as proof of payment.
 */

const crypto = require("crypto");
const Listing = require("../models/Listing");
const ListingClosure = require("../models/ListingClosure");
const Payment = require("../models/Payment");
const { resolveMyFatoorahConfig } = require("../config/myfatoorah");
const { createMyFatoorahService } = require("./myfatoorahService");
const {
  ClosureError,
  applyProviderStatus,
} = require("./closureService");
const {
  createPaymentLogger,
  defaultPaymentLogger,
  generateCorrelationId,
  describePaymentError,
} = require("../utils/paymentLogger");

const PAYMENT_ERROR_DEFINITIONS = Object.freeze({
  PAYMENT_NOT_FOUND: {
    status: 404,
    key: "payment.notFound",
    message: "Payment record not found",
  },
  PAYMENT_NOT_ALLOWED: {
    status: 403,
    key: "payment.notAllowed",
    message: "You are not authorized to verify this payment",
  },
  LOOKUP_REQUIRED: {
    status: 400,
    key: "payment.lookupRequired",
    message: "Provide a listing or provider payment reference to verify",
  },
  PAYMENT_NOT_CONFIGURED: {
    status: 503,
    key: "payment.unavailable",
    message: "Payment service is currently unavailable",
  },
  VERIFICATION_FAILED: {
    status: 502,
    key: "payment.verificationUnavailable",
    message: "Unable to verify the payment status with MyFatoorah",
  },
  WEBHOOK_NOT_CONFIGURED: {
    status: 503,
    key: "payment.webhookUnavailable",
    message: "Payment webhook verification is not configured",
  },
  INVALID_WEBHOOK_SIGNATURE: {
    status: 401,
    key: "payment.invalidSignature",
    message: "Invalid MyFatoorah webhook signature",
  },
  INVALID_WEBHOOK_EVENT: {
    status: 400,
    key: "payment.invalidWebhook",
    message: "Invalid MyFatoorah webhook payload",
  },
});

class PaymentError extends Error {
  constructor(code, options = {}) {
    const definition = PAYMENT_ERROR_DEFINITIONS[code] || {
      status: 400,
      key: "payment.verificationUnavailable",
      message: "Unable to verify the payment status",
    };
    super(options.message || definition.message);
    this.name = "PaymentError";
    this.code = code;
    this.status = options.status || definition.status;
    this.key = options.key || definition.key;
    if (options.cause) this.cause = options.cause;
  }
}

const PAYMENT_STATUS_WEBHOOK_NAME = "PAYMENT_STATUS_CHANGED";

const nonEmptyString = (value) => {
  if (value === undefined || value === null) return "";
  return String(value).trim();
};

/**
 * Build the ordered canonical string documented for the
 * PAYMENT_STATUS_CHANGED webhook event. Missing/null values become "".
 */
const buildWebhookSignaturePayload = (body) => {
  const data = body && typeof body === "object" && body.Data && typeof body.Data === "object"
    ? body.Data
    : {};
  const invoice =
    data.Invoice && typeof data.Invoice === "object" ? data.Invoice : {};
  const transaction =
    data.Transaction && typeof data.Transaction === "object"
      ? data.Transaction
      : {};
  const ordered = [
    ["Invoice.Id", invoice.Id],
    ["Invoice.Status", invoice.Status],
    ["Transaction.Status", transaction.Status],
    ["Transaction.PaymentId", transaction.PaymentId],
    ["Invoice.ExternalIdentifier", invoice.ExternalIdentifier],
  ];
  return ordered
    .map(([key, value]) => `${key}=${value === null || value === undefined ? "" : String(value)}`)
    .join(",");
};

const computeWebhookSignature = (canonicalPayload, secret) =>
  crypto
    .createHmac("sha256", String(secret))
    .update(String(canonicalPayload), "utf8")
    .digest("base64");

/**
 * Verify the base64 HMAC-SHA256 signature using constant-time comparison.
 * Throws PaymentError WEBHOOK_NOT_CONFIGURED / INVALID_WEBHOOK_SIGNATURE.
 */
const verifyWebhookSignature = ({ body, signature, secret }) => {
  const webhookSecret = nonEmptyString(secret);
  if (!webhookSecret) {
    throw new PaymentError("WEBHOOK_NOT_CONFIGURED");
  }
  const provided = typeof signature === "string" ? signature.trim() : "";
  if (!provided) {
    throw new PaymentError("INVALID_WEBHOOK_SIGNATURE");
  }
  const expected = computeWebhookSignature(
    buildWebhookSignaturePayload(body),
    webhookSecret,
  );
  const providedBuffer = Buffer.from(provided, "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");
  if (
    providedBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(providedBuffer, expectedBuffer)
  ) {
    throw new PaymentError("INVALID_WEBHOOK_SIGNATURE");
  }
  return true;
};

const parseDate = (value) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * Extract only lookup/reference data from a verified webhook payload.
 * The provider status inside the payload is deliberately ignored.
 */
const extractWebhookEvent = (body, now) => {
  if (!body || typeof body !== "object" || !body.Event || typeof body.Event !== "object") {
    throw new PaymentError("INVALID_WEBHOOK_EVENT");
  }
  const event = body.Event;
  const code = Number(event.Code);
  const name = nonEmptyString(event.Name).toUpperCase();
  if (code !== 1 || name !== PAYMENT_STATUS_WEBHOOK_NAME) {
    return { supported: false };
  }
  const data = body.Data && typeof body.Data === "object" ? body.Data : {};
  const invoice = data.Invoice && typeof data.Invoice === "object" ? data.Invoice : {};
  const transaction =
    data.Transaction && typeof data.Transaction === "object"
      ? data.Transaction
      : {};
  const invoiceId = nonEmptyString(invoice.Id);
  const providerPaymentId = nonEmptyString(transaction.PaymentId);
  if (!invoiceId && !providerPaymentId) {
    throw new PaymentError("INVALID_WEBHOOK_EVENT");
  }
  return {
    supported: true,
    invoiceId,
    providerPaymentId,
    eventReference: nonEmptyString(event.Reference),
    customerReference: nonEmptyString(invoice.ExternalIdentifier),
    webhookReceivedAt: parseDate(event.CreationDate) || now(),
  };
};

const resolveDeps = (overrides = {}) => ({
  Listing: overrides.Listing || Listing,
  ListingClosure: overrides.ListingClosure || ListingClosure,
  Payment: overrides.Payment || Payment,
  env: overrides.env || process.env,
  myFatoorah: overrides.myFatoorah || null,
  logger: overrides.logger || defaultPaymentLogger,
  correlationId: overrides.correlationId || null,
  now: overrides.now || (() => new Date()),
});

const resolvePaymentLogger = (deps) => {
  if (deps.logger && deps.logger.isPaymentLogger === true) {
    return deps.logger;
  }
  return createPaymentLogger({ logger: deps.logger });
};

const resolveProvider = (deps, log) => {
  if (deps.myFatoorah) return deps.myFatoorah;
  try {
    return createMyFatoorahService({ env: deps.env, logger: log });
  } catch (error) {
    if (log) {
      log.error("payment.provider.configuration_failed", {
        stage: "provider_configuration",
        success: false,
        errorCode: error && error.code ? error.code : "PAYMENT_PROVIDER_ERROR",
        errorMessage:
          error && error.message ? error.message : "Provider unavailable",
      });
    }
    if (error && error.code === "MYFATOORAH_NOT_CONFIGURED") {
      throw new PaymentError("PAYMENT_NOT_CONFIGURED", { cause: error });
    }
    throw error;
  }
};

const fetchProviderStatus = async (provider, payment, options = {}, log) => {
  const startedAt = Date.now();
  let request = null;
  const tryStatus = async (req) => {
    request = req;
    if (log) {
      log.info("payment.provider.status_lookup.started", {
        stage: "provider_request",
        requestType: "GetPaymentStatus",
        lookupKeyType: req.keyType,
        paymentId: payment && payment._id ? String(payment._id) : null,
        internalReference: payment ? payment.internalReference || null : null,
      });
    }
    try {
      const status = await provider.getPaymentStatus(req);
      if (log) {
        log.info("payment.provider.status_lookup.completed", {
          stage: "provider_request",
          requestType: "GetPaymentStatus",
          lookupKeyType: req.keyType,
          paymentId: payment && payment._id ? String(payment._id) : null,
          internalReference: payment ? payment.internalReference || null : null,
          durationMs: Date.now() - startedAt,
          success: true,
          providerInvoiceStatus: status && status.status ? status.status : null,
          providerIsPaid:
            status && typeof status.isPaid === "boolean" ? status.isPaid : null,
          amountMinor: status ? status.amountMinor ?? null : null,
          currency: status && status.currency ? status.currency : null,
        });
      }
      return status;
    } catch (error) {
      if (error instanceof PaymentError || error instanceof ClosureError) {
        if (log) {
          log.error("payment.provider.status_lookup.failed", {
            stage: "provider_request",
            requestType: "GetPaymentStatus",
            lookupKeyType: req.keyType,
            paymentId: payment && payment._id ? String(payment._id) : null,
            internalReference: payment ? payment.internalReference || null : null,
            durationMs: Date.now() - startedAt,
            success: false,
            errorCode: error.code,
            errorMessage: error.message,
          });
        }
        throw error;
      }
      const details = describePaymentError(error);
      if (log) {
        log.error("payment.provider.status_lookup.failed", {
          stage: "provider_request",
          requestType: "GetPaymentStatus",
          lookupKeyType: req.keyType,
          paymentId: payment && payment._id ? String(payment._id) : null,
          internalReference: payment ? payment.internalReference || null : null,
          durationMs: Date.now() - startedAt,
          success: false,
          errorCode: details.errorCode,
          errorMessage: details.errorMessage,
          httpStatus: details.failureHttpStatus,
        });
      }
      throw new PaymentError("VERIFICATION_FAILED", { cause: error });
    }
  };

  if (options.providerPaymentId) {
    return tryStatus({
      key: options.providerPaymentId,
      keyType: "PaymentId",
    });
  }
  if (payment.invoiceId) {
    return tryStatus({ key: payment.invoiceId, keyType: "InvoiceId" });
  }
  if (payment.paymentId) {
    return tryStatus({ key: payment.paymentId, keyType: "PaymentId" });
  }
  return tryStatus({
    key: payment.internalReference,
    keyType: "CustomerReference",
  });
};

const assertInvoiceMatchesPayment = (payment, providerStatus) => {
  if (
    payment.invoiceId &&
    providerStatus.invoiceId &&
    String(payment.invoiceId) !== String(providerStatus.invoiceId)
  ) {
    throw new ClosureError("PAYMENT_REFERENCE_MISMATCH");
  }
};

const loadRelated = async (deps, applied, payment) => {
  let closure = applied.closure || null;
  if (!closure && payment.closure) {
    closure = await deps.ListingClosure.findById(payment.closure);
  }
  let listing = applied.listing || null;
  if (!listing && payment.listing) {
    listing = await deps.Listing.findById(payment.listing);
  }
  return { closure, listing };
};

const findLatestPaymentForListing = async (deps, listingId) => {
  const closure = await deps.ListingClosure.findOne({ listing: listingId });
  if (closure && closure.lastPayment) {
    const linked = await deps.Payment.findById(closure.lastPayment);
    if (linked) return linked;
  }
  return deps.Payment.findOne({ listing: listingId }).sort({ createdAt: -1 });
};

const authorizePayment = (payment, { userId, isAdmin }) => {
  if (isAdmin) return;
  if (!userId || String(payment.user) !== String(userId)) {
    throw new PaymentError("PAYMENT_NOT_ALLOWED");
  }
};

/**
 * Select only safe, non-sensitive fields from an untrusted webhook body for
 * logging. Never include the raw payload.
 */
const summarizeWebhookEnvelope = (body) => {
  const event =
    body && typeof body === "object" && body.Event && typeof body.Event === "object"
      ? body.Event
      : {};
  const data =
    body && typeof body === "object" && body.Data && typeof body.Data === "object"
      ? body.Data
      : {};
  const invoice =
    data.Invoice && typeof data.Invoice === "object" ? data.Invoice : {};
  const transaction =
    data.Transaction && typeof data.Transaction === "object"
      ? data.Transaction
      : {};
  const asText = (value) =>
    value === undefined || value === null ? null : String(value).slice(0, 150);
  return {
    eventCode: event.Code === undefined ? null : Number(event.Code),
    eventName: asText(event.Name),
    eventReference: asText(event.Reference),
    hasInvoiceReference: Boolean(
      invoice.Id !== undefined && invoice.Id !== null && String(invoice.Id).trim(),
    ),
    hasProviderPaymentReference: Boolean(
      transaction.PaymentId !== undefined &&
        transaction.PaymentId !== null &&
        String(transaction.PaymentId).trim(),
    ),
  };
};

/**
 * Handle a verified MyFatoorah webhook. Always re-queries provider status
 * before applying any state transition.
 */
const processWebhook = async (
  { body, signature },
  options = {},
) => {
  const deps = resolveDeps(options);
  const startedAt = Date.now();
  const requestCorrelationId =
    options.correlationId || deps.correlationId || generateCorrelationId();
  let log = resolvePaymentLogger(deps).child({
    correlationId: requestCorrelationId,
  });
  let finalized = false;
  const finish = (level, event, fields = {}) => {
    finalized = true;
    log[level](event, {
      stage: "final_outcome",
      durationMs: Date.now() - startedAt,
      ...fields,
    });
  };

  log.info("payment.webhook.received", {
    stage: "webhook_received",
    ...summarizeWebhookEnvelope(body),
  });

  try {
    let config;
    try {
      config = resolveMyFatoorahConfig(deps.env);
    } catch (error) {
      if (error && error.code === "MYFATOORAH_NOT_CONFIGURED") {
        throw new PaymentError("WEBHOOK_NOT_CONFIGURED", { cause: error });
      }
      throw error;
    }

    log.info("payment.webhook.signature.verification.started", {
      stage: "webhook_signature",
    });
    try {
      verifyWebhookSignature({
        body,
        signature,
        secret: config.webhookSecret,
      });
    } catch (error) {
      log.error("payment.webhook.signature.rejected", {
        stage: "webhook_signature",
        success: false,
        errorCode: error && error.code ? error.code : "INVALID_WEBHOOK_SIGNATURE",
        errorMessage: error && error.message ? error.message : "Invalid webhook signature",
      });
      throw error;
    }
    log.info("payment.webhook.signature.verified", {
      stage: "webhook_signature",
      success: true,
    });

    const event = extractWebhookEvent(body, deps.now);
    log.info("payment.webhook.event.parsed", {
      stage: "webhook_event",
      eventCode: 1,
      eventName: PAYMENT_STATUS_WEBHOOK_NAME,
      eventReference: event.eventReference || null,
      supported: event.supported,
    });
    if (!event.supported) {
      log.warn("payment.webhook.event.unsupported", {
        stage: "webhook_event",
        success: false,
        reason: "unsupported_event",
      });
      finish("info", "payment.webhook.completed", {
        ignored: true,
        reason: "unsupported_event",
        success: true,
      });
      return { ignored: true, reason: "unsupported_event" };
    }

    log.info("payment.webhook.payment_lookup.started", {
      stage: "webhook_payment_lookup",
    });
    let payment = null;
    if (event.invoiceId) {
      payment = await deps.Payment.findOne({ invoiceId: event.invoiceId });
    }
    if (!payment && event.providerPaymentId) {
      payment = await deps.Payment.findOne({
        paymentId: event.providerPaymentId,
      });
    }
    if (!payment) {
      log.warn("payment.webhook.payment_lookup.completed", {
        stage: "webhook_payment_lookup",
        found: false,
        success: false,
        reason: "unknown_payment",
      });
      finish("warn", "payment.webhook.completed", {
        ignored: true,
        reason: "unknown_payment",
        success: false,
      });
      return { ignored: true, reason: "unknown_payment" };
    }

    // Bind the ongoing webhook operation to the payment attempt correlation ID
    // so the full lifecycle can be searched by the payment's correlationId.
    const attemptCorrelationId = payment.correlationId || requestCorrelationId;
    log = resolvePaymentLogger(deps).child({
      correlationId: attemptCorrelationId,
      webhookCorrelationId: requestCorrelationId,
      paymentId: payment._id ? String(payment._id) : null,
      closureId: payment.closure ? String(payment.closure) : null,
      internalReference: payment.internalReference || null,
      listingId: payment.listing ? String(payment.listing) : null,
      userId: payment.user ? String(payment.user) : null,
      paymentPurpose:
        payment.paymentPurpose || (payment.closure ? "SALE_COMMISSION" : null),
      pricingModel: payment.pricingModel || null,
      environment: payment.environment || null,
      amountMinor: payment.amountMinor ?? null,
      currency: payment.currency || null,
    });
    const referenceMatch =
      event.customerReference && payment.internalReference
        ? String(event.customerReference) === String(payment.internalReference)
        : null;
    log.info("payment.webhook.payment_lookup.completed", {
      stage: "webhook_payment_lookup",
      found: true,
      success: true,
      paymentStatus: payment.status || null,
      internalReferenceMatch: referenceMatch,
    });
    log.info("payment.webhook.reference_match.checked", {
      stage: "webhook_reference_check",
      match: referenceMatch,
      success: true,
    });

    if (
      event.invoiceId &&
      payment.invoiceId &&
      String(event.invoiceId) !== String(payment.invoiceId)
    ) {
      log.error("payment.webhook.rejected", {
        stage: "webhook_payment_lookup",
        success: false,
        reason: "PAYMENT_REFERENCE_MISMATCH",
        errorCode: "PAYMENT_REFERENCE_MISMATCH",
        errorMessage: "Webhook invoice reference does not match the stored payment",
      });
      throw new ClosureError("PAYMENT_REFERENCE_MISMATCH");
    }

    if (["paid", "failed", "canceled", "expired"].includes(payment.status)) {
      log.warn("payment.webhook.duplicate_detected", {
        stage: "webhook_payment_lookup",
        duplicate: true,
        existingPaymentStatus: payment.status,
        existingPaymentId: payment._id ? String(payment._id) : null,
      });
    }

    log.info("payment.webhook.processing.started", {
      stage: "webhook_processing",
      eventReference: event.eventReference || null,
      existingPaymentStatus: payment.status || null,
    });

    // The provider is always asked directly; the webhook payload status is not
    // used as proof. Prefer the stored invoice id, then payment id/reference.
    const provider = resolveProvider(deps, log);
    const providerStatus = await fetchProviderStatus(
      provider,
      payment,
      {
        providerPaymentId:
          !payment.invoiceId && event.providerPaymentId
            ? event.providerPaymentId
            : undefined,
      },
      log,
    );
    assertInvoiceMatchesPayment(payment, providerStatus);

    const applied = await applyProviderStatus(
      {
        paymentId: payment._id,
        providerStatus,
        source: {
          webhookReference: event.eventReference,
          webhookReceivedAt: event.webhookReceivedAt,
          sourceType: "webhook",
        },
      },
      { ...deps, correlationId: attemptCorrelationId, logger: log },
    );
    const { closure, listing } = await loadRelated(
      deps,
      applied,
      applied.payment || payment,
    );
    finish("info", "payment.webhook.completed", {
      outcome: applied.outcome,
      success:
        applied.outcome !== "failed" &&
        applied.outcome !== "canceled",
      paymentStatus:
        applied.payment && applied.payment.status
          ? applied.payment.status
          : null,
      closureStatus: closure ? closure.status || null : null,
      listingStatus: listing ? listing.status || null : null,
      eventReference: event.eventReference || null,
    });
    return {
      outcome: applied.outcome,
      payment: applied.payment,
      closure,
      listing,
    };
  } catch (error) {
    const details = describePaymentError(error);
    log.error("payment.webhook.processing.failed", {
      stage: "webhook_processing",
      success: false,
      errorCode: error && error.code ? error.code : details.errorCode,
      errorMessage: error && error.message ? error.message : details.errorMessage,
      httpStatus: details.failureHttpStatus,
      stack: error && error.stack ? error.stack : undefined,
    });
    if (!finalized) {
      finish("error", "payment.webhook.rejected", {
        success: false,
        reason: error && error.code ? error.code : "WEBHOOK_PROCESSING_FAILED",
        errorCode: error && error.code ? error.code : details.errorCode,
        errorMessage: error && error.message ? error.message : details.errorMessage,
      });
    }
    throw error;
  }
};

/**
 * Verify the latest payment for a listing, or a provider payment id returned
 * to the browser. Client-provided status/amount/currency fields are ignored.
 */
const verifyPayment = async (
  { listingId, providerPaymentId, invoiceId, userId, isAdmin = false } = {},
  options = {},
) => {
  const deps = resolveDeps(options);
  const startedAt = Date.now();
  const requestCorrelationId =
    options.correlationId || deps.correlationId || generateCorrelationId();
  let log = resolvePaymentLogger(deps).child({
    correlationId: requestCorrelationId,
    userId: userId ? String(userId) : null,
    actorUserId: userId ? String(userId) : null,
    listingId: listingId ? String(listingId) : null,
  });
  let finalized = false;
  const finish = (level, event, fields = {}) => {
    finalized = true;
    log[level](event, {
      stage: "final_outcome",
      durationMs: Date.now() - startedAt,
      ...fields,
    });
  };

  const listingKey = nonEmptyString(listingId);
  const providerKey = nonEmptyString(providerPaymentId);
  const invoiceKey = nonEmptyString(invoiceId);
  log.info("payment.verify.request_received", {
    stage: "request",
    requestedPaymentType: "VERIFY",
    lookupType: listingKey
      ? "listingId"
      : invoiceKey
        ? "invoiceId"
        : providerKey
          ? "providerPaymentId"
          : null,
    isAdmin: isAdmin === true,
  });

  try {
    if (!listingKey && !providerKey && !invoiceKey) {
      log.error("payment.verify.validation.failed", {
        stage: "validation",
        success: false,
        errorCode: "LOOKUP_REQUIRED",
        errorMessage: "No payment lookup reference was provided",
      });
      throw new PaymentError("LOOKUP_REQUIRED");
    }
    log.info("payment.verify.validation.completed", {
      stage: "validation",
      success: true,
    });

    let payment = null;
    let preFetchedStatus = null;
    log.info("payment.verify.payment_lookup.started", {
      stage: "preparation",
    });
    if (listingKey) {
      payment = await findLatestPaymentForListing(deps, listingKey);
      if (!payment) throw new PaymentError("PAYMENT_NOT_FOUND");
    } else if (invoiceKey) {
      payment = await deps.Payment.findOne({ invoiceId: invoiceKey });
      if (!payment) throw new PaymentError("PAYMENT_NOT_FOUND");
    } else {
      payment = await deps.Payment.findOne({ paymentId: providerKey });
      if (!payment) {
        // The browser return only carries paymentId; resolve the stored payment
        // via a server-to-server status query by PaymentId.
        log.info("payment.verify.payment_lookup.fallback_status_query", {
          stage: "preparation",
          lookupKeyType: "PaymentId",
        });
        const provider = resolveProvider(deps, log);
        preFetchedStatus = await fetchProviderStatus(
          provider,
          null,
          { providerPaymentId: providerKey },
          log,
        );
        if (preFetchedStatus.invoiceId) {
          payment = await deps.Payment.findOne({
            invoiceId: preFetchedStatus.invoiceId,
          });
        }
        if (!payment && preFetchedStatus.customerReference) {
          payment = await deps.Payment.findOne({
            internalReference: preFetchedStatus.customerReference,
          });
        }
        if (!payment) throw new PaymentError("PAYMENT_NOT_FOUND");
      }
    }

    const attemptCorrelationId = payment.correlationId || requestCorrelationId;
    log = resolvePaymentLogger(deps).child({
      correlationId: attemptCorrelationId,
      verifyCorrelationId: requestCorrelationId,
      actorUserId: userId ? String(userId) : null,
      paymentId: payment._id ? String(payment._id) : null,
      closureId: payment.closure ? String(payment.closure) : null,
      internalReference: payment.internalReference || null,
      listingId: payment.listing ? String(payment.listing) : null,
      userId: payment.user
        ? String(payment.user)
        : userId
          ? String(userId)
          : null,
      paymentPurpose:
        payment.paymentPurpose || (payment.closure ? "SALE_COMMISSION" : null),
      pricingModel: payment.pricingModel || null,
      environment: payment.environment || null,
      amountMinor: payment.amountMinor ?? null,
      currency: payment.currency || null,
    });
    log.info("payment.verify.payment_lookup.completed", {
      stage: "preparation",
      found: true,
      success: true,
      paymentStatus: payment.status || null,
    });

    try {
      authorizePayment(payment, { userId, isAdmin });
    } catch (error) {
      log.error("payment.verify.authorization_failed", {
        stage: "authorization",
        success: false,
        errorCode: error && error.code ? error.code : "PAYMENT_NOT_ALLOWED",
        errorMessage: error && error.message ? error.message : "Not authorized",
      });
      throw error;
    }
    log.info("payment.verify.authorization.completed", {
      stage: "authorization",
      success: true,
    });

    let providerStatus = preFetchedStatus;
    if (!providerStatus) {
      const provider = resolveProvider(deps, log);
      providerStatus = await fetchProviderStatus(provider, payment, {}, log);
    }
    assertInvoiceMatchesPayment(payment, providerStatus);

    const applied = await applyProviderStatus(
      {
        paymentId: payment._id,
        providerStatus,
        source: { sourceType: "status_verification" },
      },
      { ...deps, correlationId: attemptCorrelationId, logger: log },
    );
    const { closure, listing } = await loadRelated(
      deps,
      applied,
      applied.payment || payment,
    );
    finish(
      applied.outcome === "failed" || applied.outcome === "canceled"
        ? "warn"
        : "info",
      "payment.verify.completed",
      {
        outcome: applied.outcome,
        success:
          applied.outcome !== "failed" && applied.outcome !== "canceled",
        paymentStatus:
          applied.payment && applied.payment.status
            ? applied.payment.status
            : null,
        closureStatus: closure ? closure.status || null : null,
        listingStatus: listing ? listing.status || null : null,
      },
    );
    return {
      outcome: applied.outcome,
      payment: applied.payment,
      closure,
      listing,
    };
  } catch (error) {
    if (!finalized) {
      const details = describePaymentError(error);
      log.error("payment.verification.failed", {
        stage: "final_outcome",
        success: false,
        durationMs: Date.now() - startedAt,
        errorCode: error && error.code ? error.code : details.errorCode,
        errorMessage:
          error && error.message ? error.message : details.errorMessage,
        httpStatus: details.failureHttpStatus,
        stack: error && error.stack ? error.stack : undefined,
      });
    }
    throw error;
  }
};

module.exports = {
  PAYMENT_ERROR_DEFINITIONS,
  PaymentError,
  buildWebhookSignaturePayload,
  computeWebhookSignature,
  verifyWebhookSignature,
  extractWebhookEvent,
  processWebhook,
  verifyPayment,
};
