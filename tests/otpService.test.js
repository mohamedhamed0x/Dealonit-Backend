const test = require("node:test");
const assert = require("node:assert/strict");
const { issueOtp, verifyOtp, OtpError } = require("../services/otpService");

const SECRET = "otp-service-test-secret";

const createStore = () => {
  const records = new Map();
  const key = (email, purpose) => `${email}:${purpose}`;
  return {
    records,
    async findByEmail(email, purpose) {
      const value = records.get(key(email, purpose));
      return value ? { ...value } : null;
    },
    async save(record) {
      records.set(key(record.email, record.purpose), { ...record });
      return { ...record };
    },
    async deleteByEmail(email, purpose) {
      records.delete(key(email, purpose));
    },
    async incrementAttempts(email, purpose) {
      const value = records.get(key(email, purpose));
      if (!value) return null;
      value.attempts = (value.attempts || 0) + 1;
      return { ...value };
    },
  };
};

const setup = () => {
  const store = createStore();
  const sent = [];
  let current = new Date("2026-01-01T00:00:00.000Z");
  const emailSender = async ({ to, otp }) => {
    sent.push({ to, otp });
  };
  const deps = {
    store,
    emailSender,
    now: () => current,
    secret: SECRET,
  };
  return {
    store,
    sent,
    deps,
    advance: (ms) => {
      current = new Date(current.getTime() + ms);
    },
  };
};

test("issueOtp stores only a hash, sends the code by email, and returns no OTP", async () => {
  const { store, sent, deps } = setup();
  const result = await issueOtp(
    { email: "User@Example.com", name: "Sara", language: "en" },
    deps,
  );

  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "user@example.com");
  assert.match(sent[0].otp, /^\d{6}$/);

  const record = store.records.get("user@example.com:registration");
  assert.ok(record);
  assert.notEqual(record.otpHash, sent[0].otp);
  assert.match(record.otpHash, /^[a-f0-9]{64}$/);
  assert.equal(record.attempts, 0);
  assert.equal(record.lastSentAt.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(record.expiresAt.toISOString(), "2026-01-01T00:05:00.000Z");
  assert.equal(JSON.stringify(result).includes(sent[0].otp), false);
});

test("resend cooldown blocks requests for 60 seconds and reports remaining time", async () => {
  const { deps, sent, advance } = setup();
  await issueOtp({ email: "a@example.com", language: "en" }, deps);
  advance(30 * 1000);

  await assert.rejects(
    () => issueOtp({ email: "a@example.com", language: "en" }, deps),
    (error) => {
      assert.ok(error instanceof OtpError);
      assert.equal(error.key, "auth.otpResendCooldown");
      assert.equal(error.status, 429);
      assert.equal(error.retryAfterSeconds, 30);
      return true;
    },
  );
  assert.equal(sent.length, 1);

  advance(30 * 1000);
  await issueOtp({ email: "a@example.com", language: "en" }, deps);
  assert.equal(sent.length, 2);
});

test("resending invalidates the previous code", async () => {
  const { deps, sent, advance } = setup();
  await issueOtp({ email: "b@example.com", language: "en" }, deps);
  const firstOtp = sent[0].otp;

  advance(60 * 1000);
  await issueOtp({ email: "b@example.com", language: "en" }, deps);
  const secondOtp = sent[1].otp;

  if (firstOtp !== secondOtp) {
    await assert.rejects(
      () => verifyOtp({ email: "b@example.com", otp: firstOtp }, deps),
      (error) => error instanceof OtpError && error.key === "auth.otpInvalid",
    );
  }
  assert.equal(
    await verifyOtp({ email: "b@example.com", otp: secondOtp }, deps),
    true,
  );
});

test("OTP expires after five minutes", async () => {
  const { deps, sent, store, advance } = setup();
  await issueOtp({ email: "c@example.com", language: "en" }, deps);
  advance(5 * 60 * 1000);

  await assert.rejects(
    () => verifyOtp({ email: "c@example.com", otp: sent[0].otp }, deps),
    (error) => error instanceof OtpError && error.key === "auth.otpExpired",
  );
  assert.equal(store.records.size, 0);
});

test("attempt limit blocks further guesses including the correct code", async () => {
  const { deps, sent, advance } = setup();
  await issueOtp({ email: "d@example.com", language: "en" }, deps);
  const realOtp = sent[0].otp;
  const wrongOtp = realOtp === "000000" ? "111111" : "000000";

  for (let i = 0; i < 4; i += 1) {
    await assert.rejects(
      () => verifyOtp({ email: "d@example.com", otp: wrongOtp }, deps),
      (error) => error instanceof OtpError && error.key === "auth.otpInvalid",
    );
  }
  await assert.rejects(
    () => verifyOtp({ email: "d@example.com", otp: wrongOtp }, deps),
    (error) =>
      error instanceof OtpError && error.key === "auth.otpTooManyAttempts" && error.status === 429,
  );
  await assert.rejects(
    () => verifyOtp({ email: "d@example.com", otp: realOtp }, deps),
    (error) => error instanceof OtpError && error.key === "auth.otpTooManyAttempts",
  );

  // A fresh code after cooldown resets attempts and succeeds.
  advance(60 * 1000);
  await issueOtp({ email: "d@example.com", language: "en" }, deps);
  assert.equal(
    await verifyOtp({ email: "d@example.com", otp: sent[1].otp }, deps),
    true,
  );
});

test("OTP is single use", async () => {
  const { deps, sent } = setup();
  await issueOtp({ email: "e@example.com", language: "en" }, deps);
  const otp = sent[0].otp;

  assert.equal(await verifyOtp({ email: "e@example.com", otp }, deps), true);
  await assert.rejects(
    () => verifyOtp({ email: "e@example.com", otp }, deps),
    (error) => error instanceof OtpError && error.key === "auth.otpInvalid",
  );
});

test("email delivery failure removes the stored OTP and propagates the error", async () => {
  const { store, deps } = setup();
  deps.emailSender = async () => {
    throw new Error("smtp down");
  };

  await assert.rejects(
    () => issueOtp({ email: "f@example.com", language: "en" }, deps),
    /smtp down/,
  );
  assert.equal(store.records.size, 0);
});
