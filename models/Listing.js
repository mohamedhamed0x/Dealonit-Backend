const mongoose = require("mongoose");
// LISTING_CONDITIONS contains standard (new/used) and pet (trained/untrained)
// values; existing records remain valid and the category validator enforces the
// correct subset on create/update.
const { ANIMAL_TYPES, LISTING_CONDITIONS } = require("../utils/listingAttributes");
const { CITY_CODES } = require("../utils/saudiCities");
const { PRICING_MODELS, PRICING_CURRENCY } = require("../utils/pricing");

const PrepaidPricingSchema = new mongoose.Schema(
  {
    baseAmountMinor: { type: Number, required: true, min: 1 },
    vatRatePercent: { type: Number, required: true, min: 0 },
    vatAmountMinor: { type: Number, required: true, min: 0 },
    totalAmountMinor: { type: Number, required: true, min: 1 },
    currency: {
      type: String,
      enum: [PRICING_CURRENCY],
      required: true,
    },
    paidDays: { type: Number, required: true, min: 1 },
    freeDays: { type: Number, required: true, min: 0 },
    totalDays: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const ListingSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    description: { type: String },
    price: { type: Number, required: true },
    category: { type: mongoose.Schema.Types.ObjectId, ref: "Category" },
    condition: { type: String, enum: LISTING_CONDITIONS },
    animalType: { type: String, enum: ANIMAL_TYPES },
    listingType: {
      type: String,
      enum: ["sale", "rent"],
      required: true,
      default: "sale",
    },
    images: [{ type: String }],
    location: { type: String },
    city: { type: String, enum: CITY_CODES },
    detailedAddress: { type: String, trim: true, maxlength: 300 },
    coordinates: {
      lat: { type: Number, min: -90, max: 90 },
      lng: { type: Number, min: -180, max: 180 },
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    status: {
      type: String,
      enum: ["pending", "approved", "rejected", "closed"],
      default: "approved",
    },
    // New pricing selection. Legacy listings intentionally have no value and
    // are never auto-classified; only new listings set one of PRICING_MODELS.
    pricingModel: {
      type: String,
      enum: PRICING_MODELS,
      default: undefined,
      index: true,
    },
    prepaidPricing: {
      type: PrepaidPricingSchema,
      default: undefined,
    },
    amanahAcknowledged: {
      type: Boolean,
      default: undefined,
    },
    amanahAcknowledgedAt: {
      type: Date,
      default: undefined,
    },
    amanahAcknowledgementVersion: {
      type: String,
      trim: true,
      default: undefined,
    },
    activatedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null, index: true },
    prepaidPayment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Payment",
      default: null,
    },
  },
  { timestamps: true },
);

ListingSchema.index({ pricingModel: 1, expiresAt: 1 });

module.exports = mongoose.model("Listing", ListingSchema);
