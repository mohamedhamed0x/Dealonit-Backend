const fs = require("fs/promises");
const path = require("path");
const { validationResult } = require("express-validator");
const User = require("../models/User");
const VerificationRequest = require("../models/VerificationRequest");
const { translate, validationErrors } = require("../utils/i18n");
const {
  validateIdentityImage,
  generateSafeFilename,
  resolvePrivateStoragePath,
} = require("../utils/imageFile");
const { getIdentityUploadRoot } = require("../config/identityUpload");
const {
  VERIFICATION_STATUSES,
  normalizeVerificationStatus,
  canSubmitVerification,
  canReviewVerification,
  applyReviewDecision,
} = require("../utils/verificationStatus");

const MAX_DOCUMENTS = 2;
const IDENTITY_SUBDIR = "identities";

class VerificationHttpError extends Error {
  constructor(status, key, code) {
    super(key);
    this.name = "VerificationHttpError";
    this.status = status;
    this.key = key;
    this.code = code;
  }
}

const removeStoredDocuments = async (documents = []) => {
  const root = getIdentityUploadRoot();
  await Promise.all(
    documents.map(async (doc) => {
      const target = resolvePrivateStoragePath(root, doc?.storageKey);
      if (!target) return;
      try {
        await fs.unlink(target);
      } catch {
        // Ignore missing files during cleanup.
      }
    }),
  );
};

const saveUploadedDocuments = async (files) => {
  if (!Array.isArray(files) || files.length === 0) {
    throw new VerificationHttpError(
      400,
      "verification.documentsRequired",
      "VERIFICATION_DOCUMENTS_REQUIRED",
    );
  }
  if (files.length > MAX_DOCUMENTS) {
    throw new VerificationHttpError(
      400,
      "verification.tooManyDocuments",
      "VERIFICATION_TOO_MANY_DOCUMENTS",
    );
  }

  const root = getIdentityUploadRoot();
  const identityDir = path.join(root, IDENTITY_SUBDIR);

  const prepared = files.map((file) => {
    const validation = validateIdentityImage({
      filename: file?.originalname,
      mimeType: file?.mimetype,
      buffer: file?.buffer,
    });
    if (!validation.valid) {
      if (validation.reason === "too_large") {
        throw new VerificationHttpError(
          413,
          "errors.fileTooLarge",
          "VERIFICATION_DOCUMENT_TOO_LARGE",
        );
      }
      throw new VerificationHttpError(
        400,
        "verification.documentInvalid",
        "VERIFICATION_DOCUMENT_INVALID",
      );
    }
    const generatedName = generateSafeFilename(validation.mimeType);
    return {
      file,
      mimeType: validation.mimeType,
      buffer: file.buffer,
      storageKey: `${IDENTITY_SUBDIR}/${generatedName}`,
      absolutePath: path.join(identityDir, generatedName),
    };
  });

  await fs.mkdir(identityDir, { recursive: true });

  const savedDocuments = [];
  try {
    for (const item of prepared) {
      await fs.writeFile(item.absolutePath, item.buffer, { flag: "wx" });
      savedDocuments.push({
        storageKey: item.storageKey,
        originalName: String(item.file.originalname || "").trim().slice(0, 255),
        mimeType: item.mimeType,
        size: item.buffer.length,
      });
    }
  } catch (error) {
    await removeStoredDocuments(savedDocuments);
    throw error;
  }

  return savedDocuments;
};

const serializeRequest = (request) => {
  if (!request) return null;
  return {
    id: request._id,
    status: request.status,
    createdAt: request.createdAt || null,
    reviewedAt: request.reviewedAt || null,
    rejectionReason: request.rejectionReason || "",
    documents: (request.documents || []).map((doc) => ({
      id: doc._id,
      originalName: doc.originalName || "",
      mimeType: doc.mimeType || "",
      size: doc.size || 0,
    })),
  };
};

const buildStatusPayload = (user, latestRequest) => {
  const status = normalizeVerificationStatus(user.verificationStatus);
  return {
    status,
    rejectionReason:
      status === VERIFICATION_STATUSES.REJECTED
        ? user.verificationRejectionReason ||
          latestRequest?.rejectionReason ||
          ""
        : "",
    canSubmit: canSubmitVerification(status),
    submittedAt: user.verificationSubmittedAt || null,
    reviewedAt: user.verificationReviewedAt || null,
    latestRequest: serializeRequest(latestRequest),
  };
};

const respondWithHttpError = (req, res, error) =>
  res.status(error.status).json({
    success: false,
    code: error.code,
    message: translate(req, error.key, error.message),
  });

exports.getVerificationStatus = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: translate(req, "auth.userNotFound", "User not found"),
      });
    }
    const latestRequest = await VerificationRequest.findOne({
      user: req.user._id,
    }).sort({ createdAt: -1 });
    res.json({
      success: true,
      data: buildStatusPayload(user, latestRequest),
    });
  } catch (err) {
    next(err);
  }
};

exports.submitVerification = async (req, res, next) => {
  let savedDocuments = [];
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: translate(req, "auth.userNotFound", "User not found"),
      });
    }

    const status = normalizeVerificationStatus(user.verificationStatus);
    if (!canSubmitVerification(status)) {
      const key =
        status === VERIFICATION_STATUSES.VERIFIED
          ? "verification.alreadyVerified"
          : "verification.alreadyPending";
      const code =
        status === VERIFICATION_STATUSES.VERIFIED
          ? "VERIFICATION_ALREADY_VERIFIED"
          : "VERIFICATION_ALREADY_PENDING";
      return res.status(409).json({
        success: false,
        code,
        message: translate(req, key, key),
      });
    }

    const existingPending = await VerificationRequest.findOne({
      user: user._id,
      status: "pending",
    });
    if (existingPending) {
      if (user.verificationStatus !== VERIFICATION_STATUSES.PENDING) {
        user.verificationStatus = VERIFICATION_STATUSES.PENDING;
        user.verificationSubmittedAt =
          existingPending.createdAt || new Date();
        user.verificationRejectionReason = "";
        await user.save();
      }
      return res.status(409).json({
        success: false,
        code: "VERIFICATION_ALREADY_PENDING",
        message: translate(
          req,
          "verification.alreadyPending",
          "verification.alreadyPending",
        ),
      });
    }

    try {
      savedDocuments = await saveUploadedDocuments(req.files);
    } catch (err) {
      if (err instanceof VerificationHttpError) {
        return respondWithHttpError(req, res, err);
      }
      throw err;
    }

    let request;
    try {
      request = await VerificationRequest.create({
        user: user._id,
        status: "pending",
        documents: savedDocuments,
      });
    } catch (err) {
      await removeStoredDocuments(savedDocuments);
      if (err?.code === 11000) {
        return res.status(409).json({
          success: false,
          code: "VERIFICATION_ALREADY_PENDING",
          message: translate(
            req,
            "verification.alreadyPending",
            "verification.alreadyPending",
          ),
        });
      }
      throw err;
    }

    try {
      user.verificationStatus = VERIFICATION_STATUSES.PENDING;
      user.verificationRejectionReason = "";
      user.verificationSubmittedAt = new Date();
      user.verificationReviewedAt = undefined;
      await user.save();
    } catch (err) {
      await VerificationRequest.deleteOne({ _id: request._id }).catch(() => {});
      await removeStoredDocuments(savedDocuments);
      throw err;
    }

    res.status(201).json({
      success: true,
      message: translate(
        req,
        "verification.submitted",
        "Your verification request has been submitted successfully. Your verification request will be reviewed within 24 hours.",
      ),
      data: buildStatusPayload(user, request),
    });
  } catch (err) {
    if (savedDocuments.length > 0) {
      await removeStoredDocuments(savedDocuments);
    }
    next(err);
  }
};

/** Admin-only retrieval of a privately stored identity document. */
exports.getVerificationDocument = async (req, res, next) => {
  try {
    const request = await VerificationRequest.findById(req.params.requestId);
    if (!request) {
      return res.status(404).json({
        success: false,
        message: translate(
          req,
          "verification.requestNotFound",
          "Verification request not found",
        ),
      });
    }
    const document = (request.documents || []).find(
      (doc) => String(doc._id) === String(req.params.documentId),
    );
    if (!document) {
      return res.status(404).json({
        success: false,
        message: translate(
          req,
          "verification.documentNotFound",
          "Verification document not found",
        ),
      });
    }

    const absolutePath = resolvePrivateStoragePath(
      getIdentityUploadRoot(),
      document.storageKey,
    );
    if (!absolutePath) {
      return res.status(404).json({
        success: false,
        message: translate(
          req,
          "verification.documentNotFound",
          "Verification document not found",
        ),
      });
    }

    try {
      const stat = await fs.stat(absolutePath);
      if (!stat.isFile()) throw new Error("Not a file");
    } catch {
      return res.status(404).json({
        success: false,
        message: translate(
          req,
          "verification.documentNotFound",
          "Verification document not found",
        ),
      });
    }

    const extension = path.extname(absolutePath).toLowerCase();
    const safeExtension = /^\.[a-z0-9]{2,5}$/.test(extension) ? extension : "";
    const safeId = String(document._id).replace(/[^a-zA-Z0-9_-]/g, "");
    res.setHeader(
      "Content-Type",
      document.mimeType === "image/png" ? "image/png" : "image/jpeg",
    );
    res.setHeader(
      "Content-Disposition",
      `inline; filename="identity-${safeId}${safeExtension}"`,
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.sendFile(absolutePath);
  } catch (err) {
    next(err);
  }
};

const serializeAdminRequest = (request) => {
  const populatedUser =
    request.user && typeof request.user === "object" && request.user.name !== undefined
      ? request.user
      : null;
  const populatedReviewer =
    request.reviewedBy &&
    typeof request.reviewedBy === "object" &&
    request.reviewedBy.name !== undefined
      ? request.reviewedBy
      : null;

  return {
    id: request._id,
    status: request.status,
    createdAt: request.createdAt || null,
    updatedAt: request.updatedAt || null,
    reviewedAt: request.reviewedAt || null,
    rejectionReason: request.rejectionReason || "",
    user: populatedUser
      ? {
          id: populatedUser._id,
          name: populatedUser.name || "",
          email: populatedUser.email || "",
          phone: populatedUser.phone || "",
        }
      : request.user
        ? { id: request.user }
        : null,
    reviewedBy: populatedReviewer
      ? {
          id: populatedReviewer._id,
          name: populatedReviewer.name || "",
          email: populatedReviewer.email || "",
        }
      : request.reviewedBy || null,
    documents: (request.documents || []).map((doc) => ({
      id: doc._id,
      originalName: doc.originalName || "",
      mimeType: doc.mimeType || "",
      size: doc.size || 0,
    })),
  };
};

/** Admin-only: list verification request history, optionally filtered. */
exports.listVerificationRequests = async (req, res, next) => {
  try {
    const allowedStatuses = ["pending", "verified", "rejected"];
    const requestedStatus = String(req.query.status || "")
      .trim()
      .toLowerCase();
    const filter = allowedStatuses.includes(requestedStatus)
      ? { status: requestedStatus }
      : {};

    const requests = await VerificationRequest.find(filter)
      .populate("user", "name email phone")
      .populate("reviewedBy", "name email")
      .sort({ createdAt: -1 });

    res.json({
      success: true,
      data: requests.map(serializeAdminRequest),
    });
  } catch (err) {
    next(err);
  }
};

/** Admin-only: approve or reject a pending verification request. */
exports.reviewVerificationRequest = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res
      .status(400)
      .json({ success: false, errors: validationErrors(req, errors) });
  }

  const decision = String(req.body.decision || "")
    .trim()
    .toLowerCase();
  const reason = String(req.body.reason || "").trim();

  if (decision === "reject" && !reason) {
    return res.status(400).json({
      success: false,
      errors: [
        {
          param: "reason",
          msg: translate(req, "validation.reasonRequired", "Please provide a rejection reason"),
        },
      ],
    });
  }
  if (reason.length > 1000) {
    return res.status(400).json({
      success: false,
      errors: [
        {
          param: "reason",
          msg: translate(
            req,
            "validation.reasonTooLong",
            "Rejection reason is too long (maximum 1000 characters)",
          ),
        },
      ],
    });
  }

  const nextStatus = applyReviewDecision("pending", decision);
  if (!nextStatus) {
    return res.status(400).json({
      success: false,
      errors: [
        {
          param: "decision",
          msg: translate(
            req,
            "validation.decision",
            "Decision must be approve or reject",
          ),
        },
      ],
    });
  }

  try {
    const existing = await VerificationRequest.findById(req.params.requestId);
    if (!existing) {
      return res.status(404).json({
        success: false,
        message: translate(
          req,
          "verification.requestNotFound",
          "Verification request not found",
        ),
      });
    }
    if (!canReviewVerification(existing.status)) {
      return res.status(409).json({
        success: false,
        code: "VERIFICATION_ALREADY_REVIEWED",
        message: translate(
          req,
          "verification.alreadyReviewed",
          "This verification request has already been reviewed",
        ),
      });
    }

    const reviewedAt = new Date();
    const finalReason = nextStatus === VERIFICATION_STATUSES.REJECTED ? reason : "";

    // Atomically claim the pending request so two admins cannot review twice.
    const updatedRequest = await VerificationRequest.findOneAndUpdate(
      { _id: existing._id, status: "pending" },
      {
        $set: {
          status: nextStatus,
          reviewedBy: req.user._id,
          reviewedAt,
          rejectionReason: finalReason,
        },
      },
      { new: true, runValidators: true },
    );
    if (!updatedRequest) {
      return res.status(409).json({
        success: false,
        code: "VERIFICATION_ALREADY_REVIEWED",
        message: translate(
          req,
          "verification.alreadyReviewed",
          "This verification request has already been reviewed",
        ),
      });
    }

    let updatedUser;
    try {
      updatedUser = await User.findByIdAndUpdate(
        existing.user?._id || existing.user,
        {
          $set: {
            verificationStatus: nextStatus,
            verificationRejectionReason: finalReason,
            verificationReviewedAt: reviewedAt,
          },
        },
        { new: true, runValidators: true },
      );
    } catch (err) {
      // Roll back the request claim if the user update fails.
      await VerificationRequest.findOneAndUpdate(
        { _id: existing._id, reviewedBy: req.user._id },
        {
          $set: {
            status: "pending",
            reviewedBy: null,
            reviewedAt: null,
            rejectionReason: "",
          },
        },
      ).catch(() => {});
      throw err;
    }

    if (!updatedUser) {
      await VerificationRequest.findOneAndUpdate(
        { _id: existing._id, reviewedBy: req.user._id },
        {
          $set: {
            status: "pending",
            reviewedBy: null,
            reviewedAt: null,
            rejectionReason: "",
          },
        },
      ).catch(() => {});
      return res.status(404).json({
        success: false,
        message: translate(req, "auth.userNotFound", "User not found"),
      });
    }

    const messageKey =
      nextStatus === VERIFICATION_STATUSES.VERIFIED
        ? "verification.approved"
        : "verification.rejected";

    const requestData =
      typeof updatedRequest.toObject === "function"
        ? updatedRequest.toObject()
        : updatedRequest;
    res.json({
      success: true,
      message: translate(
        req,
        messageKey,
        nextStatus === VERIFICATION_STATUSES.VERIFIED
          ? "Verification request approved"
          : "Verification request rejected",
      ),
      data: serializeAdminRequest({
        ...requestData,
        user: updatedUser,
        reviewedBy: {
          _id: req.user._id,
          name: req.user.name || "",
          email: req.user.email || "",
        },
      }),
    });
  } catch (err) {
    next(err);
  }
};
