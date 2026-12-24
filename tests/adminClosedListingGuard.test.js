const test = require("node:test");
const assert = require("node:assert/strict");

const docs = new Map();
let nextId = 0;

const makeListing = (overrides = {}) => {
  nextId += 1;
  const doc = {
    _id: overrides._id || `listing-${nextId}`,
    status: "approved",
    async save() {
      return this;
    },
    async deleteOne() {
      docs.delete(this._id);
      return this;
    },
    ...overrides,
  };
  docs.set(doc._id, doc);
  return doc;
};

const queryResult = (value) => {
  let result = value;
  const query = {
    populate() {
      return query;
    },
    sort() {
      return query;
    },
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return query;
};

const listingModelPath = require.resolve("../models/Listing");
require.cache[listingModelPath] = {
  id: listingModelPath,
  filename: listingModelPath,
  loaded: true,
  exports: {
    findById(id) {
      return queryResult(docs.get(String(id)) || null);
    },
    find() {
      return queryResult(Array.from(docs.values()));
    },
  },
};

const {
  getAdminListings,
  rejectListing,
  deleteListing,
  approveListing,
} = require("../controllers/adminController");

const createRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(body) {
      res.body = body;
      return res;
    },
  };
  return res;
};

const invoke = async (handler, req) => {
  const res = createRes();
  let nextError = null;
  await handler(
    { query: { lang: "en" }, ...req },
    res,
    (error) => {
      nextError = error;
    },
  );
  assert.equal(nextError, null, nextError ? nextError.message : "");
  return res;
};

test("admin listings still include closed listings for audit and finance", async () => {
  docs.clear();
  makeListing({ status: "closed" });
  makeListing({ status: "approved" });
  const res = await invoke(getAdminListings, {});
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.length, 2);
  assert.ok(res.body.data.some((listing) => listing.status === "closed"));
});

test("admin approve, reject and delete cannot alter closed listings", async () => {
  docs.clear();
  const closed = makeListing({ status: "closed", title: "Closed" });
  const handlers = [approveListing, rejectListing, deleteListing];
  for (const handler of handlers) {
    const res = await invoke(handler, {
      params: { listingId: closed._id },
    });
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.success, false);
    assert.equal(res.body.code, "LISTING_CLOSED");
    assert.match(res.body.message, /Closed listings cannot be modified/);
    assert.equal(docs.get(closed._id).status, "closed");
  }

  const arabic = await invoke(approveListing, {
    params: { listingId: closed._id },
    query: { lang: "ar" },
  });
  assert.equal(arabic.statusCode, 409);
  assert.match(arabic.body.message, /[\u0600-\u06FF]/);
});

test("admin moderation still works on non-closed listings", async () => {
  docs.clear();
  const pending = makeListing({ status: "pending", price: 250 });
  const approved = await invoke(approveListing, {
    params: { listingId: pending._id },
  });
  assert.equal(approved.statusCode, 200);
  assert.equal(docs.get(pending._id).status, "approved");

  const rejected = await invoke(rejectListing, {
    params: { listingId: pending._id },
  });
  assert.equal(rejected.statusCode, 200);
  assert.equal(docs.get(pending._id).status, "rejected");

  const deleted = await invoke(deleteListing, {
    params: { listingId: pending._id },
  });
  assert.equal(deleted.statusCode, 200);
  assert.equal(docs.has(pending._id), false);
});

test("admin cannot publish a listing priced below 10 SAR", async () => {
  docs.clear();
  const below = makeListing({ status: "pending", price: "9.99" });
  const res = await invoke(approveListing, {
    params: { listingId: below._id },
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.success, false);
  assert.equal(res.body.code, "PRODUCT_PRICE_BELOW_MINIMUM");
  assert.equal(res.body.message, "The minimum product price is 10 SAR.");
  assert.equal(docs.get(below._id).status, "pending");

  const arabic = await invoke(approveListing, {
    params: { listingId: below._id },
    query: { lang: "ar" },
  });
  assert.equal(arabic.statusCode, 400);
  assert.equal(
    arabic.body.message,
    "أقل سعر مسموح للمنتج هو 10 ريال سعودي.",
  );
  assert.equal(docs.get(below._id).status, "pending");

  const atMinimum = makeListing({ status: "pending", price: "10" });
  const approved = await invoke(approveListing, {
    params: { listingId: atMinimum._id },
  });
  assert.equal(approved.statusCode, 200);
  assert.equal(docs.get(atMinimum._id).status, "approved");
});

test("admin cannot publish an unpaid prepaid listing without verified payment", async () => {
  docs.clear();
  const pending = makeListing({
    status: "pending",
    pricingModel: "PREPAID",
    title: "Unpaid prepaid",
  });
  const res = await invoke(approveListing, {
    params: { listingId: pending._id },
  });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "PREPAID_PAYMENT_REQUIRED");
  assert.match(res.body.message, /verified by the backend/);
  assert.equal(docs.get(pending._id).status, "pending");

  const arabic = await invoke(approveListing, {
    params: { listingId: pending._id },
    query: { lang: "ar" },
  });
  assert.equal(arabic.statusCode, 409);
  assert.match(arabic.body.message, /[\u0600-\u06FF]/);
});

test("admin cannot delete a paid prepaid listing because its payment record is preserved", async () => {
  docs.clear();
  const paid = makeListing({
    status: "approved",
    pricingModel: "PREPAID",
    activatedAt: new Date("2026-12-20T09:00:00.000Z"),
    expiresAt: new Date("2027-03-30T09:00:00.000Z"),
    prepaidPayment: "payment-1",
  });
  const res = await invoke(deleteListing, {
    params: { listingId: paid._id },
  });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "LISTING_PAYMENT_PRESERVED");
  assert.equal(docs.has(paid._id), true);

  const arabic = await invoke(deleteListing, {
    params: { listingId: paid._id },
    query: { lang: "ar" },
  });
  assert.equal(arabic.statusCode, 409);
  assert.match(arabic.body.message, /[\u0600-\u06FF]/);

  const unpaid = makeListing({
    status: "pending",
    pricingModel: "PREPAID",
  });
  const deleted = await invoke(deleteListing, {
    params: { listingId: unpaid._id },
  });
  assert.equal(deleted.statusCode, 200);
  assert.equal(docs.has(unpaid._id), false);
});
