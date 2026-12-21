const { translate } = require("../utils/i18n");

const MULTER_ERRORS = {
  LIMIT_FILE_SIZE: { status: 413, key: "errors.fileTooLarge" },
  LIMIT_FILE_COUNT: { status: 400, key: "errors.tooManyFiles" },
  LIMIT_UNEXPECTED_FILE: { status: 400, key: "errors.unexpectedFile" },
  LIMIT_PART_COUNT: { status: 400, key: "errors.uploadFailed" },
  LIMIT_FIELD_KEY: { status: 400, key: "errors.uploadFailed" },
  LIMIT_FIELD_VALUE: { status: 400, key: "errors.uploadFailed" },
  LIMIT_FIELD_COUNT: { status: 400, key: "errors.uploadFailed" },
  INVALID_IDENTITY_FILE: { status: 400, key: "verification.documentInvalid" },
  INVALID_LISTING_IMAGE: { status: 400, key: "errors.listingImageType" },
  LIMIT_LISTING_IMAGES: { status: 400, key: "errors.tooManyImages" },
};

const resolveError = (err) => {
  if (err && err.code && MULTER_ERRORS[err.code]) {
    return MULTER_ERRORS[err.code];
  }

  if (
    err &&
    (err.name === "MulterError" ||
      (typeof err.message === "string" &&
        /multipart:|boundary not found/i.test(err.message)))
  ) {
    return { status: 400, key: "errors.invalidMultipart" };
  }

  if (err && err.code === 11000) {
    return { status: 409, key: "errors.duplicate" };
  }

  if (err && err.name === "ValidationError") {
    return { status: 400, key: "errors.validationFailed" };
  }

  if (err && err.name === "CastError") {
    return { status: 400, key: "errors.invalidId" };
  }

  if (err && (err.type === "entity.too.large" || err.status === 413)) {
    return { status: 413, key: "errors.payloadTooLarge" };
  }

  if (
    err &&
    (err.type === "entity.parse.failed" ||
      (err instanceof SyntaxError && err.status === 400))
  ) {
    return { status: 400, key: "errors.invalidJson" };
  }

  const status = Number(err && (err.statusCode || err.status)) || 500;

  if (status >= 500) {
    return { status: 500, key: "Server error" };
  }

  return { status, key: err && err.message ? err.message : "Server error" };
};

exports.errorHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);

  console.error((err && (err.stack || err.message)) || err);
  const { status, key } = resolveError(err);
  const message = translate(req, key, "Server error");

  res.status(status).json({
    success: false,
    error: message,
    message,
  });
};

exports.resolveError = resolveError;
