const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const UserSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true, lowercase: true },
    password: { type: String, required: true },
    phone: { type: String, trim: true },
    // Explicitly false for new OTP registrations. Legacy accounts that predate
    // email verification have no stored value and remain able to log in.
    emailVerified: { type: Boolean },
    emailVerifiedAt: { type: Date },
    verificationStatus: {
      type: String,
      enum: ["unverified", "pending", "verified", "rejected"],
      default: "unverified",
    },
    verificationRejectionReason: { type: String, trim: true, default: "" },
    verificationSubmittedAt: { type: Date },
    verificationReviewedAt: { type: Date },
    role: {
      type: String,
      enum: ["user", "admin"],
      default: "user",
      set: (value) => (value ? value.toString().trim().toLowerCase() : value),
      get: (value) => value && value.toString().toLowerCase(),
    },
    favorites: [{ type: mongoose.Schema.Types.ObjectId, ref: "Listing" }],
  },
  { timestamps: true },
);

UserSchema.pre("save", async function (next) {
  if (!this.isModified("password")) return next();
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

UserSchema.methods.matchPassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

module.exports = mongoose.model("User", UserSchema);
