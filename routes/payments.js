const express = require("express");
const {
  handleMyFatoorahWebhook,
  verifyPayment,
} = require("../controllers/paymentController");
const { protect } = require("../middleware/auth");

const router = express.Router();

// MyFatoorah webhook v2 endpoint (verified by myfatoorah-signature HMAC).
router.post("/myfatoorah/webhook", handleMyFatoorahWebhook);

// Authenticated browser-return / refresh verification endpoint.
router.post("/verify", protect, verifyPayment);

module.exports = router;
