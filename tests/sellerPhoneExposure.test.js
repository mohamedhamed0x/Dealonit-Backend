const test = require("node:test");
const assert = require("node:assert/strict");

const sampleListing = () => ({
  _id: "listing-1",
  title: "Car",
  description: "Desc",
  price: 25000,
  status: "approved",
  images: ["a.jpg"],
  userId: {
    _id: "owner-1",
    name: "Owner Name",
    phone: "0501234567",
    email: "private@example.com",
    password: "hashed-password",
    emailVerified: true,
    role: "admin",
    verificationStatus: "verified",
    verificationRejectionReason: "private reason",
    verificationDocuments: [{ path: "private/id.jpg" }],
    otpHash: "otp-hash",
    phoneVerified: true,
  },
  pricingModel: "POST_SALE_COMMISSION",
  amanahAcknowledged: true,
});

let populateCalls = [];

const createQuery = (result) => {
  const query = {
    populate(path, select) {
      populateCalls.push({ path, select });
      return query;
    },
    sort() {
      return query;
    },
    skip() {
      return query;
    },
    limit() {
      return query;
    },
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
    catch(reject) {
      return Promise.resolve(result).catch(reject);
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
    findOne() {
      return createQuery(sampleListing());
    },
    find() {
      return createQuery([sampleListing()]);
    },
    countDocuments: async () => 1,
  },
};

const listingController = require("../controllers/listingController");
const userController = require("../controllers/userController");

const invoke = (handler, req) =>
  new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        resolve({ status: this.statusCode, body: payload });
      },
    };
    Promise.resolve(handler(req, res, reject)).catch(reject);
  });

const assertSafeSeller = (owner) => {
  assert.equal(owner._id, "owner-1");
  assert.equal(owner.name, "Owner Name");
  assert.equal(owner.phone, "0501234567");
  assert.equal(owner.verificationStatus, "verified");
  for (const privateField of [
    "email",
    "password",
    "emailVerified",
    "role",
    "verificationRejectionReason",
    "verificationDocuments",
    "otpHash",
    "phoneVerified",
  ]) {
    assert.equal(
      privateField in owner,
      false,
      `${privateField} must not be exposed on public listing sellers`,
    );
  }
};

const assertOwnerPopulate = () => {
  const ownerPopulates = populateCalls.filter(
    (call) => call.path === "userId",
  );
  assert.ok(ownerPopulates.length > 0, "userId must be populated");
  for (const call of ownerPopulates) {
    assert.equal(call.select, "name phone verificationStatus");
  }
};

test.beforeEach(() => {
  populateCalls = [];
});

test("GET /listings/:id exposes seller phone while stripping private owner fields", async () => {
  const result = await invoke(listingController.getListing, {
    params: { id: "listing-1" },
    query: {},
    headers: {},
    user: null,
  });
  assert.equal(result.status, 200);
  assertSafeSeller(result.body.data.userId);
  assert.equal(result.body.data.pricingModel, undefined);
  assertOwnerPopulate();
});

test("GET /listings exposes seller phone on listing cards data", async () => {
  const result = await invoke(listingController.getListings, {
    query: {},
    headers: {},
    user: null,
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.data.length, 1);
  assertSafeSeller(result.body.data[0].userId);
  assertOwnerPopulate();
});

test("GET /users/:userId/listings exposes seller phone without private fields", async () => {
  const result = await invoke(userController.getUserListings, {
    params: { userId: "owner-1" },
    query: {},
    headers: {},
    user: null,
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.data.length, 1);
  assertSafeSeller(result.body.data[0].userId);
  assertOwnerPopulate();
});
