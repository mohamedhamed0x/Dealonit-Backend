const test = require("node:test");
const assert = require("node:assert/strict");
const { errorHandler, resolveError } = require("../middleware/error");

test("resolveError maps Multer limit errors", () => {
  assert.deepEqual(resolveError({ code: "LIMIT_FILE_SIZE" }), {
    status: 413,
    key: "errors.fileTooLarge",
  });
  assert.deepEqual(resolveError({ code: "LIMIT_UNEXPECTED_FILE" }), {
    status: 400,
    key: "errors.unexpectedFile",
  });
  assert.deepEqual(resolveError({ code: "LIMIT_FILE_COUNT" }), {
    status: 400,
    key: "errors.tooManyFiles",
  });
  assert.deepEqual(resolveError({ code: "INVALID_IDENTITY_FILE" }), {
    status: 400,
    key: "verification.documentInvalid",
  });
  assert.deepEqual(resolveError({ code: "INVALID_LISTING_IMAGE" }), {
    status: 400,
    key: "errors.listingImageType",
  });
  assert.deepEqual(resolveError({ code: "LIMIT_LISTING_IMAGES" }), {
    status: 400,
    key: "errors.tooManyImages",
  });
});

test("resolveError maps malformed multipart and unknown Multer errors", () => {
  assert.deepEqual(
    resolveError(new Error("Multipart: Boundary not found")),
    { status: 400, key: "errors.invalidMultipart" },
  );
  assert.deepEqual(
    resolveError({ name: "MulterError", code: "LIMIT_PART_COUNT" }),
    { status: 400, key: "errors.uploadFailed" },
  );
  assert.deepEqual(
    resolveError({ name: "MulterError", code: "SOMETHING_NEW" }),
    { status: 400, key: "errors.invalidMultipart" },
  );
});

test("resolveError maps Mongoose and duplicate-key errors", () => {
  assert.deepEqual(resolveError({ code: 11000 }), {
    status: 409,
    key: "errors.duplicate",
  });
  assert.deepEqual(resolveError({ name: "ValidationError" }), {
    status: 400,
    key: "errors.validationFailed",
  });
  assert.deepEqual(resolveError({ name: "CastError" }), {
    status: 400,
    key: "errors.invalidId",
  });
});

test("resolveError maps body-parser errors", () => {
  assert.deepEqual(resolveError({ type: "entity.too.large" }), {
    status: 413,
    key: "errors.payloadTooLarge",
  });
  assert.deepEqual(resolveError({ type: "entity.parse.failed" }), {
    status: 400,
    key: "errors.invalidJson",
  });
});

test("resolveError hides unexpected 500 messages", () => {
  assert.deepEqual(resolveError(new Error("database exploded")), {
    status: 500,
    key: "Server error",
  });
});

test("resolveError keeps explicit status and translation keys", () => {
  const error = new Error("errors.uploadFailed");
  error.statusCode = 400;
  assert.deepEqual(resolveError(error), {
    status: 400,
    key: "errors.uploadFailed",
  });
});

test("errorHandler returns compatible localized shape", () => {
  const status = { code: 200 };
  const body = {};
  const res = {
    headersSent: false,
    status(code) {
      status.code = code;
      return this;
    },
    json(payload) {
      Object.assign(body, payload);
      return this;
    },
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    errorHandler(
      { code: "LIMIT_FILE_SIZE" },
      { query: { lang: "ar" }, headers: {} },
      res,
      () => {},
    );
  } finally {
    console.error = originalError;
  }

  assert.equal(status.code, 413);
  assert.equal(body.success, false);
  assert.equal(body.error, "حجم الملف كبير جدًا (الحد الأقصى 5 ميجابايت)");
  assert.equal(body.message, "حجم الملف كبير جدًا (الحد الأقصى 5 ميجابايت)");
});
