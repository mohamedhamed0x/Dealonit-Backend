/**
 * Public listing responses must not expose owner-only pricing metadata.
 *
 * The advertised selling price (`price`) and all public listing fields remain
 * visible, but the pricing option selected by the advertiser, the prepaid
 * snapshot, the Amanah acknowledgement and the activation/expiry timestamps
 * are only for the authenticated advertisement owner. Admin views keep their
 * dedicated, admin-authorized endpoints.
 */

const { normalizeVerificationStatus } = require("./verificationStatus");

// Public listing responses may only expose these seller fields. Contact phone
// is intentionally public so buyers can call the seller; email, password,
// verification documents, OTP fields and other account data must never leak.
const PUBLIC_SELLER_FIELDS = Object.freeze(["_id", "name", "phone"]);

const OWNER_ONLY_PRICING_FIELDS = Object.freeze([
  "pricingModel",
  "prepaidPricing",
  "amanahAcknowledged",
  "amanahAcknowledgedAt",
  "amanahAcknowledgementVersion",
  "activatedAt",
  "expiresAt",
  "prepaidPayment",
]);

const toPlainListing = (listing) => {
  if (!listing) return listing;
  if (typeof listing.toObject === "function") return listing.toObject();
  return { ...listing };
};

const extractOwnerId = (ownerRef) => {
  if (ownerRef === null || ownerRef === undefined) return null;
  if (typeof ownerRef === "string" || typeof ownerRef === "number") {
    return ownerRef;
  }
  if (typeof ownerRef === "object") {
    // Supports both plain populated objects ({ _id }) and Mongoose ObjectIds.
    if (ownerRef._id !== undefined && ownerRef._id !== null) {
      return ownerRef._id;
    }
    if (typeof ownerRef.toString === "function") {
      return ownerRef;
    }
  }
  return ownerRef;
};

const getListingOwnerId = (listing) => extractOwnerId(listing?.userId);

const getViewerId = (viewer) => {
  if (!viewer) return null;
  const id = viewer._id ?? viewer.id ?? null;
  return id === null || id === undefined ? null : id;
};

const isListingOwner = (listing, viewer) => {
  const ownerId = getListingOwnerId(listing);
  const viewerId = getViewerId(viewer);
  if (ownerId === null || viewerId === null) return false;
  return String(ownerId) === String(viewerId);
};

/**
 * Seller account verification is public information that must always reflect
 * the backend-stored value. When the listing owner is populated, whitelist the
 * public seller fields (id, name, phone) and normalize the verification status
 * through the same validator used by the verification workflow so an
 * arbitrary or missing value can only be exposed as "unverified". Everything
 * else on the user document (email, credentials, identity/OTP data) is
 * stripped defensively even if a query populates too much.
 */
const withSellerVerificationStatus = (listing) => {
  const owner = listing.userId;
  if (
    !owner ||
    typeof owner !== "object" ||
    Array.isArray(owner) ||
    typeof owner._bsontype === "string"
  ) {
    return listing;
  }
  const safeOwner = {};
  for (const field of PUBLIC_SELLER_FIELDS) {
    if (owner[field] !== undefined && owner[field] !== null) {
      safeOwner[field] = owner[field];
    }
  }
  safeOwner.verificationStatus = normalizeVerificationStatus(
    owner.verificationStatus,
  );
  return {
    ...listing,
    userId: safeOwner,
  };
};

const serializeListingForViewer = (listing, viewer) => {
  const plain = toPlainListing(listing);
  if (!plain) return plain;
  const safeListing = withSellerVerificationStatus(plain);
  if (isListingOwner(safeListing, viewer)) return safeListing;
  for (const field of OWNER_ONLY_PRICING_FIELDS) {
    delete safeListing[field];
  }
  return safeListing;
};

const serializeListingsForViewer = (listings, viewer) =>
  Array.isArray(listings)
    ? listings.map((listing) => serializeListingForViewer(listing, viewer))
    : listings;

module.exports = {
  PUBLIC_SELLER_FIELDS,
  OWNER_ONLY_PRICING_FIELDS,
  getListingOwnerId,
  isListingOwner,
  serializeListingForViewer,
  serializeListingsForViewer,
};
