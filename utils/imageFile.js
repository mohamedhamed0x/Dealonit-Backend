const crypto = require("crypto");
const path = require("path");

const MAX_IDENTITY_FILE_BYTES = 5 * 1024 * 1024;
const IDENTITY_MAX_FILES = 2;
const IDENTITY_IMAGE_TYPES = Object.freeze({
  "image/jpeg": Object.freeze({ extension: ".jpg", aliases: [".jpg", ".jpeg"] }),
  "image/png": Object.freeze({ extension: ".png", aliases: [".png"] }),
});

const normalizeFileName = (value) =>
  String(value || "").replace(/\0/g, "").trim();

const getFileExtension = (filename) =>
  path.extname(normalizeFileName(filename)).toLowerCase();

const normalizeMimeType = (value) =>
  String(value || "").trim().toLowerCase();

/** Detect the real image type from magic bytes; returns null when unrecognized. */
const detectImageMime = (buffer) => {
  if (!Buffer.isBuffer(buffer)) return null;
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return "image/jpeg";
  }
  const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (
    buffer.length >= pngSignature.length &&
    pngSignature.every((byte, index) => buffer[index] === byte)
  ) {
    return "image/png";
  }
  return null;
};

/** Check declared MIME type and original extension agree on an allowed type. */
const isAllowedIdentityImageType = (filename, mimeType) => {
  const declaredMime = normalizeMimeType(mimeType);
  const typeConfig = IDENTITY_IMAGE_TYPES[declaredMime];
  if (!typeConfig) return false;
  const extension = getFileExtension(filename);
  return typeConfig.aliases.includes(extension);
};

/**
 * Validate a candidate identity image using filename extension, declared MIME
 * type, real magic bytes, and byte length.
 */
const validateIdentityImage = ({
  filename,
  originalName,
  mimeType,
  buffer,
} = {}) => {
  const name = filename ?? originalName;
  const declaredMime = normalizeMimeType(mimeType);
  const typeConfig = IDENTITY_IMAGE_TYPES[declaredMime];
  if (!typeConfig) return { valid: false, reason: "unsupported_type" };

  const extension = getFileExtension(name);
  if (!typeConfig.aliases.includes(extension)) {
    return { valid: false, reason: "extension_mismatch" };
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { valid: false, reason: "empty_file" };
  }
  if (buffer.length > MAX_IDENTITY_FILE_BYTES) {
    return { valid: false, reason: "too_large" };
  }
  const detectedMime = detectImageMime(buffer);
  if (detectedMime !== declaredMime) {
    return { valid: false, reason: "content_mismatch" };
  }

  return {
    valid: true,
    mimeType: declaredMime,
    extension: typeConfig.extension,
  };
};

/** Generate a server-controlled random filename with the canonical extension. */
const generateSafeFilename = (mimeType, randomBytes = crypto.randomBytes) => {
  const typeConfig = IDENTITY_IMAGE_TYPES[normalizeMimeType(mimeType)];
  if (!typeConfig) throw new Error("Unsupported identity image type");
  return `${randomBytes(16).toString("hex")}${typeConfig.extension}`;
};

/**
 * Resolve a stored private relative key inside baseDir, rejecting traversal,
 * absolute paths, drive letters, empty segments, and null bytes.
 */
const resolvePrivateStoragePath = (baseDir, storageKey) => {
  if (typeof storageKey !== "string" || !storageKey || storageKey.includes("\0")) {
    return null;
  }
  const normalized = storageKey.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    normalized.includes(":") ||
    normalized.endsWith("/")
  ) {
    return null;
  }
  const segments = normalized.split("/");
  if (
    segments.some(
      (segment) => !segment || segment === "." || segment === "..",
    )
  ) {
    return null;
  }
  const resolvedRoot = path.resolve(baseDir);
  const target = path.resolve(resolvedRoot, ...segments);
  if (!target.startsWith(resolvedRoot + path.sep)) return null;
  return target;
};

module.exports = {
  MAX_IDENTITY_FILE_BYTES,
  IDENTITY_MAX_FILES,
  IDENTITY_IMAGE_TYPES,
  detectImageMime,
  isAllowedIdentityImageType,
  validateIdentityImage,
  generateSafeFilename,
  resolvePrivateStoragePath,
};
