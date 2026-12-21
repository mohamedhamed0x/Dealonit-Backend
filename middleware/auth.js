const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { translate } = require("../utils/i18n");

exports.protect = async (req, res, next) => {
  let token;
  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith("Bearer")
  ) {
    token = req.headers.authorization.split(" ")[1];
  }
  if (!token)
    return res.status(401).json({ success: false, message: "Not authorized" });

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = await User.findById(decoded.id).select("-password");

    if (!req.user) {
      return res.status(401).json({ success: false, message: "Not authorized" });
    }

    // Only accounts explicitly marked unverified by the OTP flow are blocked.
    // Legacy accounts without the field remain authorised.
    if (req.user.emailVerified === false) {
      return res.status(403).json({
        success: false,
        code: "EMAIL_NOT_VERIFIED",
        message: translate(
          req,
          "auth.emailNotVerified",
          "Please verify your email address with the verification code before logging in",
        ),
      });
    }

    if (req.user.role) {
      req.user.role = String(req.user.role).trim().toLowerCase();
    }

    next();
  } catch (err) {
    return res.status(401).json({ success: false, message: "Token not valid" });
  }
};

/**
 * Attach req.user when a valid Bearer token is supplied, but never reject the
 * request. Used by public endpoints that need to show owner-only state to the
 * authenticated owner/admin without exposing it to anonymous visitors.
 */
exports.optionalProtect = async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer")) return next();
  const token = header.split(" ")[1];
  if (!token) return next();
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id).select("-password");
    if (user && user.emailVerified !== false) {
      if (user.role) {
        user.role = String(user.role).trim().toLowerCase();
      }
      req.user = user;
    }
  } catch {
    // Treat an invalid token as an anonymous request on public endpoints.
  }
  return next();
};

exports.authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: "Not authorized" });
    }

    const userRole = String(req.user.role || "").trim().toLowerCase();
    const allowedRoles = roles.map((role) => role.toString().trim().toLowerCase());

    if (!allowedRoles.includes(userRole)) {
      return res.status(403).json({
        success: false,
        message: `User role ${req.user.role} is not authorized`,
      });
    }

    req.user.role = userRole;
    next();
  };
};
