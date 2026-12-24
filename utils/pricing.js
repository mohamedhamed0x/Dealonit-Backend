/**
 * Advertisement pricing rules for DealOnIt.
 *
 * All amounts are stored as integer minor units (halalas) in SAR. No floating
 * point arithmetic is used for calculations.
 *
 * PREPAID:
 *   base 100.00 SAR + 15% VAT 15.00 SAR = 115.00 SAR total
 *   90 paid days + 10 free days = 100 active days from verified activation
 *   no closing commission (even when the listing is sold).
 *
 * POST_SALE_COMMISSION (Amanah):
 *   zero upfront payment
 *   1% of the actual selling price declared by the seller at sold closure
 *   raw commissionMinor = half-up rounding of salePriceMinor / 100
 *   payable commissionMinor = max(100 halalas = 1.00 SAR, raw commission)
 *   The 1.00 SAR minimum applies only to this 1% post-sale commission option.
 *
 * Product listings require a minimum advertised price of 1000 halalas = 10 SAR.
 */

const PRICING_MODELS = Object.freeze(["PREPAID", "POST_SALE_COMMISSION"]);
const PRICING_CURRENCY = "SAR";

const MIN_PRODUCT_PRICE_MINOR = 1000;
const MIN_POST_SALE_COMMISSION_MINOR = 100;

const PREPAID_BASE_AMOUNT_MINOR = 10000;
const PREPAID_VAT_RATE_PERCENT = 15;
const PREPAID_VAT_AMOUNT_MINOR = 1500;
const PREPAID_TOTAL_AMOUNT_MINOR = 11500;
const PREPAID_PAID_DAYS = 90;
const PREPAID_FREE_DAYS = 10;
const PREPAID_TOTAL_DAYS = 100;

const POST_SALE_COMMISSION_RATE_PERCENT = 1;

const AMANAH_ACKNOWLEDGEMENT_VERSION = "amanah-v1";
const DAY_MS = 24 * 60 * 60 * 1000;

const buildPrepaidPricingSnapshot = () =>
  Object.freeze({
    baseAmountMinor: PREPAID_BASE_AMOUNT_MINOR,
    vatRatePercent: PREPAID_VAT_RATE_PERCENT,
    vatAmountMinor: PREPAID_VAT_AMOUNT_MINOR,
    totalAmountMinor: PREPAID_TOTAL_AMOUNT_MINOR,
    currency: PRICING_CURRENCY,
    paidDays: PREPAID_PAID_DAYS,
    freeDays: PREPAID_FREE_DAYS,
    totalDays: PREPAID_TOTAL_DAYS,
  });

const isValidPricingModel = (value) =>
  typeof value === "string" && PRICING_MODELS.includes(value);

/**
 * Parse a positive SAR amount (up to two decimal places) into integer halalas.
 * Returns null for zero, negative, non-numeric, or over-precision input.
 */
const parseSarAmountToMinor = (value) => {
  let text;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    text = String(value);
  } else if (typeof value === "string") {
    text = value.trim();
  } else {
    return null;
  }
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [wholePart, fractionPart = ""] = text.split(".");
  const whole = Number(wholePart);
  const fraction = Number((fractionPart + "00").slice(0, 2));
  const minor = whole * 100 + fraction;
  if (!Number.isSafeInteger(minor) || minor <= 0) return null;
  return minor;
};

/**
 * Product prices must parse as positive SAR with at most two decimals and be
 * at least the 10 SAR minimum.
 */
const isValidProductPrice = (value) => {
  const priceMinor = parseSarAmountToMinor(value);
  return priceMinor !== null && priceMinor >= MIN_PRODUCT_PRICE_MINOR;
};

const computeRawPostSaleCommissionMinor = (salePriceMinor) => {
  if (!Number.isSafeInteger(salePriceMinor) || salePriceMinor <= 0) {
    return null;
  }
  const rawCommissionMinor = Math.floor((salePriceMinor + 50) / 100);
  return Number.isSafeInteger(rawCommissionMinor) ? rawCommissionMinor : null;
};

/**
 * Payable 1% post-sale commission in halalas:
 *   raw = floor((salePriceMinor + 50) / 100)
 *   payable = max(100, raw)
 * Returns null when the sale price is invalid.
 */
const computePostSaleCommissionMinor = (salePriceMinor) => {
  const rawCommissionMinor = computeRawPostSaleCommissionMinor(salePriceMinor);
  if (rawCommissionMinor === null) return null;
  return Math.max(MIN_POST_SALE_COMMISSION_MINOR, rawCommissionMinor);
};

/**
 * Full post-sale commission breakdown. `minimumCommissionApplied` is true only
 * when the rounded 1% raw commission is below 100 halalas and is clamped to the
 * 1.00 SAR minimum. A raw commission that equals exactly 100 halalas (1.00 SAR)
 * is displayed normally without the minimum-applied flag.
 */
const calculatePostSaleCommissionFromMinor = (salePriceMinor) => {
  const rawCommissionAmountMinor =
    computeRawPostSaleCommissionMinor(salePriceMinor);
  if (rawCommissionAmountMinor === null) return null;
  return {
    salePriceMinor,
    commissionRatePercent: POST_SALE_COMMISSION_RATE_PERCENT,
    rawCommissionAmountMinor,
    commissionAmountMinor: Math.max(
      MIN_POST_SALE_COMMISSION_MINOR,
      rawCommissionAmountMinor,
    ),
    minimumCommissionApplied:
      rawCommissionAmountMinor < MIN_POST_SALE_COMMISSION_MINOR,
    currency: PRICING_CURRENCY,
  };
};

const calculatePostSaleCommission = (salePriceInput) => {
  const salePriceMinor = parseSarAmountToMinor(salePriceInput);
  if (salePriceMinor === null) return null;
  return calculatePostSaleCommissionFromMinor(salePriceMinor);
};

const computePrepaidExpiryDate = (activatedAt) => {
  const start = activatedAt instanceof Date ? activatedAt : new Date(activatedAt);
  if (Number.isNaN(start.getTime())) return null;
  return new Date(start.getTime() + PREPAID_TOTAL_DAYS * DAY_MS);
};

const isPrepaidListingExpired = (listing, now = new Date()) => {
  if (!listing || listing.pricingModel !== "PREPAID") return false;
  if (!listing.expiresAt) return false;
  const expiry = listing.expiresAt instanceof Date
    ? listing.expiresAt
    : new Date(listing.expiresAt);
  if (Number.isNaN(expiry.getTime())) return false;
  return expiry.getTime() <= now.getTime();
};

const formatMinorAsSar = (amountMinor) => {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) return null;
  const whole = Math.floor(amountMinor / 100);
  const fraction = String(amountMinor % 100).padStart(2, "0");
  return `${whole}.${fraction}`;
};

module.exports = {
  PRICING_MODELS,
  PRICING_CURRENCY,
  MIN_PRODUCT_PRICE_MINOR,
  MIN_POST_SALE_COMMISSION_MINOR,
  PREPAID_BASE_AMOUNT_MINOR,
  PREPAID_VAT_RATE_PERCENT,
  PREPAID_VAT_AMOUNT_MINOR,
  PREPAID_TOTAL_AMOUNT_MINOR,
  PREPAID_PAID_DAYS,
  PREPAID_FREE_DAYS,
  PREPAID_TOTAL_DAYS,
  POST_SALE_COMMISSION_RATE_PERCENT,
  AMANAH_ACKNOWLEDGEMENT_VERSION,
  DAY_MS,
  buildPrepaidPricingSnapshot,
  isValidPricingModel,
  isValidProductPrice,
  parseSarAmountToMinor,
  computePostSaleCommissionMinor,
  calculatePostSaleCommissionFromMinor,
  calculatePostSaleCommission,
  computePrepaidExpiryDate,
  isPrepaidListingExpired,
  formatMinorAsSar,
};
