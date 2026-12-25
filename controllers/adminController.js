const Listing = require("../models/Listing");
const Payment = require("../models/Payment");
const ListingClosure = require("../models/ListingClosure");
const { translate } = require("../utils/i18n");
const { isValidProductPrice } = require("../utils/pricing");
const {
  serializeClosure,
  serializePayment,
} = require("../services/closureService");

const serializeListing = (doc) => {
  if (!doc) return doc;
  return typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
};

const isDatabaseConnected = () =>
  Boolean(Listing.db && Listing.db.readyState === 1);

const attachFinancialSummaries = async (listings) => {
  if (!isDatabaseConnected() || listings.length === 0) return listings;
  const ids = listings.map((listing) => listing._id);
  let payments = [];
  let closures = [];
  try {
    [payments, closures] = await Promise.all([
      Payment.find({ listing: { $in: ids } }).sort({ createdAt: -1 }),
      ListingClosure.find({ listing: { $in: ids } }),
    ]);
  } catch {
    return listings;
  }
  const paymentsByListing = new Map();
  for (const payment of payments || []) {
    const key = String(payment.listing);
    const list = paymentsByListing.get(key) || [];
    list.push(serializePayment(payment));
    paymentsByListing.set(key, list);
  }
  const closureByListing = new Map();
  for (const closure of closures || []) {
    closureByListing.set(String(closure.listing), serializeClosure(closure));
  }
  return listings.map((listing) => {
    const key = String(listing._id);
    const listingPayments = paymentsByListing.get(key) || [];
    return {
      ...listing,
      financialSummary: {
        pricingModel: listing.pricingModel || null,
        prepaidPricing: listing.prepaidPricing || null,
        amanahAcknowledged:
          typeof listing.amanahAcknowledged === "boolean"
            ? listing.amanahAcknowledged
            : null,
        amanahAcknowledgedAt: listing.amanahAcknowledgedAt || null,
        activatedAt: listing.activatedAt || null,
        expiresAt: listing.expiresAt || null,
        closure: closureByListing.get(key) || null,
        latestPayment: listingPayments[0] || null,
        payments: listingPayments,
      },
    };
  });
};

const closedListingResponse = (req, res) =>
  res.status(409).json({
    success: false,
    code: "LISTING_CLOSED",
    message: translate(
      req,
      "closure.closedLocked",
      "Closed listings cannot be modified or deleted to preserve commission and payment records",
    ),
  });

exports.getAdminListings = async (req, res, next) => {
  try {
    const listings = await Listing.find()
      .populate("category")
      .populate("userId", "name email phone")
      .sort({ createdAt: -1 });
    const plainListings = (listings || []).map(serializeListing);
    const enriched = await attachFinancialSummaries(plainListings);

    res.json({ success: true, data: enriched });
  } catch (err) {
    next(err);
  }
};

exports.rejectListing = async (req, res, next) => {
  try {
    const listing = await Listing.findById(req.params.listingId);
    if (!listing) {
      return res
        .status(404)
        .json({ success: false, message: "Listing not found" });
    }
    if (listing.status === "closed") return closedListingResponse(req, res);

    listing.status = "rejected";
    await listing.save();

    const rejectedListing = await Listing.findById(listing._id)
      .populate("category")
      .populate("userId", "name email phone");

    res.json({ success: true, data: rejectedListing });
  } catch (err) {
    next(err);
  }
};

const prepaidPaymentRequiredResponse = (req, res) =>
  res.status(409).json({
    success: false,
    code: "PREPAID_PAYMENT_REQUIRED",
    message: translate(
      req,
      "pricing.prepaidPaymentRequired",
      "A prepaid listing is published only after MyFatoorah payment is verified by the backend",
    ),
  });

const productPriceBelowMinimumResponse = (req, res) =>
  res.status(400).json({
    success: false,
    code: "PRODUCT_PRICE_BELOW_MINIMUM",
    message: translate(
      req,
      "validation.priceMinimum",
      "The minimum product price is 10 SAR.",
    ),
  });

exports.deleteListing = async (req, res, next) => {
  try {
    const listing = await Listing.findById(req.params.listingId);
    if (!listing) {
      return res
        .status(404)
        .json({ success: false, message: "Listing not found" });
    }
    if (listing.status === "closed") return closedListingResponse(req, res);
    if (
      listing.pricingModel === "PREPAID" &&
      (listing.activatedAt || listing.prepaidPayment)
    ) {
      return res.status(409).json({
        success: false,
        code: "LISTING_PAYMENT_PRESERVED",
        message: translate(
          req,
          "pricing.paymentPreserved",
          "A paid prepaid listing cannot be deleted because its verified payment record must be preserved",
        ),
      });
    }

    await listing.deleteOne();
    res.json({ success: true, message: "Listing deleted" });
  } catch (err) {
    next(err);
  }
};

exports.approveListing = async (req, res, next) => {
  try {
    const listing = await Listing.findById(req.params.listingId);

    if (!listing) {
      return res.status(404).json({
        success: false,
        message: "Listing not found",
      });
    }
    if (listing.status === "closed") return closedListingResponse(req, res);
    if (
      listing.pricingModel === "PREPAID" &&
      listing.status !== "approved"
    ) {
      return prepaidPaymentRequiredResponse(req, res);
    }
    if (
      listing.status !== "approved" &&
      !isValidProductPrice(listing.price)
    ) {
      return productPriceBelowMinimumResponse(req, res);
    }

    listing.status = "approved";
    await listing.save();

    const approvedListing = await Listing.findById(listing._id)
      .populate("category")
      .populate("userId", "name email phone");

    res.json({
      success: true,
      data: approvedListing,
    });
  } catch (err) {
    next(err);
  }
};
