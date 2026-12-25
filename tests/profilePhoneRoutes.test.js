const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const jwt = require("jsonwebtoken");

const SECRET = "profile-phone-routes-test-secret";
process.env.JWT_SECRET = SECRET;

let currentUser = {
  _id: "user-1",
  name: "Current Name",
  email: "user@example.com",
  phone: "0500000000",
  role: "user",
  emailVerified: true,
  verificationStatus: "verified",
};
let capturedUpdate = null;

const userModelPath = require.resolve("../models/User");
require.cache[userModelPath] = {
  id: userModelPath,
  filename: userModelPath,
  loaded: true,
  exports: {
    findById(id) {
      return {
        select: async () =>
          String(id) === String(currentUser._id) ? { ...currentUser } : null,
      };
    },
    findByIdAndUpdate(id, updates) {
      capturedUpdate = { id, updates };
      currentUser = { ...currentUser, ...updates };
      return {
        select: async () => ({ ...currentUser }),
      };
    },
  },
};

const express = require("express");
const userRoutes = require("../routes/users");

let server;
let baseUrl;

const requestJson = (method, path, { token, body } = {}) =>
  new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = {
      "Content-Type": "application/json",
      "Accept-Language": "en",
    };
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

const token = jwt.sign({ id: "user-1" }, SECRET);

test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/users", userRoutes);
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    return res.status(500).json({ success: false, error: err.message });
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}/api/users`;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

test.beforeEach(() => {
  capturedUpdate = null;
  currentUser = {
    _id: "user-1",
    name: "Current Name",
    email: "user@example.com",
    phone: "0500000000",
    role: "user",
    emailVerified: true,
    verificationStatus: "verified",
  };
});

test("PUT /users/me saves a trimmed valid Saudi phone without changing protected fields", async () => {
  const res = await requestJson("PUT", "/me", {
    token,
    body: {
      name: "Updated Name",
      email: "updated@example.com",
      phone: " 0512345678 ",
      verificationStatus: "unverified",
      verificationRejectionReason: "forged",
      phoneVerified: true,
      emailVerified: false,
      role: "admin",
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.deepEqual(capturedUpdate.updates, {
    name: "Updated Name",
    email: "updated@example.com",
    phone: "0512345678",
  });
  assert.equal(res.body.data.phone, "0512345678");
  assert.equal(res.body.data.role, "user");
  assert.equal(res.body.data.verificationStatus, "verified");
  assert.equal(res.body.data.emailVerified, true);
  assert.equal("verificationStatus" in capturedUpdate.updates, false);
  assert.equal("phoneVerified" in capturedUpdate.updates, false);
  assert.equal("role" in capturedUpdate.updates, false);
});

test("PUT /users/me accepts clearing the optional phone", async () => {
  const res = await requestJson("PUT", "/me", {
    token,
    body: { phone: "" },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(capturedUpdate.updates, { phone: "" });
  assert.equal(res.body.data.phone, "");
});

test("PUT /users/me rejects invalid Saudi phone numbers with localized errors", async () => {
  for (const phone of [
    "0601234567",
    "501234567",
    "05012345678",
    "050123456a",
    "+966501234567",
    "050 123 4567",
  ]) {
    const res = await requestJson("PUT", "/me", {
      token,
      body: { phone },
    });
    assert.equal(res.status, 400, `expected ${phone} to be rejected`);
    assert.equal(res.body.success, false);
    assert.equal(res.body.errors[0].param, "phone");
    assert.equal(
      res.body.errors[0].msg,
      "Enter a valid Saudi mobile number starting with 05 (10 digits)",
    );
    assert.equal(capturedUpdate, null);
  }

  const arabic = await requestJson("PUT", "/me?lang=ar", {
    token,
    body: { phone: "0601234567" },
  });
  assert.equal(arabic.status, 400);
  assert.match(arabic.body.errors[0].msg, /[\u0600-\u06FF]/);
  assert.equal(capturedUpdate, null);
});
