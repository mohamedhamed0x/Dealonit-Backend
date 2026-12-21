const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { detectImageMime } = require("./imageFile");

const MAX_LISTING_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_LISTING_IMAGES = 5;
const LISTING_IMAGE_TYPES = Object.freeze({
  "image/jpeg": Object.freeze({ extension: ".jpg", aliases: [".jpg", ".jpeg"] }),
  "image/png": Object.freeze({ extension: ".png", aliases: [".png"] }),
});

const normalizeFileName = (value) =>
  String(value || "").replace(/\0/g, "").trim();

const getFileExtension = (filename) =>
  path.extname(normalizeFileName(filename)).toLowerCase();

const normalizeMimeType = (value) =>
  String(value || "").trim().toLowerCase();

const isAllowedListingImageType = (filename, mimeType) => {
  const declaredMime = normalizeMimeType(mimeType);
  const typeConfig = LISTING_IMAGE_TYPES[declaredMime];
  if (!typeConfig) return false;
  return typeConfig.aliases.includes(getFileExtension(filename));
};

/**
 * Validate a listing image using filename extension, declared MIME type,
 * real magic bytes, and byte length. Mirrors the identity document checks
 * while keeping listing limits/policy explicit.
 */
const validateListingImage = ({
  filename,
  originalName,
  mimeType,
  buffer,
} = {}) => {
  const name = filename ?? originalName;
  const declaredMime = normalizeMimeType(mimeType);
  const typeConfig = LISTING_IMAGE_TYPES[declaredMime];
  if (!typeConfig) return { valid: false, reason: "unsupported_type" };

  const extension = getFileExtension(name);
  if (!typeConfig.aliases.includes(extension)) {
    return { valid: false, reason: "extension_mismatch" };
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { valid: false, reason: "empty_file" };
  }
  if (buffer.length > MAX_LISTING_IMAGE_BYTES) {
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

const errorKeyForImageReason = (reason) => {
  if (reason === "too_many_files") return "errors.tooManyImages";
  if (reason === "too_large") return "errors.listingImageSize";
  if (reason === "unsupported_type" || reason === "extension_mismatch") {
    return "errors.listingImageType";
  }
  return "errors.listingImageInvalid";
};

/** Validate all memory-stored Multer files before any disk write. */
const validateListingImages = (files) => {
  const list = Array.isArray(files) ? files : [];
  if (list.length > MAX_LISTING_IMAGES) {
    return {
      valid: false,
      reason: "too_many_files",
      key: errorKeyForImageReason("too_many_files"),
    };
  }
  const images = [];
  for (let index = 0; index < list.length; index += 1) {
    const file = list[index] || {};
    const result = validateListingImage({
      filename: file.originalname,
      mimeType: file.mimetype,
      buffer: file.buffer,
    });
    if (!result.valid) {
      return {
        valid: false,
        reason: result.reason,
        key: errorKeyForImageReason(result.reason),
        index,
      };
    }
    images.push({
      mimeType: result.mimeType,
      extension: result.extension,
      buffer: file.buffer,
    });
  }
  return { valid: true, images };
};

const generateListingFilename = (mimeType, randomBytes = crypto.randomBytes) => {
  const typeConfig = LISTING_IMAGE_TYPES[normalizeMimeType(mimeType)];
  if (!typeConfig) throw new Error("Unsupported listing image type");
  return `${randomBytes(16).toString("hex")}${typeConfig.extension}`;
};

const getListingUploadDir = () => path.join(__dirname, "..", "uploads");

const deleteListingImages = async (filenames, { uploadDir } = {}) => {
  const dir = uploadDir || getListingUploadDir();
  await Promise.all(
    (Array.isArray(filenames) ? filenames : []).map(async (name) => {
      if (typeof name !== "string" || !name) return;
      try {
        await fs.promises.unlink(path.join(dir, path.basename(name)));
      } catch {
        // Best-effort cleanup only.
      }
    }),
  );
};

/**
 * Validate and persist server-named image files. On any write failure,
 * already-written files are removed so no orphaned public files remain.
 */
const saveListingImages = async (files, { uploadDir } = {}) => {
  const checked = validateListingImages(files);
  if (!checked.valid) {
    const error = new Error(checked.key);
    error.code = "INVALID_LISTING_IMAGE";
    error.status = 400;
    throw error;
  }
  if (checked.images.length === 0) return [];

  const dir = uploadDir || getListingUploadDir();
  await fs.promises.mkdir(dir, { recursive: true });
  const saved = [];
  try {
    for (const image of checked.images) {
      const filename = generateListingFilename(image.mimeType);
      await fs.promises.writeFile(path.join(dir, filename), image.buffer, {
        flag: "wx",
      });
      saved.push(filename);
    }
    return saved;
  } catch (err) {
    await deleteListingImages(saved, { uploadDir: dir });
    throw err;
  }
};

module.exports = {
  MAX_LISTING_IMAGE_BYTES,
  MAX_LISTING_IMAGES,
  LISTING_IMAGE_TYPES,
  isAllowedListingImageType,
  validateListingImage,
  validateListingImages,
  generateListingFilename,
  getListingUploadDir,
  saveListingImages,
  deleteListingImages,
  errorKeyForImageReason,
};
