/**
 * Minimal structured JSON logger used by the backend.
 *
 * The project has no external logging dependency; this writes one JSON object
 * per line through console so it is captured by the existing container /
 * Dokploy stdout logs. Every entry is sanitized before it is written so that
 * secrets, provider credentials, auth tokens and raw payloads never leak.
 */

const REDACTED = "[REDACTED]";
const MAX_STRING_LENGTH = 1000;
const MAX_STACK_LENGTH = 4000;
const MAX_DEPTH = 5;

// Matches sensitive field names across camelCase, snake_case, kebab-case and
// PascalCase (for example customerEmail, customer_email, CustomerEmail).
const SENSITIVE_KEY_PATTERN =
  /authorization|cookie|set-cookie|token|secret|password|passwd|api[_-]?key|jwt|session|cvv|cvc|card(?:[_-]?(?:number|num|no))?$|pan$|account|iban|credential|private[_-]?key|(?:customer|payer|contact|billing|shipping|user|full|first|last)[_-]?(?:name|e-?mail|mobile|phone)|e-?mail|mobile|phone/i;

const isSensitiveKey = (key) => SENSITIVE_KEY_PATTERN.test(String(key));

const countDigits = (value) => (String(value).match(/\d/g) || []).length;

const SENSITIVE_QUERY_KEY_PATTERN =
  "(?:[A-Za-z0-9_-]*(?:token|secret(?:[_-]?key)?|password|passwd|api[_-]?key|authorization|e-?mail(?:[_-]?(?:address|addr))?|(?:mobile|phone)(?:[_-]?(?:number|no))?|(?:customer|payer|contact|billing|shipping|user|full|first|last|display)[_-]?name)|name)";

const SENSITIVE_QUERY_PARAM_REGEX = new RegExp(
  `((?:^|[?&]|&amp;)(?:${SENSITIVE_QUERY_KEY_PATTERN}))=([^&#\\s"'<>]*)`,
  "gi",
);

const EMAIL_REGEX =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

const LABELED_PHONE_KEY_PATTERN =
  "(?:(?:customer|payer|contact|billing|shipping|user|recipient|whatsapp|emergency|home|work|office)[\\s_-]?)*(?:mobile|cell|phone|telephone)(?:[\\s_-]?(?:number|no))?";

const LABELED_PHONE_REGEX = new RegExp(
  `(["']?)\\b(${LABELED_PHONE_KEY_PATTERN})\\b\\1(\\s*[:=]\\s*|\\s*-\\s*|\\s+(?:is\\s+)?)(["']?)(\\+?[\\d(][\\d \\t().-]{5,25}\\d)`,
  "gi",
);

const PLUS_PHONE_REGEX =
  /(?<![\w+])\+\d{1,3}(?:[ \t.-]?\(?\d{1,4}\)?){2,5}(?!\d)/g;

const SPACED_PHONE_REGEX =
  /(?<![\d:])(?:\d{2,4}[ \t-]){2,4}\d{2,4}(?![\d:])/g;

const SENSITIVE_STRING_KEY_PATTERN =
  "(?:[A-Za-z0-9_-]*authorization|[A-Za-z0-9_-]*api[_-]?key|[A-Za-z0-9_-]*token|[A-Za-z0-9_-]*secret(?:[_-]?key)?|[A-Za-z0-9_-]*password|[A-Za-z0-9_-]*passwd)";

const SENSITIVE_KEY_VALUE_REGEX = new RegExp(
  `(["']?)\\b(${SENSITIVE_STRING_KEY_PATTERN})\\b\\1(\\s*[:=]\\s*)(?:"(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|(?!(?:Bearer|Basic)\\b)[^&\\s"',;}]+)`,
  "gi",
);

const UUID_REGEX =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

const UUID_PLACEHOLDER_REGEX = /\uE000U(\d+)\uE001/g;

const isPlainObject = (value) => {
  if (!value || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Sanitize a free-form string (error messages, provider messages, stacks).
 * Removes tokens, API keys, emails, phone numbers, sensitive URL query
 * parameter values, card numbers and CVV-like values while keeping enough
 * context for diagnostics.
 */
const sanitizeString = (value) => {
  if (value === undefined || value === null) return value;
  let text = String(value);

  // Bearer / basic authorization values and standalone tokens.
  text = text.replace(
    /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi,
    "$1 " + REDACTED,
  );
  // JWT (three base64url segments starting with eyJ).
  text = text.replace(
    /eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g,
    "[REDACTED_JWT]",
  );
  // Sensitive URL query parameter values, including encoded values.
  text = text.replace(
    SENSITIVE_QUERY_PARAM_REGEX,
    (match, prefix, paramValue) =>
      paramValue ? `${prefix}=${REDACTED}` : match,
  );
  // Email addresses in free-form text.
  text = text.replace(EMAIL_REGEX, REDACTED);
  // Phone numbers with an explicit label (CustomerMobile: 966..., etc.).
  // Preserve the label, separators and optional quotes for diagnostics while
  // redacting only the phone value.
  text = text.replace(
    LABELED_PHONE_REGEX,
    (match, keyQuote, key, separator, valueQuote, phoneValue) => {
      const digits = countDigits(phoneValue);
      return digits >= 7 && digits <= 15
        ? `${keyQuote}${key}${keyQuote}${separator}${valueQuote}${REDACTED}`
        : match;
    },
  );
  // International phone numbers with a + prefix, labeled or not.
  text = text.replace(PLUS_PHONE_REGEX, (match) => {
    const digits = countDigits(match);
    return digits >= 8 && digits <= 15 ? REDACTED : match;
  });
  // CVV/CVC with explicit label.
  text = text.replace(
    /\b(cvv2?|cvc2?|security\s*code)\b\s*[:=]?\s*\d{3,4}/gi,
    "$1=" + REDACTED,
  );
  // Protect standard UUIDs (for example correlation IDs) from the card and
  // phone patterns below. A UUID whose first digit groups happen to be all
  // numeric otherwise looks like a grouped card number.
  const protectedUuids = [];
  text = text.replace(UUID_REGEX, (match) => {
    const placeholder = `\uE000U${protectedUuids.length}\uE001`;
    protectedUuids.push(match);
    return placeholder;
  });
  // Card-like digit sequences (13-19 digits, optionally grouped). Keep this
  // before the unlabeled spaced-phone rule so card markers stay specific.
  text = text.replace(/\b\d(?:[ -]?\d){12,18}\b/g, "[REDACTED_CARD]");
  // Spaced/hyphenated phone numbers without a label (10-15 digits). Avoid
  // matching short dates, times and ordinary small numeric values.
  text = text.replace(SPACED_PHONE_REGEX, (match) => {
    const digits = countDigits(match);
    return digits >= 10 && digits <= 15 ? REDACTED : match;
  });
  // key=value / key: value pairs where the key holds a credential or secret.
  // PII (email/phone/customerName) is handled by the query, email and phone
  // rules above (and sensitive object keys) so diagnostic validation messages
  // such as "CustomerMobile: Invalid mobile" are not needlessly altered. Skip
  // Bearer/Basic values because the authorization rule above already redacted
  // the credential while keeping the scheme context.
  text = text.replace(
    SENSITIVE_KEY_VALUE_REGEX,
    (match, keyQuote, key, separator) =>
      `${keyQuote}${key}${keyQuote}${separator}${REDACTED}`,
  );
  if (protectedUuids.length > 0) {
    text = text.replace(UUID_PLACEHOLDER_REGEX, (match, index) => {
      const original = protectedUuids[Number(index)];
      return original === undefined ? match : original;
    });
  }

  if (text.length > MAX_STRING_LENGTH) {
    text = `${text.slice(0, MAX_STRING_LENGTH)}...[truncated]`;
  }
  return text;
};

const sanitizeErrorObject = (error) => {
  const status = Number(error && (error.status || error.statusCode));
  const result = {
    errorName: error && error.name ? sanitizeString(error.name) : "Error",
    errorMessage: sanitizeString(
      (error && error.message) || "Unknown error",
    ),
  };
  if (error && error.code !== undefined && error.code !== null) {
    result.errorCode = sanitizeString(error.code);
  }
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    result.httpStatus = status;
  }
  if (error && typeof error.stack === "string" && error.stack) {
    result.stack = sanitizeString(error.stack).slice(0, MAX_STACK_LENGTH);
  }
  return result;
};

const sanitizeValue = (value, depth = 0) => {
  if (value === undefined) return undefined;
  if (value === null) return null;

  const valueType = typeof value;
  if (valueType === "string") return sanitizeString(value);
  if (valueType === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (valueType === "boolean") return value;
  if (valueType === "bigint") return String(value);
  if (valueType === "function" || valueType === "symbol") return undefined;

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (value instanceof Error) return sanitizeErrorObject(value);
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`;

  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return "[Array]";
    return value
      .slice(0, 50)
      .map((item) => sanitizeValue(item, depth + 1))
      .filter((item) => item !== undefined);
  }

  if (depth >= MAX_DEPTH) return "[Object]";

  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (isSensitiveKey(key)) {
      output[key] = REDACTED;
      continue;
    }
    const sanitized = sanitizeValue(item, depth + 1);
    if (sanitized !== undefined) output[key] = sanitized;
  }
  return output;
};

/**
 * Sanitize a structured fields object. Sensitive keys are replaced with a
 * marker; Error instances are flattened into safe fields; nested objects are
 * recursively filtered.
 */
const sanitizeLogFields = (fields) => {
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
    return {};
  }
  const output = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (isSensitiveKey(key)) {
      output[key] = REDACTED;
      continue;
    }
    const sanitized = sanitizeValue(value);
    if (sanitized !== undefined) output[key] = sanitized;
  }
  return output;
};

const consoleSink = (level, entry) => {
  const line = JSON.stringify(entry);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
};

/**
 * Create a structured JSON logger.
 *
 * Options:
 * - sink(level, entry): final output function. Defaults to console.
 * - now(): returns a Date, injectable for deterministic tests.
 * - service: service name field.
 * - baseFields: fields merged into every entry.
 */
const createLogger = ({
  sink = consoleSink,
  now = () => new Date(),
  service = "dealonit-backend",
  baseFields = {},
} = {}) => {
  const emit = (level, event, fields = {}) => {
    try {
      const timestamp = now();
      const entry = {
        timestamp:
          timestamp instanceof Date
            ? timestamp.toISOString()
            : new Date(timestamp).toISOString(),
        level,
        service,
        event: typeof event === "string" ? event : String(event),
        ...sanitizeLogFields(baseFields),
        ...sanitizeLogFields(fields),
      };
      const result = sink(level, entry);
      if (result && typeof result.catch === "function") {
        result.catch(() => {});
      }
    } catch {
      // Logging must never break payment processing. Swallow sink failures.
    }
  };

  return {
    log: emit,
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
    error: (event, fields) => emit("error", event, fields),
    child: (extraFields = {}) =>
      createLogger({
        sink,
        now,
        service,
        baseFields: { ...baseFields, ...extraFields },
      }),
  };
};

const defaultLogger = createLogger();

module.exports = {
  REDACTED,
  SENSITIVE_KEY_PATTERN,
  sanitizeString,
  sanitizeErrorObject,
  sanitizeValue,
  sanitizeLogFields,
  consoleSink,
  createLogger,
  defaultLogger,
};
