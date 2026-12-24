const mongoose = require("mongoose");
const {
  PRICING_MODELS,
  POST_SALE_COMMISSION_RATE_PERCENT,
} = require("../utils/pricing");

const CLOSURE_TYPES = Object.freeze(["no_sale", "sold"]);
const CLOSURE_STATUSES = Object.freeze([
  "closed",
  "awaiting_payment",
  "payment_failed",
  "payment_canceled",
]);

const isSoldClosure = function isSoldClosure() {
  return this.closureType === "sold";
};

/**
 * One closure record per listing (unique listing index). For a sold closure the
 * commission values are a committed snapshot of the active CommissionSetting at
 * the time the sale closure was initiated, so later admin changes never alter
 * historical amounts.
 */
const ListingClosureSchema = new mongoose.Schema(
  {
    listing: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Listing",
      required: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    closureType: {
      type: String,
      enum: CLOSURE_TYPES,
      required: true,
    },
    status: {
      type: String,
      enum: CLOSURE_STATUSES,
      required: true,
      index: true,
    },
    // New pricing closures record which model applied. Legacy closures leave
    // this unset and continue using the historical CommissionSetting snapshot.
    pricingModel: {
      type: String,
      enum: PRICING_MODELS,
      default: undefined,
    },
    actualSalePriceMinor: {
      type: Number,
      default: null,
      validate: {
        validator(value) {
          if (
            this.closureType === "sold" &&
            this.pricingModel === "POST_SALE_COMMISSION"
          ) {
            return Number.isSafeInteger(value) && value > 0;
          }
          return value === null || value === undefined;
        },
        message:
          "Post-sale commission closures require a positive whole actual sale price in halalas",
      },
    },
    commissionRatePercent: {
      type: Number,
      default: null,
      validate: {
        validator(value) {
          if (
            this.closureType === "sold" &&
            this.pricingModel === "POST_SALE_COMMISSION"
          ) {
            return value === POST_SALE_COMMISSION_RATE_PERCENT;
          }
          return value === null || value === undefined;
        },
        message: "Post-sale commission rate must be 1%",
      },
    },
    // True only when the rounded 1% raw commission was below 1 SAR and the
    // 1 SAR minimum was applied. Legacy records may leave this unset.
    minimumCommissionApplied: {
      type: Boolean,
      default: null,
    },
    commissionSetting: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CommissionSetting",
      default: null,
    },
    commissionAmountMinor: {
      type: Number,
      default: null,
      validate: {
        validator(value) {
          if (this.closureType === "sold") {
            if (this.pricingModel === "PREPAID") {
              return value === null || value === undefined;
            }
            return Number.isSafeInteger(value) && value > 0;
          }
          return value === null || value === undefined;
        },
        message:
          "Sold closures require a positive whole commission amount in halalas",
      },
    },
    commissionCurrency: {
      type: String,
      default: null,
      validate: {
        validator(value) {
          if (this.closureType === "sold") {
            if (this.pricingModel === "PREPAID") {
              return value === null || value === undefined;
            }
            return value === "SAR";
          }
          return value === null || value === undefined;
        },
        message: "Sold closures require a SAR commission snapshot",
      },
    },
    commissionVersion: {
      type: Number,
      default: null,
      validate: {
        validator(value) {
          if (this.closureType === "sold") {
            // Legacy fixed-commission closures keep their version snapshot.
            // New pricing models never use CommissionSetting.
            if (!this.pricingModel) {
              return Number.isSafeInteger(value) && value >= 1;
            }
            return value === null || value === undefined;
          }
          return value === null || value === undefined;
        },
        message: "Sold closures require a valid commission version snapshot",
      },
    },
    lastPayment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Payment",
      default: null,
    },
    lastAttemptAt: {
      type: Date,
      default: null,
    },
    closedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
);

ListingClosureSchema.index({ listing: 1 }, { unique: true });

const ListingClosure = mongoose.model("ListingClosure", ListingClosureSchema);

module.exports = ListingClosure;
module.exports.CLOSURE_TYPES = CLOSURE_TYPES;
module.exports.CLOSURE_STATUSES = CLOSURE_STATUSES;
