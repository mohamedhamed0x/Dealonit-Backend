const {
  ClosureError,
  serializeClosure,
  serializePayment,
} = require("../services/closureService");
const {
  PaymentError,
  processWebhook,
  verifyPayment: verifyPaymentService,
} = require("../services/paymentService");
const { translate } = require("../utils/i18n");
const { generateCorrelationId } = require("../utils/paymentLogger");

const sendPaymentError = (req, res, next, error) => {
  if (error instanceof PaymentError || error instanceof ClosureError) {
    return res.status(error.status).json({
      success: false,
      code: error.code,
      message: translate(req, error.key, error.message),
    });
  }
  return next(error);
};

const serializeListingSummary = (listing) =>
  listing
    ? {
        _id: String(listing._id),
        title: listing.title || "",
        status: listing.status || null,
        price: listing.price ?? null,
        pricingModel: listing.pricingModel || null,
        prepaidPricing: listing.prepaidPricing || null,
        activatedAt: listing.activatedAt || null,
        expiresAt: listing.expiresAt || null,
        prepaidPayment: listing.prepaidPayment
          ? String(listing.prepaidPayment)
          : null,
        amanahAcknowledged:
          typeof listing.amanahAcknowledged === "boolean"
            ? listing.amanahAcknowledged
            : null,
      }
    : null;

/**
 * POST /api/payments/myfatoorah/webhook
 * Public provider callback authenticated by the v2 HMAC signature.
 */
exports.handleMyFatoorahWebhook = async (req, res, next) => {
  const correlationId = generateCorrelationId();
  try {
    const result = await processWebhook(
      {
        body: req.body,
        signature: req.get("myfatoorah-signature"),
      },
      { correlationId },
    );
    if (result.ignored) {
      return res.status(200).json({
        success: true,
        ignored: true,
        reason: result.reason,
      });
    }
    return res.status(200).json({
      success: true,
      outcome: result.outcome,
      paymentStatus: result.payment?.status || null,
      closureStatus: result.closure?.status || null,
    });
  } catch (error) {
    return sendPaymentError(req, res, next, error);
  }
};

/**
 * POST /api/payments/verify
 * Authenticated owner/admin browser-return verification. Only lookup keys are
 * accepted; status/amount/currency are always retrieved from MyFatoorah.
 */
exports.verifyPayment = async (req, res, next) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const listingId = typeof body.listingId === "string" ? body.listingId.trim() : "";
  const providerPaymentId =
    typeof body.paymentId === "string" ? body.paymentId.trim() : "";
  const invoiceId =
    typeof body.invoiceId === "string" ? body.invoiceId.trim() : "";
  const correlationId = generateCorrelationId();
  try {
    const result = await verifyPaymentService(
      {
        listingId,
        providerPaymentId,
        invoiceId,
        userId: req.user._id,
        isAdmin: String(req.user.role || "").trim().toLowerCase() === "admin",
      },
      { correlationId },
    );
    return res.status(200).json({
      success: true,
      message: translate(
        req,
        "payment.verified",
        "Payment status verified",
      ),
      data: {
        outcome: result.outcome,
        closure: serializeClosure(result.closure),
        payment: serializePayment(result.payment),
        listing: serializeListingSummary(result.listing),
      },
    });
  } catch (error) {
    return sendPaymentError(req, res, next, error);
  }
};
