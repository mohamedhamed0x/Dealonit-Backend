const express = require("express");
const { body } = require("express-validator");
const { protect, authorize } = require("../middleware/auth");
const {
  getAdminListings,
  rejectListing,
  deleteListing,
  approveListing,
} = require("../controllers/adminController");
const {
  getVerificationDocument,
  listVerificationRequests,
  reviewVerificationRequest,
} = require("../controllers/verificationController");
const {
  getCommission,
  getCommissionHistory,
  updateCommission,
} = require("../controllers/commissionController");
const { parseAmountMinor } = require("../utils/commission");

const router = express.Router();

router.get("/listings", protect, authorize("admin"), getAdminListings);
router.put(
  "/listings/:listingId/reject",
  protect,
  authorize("admin"),
  rejectListing,
);
router.delete(
  "/listings/:listingId",
  protect,
  authorize("admin"),
  deleteListing,
);

router.put(
  "/listings/:listingId/approved",
  protect,
  authorize("admin"),
  approveListing,
);

const commissionValidators = [
  body("amountMinor").custom((value) => {
    if (
      value === undefined ||
      value === null ||
      (typeof value === "string" && value.trim() === "")
    ) {
      throw new Error("commission.amountRequired");
    }
    if (parseAmountMinor(value) === null) {
      throw new Error("commission.amountPositive");
    }
    return true;
  }),
];

router.get("/commission", protect, authorize("admin"), getCommission);
router.get(
  "/commission/history",
  protect,
  authorize("admin"),
  getCommissionHistory,
);
router.put(
  "/commission",
  protect,
  authorize("admin"),
  commissionValidators,
  updateCommission,
);

router.get(
  "/verification-requests",
  protect,
  authorize("admin"),
  listVerificationRequests,
);
router.put(
  "/verification-requests/:requestId/review",
  protect,
  authorize("admin"),
  reviewVerificationRequest,
);
router.get(
  "/verification-requests/:requestId/documents/:documentId",
  protect,
  authorize("admin"),
  getVerificationDocument,
);

module.exports = router;
