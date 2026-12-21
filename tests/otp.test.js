const test = require("node:test");
const assert = require("node:assert/strict");
const {
  generateOtp,
  hashOtp,
  verifyOtpHash,
} = require("../utils/otp");

const SECRET = "unit-test-secret";

test("generateOtp returns a cryptographically random 6-digit numeric string", () => {
  for (let i = 0; i < 50; i += 1) {
    const otp = generateOtp();
    assert.match(otp, /^\d{6}$/);
  }
  const sample = new Set(Array.from({ length: 100 }, generateOtp));
  assert.ok(sample.size > 1);
});

test("hashOtp produces a deterministic HMAC hash that never equals the OTP", () => {
  const hash = hashOtp("012345", SECRET);
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.notEqual(hash, "012345");
  assert.equal(hash, hashOtp("012345", SECRET));
  assert.notEqual(hash, hashOtp("012345", "other-secret"));
  assert.notEqual(hash, hashOtp("012346", SECRET));
});

test("hashOtp requires a configured secret", () => {
  const original = process.env.OTP_HASH_SECRET;
  const originalJwt = process.env.JWT_SECRET;
  delete process.env.OTP_HASH_SECRET;
  delete process.env.JWT_SECRET;
  try {
    assert.throws(() => hashOtp("123456"), /secret is not configured/);
  } finally {
    if (original !== undefined) process.env.OTP_HASH_SECRET = original;
    if (originalJwt !== undefined) process.env.JWT_SECRET = originalJwt;
  }
});

test("verifyOtpHash accepts the matching code only", () => {
  const hash = hashOtp("654321", SECRET);
  assert.equal(verifyOtpHash("654321", hash, SECRET), true);
  assert.equal(verifyOtpHash("654322", hash, SECRET), false);
  assert.equal(verifyOtpHash("", hash, SECRET), false);
  assert.equal(verifyOtpHash("654321", "", SECRET), false);
  assert.equal(verifyOtpHash("654321", "short", SECRET), false);
});
