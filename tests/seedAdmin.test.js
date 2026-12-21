const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MIN_ADMIN_PASSWORD_LENGTH,
  normalizeAdminEmail,
  validateAdminEnv,
  run,
} = require("../scripts/seedAdmin");

const validEnv = () => ({
  ADMIN_NAME: "  Site Admin  ",
  ADMIN_EMAIL: "  Admin@Example.COM ",
  ADMIN_PASSWORD: "secret-pass",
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

test("validateAdminEnv requires all admin variables and validates email and password length", () => {
  const empty = validateAdminEnv({});
  assert.equal(empty.valid, false);
  assert.equal(empty.values, null);
  assert.ok(empty.errors.some((message) => /ADMIN_NAME/.test(message)));
  assert.ok(empty.errors.some((message) => /ADMIN_EMAIL/.test(message)));
  assert.ok(empty.errors.some((message) => /ADMIN_PASSWORD/.test(message)));

  const badEmail = validateAdminEnv({ ...validEnv(), ADMIN_EMAIL: "not-email" });
  assert.equal(badEmail.valid, false);
  assert.ok(badEmail.errors.some((message) => /valid email/.test(message)));

  const shortPassword = validateAdminEnv({
    ...validEnv(),
    ADMIN_PASSWORD: "a".repeat(MIN_ADMIN_PASSWORD_LENGTH - 1),
  });
  assert.equal(shortPassword.valid, false);
  assert.ok(shortPassword.errors.some((message) => /at least 6/.test(message)));
  assert.equal(
    shortPassword.errors.join(" ").includes("secret"),
    false,
  );
});

test("normalizeAdminEmail and validateAdminEnv trim name and normalize email consistently", () => {
  assert.equal(normalizeAdminEmail("  ADMIN@Example.COM "), "admin@example.com");
  const result = validateAdminEnv(validEnv());
  assert.equal(result.valid, true);
  assert.deepEqual(result.values, {
    name: "Site Admin",
    email: "admin@example.com",
    password: "secret-pass",
  });
});

test("run is blocked without required env values and never connects or creates", async () => {
  const fake = createFakeDb();
  const logs = safeLogger();
  const result = await run({
    mongooseInstance: fake.mongooseInstance,
    UserModel: fake.UserModel,
    uri: "mongodb://example/test",
    env: { ...validEnv(), ADMIN_PASSWORD: "12345" },
    logger: logs.logger,
  });
  assert.equal(result.status, "blocked");
  assert.equal(fake.calls.connect, 0);
  assert.equal(fake.calls.disconnect, 0);
  assert.equal(fake.calls.create.length, 0);
  assert.match(logs.errors[0], /BLOCKED/);
  assert.match(logs.errors[0], /ADMIN_PASSWORD/);
  assert.equal(logs.errors[0].includes("12345"), false);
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
  assert.deepEqual(fake.calls.create[0], {
    name: "Site Admin",
    email: "admin@example.com",
    password: "secret-pass",
    role: "admin",
    emailVerified: true,
    emailVerifiedAt: fixedNow,
  });
  assert.equal(logs.errors.length, 0);
  assert.equal(logs.logs.join(" ").includes("secret-pass"), false);
  assert.equal(JSON.stringify(result).includes("secret-pass"), false);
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
      ADMIN_PASSWORD: "new-password",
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
  assert.equal(logs.errors[0].includes("secret-pass"), false);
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
