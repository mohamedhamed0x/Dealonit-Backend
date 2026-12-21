const test = require("node:test");
const assert = require("node:assert/strict");
const {
  SAUDI_CITIES,
  CITY_CODES,
  normalizeCityCode,
  isValidSaudiCity,
  getSaudiCity,
  getSaudiCityName,
} = require("../utils/saudiCities");

test("Saudi city list has unique stable codes and bilingual names", () => {
  assert.ok(SAUDI_CITIES.length >= 15);
  const codes = new Set();
  for (const city of SAUDI_CITIES) {
    assert.match(city.code, /^[a-z_]+$/);
    assert.ok(city.nameAr.length > 0);
    assert.ok(city.nameEn.length > 0);
    assert.equal(codes.has(city.code), false);
    codes.add(city.code);
  }
  assert.equal(Object.isFrozen(SAUDI_CITIES), true);
  assert.equal(CITY_CODES.length, SAUDI_CITIES.length);
});

test("isValidSaudiCity accepts known codes case-insensitively and trimmed", () => {
  assert.equal(isValidSaudiCity("riyadh"), true);
  assert.equal(isValidSaudiCity("  RIYADH "), true);
  assert.equal(isValidSaudiCity("jeddah"), true);
  assert.equal(isValidSaudiCity("khamis_mushait"), true);
  assert.equal(normalizeCityCode("  Makkah "), "makkah");
});

test("isValidSaudiCity rejects missing, unknown and Arabic-name input values", () => {
  assert.equal(isValidSaudiCity(""), false);
  assert.equal(isValidSaudiCity(null), false);
  assert.equal(isValidSaudiCity(undefined), false);
  assert.equal(isValidSaudiCity("atlantis"), false);
  assert.equal(isValidSaudiCity("الرياض"), false);
});

test("getSaudiCity and getSaudiCityName return localized names", () => {
  assert.deepEqual(getSaudiCity("riyadh"), {
    code: "riyadh",
    nameAr: "الرياض",
    nameEn: "Riyadh",
  });
  assert.equal(getSaudiCity("unknown"), null);
  assert.equal(getSaudiCityName("riyadh", "ar"), "الرياض");
  assert.equal(getSaudiCityName("riyadh", "en"), "Riyadh");
  assert.equal(getSaudiCityName("makkah", "ar"), "مكة المكرمة");
  assert.equal(getSaudiCityName("makkah", "en"), "Makkah");
  assert.equal(getSaudiCityName("unknown", "en"), "");
});
