const test = require("node:test");
const assert = require("node:assert/strict");
const {
  OWNER_ONLY_PRICING_FIELDS,
  getListingOwnerId,
  isListingOwner,
  serializeListingForViewer,
  serializeListingsForViewer,
} = require("../utils/listingPrivacy");

const sampleListing = () => ({
  _id: "listing-1",
  title: "Car",
  price: 25000,
  status: "approved",
  images: ["a.jpg"],
  userId: { _id: "owner-1", name: "Owner" },
  pricingModel: "POST_SALE_COMMISSION",
  prepaidPricing: { totalAmountMinor: 11500 },
  amanahAcknowledged: true,
  amanahAcknowledgedAt: new Date("2026-12-01T09:00:00.000Z"),
  amanahAcknowledgementVersion: "amanah-v1",
  activatedAt: null,
  expiresAt: new Date("2027-03-30T09:00:00.000Z"),
  prepaidPayment: "payment-1",
});

test("getListingOwnerId supports populated users, ids and ObjectId-like values", () => {
  assert.equal(getListingOwnerId({ userId: { _id: "u1" } }), "u1");
  assert.equal(getListingOwnerId({ userId: "u2" }), "u2");
  const objectIdLike = {
    _bsontype: "ObjectId",
    toString: () => "u3",
  };
  assert.equal(getListingOwnerId({ userId: objectIdLike }), objectIdLike);
});

test("isListingOwner requires an authenticated viewer matching the listing owner", () => {
  const listing = { userId: { _id: "u1" } };
  assert.equal(isListingOwner(listing, { _id: "u1" }), true);
  assert.equal(isListingOwner(listing, { id: "u1" }), true);
  assert.equal(isListingOwner(listing, { _id: "u2" }), false);
  assert.equal(isListingOwner(listing, null), false);
  assert.equal(isListingOwner({ userId: null }, { _id: "u1" }), false);
});

test("owner receives all pricing metadata including prepaid snapshot and timestamps", () => {
  const listing = sampleListing();
  const result = serializeListingForViewer(listing, { _id: "owner-1" });
  assert.equal(result.pricingModel, "POST_SALE_COMMISSION");
  assert.equal(result.prepaidPricing.totalAmountMinor, 11500);
  assert.equal(result.amanahAcknowledged, true);
  assert.equal(result.amanahAcknowledgementVersion, "amanah-v1");
  assert.ok(result.expiresAt);
  assert.equal(result.prepaidPayment, "payment-1");
});

test("anonymous, other users and admins cannot receive owner-only pricing metadata", () => {
  const viewers = [
    null,
    { _id: "someone-else" },
    { _id: "admin-1", role: "admin" },
  ];
  for (const viewer of viewers) {
    const listing = sampleListing();
    const result = serializeListingForViewer(listing, viewer);
    for (const field of OWNER_ONLY_PRICING_FIELDS) {
      assert.equal(field in result, false, `${field} must be omitted`);
    }
    assert.equal(result.price, 25000);
    assert.equal(result.title, "Car");
    assert.deepEqual(result.images, ["a.jpg"]);
    assert.equal(result._id, "listing-1");
  }
});

test("serialization does not mutate the source listing or Mongoose-like document", () => {
  const listing = sampleListing();
  const snapshot = { ...listing };
  serializeListingForViewer(listing, null);
  assert.deepEqual(listing, snapshot);

  const doc = {
    ...sampleListing(),
    toObject() {
      return sampleListing();
    },
  };
  const result = serializeListingForViewer(doc, null);
  assert.equal(result.pricingModel, undefined);
  assert.equal(result.price, 25000);

  const ownerResult = serializeListingForViewer(doc, { _id: "owner-1" });
  assert.equal(ownerResult.pricingModel, "POST_SALE_COMMISSION");
});

test("serializeListingsForViewer filters each listing independently", () => {
  const listings = [
    { _id: "a", userId: "u1", pricingModel: "PREPAID", price: 10 },
    { _id: "b", userId: "u2", pricingModel: "PREPAID", price: 20 },
  ];
  const result = serializeListingsForViewer(listings, { _id: "u1" });
  assert.equal(result[0].pricingModel, "PREPAID");
  assert.equal(result[1].pricingModel, undefined);
  assert.deepEqual(
    result.map((item) => item.price),
    [10, 20],
  );
  assert.equal(serializeListingsForViewer(null, { _id: "u1" }), null);
});
