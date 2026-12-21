const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeSaudiPhone,
  isValidSaudiPhone,
  normalizeAndValidateSaudiPhone,
} = require("../utils/saudiPhone");

test("valid Saudi mobile numbers start with 05 and have 10 digits", () => {
  assert.equal(isValidSaudiPhone("0501234567"), true);
  assert.equal(isValidSaudiPhone("0598765432"), true);
  assert.equal(isValidSaudiPhone("0555555555"), true);
});

test("invalid prefixes and lengths are rejected", () => {
  assert.equal(isValidSaudiPhone("0601234567"), false);
  assert.equal(isValidSaudiPhone("501234567"), false);
  assert.equal(isValidSaudiPhone("05012345678"), false);
  assert.equal(isValidSaudiPhone("5012345678"), false);
  assert.equal(isValidSaudiPhone("050123456"), false);
  assert.equal(isValidSaudiPhone(""), false);
  assert.equal(isValidSaudiPhone(null), false);
  assert.equal(isValidSaudiPhone(undefined), false);
  assert.equal(isValidSaudiPhone(5012345678), false);
});

test("non-digit characters, spaces and +966 form are rejected", () => {
  assert.equal(isValidSaudiPhone("05a1234567"), false);
  assert.equal(isValidSaudiPhone("050-123-4567"), false);
  assert.equal(isValidSaudiPhone("050 123 4567"), false);
  assert.equal(isValidSaudiPhone("+966501234567"), false);
  assert.equal(isValidSaudiPhone("00966501234567"), false);
  assert.equal(isValidSaudiPhone(" 0501234567 "), false);
});

test("normalizeSaudiPhone trims only surrounding whitespace", () => {
  assert.equal(normalizeSaudiPhone(" 0501234567 "), "0501234567");
  assert.equal(normalizeSaudiPhone(null), "");
  assert.equal(normalizeAndValidateSaudiPhone(" 0501234567 "), true);
  assert.equal(normalizeAndValidateSaudiPhone(" 050 123 4567 "), false);
});
