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
  computePrepaidExpiryDate,
} = require("../utils/pricing");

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
  now: overrides.now || (() => new Date()),
  generateReference:
    overrides.generateReference ||
    (() =>
      `PAY-${Date.now().toString(36).toUpperCase()}-${crypto
        .randomBytes(6)
        .toString("hex")
        .toUpperCase()}`),
});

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
  return String(text).slice(0, 500);
};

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

const resolvePaymentProvider = (deps) => {
  if (deps.myFatoorah) return deps.myFatoorah;
  try {
    return createMyFatoorahService({ env: deps.env });
  } catch (error) {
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
  const listing = await loadOwnedActiveListing(deps, listingId, userId);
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

  let closure = await deps.ListingClosure.findOne({ listing: listing._id });
  let closureWasCreated = false;
  let previousClosureStatus = null;
  let salePriceMinor;
  let commissionAmountMinor;

  if (closure) {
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
    const snapshotCommission = Number(closure.commissionAmountMinor);
    if (
      !Number.isSafeInteger(snapshotSalePrice) ||
      snapshotSalePrice <= 0 ||
      !Number.isSafeInteger(snapshotCommission) ||
      snapshotCommission <= 0
    ) {
      throw new ClosureError("PAYMENT_STATE_CONFLICT");
    }
    if (hasSalePriceInput) {
      if (!calculated) throw new ClosureError("SALE_PRICE_INVALID");
      if (calculated.salePriceMinor !== snapshotSalePrice) {
        throw new ClosureError("SALE_PRICE_MISMATCH");
      }
    }
    salePriceMinor = snapshotSalePrice;
    commissionAmountMinor = snapshotCommission;
    previousClosureStatus = closure.status;
  } else {
    if (!hasSalePriceInput) {
      throw new ClosureError("SALE_PRICE_REQUIRED");
    }
    if (!calculated) {
      throw new ClosureError("SALE_PRICE_INVALID");
    }
    salePriceMinor = calculated.salePriceMinor;
    commissionAmountMinor = calculated.commissionAmountMinor;
  }

  if (saleConfirmed !== true) {
    throw new ClosureError("SALE_CONFIRMATION_REQUIRED");
  }

  // Resolve (or fail) the payment provider before mutating closure state.
  const provider = resolvePaymentProvider(deps);
  const providerEnvironment =
    provider.config && provider.config.environment === "production"
      ? "production"
      : "sandbox";
  const now = deps.now();

  if (closure) {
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
    try {
      closure = await deps.ListingClosure.create({
        listing: listing._id,
        user: listing.userId,
        closureType: "sold",
        status: "awaiting_payment",
        pricingModel: "POST_SALE_COMMISSION",
        actualSalePriceMinor: salePriceMinor,
        commissionRatePercent: 1,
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
      salePriceMinor: snapshotSalePrice,
      commissionRatePercent: 1,
      commissionAmountMinor: snapshotCommission,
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
    "Deal On It User";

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
    const failureCode = String(error?.code || "PAYMENT_INIT_FAILED").slice(
      0,
      50,
    );
    const failureReason = safeErrorMessage(error, "Payment initiation failed");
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
        },
      },
      { new: true },
    ).catch(() => {});
    const failedClosure = await deps.ListingClosure.findOneAndUpdate(
      { _id: closure._id, status: "awaiting_payment" },
      { $set: { status: "payment_failed" } },
      { new: true },
    ).catch(() => null);
    if (failedClosure) closure = failedClosure;
    else closure.status = "payment_failed";
    throw new ClosureError("PAYMENT_INIT_FAILED", { cause: error });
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

  const now = deps.now();
  const activeQuery = {
    listing: listing._id,
    paymentPurpose: "LISTING_ACTIVATION",
    activeAttempt: true,
  };
  const active = await deps.Payment.findOne(activeQuery).sort({
    createdAt: -1,
  });
  if (active) {
    if (
      active.status === "pending" &&
      active.invoiceId &&
      active.invoiceUrl
    ) {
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
        },
      },
      { new: true },
    );
  }

  const provider = resolvePaymentProvider(deps);
  const providerEnvironment =
    provider.config && provider.config.environment === "production"
      ? "production"
      : "sandbox";
  const snapshot = resolvePrepaidSnapshot(listing);
  const internalReference = deps.generateReference();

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
      baseAmountMinor: snapshot.baseAmountMinor,
      vatRatePercent: snapshot.vatRatePercent,
      vatAmountMinor: snapshot.vatAmountMinor,
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const existing = await deps.Payment.findOne(activeQuery).sort({
        createdAt: -1,
      });
      if (existing && existing.invoiceId && existing.invoiceUrl) {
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
    "Deal On It User";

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
    return {
      listing,
      payment: finalPayment,
      closure: null,
      invoiceUrl: invoice.invoiceUrl,
      reused: false,
    };
  } catch (error) {
    const failedAt = deps.now();
    const failureCode = String(error?.code || "PAYMENT_INIT_FAILED").slice(
      0,
      50,
    );
    const failureReason = safeErrorMessage(error, "Payment initiation failed");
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
        },
      },
      { new: true },
    ).catch(() => {});
    throw new ClosureError("PAYMENT_INIT_FAILED", { cause: error });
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
  const listing = await loadOwnedActiveListing(deps, listingId, userId);

  if (listing.pricingModel === "PREPAID") {
    const closed = await closeListingWithoutPayment(
      { listingId, userId, closureType: "sold" },
      options,
    );
    return { ...closed, payment: null, paymentRequired: false };
  }
  if (listing.pricingModel === "POST_SALE_COMMISSION") {
    return initiatePostSaleCommissionClosure(
      { listingId, userId, language, payer, salePrice, saleConfirmed },
      options,
    );
  }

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

  // Resolve (or fail) the payment provider before mutating closure state.
  const provider = resolvePaymentProvider(deps);
  const providerEnvironment =
    provider.config && provider.config.environment === "production"
      ? "production"
      : "sandbox";

  const now = deps.now();
  let closure = await deps.ListingClosure.findOne({ listing: listing._id });
  let closureWasCreated = false;
  let previousClosureStatus = null;

  if (closure) {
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
    String(payer.name || "").trim() || String(listing.title || "").trim() || "Deal On It User";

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
    closure.lastPayment = finalPayment._id;
    return {
      closure,
      payment: finalPayment,
      listing,
      invoiceUrl: invoice.invoiceUrl,
    };
  } catch (error) {
    const failedAt = deps.now();
    const failureCode = String(error?.code || "PAYMENT_INIT_FAILED").slice(
      0,
      50,
    );
    const failureReason = safeErrorMessage(error, "Payment initiation failed");
    await deps.Payment.findOneAndUpdate(
      { _id: payment._id, status: { $in: ["initiated", "pending"] } },
      {
        $set: {
          status: "failed",
          failedAt,
          lastVerifiedAt: failedAt,
          failureCode,
          failureReason,
        },
      },
      { new: true },
    ).catch(() => {});
    const failedClosure = await deps.ListingClosure.findOneAndUpdate(
      { _id: closure._id, status: "awaiting_payment" },
      { $set: { status: "payment_failed" } },
      { new: true },
    ).catch(() => null);
    if (failedClosure) closure = failedClosure;
    else closure.status = "payment_failed";
    throw new ClosureError("PAYMENT_INIT_FAILED", { cause: error });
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
  if (!providerStatus || typeof providerStatus !== "object") {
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
    const result = await finalizePaidPayment(deps, payment, now);
    if (!result.ok) throw new ClosureError(result.code);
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
        const result = await finalizePaidPayment(deps, current, now);
        if (!result.ok) throw new ClosureError(result.code);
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
      return { outcome: "already_processed", payment: current };
    }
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
