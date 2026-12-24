const mongoose = require("mongoose");
const { PRICING_MODELS, PRICING_CURRENCY } = require("../utils/pricing");

const PAYMENT_PROVIDERS = Object.freeze(["myfatoorah"]);
const PAYMENT_ENVIRONMENTS = Object.freeze(["sandbox", "production"]);
const PAYMENT_STATUSES = Object.freeze([
  "initiated",
  "pending",
  "paid",
  "failed",
  "canceled",
  "expired",
]);
const PAYMENT_PURPOSES = Object.freeze([
  "LISTING_ACTIVATION",
  "SALE_COMMISSION",
]);
const PAYMENT_CURRENCY = "SAR";

const optionalPercent = {
  type: Number,
  default: null,
  validate: {
    validator: (value) =>
      value === null || value === undefined ||
      (Number.isFinite(value) && value >= 0 && value <= 100),
    message: "Percent value must be between 0 and 100",
  },
};

const optionalMinor = {
  type: Number,
  default: null,
  validate: {
    validator: (value) =>
      value === null || value === undefined ||
      (Number.isSafeInteger(value) && value >= 0),
    message: "Minor amount must be a non-negative whole number",
  },
};

const nonEmptyString = {
  type: String,
  trim: true,
  default: null,
  set: (value) => {
    if (value === undefined || value === null) return null;
    const trimmed = String(value).trim();
    return trimmed ? trimmed : null;
  },
};

const optionalHttpStatus = {
  type: Number,
  default: null,
  validate: {
    validator: (value) =>
      value === null ||
      value === undefined ||
      (Number.isInteger(value) && value >= 100 && value <= 599),
    message: "HTTP status must be an integer between 100 and 599",
  },
};

const PaymentSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    listing: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Listing",
      required: true,
      index: true,
    },
    closure: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ListingClosure",
      default: null,
      index: true,
    },
    paymentPurpose: {
      type: String,
      enum: PAYMENT_PURPOSES,
      default: undefined,
      index: true,
    },
    pricingModel: {
      type: String,
      enum: PRICING_MODELS,
      default: undefined,
    },
    // Prepaid breakdown snapshot (base + VAT = total) in halalas.
    baseAmountMinor: optionalMinor,
    vatRatePercent: optionalPercent,
    vatAmountMinor: optionalMinor,
    // Post-sale Amanah commission snapshot in halalas.
    salePriceMinor: optionalMinor,
    commissionRatePercent: optionalPercent,
    commissionAmountMinor: optionalMinor,
    minimumCommissionApplied: {
      type: Boolean,
      default: null,
    },
    // Guards concurrent attempts for one listing/purpose. Legacy payment
    // documents leave this unset and are unaffected by the partial index.
    activeAttempt: {
      type: Boolean,
      default: undefined,
    },
    internalReference: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
      unique: true,
    },
    provider: {
      type: String,
      enum: PAYMENT_PROVIDERS,
      required: true,
      default: "myfatoorah",
    },
    environment: {
      type: String,
      enum: PAYMENT_ENVIRONMENTS,
      required: true,
    },
    amountMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value) => Number.isSafeInteger(value) && value > 0,
        message: "Payment amount must be a positive whole number of minor units",
      },
    },
    currency: {
      type: String,
      enum: [PAYMENT_CURRENCY],
      required: true,
      default: PAYMENT_CURRENCY,
    },
    status: {
      type: String,
      enum: PAYMENT_STATUSES,
      required: true,
      default: "initiated",
      index: true,
    },
    invoiceId: {
      ...nonEmptyString,
      maxlength: 100,
    },
    invoiceUrl: {
      ...nonEmptyString,
      maxlength: 2048,
    },
    paymentId: {
      ...nonEmptyString,
      maxlength: 100,
    },
    method: {
      type: String,
      trim: true,
      maxlength: 100,
      default: "",
    },
    transactionReference: {
      type: String,
      trim: true,
      maxlength: 150,
      default: "",
    },
    trackId: {
      type: String,
      trim: true,
      maxlength: 150,
      default: "",
    },
    failureCode: {
      type: String,
      trim: true,
      maxlength: 50,
      default: "",
    },
    failureReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
    // Original HTTP status returned by MyFatoorah when initiation failed.
    // Null for network/timeout/validation failures without an HTTP response.
    failureHttpStatus: optionalHttpStatus,
    // Correlation ID of the payment attempt; reused by later verification and
    // webhook logs so one attempt can be traced end-to-end.
    correlationId: {
      ...nonEmptyString,
      maxlength: 100,
    },
    lastFailureAt: { type: Date, default: null },
    lastVerifiedAt: { type: Date, default: null },
    webhookReceivedAt: { type: Date, default: null },
    webhookEventReference: {
      type: String,
      trim: true,
      maxlength: 150,
      default: "",
    },
    paidAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    canceledAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// Provider references are unique when present so duplicate callbacks or
// duplicate payment records cannot attach to the same provider transaction.
PaymentSchema.index(
  { invoiceId: 1 },
  {
    unique: true,
    partialFilterExpression: { invoiceId: { $type: "string" } },
  },
);
PaymentSchema.index(
  { paymentId: 1 },
  {
    unique: true,
    partialFilterExpression: { paymentId: { $type: "string" } },
  },
);
PaymentSchema.index({ listing: 1, status: 1 });
PaymentSchema.index({ listing: 1, paymentPurpose: 1 });
PaymentSchema.index(
  { listing: 1, paymentPurpose: 1 },
  {
    unique: true,
    partialFilterExpression: { activeAttempt: true },
    name: "unique_active_payment_attempt_per_listing_purpose",
  },
);
PaymentSchema.index({ user: 1, createdAt: -1 });
PaymentSchema.index({ correlationId: 1 });

const Payment = mongoose.model("Payment", PaymentSchema);

module.exports = Payment;
module.exports.PAYMENT_PROVIDERS = PAYMENT_PROVIDERS;
module.exports.PAYMENT_ENVIRONMENTS = PAYMENT_ENVIRONMENTS;
module.exports.PAYMENT_STATUSES = PAYMENT_STATUSES;
module.exports.PAYMENT_PURPOSES = PAYMENT_PURPOSES;
module.exports.PAYMENT_CURRENCY = PAYMENT_CURRENCY;
