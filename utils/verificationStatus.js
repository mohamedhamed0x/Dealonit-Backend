const VERIFICATION_STATUSES = Object.freeze({
  UNVERIFIED: "unverified",
  PENDING: "pending",
  VERIFIED: "verified",
  REJECTED: "rejected",
});

const VERIFICATION_STATUS_VALUES = Object.freeze(Object.values(VERIFICATION_STATUSES));
const REVIEWABLE_STATUSES = Object.freeze([
  VERIFICATION_STATUSES.PENDING,
]);

const normalizeVerificationStatus = (status) => {
  const value = String(status || "")
    .trim()
    .toLowerCase();
  return VERIFICATION_STATUS_VALUES.includes(value)
    ? value
    : VERIFICATION_STATUSES.UNVERIFIED;
};

/** Users may submit only while unverified or after a rejection. */
const canSubmitVerification = (status) =>
  [VERIFICATION_STATUSES.UNVERIFIED, VERIFICATION_STATUSES.REJECTED].includes(
    normalizeVerificationStatus(status),
  );

/** A pending request can be approved/verified or rejected exactly once. */
const canReviewVerification = (status) =>
  REVIEWABLE_STATUSES.includes(normalizeVerificationStatus(status));

/** Apply an admin review decision to a request status. */
const applyReviewDecision = (status, decision) => {
  const current = normalizeVerificationStatus(status);
  if (!canReviewVerification(current)) return null;
  if (decision === "approve" || decision === "verify" || decision === "verified") {
    return VERIFICATION_STATUSES.VERIFIED;
  }
  if (decision === "reject" || decision === "rejected") {
    return VERIFICATION_STATUSES.REJECTED;
  }
  return null;
};

module.exports = {
  VERIFICATION_STATUSES,
  VERIFICATION_STATUS_VALUES,
  normalizeVerificationStatus,
  canSubmitVerification,
  canReviewVerification,
  applyReviewDecision,
};
