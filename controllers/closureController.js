const { validationResult } = require("express-validator");
const { translate, getLanguage, validationErrors } = require("../utils/i18n");
const {
  generateCorrelationId,
  defaultPaymentLogger,
} = require("../utils/paymentLogger");
const {
  ClosureError,
  closeWithoutPayment,
  initiateSaleClosure,
  initiatePrepaidPayment: initiatePrepaidPaymentService,
  getListingClosure: loadListingClosure,
  getListingPaymentState: loadListingPaymentState,
  serializeClosure,
  serializePayment,
} = require("../services/closureService");

const sendClosureError = (req, res, next, error) => {
  if (error instanceof ClosureError) {
    return res.status(error.status).json({
      success: false,
      code: error.code,
      message: translate(req, error.key, error.message),
    });
  }
  return next(error);
};

exports.closeListing = async (req, res, next) => {
  const correlationId = generateCorrelationId();
  const log = defaultPaymentLogger.child({
    correlationId,
    listingId: req.params.id ? String(req.params.id) : null,
    userId: req.user && req.user._id ? String(req.user._id) : null,
    paymentPurpose: "SALE_COMMISSION",
  });
  log.info("payment.request.controller_received", {
    stage: "request",
    requestedPaymentType: req.body && req.body.sold === true ? "SALE_CLOSURE_PAID" : "SALE_CLOSURE",
    listingId: req.params.id ? String(req.params.id) : null,
  });
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    const list = validationErrors(req, errors);
    log.error("payment.request.validation.failed", {
      stage: "validation",
      success: false,
      errorCode: "VALIDATION_FAILED",
      errorMessage: list.map((item) => item.msg).join("; ").slice(0, 500),
    });
    return res
      .status(400)
      .json({ success: false, errors: list });
  }

  const sold = req.body.sold;
  if (typeof sold !== "boolean") {
    log.error("payment.request.validation.failed", {
      stage: "validation",
      success: false,
      errorCode: "VALIDATION_FAILED",
      errorMessage: "sold must be a boolean",
    });
    return res.status(400).json({
      success: false,
      errors: [
        {
          param: "sold",
          msg: translate(
            req,
            "validation.closureSoldRequired",
            "Please specify whether the advertisement was sold",
          ),
        },
      ],
    });
  }
  log.info("payment.request.validation.completed", {
    stage: "validation",
    success: true,
    sold,
  });

  try {
    if (sold === false) {
      const result = await closeWithoutPayment(
        {
          listingId: req.params.id,
          userId: req.user._id,
        },
        { correlationId },
      );
      return res.json({
        success: true,
        message: translate(
          req,
          "closure.closedSuccess",
          "Advertisement closed successfully",
        ),
        data: {
          closure: serializeClosure(result.closure),
          listing: {
            _id: String(result.listing._id),
            status: result.listing.status,
          },
        },
      });
    }

    const result = await initiateSaleClosure(
      {
        listingId: req.params.id,
        userId: req.user._id,
        language: getLanguage(req),
        salePrice: req.body.salePrice,
        saleConfirmed: req.body.saleConfirmed === true,
        payer: {
          name: req.user.name,
          email: req.user.email,
        },
      },
      { correlationId },
    );
    if (result.paymentRequired === false) {
      return res.json({
        success: true,
        paymentRequired: false,
        message: translate(
          req,
          "closure.closedSuccess",
          "Advertisement closed successfully",
        ),
        data: {
          closure: serializeClosure(result.closure),
          payment: null,
          listing: {
            _id: String(result.listing._id),
            status: result.listing.status,
            pricingModel: result.listing.pricingModel || null,
          },
          paymentRequired: false,
        },
      });
    }
    return res.status(201).json({
      success: true,
      message: translate(
        req,
        "closure.soldSuccess",
        "Payment request created to close the advertisement",
      ),
      data: {
        closure: serializeClosure(result.closure),
        payment: serializePayment(result.payment),
        listing: {
          _id: String(result.listing._id),
          status: result.listing.status,
          pricingModel: result.listing.pricingModel || null,
        },
        paymentRequired: true,
      },
    });
  } catch (error) {
    return sendClosureError(req, res, next, error);
  }
};

exports.initiatePrepaidPayment = async (req, res, next) => {
  const correlationId = generateCorrelationId();
  const log = defaultPaymentLogger.child({
    correlationId,
    listingId: req.params.id ? String(req.params.id) : null,
    userId: req.user && req.user._id ? String(req.user._id) : null,
    paymentPurpose: "LISTING_ACTIVATION",
    pricingModel: "PREPAID",
  });
  log.info("payment.request.controller_received", {
    stage: "request",
    requestedPaymentType: "LISTING_ACTIVATION",
    listingId: req.params.id ? String(req.params.id) : null,
  });
  try {
    const result = await initiatePrepaidPaymentService(
      {
        listingId: req.params.id,
        userId: req.user._id,
        language: getLanguage(req),
        payer: {
          name: req.user.name,
          email: req.user.email,
        },
      },
      { correlationId },
    );
    return res.status(result.reused ? 200 : 201).json({
      success: true,
      reused: Boolean(result.reused),
      message: translate(
        req,
        "payment.prepaidPaymentCreated",
        "Prepaid listing payment is ready",
      ),
      data: {
        listing: serializePaymentListing(result.listing),
        closure: null,
        payment: serializePayment(result.payment),
      },
    });
  } catch (error) {
    return sendClosureError(req, res, next, error);
  }
};

const serializePaymentListing = (listing) =>
  listing
    ? {
        _id: String(listing._id),
        title: listing.title || "",
        status: listing.status || null,
        price: listing.price ?? null,
        pricingModel: listing.pricingModel || null,
        prepaidPricing: listing.prepaidPricing || null,
        amanahAcknowledged:
          typeof listing.amanahAcknowledged === "boolean"
            ? listing.amanahAcknowledged
            : null,
        activatedAt: listing.activatedAt || null,
        expiresAt: listing.expiresAt || null,
        prepaidPayment: listing.prepaidPayment
          ? String(listing.prepaidPayment)
          : null,
      }
    : null;

exports.getListingPaymentState = async (req, res, next) => {
  try {
    const result = await loadListingPaymentState({
      listingId: req.params.id,
      userId: req.user._id,
      isAdmin: String(req.user.role || "").toLowerCase() === "admin",
    });
    return res.json({
      success: true,
      data: {
        closure: serializeClosure(result.closure),
        payment: serializePayment(result.payment),
        listing: serializePaymentListing(result.listing),
      },
    });
  } catch (error) {
    return sendClosureError(req, res, next, error);
  }
};

exports.getListingClosure = async (req, res, next) => {
  try {
    const result = await loadListingClosure({
      listingId: req.params.id,
      userId: req.user._id,
      isAdmin: String(req.user.role || "").toLowerCase() === "admin",
    });
    return res.json({
      success: true,
      data: {
        closure: serializeClosure(result.closure),
        payment: serializePayment(result.payment),
        listing: serializePaymentListing(result.listing),
      },
    });
  } catch (error) {
    return sendClosureError(req, res, next, error);
  }
};
