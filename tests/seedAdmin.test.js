const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const User = require("../models/User");
const {
  MIN_ADMIN_PASSWORD_LENGTH,
  normalizeAdminEmail,
  validateAdminEnv,
  run,
} = require("../scripts/seedAdmin");

const STRONG_PASSWORD = "Str0ng!Passw0rd";

const validEnv = () => ({
  ADMIN_NAME: "  Site Admin  ",
  ADMIN_EMAIL: "  Admin@Example.COM ",
  ADMIN_PASSWORD: STRONG_PASSWORD,
});

const createFakeDb = ({ existing = null } = {}) => {
  const store = existing ? [existing] : [];
  const calls = {
    connect: 0,
    disconnect: 0,
    findOne: [],
    create: [],
  };
  return {
    store,
    calls,
    mongooseInstance: {
      async connect() {
        calls.connect += 1;
      },
      async disconnect() {
        calls.disconnect += 1;
      },
    },
    UserModel: {
      async findOne(query) {
        calls.findOne.push(query);
        return (
          store.find(
            (user) =>
              String(user.email || "").toLowerCase() ===
              String(query.email || "").toLowerCase(),
          ) || null
        );
      },
      async create(doc) {
        calls.create.push(doc);
        const created = { _id: `u-${store.length + 1}`, ...doc };
        store.push(created);
        return created;
      },
    },
  };
};

const safeLogger = () => {
  const logs = [];
  const errors = [];
  return {
    logs,
    errors,
    logger: {
      log: (message) => logs.push(String(message)),
      error: (message) => errors.push(String(message)),
    },
  };
};

test("admin password minimum length is 12 characters", () => {
  assert.equal(MIN_ADMIN_PASSWORD_LENGTH, 12);
});

test("validateAdminEnv requires all admin variables and validates email and password", () => {
  const empty = validateAdminEnv({});
  assert.equal(empty.valid, false);
  assert.equal(empty.values, null);
  assert.ok(empty.errors.some((message) => /ADMIN_NAME/.test(message)));
  assert.ok(empty.errors.some((message) => /ADMIN_EMAIL/.test(message)));
  assert.ok(empty.errors.some((message) => /ADMIN_PASSWORD/.test(message)));
  assert.ok(
    empty.errors.some((message) => /ADMIN_PASSWORD is required/.test(message)),
  );

  const badEmail = validateAdminEnv({ ...validEnv(), ADMIN_EMAIL: "not-email" });
  assert.equal(badEmail.valid, false);
  assert.ok(badEmail.errors.some((message) => /valid email/.test(message)));
});

test("validateAdminEnv rejects passwords shorter than 12 characters and never echoes them", () => {
  const shortPasswordValue = "Short1!Aa";
  const shortPassword = validateAdminEnv({
    ...validEnv(),
    ADMIN_PASSWORD: shortPasswordValue,
  });
  assert.equal(shortPassword.valid, false);
  assert.ok(
    shortPassword.errors.some((message) => /at least 12/.test(message)),
  );
  assert.equal(shortPassword.errors.join(" ").includes(shortPasswordValue), false);
});

test("validateAdminEnv requires uppercase, lowercase, number and special characters", () => {
  const cases = [
    { password: "str0ng!passw0rd", rule: /uppercase letter/ },
    { password: "STR0NG!PASSW0RD", rule: /lowercase letter/ },
    { password: "Strong!Passwords", rule: /at least one number/ },
    { password: "Str0ngPassw0rd", rule: /special character/ },
  ];
  for (const { password, rule } of cases) {
    const result = validateAdminEnv({
      ...validEnv(),
      ADMIN_PASSWORD: password,
    });
    assert.equal(result.valid, false, `${password} should be rejected`);
    assert.ok(
      result.errors.some((message) => rule.test(message)),
      `expected ${rule} in ${JSON.stringify(result.errors)}`,
    );
    assert.equal(result.errors.join(" ").includes(password), false);
  }
});

test("validateAdminEnv accepts a strong password and trims name and normalizes email", () => {
  assert.equal(normalizeAdminEmail("  ADMIN@Example.COM "), "admin@example.com");
  const result = validateAdminEnv(validEnv());
  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.values, {
    name: "Site Admin",
    email: "admin@example.com",
    password: STRONG_PASSWORD,
  });
});

test("run is blocked for a weak password and never connects or creates", async () => {
  const fake = createFakeDb();
  const logs = safeLogger();
  const weakPassword = "12345";
  const result = await run({
    mongooseInstance: fake.mongooseInstance,
    UserModel: fake.UserModel,
    uri: "mongodb://example/test",
    env: { ...validEnv(), ADMIN_PASSWORD: weakPassword },
    logger: logs.logger,
  });
  assert.equal(result.status, "blocked");
  assert.equal(fake.calls.connect, 0);
  assert.equal(fake.calls.disconnect, 0);
  assert.equal(fake.calls.create.length, 0);
  assert.match(logs.errors[0], /BLOCKED/);
  assert.match(logs.errors[0], /ADMIN_PASSWORD/);
  assert.equal(logs.errors[0].includes(weakPassword), false);
});

test("run is blocked without MONGO_URI and never connects or creates", async () => {
  const fake = createFakeDb();
  const logs = safeLogger();
  const result = await run({
    mongooseInstance: fake.mongooseInstance,
    UserModel: fake.UserModel,
    uri: "",
    env: validEnv(),
    logger: logs.logger,
  });
  assert.equal(result.status, "blocked");
  assert.equal(fake.calls.connect, 0);
  assert.equal(fake.calls.create.length, 0);
  assert.match(logs.errors[0], /MONGO_URI/);
  assert.equal(logs.errors[0].includes(STRONG_PASSWORD), false);
});

test("run creates a verified admin using the supplied values and disconnects", async () => {
  const fake = createFakeDb();
  const logs = safeLogger();
  const fixedNow = new Date("2026-12-21T10:00:00.000Z");
  const result = await run({
    mongooseInstance: fake.mongooseInstance,
    UserModel: fake.UserModel,
    uri: "mongodb://example/test",
    env: validEnv(),
    logger: logs.logger,
    now: () => fixedNow,
  });
  assert.equal(result.status, "created");
  assert.equal(fake.calls.connect, 1);
  assert.equal(fake.calls.disconnect, 1);
  assert.equal(fake.calls.findOne.length, 1);
  assert.deepEqual(fake.calls.findOne[0], { email: "admin@example.com" });
  assert.equal(fake.calls.create.length, 1);
  // The seeder hands the plaintext password to the User model so the model's
  // pre-save hook performs the single hash; it must not pre-hash it itself.
  assert.deepEqual(fake.calls.create[0], {
    name: "Site Admin",
    email: "admin@example.com",
    password: STRONG_PASSWORD,
    role: "admin",
    emailVerified: true,
    emailVerifiedAt: fixedNow,
  });
  assert.equal(logs.errors.length, 0);
  assert.equal(logs.logs.join(" ").includes(STRONG_PASSWORD), false);
  assert.equal(JSON.stringify(result).includes(STRONG_PASSWORD), false);
});

test("seeded password is hashed exactly once by the existing User pre-save hook", async () => {
  const fake = createFakeDb();
  const logs = safeLogger();
  const createdDocs = [];
  const UserModel = {
    async findOne(query) {
      return fake.UserModel.findOne(query);
    },
    async create(doc) {
      fake.calls.create.push(doc);
      const userDoc = new User(doc);
      await new Promise((resolve, reject) => {
        User.schema.s.hooks.execPre("save", userDoc, [], (error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      createdDocs.push(userDoc);
      return userDoc;
    },
  };

  const result = await run({
    mongooseInstance: fake.mongooseInstance,
    UserModel,
    uri: "mongodb://example/test",
    env: validEnv(),
    logger: logs.logger,
    now: () => new Date("2026-12-21T10:00:00.000Z"),
  });

  assert.equal(result.status, "created");
  assert.equal(createdDocs.length, 1);
  const stored = createdDocs[0];
  assert.notEqual(stored.password, STRONG_PASSWORD);
  assert.match(stored.password, /^\$2[aby]\$\d{2}\$/);
  // A true comparison against the plaintext proves the stored value is a
  // single bcrypt hash of the plaintext (not a hash of a pre-hashed value).
  assert.equal(await bcrypt.compare(STRONG_PASSWORD, stored.password), true);
  assert.equal(await stored.matchPassword(STRONG_PASSWORD), true);
  assert.equal(stored.password.length, 60);
  assert.equal(logs.logs.join(" ").includes(STRONG_PASSWORD), false);
  assert.equal(logs.errors.length, 0);
});

test("repeated execution is idempotent and never overwrites an existing admin", async () => {
  const fake = createFakeDb();
  const logs = safeLogger();
  const runOptions = {
    mongooseInstance: fake.mongooseInstance,
    UserModel: fake.UserModel,
    uri: "mongodb://example/test",
    env: validEnv(),
    logger: logs.logger,
    now: () => new Date("2026-12-21T10:00:00.000Z"),
  };

  const first = await run(runOptions);
  assert.equal(first.status, "created");
  const original = { ...fake.store[0] };

  const second = await run({
    ...runOptions,
    env: {
      ADMIN_NAME: "Different Name",
      ADMIN_EMAIL: "ADMIN@example.com",
      ADMIN_PASSWORD: "N3w!StrongPassw0rd",
    },
  });
  assert.equal(second.status, "exists");
  assert.equal(fake.calls.create.length, 1);
  assert.equal(fake.calls.disconnect, 2);
  assert.deepEqual(fake.store[0], original);
  assert.equal(logs.errors.length, 0);
});

test("an existing non-admin account is left untouched and requires manual authorization", async () => {
  const existing = {
    _id: "u-existing",
    name: "Existing User",
    email: "admin@example.com",
    role: "user",
    emailVerified: false,
  };
  const snapshot = { ...existing };
  const fake = createFakeDb({ existing });
  const logs = safeLogger();
  const result = await run({
    mongooseInstance: fake.mongooseInstance,
    UserModel: fake.UserModel,
    uri: "mongodb://example/test",
    env: validEnv(),
    logger: logs.logger,
  });
  assert.equal(result.status, "non_admin_exists");
  assert.equal(fake.calls.create.length, 0);
  assert.equal(fake.calls.disconnect, 1);
  assert.deepEqual(existing, snapshot);
  assert.deepEqual(fake.store[0], snapshot);
  assert.match(logs.errors[0], /not an admin/i);
  assert.match(logs.errors[0], /Manual authorization/i);
  assert.equal(logs.errors[0].includes(STRONG_PASSWORD), false);
});

test("existing admin role comparison is case-insensitive and whitespace tolerant", async () => {
  const fake = createFakeDb({
    existing: {
      _id: "u-admin",
      name: "Admin",
      email: "admin@example.com",
      role: " ADMIN ",
    },
  });
  const logs = safeLogger();
  const result = await run({
    mongooseInstance: fake.mongooseInstance,
    UserModel: fake.UserModel,
    uri: "mongodb://example/test",
    env: validEnv(),
    logger: logs.logger,
  });
  assert.equal(result.status, "exists");
  assert.equal(fake.calls.create.length, 0);
  assert.equal(fake.calls.disconnect, 1);
});

test("a duplicate-key race is handled safely without creating a second account", async () => {
  const calls = { connect: 0, disconnect: 0, findOne: 0, create: 0 };
  const raced = {
    _id: "u-raced",
    name: "Raced Admin",
    email: "admin@example.com",
    role: "admin",
  };
  const fake = createFakeDb();
  const UserModel = {
    async findOne() {
      calls.findOne += 1;
      return calls.findOne === 1 ? null : raced;
    },
    async create() {
      calls.create += 1;
      const error = new Error("E11000 duplicate key");
      error.code = 11000;
      error.name = "MongoServerError";
      throw error;
    },
  };
  const logs = safeLogger();
  const result = await run({
    mongooseInstance: {
      async connect() {
        calls.connect += 1;
      },
      async disconnect() {
        calls.disconnect += 1;
      },
    },
    UserModel,
    uri: "mongodb://example/test",
    env: validEnv(),
    logger: logs.logger,
  });
  assert.equal(result.status, "exists");
  assert.equal(calls.create, 1);
  assert.equal(calls.findOne, 2);
  assert.equal(calls.disconnect, 1);
  assert.equal(fake.calls.create.length, 0);
  assert.equal(logs.errors.length, 0);
});

test("a duplicate-key error without a retrievable account reports a safe conflict", async () => {
  const calls = { disconnect: 0 };
  const UserModel = {
    async findOne() {
      return null;
    },
    async create() {
      const error = new Error("E11000 duplicate key");
      error.code = 11000;
      throw error;
    },
  };
  const logs = safeLogger();
  const result = await run({
    mongooseInstance: {
      async connect() {},
      async disconnect() {
        calls.disconnect += 1;
      },
    },
    UserModel,
    uri: "mongodb://example/test",
    env: validEnv(),
    logger: logs.logger,
  });
  assert.equal(result.status, "duplicate_conflict");
  assert.equal(calls.disconnect, 1);
  assert.match(logs.errors[0], /duplicate email/i);
  assert.equal(logs.errors[0].includes(STRONG_PASSWORD), false);
});

test("connection failures still attempt disconnect and propagate safely", async () => {
  const calls = { disconnect: 0, create: 0 };
  const logs = safeLogger();
  await assert.rejects(
    () =>
      run({
        mongooseInstance: {
          async connect() {
            throw new Error("connect failed");
          },
          async disconnect() {
            calls.disconnect += 1;
          },
        },
        UserModel: {
          async findOne() {
            return null;
          },
          async create() {
            calls.create += 1;
          },
        },
        uri: "mongodb://example/test",
        env: validEnv(),
        logger: logs.logger,
      }),
    /connect failed/,
  );
  assert.equal(calls.disconnect, 1);
  assert.equal(calls.create, 0);
});

test("unexpected failures still disconnect in finally and propagate", async () => {
  const calls = { disconnect: 0 };
  await assert.rejects(
    () =>
      run({
        mongooseInstance: {
          async connect() {},
          async disconnect() {
            calls.disconnect += 1;
          },
        },
        UserModel: {
          async findOne() {
            throw new Error("database failure");
          },
          async create() {
            throw new Error("should not create");
          },
        },
        uri: "mongodb://example/test",
        env: validEnv(),
        logger: safeLogger().logger,
      }),
    /database failure/,
  );
  assert.equal(calls.disconnect, 1);
});
