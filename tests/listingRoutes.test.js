const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const jwt = require("jsonwebtoken");

const SECRET = "listing-routes-test-secret";
process.env.JWT_SECRET = SECRET;

const user = {
  _id: "user-1",
  name: "Owner",
  email: "owner@example.com",
  role: "user",
  emailVerified: true,
  verificationStatus: "unverified",
};

const userModelPath = require.resolve("../models/User");
require.cache[userModelPath] = {
  id: userModelPath,
  filename: userModelPath,
  loaded: true,
  exports: {
    findById() {
      return {
        select: async () => user,
      };
    },
  },
};

const categories = new Map([
  [
    "cat-pets",
    {
      _id: "cat-pets",
      nameAr: "حيوانات أليفة",
      nameEn: "Pets",
      name: "Pets",
      slug: "pets",
    },
  ],
  [
    "cat-cars",
    {
      _id: "cat-cars",
      nameAr: "سيارات",
      nameEn: "Cars",
      name: "Cars",
      slug: "cars",
    },
  ],
]);

const categoryModelPath = require.resolve("../models/Category");
require.cache[categoryModelPath] = {
  id: categoryModelPath,
  filename: categoryModelPath,
  loaded: true,
  exports: {
    async findById(id) {
      return categories.get(String(id)) || null;
    },
  },
};

let listings = new Map();
let createdPayloads = [];
let savedDocs = [];
let idCounter = 0;

const makeQuery = (doc) => {
  const query = {
    populate() {
      return query;
    },
    then(resolve, reject) {
      return Promise.resolve(doc).then(resolve, reject);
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
    async create(payload) {
      idCounter += 1;
      const doc = {
        _id: `listing-${idCounter}`,
        ...payload,
        async save() {
          savedDocs.push(this);
          return this;
        },
      };
      listings.set(doc._id, doc);
      createdPayloads.push(payload);
      return doc;
    },
    findById(id) {
      return makeQuery(listings.get(String(id)) || null);
    },
  },
};

const notificationModelPath = require.resolve("../models/Notification");
require.cache[notificationModelPath] = {
  id: notificationModelPath,
  filename: notificationModelPath,
  loaded: true,
  exports: {
    async create(payload) {
      return { _id: "notification-1", ...payload };
    },
  },
};

const express = require("express");
const listingRoutes = require("../routes/listings");

let server;
let baseUrl;

const seedListing = (overrides = {}) => {
  idCounter += 1;
  const doc = {
    _id: `seed-${idCounter}`,
    title: "Seed listing",
    description: "Seed",
    price: 100,
    category: "cat-cars",
    condition: "used",
    listingType: "sale",
    location: "Riyadh",
    images: [],
    userId: "user-1",
    status: "approved",
    async save() {
      savedDocs.push(this);
      return this;
    },
    async deleteOne() {
      listings.delete(this._id);
      return this;
    },
    ...overrides,
  };
  listings.set(doc._id, doc);
  return doc;
};

const requestJson = (method, path, { token, body } = {}) =>
  new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = { "Content-Type": "application/json", "Accept-Language": "en" };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (payload !== null) headers["Content-Length"] = Buffer.byteLength(payload);
    const req = http.request(
      `${baseUrl}${path}`,
      { method, headers },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch {
            parsed = raw;
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      },
    );
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });

test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/listings", listingRoutes);
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    return res.status(500).json({ success: false, error: err.message });
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}/api/listings`;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

test.beforeEach(() => {
  listings = new Map();
  createdPayloads = [];
  savedDocs = [];
});

const token = jwt.sign({ id: "user-1" }, SECRET);
const validBase = {
  title: "Listing title",
  price: "250",
  listingType: "sale",
  description: "Description",
  city: "riyadh",
  pricingModel: "POST_SALE_COMMISSION",
  amanahAcknowledged: true,
};

test("POST pets listing without animalType is rejected before creation", async () => {
  const res = await requestJson("POST", "/", {
    token,
    body: { ...validBase, category: "cat-pets", condition: "trained" },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.success, false);
  assert.equal(res.body.errors[0].param, "animalType");
  assert.equal(res.body.errors[0].msg, "Please select a valid animal type");
  assert.equal(createdPayloads.length, 0);
});

test("POST pets listing rejects an invalid animalType even if condition is valid", async () => {
  const res = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-pets",
      condition: "trained",
      animalType: "dragon",
    },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.errors[0].param, "animalType");
  assert.equal(createdPayloads.length, 0);
});

test("POST pets listing stores trained/untrained condition with animalType", async () => {
  const res = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-pets",
      condition: "trained",
      animalType: "cat",
    },
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  assert.equal(createdPayloads.length, 1);
  assert.equal(createdPayloads[0].animalType, "cat");
  assert.equal(createdPayloads[0].condition, "trained");

  const untrained = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-pets",
      condition: "untrained",
      animalType: "dog",
    },
  });
  assert.equal(untrained.status, 201);
  assert.equal(createdPayloads[1].condition, "untrained");
});

test("POST pets listing rejects new/used condition options", async () => {
  for (const condition of ["new", "used"]) {
    const res = await requestJson("POST", "/", {
      token,
      body: {
        ...validBase,
        category: "cat-pets",
        condition,
        animalType: "cat",
      },
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.errors[0].param, "condition");
    assert.equal(res.body.errors[0].msg, "Condition must be trained or untrained");
  }
  assert.equal(createdPayloads.length, 0);
});

test("POST pets listing accepts animalType when condition is omitted for legacy compatibility", async () => {
  const res = await requestJson("POST", "/", {
    token,
    body: { ...validBase, category: "cat-pets", animalType: "bird" },
  });
  assert.equal(res.status, 201);
  assert.equal(createdPayloads[0].animalType, "bird");
  assert.equal(createdPayloads[0].condition, undefined);
});

test("POST non-pet listing requires condition", async () => {
  const res = await requestJson("POST", "/", {
    token,
    body: { ...validBase, category: "cat-cars", animalType: "cat" },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.errors[0].param, "condition");
  assert.equal(res.body.errors[0].msg, "Please select the item condition");
  assert.equal(createdPayloads.length, 0);
});

test("POST non-pet listing rejects invalid condition", async () => {
  for (const condition of ["broken", "trained", "untrained"]) {
    const res = await requestJson("POST", "/", {
      token,
      body: { ...validBase, category: "cat-cars", condition },
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.errors[0].param, "condition");
    assert.equal(res.body.errors[0].msg, "Condition must be new or used");
  }
  assert.equal(createdPayloads.length, 0);
});

test("POST non-pet listing ignores animalType and stores condition only", async () => {
  const res = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-cars",
      condition: "new",
      animalType: "cat",
    },
  });
  assert.equal(res.status, 201);
  assert.equal(createdPayloads[0].condition, "new");
  assert.equal(createdPayloads[0].animalType, undefined);
  assert.equal("animalType" in createdPayloads[0], false);
});

test("PUT preserving a pet listing keeps animalType and leaves condition unset", async () => {
  const doc = seedListing({
    category: "cat-pets",
    animalType: "cat",
    condition: undefined,
    userId: "user-1",
  });
  const res = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { title: "Updated pet title" },
  });
  assert.equal(res.status, 200);
  assert.equal(doc.title, "Updated pet title");
  assert.equal(doc.animalType, "cat");
  assert.equal(doc.condition, undefined);
  assert.equal(Number.isNaN(Number(res.body.data.price)), false);
});

test("PUT switching a non-pet listing to pets clears condition and requires animalType", async () => {
  const doc = seedListing({
    category: "cat-cars",
    condition: "new",
    userId: "user-1",
  });
  const bad = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { category: "cat-pets" },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.errors[0].param, "animalType");
  assert.equal(doc.category, "cat-cars");
  assert.equal(doc.condition, "new");

  const missingPetCondition = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { category: "cat-pets", animalType: "dog" },
  });
  assert.equal(missingPetCondition.status, 400);
  assert.equal(missingPetCondition.body.errors[0].param, "condition");
  assert.equal(doc.category, "cat-cars");
  assert.equal(doc.condition, "new");

  const good = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { category: "cat-pets", animalType: "dog", condition: "trained" },
  });
  assert.equal(good.status, 200);
  assert.equal(doc.category, "cat-pets");
  assert.equal(doc.animalType, "dog");
  assert.equal(doc.condition, "trained");
});

test("PUT switching a pet listing to non-pet clears animalType and requires condition", async () => {
  const doc = seedListing({
    category: "cat-pets",
    animalType: "cat",
    condition: undefined,
    userId: "user-1",
  });
  const bad = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { category: "cat-cars", animalType: "cat" },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.errors[0].param, "condition");
  assert.equal(doc.category, "cat-pets");
  assert.equal(doc.animalType, "cat");

  const good = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { category: "cat-cars", condition: "used", animalType: "cat" },
  });
  assert.equal(good.status, 200);
  assert.equal(doc.category, "cat-cars");
  assert.equal(doc.condition, "used");
  assert.equal(doc.animalType, undefined);
});

test("POST ignores protected fields and rejects missing or unknown city", async () => {
  const missing = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-cars",
      condition: "used",
      city: undefined,
    },
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.errors[0].param, "city");
  assert.equal(missing.body.errors[0].msg, "Please select a city");

  const unknown = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-cars",
      condition: "used",
      city: "atlantis",
    },
  });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.errors[0].param, "city");
  assert.equal(unknown.body.errors[0].msg, "Please select a valid Saudi city");
  assert.equal(createdPayloads.length, 0);
});

test("POST stores a normalized city code separately from location", async () => {
  const res = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-cars",
      condition: "used",
      city: "  JEDDAH ",
      location: "Al Hamra district",
    },
  });
  assert.equal(res.status, 201);
  assert.equal(createdPayloads[0].city, "jeddah");
  assert.equal(createdPayloads[0].location, "Al Hamra district");
  assert.equal(res.body.data.city, "jeddah");
});

test("PUT validates provided city and preserves it when omitted", async () => {
  const doc = seedListing({
    category: "cat-cars",
    condition: "used",
    city: "riyadh",
    location: "Legacy text location",
    userId: "user-1",
  });
  const withoutCity = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { title: "No city sent" },
  });
  assert.equal(withoutCity.status, 200);
  assert.equal(doc.city, "riyadh");

  const invalid = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { city: "atlantis" },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.errors[0].param, "city");
  assert.equal(doc.city, "riyadh");

  const empty = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { city: "   " },
  });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.errors[0].param, "city");

  const valid = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { city: "Makkah" },
  });
  assert.equal(valid.status, 200);
  assert.equal(doc.city, "makkah");
  assert.equal(doc.location, "Legacy text location");
});

test("POST with city only saves without detailed address or coordinates", async () => {
  const res = await requestJson("POST", "/", {
    token,
    body: { ...validBase, category: "cat-cars", condition: "used" },
  });
  assert.equal(res.status, 201);
  assert.equal("detailedAddress" in createdPayloads[0], false);
  assert.equal("coordinates" in createdPayloads[0], false);
  assert.equal(res.body.data.detailedAddress, undefined);
});

test("POST saves trimmed detailedAddress and valid coordinates separately from city", async () => {
  const res = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-cars",
      condition: "used",
      city: "riyadh",
      detailedAddress: "  Al Olaya, Tahlia St  ",
      coordinates: { lat: 24.7136, lng: 46.6753 },
    },
  });
  assert.equal(res.status, 201);
  assert.equal(createdPayloads[0].city, "riyadh");
  assert.equal(createdPayloads[0].detailedAddress, "Al Olaya, Tahlia St");
  assert.deepEqual(createdPayloads[0].coordinates, {
    lat: 24.7136,
    lng: 46.6753,
  });
  assert.equal(res.body.data.coordinates.lat, 24.7136);
});

test("POST accepts top-level lat/lng multipart fields and detailedAddress only", async () => {
  const withCoords = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-cars",
      condition: "used",
      city: "jeddah",
      lat: "21.4858",
      lng: "39.1925",
    },
  });
  assert.equal(withCoords.status, 201);
  assert.deepEqual(createdPayloads[0].coordinates, {
    lat: 21.4858,
    lng: 39.1925,
  });

  createdPayloads = [];
  const addressOnly = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-cars",
      condition: "used",
      city: "jeddah",
      detailedAddress: "Corniche Road",
    },
  });
  assert.equal(addressOnly.status, 201);
  assert.equal(createdPayloads[0].detailedAddress, "Corniche Road");
  assert.equal("coordinates" in createdPayloads[0], false);
});

test("POST rejects overly long address, half coordinates, and out-of-range coordinates", async () => {
  const longAddress = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-cars",
      condition: "used",
      detailedAddress: "x".repeat(301),
    },
  });
  assert.equal(longAddress.status, 400);
  assert.equal(longAddress.body.errors[0].param, "detailedAddress");
  assert.equal(
    longAddress.body.errors[0].msg,
    "Detailed address is too long (maximum 300 characters)",
  );

  const half = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-cars",
      condition: "used",
      lat: "24.7",
    },
  });
  assert.equal(half.status, 400);
  assert.equal(half.body.errors[0].param, "coordinates");
  assert.equal(
    half.body.errors[0].msg,
    "Both latitude and longitude are required together",
  );

  const outOfRange = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-cars",
      condition: "used",
      coordinates: { lat: 95, lng: 200 },
    },
  });
  assert.equal(outOfRange.status, 400);
  assert.equal(outOfRange.body.errors[0].param, "coordinates");
  assert.equal(
    outOfRange.body.errors[0].msg,
    "Latitude must be between -90 and 90",
  );

  const outOfRangeLng = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-cars",
      condition: "used",
      coordinates: { lat: 24.7, lng: 200 },
    },
  });
  assert.equal(outOfRangeLng.status, 400);
  assert.equal(outOfRangeLng.body.errors[0].param, "coordinates");
  assert.equal(
    outOfRangeLng.body.errors[0].msg,
    "Longitude must be between -180 and 180",
  );

  const malformed = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-cars",
      condition: "used",
      coordinates: "not-json",
    },
  });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.errors[0].param, "coordinates");
  assert.equal(malformed.body.errors[0].msg, "Invalid coordinates format");
  assert.equal(createdPayloads.length, 0);
});

test("PUT adds, preserves, and clears optional detailed location fields", async () => {
  const doc = seedListing({
    category: "cat-cars",
    condition: "used",
    city: "riyadh",
    userId: "user-1",
  });

  const added = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: {
      detailedAddress: "  King Fahd Road  ",
      coordinates: { lat: 24.7, lng: 46.6 },
    },
  });
  assert.equal(added.status, 200);
  assert.equal(doc.detailedAddress, "King Fahd Road");
  assert.deepEqual(doc.coordinates, { lat: 24.7, lng: 46.6 });
  assert.equal(doc.city, "riyadh");

  const preserved = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { title: "Keep location" },
  });
  assert.equal(preserved.status, 200);
  assert.equal(doc.detailedAddress, "King Fahd Road");
  assert.deepEqual(doc.coordinates, { lat: 24.7, lng: 46.6 });

  const invalid = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { lat: "24.7", lng: "999" },
  });
  assert.equal(invalid.status, 400);
  assert.equal(doc.coordinates.lat, 24.7);
  assert.equal(doc.coordinates.lng, 46.6);

  const cleared = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { detailedAddress: "", lat: "", lng: "" },
  });
  assert.equal(cleared.status, 200);
  assert.equal(doc.detailedAddress, undefined);
  assert.equal(doc.coordinates, undefined);
  assert.equal(doc.city, "riyadh");
});

test("PUT ignores protected fields and still forbids non-owner updates", async () => {
  const doc = seedListing({
    category: "cat-cars",
    condition: "used",
    userId: "user-1",
  });
  const res = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: {
      userId: "attacker",
      status: "rejected",
      verificationStatus: "verified",
      condition: "new",
    },
  });
  assert.equal(res.status, 200);
  assert.equal(doc.userId, "user-1");
  assert.equal(doc.status, "approved");
  assert.equal(doc.verificationStatus, undefined);
  assert.equal(doc.condition, "new");

  const other = seedListing({
    category: "cat-cars",
    condition: "used",
    userId: "someone-else",
  });
  const forbidden = await requestJson("PUT", `/${other._id}`, {
    token,
    body: { title: "Hijack" },
  });
  assert.equal(forbidden.status, 403);
});

test("unverified sellers can still publish and update listings", async () => {
  assert.equal(user.verificationStatus, "unverified");
  const created = await requestJson("POST", "/", {
    token,
    body: {
      ...validBase,
      category: "cat-cars",
      condition: "used",
      city: "riyadh",
      verificationStatus: "verified",
    },
  });
  assert.equal(created.status, 201);
  assert.equal(createdPayloads.length, 1);
  assert.equal(createdPayloads[0].status, "approved");
  assert.equal(createdPayloads[0].verificationStatus, undefined);

  const doc = seedListing({
    category: "cat-cars",
    condition: "used",
    city: "riyadh",
    userId: "user-1",
    status: "approved",
  });
  const updated = await requestJson("PUT", `/${doc._id}`, {
    token,
    body: { title: "Unverified seller update" },
  });
  assert.equal(updated.status, 200);
  assert.equal(doc.title, "Unverified seller update");
});

test("PUT and DELETE reject closed listings to preserve closure records", async () => {
  const closed = seedListing({
    category: "cat-cars",
    condition: "used",
    userId: "user-1",
    status: "closed",
  });
  const update = await requestJson("PUT", `/${closed._id}`, {
    token,
    body: { title: "Should not change" },
  });
  assert.equal(update.status, 409);
  assert.equal(update.body.code, "LISTING_CLOSED");
  assert.match(update.body.message, /Closed listings cannot be modified/);
  assert.equal(closed.status, "closed");
  assert.equal(closed.title, "Seed listing");

  const localized = await requestJson("PUT", `/${closed._id}?lang=ar`, {
    token,
    body: { title: "Should not change" },
  });
  assert.equal(localized.status, 409);
  assert.match(localized.body.message, /[\u0600-\u06FF]/);

  const removal = await requestJson("DELETE", `/${closed._id}`, { token });
  assert.equal(removal.status, 409);
  assert.equal(removal.body.code, "LISTING_CLOSED");
  assert.ok(listings.has(closed._id));

  const active = seedListing({
    category: "cat-cars",
    condition: "used",
    userId: "user-1",
    status: "approved",
  });
  const deleted = await requestJson("DELETE", `/${active._id}`, { token });
  assert.equal(deleted.status, 200);
  assert.equal(listings.has(active._id), false);
});
