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

test("profile updates cannot set or modify backend-managed verification status or role", async () => {
  const result = await invoke(updateProfile, {
    user: { _id: "u1" },
    body: {
      name: "Updated Name",
      email: "updated@example.com",
      phone: "0512345678",
      verificationStatus: "verified",
      verificationRejectionReason: "forged",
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
  assert.equal("role" in captured.updates, false);
  assert.equal(result.body.data.verificationStatus, "unverified");
  assert.equal(result.body.data.role, "user");
});
