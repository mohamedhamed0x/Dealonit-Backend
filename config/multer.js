const multer = require("multer");
const {
  MAX_LISTING_IMAGE_BYTES,
  MAX_LISTING_IMAGES,
  isAllowedListingImageType,
} = require("../utils/listingImage");

// Keep uploads in memory until every file passes MIME/extension filtering and
// magic-byte validation in the controller. Nothing is written to public
// `uploads/` unless validation succeeds and the request is authorized.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_LISTING_IMAGE_BYTES,
    files: MAX_LISTING_IMAGES,
    fields: 30,
  },
  fileFilter: (req, file, cb) => {
    if (!isAllowedListingImageType(file.originalname, file.mimetype)) {
      const error = new Error("errors.listingImageType");
      error.code = "INVALID_LISTING_IMAGE";
      error.status = 400;
      return cb(error);
    }
    return cb(null, true);
  },
});

const rawListingImagesUpload = upload.array("images", MAX_LISTING_IMAGES);

const listingImagesUpload = (req, res, next) =>
  rawListingImagesUpload(req, res, (err) => {
    if (
      err &&
      (err.code === "LIMIT_FILE_COUNT" ||
        (err.code === "LIMIT_UNEXPECTED_FILE" && err.field === "images"))
    ) {
      const mapped = new Error("errors.tooManyImages");
      mapped.code = "LIMIT_LISTING_IMAGES";
      mapped.status = 400;
      return next(mapped);
    }
    return next(err);
  });

module.exports = {
  upload,
  listingImagesUpload,
};
