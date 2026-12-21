const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

const fakeUserModel = {
  findById() {
    return {
      select() {
        return Promise.resolve(globalThis.__authTestUser || null);
      },
    };
  },
};

const userModelPath = require.resolve("../models/User");
require.cache[userModelPath] = {
  id: userModelPath,
  filename: userModelPath,
  loaded: true,
  exports: fakeUserModel,
};

const { protect, authorize } = require("../middleware/auth");

const createRes = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
});

test.beforeEach(() => {
  process.env.JWT_SECRET = "middleware-test-secret";
  globalThis.__authTestUser = null;
});

test("protect rejects requests without a bearer token", async () => {
  const res = createRes();
  let nextCalled = false;
  await protect({ headers: {} }, res, () => {
    nextCalled = true;
  });
  assert.equal(res.statusCode, 401);
  assert.equal(nextCalled, false);
});

test("protect rejects invalid tokens", async () => {
  const res = createRes();
  await protect(
    { headers: { authorization: "Bearer not-a-token" } },
    res,
    () => {},
  );
  assert.equal(res.statusCode, 401);
});

test("protect blocks accounts explicitly marked as unverified", async () => {
  globalThis.__authTestUser = {
    _id: "u1",
    emailVerified: false,
    role: "user",
  };
  const token = jwt.sign({ id: "u1" }, process.env.JWT_SECRET);
  const req = {
    query: {},
    headers: { authorization: `Bearer ${token}`, "accept-language": "en" },
  };
  const res = createRes();
  let nextCalled = false;
  await protect(req, res, () => {
    nextCalled = true;
  });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "EMAIL_NOT_VERIFIED");
  assert.equal(nextCalled, false);
});

test("protect allows legacy verified accounts and normalizes role", async () => {
  globalThis.__authTestUser = {
    _id: "u2",
    role: "Admin",
  };
  const token = jwt.sign({ id: "u2" }, process.env.JWT_SECRET);
  const req = {
    query: {},
    headers: { authorization: `Bearer ${token}`, "accept-language": "en" },
  };
  const res = createRes();
  let nextCalled = false;
  await protect(req, res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
  assert.equal(req.user.role, "admin");
});

test("authorize blocks non-admin users and allows admins", () => {
  const middleware = authorize("admin");

  const deniedRes = createRes();
  let deniedNext = false;
  middleware(
    { user: { role: "user" } },
    deniedRes,
    () => {
      deniedNext = true;
    },
  );
  assert.equal(deniedRes.statusCode, 403);
  assert.equal(deniedNext, false);

  const allowedRes = createRes();
  let allowedNext = false;
  const req = { user: { role: "ADMIN" } };
  middleware(req, allowedRes, () => {
    allowedNext = true;
  });
  assert.equal(allowedNext, true);
  assert.equal(req.user.role, "admin");
});
