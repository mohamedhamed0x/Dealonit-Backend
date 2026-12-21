const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const http = require("http");
const jwt = require("jsonwebtoken");

const SECRET = "admin-routes-test-secret";
process.env.JWT_SECRET = SECRET;

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

const fakeUsers = {
  u1: { _id: "u1", name: "Regular", role: "user" },
  u2: { _id: "u2", name: "Admin", role: "admin" },
};

const userModelPath = require.resolve("../models/User");
require.cache[userModelPath] = {
  id: userModelPath,
  filename: userModelPath,
  loaded: true,
  exports: {
    findById(id) {
      return {
        select() {
          return Promise.resolve(fakeUsers[String(id)] || null);
        },
      };
    },
  },
};

const requestModelPath = require.resolve("../models/VerificationRequest");
const fakeRequest = {
  _id: "req1",
  user: "u1",
  status: "pending",
  documents: [
    {
      _id: "doc1",
      storageKey: "identities/route-secure.jpg",
      mimeType: "image/jpeg",
      originalName: "id.jpg",
      size: JPEG.length,
    },
  ],
};
require.cache[requestModelPath] = {
  id: requestModelPath,
  filename: requestModelPath,
  loaded: true,
  exports: {
    async findById(id) {
      return String(id) === "req1" ? fakeRequest : null;
    },
    findOne() {
      return { sort: async () => null };
    },
    async create() {
      throw new Error("not used in this test");
    },
  },
};

const express = require("express");
const adminRoutes = require("../routes/admin");

let server;
let baseUrl;
let tempDir;

const request = (url, token) =>
  new Promise((resolve, reject) => {
    const req = http.get(
      url,
      token ? { headers: { Authorization: `Bearer ${token}` } } : {},
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("error", reject);
  });

test.before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "deal-onit-admin-doc-"));
  process.env.IDENTITY_PRIVATE_DIR = tempDir;
  await fs.mkdir(path.join(tempDir, "identities"), { recursive: true });
  await fs.writeFile(path.join(tempDir, "identities/route-secure.jpg"), JPEG);

  const app = express();
  app.use("/api/admin", adminRoutes);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}/api/admin/verification-requests/req1/documents/doc1`;
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  delete process.env.IDENTITY_PRIVATE_DIR;
  await fs.rm(tempDir, { recursive: true, force: true });
});

test("identity document endpoint returns 401 without a token", async () => {
  const res = await request(baseUrl);
  assert.equal(res.status, 401);
});

test("identity document endpoint returns 403 for a non-admin user", async () => {
  const token = jwt.sign({ id: "u1" }, SECRET);
  const res = await request(baseUrl, token);
  assert.equal(res.status, 403);
});

test("identity document endpoint serves the private file to an admin", async () => {
  const token = jwt.sign({ id: "u2" }, SECRET);
  const res = await request(baseUrl, token);
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "image/jpeg");
  assert.equal(res.headers["cache-control"], "private, no-store");
  assert.equal(res.headers["x-content-type-options"], "nosniff");
  assert.deepEqual(res.body, JPEG);
});

test("verification administration routes require an authenticated admin", async () => {
  const listUrl = `${baseUrl.split("/verification-requests")[0]}/verification-requests`;
  const reviewUrl = `${listUrl}/req1/review`;
  const userToken = jwt.sign({ id: "u1" }, SECRET);

  const listNoToken = await request(listUrl);
  assert.equal(listNoToken.status, 401);
  const listNonAdmin = await request(listUrl, userToken);
  assert.equal(listNonAdmin.status, 403);

  const reviewNoToken = await new Promise((resolve, reject) => {
    const req = http.request(
      reviewUrl,
      { method: "PUT", headers: { "Content-Type": "application/json" } },
      (res) => {
        res.resume();
        res.on("end", () => resolve({ status: res.statusCode }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify({ decision: "approve" }));
  });
  assert.equal(reviewNoToken.status, 401);

  const reviewNonAdmin = await new Promise((resolve, reject) => {
    const req = http.request(
      reviewUrl,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userToken}`,
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve({ status: res.statusCode }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify({ decision: "approve" }));
  });
  assert.equal(reviewNonAdmin.status, 403);
});
