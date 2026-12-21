const crypto = require("crypto");

const OTP_LENGTH = 6;
const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

/** Generate a cryptographically secure 6-digit numeric OTP. */
const generateOtp = () =>
  String(crypto.randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, "0");

const resolveOtpSecret = (secret) => {
  const value = secret || process.env.OTP_HASH_SECRET || process.env.JWT_SECRET;
  if (!value) {
    throw new Error("OTP hashing secret is not configured");
  }
  return value;
};

/** Hash an OTP with HMAC-SHA256 so only a derived value is stored at rest. */
const hashOtp = (otp, secret) =>
  crypto
    .createHmac("sha256", resolveOtpSecret(secret))
    .update(String(otp))
    .digest("hex");

/** Constant-time comparison of an OTP against its stored hash. */
const verifyOtpHash = (otp, storedHash, secret) => {
  if (!otp || !storedHash) return false;
  const computed = Buffer.from(hashOtp(otp, secret));
  const expected = Buffer.from(String(storedHash));
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
};

module.exports = {
  OTP_LENGTH,
  OTP_TTL_MS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_MAX_ATTEMPTS,
  generateOtp,
  hashOtp,
  verifyOtpHash,
};
