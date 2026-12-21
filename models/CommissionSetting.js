const mongoose = require("mongoose");

const CommissionSettingSchema = new mongoose.Schema(
  {
    amountMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value) => Number.isSafeInteger(value),
        message: "Commission amount must be a whole number of minor units",
      },
    },
    currency: {
      type: String,
      enum: ["SAR"],
      required: true,
      default: "SAR",
    },
    version: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value) => Number.isSafeInteger(value),
        message: "Commission version must be a whole number",
      },
    },
    isActive: {
      type: Boolean,
      required: true,
      default: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    deactivatedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
);

CommissionSettingSchema.index({ version: 1 }, { unique: true });
CommissionSettingSchema.index(
  { isActive: 1 },
  { unique: true, partialFilterExpression: { isActive: true } },
);

module.exports = mongoose.model("CommissionSetting", CommissionSettingSchema);
