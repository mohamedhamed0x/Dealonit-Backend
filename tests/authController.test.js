const test = require("node:test");
const assert = require("node:assert/strict");

const fakeUsers = new Map();
const userModelPath = require.resolve("../models/User");
const otpServicePath = require.resolve("../services/otpService");

let otpIssued = 0;
let otpIssueBehavior = null;
let otpVerifyBehavior = null;
let deletedUsers = 0;

class FakeOtpError extends Error {
  constructor(key, status = 400, meta = {}) {
    super(key);
    this.key = key;
    this.status = status;
    Object.assign(this, meta);
  }
}

const fakeUserModel = {
  async findOne(query) {
    return fakeUsers.get(query.email) || null;
  },
  async create(doc) {
    const user = {
      _id: "507f1f77bcf86cd799439011",
      ...doc,
      async save() {
        fakeUsers.set(this.email, this);
        return this;
      },
      async matchPassword(candidate) {
        return candidate === this.password;
      },
    };
    fakeUsers.set(doc.email, user);
    return user;
  },
  async deleteOne(query) {
    deletedUsers += 1;
    if (query?._id) {
      for (const [email, user] of fakeUsers.entries()) {
        if (user._id === query._id) fakeUsers.delete(email);
      }
    }
    return { deletedCount: 1 };
  },
};

const fakeOtpService = {
  OtpError: FakeOtpError,
  async issueOtp(...args) {
    otpIssued += 1;
    if (otpIssueBehavior) return otpIssueBehavior(...args);
    return { email: args[0].email };
  },
  async verifyOtp(...args) {
    if (otpVerifyBehavior) return otpVerifyBehavior(...args);
    return true;
  },
};

require.cache[userModelPath] = {
  id: userModelPath,
  filename: userModelPath,
  loaded: true,
  exports: fakeUserModel,
};
require.cache[otpServicePath] = {
  id: otpServicePath,
  filename: otpServicePath,
  loaded: true,
  exports: fakeOtpService,
};

const authController = require("../controllers/authController");
const { EmailConfigurationError } = require("../services/emailService");

const createRes = () => {
  const res = {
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
  };
  return res;
};

const createReq = (body, lang = "en") => ({
  body,
  query: { lang },
  headers: {},
});

test.beforeEach(() => {
  fakeUsers.clear();
  otpIssued = 0;
  otpIssueBehavior = null;
  otpVerifyBehavior = null;
  deletedUsers = 0;
  process.env.JWT_SECRET = process.env.JWT_SECRET || "controller-test-secret";
});

test("duplicate registration is rejected before issuing an OTP", async () => {
  fakeUsers.set("sara@example.com", {
    _id: "existing",
    email: "sara@example.com",
    emailVerified: true,
  });
  const req = createReq({
    name: "Sara",
    email: "SARA@example.com",
    password: "secret123",
    phone: "0501234567",
  });
  const res = createRes();

  await authController.register(req, res, (err) => {
    if (err) throw err;
  });

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.success, false);
  assert.equal(res.body.message, "User already exists");
  assert.equal(otpIssued, 0);
  assert.equal(fakeUsers.size, 1);
});

test("registration creates an unverified user, sends an OTP, and returns no token or OTP", async () => {
  let receivedOtpArgs = null;
  otpIssueBehavior = async (args) => {
    receivedOtpArgs = args;
    return { email: args.email };
  };
  const req = createReq({
    name: "Omar",
    email: "Omar@Example.com",
    password: "secret123",
    phone: " 0501234567 ",
  });
  const res = createRes();

  await authController.register(req, res, (err) => {
    if (err) throw err;
  });

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.requiresVerification, true);
  assert.equal(res.body.data.token, undefined);
  assert.equal(JSON.stringify(res.body).includes("otp"), false);

  const user = fakeUsers.get("omar@example.com");
  assert.ok(user);
  assert.equal(user.emailVerified, false);
  assert.equal(user.phone, "0501234567");
  assert.equal(receivedOtpArgs.email, "omar@example.com");
  assert.equal(receivedOtpArgs.name, "Omar");
  assert.equal(receivedOtpArgs.language, "en");
});

test("email delivery failure removes the pending account and returns 503", async () => {
  otpIssueBehavior = async () => {
    throw new EmailConfigurationError();
  };
  const req = createReq({
    name: "Nora",
    email: "nora@example.com",
    password: "secret123",
    phone: "0501234567",
  });
  const res = createRes();

  await authController.register(req, res, (err) => {
    if (err) throw err;
  });

  assert.equal(res.statusCode, 503);
  assert.equal(res.body.success, false);
  assert.equal(fakeUsers.size, 0);
  assert.equal(deletedUsers, 1);
});

test("OTP verification activates the account and consumes the code", async () => {
  let verifyArgs = null;
  otpVerifyBehavior = async (args) => {
    verifyArgs = args;
    return true;
  };
  const user = {
    _id: "507f1f77bcf86cd799439012",
    email: "verify@example.com",
    name: "Verify",
    emailVerified: false,
    async save() {
      fakeUsers.set(this.email, this);
      return this;
    },
  };
  fakeUsers.set(user.email, user);
  const req = createReq({ email: "Verify@Example.com", otp: "123456" });
  const res = createRes();

  await authController.verifyOtp(req, res, (err) => {
    if (err) throw err;
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(verifyArgs.email, "verify@example.com");
  assert.equal(verifyArgs.otp, "123456");
  assert.equal(user.emailVerified, true);
  assert.ok(user.emailVerifiedAt instanceof Date);
});

test("login blocks accounts explicitly marked unverified", async () => {
  fakeUsers.set("blocked@example.com", {
    _id: "blocked",
    email: "blocked@example.com",
    name: "Blocked",
    emailVerified: false,
    async matchPassword(candidate) {
      return candidate === "secret123";
    },
  });
  const req = createReq({
    email: "Blocked@Example.com",
    password: "secret123",
  });
  const res = createRes();

  await authController.login(req, res, (err) => {
    if (err) throw err;
  });

  assert.equal(res.statusCode, 403);
  assert.equal(res.body.success, false);
  assert.equal(res.body.code, "EMAIL_NOT_VERIFIED");
  assert.equal(res.body.data, undefined);
});

test("login still works for legacy accounts without an emailVerified field", async () => {
  fakeUsers.set("legacy@example.com", {
    _id: "507f1f77bcf86cd799439013",
    email: "legacy@example.com",
    name: "Legacy",
    role: "user",
    async matchPassword(candidate) {
      return candidate === "secret123";
    },
  });
  const req = createReq({
    email: "legacy@example.com",
    password: "secret123",
  });
  const res = createRes();

  await authController.login(req, res, (err) => {
    if (err) throw err;
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.ok(res.body.data.token);
  assert.equal(res.body.data.user.email, "legacy@example.com");
});
