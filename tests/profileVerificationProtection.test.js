const test = require("node:test");
const assert = require("node:assert/strict");

const userModelPath = require.resolve("../models/User");
let captured = null;
require.cache[userModelPath] = {
  id: userModelPath,
  filename: userModelPath,
  loaded: true,
  exports: {
    findByIdAndUpdate(id, updates, options) {
      captured = { id, updates, options };
      return {
        select: async () => ({
          _id: id,
          name: updates.name || "Current Name",
          email: updates.email || "user@example.com",
          phone: updates.phone,
          verificationStatus: "unverified",
          role: "user",
        }),
      };
    },
  },
};

const { updateProfile } = require("../controllers/userController");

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

test.beforeEach(() => {
  captured = null;
});

test("profile updates cannot set or modify backend-managed verification status or role", async () => {
  const result = await invoke(updateProfile, {
    user: { _id: "u1" },
    body: {
      name: "Updated Name",
      email: "updated@example.com",
      phone: "0512345678",
      verificationStatus: "verified",
      verificationRejectionReason: "forged",
      phoneVerified: true,
      emailVerified: true,
      role: "admin",
    },
    _validationErrors: [],
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.deepEqual(captured.updates, {
    name: "Updated Name",
    email: "updated@example.com",
    phone: "0512345678",
  });
  assert.equal("verificationStatus" in captured.updates, false);
  assert.equal("verificationRejectionReason" in captured.updates, false);
  assert.equal("phoneVerified" in captured.updates, false);
  assert.equal("emailVerified" in captured.updates, false);
  assert.equal("role" in captured.updates, false);
  assert.equal(result.body.data.verificationStatus, "unverified");
  assert.equal(result.body.data.role, "user");
});

test("profile phone updates trim valid numbers, allow clearing, and reject invalid Saudi numbers", async () => {
  const trimmed = await invoke(updateProfile, {
    user: { _id: "u1" },
    body: { phone: " 0512345678 " },
    _validationErrors: [],
  });
  assert.equal(trimmed.status, 200);
  assert.deepEqual(captured.updates, { phone: "0512345678" });

  captured = null;
  const cleared = await invoke(updateProfile, {
    user: { _id: "u1" },
    body: { phone: "" },
    _validationErrors: [],
  });
  assert.equal(cleared.status, 200);
  assert.deepEqual(captured.updates, { phone: "" });

  for (const invalid of [
    "0601234567",
    "5012345678",
    "050123456",
    "05012345678",
    "050123456a",
    "+966501234567",
    "050 123 4567",
    5012345678,
  ]) {
    captured = null;
    const result = await invoke(updateProfile, {
      user: { _id: "u1" },
      body: { phone: invalid },
      query: {},
      headers: {},
      _validationErrors: [],
    });
    assert.equal(result.status, 400, `phone ${String(invalid)} must be rejected`);
    assert.equal(result.body.success, false);
    assert.equal(result.body.errors[0].param, "phone");
    assert.equal(
      result.body.errors[0].msg,
      "Enter a valid Saudi mobile number starting with 05 (10 digits)",
    );
    assert.equal(captured, null);
  }
});
