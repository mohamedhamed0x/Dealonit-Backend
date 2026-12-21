const express = require("express");
const rateLimit = require("express-rate-limit");
const { body } = require("express-validator");
const {
  register,
  login,
  verifyOtp,
  resendOtp,
} = require("../controllers/authController");
const { translate } = require("../utils/i18n");

const router = express.Router();

router.post(
  "/register",
  [
    body("name").notEmpty().withMessage("validation.required"),
    body("email").isEmail().withMessage("validation.email"),
    body("password").isLength({ min: 6 }).withMessage("validation.password"),
    body("phone")
      .exists({ checkFalsy: true })
      .withMessage("validation.required")
      .bail()
      .isString()
      .withMessage("validation.phone")
      .bail()
      .trim()
      .matches(/^05\d{8}$/)
      .withMessage("validation.phone"),
  ],
  register,
);

router.post(
  "/login",
  [
    body("email").isEmail().withMessage("validation.email"),
    body("password").exists().withMessage("validation.required"),
  ],
  login,
);

const otpLimiter = (max) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) =>
      res.status(429).json({
        success: false,
        code: "RATE_LIMITED",
        message: translate(req, "auth.tooManyRequests", "Too many requests"),
      }),
  });

router.post(
  "/verify-otp",
  otpLimiter(10),
  [
    body("email").isEmail().withMessage("validation.email"),
    body("otp")
      .isString()
      .withMessage("validation.otp")
      .bail()
      .trim()
      .matches(/^\d{6}$/)
      .withMessage("validation.otp"),
  ],
  verifyOtp,
);

router.post(
  "/resend-otp",
  otpLimiter(5),
  [body("email").isEmail().withMessage("validation.email")],
  resendOtp,
);

module.exports = router;
