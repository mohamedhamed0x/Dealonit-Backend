/**
 * MyFatoorah sandbox readiness report (H05).
 *
 * Performs no network calls and never prints secrets. It reports whether the
 * environment contains the prerequisites required to attempt the live
 * MyFatoorah sandbox matrix and lists exact missing configuration values.
 *
 * Usage (from dealOnIt-main/): node scripts/checkMyFatoorahReadiness.js
 */

const path = require("path");
const { resolveMyFatoorahConfig } = require("../config/myfatoorah");

const isPublicHttpsUrl = (value) => {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return false;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local")
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
};

const buildReadinessReport = (env = {}) => {
  const source = env || {};
  const config = resolveMyFatoorahConfig(source);
  const blockers = [];

  if (!config.environmentValid) {
    blockers.push("MYFATOORAH_ENVIRONMENT must be sandbox or production.");
  }
  if (!config.configured) {
    blockers.push(...(config.errors || ["MyFatoorah config is incomplete."]));
  }
  if (!config.webhookConfigured) {
    blockers.push("MYFATOORAH_WEBHOOK_SECRET is required for Webhook v2.");
  }
  const callbackOk = isPublicHttpsUrl(config.callbackUrl);
  if (!callbackOk) {
    blockers.push(
      "MYFATOORAH_CALLBACK_URL must be a public HTTPS URL (for example /payment/return).",
    );
  }
  const errorOk = isPublicHttpsUrl(config.errorUrl);
  if (!errorOk) {
    blockers.push(
      "MYFATOORAH_ERROR_URL must be a public HTTPS URL (for example /payment/return).",
    );
  }
  if (config.environment !== "sandbox") {
    blockers.push(
      "MYFATOORAH_ENVIRONMENT should be sandbox for the H05 sandbox run.",
    );
  }

  return {
    environment: config.environment,
    apiUrl: config.apiUrl,
    apiKeyPresent: Boolean(config.apiKey),
    webhookSecretPresent: Boolean(config.webhookConfigured),
    callbackUrl: config.callbackUrl,
    errorUrl: config.errorUrl,
    configReady: config.configured,
    webhookReady: config.webhookConfigured,
    callbackUrlValid: callbackOk,
    errorUrlValid: errorOk,
    ready: blockers.length === 0,
    blockers,
  };
};

const formatReadinessReport = (report) => {
  const lines = [
    "MyFatoorah sandbox readiness (no network calls; secret values omitted)",
    `- environment: ${report.environment}`,
    `- apiUrl: ${report.apiUrl || "(missing)"}`,
    `- apiKey: ${report.apiKeyPresent ? "PRESENT" : "MISSING"}`,
    `- webhookSecret: ${report.webhookSecretPresent ? "PRESENT" : "MISSING"}`,
    `- callbackUrl: ${report.callbackUrl || "(missing)"} (${
      report.callbackUrlValid ? "valid public HTTPS" : "invalid or missing"
    })`,
    `- errorUrl: ${report.errorUrl || "(missing)"} (${
      report.errorUrlValid ? "valid public HTTPS" : "invalid or missing"
    })`,
    `- config: ${report.configReady ? "READY" : "BLOCKED"}`,
    `- webhook secret: ${report.webhookReady ? "READY" : "BLOCKED"}`,
    `- live sandbox prerequisites: ${report.ready ? "READY (not executed)" : "BLOCKED"}`,
  ];
  if (report.blockers.length > 0) {
    lines.push("Blockers:");
    for (const blocker of report.blockers) lines.push(`- ${blocker}`);
  }
  return lines.join("\n");
};

if (require.main === module) {
  require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
  const report = buildReadinessReport(process.env);
  console.log(formatReadinessReport(report));
  process.exitCode = report.ready ? 0 : 1;
}

module.exports = {
  isPublicHttpsUrl,
  buildReadinessReport,
  formatReadinessReport,
};
