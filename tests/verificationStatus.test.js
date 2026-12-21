const test = require("node:test");
const assert = require("node:assert/strict");
const {
  VERIFICATION_STATUSES,
  normalizeVerificationStatus,
  canSubmitVerification,
  canReviewVerification,
  applyReviewDecision,
} = require("../utils/verificationStatus");

test("normalizeVerificationStatus defaults missing or unknown values to unverified", () => {
  assert.equal(normalizeVerificationStatus(undefined), "unverified");
  assert.equal(normalizeVerificationStatus(""), "unverified");
  assert.equal(normalizeVerificationStatus("bogus"), "unverified");
  assert.equal(normalizeVerificationStatus(" PENDING "), "pending");
  assert.equal(normalizeVerificationStatus("verified"), "verified");
  assert.equal(normalizeVerificationStatus("rejected"), "rejected");
});

test("only unverified and rejected users can submit a verification request", () => {
  assert.equal(canSubmitVerification("unverified"), true);
  assert.equal(canSubmitVerification("rejected"), true);
  assert.equal(canSubmitVerification("pending"), false);
  assert.equal(canSubmitVerification("verified"), false);
  assert.equal(canSubmitVerification(undefined), true);
});

test("only pending requests can be reviewed", () => {
  assert.equal(canReviewVerification("pending"), true);
  assert.equal(canReviewVerification("verified"), false);
  assert.equal(canReviewVerification("rejected"), false);
  assert.equal(canReviewVerification("unverified"), false);
});

test("review decisions transition pending requests once", () => {
  assert.equal(
    applyReviewDecision("pending", "approve"),
    VERIFICATION_STATUSES.VERIFIED,
  );
  assert.equal(
    applyReviewDecision("pending", "reject"),
    VERIFICATION_STATUSES.REJECTED,
  );
  assert.equal(applyReviewDecision("pending", "unknown"), null);
  assert.equal(applyReviewDecision("verified", "reject"), null);
  assert.equal(applyReviewDecision("rejected", "approve"), null);
});
