const test = require("node:test");
const assert = require("node:assert/strict");
const ListingClosure = require("../models/ListingClosure");
const Listing = require("../models/Listing");

const VALID_LISTING_ID = "507f1f77bcf86cd799439011";
const VALID_USER_ID = "507f1f77bcf86cd799439012";
const VALID_SETTING_ID = "507f1f77bcf86cd799439013";

test("Listing status enum includes closed alongside existing statuses", () => {
  const statusPath = Listing.schema.path("status");
  assert.ok(statusPath.enumValues.includes("closed"));
  assert.ok(statusPath.enumValues.includes("pending"));
  assert.ok(statusPath.enumValues.includes("approved"));
  assert.ok(statusPath.enumValues.includes("rejected"));
});

test("no-sale closure is immediately closed without a commission snapshot", async () => {
  const closure = new ListingClosure({
    listing: VALID_LISTING_ID,
    user: VALID_USER_ID,
    closureType: "no_sale",
    status: "closed",
    closedAt: new Date("2026-12-20T09:00:00Z"),
  });
  await closure.validate();
  assert.equal(closure.closureType, "no_sale");
  assert.equal(closure.status, "closed");
  assert.equal(closure.commissionAmountMinor, null);
  assert.equal(closure.commissionCurrency, null);
  assert.equal(closure.commissionVersion, null);
  assert.equal(closure.lastPayment, null);
  assert.equal(closure.commissionSetting, null);
});

test("sold closure requires a valid committed commission snapshot", async () => {
  const valid = new ListingClosure({
    listing: VALID_LISTING_ID,
    user: VALID_USER_ID,
    closureType: "sold",
    status: "awaiting_payment",
    commissionSetting: VALID_SETTING_ID,
    commissionAmountMinor: 5000,
    commissionCurrency: "SAR",
    commissionVersion: 2,
  });
  await valid.validate();
  assert.equal(valid.commissionAmountMinor, 5000);
  assert.equal(valid.commissionCurrency, "SAR");
  assert.equal(valid.commissionVersion, 2);
  assert.equal(valid.status, "awaiting_payment");

  for (const overrides of [
    { commissionAmountMinor: null },
    { commissionAmountMinor: 0 },
    { commissionAmountMinor: -100 },
    { commissionAmountMinor: 10.5 },
    { commissionCurrency: null },
    { commissionCurrency: "USD" },
    { commissionVersion: null },
    { commissionVersion: 0 },
    { commissionVersion: 1.5 },
  ]) {
    const invalid = new ListingClosure({
      listing: VALID_LISTING_ID,
      user: VALID_USER_ID,
      closureType: "sold",
      status: "awaiting_payment",
      commissionAmountMinor: 5000,
      commissionCurrency: "SAR",
      commissionVersion: 1,
      ...overrides,
    });
    await assert.rejects(
      () => invalid.validate(),
      (error) => /commission/i.test(error.message),
      JSON.stringify(overrides),
    );
  }
});

test("no-sale closure rejects commission snapshot values", async () => {
  const closure = new ListingClosure({
    listing: VALID_LISTING_ID,
    user: VALID_USER_ID,
    closureType: "no_sale",
    status: "closed",
    commissionAmountMinor: 5000,
  });
  await assert.rejects(() => closure.validate(), /commission/i);
});

test("closure types and statuses are bounded", async () => {
  assert.deepEqual(ListingClosure.CLOSURE_TYPES, ["no_sale", "sold"]);
  assert.deepEqual(ListingClosure.CLOSURE_STATUSES, [
    "closed",
    "awaiting_payment",
    "payment_failed",
    "payment_canceled",
  ]);
  await assert.rejects(
    () =>
      new ListingClosure({
        listing: VALID_LISTING_ID,
        user: VALID_USER_ID,
        closureType: "sold_out",
        status: "closed",
      }).validate(),
    /closureType/,
  );
  await assert.rejects(
    () =>
      new ListingClosure({
        listing: VALID_LISTING_ID,
        user: VALID_USER_ID,
        closureType: "no_sale",
        status: "paid",
      }).validate(),
    /status/,
  );
});

test("closure schema enforces one closure record per listing", () => {
  const indexes = ListingClosure.schema.indexes();
  const listingIndex = indexes.find(
    ([definition, options]) =>
      definition.listing === 1 && options && options.unique === true,
  );
  assert.ok(listingIndex, "expected unique index on listing");
  const userIndex = indexes.find(
    ([definition]) => definition.user === 1,
  );
  assert.ok(userIndex);
  const statusIndex = indexes.find(
    ([definition]) => definition.status === 1,
  );
  assert.ok(statusIndex);
});
