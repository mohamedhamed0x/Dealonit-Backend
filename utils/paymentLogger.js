/**
 * Centralized payment logger.
 *
 * Wraps the structured JSON logger and adds the common payment context
 * (correlationId, internalReference, paymentId, listingId, userId,
 * paymentPurpose, provider) so every lifecycle stage produces a searchable
 * JSON entry. Emitting a log never throws: logging failures are swallowed so
 * they cannot change payment state or fail a request.
 */

const crypto = require("crypto");
const { createLogger, defaultLogger } = require("./logger");

const PAYMENT_PROVIDER = "myfatoorah";

const generateCorrelationId = () => {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return crypto.randomBytes(16).toString("hex");
};

const resolveLogger = (logger) => {
  if (logger && typeof logger.log === "function") return logger;
  return defaultLogger;
};

/**
 * Create a payment logger bound to a set of context fields.
 *
 * Options:
 * - logger: structured logger (utils/logger.js) or compatible { log } object.
 * - baseFields: context merged into every event (correlationId, listingId, ...).
 */
const createPaymentLogger = ({ logger, baseFields = {} } = {}) => {
  const sink = resolveLogger(logger);
  const base = { provider: PAYMENT_PROVIDER, ...baseFields };

  const emit = (level, event, fields = {}) => {
    try {
      const merged = { ...base, ...fields };
      sink.log(level, event, merged);
    } catch {
      // Swallow logging failures: observability must never break payments.
    }
  };

  const instance = {
    isPaymentLogger: true,
    correlationId: base.correlationId || null,
    baseFields: base,
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
    error: (event, fields) => emit("error", event, fields),
    child: (extraFields = {}) =>
      createPaymentLogger({
        logger: sink,
        baseFields: { ...base, ...extraFields },
      }),
  };

  return instance;
};

const defaultPaymentLogger = createPaymentLogger({ logger: defaultLogger });

/**
 * Extract a safe HTTP status (100-599 integer) from a provider error.
 */
const toFailureHttpStatus = (value) => {
  const status = Number(value);
  if (!Number.isInteger(status) || status < 100 || status > 599) return null;
  return status;
};

/**
 * Extract the most useful error code/message for the final outcome log.
 */
const describePaymentError = (error) => {
  const cause = error && error.cause ? error.cause : null;
  const source = cause || error || {};
  return {
    errorCode:
      (cause && cause.code) || (error && error.code) || "UNKNOWN_ERROR",
    publicErrorCode: error && error.code ? error.code : null,
    providerErrorCode:
      cause && cause.code
        ? cause.code
        : error && error.name === "MyFatoorahError"
          ? error.code
          : null,
    errorMessage:
      (source && source.message) ||
      (error && error.message) ||
      "Unknown payment error",
    failureHttpStatus: toFailureHttpStatus(
      (source && source.status) || (error && error.status),
    ),
  };
};

module.exports = {
  PAYMENT_PROVIDER,
  generateCorrelationId,
  createPaymentLogger,
  defaultPaymentLogger,
  toFailureHttpStatus,
  describePaymentError,
};
