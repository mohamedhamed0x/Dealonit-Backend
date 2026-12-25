const express = require("express");
const { body } = require("express-validator");
const {
  getProfile,
  updateProfile,
  getUserListings,
  toggleFavorite,
  getFavorites,
} = require("../controllers/userController");
const {
  getVerificationStatus,
  submitVerification,
} = require("../controllers/verificationController");
const { protect, optionalProtect } = require("../middleware/auth");
const { identityUpload } = require("../config/identityUpload");
const { isValidSaudiPhone } = require("../utils/saudiPhone");

const router = express.Router();

router.get("/profile", protect, getProfile);
router.get("/verification", protect, getVerificationStatus);
router.post(
  "/verification",
  protect,
  identityUpload.array("documents", 2),
  submitVerification,
);
router.put(
  "/me",
  protect,
  [
    body("name").optional().notEmpty(),
    body("phone")
      .optional({ nullable: true })
      .isString()
      .withMessage("validation.phone")
      .bail()
      .trim()
      .custom((value) => value === "" || isValidSaudiPhone(value))
      .withMessage("validation.phone"),
  ],
  updateProfile,
);
router.get("/:userId/listings", optionalProtect, getUserListings);
router.post("/favorites/:listingId", protect, toggleFavorite);
router.get("/favorites", protect, getFavorites);

module.exports = router;
