/**
 * Public listing responses must not expose owner-only pricing metadata.
 *
 * The advertised selling price (`price`) and all public listing fields remain
 * visible, but the pricing option selected by the advertiser, the prepaid
 * snapshot, the Amanah acknowledgement and the activation/expiry timestamps
 * are only for the authenticated advertisement owner. Admin views keep their
 * dedicated, admin-authorized endpoints.
 */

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

const serializeListingForViewer = (listing, viewer) => {
  const plain = toPlainListing(listing);
  if (!plain) return plain;
  if (isListingOwner(plain, viewer)) return plain;
  for (const field of OWNER_ONLY_PRICING_FIELDS) {
    delete plain[field];
  }
  return plain;
};

const serializeListingsForViewer = (listings, viewer) =>
  Array.isArray(listings)
    ? listings.map((listing) => serializeListingForViewer(listing, viewer))
    : listings;

module.exports = {
  OWNER_ONLY_PRICING_FIELDS,
  getListingOwnerId,
  isListingOwner,
  serializeListingForViewer,
  serializeListingsForViewer,
};
