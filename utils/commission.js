const COMMISSION_CURRENCY = "SAR";

/**
 * Parse a positive integer amount in minor units (halalas).
 * Accepts safe positive integers and numeric strings without decimals.
 */
const parseAmountMinor = (value) => {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const numeric = Number(trimmed);
    return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
  }
  return null;
};

const formatAmountSar = (amountMinor) => {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) return null;
  return (amountMinor / 100).toFixed(2);
};

const serializeCommissionSetting = (doc) => {
  if (!doc) return null;
  const plain = typeof doc.toObject === "function" ? doc.toObject() : doc;
  return {
    id: plain._id ? String(plain._id) : undefined,
    amountMinor: plain.amountMinor,
    amountSar: formatAmountSar(plain.amountMinor),
    currency: plain.currency || COMMISSION_CURRENCY,
    version: plain.version,
    isActive: Boolean(plain.isActive),
    createdBy: plain.createdBy ? String(plain.createdBy) : undefined,
    createdAt: plain.createdAt || null,
    updatedAt: plain.updatedAt || null,
    deactivatedAt: plain.deactivatedAt || null,
  };
};

module.exports = {
  COMMISSION_CURRENCY,
  parseAmountMinor,
  formatAmountSar,
  serializeCommissionSetting,
};
