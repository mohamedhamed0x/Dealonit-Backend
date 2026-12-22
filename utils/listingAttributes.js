const ANIMAL_TYPES = Object.freeze([
  "cat",
  "dog",
  "bird",
  "fish",
  "rabbit",
  "horse",
  "sheep",
  "goat",
  "camel",
  "other",
]);

const STANDARD_CONDITIONS = Object.freeze(["new", "used"]);
const PET_CONDITIONS = Object.freeze(["trained", "untrained"]);
const LISTING_CONDITIONS = Object.freeze([
  ...STANDARD_CONDITIONS,
  ...PET_CONDITIONS,
]);

const normalizeText = (value) =>
  String(value || "")
    .replace(/[\u064B-\u0652\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[ؤ]/g, "و")
    .replace(/[ئ]/g, "ي")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

const normalizeAnimalType = (value) =>
  String(value || "")
    .trim()
    .toLowerCase();

const normalizeCondition = (value) =>
  String(value || "")
    .trim()
    .toLowerCase();

/**
 * Detect whether a Category document represents the Pets category using
 * bilingual names, legacy name, and slug. Works even if only one field exists.
 */
const isPetCategory = (category) => {
  if (!category) return false;
  const variants = [
    category.nameEn,
    category.nameAr,
    category.name,
    category.slug,
  ]
    .map(normalizeText)
    .filter(Boolean);

  return variants.some((value) => {
    if (/\bpets?\b/.test(value)) return true;
    if (/\banimals?\b/.test(value)) return true;
    if (value.includes("حيوان")) return true;
    if (value.includes("اليفه")) return true;
    return false;
  });
};

const isValidAnimalType = (value) =>
  ANIMAL_TYPES.includes(normalizeAnimalType(value));

const isValidStandardCondition = (value) =>
  STANDARD_CONDITIONS.includes(normalizeCondition(value));

const isValidPetCondition = (value) =>
  PET_CONDITIONS.includes(normalizeCondition(value));

const isValidCondition = (value) =>
  LISTING_CONDITIONS.includes(normalizeCondition(value));

const isValidConditionForCategory = (value, isPet) =>
  isPet ? isValidPetCondition(value) : isValidStandardCondition(value);

/**
 * Validate listing attributes based on the effective category.
 * Pets require a valid animalType; their optional condition must be
 * trained/untrained (legacy pet listings without a condition stay valid).
 * Non-pets require a standard new/used condition and clear animalType.
 */
const evaluateListingAttributes = ({ category, condition, animalType } = {}) => {
  const isPet = isPetCategory(category);
  if (isPet) {
    const normalizedAnimalType = normalizeAnimalType(animalType);
    if (!isValidAnimalType(normalizedAnimalType)) {
      return {
        valid: false,
        isPet: true,
        errors: [{ param: "animalType", key: "validation.animalType" }],
        values: { animalType: undefined, condition: undefined },
      };
    }
    const normalizedCondition = normalizeCondition(condition);
    if (normalizedCondition && !isValidPetCondition(normalizedCondition)) {
      return {
        valid: false,
        isPet: true,
        errors: [{ param: "condition", key: "validation.petCondition" }],
        values: { animalType: undefined, condition: undefined },
      };
    }
    return {
      valid: true,
      isPet: true,
      errors: [],
      values: {
        animalType: normalizedAnimalType,
        condition: normalizedCondition || undefined,
      },
    };
  }

  const normalizedCondition = normalizeCondition(condition);
  if (!normalizedCondition) {
    return {
      valid: false,
      isPet: false,
      errors: [{ param: "condition", key: "validation.conditionRequired" }],
      values: { animalType: undefined, condition: undefined },
    };
  }
  if (!isValidStandardCondition(normalizedCondition)) {
    return {
      valid: false,
      isPet: false,
      errors: [{ param: "condition", key: "validation.condition" }],
      values: { animalType: undefined, condition: undefined },
    };
  }
  return {
    valid: true,
    isPet: false,
    errors: [],
    values: { animalType: undefined, condition: normalizedCondition },
  };
};

module.exports = {
  ANIMAL_TYPES,
  STANDARD_CONDITIONS,
  PET_CONDITIONS,
  LISTING_CONDITIONS,
  normalizeText,
  normalizeAnimalType,
  normalizeCondition,
  isPetCategory,
  isValidAnimalType,
  isValidCondition,
  isValidStandardCondition,
  isValidPetCondition,
  isValidConditionForCategory,
  evaluateListingAttributes,
};
