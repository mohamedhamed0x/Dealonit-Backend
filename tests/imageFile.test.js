const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const {
  MAX_IDENTITY_FILE_BYTES,
  detectImageMime,
  isAllowedIdentityImageType,
  validateIdentityImage,
  generateSafeFilename,
  resolvePrivateStoragePath,
} = require("../utils/imageFile");

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

test("detectImageMime identifies JPEG and PNG by magic bytes only", () => {
  assert.equal(detectImageMime(JPEG), "image/jpeg");
  assert.equal(detectImageMime(PNG), "image/png");
  assert.equal(detectImageMime(Buffer.from("GIF89a")), null);
  assert.equal(detectImageMime(Buffer.from("hello")), null);
  assert.equal(detectImageMime(null), null);
});

test("isAllowedIdentityImageType requires matching MIME and extension", () => {
  assert.equal(isAllowedIdentityImageType("id.jpg", "image/jpeg"), true);
  assert.equal(isAllowedIdentityImageType("id.JPEG", "image/jpeg"), true);
  assert.equal(isAllowedIdentityImageType("id.png", "image/png"), true);
  assert.equal(isAllowedIdentityImageType("id.png", "image/jpeg"), false);
  assert.equal(isAllowedIdentityImageType("id.jpg", "image/png"), false);
  assert.equal(isAllowedIdentityImageType("id.gif", "image/gif"), false);
  assert.equal(isAllowedIdentityImageType("id.jpg", "image/gif"), false);
  assert.equal(isAllowedIdentityImageType("id", "image/jpeg"), false);
});

test("validateIdentityImage accepts genuine JPG/JPEG and PNG files", () => {
  const jpg = validateIdentityImage({
    filename: "front.jpg",
    mimeType: "image/jpeg",
    buffer: JPEG,
  });
  assert.equal(jpg.valid, true);
  assert.equal(jpg.mimeType, "image/jpeg");
  assert.equal(jpg.extension, ".jpg");

  const png = validateIdentityImage({
    filename: "back.PNG",
    mimeType: "image/png",
    buffer: PNG,
  });
  assert.equal(png.valid, true);
  assert.equal(png.mimeType, "image/png");
  assert.equal(png.extension, ".png");
});

test("validateIdentityImage rejects unsupported MIME, spoofed extensions and content", () => {
  assert.equal(
    validateIdentityImage({
      filename: "id.gif",
      mimeType: "image/gif",
      buffer: JPEG,
    }).reason,
    "unsupported_type",
  );
  assert.equal(
    validateIdentityImage({
      filename: "id.png",
      mimeType: "image/jpeg",
      buffer: JPEG,
    }).reason,
    "extension_mismatch",
  );
  assert.equal(
    validateIdentityImage({
      filename: "id.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.from("not an image"),
    }).reason,
    "content_mismatch",
  );
  assert.equal(
    validateIdentityImage({
      filename: "id.jpg",
      mimeType: "image/jpeg",
      buffer: PNG,
    }).reason,
    "content_mismatch",
  );
});

test("validateIdentityImage rejects empty and oversized files", () => {
  assert.equal(
    validateIdentityImage({
      filename: "id.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.alloc(0),
    }).reason,
    "empty_file",
  );
  const oversized = Buffer.alloc(MAX_IDENTITY_FILE_BYTES + 1);
  oversized[0] = 0xff;
  oversized[1] = 0xd8;
  oversized[2] = 0xff;
  assert.equal(
    validateIdentityImage({
      filename: "id.jpg",
      mimeType: "image/jpeg",
      buffer: oversized,
    }).reason,
    "too_large",
  );
});

test("generateSafeFilename produces random server-controlled names", () => {
  const first = generateSafeFilename("image/jpeg");
  const second = generateSafeFilename("image/jpeg");
  assert.match(first, /^[a-f0-9]{32}\.jpg$/);
  assert.match(second, /^[a-f0-9]{32}\.jpg$/);
  assert.notEqual(first, second);
  assert.match(generateSafeFilename("image/png"), /^[a-f0-9]{32}\.png$/);
  assert.equal(generateSafeFilename("image/jpeg", () => Buffer.alloc(16, 0xab)), `${"ab".repeat(16)}.jpg`);
  assert.throws(() => generateSafeFilename("image/gif"));
  assert.throws(() => generateSafeFilename("text/html"));
});

test("resolvePrivateStoragePath blocks traversal, absolute and malformed keys", () => {
  const root = path.resolve("/tmp/private-root");
  const valid = resolvePrivateStoragePath(root, "identities/abc.jpg");
  assert.equal(valid, path.join(root, "identities", "abc.jpg"));

  const invalidKeys = [
    "",
    null,
    undefined,
    "../secret.txt",
    "identities/../../secret.txt",
    "identities/./abc.jpg",
    "identities//abc.jpg",
    "identities/",
    "/etc/passwd",
    "C:/Windows/win.ini",
    "C:\\Windows\\win.ini",
    "identities\\..\\secret.txt",
    "identities/abc.jpg\0.png",
  ];
  for (const key of invalidKeys) {
    assert.equal(resolvePrivateStoragePath(root, key), null, `expected reject: ${key}`);
  }
});
