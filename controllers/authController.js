const jwt = require("jsonwebtoken");
const { validationResult } = require("express-validator");
const User = require("../models/User");
const {
  validationErrors,
  translate,
  getLanguage,
} = require("../utils/i18n");
const { normalizeSaudiPhone } = require("../utils/saudiPhone");
const { issueOtp, verifyOtp: verifyOtpCode, OtpError } = require("../services/otpService");
const {
  EmailConfigurationError,
  EmailDeliveryError,
} = require("../services/emailService");

const generateToken = (id) => {
  return jwt.sign({ id }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || "7d",
  });
};

const isEmailDeliveryFailure = (err) =>
  err instanceof EmailConfigurationError || err instanceof EmailDeliveryError;

const otpErrorResponse = (req, res, err) => {
  const message = translate(req, err.key, err.key);
  return res.status(err.status || 400).json({
    success: false,
    code: err.key,
    message,
    ...(err.retryAfterSeconds
      ? { retryAfterSeconds: err.retryAfterSeconds }
      : {}),
  });
};

exports.register = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty())
    return res
      .status(400)
      .json({ success: false, errors: validationErrors(req, errors) });

  const { name, email, password, phone } = req.body;
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const normalizedPhone = normalizeSaudiPhone(phone);

  try {
    let user = await User.findOne({ email: normalizedEmail });
    if (user)
      return res.status(400).json({
        success: false,
        message: translate(req, "auth.userExists", "User already exists"),
      });

    user = await User.create({
      name,
      email: normalizedEmail,
      password,
      phone: normalizedPhone,
      emailVerified: false,
    });

    try {
      await issueOtp({
        email: normalizedEmail,
        name,
        language: getLanguage(req),
      });
    } catch (err) {
      await User.deleteOne({ _id: user._id });
      if (err instanceof OtpError) return otpErrorResponse(req, res, err);
      if (isEmailDeliveryFailure(err)) {
        return res.status(503).json({
          success: false,
          code: "EMAIL_UNAVAILABLE",
          message: translate(
            req,
            "auth.emailUnavailable",
            "Unable to send the verification code right now. Please try again later",
          ),
        });
      }
      throw err;
    }

    res.status(201).json({
      success: true,
      data: { email: normalizedEmail, requiresVerification: true },
      message: translate(
        req,
        "auth.otpSent",
        "A verification code has been sent to your email",
      ),
    });
  } catch (err) {
    next(err);
  }
};

exports.verifyOtp = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty())
    return res
      .status(400)
      .json({ success: false, errors: validationErrors(req, errors) });

  const normalizedEmail = String(req.body.email || "").trim().toLowerCase();
  const otp = String(req.body.otp || "").trim();

  try {
    const user = await User.findOne({ email: normalizedEmail });
    if (!user || user.emailVerified === true) {
      return res.status(400).json({
        success: false,
        code: "auth.otpInvalid",
        message: translate(req, "auth.otpInvalid", "The verification code is invalid"),
      });
    }

    try {
      await verifyOtpCode({ email: normalizedEmail, otp });
    } catch (err) {
      if (err instanceof OtpError) return otpErrorResponse(req, res, err);
      throw err;
    }

    user.emailVerified = true;
    user.emailVerifiedAt = new Date();
    await user.save();

    res.json({
      success: true,
      message: translate(
        req,
        "auth.emailVerified",
        "Your email has been verified successfully. You can now log in",
      ),
    });
  } catch (err) {
    next(err);
  }
};

exports.resendOtp = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty())
    return res
      .status(400)
      .json({ success: false, errors: validationErrors(req, errors) });

  const normalizedEmail = String(req.body.email || "").trim().toLowerCase();

  try {
    const user = await User.findOne({ email: normalizedEmail });
    // Generic response for unknown or already-verified accounts prevents
    // account enumeration and avoids sending unnecessary email.
    if (!user || user.emailVerified === true) {
      return res.json({
        success: true,
        message: translate(
          req,
          "auth.otpResent",
          "If the account requires verification, a new verification code has been sent to your email",
        ),
      });
    }

    try {
      await issueOtp({
        email: normalizedEmail,
        name: user.name,
        language: getLanguage(req),
      });
    } catch (err) {
      if (err instanceof OtpError) return otpErrorResponse(req, res, err);
      if (isEmailDeliveryFailure(err)) {
        return res.status(503).json({
          success: false,
          code: "EMAIL_UNAVAILABLE",
          message: translate(
            req,
            "auth.emailUnavailable",
            "Unable to send the verification code right now. Please try again later",
          ),
        });
      }
      throw err;
    }

    res.json({
      success: true,
      message: translate(
        req,
        "auth.otpResent",
        "If the account requires verification, a new verification code has been sent to your email",
      ),
    });
  } catch (err) {
    next(err);
  }
};

exports.login = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty())
    return res
      .status(400)
      .json({ success: false, errors: validationErrors(req, errors) });

  const { email, password } = req.body;
  const normalizedEmail = String(email || "")
    .trim()
    .toLowerCase();
  try {
    const user = await User.findOne({ email: normalizedEmail });
    if (!user)
      return res.status(400).json({
        success: false,
        message: translate(
          req,
          "auth.invalidCredentials",
          "Invalid credentials",
        ),
      });

    const isMatch = await user.matchPassword(password);
    if (!isMatch)
      return res.status(400).json({
        success: false,
        message: translate(
          req,
          "auth.invalidCredentials",
          "Invalid credentials",
        ),
      });

    if (user.emailVerified === false) {
      return res.status(403).json({
        success: false,
        code: "EMAIL_NOT_VERIFIED",
        message: translate(
          req,
          "auth.emailNotVerified",
          "Please verify your email address with the verification code before logging in",
        ),
      });
    }

    const token = generateToken(user._id);
    res.json({
      success: true,
      data: {
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: String(user.role || "")
            .trim()
            .toLowerCase(),
        },
        token,
      },
    });
  } catch (err) {
    next(err);
  }
};
