const path = require("path");
const mongoose = require("mongoose");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const User = require("../models/User");

/**
 * Manual, idempotent admin bootstrap.
 *
 * This script is intentionally never imported or executed by the server
 * startup path. It must be run explicitly with `npm run seed:admin` after
 * setting ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD in the backend runtime
 * environment. It never modifies an existing account.
 */

const MIN_ADMIN_PASSWORD_LENGTH = 12;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ADMIN_PASSWORD_RULES = Object.freeze([
  {
    pattern: /[A-Z]/,
    message: "ADMIN_PASSWORD must include at least one uppercase letter.",
  },
  {
    pattern: /[a-z]/,
    message: "ADMIN_PASSWORD must include at least one lowercase letter.",
  },
  {
    pattern: /[0-9]/,
    message: "ADMIN_PASSWORD must include at least one number.",
  },
  {
    pattern: /[^A-Za-z0-9\s]/,
    message: "ADMIN_PASSWORD must include at least one special character.",
  },
]);

const normalizeAdminEmail = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase();

const validateAdminEnv = (env = process.env) => {
  const name = typeof env.ADMIN_NAME === "string" ? env.ADMIN_NAME.trim() : "";
  const email = normalizeAdminEmail(env.ADMIN_EMAIL);
  const password =
    typeof env.ADMIN_PASSWORD === "string" ? env.ADMIN_PASSWORD : "";

  const errors = [];
  if (!name) errors.push("ADMIN_NAME is required.");
  if (!email) {
    errors.push("ADMIN_EMAIL is required.");
  } else if (!EMAIL_PATTERN.test(email)) {
    errors.push("ADMIN_EMAIL must be a valid email address.");
  }
  if (!password) {
    errors.push("ADMIN_PASSWORD is required.");
  } else {
    if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
      errors.push(
        `ADMIN_PASSWORD must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters.`,
      );
    }
    for (const rule of ADMIN_PASSWORD_RULES) {
      if (!rule.pattern.test(password)) {
        errors.push(rule.message);
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, values: null };
  }
  return {
    valid: true,
    errors: [],
    values: { name, email, password },
  };
};

const isDuplicateKeyError = (error) =>
  Boolean(
    error &&
      (error.code === 11000 ||
        error.code === 11001 ||
        (error.name === "MongoServerError" &&
          /E11000/.test(error.message || ""))),
  );

const classifyExistingAccount = (existing, logger) => {
  const role = String(existing?.role || "")
    .trim()
    .toLowerCase();
  if (role === "admin") {
    logger.log("Admin account already exists; no changes were made.");
    return { status: "exists" };
  }
  logger.error(
    "An account with this email already exists and is not an admin. No changes were made. Manual authorization is required to grant admin access.",
  );
  return { status: "non_admin_exists" };
};

const run = async ({
  mongooseInstance = mongoose,
  UserModel = User,
  uri = process.env.MONGO_URI,
  env = process.env,
  logger = console,
  now = () => new Date(),
} = {}) => {
  const validation = validateAdminEnv(env);
  const errors = [...validation.errors];
  if (!uri) {
    errors.push(
      "MONGO_URI is not configured. Set MONGO_URI in dealOnIt-main/.env before running this seed script.",
    );
  }
  if (errors.length > 0) {
    logger.error(`BLOCKED: ${errors.join(" ")}`);
    return { status: "blocked", errors };
  }

  const { name, email, password } = validation.values;

  try {
    await mongooseInstance.connect(uri);

    const existing = await UserModel.findOne({ email });
    if (existing) {
      return classifyExistingAccount(existing, logger);
    }

    try {
      await UserModel.create({
        name,
        email,
        password,
        role: "admin",
        emailVerified: true,
        emailVerifiedAt: now(),
      });
      logger.log("Admin account created successfully.");
      return { status: "created" };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const raced = await UserModel.findOne({ email });
      if (raced) {
        return classifyExistingAccount(raced, logger);
      }
      logger.error(
        "Admin seeding stopped because a duplicate email was detected. No changes were made.",
      );
      return { status: "duplicate_conflict" };
    }
  } finally {
    try {
      await mongooseInstance.disconnect();
    } catch {
      logger.error("Warning: failed to disconnect from MongoDB.");
    }
  }
};

if (require.main === module) {
  run()
    .then((result) => {
      if (
        ["blocked", "non_admin_exists", "duplicate_conflict"].includes(
          result.status,
        )
      ) {
        process.exitCode = 1;
      }
    })
    .catch(() => {
      console.error(
        "Admin seeding failed. Check configuration and database connectivity.",
      );
      process.exitCode = 1;
    });
}

module.exports = {
  MIN_ADMIN_PASSWORD_LENGTH,
  ADMIN_PASSWORD_RULES,
  normalizeAdminEmail,
  validateAdminEnv,
  isDuplicateKeyError,
  run,
};
