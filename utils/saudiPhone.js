const SAUDI_PHONE_PATTERN = /^05\d{8}$/;

/** Trim leading/trailing whitespace without otherwise rewriting the number. */
const normalizeSaudiPhone = (value) =>
  typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();

/** Strictly validate a Saudi mobile number in local `05XXXXXXXX` form. */
const isValidSaudiPhone = (value) =>
  typeof value === "string" && SAUDI_PHONE_PATTERN.test(value);

/** Trim then validate; used by routes/controllers before persistence. */
const normalizeAndValidateSaudiPhone = (value) =>
  isValidSaudiPhone(normalizeSaudiPhone(value));

module.exports = {
  SAUDI_PHONE_PATTERN,
  normalizeSaudiPhone,
  isValidSaudiPhone,
  normalizeAndValidateSaudiPhone,
};
