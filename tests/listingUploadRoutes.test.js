const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const path = require("path");
const jwt = require("jsonwebtoken");

const SECRET = "listing-upload-routes-test-secret";
process.env.JWT_SECRET = SECRET;

const user = {
  _id: "user-1",
  name: "Owner",
  email: "owner@example.com",
  role: "user",
  emailVerified: true,
};

const userModelPath = require.resolve("../models/User");
require.cache[userModelPath] = {
  id: userModelPath,
  filename: userModelPath,
  loaded: true,
  exports: {
    findById() {
      return { select: async () => user };
    },
  },
};

const categoryModelPath = require.resolve("../models/Category");
require.cache[categoryModelPath] = {
  id: categoryModelPath,
  filename: categoryModelPath,
  loaded: true,
  exports: {
    async findById(id) {
      if (String(id) !== "cat-cars") return null;
      return {
        _id: "cat-cars",
        nameAr: "سيارات",
        nameEn: "Cars",
        name: "Cars",
        slug: "cars",
      };
    },
  },
};

let listings = new Map();
let createdPayloads = [];
let failCreate = false;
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
      if (failCreate) throw new Error("database write failed");
      idCounter += 1;
      const doc = {
        _id: `listing-${idCounter}`,
        ...payload,
        async save() {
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
const { errorHandler } = require("../middleware/error");
const {
  MAX_LISTING_IMAGE_BYTES,
} = require("../utils/listingImage");

const uploadsDir = path.join(__dirname, "..", "uploads");
const listUploads = () =>
  fs.existsSync(uploadsDir) ? fs.readdirSync(uploadsDir) : [];

let server;
let baseUrl;
let initialUploads = new Set();
const originalConsoleError = console.error;

const jpegBytes = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
]);
const pngBytes = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
]);
const token = jwt.sign({ id: "user-1" }, SECRET);

const validFields = {
  title: "Listing with photos",
  price: "250",
  listingType: "sale",
  description: "Description",
  city: "riyadh",
  category: "cat-cars",
  condition: "used",
  pricingModel: "POST_SALE_COMMISSION",
  amanahAcknowledged: "true",
};

const sendMultipart = async (
  method,
  pathname,
  { fields = {}, files = [], lang } = {},
) => {
  const form = new FormData();
  Object.entries(fields).forEach(([key, value]) => form.append(key, value));
  files.forEach(({ field = "images", name, type, bytes }) => {
    form.append(field, new Blob([bytes], { type }), name);
  });
  const suffix = lang ? `?lang=${lang}` : "";
  const res = await fetch(`${baseUrl}${pathname}${suffix}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Accept-Language": "en",
    },
    body: form,
  });
  const body = await res.json();
  return { status: res.status, body };
};

const sendRawMalformedMultipart = (pathname, rawBody) =>
  new Promise((resolve, reject) => {
    const url = new URL(`${baseUrl}${pathname}`);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "multipart/form-data",
          "Content-Length": Buffer.byteLength(rawBody),
          "Accept-Language": "en",
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
          });
        });
      },
    );
    req.on("error", reject);
    req.end(rawBody);
  });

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
    city: "riyadh",
    images: ["existing.jpg"],
    userId: "user-1",
    status: "approved",
    async save() {
      return this;
    },
    ...overrides,
  };
  listings.set(doc._id, doc);
  return doc;
};

test.before(async () => {
  console.error = () => {};
  initialUploads = new Set(listUploads());
  const app = express();
  app.use(express.json());
  app.use("/api/listings", listingRoutes);
  app.use(errorHandler);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api/listings`;
});

test.after(async () => {
  console.error = originalConsoleError;
  if (server) await new Promise((resolve) => server.close(resolve));
});

test.beforeEach(() => {
  listings = new Map();
  createdPayloads = [];
  failCreate = false;
});

test.afterEach(() => {
  for (const name of listUploads()) {
    if (!initialUploads.has(name)) {
      fs.rmSync(path.join(uploadsDir, name), { force: true });
    }
  }
});

test("multipart POST accepts valid JPEG/PNG and stores generated filenames", async () => {
  const res = await sendMultipart("POST", "/", {
    fields: validFields,
    files: [
      { name: "photo.jpg", type: "image/jpeg", bytes: jpegBytes },
      { name: "scan.PNG", type: "image/png", bytes: pngBytes },
    ],
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.images.length, 2);
  assert.match(res.body.data.images[0], /^[0-9a-f]{32}\.jpg$/);
  assert.match(res.body.data.images[1], /^[0-9a-f]{32}\.png$/);
  assert.deepEqual(createdPayloads[0].images, res.body.data.images);
  for (const name of res.body.data.images) {
    assert.equal(fs.existsSync(path.join(uploadsDir, name)), true);
  }
});

test("multipart POST rejects non-image and HEIC files with localized messages", async () => {
  const text = await sendMultipart("POST", "/", {
    fields: validFields,
    files: [{ name: "notes.txt", type: "text/plain", bytes: Buffer.from("hello") }],
  });
  assert.equal(text.status, 400);
  assert.equal(text.body.success, false);
  assert.equal(text.body.error, "Only JPG or PNG images are allowed");
  assert.equal(text.body.message, "Only JPG or PNG images are allowed");
  assert.equal(createdPayloads.length, 0);

  const heic = await sendMultipart("POST", "/", {
    fields: validFields,
    files: [
      { name: "IMG_0001.HEIC", type: "image/heic", bytes: Buffer.from("heic") },
    ],
  });
  assert.equal(heic.status, 400);
  assert.equal(heic.body.message, "Only JPG or PNG images are allowed");

  const arabic = await sendMultipart("POST", "/", {
    fields: validFields,
    files: [{ name: "notes.txt", type: "text/plain", bytes: Buffer.from("hello") }],
    lang: "ar",
  });
  assert.equal(arabic.status, 400);
  assert.match(arabic.body.message, /[\u0600-\u06FF]/);

  for (const name of listUploads()) {
    assert.equal(initialUploads.has(name), true);
  }
});

test("multipart POST rejects spoofed image content before writing to disk", async () => {
  const res = await sendMultipart("POST", "/", {
    fields: validFields,
    files: [
      {
        name: "fake.jpg",
        type: "image/jpeg",
        bytes: Buffer.from("this is not a jpeg"),
      },
    ],
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.success, false);
  assert.equal(res.body.errors[0].param, "images");
  assert.equal(
    res.body.errors[0].msg,
    "Invalid image. Only genuine JPG or PNG images up to 5 MB are allowed",
  );
  assert.equal(createdPayloads.length, 0);
  assert.deepEqual(listUploads().filter((name) => !initialUploads.has(name)), []);
});

test("multipart POST rejects a sixth image with a clear localized message", async () => {
  const files = Array.from({ length: 6 }, (_, index) => ({
    name: `photo-${index}.jpg`,
    type: "image/jpeg",
    bytes: jpegBytes,
  }));
  const res = await sendMultipart("POST", "/", {
    fields: validFields,
    files,
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.success, false);
  assert.equal(res.body.message, "You can upload at most 5 images");
  assert.equal(createdPayloads.length, 0);
  assert.deepEqual(listUploads().filter((name) => !initialUploads.has(name)), []);
});

test("multipart POST rejects oversized image and malformed multipart request", async () => {
  const oversized = Buffer.alloc(MAX_LISTING_IMAGE_BYTES + 1, 0xff);
  oversized[0] = 0xff;
  oversized[1] = 0xd8;
  oversized[2] = 0xff;
  const tooBig = await sendMultipart("POST", "/", {
    fields: validFields,
    files: [{ name: "huge.jpg", type: "image/jpeg", bytes: oversized }],
  });
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.body.success, false);
  assert.equal(tooBig.body.message, "File is too large (maximum 5 MB)");
  assert.deepEqual(listUploads().filter((name) => !initialUploads.has(name)), []);

  const malformed = await sendRawMalformedMultipart(
    "/",
    '--broken\r\nContent-Disposition: form-data; name="title"\r\n\r\nHello\r\n',
  );
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.success, false);
  assert.equal(malformed.body.message, "Invalid upload request. Please try again");
});

test("multipart POST validation failure and create failure leave no new files", async () => {
  const invalidFields = await sendMultipart("POST", "/", {
    fields: { ...validFields, city: "atlantis" },
    files: [{ name: "photo.jpg", type: "image/jpeg", bytes: jpegBytes }],
  });
  assert.equal(invalidFields.status, 400);
  assert.equal(invalidFields.body.errors[0].param, "city");
  assert.deepEqual(listUploads().filter((name) => !initialUploads.has(name)), []);

  failCreate = true;
  const failedCreate = await sendMultipart("POST", "/", {
    fields: validFields,
    files: [{ name: "photo.jpg", type: "image/jpeg", bytes: jpegBytes }],
  });
  assert.equal(failedCreate.status, 500);
  assert.equal(failedCreate.body.success, false);
  assert.deepEqual(listUploads().filter((name) => !initialUploads.has(name)), []);
});

test("multipart PUT replaces listing images and rejects invalid files without changes", async () => {
  const doc = seedListing();
  const updated = await sendMultipart("PUT", `/${doc._id}`, {
    fields: { title: "Updated with photo" },
    files: [{ name: "new.jpg", type: "image/jpeg", bytes: jpegBytes }],
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.images.length, 1);
  assert.match(updated.body.data.images[0], /^[0-9a-f]{32}\.jpg$/);
  assert.deepEqual(doc.images, updated.body.data.images);

  const beforeCount = listUploads().filter((name) => !initialUploads.has(name)).length;
  const rejected = await sendMultipart("PUT", `/${doc._id}`, {
    fields: { title: "Should not persist" },
    files: [{ name: "bad.png", type: "image/png", bytes: Buffer.from("not png") }],
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.errors[0].param, "images");
  assert.equal(doc.title, "Updated with photo");
  assert.deepEqual(doc.images, updated.body.data.images);
  assert.equal(
    listUploads().filter((name) => !initialUploads.has(name)).length,
    beforeCount,
  );
});
