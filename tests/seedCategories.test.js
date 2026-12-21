const test = require("node:test");
const assert = require("node:assert/strict");
const {
  COSMETICS_CATEGORY,
  normalizeCategoryName,
  buildCosmeticsCategory,
  findMatchingCategory,
  planCosmeticsSeed,
  run,
} = require("../scripts/seedCategories");

test("buildCosmeticsCategory creates the canonical bilingual active category document", () => {
  const doc = buildCosmeticsCategory();
  assert.equal(doc.nameAr, "مستحضرات تجميل");
  assert.equal(doc.nameEn, "Cosmetics");
  assert.equal(doc.name, "Cosmetics");
  assert.equal(doc.slug, "cosmetics");
  assert.equal(doc.icon, "sparkles");
  assert.equal(doc.isActive, true);
});

test("planCosmeticsSeed creates one category when none exist", () => {
  const plan = planCosmeticsSeed([]);
  assert.equal(plan.action, "create");
  assert.deepEqual(plan.document, {
    name: "Cosmetics",
    nameAr: "مستحضرات تجميل",
    nameEn: "Cosmetics",
    slug: "cosmetics",
    icon: "sparkles",
    isActive: true,
  });
});

test("existing exact bilingual match is detected and left untouched", () => {
  const existing = {
    _id: "c1",
    name: "Cosmetics",
    nameAr: "مستحضرات تجميل",
    nameEn: "Cosmetics",
    slug: "cosmetics",
    icon: "tag",
    isActive: false,
  };
  const snapshot = { ...existing };
  const plan = planCosmeticsSeed([existing]);
  assert.equal(plan.action, "exists");
  assert.equal(plan.category, existing);
  assert.equal(plan.document, null);
  assert.deepEqual(existing, snapshot);
});

test("reversed Arabic/English names and legacy name-only matches are treated as duplicates", () => {
  const reversed = {
    name: "مستحضرات تجميل",
    nameAr: "Cosmetics",
    nameEn: "مستحضرات تجميل",
    slug: "other-slug",
  };
  assert.equal(planCosmeticsSeed([reversed]).action, "exists");

  const legacy = { name: "cosmetics", slug: "legacy-cosmetics" };
  assert.equal(planCosmeticsSeed([legacy]).action, "exists");

  const slugOnly = { name: "Beauty", nameAr: "جمال", slug: "Cosmetics" };
  assert.equal(planCosmeticsSeed([slugOnly]).action, "exists");
});

test("normalization ignores whitespace, case, diacritics and Arabic letter variants", () => {
  assert.equal(normalizeCategoryName("  مُسْتَحْضَرَات   تَجْمِيل "), "مستحضرات تجميل");
  assert.equal(normalizeCategoryName("أحمد"), normalizeCategoryName("احمد"));
  assert.equal(normalizeCategoryName("COSMETICS"), "cosmetics");

  const variants = [
    { nameAr: "مُسْتَحْضَرَات  تَجْمِيل", nameEn: "cosmetics" },
    { nameAr: "مستحضرات تجميل", nameEn: " COSMETICS " },
  ];
  for (const item of variants) {
    assert.equal(planCosmeticsSeed([item]).action, "exists");
  }
});

test("unrelated categories are untouched and result in creating exactly one", () => {
  const categories = [
    { name: "Cars", nameAr: "سيارات", nameEn: "Cars", slug: "cars" },
    { name: "Fashion", nameAr: "أزياء", nameEn: "Fashion", slug: "fashion" },
  ];
  const snapshot = JSON.parse(JSON.stringify(categories));
  const plan = planCosmeticsSeed(categories);
  assert.equal(plan.action, "create");
  assert.deepEqual(categories, snapshot);
});

test("repeated seeding plans are idempotent", () => {
  const categories = [
    { _id: "c0", name: "Cars", nameAr: "سيارات", nameEn: "Cars", slug: "cars" },
  ];
  const first = planCosmeticsSeed(categories);
  assert.equal(first.action, "create");
  categories.push({ _id: "c1", ...first.document });

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const next = planCosmeticsSeed(categories);
    assert.equal(next.action, "exists");
    assert.equal(next.category._id, "c1");
  }
  assert.equal(
    categories.filter((item) => item.slug === "cosmetics").length,
    1,
  );
});

test("findMatchingCategory does not confuse unrelated names", () => {
  assert.equal(
    findMatchingCategory([
      { name: "Cosmetic Dentistry", nameAr: "طب أسنان تجميلي", nameEn: "Cosmetic Dentistry", slug: "cosmetic-dentistry" },
    ]),
    null,
  );
  assert.equal(COSMETICS_CATEGORY.icon, "sparkles");
});

const createFakeDb = (initialCategories = []) => {
  const store = [...initialCategories];
  const calls = { connect: 0, disconnect: 0, create: 0 };
  return {
    store,
    calls,
    mongooseInstance: {
      async connect() {
        calls.connect += 1;
      },
      async disconnect() {
        calls.disconnect += 1;
      },
    },
    CategoryModel: {
      async find() {
        return [...store];
      },
      async create(doc) {
        calls.create += 1;
        const created = { _id: `c${store.length + 1}`, ...doc };
        store.push(created);
        return created;
      },
    },
  };
};

test("run reports BLOCKED without MONGO_URI and never connects or creates", async () => {
  const fake = createFakeDb();
  const messages = [];
  const result = await run({
    mongooseInstance: fake.mongooseInstance,
    CategoryModel: fake.CategoryModel,
    uri: "",
    logger: { error: (msg) => messages.push(msg), log: () => {} },
  });
  assert.equal(result.status, "blocked");
  assert.equal(fake.calls.connect, 0);
  assert.equal(fake.calls.create, 0);
  assert.match(messages[0], /MONGO_URI/);
});

test("run creates once and reports exists on the second execution", async () => {
  const fake = createFakeDb([
    { _id: "c0", name: "Cars", nameAr: "سيارات", nameEn: "Cars", slug: "cars" },
  ]);
  const logger = { error: () => {}, log: () => {} };

  const first = await run({
    mongooseInstance: fake.mongooseInstance,
    CategoryModel: fake.CategoryModel,
    uri: "mongodb://example/test",
    logger,
  });
  assert.equal(first.status, "created");
  assert.equal(first.category.nameAr, "مستحضرات تجميل");
  assert.equal(first.category.nameEn, "Cosmetics");
  assert.equal(first.category.slug, "cosmetics");
  assert.equal(first.category.icon, "sparkles");
  assert.equal(first.category.isActive, true);

  const second = await run({
    mongooseInstance: fake.mongooseInstance,
    CategoryModel: fake.CategoryModel,
    uri: "mongodb://example/test",
    logger,
  });
  assert.equal(second.status, "exists");
  assert.equal(fake.calls.create, 1);
  assert.equal(fake.calls.connect, 2);
  assert.equal(fake.calls.disconnect, 2);
  assert.equal(
    fake.store.filter((item) => item.slug === "cosmetics").length,
    1,
  );
});

test("run treats a duplicate-key race as an existing category", async () => {
  const existing = {
    _id: "c-race",
    name: "Cosmetics",
    nameAr: "مستحضرات تجميل",
    nameEn: "Cosmetics",
    slug: "cosmetics",
  };
  let findCalls = 0;
  const fake = createFakeDb([]);
  const CategoryModel = {
    async find() {
      findCalls += 1;
      return findCalls === 1 ? [] : [existing];
    },
    async create() {
      const error = new Error("duplicate key");
      error.code = 11000;
      throw error;
    },
  };
  const result = await run({
    mongooseInstance: fake.mongooseInstance,
    CategoryModel,
    uri: "mongodb://example/test",
    logger: { error: () => {}, log: () => {} },
  });
  assert.equal(result.status, "exists");
  assert.equal(result.category, existing);
  assert.equal(fake.calls.disconnect, 1);
});
