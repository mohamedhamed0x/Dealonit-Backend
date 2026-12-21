const test = require("node:test");
const assert = require("node:assert/strict");
const {
  COMMISSION_CURRENCY,
  parseAmountMinor,
  formatAmountSar,
  serializeCommissionSetting,
} = require("../utils/commission");
const CommissionSetting = require("../models/CommissionSetting");

const VALID_USER_ID = "507f1f77bcf86cd799439011";

test("parseAmountMinor accepts positive safe integers and integer strings", () => {
  assert.equal(parseAmountMinor(1), 1);
  assert.equal(parseAmountMinor(5000), 5000);
  assert.equal(parseAmountMinor(" 7500 "), 7500);
  assert.equal(parseAmountMinor("1"), 1);
});

test("parseAmountMinor rejects missing, zero, negative, fractional and unsafe values", () => {
  assert.equal(parseAmountMinor(undefined), null);
  assert.equal(parseAmountMinor(null), null);
  assert.equal(parseAmountMinor(""), null);
  assert.equal(parseAmountMinor("   "), null);
  assert.equal(parseAmountMinor(0), 0 > 0 ? 0 : null);
  assert.equal(parseAmountMinor("0"), null);
  assert.equal(parseAmountMinor(-100), null);
  assert.equal(parseAmountMinor("-100"), null);
  assert.equal(parseAmountMinor(10.5), null);
  assert.equal(parseAmountMinor("10.5"), null);
  assert.equal(parseAmountMinor("1e3"), null);
  assert.equal(parseAmountMinor("abc"), null);
  assert.equal(parseAmountMinor(NaN), null);
  assert.equal(parseAmountMinor(Infinity), null);
  assert.equal(parseAmountMinor(Number.MAX_SAFE_INTEGER + 1), null);
  assert.equal(parseAmountMinor(true), null);
  assert.equal(parseAmountMinor({}), null);
});

test("formatAmountSar renders two-decimal SAR values from minor units", () => {
  assert.equal(COMMISSION_CURRENCY, "SAR");
  assert.equal(formatAmountSar(1), "0.01");
  assert.equal(formatAmountSar(50), "0.50");
  assert.equal(formatAmountSar(5000), "50.00");
  assert.equal(formatAmountSar(123456), "1234.56");
  assert.equal(formatAmountSar(0), "0.00");
  assert.equal(formatAmountSar(-1), null);
  assert.equal(formatAmountSar(10.5), null);
  assert.equal(formatAmountSar("5000"), null);
});

test("serializeCommissionSetting returns amountMinor, SAR formatting and audit fields", () => {
  const createdAt = new Date("2026-12-19T10:00:00Z");
  const serialized = serializeCommissionSetting({
    _id: "cs1",
    amountMinor: 5000,
    currency: "SAR",
    version: 2,
    isActive: true,
    createdBy: VALID_USER_ID,
    createdAt,
    updatedAt: createdAt,
    deactivatedAt: null,
  });
  assert.deepEqual(serialized, {
    id: "cs1",
    amountMinor: 5000,
    amountSar: "50.00",
    currency: "SAR",
    version: 2,
    isActive: true,
    createdBy: VALID_USER_ID,
    createdAt,
    updatedAt: createdAt,
    deactivatedAt: null,
  });
  assert.equal(serializeCommissionSetting(null), null);
});

test("CommissionSetting schema validates positive integer minor units, SAR and version", () => {
  const valid = new CommissionSetting({
    amountMinor: 5000,
    version: 1,
    createdBy: VALID_USER_ID,
  });
  assert.equal(valid.validateSync(), undefined);
  assert.equal(valid.currency, "SAR");
  assert.equal(valid.isActive, true);
  assert.equal(valid.deactivatedAt, null);

  const missingAmount = new CommissionSetting({
    version: 1,
    createdBy: VALID_USER_ID,
  });
  assert.ok(missingAmount.validateSync().errors.amountMinor);

  for (const badAmount of [0, -100, 10.5]) {
    const doc = new CommissionSetting({
      amountMinor: badAmount,
      version: 1,
      createdBy: VALID_USER_ID,
    });
    assert.ok(doc.validateSync().errors.amountMinor, `amount ${badAmount}`);
  }

  const badCurrency = new CommissionSetting({
    amountMinor: 5000,
    currency: "USD",
    version: 1,
    createdBy: VALID_USER_ID,
  });
  assert.ok(badCurrency.validateSync().errors.currency);

  for (const badVersion of [0, -1, 1.5]) {
    const doc = new CommissionSetting({
      amountMinor: 5000,
      version: badVersion,
      createdBy: VALID_USER_ID,
    });
    assert.ok(doc.validateSync().errors.version, `version ${badVersion}`);
  }

  const missingCreator = new CommissionSetting({
    amountMinor: 5000,
    version: 1,
  });
  assert.ok(missingCreator.validateSync().errors.createdBy);
});

test("CommissionSetting schema declares unique version and single-active partial index", () => {
  const indexes = CommissionSetting.schema.indexes();
  const versionIndex = indexes.find(([fields]) => fields.version === 1);
  assert.ok(versionIndex);
  assert.equal(versionIndex[1].unique, true);

  const activeIndex = indexes.find(([fields]) => fields.isActive === 1);
  assert.ok(activeIndex);
  assert.equal(activeIndex[1].unique, true);
  assert.deepEqual(activeIndex[1].partialFilterExpression, { isActive: true });
});
