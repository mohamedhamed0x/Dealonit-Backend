const { validationResult } = require("express-validator");
const User = require("../models/User");
const Listing = require("../models/Listing");
const { validationErrors, translate } = require("../utils/i18n");
const {
  normalizeSaudiPhone,
  isValidSaudiPhone,
} = require("../utils/saudiPhone");
const {
  serializeListingsForViewer,
} = require("../utils/listingPrivacy");

// Public seller fields only: phone is shown for buyer contact, while email and
// other account fields are never exposed through listing responses.
const LISTING_OWNER_FIELDS = "name phone verificationStatus";

exports.getProfile = async (req, res, next) => {
  try {
    res.json({ success: true, data: req.user });
  } catch (err) {
    next(err);
  }
};

exports.updateProfile = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty())
    return res
      .status(400)
      .json({ success: false, errors: validationErrors(req, errors) });
  try {
    const allowed = ["name", "email", "phone"];
    const updates = {};
    for (const field of allowed) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }
    if (updates.phone !== undefined) {
      if (updates.phone !== null && typeof updates.phone !== "string") {
        return res.status(400).json({
          success: false,
          errors: [
            { param: "phone", msg: translate(req, "validation.phone") },
          ],
        });
      }
      const normalizedPhone = normalizeSaudiPhone(updates.phone);
      if (normalizedPhone && !isValidSaudiPhone(normalizedPhone)) {
        return res.status(400).json({
          success: false,
          errors: [
            { param: "phone", msg: translate(req, "validation.phone") },
          ],
        });
      }
      updates.phone = normalizedPhone;
    }
    const user = await User.findByIdAndUpdate(req.user._id, updates, {
      new: true,
      runValidators: true,
    }).select("-password");
    res.json({ success: true, data: user });
  } catch (err) {
    next(err);
  }
};

exports.getUserListings = async (req, res, next) => {
  try {
    const requestingUser = req.user || null;
    const isOwner =
      requestingUser &&
      String(requestingUser._id) === String(req.params.userId);
    // Admins use their dedicated admin endpoints for full visibility; on this
    // public profile route they only see publicly visible listings unless they
    // are the listing owner.
    const now = new Date();
    const filter = {
      userId: req.params.userId,
      ...(isOwner
        ? { status: { $nin: ["rejected", "closed"] } }
        : {
            status: { $nin: ["rejected", "closed"] },
            $or: [
              { pricingModel: { $nin: ["PREPAID", "POST_SALE_COMMISSION"] } },
              { pricingModel: "POST_SALE_COMMISSION", status: "approved" },
              {
                pricingModel: "PREPAID",
                status: "approved",
                expiresAt: { $gt: now },
              },
            ],
          }),
    };
    const listings = await Listing.find(filter)
      .populate("category")
      .populate("userId", LISTING_OWNER_FIELDS)
      .sort({ createdAt: -1 });
    res.json({
      success: true,
      data: serializeListingsForViewer(listings, requestingUser),
    });
  } catch (err) {
    next(err);
  }
};

exports.toggleFavorite = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    const idx = user.favorites.findIndex(
      (f) => f.toString() === req.params.listingId,
    );
    if (idx === -1) {
      user.favorites.push(req.params.listingId);
    } else {
      user.favorites.splice(idx, 1);
    }
    await user.save();
    res.json({ success: true, data: user.favorites });
  } catch (err) {
    next(err);
  }
};

exports.getFavorites = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id).populate({
      path: "favorites",
      populate: [
        { path: "category" },
        { path: "userId", select: LISTING_OWNER_FIELDS },
      ],
    });
    // Closed, rejected, unpaid prepaid and expired prepaid listings are not
    // publicly visible and must not leak through a user's favorites list.
    const now = Date.now();
    const favorites = (user.favorites || []).filter((listing) => {
      if (!listing) return false;
      if (["rejected", "closed"].includes(listing.status)) return false;
      if (listing.pricingModel === "POST_SALE_COMMISSION") {
        return listing.status === "approved";
      }
      if (listing.pricingModel === "PREPAID") {
        if (listing.status !== "approved" || !listing.expiresAt) return false;
        const expiresAt = new Date(listing.expiresAt).getTime();
        return !Number.isNaN(expiresAt) && expiresAt > now;
      }
      return true;
    });
    res.json({
      success: true,
      data: serializeListingsForViewer(favorites, req.user),
    });
  } catch (err) {
    next(err);
  }
};
