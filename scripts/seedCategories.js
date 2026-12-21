const path = require("path");
const mongoose = require("mongoose");
const slugify = require("slugify");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const Category = require("../models/Category");

const COSMETICS_CATEGORY = Object.freeze({
  nameAr: "مستحضرات تجميل",
  nameEn: "Cosmetics",
  icon: "sparkles",
});

const normalizeCategoryName = (value) =>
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

const categoryNameVariants = (category) =>
  [category?.name, category?.nameAr, category?.nameEn]
    .map(normalizeCategoryName)
    .filter(Boolean);

const normalizeSlug = (value) =>
  String(value || "")
    .trim()
    .toLowerCase();

const buildCosmeticsCategory = (target = COSMETICS_CATEGORY) => ({
  name: target.nameEn || target.nameAr,
  nameAr: target.nameAr,
  nameEn: target.nameEn,
  slug: slugify(target.nameEn || target.nameAr || target.name, {
    lower: true,
  }),
  icon: target.icon,
  isActive: true,
});

const findMatchingCategory = (categories = [], target = COSMETICS_CATEGORY) => {
  const targetNames = categoryNameVariants(target);
  const targetSlug = normalizeSlug(
    slugify(target.nameEn || target.nameAr || target.name, { lower: true }),
  );

  if (targetNames.length === 0 && !targetSlug) return null;

  return (
    (Array.isArray(categories) ? categories : []).find((category) => {
      if (!category) return false;
      const existingNames = categoryNameVariants(category);
      if (existingNames.some((name) => targetNames.includes(name))) {
        return true;
      }
      return targetSlug && normalizeSlug(category.slug) === targetSlug;
    }) || null
  );
};

const planCosmeticsSeed = (categories = [], target = COSMETICS_CATEGORY) => {
  const existing = findMatchingCategory(categories, target);
  if (existing) {
    return { action: "exists", category: existing, document: null };
  }
  return {
    action: "create",
    category: null,
    document: buildCosmeticsCategory(target),
  };
};

const run = async ({
  mongooseInstance = mongoose,
  CategoryModel = Category,
  uri = process.env.MONGO_URI,
  logger = console,
  categories = COSMETICS_CATEGORY,
} = {}) => {
  if (!uri) {
    logger.error(
      "BLOCKED: MONGO_URI is not configured. Set MONGO_URI in dealOnIt-main/.env before running this seed script.",
    );
    return { status: "blocked" };
  }

  await mongooseInstance.connect(uri);
  try {
    const existingCategories = await CategoryModel.find({});
    const plan = planCosmeticsSeed(existingCategories, categories);
    if (plan.action === "exists") {
      logger.log(
        `Category already exists: ${plan.category.nameEn || plan.category.nameAr || plan.category.name}`,
      );
      return { status: "exists", category: plan.category };
    }

    try {
      const created = await CategoryModel.create(plan.document);
      logger.log(
        `Created category: ${created.nameEn} / ${created.nameAr} (${created.slug})`,
      );
      return { status: "created", category: created };
    } catch (error) {
      if (error?.code === 11000) {
        const raced = await CategoryModel.find({});
        const existing = findMatchingCategory(raced, categories);
        if (existing) {
          logger.log("Category already exists (created concurrently).");
          return { status: "exists", category: existing };
        }
      }
      throw error;
    }
  } finally {
    await mongooseInstance.disconnect();
  }
};

if (require.main === module) {
  run()
    .then((result) => {
      if (result.status === "blocked") process.exitCode = 1;
    })
    .catch((error) => {
      console.error("Category seeding failed:", error.message);
      process.exitCode = 1;
    });
}

module.exports = {
  COSMETICS_CATEGORY,
  normalizeCategoryName,
  categoryNameVariants,
  buildCosmeticsCategory,
  findMatchingCategory,
  planCosmeticsSeed,
  run,
};
