/**
 * Reusable server-side MyFatoorah Saudi Arabia client.
 *
 * Uses only the validated configuration from config/myfatoorah.js. The API key
 * is never logged or returned to callers; all provider responses are
 * normalized into small, safe objects for the rest of the backend.
 */

const {
  assertMyFatoorahConfigured,
  MyFatoorahConfigurationError,
} = require("../config/myfatoorah");
const { createPaymentLogger } = require("../utils/paymentLogger");

const ERROR_CODES = Object.freeze({
  NOT_CONFIGURED: "MYFATOORAH_NOT_CONFIGURED",
  FETCH_UNAVAILABLE: "MYFATOORAH_FETCH_UNAVAILABLE",
  INVALID_REQUEST: "MYFATOORAH_INVALID_REQUEST",
  TIMEOUT: "MYFATOORAH_TIMEOUT",
  NETWORK_ERROR: "MYFATOORAH_NETWORK_ERROR",
  HTTP_ERROR: "MYFATOORAH_HTTP_ERROR",
  INVALID_RESPONSE: "MYFATOORAH_INVALID_RESPONSE",
  PROVIDER_ERROR: "MYFATOORAH_PROVIDER_ERROR",
});

class MyFatoorahError extends Error {
  constructor(message, { code = ERROR_CODES.PROVIDER_ERROR, status = 0, details = null } = {}) {
    super(message || "MyFatoorah request failed");
    this.name = "MyFatoorahError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const MAX_REFERENCE_LENGTH = 100;
const MAX_NAME_LENGTH = 200;

const normalizeText = (value, maxLength) => {
  if (value === undefined || value === null) return "";
  const text = String(value).trim();
  return maxLength ? text.slice(0, maxLength) : text;
};

/**
 * Convert positive integer minor units (halalas) to the major-unit number
 * expected by MyFatoorah's InvoiceValue field without floating point drift.
 */
const formatMinorToMajorNumber = (amountMinor) => {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new MyFatoorahError("Payment amount must be a positive integer in minor units", {
      code: ERROR_CODES.INVALID_REQUEST,
    });
  }
  const major = Math.floor(amountMinor / 100);
  const minor = amountMinor % 100;
  return Number(`${major}.${String(minor).padStart(2, "0")}`);
};

const isPublicHttpsUrl = (value) => {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:") return false;
    const hostname = url.hostname.toLowerCase();
    if (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname.endsWith(".localhost")
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
};

const extractProviderMessage = (payload) => {
  if (!payload || typeof payload !== "object") return "";
  const parts = [];
  if (typeof payload.Message === "string" && payload.Message.trim()) {
    parts.push(payload.Message.trim());
  }
  if (typeof payload.ValidationErrors === "string" && payload.ValidationErrors.trim()) {
    parts.push(payload.ValidationErrors.trim());
  } else if (Array.isArray(payload.ValidationErrors)) {
    for (const entry of payload.ValidationErrors) {
      if (!entry) continue;
      if (typeof entry === "string" && entry.trim()) {
        parts.push(entry.trim());
      } else if (typeof entry === "object") {
        const name = entry.Name || entry.name || entry.param;
        const message = entry.Error || entry.error || entry.Message || entry.message;
        if (message) parts.push(name ? `${name}: ${message}` : String(message));
      }
    }
  }
  return parts.join("; ");
};

/**
 * Convert provider ValidationErrors into a small array of safe strings for
 * structured logging. The logger layer applies final sanitization.
 */
const summarizeValidationErrors = (payload) => {
  if (!payload || typeof payload !== "object") return null;
  const raw = payload.ValidationErrors;
  if (raw === undefined || raw === null) return null;
  const entries = Array.isArray(raw) ? raw : [raw];
  const output = [];
  for (const entry of entries.slice(0, 20)) {
    if (!entry) continue;
    if (typeof entry === "string") {
      if (entry.trim()) output.push(entry.trim());
    } else if (typeof entry === "object") {
      const name = entry.Name || entry.name || entry.param;
      const message =
        entry.Error || entry.error || entry.Message || entry.message;
      if (message) {
        output.push(name ? `${name}: ${message}` : String(message));
      }
    }
  }
  return output.length > 0 ? output : null;
};

const getSafeUrlHost = (value) => {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.host || null;
  } catch {
    return null;
  }
};

const normalizeInvoiceStatus = (value) => {
  const raw = normalizeText(value).toLowerCase();
  if (raw === "paid") return "paid";
  if (raw === "pending") return "pending";
  if (raw === "canceled" || raw === "cancelled") return "canceled";
  if (raw === "failed") return "failed";
  if (raw === "expired") return "expired";
  if (raw === "refunded") return "refunded";
  return "unknown";
};

const normalizeTransactionStatus = (value) => {
  const raw = normalizeText(value).toLowerCase();
  if (raw === "success" || raw === "succss") return "success";
  if (raw === "failed") return "failed";
  if (raw === "canceled" || raw === "cancelled") return "canceled";
  if (raw === "authorize" || raw === "authorized") return "authorized";
  if (raw === "inprogress" || raw === "in_progress" || raw === "pending") {
    return "in_progress";
  }
  return "unknown";
};

const CURRENCY_ALIASES = Object.freeze({
  SAR: "SAR",
  SR: "SAR",
  KWD: "KWD",
  KD: "KWD",
  USD: "USD",
  "US$": "USD",
  BHD: "BHD",
  QAR: "QAR",
  AED: "AED",
  EGP: "EGP",
  EUR: "EUR",
  GBP: "GBP",
});

const normalizeCurrency = (value) => {
  const raw = normalizeText(value).toUpperCase();
  if (!raw) return "";
  return CURRENCY_ALIASES[raw] || raw;
};

const parseDisplayCurrency = (displayValue) => {
  const raw = normalizeText(displayValue);
  if (!raw) return "";
  const match = raw.match(/[A-Za-z]{2,4}\.?$/);
  return match ? normalizeCurrency(match[0].replace(".", "")) : "";
};

const toFiniteNumber = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const sanitizeAmountText = (value) => {
  const parsed = toFiniteNumber(value);
  return parsed === null ? null : String(value).trim();
};

const normalizeTransaction = (transaction) => {
  const source = transaction && typeof transaction === "object" ? transaction : {};
  const amountSource =
    source.TransationValue !== undefined
      ? source.TransationValue
      : source.TransactionValue !== undefined
        ? source.TransactionValue
        : source.DueValue;
  return {
    paymentId: source.PaymentId ? String(source.PaymentId) : null,
    transactionId: source.TransactionId ? String(source.TransactionId) : null,
    trackId: source.TrackId ? String(source.TrackId) : null,
    referenceId: source.ReferenceId ? String(source.ReferenceId) : null,
    status: normalizeTransactionStatus(source.TransactionStatus),
    rawStatus: source.TransactionStatus ? String(source.TransactionStatus) : null,
    amountMajor: toFiniteNumber(amountSource),
    amountText: sanitizeAmountText(amountSource),
    currency: normalizeCurrency(source.Currency || source.PaidCurrency),
    paidCurrency: normalizeCurrency(source.PaidCurrency),
    paymentGateway: source.PaymentGateway ? String(source.PaymentGateway) : null,
    errorCode: source.ErrorCode ? String(source.ErrorCode) : null,
    error: source.Error ? String(source.Error) : null,
  };
};

const normalizeStatusResponse = (payload, requestKey) => {
  const data = payload && typeof payload === "object" ? payload.Data : null;
  if (!data || typeof data !== "object") {
    throw new MyFatoorahError("MyFatoorah returned an incomplete payment status response", {
      code: ERROR_CODES.INVALID_RESPONSE,
    });
  }
  if (data.InvoiceStatus !== undefined && typeof data.InvoiceStatus !== "string") {
    throw new MyFatoorahError("MyFatoorah returned an invalid invoice status", {
      code: ERROR_CODES.INVALID_RESPONSE,
    });
  }
  const invoiceId =
    data.InvoiceId !== undefined && data.InvoiceId !== null
      ? String(data.InvoiceId)
      : String(requestKey ?? "");
  if (!invoiceId) {
    throw new MyFatoorahError("MyFatoorah status response did not include an invoice id", {
      code: ERROR_CODES.INVALID_RESPONSE,
    });
  }

  const transactions = Array.isArray(data.InvoiceTransactions)
    ? data.InvoiceTransactions.map(normalizeTransaction)
    : [];
  const primaryTransaction =
    transactions.find((transaction) => transaction.status === "success") ||
    transactions[0] ||
    null;

  const currencyCandidates = [];
  const addCurrency = (value) => {
    const normalized = normalizeCurrency(value);
    if (normalized && !currencyCandidates.includes(normalized)) {
      currencyCandidates.push(normalized);
    }
  };
  addCurrency(data.Currency);
  addCurrency(data.BaseCurrency);
  addCurrency(parseDisplayCurrency(data.InvoiceDisplayValue));
  for (const transaction of transactions) {
    addCurrency(transaction.currency);
    addCurrency(transaction.paidCurrency);
  }

  const status = normalizeInvoiceStatus(data.InvoiceStatus);
  const amountMajor = toFiniteNumber(data.InvoiceValue);

  return {
    invoiceId,
    status,
    rawStatus: data.InvoiceStatus ? String(data.InvoiceStatus) : null,
    isPaid: status === "paid" && primaryTransaction?.status !== "failed",
    amountMajor,
    amountMinor:
      amountMajor !== null && Number.isFinite(amountMajor)
        ? Math.round(amountMajor * 100)
        : null,
    currency: currencyCandidates[0] || "",
    currencyCandidates,
    invoiceReference: data.InvoiceReference ? String(data.InvoiceReference) : null,
    customerReference: data.CustomerReference ? String(data.CustomerReference) : null,
    createdDate: data.CreatedDate ? String(data.CreatedDate) : null,
    expiryDate: data.ExpiryDate ? String(data.ExpiryDate) : null,
    paymentId: primaryTransaction?.paymentId || null,
    transactionStatus: primaryTransaction?.status || null,
    transactions,
  };
};

const normalizePaymentResponse = (payload, request) => {
  const data = payload && typeof payload === "object" ? payload.Data : null;
  if (!data || typeof data !== "object") {
    throw new MyFatoorahError("MyFatoorah returned an incomplete invoice response", {
      code: ERROR_CODES.INVALID_RESPONSE,
    });
  }
  const invoiceId =
    data.InvoiceId !== undefined && data.InvoiceId !== null
      ? String(data.InvoiceId)
      : "";
  const invoiceUrl = normalizeText(data.InvoiceURL);
  if (!invoiceId || !isPublicHttpsUrl(invoiceUrl)) {
    throw new MyFatoorahError("MyFatoorah returned an invalid invoice link", {
      code: ERROR_CODES.INVALID_RESPONSE,
    });
  }
  return {
    invoiceId,
    invoiceUrl,
    customerReference: data.CustomerReference
      ? String(data.CustomerReference)
      : request.CustomerReference,
    userDefinedField: data.UserDefinedField
      ? String(data.UserDefinedField)
      : request.UserDefinedField || null,
    message: payload.Message ? String(payload.Message) : "",
  };
};

/**
 * Resolve the fetch implementation used by MyFatoorah.
 *
 * Node.js 16 does not provide globalThis.fetch, so node-fetch@2 (CommonJS,
 * supports Node 16 and AbortSignal) is the default. Callers may still inject
 * options.fetchImpl. A missing/invalid implementation is a runtime
 * infrastructure error, never a payment-configuration error.
 */
const getDefaultFetchImpl = () => {
  try {
    const nodeFetch = require("node-fetch");
    const fetchFn = nodeFetch && nodeFetch.default ? nodeFetch.default : nodeFetch;
    return typeof fetchFn === "function" ? fetchFn : null;
  } catch {
    return null;
  }
};

const resolveFetchImpl = (providedFetchImpl) => {
  if (providedFetchImpl !== undefined && providedFetchImpl !== null) {
    if (typeof providedFetchImpl !== "function") {
      throw new MyFatoorahError("An invalid fetch implementation was provided for MyFatoorah", {
        code: ERROR_CODES.FETCH_UNAVAILABLE,
      });
    }
    return providedFetchImpl;
  }
  const defaultFetch = getDefaultFetchImpl();
  if (typeof defaultFetch !== "function") {
    throw new MyFatoorahError("No fetch implementation is available for MyFatoorah", {
      code: ERROR_CODES.FETCH_UNAVAILABLE,
    });
  }
  return defaultFetch;
};

/**
 * Build a MyFatoorah client.
 *
 * Options:
 * - env: environment object (default process.env)
 * - config: pre-resolved config override
 * - fetchImpl: fetch implementation (default Node 16-compatible node-fetch)
 */
const createMyFatoorahService = (options = {}) => {
  const config = options.config || assertMyFatoorahConfigured(options.env || process.env);
  const fetchImpl = resolveFetchImpl(options.fetchImpl);
  const basePaymentLogger =
    options.logger && typeof options.logger.info === "function"
      ? options.logger
      : createPaymentLogger({ logger: options.logger });
  const safeEmit = (method, event, fields) => {
    try {
      if (typeof basePaymentLogger[method] === "function") {
        basePaymentLogger[method](event, fields);
      }
    } catch {
      // Provider logging must never fail a payment request.
    }
  };
  const paymentLogger = {
    baseFields: basePaymentLogger.baseFields || {},
    info: (event, fields) => safeEmit("info", event, fields),
    warn: (event, fields) => safeEmit("warn", event, fields),
    error: (event, fields) => safeEmit("error", event, fields),
  };
  const providerHost = getSafeUrlHost(config.apiUrl);

  const post = async (endpoint, body, requestMeta = {}) => {
    const startedAt = Date.now();
    const baseFields = {
      environment: config.environment,
      providerHost,
      httpMethod: "POST",
      endpoint,
      ...requestMeta,
    };
    paymentLogger.info("payment.provider.request.started", {
      stage: "provider_request",
      ...baseFields,
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.timeoutMs);
    let response;
    try {
      response = await fetchImpl(`${config.apiUrl}${endpoint}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const isTimeout = Boolean(
        error && (error.name === "AbortError" || error.code === "ABORT_ERR"),
      );
      const providerError = isTimeout
        ? new MyFatoorahError("MyFatoorah request timed out", {
            code: ERROR_CODES.TIMEOUT,
          })
        : new MyFatoorahError("Unable to reach MyFatoorah", {
            code: ERROR_CODES.NETWORK_ERROR,
            details: error && error.message ? String(error.message) : null,
          });
      paymentLogger.error("payment.provider.request.failed", {
        stage: "provider_request",
        ...baseFields,
        durationMs,
        success: false,
        errorCode: providerError.code,
        errorMessage: providerError.message,
        httpStatus: null,
        networkErrorName: error && error.name ? error.name : null,
        networkErrorCode: error && error.code ? error.code : null,
        networkErrorMessage: error && error.message ? error.message : null,
        timeout: isTimeout,
      });
      throw providerError;
    } finally {
      clearTimeout(timeout);
    }

    let payload = null;
    let parseFailed = false;
    try {
      payload = await response.json();
    } catch {
      payload = null;
      parseFailed = true;
    }
    const durationMs = Date.now() - startedAt;

    if (parseFailed) {
      paymentLogger.warn("payment.provider.response.parse_failed", {
        stage: "provider_response",
        ...baseFields,
        durationMs,
        success: false,
        httpStatus: response.status,
        errorCode: ERROR_CODES.INVALID_RESPONSE,
        errorMessage: "Provider response could not be parsed as JSON",
      });
    }

    if (!response.ok) {
      const providerMessage = extractProviderMessage(payload);
      const validationErrors = summarizeValidationErrors(payload);
      paymentLogger.error("payment.provider.request.failed", {
        stage: "provider_response",
        ...baseFields,
        durationMs,
        success: false,
        httpStatus: response.status,
        providerIsSuccess:
          payload && typeof payload.IsSuccess === "boolean"
            ? payload.IsSuccess
            : null,
        providerMessage,
        validationErrors,
        errorCode: ERROR_CODES.HTTP_ERROR,
        errorMessage: providerMessage || `MyFatoorah returned HTTP ${response.status}`,
      });
      throw new MyFatoorahError(
        providerMessage || `MyFatoorah returned HTTP ${response.status}`,
        {
          code: ERROR_CODES.HTTP_ERROR,
          status: response.status,
          details: providerMessage || null,
        },
      );
    }

    if (!payload || typeof payload !== "object") {
      paymentLogger.error("payment.provider.response.invalid", {
        stage: "provider_response",
        ...baseFields,
        durationMs,
        success: false,
        httpStatus: response.status,
        errorCode: ERROR_CODES.INVALID_RESPONSE,
        errorMessage: "MyFatoorah returned a malformed response",
      });
      throw new MyFatoorahError("MyFatoorah returned a malformed response", {
        code: ERROR_CODES.INVALID_RESPONSE,
        status: response.status,
      });
    }

    if (payload.IsSuccess !== true) {
      const providerMessage = extractProviderMessage(payload);
      const validationErrors = summarizeValidationErrors(payload);
      paymentLogger.error("payment.provider.response.rejected", {
        stage: "provider_response",
        ...baseFields,
        durationMs,
        success: false,
        httpStatus: response.status,
        providerIsSuccess: false,
        providerMessage,
        validationErrors,
        errorCode: ERROR_CODES.PROVIDER_ERROR,
        errorMessage:
          providerMessage || "MyFatoorah reported an unsuccessful request",
      });
      throw new MyFatoorahError(
        providerMessage || "MyFatoorah reported an unsuccessful request",
        {
          code: ERROR_CODES.PROVIDER_ERROR,
          status: response.status,
          details: providerMessage || null,
        },
      );
    }

    paymentLogger.info("payment.provider.request.completed", {
      stage: "provider_response",
      ...baseFields,
      durationMs,
      success: true,
      httpStatus: response.status,
      providerIsSuccess: true,
      providerMessage:
        typeof payload.Message === "string" ? payload.Message : "",
      validationErrors: null,
    });

    return payload;
  };

  const createPayment = async (input = {}) => {
    const amountMajor = formatMinorToMajorNumber(input.amountMinor);
    const customerName = normalizeText(input.customerName, MAX_NAME_LENGTH);
    const customerReference = normalizeText(
      input.customerReference,
      MAX_REFERENCE_LENGTH,
    );
    if (!customerName) {
      throw new MyFatoorahError("customerName is required", {
        code: ERROR_CODES.INVALID_REQUEST,
      });
    }
    if (!customerReference) {
      throw new MyFatoorahError("customerReference is required", {
        code: ERROR_CODES.INVALID_REQUEST,
      });
    }

    const callbackUrl = normalizeText(input.callbackUrl || config.callbackUrl);
    const errorUrl = normalizeText(
      input.errorUrl || config.errorUrl || callbackUrl,
    );
    if (!isPublicHttpsUrl(callbackUrl) || !isPublicHttpsUrl(errorUrl)) {
      throw new MyFatoorahError(
        "Public HTTPS callback and error URLs are required",
        { code: ERROR_CODES.INVALID_REQUEST },
      );
    }

    const language =
      String(input.language || "").trim().toLowerCase() === "ar" ? "AR" : "EN";
    const userDefinedField = normalizeText(
      input.userDefinedField || customerReference,
      MAX_REFERENCE_LENGTH,
    );
    const customerEmail = normalizeText(input.customerEmail);
    const customerMobile = normalizeText(input.customerMobile);
    const mobileCountryCode = normalizeText(input.mobileCountryCode);

    const requestBody = {
      InvoiceValue: amountMajor,
      CustomerName: customerName,
      NotificationOption: "LNK",
      DisplayCurrencyIso: config.currency,
      CallBackUrl: callbackUrl,
      ErrorUrl: errorUrl,
      Language: language,
      CustomerReference: customerReference,
      UserDefinedField: userDefinedField,
    };
    if (customerEmail) requestBody.CustomerEmail = customerEmail;
    if (customerMobile) {
      requestBody.CustomerMobile = customerMobile;
      if (mobileCountryCode) {
        requestBody.MobileCountryCode = mobileCountryCode;
      }
    }

    const payload = await post(config.endpoints.sendPayment, requestBody, {
      requestType: "SendPayment",
      amountMinor: input.amountMinor,
      amountMajor,
      currency: config.currency,
      customerLanguage: language,
      customerReference,
      paymentPurpose:
        input.paymentPurpose ||
        (paymentLogger.baseFields && paymentLogger.baseFields.paymentPurpose) ||
        null,
      callbackUrlHost: getSafeUrlHost(callbackUrl),
      errorUrlHost: getSafeUrlHost(errorUrl),
    });
    try {
      return normalizePaymentResponse(payload, requestBody);
    } catch (error) {
      paymentLogger.error("payment.provider.response.invalid", {
        stage: "provider_response",
        requestType: "SendPayment",
        success: false,
        errorCode: error && error.code ? error.code : ERROR_CODES.INVALID_RESPONSE,
        errorMessage: error && error.message ? error.message : "Invalid invoice response",
      });
      throw error;
    }
  };

  const getPaymentStatus = async ({ key, keyType = "InvoiceId" } = {}) => {
    const normalizedKey = normalizeText(key);
    if (!normalizedKey) {
      throw new MyFatoorahError("A payment status key is required", {
        code: ERROR_CODES.INVALID_REQUEST,
      });
    }
    const supportedKeyTypes = {
      invoiceid: "InvoiceId",
      paymentid: "PaymentId",
      customerreference: "CustomerReference",
    };
    const normalizedKeyType = supportedKeyTypes[String(keyType).trim().toLowerCase()];
    if (!normalizedKeyType) {
      throw new MyFatoorahError("Unsupported payment status key type", {
        code: ERROR_CODES.INVALID_REQUEST,
      });
    }
    const payload = await post(
      config.endpoints.getPaymentStatus,
      {
        Key: normalizedKey,
        KeyType: normalizedKeyType,
      },
      {
        requestType: "GetPaymentStatus",
        lookupKeyType: normalizedKeyType,
      },
    );
    let normalized;
    try {
      normalized = normalizeStatusResponse(payload, normalizedKey);
    } catch (error) {
      paymentLogger.error("payment.provider.response.invalid", {
        stage: "provider_response",
        requestType: "GetPaymentStatus",
        lookupKeyType: normalizedKeyType,
        success: false,
        errorCode: error && error.code ? error.code : ERROR_CODES.INVALID_RESPONSE,
        errorMessage:
          error && error.message ? error.message : "Invalid status response",
      });
      throw error;
    }
    paymentLogger.info("payment.provider.status.resolved", {
      stage: "provider_response",
      requestType: "GetPaymentStatus",
      lookupKeyType: normalizedKeyType,
      success: normalized.isPaid === true,
      providerInvoiceStatus: normalized.status,
      providerRawStatus: normalized.rawStatus,
      providerIsPaid: normalized.isPaid === true,
      amountMinor: normalized.amountMinor,
      currency: normalized.currency,
      transactionStatus: normalized.transactionStatus,
      transactionCount: Array.isArray(normalized.transactions)
        ? normalized.transactions.length
        : 0,
    });
    return normalized;
  };

  const getInvoiceStatus = (invoiceId) =>
    getPaymentStatus({ key: invoiceId, keyType: "InvoiceId" });

  return {
    config,
    createPayment,
    getPaymentStatus,
    getInvoiceStatus,
  };
};

module.exports = {
  ERROR_CODES,
  MyFatoorahError,
  MyFatoorahConfigurationError,
  formatMinorToMajorNumber,
  isPublicHttpsUrl,
  normalizeCurrency,
  normalizeInvoiceStatus,
  normalizeTransactionStatus,
  normalizeStatusResponse,
  normalizePaymentResponse,
  extractProviderMessage,
  getDefaultFetchImpl,
  resolveFetchImpl,
  createMyFatoorahService,
};
