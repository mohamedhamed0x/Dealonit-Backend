/**
 * MyFatoorah Saudi Arabia configuration.
 *
 * All values are read from the backend environment only. Nothing here is ever
 * exposed to the frontend, and a missing/invalid configuration must fail
 * closed (never fake a successful payment).
 *
 * Official docs:
 * - Sandbox: https://apitest.myfatoorah.com
 * - Production: https://api-sa.myfatoorah.com
 * - SendPayment: POST /v2/SendPayment
 * - GetPaymentStatus: POST /v2/GetPaymentStatus
 */

const SANDBOX_BASE_URL = "https://apitest.myfatoorah.com";
const PRODUCTION_BASE_URL = "https://api-sa.myfatoorah.com";
const SANDBOX_HOST = "apitest.myfatoorah.com";
const PRODUCTION_HOST = "api-sa.myfatoorah.com";

const SUPPORTED_ENVIRONMENTS = Object.freeze(["sandbox", "production"]);
const PAYMENT_CURRENCY = "SAR";
const DEFAULT_TIMEOUT_MS = 20000;
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 120000;

const ENDPOINTS = Object.freeze({
  sendPayment: "/v2/SendPayment",
  getPaymentStatus: "/v2/GetPaymentStatus",
});

const ENVIRONMENT_BASE_URLS = Object.freeze({
  sandbox: SANDBOX_BASE_URL,
  production: PRODUCTION_BASE_URL,
});

const ENVIRONMENT_HOSTS = Object.freeze({
  sandbox: SANDBOX_HOST,
  production: PRODUCTION_HOST,
});

const normalizeBaseUrl = (value) => {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\/+$/, "");
};

const parseTimeoutMs = (value) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_TIMEOUT_MS;
  const rounded = Math.floor(parsed);
  if (rounded < MIN_TIMEOUT_MS || rounded > MAX_TIMEOUT_MS) {
    return DEFAULT_TIMEOUT_MS;
  }
  return rounded;
};

const parseHttpsUrl = (value) => {
  const normalized = normalizeBaseUrl(value);
  if (!normalized) return null;
  try {
    const url = new URL(normalized);
    if (url.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
};

/**
 * Resolve and validate the MyFatoorah configuration.
 *
 * Returns a plain object (never throws) with:
 * - configured: true only when the environment, API URL and API key are valid.
 * - webhookConfigured: true only when a webhook secret is present.
 * - errors: human-readable configuration problems (safe to log, no secrets).
 */
const resolveMyFatoorahConfig = (env = process.env) => {
  const source = env || {};
  const rawEnvironment = String(source.MYFATOORAH_ENVIRONMENT || "sandbox")
    .trim()
    .toLowerCase();
  const environmentValid = SUPPORTED_ENVIRONMENTS.includes(rawEnvironment);
  const environment = environmentValid ? rawEnvironment : "sandbox";

  const configuredUrl = normalizeBaseUrl(source.MYFATOORAH_API_URL);
  const apiUrl =
    configuredUrl ||
    (environmentValid ? ENVIRONMENT_BASE_URLS[environment] : "");
  const apiKey = String(source.MYFATOORAH_API_KEY || "").trim();
  const webhookSecret = String(source.MYFATOORAH_WEBHOOK_SECRET || "").trim();
  const callbackUrl = String(source.MYFATOORAH_CALLBACK_URL || "").trim();
  const errorUrl = String(source.MYFATOORAH_ERROR_URL || "").trim();
  const timeoutMs = parseTimeoutMs(source.MYFATOORAH_TIMEOUT_MS);

  const errors = [];

  if (!environmentValid) {
    errors.push(
      "MYFATOORAH_ENVIRONMENT must be either 'sandbox' or 'production'.",
    );
  }

  const parsedUrl = parseHttpsUrl(apiUrl);
  if (!apiUrl) {
    errors.push("MYFATOORAH_API_URL is required.");
  } else if (!parsedUrl) {
    errors.push("MYFATOORAH_API_URL must be a valid https URL.");
  } else if (
    environmentValid &&
    parsedUrl.hostname.toLowerCase() !== ENVIRONMENT_HOSTS[environment]
  ) {
    errors.push(
      `MYFATOORAH_API_URL host must be ${ENVIRONMENT_HOSTS[environment]} for the ${environment} environment.`,
    );
  }

  if (!apiKey) {
    errors.push("MYFATOORAH_API_KEY is required.");
  }

  return {
    environment,
    environmentValid,
    apiUrl,
    apiKey,
    webhookSecret,
    webhookConfigured: Boolean(webhookSecret),
    callbackUrl,
    errorUrl,
    timeoutMs,
    currency: PAYMENT_CURRENCY,
    endpoints: ENDPOINTS,
    configured: errors.length === 0,
    errors,
  };
};

class MyFatoorahConfigurationError extends Error {
  constructor(errors) {
    const list = Array.isArray(errors) ? errors : [];
    super(
      list.length > 0
        ? `MyFatoorah is not configured: ${list.join(" ")}`
        : "MyFatoorah is not configured.",
    );
    this.name = "MyFatoorahConfigurationError";
    this.code = "MYFATOORAH_NOT_CONFIGURED";
    this.details = list;
  }
}

/**
 * Throw a typed error when payments cannot be safely attempted.
 * Never call MyFatoorah without a valid configuration.
 */
const assertMyFatoorahConfigured = (env = process.env) => {
  const config = resolveMyFatoorahConfig(env);
  if (!config.configured) {
    throw new MyFatoorahConfigurationError(config.errors);
  }
  return config;
};

module.exports = {
  SANDBOX_BASE_URL,
  PRODUCTION_BASE_URL,
  SUPPORTED_ENVIRONMENTS,
  PAYMENT_CURRENCY,
  DEFAULT_TIMEOUT_MS,
  ENDPOINTS,
  ENVIRONMENT_BASE_URLS,
  ENVIRONMENT_HOSTS,
  normalizeBaseUrl,
  parseTimeoutMs,
  resolveMyFatoorahConfig,
  assertMyFatoorahConfigured,
  MyFatoorahConfigurationError,
};
