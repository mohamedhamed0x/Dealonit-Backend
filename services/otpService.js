const EmailOtp = require("../models/EmailOtp");
const {
  generateOtp,
  hashOtp,
  verifyOtpHash,
  OTP_TTL_MS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_MAX_ATTEMPTS,
} = require("../utils/otp");
const { sendOtpEmail } = require("./emailService");

class OtpError extends Error {
  constructor(key, status = 400, meta = {}) {
    super(key);
    this.name = "OtpError";
    this.key = key;
    this.status = status;
    Object.assign(this, meta);
  }
}

const mongoStore = {
  findByEmail(email, purpose) {
    return EmailOtp.findOne({ email, purpose }).lean();
  },
  save(record) {
    return EmailOtp.findOneAndUpdate(
      { email: record.email, purpose: record.purpose },
      record,
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean();
  },
  deleteByEmail(email, purpose) {
    return EmailOtp.deleteOne({ email, purpose });
  },
  incrementAttempts(email, purpose) {
    return EmailOtp.findOneAndUpdate(
      { email, purpose },
      { $inc: { attempts: 1 } },
      { new: true },
    ).lean();
  },
};

const defaultSecret = () => process.env.OTP_HASH_SECRET || process.env.JWT_SECRET;

/**
 * Generate and send a fresh registration OTP. Stores only the HMAC hash and
 * enforces the per-email resend cooldown. Invalidates any previous code.
 */
const issueOtp = async (
  { email, name = "", language = "en", purpose = "registration" },
  {
    store = mongoStore,
    emailSender = sendOtpEmail,
    now = () => new Date(),
    secret = defaultSecret(),
    cooldownMs = OTP_RESEND_COOLDOWN_MS,
    ttlMs = OTP_TTL_MS,
    maxAttempts = OTP_MAX_ATTEMPTS,
  } = {},
) => {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const nowDate = new Date(now());
  const existing = await store.findByEmail(normalizedEmail, purpose);

  if (existing?.lastSentAt) {
    const elapsed = nowDate.getTime() - new Date(existing.lastSentAt).getTime();
    if (elapsed < cooldownMs) {
      throw new OtpError("auth.otpResendCooldown", 429, {
        retryAfterSeconds: Math.ceil((cooldownMs - elapsed) / 1000),
      });
    }
  }

  const otp = generateOtp();
  const record = {
    email: normalizedEmail,
    purpose,
    otpHash: hashOtp(otp, secret),
    expiresAt: new Date(nowDate.getTime() + ttlMs),
    attempts: 0,
    maxAttempts,
    lastSentAt: nowDate,
    consumedAt: null,
  };

  await store.save(record);

  try {
    await emailSender({ to: normalizedEmail, otp, name, language });
  } catch (error) {
    await store.deleteByEmail(normalizedEmail, purpose);
    throw error;
  }

  return {
    email: normalizedEmail,
    expiresAt: record.expiresAt,
    cooldownSeconds: Math.ceil(cooldownMs / 1000),
  };
};

/**
 * Verify and consume an OTP. Enforces expiry, attempt limits, and single use.
 */
const verifyOtp = async (
  { email, otp, purpose = "registration" },
  {
    store = mongoStore,
    now = () => new Date(),
    secret = defaultSecret(),
    maxAttempts: configuredMaxAttempts = OTP_MAX_ATTEMPTS,
  } = {},
) => {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const record = await store.findByEmail(normalizedEmail, purpose);

  if (!record || record.consumedAt) {
    throw new OtpError("auth.otpInvalid", 400);
  }

  const nowMs = new Date(now()).getTime();
  if (new Date(record.expiresAt).getTime() <= nowMs) {
    await store.deleteByEmail(normalizedEmail, purpose);
    throw new OtpError("auth.otpExpired", 400);
  }

  const maxAttempts = record.maxAttempts || configuredMaxAttempts;
  if ((record.attempts || 0) >= maxAttempts) {
    throw new OtpError("auth.otpTooManyAttempts", 429);
  }

  if (!verifyOtpHash(String(otp || ""), record.otpHash, secret)) {
    const updated = await store.incrementAttempts(normalizedEmail, purpose);
    const attempts = updated?.attempts ?? (record.attempts || 0) + 1;
    if (attempts >= maxAttempts) {
      throw new OtpError("auth.otpTooManyAttempts", 429);
    }
    throw new OtpError("auth.otpInvalid", 400);
  }

  await store.deleteByEmail(normalizedEmail, purpose);
  return true;
};

module.exports = { OtpError, mongoStore, issueOtp, verifyOtp };
