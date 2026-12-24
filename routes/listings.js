const express = require("express");
const { body } = require("express-validator");
const { listingImagesUpload } = require("../config/multer");
const Category = require("../models/Category");
const Listing = require("../models/Listing");
const {
  isPetCategory,
  isValidAnimalType,
  normalizeCondition,
  isValidStandardCondition,
  isValidPetCondition,
} = require("../utils/listingAttributes");
const { isValidSaudiCity } = require("../utils/saudiCities");
const {
  MAX_DETAILED_ADDRESS_LENGTH,
  evaluateLocationDetails,
} = require("../utils/locationDetails");
const {
  MIN_PRODUCT_PRICE_MINOR,
  parseSarAmountToMinor,
} = require("../utils/pricing");

const {
  createListing,
  getListings,
  getListing,
  updateListing,
  deleteListing,
} = require("../controllers/listingController");
const {
  closeListing,
  getListingClosure,
  getListingPaymentState,
  initiatePrepaidPayment,
} = require("../controllers/closureController");

const { protect, optionalProtect } = require("../middleware/auth");

const router = express.Router();

/**
 * Load the effective category (and existing listing on updates) so attribute
 * validators can apply Pets-specific rules without trusting client claims.
 */
const resolveAttributeContext = async (req, res, next) => {
  try {
    const existing =
      req.method === "PUT" ? await Listing.findById(req.params.id) : null;
    const categoryId =
      req.body.category !== undefined
        ? req.body.category
        : existing?.category || null;
    let category = null;
    if (categoryId) {
      try {
        category = await Category.findById(categoryId);
      } catch {
        category = null;
      }
    }
    req.listingAttributeContext = {
      category,
      existing,
      isPet: isPetCategory(category),
    };
    return next();
  } catch (err) {
    return next(err);
  }
};

const productPriceValidator = (value) => {
  const priceMinor = parseSarAmountToMinor(value);
  if (priceMinor === null) throw new Error("validation.number");
  if (priceMinor < MIN_PRODUCT_PRICE_MINOR) {
    throw new Error("validation.priceMinimum");
  }
  return true;
};

const locationDetailsValidators = [
  body("detailedAddress").custom((value) => {
    if (
      value !== undefined &&
      value !== null &&
      String(value).trim().length > MAX_DETAILED_ADDRESS_LENGTH
    ) {
      throw new Error("validation.addressTooLong");
    }
    return true;
  }),
  body("coordinates").custom((value, { req }) => {
    const result = evaluateLocationDetails({
      coordinates: req.body.coordinates,
      lat: req.body.lat,
      lng: req.body.lng,
    });
    const coordinateError = result.errors.find(
      (error) => error.param !== "detailedAddress",
    );
    if (coordinateError) throw new Error(coordinateError.key);
    return true;
  }),
];

const attributeValidators = [
  body("city").custom((value, { req }) => {
    if (value === undefined || value === null) {
      if (req.method === "POST") throw new Error("validation.cityRequired");
      return true;
    }
    if (!String(value).trim()) throw new Error("validation.cityRequired");
    if (!isValidSaudiCity(value)) throw new Error("validation.city");
    return true;
  }),
  body("animalType").custom((value, { req }) => {
    const context = req.listingAttributeContext || {};
    if (!context.isPet) return true;
    const effectiveValue =
      value !== undefined ? value : context.existing?.animalType;
    if (!isValidAnimalType(effectiveValue)) {
      throw new Error("validation.animalType");
    }
    return true;
  }),
  body("condition").custom((value, { req }) => {
    const context = req.listingAttributeContext || {};
    const effectiveValue =
      value !== undefined ? value : context.existing?.condition;
    const normalized = normalizeCondition(effectiveValue);
    if (context.isPet) {
      // Legacy pet listings may not have a condition yet; when a value is
      // supplied (or inherited) it must be a pet-specific value.
      if (!normalized) return true;
      if (!isValidPetCondition(normalized)) {
        throw new Error("validation.petCondition");
      }
      return true;
    }
    if (!normalized) {
      throw new Error("validation.conditionRequired");
    }
    if (!isValidStandardCondition(normalized)) {
      throw new Error("validation.condition");
    }
    return true;
  }),
];

router.post(
  "/",
  protect,
  listingImagesUpload,
  resolveAttributeContext,
  [
    body("title").notEmpty().withMessage("validation.required"),
    body("price").custom(productPriceValidator),
    body("category").notEmpty().withMessage("validation.required"),
    body("listingType")
      .isIn(["sale", "rent"])
      .withMessage("Listing type must be sale or rent"),
    ...locationDetailsValidators,
    ...attributeValidators,
  ],
  createListing,
);

router.get("/", optionalProtect, getListings);
router.get("/:id/payment-state", protect, getListingPaymentState);
router.post("/:id/prepaid-payment", protect, initiatePrepaidPayment);
router.get("/:id/closure", protect, getListingClosure);
router.post(
  "/:id/closure",
  protect,
  [
    body("sold")
      .custom((value) => typeof value === "boolean")
      .withMessage("validation.closureSoldRequired"),
  ],
  closeListing,
);
router.get("/:id", optionalProtect, getListing);

router.put(
  "/:id",
  protect,
  listingImagesUpload,
  resolveAttributeContext,
  [
    body("title").optional().notEmpty(),
    body("price").optional().custom(productPriceValidator),
    body("listingType")
      .optional()
      .isIn(["sale", "rent"])
      .withMessage("Listing type must be sale or rent"),
    ...locationDetailsValidators,
    ...attributeValidators,
  ],
  updateListing,
);

router.delete("/:id", protect, deleteListing);

module.exports = router;
