const crypto = require("crypto");
const Listing = require("../models/Listing");
const ListingClosure = require("../models/ListingClosure");
const Payment = require("../models/Payment");
const CommissionSetting = require("../models/CommissionSetting");
const {
  createMyFatoorahService,
  normalizeCurrency,
} = require("./myfatoorahService");
const {
  PRICING_CURRENCY,
  buildPrepaidPricingSnapshot,
  calculatePostSaleCommission,
  calculatePostSaleCommissionFromMinor,
  computePrepaidExpiryDate,
  isValidProductPrice,
} = require("../utils/pricing");
const {
  createPaymentLogger,
  defaultPaymentLogger,
  generateCorrelationId,
  toFailureHttpStatus,
  describePaymentError,
} = require("../utils/paymentLogger");
const { sanitizeString } = require("../utils/logger");

const CLOSURE_ERROR_DEFINITIONS = Object.freeze({
  LISTING_NOT_FOUND: {
    status: 404,
    key: "closure.listingNotFound",
    message: "Listing not found",
  },
  NOT_OWNER: {
    status: 403,
    key: "closure.notAllowed",
    message: "You are not authorized to close this listing",
  },
  LISTING_NOT_ACTIVE: {
    status: 409,
    key: "closure.notActive",
    message: "This listing is not active and cannot be closed",
  },
  LISTING_ALREADY_CLOSED: {
    status: 409,
    key: "closure.alreadyClosed",
    message: "This listing has already been closed",
  },
  CLOSURE_PAYMENT_PENDING: {
    status: 409,
    key: "closure.paymentPending",
    message: "A paid closure request is already pending for this listing",
  },
  COMMISSION_NOT_CONFIGURED: {
    status: 409,
    key: "closure.commissionNotConfigured",
    message: "Commission has not been configured yet",
  },
  PAYMENT_NOT_CONFIGURED: {
    status: 503,
    key: "closure.paymentUnavailable",
    message: "Payment service is currently unavailable",
  },
  PAYMENT_INIT_FAILED: {
    status: 502,
    key: "closure.paymentInitFailed",
    message: "Unable to create the payment link. Please try again",
  },
  CLOSURE_NOT_FOUND: {
    status: 404,
    key: "closure.notFound",
    message: "No closure record found for this listing",
  },
  PAYMENT_NOT_FOUND: {
    status: 404,
    key: "closure.paymentNotFound",
    message: "Payment record not found",
  },
  PAYMENT_STATE_CONFLICT: {
    status: 409,
    key: "closure.paymentStateConflict",
    message: "The closure record is not awaiting payment",
  },
  PAYMENT_AMOUNT_MISMATCH: {
    status: 400,
    key: "closure.paymentAmountMismatch",
    message: "Payment amount does not match the required commission",
  },
  PAYMENT_CURRENCY_MISMATCH: {
    status: 400,
    key: "closure.paymentCurrencyMismatch",
    message: "Payment currency does not match SAR",
  },
  PAYMENT_REFERENCE_MISMATCH: {
    status: 400,
    key: "closure.paymentReferenceMismatch",
    message: "Payment reference does not match this closure",
  },
  INVALID_PAYMENT_STATUS: {
    status: 400,
    key: "closure.invalidPaymentStatus",
    message: "Invalid payment status",
  },
  SALE_PRICE_REQUIRED: {
    status: 400,
    key: "closure.salePriceRequired",
    message: "Please enter the actual selling price",
  },
  SALE_PRICE_INVALID: {
    status: 400,
    key: "closure.salePriceInvalid",
    message:
      "Enter a positive selling price in SAR with at most two decimal places",
  },
  SALE_PRICE_MISMATCH: {
    status: 409,
    key: "closure.salePriceMismatch",
    message:
      "The selling price does not match the already declared sale price for this listing",
  },
  SALE_CONFIRMATION_REQUIRED: {
    status: 400,
    key: "closure.saleConfirmationRequired",
    message:
      "Please confirm the actual sale price and the 1% post-sale commission before continuing to payment",
  },
  AMANAH_ACKNOWLEDGEMENT_REQUIRED: {
    status: 409,
    key: "closure.amanahRequired",
    message:
      "The Amanah post-sale terms must be acknowledged before closing this listing as sold",
  },
  NOT_PREPAID_LISTING: {
    status: 409,
    key: "closure.notPrepaid",
    message: "This listing does not use the prepaid pricing option",
  },
  PREPAID_ALREADY_ACTIVATED: {
    status: 409,
    key: "closure.prepaidAlreadyActivated",
    message: "This prepaid listing is already activated and paid",
  },
  PRODUCT_PRICE_BELOW_MINIMUM: {
    status: 400,
    key: "validation.priceMinimum",
    message: "The minimum product price is 10 SAR.",
  },
});

class ClosureError extends Error {
  constructor(code, options = {}) {
    const definition = CLOSURE_ERROR_DEFINITIONS[code] || {
      status: 400,
      key: "closure.genericError",
      message: "Unable to complete the advertisement closure",
    };
    super(options.message || definition.message);
    this.name = "ClosureError";
    this.code = code;
    this.status = options.status || definition.status;
    this.key = options.key || definition.key;
    if (options.cause) this.cause = options.cause;
  }
}

const resolveDeps = (overrides = {}) => ({
  Listing: overrides.Listing || Listing,
  ListingClosure: overrides.ListingClosure || ListingClosure,
  Payment: overrides.Payment || Payment,
  CommissionSetting: overrides.CommissionSetting || CommissionSetting,
  env: overrides.env || process.env,
  myFatoorah: overrides.myFatoorah || null,
  logger: overrides.logger || defaultPaymentLogger,
  correlationId: overrides.correlationId || null,
  now: overrides.now || (() => new Date()),
  generateReference:
    overrides.generateReference ||
    (() =>
      `PAY-${Date.now().toString(36).toUpperCase()}-${crypto
        .randomBytes(6)
        .toString("hex")
        .toUpperCase()}`),
});

const resolvePaymentLogger = (deps) => {
  if (deps.logger && deps.logger.isPaymentLogger === true) {
    return deps.logger;
  }
  return createPaymentLogger({ logger: deps.logger });
};

const createOperationLog = (deps, fields = {}) => {
  const logger = resolvePaymentLogger(deps);
  const correlationId = fields.correlationId || deps.correlationId || generateCorrelationId();
  return logger.child({ ...fields, correlationId });
};

const logProviderError = (log, error, context = {}) => {
  const details = describePaymentError(error);
  log.error("payment.provider.error", {
    stage: "provider_request",
    success: false,
    errorCode: details.errorCode,
    providerErrorCode: details.providerErrorCode,
    errorMessage: details.errorMessage,
    httpStatus: details.failureHttpStatus,
    stack: error && error.stack ? error.stack : undefined,
    ...context,
  });
  return details;
};

const isDuplicateKeyError = (error) =>
  Boolean(
    error &&
      (error.code === 11000 ||
        error.code === 11001 ||
        error.name === "MongoServerError" && /E11000/.test(error.message || "")),
  );

const mapExistingClosureError = (existing) => {
  if (!existing) return new ClosureError("CLOSURE_PAYMENT_PENDING");
  if (existing.closureType === "no_sale" || existing.status === "closed") {
    return new ClosureError("LISTING_ALREADY_CLOSED");
  }
  return new ClosureError("CLOSURE_PAYMENT_PENDING");
};

const safeErrorMessage = (error, fallback) => {
  const text =
    error && typeof error.message === "string" && error.message.trim()
      ? error.message.trim()
      : fallback;
  return String(sanitizeString(text) || fallback).slice(0, 500);
};

const safeFailureCode = (error) =>
  String(sanitizeString(error?.code || "PAYMENT_INIT_FAILED") || "PAYMENT_INIT_FAILED").slice(
    0,
    50,
  );

const serializeClosure = (doc) => {
  if (!doc) return null;
  const raw = typeof doc.toObject === "function" ? doc.toObject() : doc;
  return {
    id: String(raw._id ?? raw.id),
    listing: raw.listing ? String(raw.listing) : null,
    user: raw.user ? String(raw.user) : null,
    closureType: raw.closureType || null,
    status: raw.status || null,
    pricingModel: raw.pricingModel || null,
    actualSalePriceMinor:
      raw.actualSalePriceMinor === undefined ? null : raw.actualSalePriceMinor,
    commissionRatePercent:
      raw.commissionRatePercent === undefined
        ? null
        : raw.commissionRatePercent,
    minimumCommissionApplied:
      typeof raw.minimumCommissionApplied === "boolean"
        ? raw.minimumCommissionApplied
        : null,
    commissionSetting: raw.commissionSetting
      ? String(raw.commissionSetting)
      : null,
    commissionAmountMinor:
      raw.commissionAmountMinor === undefined ? null : raw.commissionAmountMinor,
    commissionCurrency: raw.commissionCurrency || null,
    commissionVersion:
      raw.commissionVersion === undefined ? null : raw.commissionVersion,
    lastPayment: raw.lastPayment ? String(raw.lastPayment) : null,
    lastAttemptAt: raw.lastAttemptAt || null,
    closedAt: raw.closedAt || null,
    createdAt: raw.createdAt || null,
    updatedAt: raw.updatedAt || null,
  };
};

const serializePayment = (doc) => {
  if (!doc) return null;
  const raw = typeof doc.toObject === "function" ? doc.toObject() : doc;
  return {
    id: String(raw._id ?? raw.id),
    listing: raw.listing ? String(raw.listing) : null,
    user: raw.user ? String(raw.user) : null,
    closure: raw.closure ? String(raw.closure) : null,
    paymentPurpose: raw.paymentPurpose || null,
    pricingModel: raw.pricingModel || null,
    internalReference: raw.internalReference || null,
    provider: raw.provider || "myfatoorah",
    environment: raw.environment || null,
    amountMinor: raw.amountMinor ?? null,
    baseAmountMinor:
      raw.baseAmountMinor === undefined ? null : raw.baseAmountMinor,
    vatRatePercent:
      raw.vatRatePercent === undefined ? null : raw.vatRatePercent,
    vatAmountMinor:
      raw.vatAmountMinor === undefined ? null : raw.vatAmountMinor,
    salePriceMinor:
      raw.salePriceMinor === undefined ? null : raw.salePriceMinor,
    commissionRatePercent:
      raw.commissionRatePercent === undefined
        ? null
        : raw.commissionRatePercent,
    commissionAmountMinor:
      raw.commissionAmountMinor === undefined
        ? null
        : raw.commissionAmountMinor,
    minimumCommissionApplied:
      typeof raw.minimumCommissionApplied === "boolean"
        ? raw.minimumCommissionApplied
        : null,
    currency: raw.currency || "SAR",
    status: raw.status || null,
    invoiceId: raw.invoiceId || null,
    invoiceUrl: raw.invoiceUrl || null,
    paymentId: raw.paymentId || null,
    method: raw.method || "",
    transactionReference: raw.transactionReference || "",
    trackId: raw.trackId || "",
    failureCode: raw.failureCode || "",
    failureReason: raw.failureReason || "",
    failureHttpStatus:
      raw.failureHttpStatus === undefined ? null : raw.failureHttpStatus,
    correlationId: raw.correlationId || null,
    lastFailureAt: raw.lastFailureAt || null,
    lastVerifiedAt: raw.lastVerifiedAt || null,
    webhookReceivedAt: raw.webhookReceivedAt || null,
    webhookEventReference: raw.webhookEventReference || "",
    paidAt: raw.paidAt || null,
    failedAt: raw.failedAt || null,
    canceledAt: raw.canceledAt || null,
    createdAt: raw.createdAt || null,
    updatedAt: raw.updatedAt || null,
  };
};

const loadOwnedActiveListing = async (deps, listingId, userId) => {
  const listing = await deps.Listing.findById(listingId);
  if (!listing) throw new ClosureError("LISTING_NOT_FOUND");
  if (String(listing.userId) !== String(userId)) {
    throw new ClosureError("NOT_OWNER");
  }
  if (listing.status === "closed") {
    throw new ClosureError("LISTING_ALREADY_CLOSED");
  }
  if (listing.status !== "approved") {
    throw new ClosureError("LISTING_NOT_ACTIVE");
  }
  return listing;
};

const resolvePaymentProvider = (deps, log) => {
  if (deps.myFatoorah) return deps.myFatoorah;
  try {
    return createMyFatoorahService({ env: deps.env, logger: log });
  } catch (error) {
    if (log) {
      log.error("payment.provider.configuration_failed", {
        stage: "provider_configuration",
        success: false,
        errorCode: error && error.code ? error.code : "PAYMENT_PROVIDER_ERROR",
        errorMessage: error && error.message ? error.message : "Provider unavailable",
      });
    }
    if (error && error.code === "MYFATOORAH_NOT_CONFIGURED") {
      throw new ClosureError("PAYMENT_NOT_CONFIGURED", { cause: error });
    }
    throw error;
  }
};

/**
 * Atomically close a listing once without any payment or commission.
 * Used for NO branch on all pricing models and for PREPAID sold closures where
 * the listing fee was already paid and no closing commission applies.
 * Uses the unique ListingClosure.listing index to serialize concurrent close
 * attempts, then conditionally transitions the listing from approved -> closed.
 */
const closeListingWithoutPayment = async (
  { listingId, userId, closureType = "no_sale" },
  options = {},
) => {
  const deps = resolveDeps(options);
  const listing = await loadOwnedActiveListing(deps, listingId, userId);
  if (closureType === "sold" && listing.pricingModel !== "PREPAID") {
    throw new ClosureError("PAYMENT_STATE_CONFLICT");
  }
  const now = deps.now();

  let closure;
  try {
    closure = await deps.ListingClosure.create({
      listing: listing._id,
      user: listing.userId,
      closureType,
      status: "closed",
      closedAt: now,
      ...(listing.pricingModel ? { pricingModel: listing.pricingModel } : {}),
    });
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    const existing = await deps.ListingClosure.findOne({ listing: listing._id });
    if (existing && existing.closureType === "no_sale") {
      throw new ClosureError("LISTING_ALREADY_CLOSED");
    }
    throw mapExistingClosureError(existing);
  }

  let updatedListing;
  try {
    updatedListing = await deps.Listing.findOneAndUpdate(
      {
        _id: listing._id,
        userId: listing.userId,
        status: "approved",
      },
      { $set: { status: "closed" } },
      { new: true },
    );
  } catch (error) {
    await deps.ListingClosure.deleteOne({ _id: closure._id }).catch(() => {});
    throw error;
  }

  if (!updatedListing) {
    await deps.ListingClosure.deleteOne({ _id: closure._id }).catch(() => {});
    const fresh = await deps.Listing.findById(listing._id);
    if (!fresh) throw new ClosureError("LISTING_NOT_FOUND");
    if (String(fresh.userId) !== String(userId)) {
      throw new ClosureError("NOT_OWNER");
    }
    if (fresh.status === "closed") {
      throw new ClosureError("LISTING_ALREADY_CLOSED");
    }
    throw new ClosureError("LISTING_NOT_ACTIVE");
  }

  return { closure, listing: updatedListing, paymentRequired: false };
};

/**
 * NO branch: close without payment/commission.
 */
const closeWithoutPayment = async ({ listingId, userId }, options = {}) =>
  closeListingWithoutPayment(
    { listingId, userId, closureType: "no_sale" },
    options,
  );

/**
 * POST_SALE_COMMISSION (Amanah): snapshot the seller-declared actual selling
 * price, compute the 1% commission server-side in integer halalas, create the
 * closure and a MyFatoorah payment linked to it. The listing remains approved
 * until the payment is verified by the backend.
 */
const initiatePostSaleCommissionClosure = async (
  {
    listingId,
    userId,
    language,
    payer = {},
    salePrice,
    saleConfirmed = false,
  },
  options = {},
) => {
  const deps = resolveDeps(options);
  const startedAt = Date.now();
  const log = createOperationLog(deps, {
    correlationId: options.correlationId,
    listingId: String(listingId || ""),
    userId: String(userId || ""),
    paymentPurpose: "SALE_COMMISSION",
    pricingModel: "POST_SALE_COMMISSION",
  });
  log.info("payment.request.received", {
    stage: "request",
    requestedPaymentType: "SALE_COMMISSION",
    salePriceProvided:
      salePrice !== undefined && salePrice !== null && String(salePrice).trim() !== "",
    saleConfirmed: saleConfirmed === true,
    language: language || null,
  });
  try {
    log.info("payment.request.validation.started", {
      stage: "validation",
    });
    log.info("payment.request.listing_check.started", {
      stage: "validation",
      check: "listing_owner_active",
    });
    const listing = await loadOwnedActiveListing(deps, listingId, userId);
    log.info("payment.request.listing_check.completed", {
      stage: "validation",
      success: true,
      listingStatus: listing.status || null,
      listingPricingModel: listing.pricingModel || null,
    });
    if (listing.pricingModel !== "POST_SALE_COMMISSION") {
      throw new ClosureError("PAYMENT_STATE_CONFLICT");
    }
    if (!listing.amanahAcknowledged) {
      throw new ClosureError("AMANAH_ACKNOWLEDGEMENT_REQUIRED");
    }

    const hasSalePriceInput =
      salePrice !== undefined &&
      salePrice !== null &&
      String(salePrice).trim() !== "";
    const calculated = hasSalePriceInput
      ? calculatePostSaleCommission(salePrice)
      : null;
    if (calculated) {
      log.info("payment.pricing.calculated", {
        stage: "validation",
        amountMinor: calculated.commissionAmountMinor,
        salePriceMinor: calculated.salePriceMinor,
        currency: PRICING_CURRENCY,
        commissionRatePercent: 1,
        calculation: "post_sale_commission",
      });
    }

    log.info("payment.closure.lookup.started", {
      stage: "preparation",
    });
    let closure = await deps.ListingClosure.findOne({ listing: listing._id });
    let closureWasCreated = false;
    let previousClosureStatus = null;
    let salePriceMinor;
    let commissionAmountMinor;
    let minimumCommissionApplied;

    if (closure) {
      log.info("payment.closure.lookup.completed", {
        stage: "preparation",
        found: true,
        closureStatus: closure.status || null,
        closureType: closure.closureType || null,
      });
      if (
        closure.pricingModel &&
        closure.pricingModel !== "POST_SALE_COMMISSION"
      ) {
        throw new ClosureError("LISTING_ALREADY_CLOSED");
      }
      if (closure.closureType === "no_sale" || closure.status === "closed") {
        throw new ClosureError("LISTING_ALREADY_CLOSED");
      }
      if (closure.status === "awaiting_payment") {
        throw new ClosureError("CLOSURE_PAYMENT_PENDING");
      }
      if (!["payment_failed", "payment_canceled"].includes(closure.status)) {
        throw new ClosureError("CLOSURE_PAYMENT_PENDING");
      }
      const snapshotSalePrice = Number(closure.actualSalePriceMinor);
      if (
        !Number.isSafeInteger(snapshotSalePrice) ||
        snapshotSalePrice <= 0
      ) {
        throw new ClosureError("PAYMENT_STATE_CONFLICT");
      }
      // Recompute the retry snapshot from the immutable sale price so legacy
      // failed/canceled closures below the 1 SAR minimum are corrected before
      // creating another MyFatoorah invoice.
      const expectedCommission =
        calculatePostSaleCommissionFromMinor(snapshotSalePrice);
      if (!expectedCommission) {
        throw new ClosureError("PAYMENT_STATE_CONFLICT");
      }
      if (hasSalePriceInput) {
        if (!calculated) throw new ClosureError("SALE_PRICE_INVALID");
        if (calculated.salePriceMinor !== snapshotSalePrice) {
          throw new ClosureError("SALE_PRICE_MISMATCH");
        }
      }
      salePriceMinor = snapshotSalePrice;
      commissionAmountMinor = expectedCommission.commissionAmountMinor;
      minimumCommissionApplied =
        expectedCommission.minimumCommissionApplied;
      previousClosureStatus = closure.status;
      log.info("payment.closure.retry_eligible", {
        stage: "preparation",
        previousClosureStatus,
        retry: true,
      });
    } else {
      log.info("payment.closure.lookup.completed", {
        stage: "preparation",
        found: false,
      });
      if (!hasSalePriceInput) {
        throw new ClosureError("SALE_PRICE_REQUIRED");
      }
      if (!calculated) {
        throw new ClosureError("SALE_PRICE_INVALID");
      }
      salePriceMinor = calculated.salePriceMinor;
      commissionAmountMinor = calculated.commissionAmountMinor;
      minimumCommissionApplied = calculated.minimumCommissionApplied;
    }

    if (saleConfirmed !== true) {
      throw new ClosureError("SALE_CONFIRMATION_REQUIRED");
    }

    // Resolve (or fail) the payment provider before mutating closure state.
    const provider = resolvePaymentProvider(deps, log);
    const providerEnvironment =
      provider.config && provider.config.environment === "production"
        ? "production"
        : "sandbox";
    log.info("payment.request.validation.completed", {
      stage: "validation",
      success: true,
      environment: providerEnvironment,
    });
    const now = deps.now();

    if (closure) {
      const claimed = await deps.ListingClosure.findOneAndUpdate(
        {
          _id: closure._id,
          listing: listing._id,
          status: { $in: ["payment_failed", "payment_canceled"] },
        },
        {
          $set: {
            status: "awaiting_payment",
            lastAttemptAt: now,
            commissionAmountMinor,
            minimumCommissionApplied,
          },
        },
        { new: true },
      );
      if (!claimed) {
        const latest = await deps.ListingClosure.findOne({
          listing: listing._id,
        });
        throw mapExistingClosureError(latest);
      }
      closure = claimed;
    } else {
      try {
        closure = await deps.ListingClosure.create({
          listing: listing._id,
          user: listing.userId,
          closureType: "sold",
          status: "awaiting_payment",
          pricingModel: "POST_SALE_COMMISSION",
          actualSalePriceMinor: salePriceMinor,
          commissionRatePercent: 1,
          minimumCommissionApplied,
          commissionSetting: null,
          commissionAmountMinor,
          commissionCurrency: PRICING_CURRENCY,
          commissionVersion: null,
          lastAttemptAt: now,
          closedAt: null,
        });
        closureWasCreated = true;
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
        const existing = await deps.ListingClosure.findOne({
          listing: listing._id,
        });
        throw mapExistingClosureError(existing);
      }
    }

    const snapshotSalePrice = Number(closure.actualSalePriceMinor);
    const snapshotCommission = Number(closure.commissionAmountMinor);
    const snapshotCurrency = closure.commissionCurrency || PRICING_CURRENCY;
    const internalReference = deps.generateReference();
    const attemptLog = log.child({
      closureId: closure._id ? String(closure._id) : null,
      internalReference,
      environment: providerEnvironment,
      amountMinor: snapshotCommission,
      currency: snapshotCurrency,
    });
    attemptLog.info("payment.reference.generated", {
      stage: "preparation",
      internalReference,
    });

    let payment;
    try {
      payment = await deps.Payment.create({
        user: listing.userId,
        listing: listing._id,
        closure: closure._id,
        paymentPurpose: "SALE_COMMISSION",
        pricingModel: "POST_SALE_COMMISSION",
        activeAttempt: true,
        internalReference,
        provider: "myfatoorah",
        environment: providerEnvironment,
        amountMinor: snapshotCommission,
        currency: snapshotCurrency,
        status: "initiated",
        correlationId: log.correlationId,
        salePriceMinor: snapshotSalePrice,
        commissionRatePercent: 1,
        commissionAmountMinor: snapshotCommission,
        minimumCommissionApplied,
      });
      attemptLog.info("payment.record.saved", {
        stage: "preparation",
        paymentId: payment._id ? String(payment._id) : null,
        statusBefore: null,
        statusAfter: payment.status || "initiated",
        success: true,
      });
      attemptLog.info("payment.attempt.created", {
        stage: "preparation",
        paymentId: payment._id ? String(payment._id) : null,
        attemptStatus: payment.status || "initiated",
        retry: Boolean(previousClosureStatus),
      });
    } catch (error) {
      if (closureWasCreated) {
        await deps.ListingClosure.deleteOne({
          _id: closure._id,
          status: "awaiting_payment",
        }).catch(() => {});
      } else if (previousClosureStatus) {
        await deps.ListingClosure.findOneAndUpdate(
          { _id: closure._id, status: "awaiting_payment" },
          { $set: { status: previousClosureStatus } },
          { new: true },
        ).catch(() => {});
      }
      throw error;
    }

    closure.lastPayment = payment._id;
    try {
      const withPayment = await deps.ListingClosure.findOneAndUpdate(
        { _id: closure._id },
        { $set: { lastPayment: payment._id } },
        { new: true },
      );
      if (withPayment) closure = withPayment;
    } catch {
      // Payment.closure remains the authoritative link even if this pointer fails.
    }

    const customerName =
      String(payer.name || "").trim() ||
      String(listing.title || "").trim() ||
      "DealOnIt User";

    try {
      const invoice = await provider.createPayment({
        amountMinor: snapshotCommission,
        customerName,
        customerEmail: payer.email || undefined,
        customerReference: internalReference,
        language,
        userDefinedField: internalReference,
      });
      const verifiedAt = deps.now();
      const updatedPayment = await deps.Payment.findOneAndUpdate(
        { _id: payment._id, status: "initiated" },
        {
          $set: {
            status: "pending",
            invoiceId: invoice.invoiceId,
            invoiceUrl: invoice.invoiceUrl,
            lastVerifiedAt: verifiedAt,
          },
        },
        { new: true },
      );
      const finalPayment =
        updatedPayment || (await deps.Payment.findById(payment._id)) || payment;
      attemptLog.info("payment.status.transition", {
        stage: "state_transition",
        paymentId: payment._id ? String(payment._id) : null,
        previousStatus: "initiated",
        newStatus: finalPayment.status || "pending",
        reason: "payment_link_created",
        source: "api_response",
      });
      attemptLog.info("payment.initiation.succeeded", {
        stage: "final_outcome",
        paymentId: payment._id ? String(payment._id) : null,
        finalStatus: finalPayment.status || "pending",
        success: true,
        durationMs: Date.now() - startedAt,
      });
      closure.lastPayment = finalPayment._id;
      return {
        closure,
        payment: finalPayment,
        listing,
        invoiceUrl: invoice.invoiceUrl,
        paymentRequired: true,
      };
    } catch (error) {
      const failedAt = deps.now();
      const failureCode = safeFailureCode(error);
      const failureReason = safeErrorMessage(error, "Payment initiation failed");
      const failureHttpStatus = toFailureHttpStatus(error?.status);
      const errorDetails = logProviderError(attemptLog, error, {
        paymentId: payment._id ? String(payment._id) : null,
      });
      await deps.Payment.findOneAndUpdate(
        { _id: payment._id, status: { $in: ["initiated", "pending"] } },
        {
          $set: {
            status: "failed",
            activeAttempt: false,
            failedAt,
            lastVerifiedAt: failedAt,
            failureCode,
            failureReason,
            failureHttpStatus,
            lastFailureAt: failedAt,
          },
        },
        { new: true },
      ).catch(() => {});
      attemptLog.error("payment.status.transition", {
        stage: "state_transition",
        paymentId: payment._id ? String(payment._id) : null,
        previousStatus: "initiated",
        newStatus: "failed",
        reason: failureReason,
        source: "api_response",
        success: false,
        errorCode: errorDetails.errorCode,
        httpStatus: failureHttpStatus,
      });
      const failedClosure = await deps.ListingClosure.findOneAndUpdate(
        { _id: closure._id, status: "awaiting_payment" },
        { $set: { status: "payment_failed" } },
        { new: true },
      ).catch(() => null);
      if (failedClosure) closure = failedClosure;
      else closure.status = "payment_failed";
      const closureError = new ClosureError("PAYMENT_INIT_FAILED", {
        cause: error,
      });
      attemptLog.error("payment.initiation.failed", {
        stage: "final_outcome",
        paymentId: payment._id ? String(payment._id) : null,
        finalStatus: "failed",
        success: false,
        durationMs: Date.now() - startedAt,
        errorCode: errorDetails.errorCode,
        publicErrorCode: closureError.code,
        errorMessage: errorDetails.errorMessage,
        httpStatus: failureHttpStatus,
        stack: error && error.stack ? error.stack : undefined,
      });
      throw closureError;
    }
  } catch (error) {
    // Validation / preparation failures (provider failures already logged
    // their final outcome above to avoid duplicate entries).
    if (!(error instanceof ClosureError && error.code === "PAYMENT_INIT_FAILED")) {
      const details = describePaymentError(error);
      log.error("payment.request.validation.failed", {
        stage: "validation",
        success: false,
        errorCode: error && error.code ? error.code : details.errorCode,
        errorMessage: error && error.message ? error.message : details.errorMessage,
        httpStatus: details.failureHttpStatus,
        stack: error && error.stack ? error.stack : undefined,
      });
      log.error("payment.initiation.failed", {
        stage: "final_outcome",
        finalStatus: "failed",
        success: false,
        durationMs: Date.now() - startedAt,
        errorCode: error && error.code ? error.code : details.errorCode,
        errorMessage: error && error.message ? error.message : details.errorMessage,
        httpStatus: details.failureHttpStatus,
        stack: error && error.stack ? error.stack : undefined,
      });
    }
    throw error;
  }
};

const resolvePrepaidSnapshot = (listing) => {
  const stored = listing.prepaidPricing;
  if (
    stored &&
    Number.isSafeInteger(Number(stored.baseAmountMinor)) &&
    Number.isSafeInteger(Number(stored.vatRatePercent)) &&
    Number.isSafeInteger(Number(stored.vatAmountMinor)) &&
    Number.isSafeInteger(Number(stored.totalAmountMinor)) &&
    Number(stored.totalAmountMinor) > 0 &&
    stored.currency === PRICING_CURRENCY
  ) {
    return {
      baseAmountMinor: Number(stored.baseAmountMinor),
      vatRatePercent: Number(stored.vatRatePercent),
      vatAmountMinor: Number(stored.vatAmountMinor),
      totalAmountMinor: Number(stored.totalAmountMinor),
      currency: PRICING_CURRENCY,
    };
  }
  return buildPrepaidPricingSnapshot();
};

/**
 * PREPAID: create/reuse a MyFatoorah payment for an unpublished pending
 * listing. The listing is activated only by backend-verified payment status.
 * Pending attempts are reused; failed/canceled/expired attempts stay preserved
 * and a new attempt may be created on retry.
 */
const initiatePrepaidPayment = async (
  { listingId, userId, language, payer = {} },
  options = {},
) => {
  const deps = resolveDeps(options);
  const startedAt = Date.now();
  const log = createOperationLog(deps, {
    correlationId: options.correlationId,
    listingId: String(listingId || ""),
    userId: String(userId || ""),
    paymentPurpose: "LISTING_ACTIVATION",
    pricingModel: "PREPAID",
  });
  log.info("payment.request.received", {
    stage: "request",
    requestedPaymentType: "LISTING_ACTIVATION",
    language: language || null,
  });
  try {
    log.info("payment.request.validation.started", { stage: "validation" });
    log.info("payment.request.listing_check.started", {
      stage: "validation",
      check: "listing_owner_pending_prepaid",
    });
    const listing = await deps.Listing.findById(listingId);
    if (!listing) throw new ClosureError("LISTING_NOT_FOUND");
    if (String(listing.userId) !== String(userId)) {
      throw new ClosureError("NOT_OWNER");
    }
    if (listing.pricingModel !== "PREPAID") {
      throw new ClosureError("NOT_PREPAID_LISTING");
    }
    if (listing.status === "closed") {
      throw new ClosureError("LISTING_ALREADY_CLOSED");
    }
    if (listing.status === "approved" || listing.activatedAt) {
      throw new ClosureError("PREPAID_ALREADY_ACTIVATED");
    }
    if (listing.status !== "pending") {
      throw new ClosureError("LISTING_NOT_ACTIVE");
    }
    if (!isValidProductPrice(listing.price)) {
      throw new ClosureError("PRODUCT_PRICE_BELOW_MINIMUM");
    }
    log.info("payment.request.listing_check.completed", {
      stage: "validation",
      success: true,
      listingStatus: listing.status || null,
      listingPricingModel: listing.pricingModel || null,
    });

    const now = deps.now();
    const activeQuery = {
      listing: listing._id,
      paymentPurpose: "LISTING_ACTIVATION",
      activeAttempt: true,
    };
    log.info("payment.pending_attempt.lookup.started", {
      stage: "preparation",
    });
    const active = await deps.Payment.findOne(activeQuery).sort({
      createdAt: -1,
    });
    log.info("payment.pending_attempt.lookup.completed", {
      stage: "preparation",
      found: Boolean(active),
      existingPaymentStatus: active ? active.status || null : null,
      existingPaymentId: active && active._id ? String(active._id) : null,
    });
    if (active) {
      if (
        active.status === "pending" &&
        active.invoiceId &&
        active.invoiceUrl
      ) {
        log.info("payment.attempt.reused", {
          stage: "preparation",
          paymentId: String(active._id),
          internalReference: active.internalReference || null,
          reused: true,
          status: active.status,
        });
        log.info("payment.initiation.succeeded", {
          stage: "final_outcome",
          paymentId: String(active._id),
          internalReference: active.internalReference || null,
          finalStatus: active.status,
          reused: true,
          success: true,
          durationMs: Date.now() - startedAt,
        });
        return {
          listing,
          payment: active,
          closure: null,
          invoiceUrl: active.invoiceUrl,
          reused: true,
        };
      }
      if (active.status === "paid") {
        throw new ClosureError("PAYMENT_STATE_CONFLICT");
      }
      // Release a stale unsettled attempt so it can be retried safely. Failed
      // payment records are preserved for audit.
      log.warn("payment.attempt.stale_detected", {
        stage: "preparation",
        paymentId: String(active._id),
        previousStatus: active.status || null,
      });
      await deps.Payment.findOneAndUpdate(
        { _id: active._id, activeAttempt: true, status: { $ne: "paid" } },
        {
          $set: {
            status: "failed",
            activeAttempt: false,
            failedAt: now,
            lastVerifiedAt: now,
            failureCode: "STALE_ATTEMPT",
            failureReason: "Previous payment attempt did not finish",
            lastFailureAt: now,
          },
        },
        { new: true },
      );
      log.warn("payment.status.transition", {
        stage: "state_transition",
        paymentId: String(active._id),
        previousStatus: active.status || null,
        newStatus: "failed",
        reason: "Previous payment attempt did not finish",
        source: "internal_process",
      });
    }

    const provider = resolvePaymentProvider(deps, log);
    const providerEnvironment =
      provider.config && provider.config.environment === "production"
        ? "production"
        : "sandbox";
    const snapshot = resolvePrepaidSnapshot(listing);
    log.info("payment.pricing.calculated", {
      stage: "validation",
      amountMinor: snapshot.totalAmountMinor,
      baseAmountMinor: snapshot.baseAmountMinor,
      vatRatePercent: snapshot.vatRatePercent,
      vatAmountMinor: snapshot.vatAmountMinor,
      currency: snapshot.currency || PRICING_CURRENCY,
      calculation: "prepaid_plus_vat",
      environment: providerEnvironment,
    });
    log.info("payment.request.validation.completed", {
      stage: "validation",
      success: true,
      environment: providerEnvironment,
      listPricingValidated: true,
    });
    const internalReference = deps.generateReference();
    const attemptLog = log.child({
      internalReference,
      environment: providerEnvironment,
      amountMinor: snapshot.totalAmountMinor,
      currency: snapshot.currency || PRICING_CURRENCY,
    });
    attemptLog.info("payment.reference.generated", {
      stage: "preparation",
      internalReference,
    });

    let payment;
    try {
      payment = await deps.Payment.create({
        user: listing.userId,
        listing: listing._id,
        closure: null,
        paymentPurpose: "LISTING_ACTIVATION",
        pricingModel: "PREPAID",
        activeAttempt: true,
        internalReference,
        provider: "myfatoorah",
        environment: providerEnvironment,
        amountMinor: snapshot.totalAmountMinor,
        currency: snapshot.currency || PRICING_CURRENCY,
        status: "initiated",
        correlationId: log.correlationId,
        baseAmountMinor: snapshot.baseAmountMinor,
        vatRatePercent: snapshot.vatRatePercent,
        vatAmountMinor: snapshot.vatAmountMinor,
      });
      attemptLog.info("payment.record.saved", {
        stage: "preparation",
        paymentId: payment._id ? String(payment._id) : null,
        previousStatus: null,
        newStatus: payment.status || "initiated",
        success: true,
      });
      attemptLog.info("payment.attempt.created", {
        stage: "preparation",
        paymentId: payment._id ? String(payment._id) : null,
        attemptStatus: payment.status || "initiated",
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        const existing = await deps.Payment.findOne(activeQuery).sort({
          createdAt: -1,
        });
        if (existing && existing.invoiceId && existing.invoiceUrl) {
          log.info("payment.attempt.reused", {
            stage: "preparation",
            paymentId: String(existing._id),
            internalReference: existing.internalReference || null,
            reused: true,
            status: existing.status || null,
            reason: "duplicate_active_attempt",
          });
          log.info("payment.initiation.succeeded", {
            stage: "final_outcome",
            paymentId: String(existing._id),
            internalReference: existing.internalReference || null,
            finalStatus: existing.status || null,
            reused: true,
            success: true,
            durationMs: Date.now() - startedAt,
          });
          return {
            listing,
            payment: existing,
            closure: null,
            invoiceUrl: existing.invoiceUrl,
            reused: true,
          };
        }
        throw new ClosureError("PAYMENT_STATE_CONFLICT");
      }
      throw error;
    }

    const customerName =
      String(payer.name || "").trim() ||
      String(listing.title || "").trim() ||
      "DealOnIt User";

    try {
      const invoice = await provider.createPayment({
        amountMinor: snapshot.totalAmountMinor,
        customerName,
        customerEmail: payer.email || undefined,
        customerReference: internalReference,
        language,
        userDefinedField: internalReference,
      });
      const verifiedAt = deps.now();
      const updatedPayment = await deps.Payment.findOneAndUpdate(
        { _id: payment._id, status: "initiated" },
        {
          $set: {
            status: "pending",
            invoiceId: invoice.invoiceId,
            invoiceUrl: invoice.invoiceUrl,
            lastVerifiedAt: verifiedAt,
          },
        },
        { new: true },
      );
      const finalPayment =
        updatedPayment || (await deps.Payment.findById(payment._id)) || payment;
      attemptLog.info("payment.status.transition", {
        stage: "state_transition",
        paymentId: payment._id ? String(payment._id) : null,
        previousStatus: "initiated",
        newStatus: finalPayment.status || "pending",
        reason: "payment_link_created",
        source: "api_response",
      });
      attemptLog.info("payment.initiation.succeeded", {
        stage: "final_outcome",
        paymentId: payment._id ? String(payment._id) : null,
        finalStatus: finalPayment.status || "pending",
        success: true,
        durationMs: Date.now() - startedAt,
      });
      return {
        listing,
        payment: finalPayment,
        closure: null,
        invoiceUrl: invoice.invoiceUrl,
        reused: false,
      };
    } catch (error) {
      const failedAt = deps.now();
      const failureCode = safeFailureCode(error);
      const failureReason = safeErrorMessage(error, "Payment initiation failed");
      const failureHttpStatus = toFailureHttpStatus(error?.status);
      const errorDetails = logProviderError(attemptLog, error, {
        paymentId: payment._id ? String(payment._id) : null,
      });
      await deps.Payment.findOneAndUpdate(
        { _id: payment._id, status: { $in: ["initiated", "pending"] } },
        {
          $set: {
            status: "failed",
            activeAttempt: false,
            failedAt,
            lastVerifiedAt: failedAt,
            failureCode,
            failureReason,
            failureHttpStatus,
            lastFailureAt: failedAt,
          },
        },
        { new: true },
      ).catch(() => {});
      attemptLog.error("payment.status.transition", {
        stage: "state_transition",
        paymentId: payment._id ? String(payment._id) : null,
        previousStatus: "initiated",
        newStatus: "failed",
        reason: failureReason,
        source: "api_response",
        success: false,
        errorCode: errorDetails.errorCode,
        httpStatus: failureHttpStatus,
      });
      const closureError = new ClosureError("PAYMENT_INIT_FAILED", {
        cause: error,
      });
      attemptLog.error("payment.initiation.failed", {
        stage: "final_outcome",
        paymentId: payment._id ? String(payment._id) : null,
        finalStatus: "failed",
        success: false,
        durationMs: Date.now() - startedAt,
        errorCode: errorDetails.errorCode,
        publicErrorCode: closureError.code,
        errorMessage: errorDetails.errorMessage,
        httpStatus: failureHttpStatus,
        stack: error && error.stack ? error.stack : undefined,
      });
      throw closureError;
    }
  } catch (error) {
    if (!(error instanceof ClosureError && error.code === "PAYMENT_INIT_FAILED")) {
      const details = describePaymentError(error);
      log.error("payment.request.validation.failed", {
        stage: "validation",
        success: false,
        errorCode: error && error.code ? error.code : details.errorCode,
        errorMessage: error && error.message ? error.message : details.errorMessage,
        httpStatus: details.failureHttpStatus,
        stack: error && error.stack ? error.stack : undefined,
      });
      log.error("payment.initiation.failed", {
        stage: "final_outcome",
        finalStatus: "failed",
        success: false,
        durationMs: Date.now() - startedAt,
        errorCode: error && error.code ? error.code : details.errorCode,
        errorMessage: error && error.message ? error.message : details.errorMessage,
        httpStatus: details.failureHttpStatus,
        stack: error && error.stack ? error.stack : undefined,
      });
    }
    throw error;
  }
};

/**
 * YES branch: snapshot the active commission, atomically claim the single
 * closure record, record an initiated Payment, and create the MyFatoorah
 * hosted invoice link. The listing stays approved until a verified payment
 * succeeds (H04).
 */
const initiateSaleClosure = async (
  { listingId, userId, language, payer = {}, salePrice, saleConfirmed },
  options = {},
) => {
  const deps = resolveDeps(options);
  const startedAt = Date.now();
  const log = createOperationLog(deps, {
    correlationId: options.correlationId,
    listingId: String(listingId || ""),
    userId: String(userId || ""),
    paymentPurpose: "SALE_COMMISSION",
  });
  log.info("payment.request.received", {
    stage: "request",
    requestedPaymentType: "SALE_COMMISSION",
    salePriceProvided:
      salePrice !== undefined && salePrice !== null && String(salePrice).trim() !== "",
    saleConfirmed: saleConfirmed === true,
    language: language || null,
  });

  let delegated = false;
  try {
    log.info("payment.request.validation.started", { stage: "validation" });
    log.info("payment.request.listing_check.started", {
      stage: "validation",
      check: "listing_owner_active",
    });
    const listing = await loadOwnedActiveListing(deps, listingId, userId);
    log.info("payment.request.listing_check.completed", {
      stage: "validation",
      success: true,
      listingStatus: listing.status || null,
      listingPricingModel: listing.pricingModel || null,
    });

    if (listing.pricingModel === "PREPAID") {
      log.info("payment.closure.no_payment_required", {
        stage: "closure",
        pricingModel: "PREPAID",
        reason: "prepaid_listing_already_paid",
      });
      const closed = await closeListingWithoutPayment(
        { listingId, userId, closureType: "sold" },
        options,
      );
      log.info("payment.initiation.succeeded", {
        stage: "final_outcome",
        finalStatus: "closed",
        success: true,
        paymentRequired: false,
        durationMs: Date.now() - startedAt,
      });
      return { ...closed, payment: null, paymentRequired: false };
    }
    if (listing.pricingModel === "POST_SALE_COMMISSION") {
      delegated = true;
      return await initiatePostSaleCommissionClosure(
        { listingId, userId, language, payer, salePrice, saleConfirmed },
        { ...options, correlationId: log.correlationId },
      );
    }

    log.info("payment.request.pricing_validation.started", {
      stage: "validation",
      pricingModel: listing.pricingModel || "LEGACY_COMMISSION",
    });
    const commission = await deps.CommissionSetting.findOne({
      isActive: true,
    }).sort({ version: -1 });
    if (!commission) {
      throw new ClosureError("COMMISSION_NOT_CONFIGURED");
    }
    const commissionAmountMinor = Number(commission.amountMinor);
    const commissionCurrency = commission.currency || "SAR";
    if (
      !Number.isSafeInteger(commissionAmountMinor) ||
      commissionAmountMinor <= 0 ||
      commissionCurrency !== "SAR"
    ) {
      throw new ClosureError("COMMISSION_NOT_CONFIGURED");
    }
    log.info("payment.pricing.calculated", {
      stage: "validation",
      amountMinor: commissionAmountMinor,
      currency: commissionCurrency,
      commissionVersion: commission.version ?? null,
      calculation: "commission_snapshot",
    });

    // Resolve (or fail) the payment provider before mutating closure state.
    const provider = resolvePaymentProvider(deps, log);
    const providerEnvironment =
      provider.config && provider.config.environment === "production"
        ? "production"
        : "sandbox";
    log.info("payment.request.validation.completed", {
      stage: "validation",
      success: true,
      environment: providerEnvironment,
      pricingModel: listing.pricingModel || "LEGACY_COMMISSION",
    });

    const now = deps.now();
    log.info("payment.closure.lookup.started", { stage: "preparation" });
    let closure = await deps.ListingClosure.findOne({ listing: listing._id });
    let closureWasCreated = false;
    let previousClosureStatus = null;

    if (closure) {
      log.info("payment.closure.lookup.completed", {
        stage: "preparation",
        found: true,
        closureStatus: closure.status || null,
        closureType: closure.closureType || null,
      });
      if (closure.closureType === "no_sale" || closure.status === "closed") {
        throw new ClosureError("LISTING_ALREADY_CLOSED");
      }
      if (closure.status === "awaiting_payment") {
        throw new ClosureError("CLOSURE_PAYMENT_PENDING");
      }
      if (!["payment_failed", "payment_canceled"].includes(closure.status)) {
        throw new ClosureError("CLOSURE_PAYMENT_PENDING");
      }
      previousClosureStatus = closure.status;
      log.info("payment.closure.retry_eligible", {
        stage: "preparation",
        previousClosureStatus,
        retry: true,
      });
      const claimed = await deps.ListingClosure.findOneAndUpdate(
        {
          _id: closure._id,
          listing: listing._id,
          status: { $in: ["payment_failed", "payment_canceled"] },
        },
        { $set: { status: "awaiting_payment", lastAttemptAt: now } },
        { new: true },
      );
      if (!claimed) {
        const latest = await deps.ListingClosure.findOne({
          listing: listing._id,
        });
        throw mapExistingClosureError(latest);
      }
      closure = claimed;
    } else {
      log.info("payment.closure.lookup.completed", {
        stage: "preparation",
        found: false,
      });
      try {
        closure = await deps.ListingClosure.create({
          listing: listing._id,
          user: listing.userId,
          closureType: "sold",
          status: "awaiting_payment",
          commissionSetting: commission._id,
          commissionAmountMinor,
          commissionCurrency,
          commissionVersion: commission.version,
          lastAttemptAt: now,
          closedAt: null,
        });
        closureWasCreated = true;
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
        const existing = await deps.ListingClosure.findOne({
          listing: listing._id,
        });
        throw mapExistingClosureError(existing);
      }
    }

    // The snapshot stored on the closure is authoritative for all attempts.
    const snapshotAmountMinor = closure.commissionAmountMinor;
    const snapshotCurrency = closure.commissionCurrency || "SAR";
    const internalReference = deps.generateReference();
    const attemptLog = log.child({
      closureId: closure._id ? String(closure._id) : null,
      internalReference,
      environment: providerEnvironment,
      amountMinor: snapshotAmountMinor,
      currency: snapshotCurrency,
    });
    attemptLog.info("payment.reference.generated", {
      stage: "preparation",
      internalReference,
    });

    let payment;
    try {
      payment = await deps.Payment.create({
        user: listing.userId,
        listing: listing._id,
        closure: closure._id,
        internalReference,
        provider: "myfatoorah",
        environment: providerEnvironment,
        amountMinor: snapshotAmountMinor,
        currency: snapshotCurrency,
        status: "initiated",
        correlationId: log.correlationId,
      });
      attemptLog.info("payment.record.saved", {
        stage: "preparation",
        paymentId: payment._id ? String(payment._id) : null,
        previousStatus: null,
        newStatus: payment.status || "initiated",
        success: true,
      });
      attemptLog.info("payment.attempt.created", {
        stage: "preparation",
        paymentId: payment._id ? String(payment._id) : null,
        attemptStatus: payment.status || "initiated",
        retry: Boolean(previousClosureStatus),
      });
    } catch (error) {
      if (closureWasCreated) {
        await deps.ListingClosure.deleteOne({
          _id: closure._id,
          status: "awaiting_payment",
        }).catch(() => {});
      } else if (previousClosureStatus) {
        await deps.ListingClosure.findOneAndUpdate(
          { _id: closure._id, status: "awaiting_payment" },
          { $set: { status: previousClosureStatus } },
          { new: true },
        ).catch(() => {});
      }
      throw error;
    }

    closure.lastPayment = payment._id;
    try {
      const withPayment = await deps.ListingClosure.findOneAndUpdate(
        { _id: closure._id },
        { $set: { lastPayment: payment._id } },
        { new: true },
      );
      if (withPayment) closure = withPayment;
    } catch {
      // Payment.closure remains the authoritative link even if this pointer fails.
    }

    const customerName =
      String(payer.name || "").trim() || String(listing.title || "").trim() || "DealOnIt User";

    try {
      const invoice = await provider.createPayment({
        amountMinor: snapshotAmountMinor,
        customerName,
        customerEmail: payer.email || undefined,
        customerReference: internalReference,
        language,
        userDefinedField: internalReference,
      });
      const verifiedAt = deps.now();
      const updatedPayment = await deps.Payment.findOneAndUpdate(
        { _id: payment._id, status: "initiated" },
        {
          $set: {
            status: "pending",
            invoiceId: invoice.invoiceId,
            invoiceUrl: invoice.invoiceUrl,
            lastVerifiedAt: verifiedAt,
          },
        },
        { new: true },
      );
      const finalPayment =
        updatedPayment || (await deps.Payment.findById(payment._id)) || payment;
      attemptLog.info("payment.status.transition", {
        stage: "state_transition",
        paymentId: payment._id ? String(payment._id) : null,
        previousStatus: "initiated",
        newStatus: finalPayment.status || "pending",
        reason: "payment_link_created",
        source: "api_response",
      });
      attemptLog.info("payment.initiation.succeeded", {
        stage: "final_outcome",
        paymentId: payment._id ? String(payment._id) : null,
        finalStatus: finalPayment.status || "pending",
        success: true,
        durationMs: Date.now() - startedAt,
      });
      closure.lastPayment = finalPayment._id;
      return {
        closure,
        payment: finalPayment,
        listing,
        invoiceUrl: invoice.invoiceUrl,
      };
    } catch (error) {
      const failedAt = deps.now();
      const failureCode = safeFailureCode(error);
      const failureReason = safeErrorMessage(error, "Payment initiation failed");
      const failureHttpStatus = toFailureHttpStatus(error?.status);
      const errorDetails = logProviderError(attemptLog, error, {
        paymentId: payment._id ? String(payment._id) : null,
      });
      await deps.Payment.findOneAndUpdate(
        { _id: payment._id, status: { $in: ["initiated", "pending"] } },
        {
          $set: {
            status: "failed",
            failedAt,
            lastVerifiedAt: failedAt,
            failureCode,
            failureReason,
            failureHttpStatus,
            lastFailureAt: failedAt,
          },
        },
        { new: true },
      ).catch(() => {});
      attemptLog.error("payment.status.transition", {
        stage: "state_transition",
        paymentId: payment._id ? String(payment._id) : null,
        previousStatus: "initiated",
        newStatus: "failed",
        reason: failureReason,
        source: "api_response",
        success: false,
        errorCode: errorDetails.errorCode,
        httpStatus: failureHttpStatus,
      });
      const failedClosure = await deps.ListingClosure.findOneAndUpdate(
        { _id: closure._id, status: "awaiting_payment" },
        { $set: { status: "payment_failed" } },
        { new: true },
      ).catch(() => null);
      if (failedClosure) closure = failedClosure;
      else closure.status = "payment_failed";
      const closureError = new ClosureError("PAYMENT_INIT_FAILED", {
        cause: error,
      });
      attemptLog.error("payment.initiation.failed", {
        stage: "final_outcome",
        paymentId: payment._id ? String(payment._id) : null,
        finalStatus: "failed",
        success: false,
        durationMs: Date.now() - startedAt,
        errorCode: errorDetails.errorCode,
        publicErrorCode: closureError.code,
        errorMessage: errorDetails.errorMessage,
        httpStatus: failureHttpStatus,
        stack: error && error.stack ? error.stack : undefined,
      });
      throw closureError;
    }
  } catch (error) {
    if (
      !delegated &&
      !(error instanceof ClosureError && error.code === "PAYMENT_INIT_FAILED")
    ) {
      const details = describePaymentError(error);
      log.error("payment.request.validation.failed", {
        stage: "validation",
        success: false,
        errorCode: error && error.code ? error.code : details.errorCode,
        errorMessage: error && error.message ? error.message : details.errorMessage,
        httpStatus: details.failureHttpStatus,
        stack: error && error.stack ? error.stack : undefined,
      });
      log.error("payment.initiation.failed", {
        stage: "final_outcome",
        finalStatus: "failed",
        success: false,
        durationMs: Date.now() - startedAt,
        errorCode: error && error.code ? error.code : details.errorCode,
        errorMessage: error && error.message ? error.message : details.errorMessage,
        httpStatus: details.failureHttpStatus,
        stack: error && error.stack ? error.stack : undefined,
      });
    }
    throw error;
  }
};

const getListingPaymentState = async (
  { listingId, userId, isAdmin = false },
  options = {},
) => {
  const deps = resolveDeps(options);
  const listing = await deps.Listing.findById(listingId);
  if (!listing) throw new ClosureError("LISTING_NOT_FOUND");
  if (!isAdmin && String(listing.userId) !== String(userId)) {
    throw new ClosureError("NOT_OWNER");
  }
  const closure = await deps.ListingClosure.findOne({ listing: listing._id });
  let payment = null;
  if (closure && closure.lastPayment) {
    payment = await deps.Payment.findById(closure.lastPayment);
  }
  if (!payment) {
    payment = await deps.Payment.findOne({ listing: listing._id }).sort({
      createdAt: -1,
    });
  }
  return { listing, closure: closure || null, payment: payment || null };
};

const getListingClosure = async (
  { listingId, userId, isAdmin = false },
  options = {},
) => {
  const deps = resolveDeps(options);
  const closure = await deps.ListingClosure.findOne({ listing: listingId });
  if (!closure) throw new ClosureError("CLOSURE_NOT_FOUND");
  if (!isAdmin && String(closure.user) !== String(userId)) {
    throw new ClosureError("NOT_OWNER");
  }
  let payment = null;
  if (closure.lastPayment) {
    payment = await deps.Payment.findById(closure.lastPayment);
  }
  const listing = await deps.Listing.findById(closure.listing);
  return { closure, payment, listing };
};

const getCurrencyCandidates = (providerStatus) => {
  const candidates = [];
  const add = (value) => {
    const normalized = normalizeCurrency(value);
    if (normalized && !candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  };
  if (Array.isArray(providerStatus.currencyCandidates)) {
    providerStatus.currencyCandidates.forEach(add);
  }
  add(providerStatus.currency);
  return candidates;
};

const validatePaidStatus = (payment, providerStatus) => {
  if (
    providerStatus.amountMinor === null ||
    providerStatus.amountMinor === undefined ||
    providerStatus.amountMinor !== payment.amountMinor
  ) {
    throw new ClosureError("PAYMENT_AMOUNT_MISMATCH");
  }
  const candidates = getCurrencyCandidates(providerStatus);
  if (!payment.currency || !candidates.includes(payment.currency)) {
    throw new ClosureError("PAYMENT_CURRENCY_MISMATCH");
  }
  if (!providerStatus.invoiceId) {
    throw new ClosureError("PAYMENT_REFERENCE_MISMATCH");
  }
  if (
    payment.invoiceId &&
    String(payment.invoiceId) !== String(providerStatus.invoiceId)
  ) {
    throw new ClosureError("PAYMENT_REFERENCE_MISMATCH");
  }
  if (
    providerStatus.customerReference &&
    String(providerStatus.customerReference) !==
      String(payment.internalReference)
  ) {
    throw new ClosureError("PAYMENT_REFERENCE_MISMATCH");
  }
  if (
    providerStatus.paymentId &&
    payment.paymentId &&
    String(providerStatus.paymentId) !== String(payment.paymentId)
  ) {
    throw new ClosureError("PAYMENT_REFERENCE_MISMATCH");
  }
};

const closeClosureAndListing = async (deps, payment, now) => {
  if (!payment.closure) {
    return { ok: false, code: "PAYMENT_STATE_CONFLICT" };
  }
  const existing = await deps.ListingClosure.findById(payment.closure);
  if (!existing) {
    return { ok: false, code: "PAYMENT_STATE_CONFLICT" };
  }
  if (existing.closureType !== "sold") {
    return { ok: false, code: "PAYMENT_STATE_CONFLICT" };
  }

  let closure = existing;
  let alreadyClosed = false;
  if (existing.status === "closed") {
    alreadyClosed = true;
  } else if (existing.status === "awaiting_payment") {
    const claimed = await deps.ListingClosure.findOneAndUpdate(
      {
        _id: existing._id,
        closureType: "sold",
        status: "awaiting_payment",
      },
      { $set: { status: "closed", closedAt: now } },
      { new: true },
    );
    if (claimed) {
      closure = claimed;
    } else {
      const latest = await deps.ListingClosure.findById(existing._id);
      if (!latest || latest.status !== "closed" || latest.closureType !== "sold") {
        return { ok: false, code: "PAYMENT_STATE_CONFLICT" };
      }
      closure = latest;
      alreadyClosed = true;
    }
  } else {
    return { ok: false, code: "PAYMENT_STATE_CONFLICT" };
  }

  // Close the listing atomically from approved -> closed. If it was already
  // closed (duplicate callback), treat as an idempotent success.
  const listing = await deps.Listing.findOneAndUpdate(
    { _id: payment.listing, status: "approved" },
    { $set: { status: "closed" } },
    { new: true },
  );
  if (listing) {
    return { ok: true, closure, listing, alreadyClosed };
  }
  const freshListing = await deps.Listing.findById(payment.listing);
  if (freshListing && freshListing.status === "closed") {
    return { ok: true, closure, listing: freshListing, alreadyClosed: true };
  }
  if (!alreadyClosed) {
    await deps.ListingClosure.findOneAndUpdate(
      { _id: closure._id, status: "closed" },
      { $set: { status: "awaiting_payment", closedAt: null } },
      { new: true },
    ).catch(() => {});
  }
  return {
    ok: false,
    code: freshListing ? "LISTING_NOT_ACTIVE" : "LISTING_NOT_FOUND",
  };
};

const activatePrepaidListing = async (deps, payment, now) => {
  const existing = await deps.Listing.findById(payment.listing);
  if (!existing) {
    return { ok: false, code: "LISTING_NOT_FOUND" };
  }
  if (existing.pricingModel !== "PREPAID") {
    return { ok: false, code: "PAYMENT_STATE_CONFLICT" };
  }
  if (existing.status === "approved" && existing.activatedAt) {
    if (
      existing.prepaidPayment &&
      String(existing.prepaidPayment) !== String(payment._id)
    ) {
      return { ok: false, code: "PAYMENT_STATE_CONFLICT" };
    }
    return { ok: true, closure: null, listing: existing, alreadyActivated: true };
  }
  if (existing.status !== "pending") {
    return {
      ok: false,
      code:
        existing.status === "closed"
          ? "LISTING_ALREADY_CLOSED"
          : "LISTING_NOT_ACTIVE",
    };
  }

  const activatedAt =
    payment.paidAt instanceof Date ? payment.paidAt : payment.paidAt ? new Date(payment.paidAt) : now;
  const expiresAt = computePrepaidExpiryDate(activatedAt);
  if (!expiresAt) return { ok: false, code: "PAYMENT_STATE_CONFLICT" };

  const updated = await deps.Listing.findOneAndUpdate(
    {
      _id: payment.listing,
      pricingModel: "PREPAID",
      status: "pending",
    },
    {
      $set: {
        status: "approved",
        activatedAt,
        expiresAt,
        prepaidPayment: payment._id,
      },
    },
    { new: true },
  );
  if (updated) {
    return { ok: true, closure: null, listing: updated, alreadyActivated: false };
  }

  const fresh = await deps.Listing.findById(payment.listing);
  if (
    fresh &&
    fresh.pricingModel === "PREPAID" &&
    fresh.status === "approved" &&
    fresh.activatedAt &&
    (!fresh.prepaidPayment || String(fresh.prepaidPayment) === String(payment._id))
  ) {
    return { ok: true, closure: null, listing: fresh, alreadyActivated: true };
  }
  return {
    ok: false,
    code:
      fresh && fresh.status === "closed"
        ? "LISTING_ALREADY_CLOSED"
        : "PAYMENT_STATE_CONFLICT",
  };
};

const finalizePaidPayment = async (deps, payment, now) => {
  if (payment.paymentPurpose === "LISTING_ACTIVATION") {
    return activatePrepaidListing(deps, payment, now);
  }
  if (payment.closure) {
    return closeClosureAndListing(deps, payment, now);
  }
  return { ok: false, code: "PAYMENT_STATE_CONFLICT" };
};

const buildPaidUpdate = (payment, providerStatus, source, now) => {
  const transactions = Array.isArray(providerStatus.transactions)
    ? providerStatus.transactions
    : [];
  const primaryTransaction =
    transactions.find((transaction) => transaction.status === "success") ||
    transactions[0] ||
    null;
  const set = {
    status: "paid",
    paidAt: now,
    lastVerifiedAt: now,
    failureCode: "",
    failureReason: "",
    failureHttpStatus: null,
  };
  if (providerStatus.paymentId) {
    set.paymentId = String(providerStatus.paymentId).slice(0, 100);
  }
  if (primaryTransaction?.paymentGateway) {
    set.method = String(primaryTransaction.paymentGateway).slice(0, 100);
  }
  if (primaryTransaction?.trackId) {
    set.trackId = String(primaryTransaction.trackId).slice(0, 150);
  }
  if (primaryTransaction?.referenceId) {
    set.transactionReference = String(primaryTransaction.referenceId).slice(
      0,
      150,
    );
  } else if (primaryTransaction?.transactionId) {
    set.transactionReference = String(primaryTransaction.transactionId).slice(
      0,
      150,
    );
  }
  if (source && source.webhookReference) {
    set.webhookReceivedAt = source.webhookReceivedAt || now;
    set.webhookEventReference = String(source.webhookReference).slice(0, 150);
  }
  return set;
};

/**
 * Apply a normalized provider (MyFatoorah) status to a Payment and its
 * Closed listing state. Used by H04 webhook and browser-return verification.
 *
 * Outcomes: "paid", "pending", "canceled", "failed", "already_processed".
 */
const applyProviderStatus = async (
  { paymentId, providerStatus, source = {} },
  options = {},
) => {
  const deps = resolveDeps(options);
  const payment = await deps.Payment.findById(paymentId);
  if (!payment) throw new ClosureError("PAYMENT_NOT_FOUND");
  const log = createOperationLog(deps, {
    correlationId:
      options.correlationId || payment.correlationId || deps.correlationId,
    paymentId: payment._id ? String(payment._id) : String(paymentId || ""),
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
  const sourceType =
    (source && source.sourceType) ||
    (source && source.webhookReference ? "webhook" : "status_verification");
  if (!providerStatus || typeof providerStatus !== "object") {
    log.error("payment.status.invalid", {
      stage: "state_transition",
      success: false,
      errorCode: "INVALID_PAYMENT_STATUS",
      errorMessage: "Provider payment status payload is invalid",
      source: sourceType,
    });
    throw new ClosureError("INVALID_PAYMENT_STATUS");
  }

  const rawStatus = String(providerStatus.status || "")
    .trim()
    .toLowerCase();
  const status = rawStatus === "cancelled" ? "canceled" : rawStatus;
  if (
    !["paid", "pending", "canceled", "failed", "expired", "unknown"].includes(
      status,
    ) ||
    status === "unknown"
  ) {
    log.error("payment.status.invalid", {
      stage: "state_transition",
      success: false,
      errorCode: "INVALID_PAYMENT_STATUS",
      errorMessage: "Provider returned an unsupported payment status",
      providerInvoiceStatus: status,
      source: sourceType,
    });
    throw new ClosureError("INVALID_PAYMENT_STATUS");
  }

  const now = deps.now();
  const webhookSet = {};
  if (source && source.webhookReference) {
    webhookSet.webhookReceivedAt = source.webhookReceivedAt || now;
    webhookSet.webhookEventReference = String(source.webhookReference).slice(
      0,
      150,
    );
  }

  // A paid payment is final; duplicate webhooks/returns are idempotent and
  // also repair closure/listing state if a previous attempt partially failed.
  if (payment.status === "paid") {
    log.info("payment.status.already_processed", {
      stage: "state_transition",
      previousStatus: "paid",
      newStatus: "paid",
      reason: "duplicate_provider_status",
      source: sourceType,
      duplicate: true,
      success: true,
    });
    const result = await finalizePaidPayment(deps, payment, now);
    if (!result.ok) throw new ClosureError(result.code);
    log.info("payment.completed", {
      stage: "final_outcome",
      previousStatus: "paid",
      finalStatus: "paid",
      outcome: "already_processed",
      success: true,
    });
    return {
      outcome: "already_processed",
      payment,
      closure: result.closure || null,
      listing: result.listing || null,
    };
  }

  if (status === "paid") {
    validatePaidStatus(payment, providerStatus);
    const paidSet = {
      ...buildPaidUpdate(payment, providerStatus, source, now),
      ...webhookSet,
    };
    const updatedPayment = await deps.Payment.findOneAndUpdate(
      { _id: payment._id, status: { $in: ["initiated", "pending"] } },
      { $set: paidSet },
      { new: true },
    );
    if (!updatedPayment) {
      const current = await deps.Payment.findById(payment._id);
      if (current && current.status === "paid") {
        log.info("payment.status.already_processed", {
          stage: "state_transition",
          previousStatus: "paid",
          newStatus: "paid",
          reason: "concurrent_paid_transition",
          source: sourceType,
          duplicate: true,
          success: true,
        });
        const result = await finalizePaidPayment(deps, current, now);
        if (!result.ok) throw new ClosureError(result.code);
        log.info("payment.completed", {
          stage: "final_outcome",
          previousStatus: "paid",
          finalStatus: "paid",
          outcome: "already_processed",
          success: true,
        });
        return {
          outcome: "already_processed",
          payment: current,
          closure: result.closure || null,
          listing: result.listing || null,
        };
      }
      throw new ClosureError("PAYMENT_STATE_CONFLICT");
    }

    const result = await finalizePaidPayment(deps, updatedPayment, now);
    if (!result.ok) {
      log.error("payment.status.transition_rolled_back", {
        stage: "state_transition",
        previousStatus: payment.status || null,
        newStatus: payment.status || "pending",
        attemptedStatus: "paid",
        reason: result.code,
        source: sourceType,
        success: false,
        errorCode: result.code,
      });
      await deps.Payment.findOneAndUpdate(
        { _id: updatedPayment._id, status: "paid" },
        {
          $set: {
            status: payment.status || "pending",
            paidAt: null,
            ...(payment.activeAttempt === true
              ? { activeAttempt: payment.activeAttempt }
              : {}),
          },
        },
        { new: true },
      ).catch(() => {});
      throw new ClosureError(result.code);
    }
    log.info("payment.status.transition", {
      stage: "state_transition",
      previousStatus: payment.status || null,
      newStatus: "paid",
      reason: "provider_status_paid",
      source: sourceType,
      success: true,
    });
    log.info("payment.completed", {
      stage: "final_outcome",
      previousStatus: payment.status || null,
      finalStatus: "paid",
      outcome: "paid",
      success: true,
      listingStatus: result.listing ? result.listing.status || null : null,
      closureStatus: result.closure ? result.closure.status || null : null,
    });
    return {
      outcome: "paid",
      payment: updatedPayment,
      closure: result.closure || null,
      listing: result.listing || null,
    };
  }

  if (status === "pending") {
    const transactions = Array.isArray(providerStatus.transactions)
      ? providerStatus.transactions
      : [];
    const primaryTransaction = transactions[0] || null;
    const set = { lastVerifiedAt: now, ...webhookSet };
    if (
      primaryTransaction &&
      ["failed", "canceled"].includes(primaryTransaction.status)
    ) {
      set.failureCode = primaryTransaction.errorCode
        ? String(primaryTransaction.errorCode).slice(0, 50)
        : "";
      set.failureReason = primaryTransaction.error
        ? String(primaryTransaction.error).slice(0, 500)
        : "";
    }
    const updatedPayment = await deps.Payment.findOneAndUpdate(
      { _id: payment._id, status: { $in: ["initiated", "pending"] } },
      { $set: set },
      { new: true },
    );
    const current =
      updatedPayment || (await deps.Payment.findById(payment._id));
    if (!current) throw new ClosureError("PAYMENT_NOT_FOUND");
    if (["paid", "failed", "canceled", "expired"].includes(current.status)) {
      log.info("payment.status.already_processed", {
        stage: "state_transition",
        previousStatus: current.status,
        newStatus: current.status,
        reason: "provider_status_pending_after_terminal_state",
        source: sourceType,
        duplicate: true,
        success: true,
      });
      return { outcome: "already_processed", payment: current };
    }
    log.info("payment.status.transition", {
      stage: "state_transition",
      previousStatus: payment.status || null,
      newStatus: current.status || "pending",
      reason: "provider_status_pending",
      source: sourceType,
      success: true,
      failureCode: set.failureCode || null,
      failureReason: set.failureReason || null,
    });
    log.info("payment.pending", {
      stage: "final_outcome",
      previousStatus: payment.status || null,
      finalStatus: current.status || "pending",
      outcome: "pending",
      success: true,
    });
    return { outcome: "pending", payment: current };
  }

  // canceled / failed / expired keep the listing active and commission unpaid.
  const paymentStatus = status === "canceled" ? "canceled" : "failed";
  const closureStatus =
    paymentStatus === "canceled" ? "payment_canceled" : "payment_failed";
  const transactions = Array.isArray(providerStatus.transactions)
    ? providerStatus.transactions
    : [];
  const primaryTransaction = transactions[0] || null;
  const failureCode = String(
    providerStatus.failureCode ||
      primaryTransaction?.errorCode ||
      (status === "expired" ? "EXPIRED" : status.toUpperCase()),
  ).slice(0, 50);
  const failureReason = String(
    providerStatus.failureReason ||
      primaryTransaction?.error ||
      (status === "expired" ? "Payment expired" : status),
  ).slice(0, 500);
  const failureSet = {
    status: paymentStatus,
    ...(payment.activeAttempt === true ? { activeAttempt: false } : {}),
    lastVerifiedAt: now,
    failureCode,
    failureReason,
    ...(paymentStatus === "canceled" ? { canceledAt: now } : { failedAt: now }),
    ...webhookSet,
  };
  const updatedPayment = await deps.Payment.findOneAndUpdate(
    { _id: payment._id, status: { $in: ["initiated", "pending"] } },
    { $set: failureSet },
    { new: true },
  );
  if (!updatedPayment) {
    const current = await deps.Payment.findById(payment._id);
    if (!current) throw new ClosureError("PAYMENT_NOT_FOUND");
    if (["paid", "failed", "canceled", "expired"].includes(current.status)) {
      log.info("payment.status.already_processed", {
        stage: "state_transition",
        previousStatus: payment.status || null,
        newStatus: current.status,
        reason: "provider_status_terminal_state",
        source: sourceType,
        duplicate: true,
        success: true,
      });
      return { outcome: "already_processed", payment: current };
    }
    throw new ClosureError("PAYMENT_STATE_CONFLICT");
  }

  let closure = null;
  if (updatedPayment.closure) {
    closure = await deps.ListingClosure.findOneAndUpdate(
      {
        _id: updatedPayment.closure,
        closureType: "sold",
        status: "awaiting_payment",
      },
      { $set: { status: closureStatus } },
      { new: true },
    );
    if (!closure) {
      closure = await deps.ListingClosure.findById(updatedPayment.closure);
    }
  }
  log.warn("payment.status.transition", {
    stage: "state_transition",
    previousStatus: payment.status || null,
    newStatus: paymentStatus,
    providerStatus: status,
    reason: failureReason,
    source: sourceType,
    success: false,
    errorCode: failureCode,
  });
  const outcomeEvent =
    status === "canceled"
      ? "payment.canceled"
      : status === "expired"
        ? "payment.expired"
        : "payment.failed";
  log.warn(outcomeEvent, {
    stage: "final_outcome",
    previousStatus: payment.status || null,
    finalStatus: paymentStatus,
    providerStatus: status,
    outcome: paymentStatus,
    success: false,
    errorCode: failureCode,
    errorMessage: failureReason,
    closureStatus,
  });
  return {
    outcome: paymentStatus,
    payment: updatedPayment,
    closure,
  };
};

module.exports = {
  CLOSURE_ERROR_DEFINITIONS,
  ClosureError,
  serializeClosure,
  serializePayment,
  closeWithoutPayment,
  initiateSaleClosure,
  initiatePrepaidPayment,
  getListingClosure,
  getListingPaymentState,
  applyProviderStatus,
};
