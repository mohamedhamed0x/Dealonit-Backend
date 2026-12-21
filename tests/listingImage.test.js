const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  MAX_LISTING_IMAGE_BYTES,
  MAX_LISTING_IMAGES,
  isAllowedListingImageType,
  validateListingImage,
  validateListingImages,
  generateListingFilename,
  saveListingImages,
  deleteListingImages,
} = require("../utils/listingImage");

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "listing-image-"));

test("isAllowedListingImageType requires matching JPEG/PNG MIME and extension", () => {
  assert.equal(isAllowedListingImageType("photo.jpg", "image/jpeg"), true);
  assert.equal(isAllowedListingImageType("photo.JPEG", "image/jpeg"), true);
  assert.equal(isAllowedListingImageType("scan.png", "image/png"), true);
  assert.equal(isAllowedListingImageType("photo.png", "image/jpeg"), false);
  assert.equal(isAllowedListingImageType("photo.jpg", "image/png"), false);
  assert.equal(isAllowedListingImageType("photo.heic", "image/heic"), false);
  assert.equal(isAllowedListingImageType("photo.gif", "image/gif"), false);
  assert.equal(isAllowedListingImageType("photo", "image/jpeg"), false);
});

test("validateListingImage verifies magic bytes, size, and type", () => {
  assert.deepEqual(
    validateListingImage({
      filename: "photo.jpg",
      mimeType: "image/jpeg",
      buffer: JPEG,
    }),
    { valid: true, mimeType: "image/jpeg", extension: ".jpg" },
  );
  assert.equal(
    validateListingImage({
      filename: "scan.PNG",
      mimeType: "image/png",
      buffer: PNG,
    }).valid,
    true,
  );
  assert.equal(
    validateListingImage({
      filename: "fake.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.from("not an image"),
    }).reason,
    "content_mismatch",
  );
  assert.equal(
    validateListingImage({
      filename: "photo.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.alloc(0),
    }).reason,
    "empty_file",
  );
  assert.equal(
    validateListingImage({
      filename: "huge.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.alloc(MAX_LISTING_IMAGE_BYTES + 1, 0xff),
    }).reason,
    "too_large",
  );
  assert.equal(
    validateListingImage({
      filename: "photo.heic",
      mimeType: "image/heic",
      buffer: JPEG,
    }).reason,
    "unsupported_type",
  );
});

test("validateListingImages rejects more than five files and maps error keys", () => {
  const six = Array.from({ length: MAX_LISTING_IMAGES + 1 }, () => ({
    originalname: "photo.jpg",
    mimetype: "image/jpeg",
    buffer: JPEG,
  }));
  const tooMany = validateListingImages(six);
  assert.equal(tooMany.valid, false);
  assert.equal(tooMany.reason, "too_many_files");
  assert.equal(tooMany.key, "errors.tooManyImages");

  const invalid = validateListingImages([
    { originalname: "photo.jpg", mimetype: "image/jpeg", buffer: JPEG },
    { originalname: "fake.jpg", mimetype: "image/jpeg", buffer: Buffer.from("nope") },
  ]);
  assert.equal(invalid.valid, false);
  assert.equal(invalid.index, 1);
  assert.equal(invalid.key, "errors.listingImageInvalid");
});

test("generateListingFilename returns random server-controlled safe names", () => {
  const random = () => Buffer.alloc(16, 0xab);
  assert.equal(generateListingFilename("image/jpeg", random), "ab".repeat(16) + ".jpg");
  assert.equal(generateListingFilename("image/png", random), "ab".repeat(16) + ".png");
  assert.throws(() => generateListingFilename("image/heic", random));
});

test("saveListingImages writes only validated images with generated names", async () => {
  const dir = tempDir();
  try {
    const files = [
      { originalname: "../../photo.JPG", mimetype: "image/jpeg", buffer: JPEG },
      { originalname: "scan.png", mimetype: "image/png", buffer: PNG },
    ];
    const names = await saveListingImages(files, { uploadDir: dir });
    assert.equal(names.length, 2);
    assert.match(names[0], /^[0-9a-f]{32}\.jpg$/);
    assert.match(names[1], /^[0-9a-f]{32}\.png$/);
    assert.equal(fs.existsSync(path.join(dir, names[0])), true);
    assert.equal(fs.existsSync(path.join(dir, names[1])), true);

    await assert.rejects(
      () =>
        saveListingImages(
          [{ originalname: "fake.jpg", mimetype: "image/jpeg", buffer: Buffer.from("bad") }],
          { uploadDir: dir },
        ),
      (error) =>
        error.code === "INVALID_LISTING_IMAGE" &&
        error.message === "errors.listingImageInvalid",
    );
    assert.equal(fs.readdirSync(dir).length, 2);

    await deleteListingImages(names, { uploadDir: dir });
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
