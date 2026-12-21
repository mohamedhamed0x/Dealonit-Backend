const mongoose = require("mongoose");

const IdentityDocumentSchema = new mongoose.Schema(
  {
    storageKey: { type: String, required: true },
    originalName: { type: String, trim: true, maxlength: 255, default: "" },
    mimeType: { type: String, trim: true, default: "" },
    size: { type: Number, min: 0, default: 0 },
  },
  { _id: true },
);

const VerificationRequestSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["pending", "verified", "rejected"],
      default: "pending",
      index: true,
    },
    documents: {
      type: [IdentityDocumentSchema],
      validate: {
        validator: (docs) => Array.isArray(docs) && docs.length > 0,
        message: "At least one identity document is required",
      },
      default: undefined,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    reviewedAt: { type: Date, default: null },
    rejectionReason: { type: String, trim: true, default: "" },
  },
  { timestamps: true },
);

// Only one active (pending) request per user, even under concurrent submits.
VerificationRequestSchema.index(
  { user: 1 },
  { unique: true, partialFilterExpression: { status: "pending" } },
);

module.exports = mongoose.model("VerificationRequest", VerificationRequestSchema);
