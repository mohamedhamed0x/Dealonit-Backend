const { validationResult } = require("express-validator");
const Listing = require("../models/Listing");
const Category = require("../models/Category");
const Notification = require("../models/Notification");
const { validationErrors, translate } = require("../utils/i18n");
const { evaluateListingAttributes } = require("../utils/listingAttributes");
const {
  isValidSaudiCity,
  normalizeCityCode,
} = require("../utils/saudiCities");
const { evaluateLocationDetails } = require("../utils/locationDetails");
const {
  validateListingImages,
  saveListingImages,
  deleteListingImages,
} = require("../utils/listingImage");
const {
  AMANAH_ACKNOWLEDGEMENT_VERSION,
  MIN_PRODUCT_PRICE_MINOR,
  buildPrepaidPricingSnapshot,
  isValidPricingModel,
  parseSarAmountToMinor,
} = require("../utils/pricing");
const {
  serializeListingForViewer,
  serializeListingsForViewer,
} = require("../utils/listingPrivacy");

// Only public seller fields are exposed. Email and other account data are
// intentionally omitted; verificationStatus is backend-managed and normalized
// during serialization.
const LISTING_OWNER_FIELDS = "name phone verificationStatus";

/**
 * Public visibility:
 * - Legacy listings (no pricingModel) keep the historical rule: every status
 *   except rejected/closed is publicly readable.
 * - POST_SALE_COMMISSION listings are public once approved.
 * - PREPAID listings stay hidden while pending/unpaid and after their
 *   100-day activation window expires.
 */
const publicVisibilityFilter = (now = new Date()) => ({
  status: { $nin: ["rejected", "closed"] },
  $or: [
    { pricingModel: { $nin: ["PREPAID", "POST_SALE_COMMISSION"] } },
    { pricingModel: "POST_SALE_COMMISSION", status: "approved" },
    {
      pricingModel: "PREPAID",
      status: "approved",
      expiresAt: { $gt: now },
    },
  ],
});

const resolveCategoryForAttributes = async (req, categoryId) => {
  const contextCategory = req.listingAttributeContext?.category;
  if (contextCategory && String(contextCategory._id) === String(categoryId)) {
    return contextCategory;
  }
  if (!categoryId) return null;
  try {
    return await Category.findById(categoryId);
  } catch {
    return null;
  }
};

const attributeErrorResponse = (req, res, errors) =>
  res.status(400).json({
    success: false,
    errors: errors.map((error) => ({
      param: error.param,
      msg: translate(req, error.key, error.key),
    })),
  });

const productPriceError = (value) => {
  const priceMinor = parseSarAmountToMinor(value);
  if (priceMinor === null) return "validation.number";
  if (priceMinor < MIN_PRODUCT_PRICE_MINOR) return "validation.priceMinimum";
  return null;
};

const DEFAULT_PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 50;

// Helper for pagination and sorting
function getPagination(req) {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(
    Math.max(parseInt(req.query.limit, 10) || DEFAULT_PAGE_SIZE, 1),
    MAX_PAGE_SIZE,
  );
  const skip = (page - 1) * limit;
  return { page, limit, skip };
}

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

exports.createListing = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty())
    return res
      .status(400)
      .json({ success: false, errors: validationErrors(req, errors) });

  try {
    const { title, description, price, condition, listingType, location, category, city } =
      req.body;
    const priceError = productPriceError(price);
    if (priceError) {
      return attributeErrorResponse(req, res, [
        { param: "price", key: priceError },
      ]);
    }
    if (!city || !String(city).trim()) {
      return attributeErrorResponse(req, res, [
        { param: "city", key: "validation.cityRequired" },
      ]);
    }
    if (!isValidSaudiCity(city)) {
      return attributeErrorResponse(req, res, [
        { param: "city", key: "validation.city" },
      ]);
    }
    const categoryDoc = await resolveCategoryForAttributes(req, category);
    const attributes = evaluateListingAttributes({
      category: categoryDoc,
      condition,
      animalType: req.body.animalType,
    });
    if (!attributes.valid) {
      return attributeErrorResponse(req, res, attributes.errors);
    }
    const locationDetails = evaluateLocationDetails({
      detailedAddress: req.body.detailedAddress,
      coordinates: req.body.coordinates,
      lat: req.body.lat,
      lng: req.body.lng,
    });
    if (!locationDetails.valid) {
      return attributeErrorResponse(req, res, locationDetails.errors);
    }

    const pricingModel =
      typeof req.body.pricingModel === "string"
        ? req.body.pricingModel.trim()
        : "";
    if (!pricingModel) {
      return attributeErrorResponse(req, res, [
        { param: "pricingModel", key: "validation.pricingModelRequired" },
      ]);
    }
    if (!isValidPricingModel(pricingModel)) {
      return attributeErrorResponse(req, res, [
        { param: "pricingModel", key: "validation.pricingModelInvalid" },
      ]);
    }
    const amanahAcknowledged =
      req.body.amanahAcknowledged === true ||
      req.body.amanahAcknowledged === "true" ||
      req.body.amanahAcknowledged === "1";
    if (
      pricingModel === "POST_SALE_COMMISSION" &&
      !amanahAcknowledged
    ) {
      return attributeErrorResponse(req, res, [
        { param: "amanahAcknowledged", key: "validation.amanahAckRequired" },
      ]);
    }

    const imageValidation = validateListingImages(req.files);
    if (!imageValidation.valid) {
      return attributeErrorResponse(req, res, [
        { param: "images", key: imageValidation.key },
      ]);
    }

    let savedImages = [];
    try {
      savedImages = await saveListingImages(req.files);
    } catch (err) {
      return next(err);
    }

    let listing;
    try {
      const now = new Date();
      const isPrepaid = pricingModel === "PREPAID";
      const isPostSale = pricingModel === "POST_SALE_COMMISSION";
      listing = await Listing.create({
        title,
        description,
        price,
        listingType,
        location,
        city: normalizeCityCode(city),
        category,
        images: savedImages,
        userId: req.user._id,
        pricingModel,
        status: isPrepaid ? "pending" : "approved",
        ...(isPrepaid
          ? { prepaidPricing: buildPrepaidPricingSnapshot() }
          : {}),
        ...(isPostSale
          ? {
              amanahAcknowledged: true,
              amanahAcknowledgedAt: now,
              amanahAcknowledgementVersion: AMANAH_ACKNOWLEDGEMENT_VERSION,
            }
          : {}),
        ...(locationDetails.values.detailedAddress !== undefined
          ? { detailedAddress: locationDetails.values.detailedAddress }
          : {}),
        ...(locationDetails.values.coordinates !== undefined
          ? { coordinates: locationDetails.values.coordinates }
          : {}),
        ...(attributes.isPet
          ? {
              animalType: attributes.values.animalType,
              ...(attributes.values.condition
                ? { condition: attributes.values.condition }
                : {}),
            }
          : { condition: attributes.values.condition }),
      });
    } catch (err) {
      await deleteListingImages(savedImages);
      return next(err);
    }

    const populatedListing = await Listing.findById(listing._id)
      .populate("category")
      .populate("userId", LISTING_OWNER_FIELDS);

    // Prepaid listings stay unpublished until a verified payment activates
    // them, so they are not announced as public new listings yet.
    if (listing.pricingModel !== "PREPAID") {
      const notification = await Notification.create({
        type: "new_listing",
        listing: listing._id,
        user: req.user._id,
        title: "New listing",
        message: `A new listing was created: ${listing.title}`,
      });

      const io = req.app.get("io");
      if (io) {
        io.to("admins").emit("adminNotification", notification);
        io.emit("newListing", {
          message: "New listing created",
          // Public broadcast: never leak owner-only pricing metadata.
          listing: serializeListingForViewer(populatedListing, null),
        });
      }
    }

    res.status(201).json({
      success: true,
      requiresPayment: listing.pricingModel === "PREPAID",
      data: serializeListingForViewer(populatedListing, req.user),
    });
  } catch (err) {
    next(err);
  }
};

exports.getListings = async (req, res, next) => {
  try {
    const { category, minPrice, maxPrice, location, condition, listingType, sort, search } =
      req.query;
    const filter = publicVisibilityFilter();

    if (category) filter.category = category;
    if (location) filter.location = location;
    if (condition) filter.condition = condition;
    if (listingType) filter.listingType = listingType;

    if (minPrice || maxPrice) {
      filter.price = {};
      if (minPrice) filter.price.$gte = Number(minPrice);
      if (maxPrice) filter.price.$lte = Number(maxPrice);
    }

    const searchText = typeof search === "string" ? search.trim() : "";
    if (searchText) {
      const match = { $regex: escapeRegex(searchText), $options: "i" };
      // Use $and: the visibility filter already owns the top-level $or.
      filter.$and = [
        {
          $or: [{ title: match }, { description: match }, { location: match }],
        },
      ];
    }

    const { skip, limit, page } = getPagination(req);
    // _id breaks ties so equal values keep a stable order across pages.
    let sortObj = { createdAt: -1, _id: -1 };
    if (sort === "price-asc") sortObj = { price: 1, _id: -1 };
    if (sort === "price-desc") sortObj = { price: -1, _id: -1 };

    const total = await Listing.countDocuments(filter);
    const listings = await Listing.find(filter)
      .populate("category")
      .populate("userId", LISTING_OWNER_FIELDS)
      .sort(sortObj)
      .skip(skip)
      .limit(limit);

    res.json({
      success: true,
      data: serializeListingsForViewer(listings, req.user),
      pagination: { total, page, limit },
    });
  } catch (err) {
    next(err);
  }
};

exports.getListing = async (req, res, next) => {
  try {
    const listing = await Listing.findOne({
      _id: req.params.id,
      ...publicVisibilityFilter(),
    })
      .populate("category")
      .populate("userId", LISTING_OWNER_FIELDS);

    if (!listing) {
      return res
        .status(404)
        .json({ success: false, message: "Listing not found" });
    }

    res.json({
      success: true,
      data: serializeListingForViewer(listing, req.user),
    });
  } catch (err) {
    next(err);
  }
};

exports.updateListing = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty())
    return res
      .status(400)
      .json({ success: false, errors: validationErrors(req, errors) });

  try {
    if (req.body.price !== undefined) {
      const priceError = productPriceError(req.body.price);
      if (priceError) {
        return attributeErrorResponse(req, res, [
          { param: "price", key: priceError },
        ]);
      }
    }

    const listing = await Listing.findById(req.params.id);
    if (!listing) {
      return res
        .status(404)
        .json({ success: false, message: "Listing not found" });
    }

    if (
      listing.userId.toString() !== req.user._id.toString() &&
      req.user.role !== "admin"
    ) {
      return res
        .status(403)
        .json({ success: false, message: "Not authorized" });
    }

    if (listing.status === "closed") {
      return res.status(409).json({
        success: false,
        code: "LISTING_CLOSED",
        message: translate(
          req,
          "closure.closedLocked",
          "Closed listings cannot be modified or deleted to preserve commission and payment records",
        ),
      });
    }

    if (
      req.body.pricingModel !== undefined &&
      String(req.body.pricingModel).trim() !== String(listing.pricingModel || "")
    ) {
      return res.status(409).json({
        success: false,
        code: "PRICING_MODEL_IMMUTABLE",
        message: translate(
          req,
          "pricing.modelImmutable",
          "The pricing option cannot be changed after the listing is created",
        ),
      });
    }

    const imageValidation = validateListingImages(req.files);
    if (!imageValidation.valid) {
      return attributeErrorResponse(req, res, [
        { param: "images", key: imageValidation.key },
      ]);
    }

    const nextCategoryId =
      req.body.category !== undefined ? req.body.category : listing.category;
    const categoryDoc = await resolveCategoryForAttributes(req, nextCategoryId);
    const effectiveCondition =
      req.body.condition !== undefined
        ? req.body.condition
        : listing.condition;
    const effectiveAnimalType =
      req.body.animalType !== undefined
        ? req.body.animalType
        : listing.animalType;
    const attributes = evaluateListingAttributes({
      category: categoryDoc,
      condition: effectiveCondition,
      animalType: effectiveAnimalType,
    });
    if (!attributes.valid) {
      return attributeErrorResponse(req, res, attributes.errors);
    }

    const updatableFields = [
      "title",
      "description",
      "price",
      "category",
      "listingType",
      "location",
    ];
    for (const field of updatableFields) {
      if (req.body[field] !== undefined) {
        listing[field] = req.body[field];
      }
    }
    if (attributes.isPet) {
      listing.animalType = attributes.values.animalType;
      listing.condition = attributes.values.condition;
    } else {
      listing.condition = attributes.values.condition;
      listing.animalType = undefined;
    }
    if (req.body.city !== undefined) {
      if (!req.body.city || !String(req.body.city).trim()) {
        return attributeErrorResponse(req, res, [
          { param: "city", key: "validation.cityRequired" },
        ]);
      }
      if (!isValidSaudiCity(req.body.city)) {
        return attributeErrorResponse(req, res, [
          { param: "city", key: "validation.city" },
        ]);
      }
      listing.city = normalizeCityCode(req.body.city);
    }

    const hasAddressInput = req.body.detailedAddress !== undefined;
    const hasCoordinateInput =
      req.body.coordinates !== undefined ||
      req.body.lat !== undefined ||
      req.body.lng !== undefined;
    if (hasAddressInput || hasCoordinateInput) {
      const locationDetails = evaluateLocationDetails({
        detailedAddress: hasAddressInput
          ? req.body.detailedAddress
          : undefined,
        coordinates: hasCoordinateInput ? req.body.coordinates : undefined,
        lat: hasCoordinateInput ? req.body.lat : undefined,
        lng: hasCoordinateInput ? req.body.lng : undefined,
      });
      if (!locationDetails.valid) {
        return attributeErrorResponse(req, res, locationDetails.errors);
      }
      if (hasAddressInput) {
        listing.detailedAddress = locationDetails.values.detailedAddress;
      }
      if (hasCoordinateInput) {
        listing.coordinates = locationDetails.values.coordinates;
      }
    }

    if (req.body.status !== undefined) {
      // Never allow a listing owner to change moderation status.
      delete req.body.status;
    }

    let savedImages = [];
    if (req.files && req.files.length > 0) {
      try {
        savedImages = await saveListingImages(req.files);
      } catch (err) {
        return next(err);
      }
      listing.images = savedImages;
    }

    try {
      await listing.save();
    } catch (err) {
      await deleteListingImages(savedImages);
      return next(err);
    }
    const updatedListing = await Listing.findById(listing._id)
      .populate("category")
      .populate("userId", LISTING_OWNER_FIELDS);

    res.json({
      success: true,
      data: serializeListingForViewer(updatedListing, req.user),
    });
  } catch (err) {
    next(err);
  }
};

exports.deleteListing = async (req, res, next) => {
  try {
    const listing = await Listing.findById(req.params.id);
    if (!listing) {
      return res
        .status(404)
        .json({ success: false, message: "Listing not found" });
    }

    if (
      listing.userId.toString() !== req.user._id.toString() &&
      req.user.role !== "admin"
    ) {
      return res
        .status(403)
        .json({ success: false, message: "Not authorized" });
    }

    if (listing.status === "closed") {
      return res.status(409).json({
        success: false,
        code: "LISTING_CLOSED",
        message: translate(
          req,
          "closure.closedLocked",
          "Closed listings cannot be modified or deleted to preserve commission and payment records",
        ),
      });
    }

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
