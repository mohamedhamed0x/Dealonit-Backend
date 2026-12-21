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
    webhookReceivedAt: parseDate(event.CreationDate) || now(),
  };
};

const resolveDeps = (overrides = {}) => ({
  Listing: overrides.Listing || Listing,
  ListingClosure: overrides.ListingClosure || ListingClosure,
  Payment: overrides.Payment || Payment,
  env: overrides.env || process.env,
  myFatoorah: overrides.myFatoorah || null,
  now: overrides.now || (() => new Date()),
});

const resolveProvider = (deps) => {
  if (deps.myFatoorah) return deps.myFatoorah;
  try {
    return createMyFatoorahService({ env: deps.env });
  } catch (error) {
    if (error && error.code === "MYFATOORAH_NOT_CONFIGURED") {
      throw new PaymentError("PAYMENT_NOT_CONFIGURED", { cause: error });
    }
    throw error;
  }
};

const fetchProviderStatus = async (provider, payment, options = {}) => {
  const tryStatus = async (request) => {
    try {
      return await provider.getPaymentStatus(request);
    } catch (error) {
      if (error instanceof PaymentError || error instanceof ClosureError) {
        throw error;
      }
      throw new PaymentError("VERIFICATION_FAILED", { cause: error });
    }
  };

  if (options.providerPaymentId) {
    const status = await tryStatus({
      key: options.providerPaymentId,
      keyType: "PaymentId",
    });
    return status;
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
 * Handle a verified MyFatoorah webhook. Always re-queries provider status
 * before applying any state transition.
 */
const processWebhook = async (
  { body, signature },
  options = {},
) => {
  const deps = resolveDeps(options);
  let config;
  try {
    config = resolveMyFatoorahConfig(deps.env);
  } catch (error) {
    if (error && error.code === "MYFATOORAH_NOT_CONFIGURED") {
      throw new PaymentError("WEBHOOK_NOT_CONFIGURED", { cause: error });
    }
    throw error;
  }
  verifyWebhookSignature({
    body,
    signature,
    secret: config.webhookSecret,
  });

  const event = extractWebhookEvent(body, deps.now);
  if (!event.supported) {
    return { ignored: true, reason: "unsupported_event" };
  }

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
    return { ignored: true, reason: "unknown_payment" };
  }
  if (
    event.invoiceId &&
    payment.invoiceId &&
    String(event.invoiceId) !== String(payment.invoiceId)
  ) {
    throw new ClosureError("PAYMENT_REFERENCE_MISMATCH");
  }

  // The provider is always asked directly; the webhook payload status is not
  // used as proof. Prefer the stored invoice id, then payment id/reference.
  const provider = resolveProvider(deps);
  const providerStatus = await fetchProviderStatus(provider, payment, {
    providerPaymentId:
      !payment.invoiceId && event.providerPaymentId
        ? event.providerPaymentId
        : undefined,
  });
  assertInvoiceMatchesPayment(payment, providerStatus);

  const applied = await applyProviderStatus(
    {
      paymentId: payment._id,
      providerStatus,
      source: {
        webhookReference: event.eventReference,
        webhookReceivedAt: event.webhookReceivedAt,
      },
    },
    deps,
  );
  const { closure, listing } = await loadRelated(
    deps,
    applied,
    applied.payment || payment,
  );
  return {
    outcome: applied.outcome,
    payment: applied.payment,
    closure,
    listing,
  };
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
  const listingKey = nonEmptyString(listingId);
  const providerKey = nonEmptyString(providerPaymentId);
  const invoiceKey = nonEmptyString(invoiceId);
  if (!listingKey && !providerKey && !invoiceKey) {
    throw new PaymentError("LOOKUP_REQUIRED");
  }

  let payment = null;
  let preFetchedStatus = null;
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
      const provider = resolveProvider(deps);
      preFetchedStatus = await fetchProviderStatus(provider, null, {
        providerPaymentId: providerKey,
      });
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

  authorizePayment(payment, { userId, isAdmin });

  let providerStatus = preFetchedStatus;
  if (!providerStatus) {
    const provider = resolveProvider(deps);
    providerStatus = await fetchProviderStatus(provider, payment);
  }
  assertInvoiceMatchesPayment(payment, providerStatus);

  const applied = await applyProviderStatus(
    {
      paymentId: payment._id,
      providerStatus,
      source: {},
    },
    deps,
  );
  const { closure, listing } = await loadRelated(
    deps,
    applied,
    applied.payment || payment,
  );
  return {
    outcome: applied.outcome,
    payment: applied.payment,
    closure,
    listing,
  };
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
