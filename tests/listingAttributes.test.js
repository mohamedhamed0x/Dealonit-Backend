const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ANIMAL_TYPES,
  LISTING_CONDITIONS,
  normalizeText,
  isPetCategory,
  isValidAnimalType,
  isValidCondition,
  evaluateListingAttributes,
} = require("../utils/listingAttributes");

test("isPetCategory detects bilingual pets categories across fields", () => {
  assert.equal(isPetCategory({ nameEn: "Pets", nameAr: "حيوانات" }), true);
  assert.equal(isPetCategory({ nameAr: "حيوانات أليفة" }), true);
  assert.equal(isPetCategory({ name: "Pet Supplies" }), true);
  assert.equal(isPetCategory({ nameEn: "pets & accessories" }), true);
  assert.equal(isPetCategory({ slug: "pets" }), true);
  assert.equal(isPetCategory({ nameAr: "الحيوانات" }), true);
  assert.equal(isPetCategory({ nameAr: "حيوانات", nameEn: "Animals" }), true);
});

test("isPetCategory ignores unrelated or missing categories", () => {
  assert.equal(isPetCategory(null), false);
  assert.equal(isPetCategory(undefined), false);
  assert.equal(isPetCategory({}), false);
  assert.equal(isPetCategory({ nameEn: "Cars", nameAr: "سيارات", slug: "cars" }), false);
  assert.equal(isPetCategory({ nameEn: "Fashion", nameAr: "أزياء", slug: "fashion" }), false);
  assert.equal(isPetCategory({ nameEn: "Petroleum", slug: "petroleum" }), false);
});

test("validators expose bounded animal types and conditions", () => {
  assert.ok(ANIMAL_TYPES.includes("cat"));
  assert.ok(ANIMAL_TYPES.includes("dog"));
  assert.ok(ANIMAL_TYPES.includes("other"));
  assert.equal(Object.isFrozen(ANIMAL_TYPES), true);
  assert.deepEqual([...LISTING_CONDITIONS], ["new", "used"]);
  assert.equal(isValidAnimalType("CAT"), true);
  assert.equal(isValidAnimalType(" dragon "), false);
  assert.equal(isValidCondition("NEW"), true);
  assert.equal(isValidCondition("broken"), false);
  assert.equal(normalizeText("  مستحضرات   تجميل "), "مستحضرات تجميل");
});

const petsCategory = { nameEn: "Pets", nameAr: "حيوانات أليفة", slug: "pets" };
const carsCategory = { nameEn: "Cars", nameAr: "سيارات", slug: "cars" };

test("pet listings require a valid animalType and clear condition", () => {
  const missing = evaluateListingAttributes({
    category: petsCategory,
    condition: "new",
    animalType: "",
  });
  assert.equal(missing.valid, false);
  assert.deepEqual(missing.errors, [
    { param: "animalType", key: "validation.animalType" },
  ]);

  const invalid = evaluateListingAttributes({
    category: petsCategory,
    animalType: "dragon",
  });
  assert.equal(invalid.valid, false);
  assert.equal(invalid.errors[0].param, "animalType");

  const valid = evaluateListingAttributes({
    category: petsCategory,
    condition: "new",
    animalType: "Cat",
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.isPet, true);
  assert.equal(valid.values.animalType, "cat");
  assert.equal(valid.values.condition, undefined);
});

test("non-pet listings require a valid condition and clear animalType", () => {
  const missing = evaluateListingAttributes({
    category: carsCategory,
    animalType: "cat",
  });
  assert.equal(missing.valid, false);
  assert.deepEqual(missing.errors, [
    { param: "condition", key: "validation.conditionRequired" },
  ]);

  const invalid = evaluateListingAttributes({
    category: carsCategory,
    condition: "broken",
  });
  assert.equal(invalid.valid, false);
  assert.deepEqual(invalid.errors, [
    { param: "condition", key: "validation.condition" },
  ]);

  const valid = evaluateListingAttributes({
    category: carsCategory,
    condition: "New",
    animalType: "cat",
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.isPet, false);
  assert.equal(valid.values.condition, "new");
  assert.equal(valid.values.animalType, undefined);
});

test("animal types are never coerced into condition values", () => {
  const result = evaluateListingAttributes({
    category: petsCategory,
    animalType: "new",
  });
  assert.equal(result.valid, false);
  assert.equal(result.values.condition, undefined);
});
