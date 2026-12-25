const test = require("node:test");
const assert = require("node:assert/strict");
const {
  PUBLIC_SELLER_FIELDS,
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

test("serialization exposes only backend-validated seller verification status", () => {
  const verified = serializeListingForViewer(
    {
      ...sampleListing(),
      userId: { _id: "owner-1", name: "Owner", verificationStatus: "verified" },
    },
    null,
  );
  assert.equal(verified.userId.verificationStatus, "verified");

  for (const rawStatus of ["pending", "rejected", "unverified", "VERIFIED!", null, undefined]) {
    const normalized = serializeListingForViewer(
      {
        ...sampleListing(),
        userId: { _id: "owner-1", name: "Owner", verificationStatus: rawStatus },
      },
      null,
    );
    assert.equal(
      normalized.userId.verificationStatus,
      rawStatus === "pending" || rawStatus === "rejected"
        ? rawStatus
        : "unverified",
    );
  }

  const unpopulated = serializeListingForViewer(sampleListing(), null);
  assert.equal(unpopulated.userId.verificationStatus, "unverified");
  assert.equal(sampleListing().userId.verificationStatus, undefined);

  const objectIdLike = {
    _bsontype: "ObjectId",
    toString: () => "owner-object-id",
  };
  const withObjectId = serializeListingForViewer(
    { ...sampleListing(), userId: objectIdLike },
    null,
  );
  assert.equal(withObjectId.userId, objectIdLike);
  assert.equal("verificationStatus" in withObjectId, false);
});

test("serialized seller exposes phone and strips private account fields", () => {
  assert.deepEqual([...PUBLIC_SELLER_FIELDS].sort(), ["_id", "name", "phone"]);

  const listing = {
    ...sampleListing(),
    userId: {
      _id: "owner-1",
      name: "Owner",
      phone: "0501234567",
      email: "private@example.com",
      password: "hashed-password",
      emailVerified: true,
      role: "admin",
      favorites: ["listing-1"],
      verificationStatus: "verified",
      verificationRejectionReason: "private reason",
      verificationDocuments: [{ path: "private/id.jpg" }],
      otpHash: "otp-hash",
      phoneVerified: true,
    },
  };

  for (const viewer of [null, { _id: "owner-1" }]) {
    const result = serializeListingForViewer(listing, viewer);
    assert.deepEqual(Object.keys(result.userId).sort(), [
      "_id",
      "name",
      "phone",
      "verificationStatus",
    ]);
    assert.equal(result.userId.phone, "0501234567");
    assert.equal(result.userId.verificationStatus, "verified");
    assert.equal(result.userId.email, undefined);
    assert.equal(result.userId.password, undefined);
    assert.equal(result.userId.emailVerified, undefined);
    assert.equal(result.userId.role, undefined);
    assert.equal(result.userId.verificationRejectionReason, undefined);
    assert.equal(result.userId.verificationDocuments, undefined);
    assert.equal(result.userId.otpHash, undefined);
    assert.equal(result.userId.phoneVerified, undefined);
    assert.equal(result.userId.favorites, undefined);
  }

  const noIdOwner = serializeListingForViewer(
    {
      ...sampleListing(),
      userId: {
        name: "Owner Without Id",
        phone: "0507654321",
        email: "hidden@example.com",
        otpHash: "otp-hash",
      },
    },
    null,
  );
  assert.deepEqual(noIdOwner.userId, {
    name: "Owner Without Id",
    phone: "0507654321",
    verificationStatus: "unverified",
  });

  const missingPhone = serializeListingForViewer(
    {
      ...sampleListing(),
      userId: { _id: "owner-2", name: "No Phone", phone: "", email: "x@y.z" },
    },
    null,
  );
  assert.equal(missingPhone.userId.phone, "");
  assert.equal("email" in missingPhone.userId, false);
  assert.equal(
    "phone" in
      serializeListingForViewer(
        { ...sampleListing(), userId: { _id: "owner-3", name: "No Phone" } },
        null,
      ).userId,
    false,
  );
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
