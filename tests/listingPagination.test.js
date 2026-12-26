const test = require("node:test");
const assert = require("node:assert/strict");

let captured = {};

const listingModelPath = require.resolve("../models/Listing");
require.cache[listingModelPath] = {
  id: listingModelPath,
  filename: listingModelPath,
  loaded: true,
  exports: {
    countDocuments: async () => 0,
    find(filter) {
      captured.filter = filter;
      const query = {
        populate: () => query,
        sort(value) {
          captured.sort = value;
          return query;
        },
        skip(value) {
          captured.skip = value;
          return query;
        },
        limit(value) {
          captured.limit = value;
          return query;
        },
        then: (resolve, reject) => Promise.resolve([]).then(resolve, reject),
      };
      return query;
    },
  },
};

const { getListings } = require("../controllers/listingController");

const list = (query) =>
  new Promise((resolve, reject) => {
    captured = {};
    getListings({ query }, { json: resolve }, reject);
  });

test("search covers title, description and location without replacing visibility", async () => {
  await list({});
  const visibilityClauses = captured.filter.$or.length;

  await list({ search: " riyadh " });
  assert.equal(captured.filter.$or.length, visibilityClauses);
  assert.deepEqual(captured.filter.status, { $nin: ["rejected", "closed"] });
  assert.deepEqual(
    captured.filter.$and[0].$or.map((clause) => Object.keys(clause)[0]),
    ["title", "description", "location"],
  );
  assert.equal(captured.filter.$and[0].$or[0].title.$regex, "riyadh");
});

test("search text is matched literally", async () => {
  const text = "a(b[c.*+?^${}|\\";
  await list({ search: text });
  const { $regex } = captured.filter.$and[0].$or[0].title;
  assert.equal(new RegExp($regex).test(text), true);
  assert.equal(new RegExp($regex).test("abc"), false);
});

test("blank or non-string search is ignored", async () => {
  await list({ search: "  " });
  assert.equal(captured.filter.$and, undefined);
  await list({ search: { $ne: "x" } });
  assert.equal(captured.filter.$and, undefined);
});

test("page and limit are bounded", async () => {
  const body = await list({ page: "3", limit: "12" });
  assert.equal(captured.skip, 24);
  assert.deepEqual(body.pagination, { total: 0, page: 3, limit: 12 });

  await list({ limit: "100000" });
  assert.equal(captured.limit, 50);

  await list({ page: "-2", limit: "-5" });
  assert.equal(captured.skip, 0);
  assert.equal(captured.limit, 1);

  await list({});
  assert.equal(captured.limit, 10);
});

test("every sort has an _id tiebreaker", async () => {
  await list({});
  assert.deepEqual(captured.sort, { createdAt: -1, _id: -1 });
  await list({ sort: "price-asc" });
  assert.deepEqual(captured.sort, { price: 1, _id: -1 });
  await list({ sort: "price-desc" });
  assert.deepEqual(captured.sort, { price: -1, _id: -1 });
});
