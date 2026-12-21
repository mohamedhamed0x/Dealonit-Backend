const multer = require("multer");
const path = require("path");
const {
  MAX_IDENTITY_FILE_BYTES,
  IDENTITY_MAX_FILES,
  isAllowedIdentityImageType,
} = require("../utils/imageFile");

/** Root directory for private identity documents; never served statically. */
const getIdentityUploadRoot = () =>
  path.resolve(
    process.env.IDENTITY_PRIVATE_DIR ||
      path.join(__dirname, "..", "private-uploads"),
  );

/**
 * Multer instance for identity documents. Files stay in memory during MIME /
 * extension filtering and are validated by magic bytes before private writes.
 */
const createIdentityUpload = () =>
  multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_IDENTITY_FILE_BYTES,
      files: IDENTITY_MAX_FILES,
      fields: 5,
    },
    fileFilter: (req, file, cb) => {
      if (!isAllowedIdentityImageType(file.originalname, file.mimetype)) {
        const error = new Error("verification.documentInvalid");
        error.code = "INVALID_IDENTITY_FILE";
        error.status = 400;
        return cb(error);
      }
      return cb(null, true);
    },
  });

const identityUpload = createIdentityUpload();

module.exports = {
  getIdentityUploadRoot,
  createIdentityUpload,
  identityUpload,
};
