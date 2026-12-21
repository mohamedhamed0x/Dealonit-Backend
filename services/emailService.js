const nodemailer = require("nodemailer");

class EmailConfigurationError extends Error {
  constructor(message = "Zoho Mail SMTP is not configured") {
    super(message);
    this.name = "EmailConfigurationError";
    this.code = "EMAIL_NOT_CONFIGURED";
  }
}

class EmailDeliveryError extends Error {
  constructor(message = "Email delivery failed") {
    super(message);
    this.name = "EmailDeliveryError";
    this.code = "EMAIL_DELIVERY_FAILED";
  }
}

const parseBoolean = (value, fallback) => {
  if (value === undefined || value === null || value === "") return fallback;
  return String(value).trim().toLowerCase() === "true";
};

const getZohoConfig = (env = process.env) => {
  const host = String(env.ZOHO_SMTP_HOST || "").trim();
  const port = Number(env.ZOHO_SMTP_PORT || 465);
  const secure = parseBoolean(env.ZOHO_SMTP_SECURE, port === 465);
  const user = String(env.ZOHO_SMTP_USER || "").trim();
  const password = String(env.ZOHO_SMTP_PASSWORD || "");
  const fromEmail = String(env.ZOHO_FROM_EMAIL || user).trim();
  const fromName = String(env.ZOHO_FROM_NAME || "Deal On It").trim();

  if (!host || !Number.isInteger(port) || port <= 0 || !user || !password || !fromEmail) {
    return null;
  }

  return { host, port, secure, user, password, fromEmail, fromName };
};

const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const OTP_COPY = {
  ar: {
    dir: "rtl",
    lang: "ar",
    subject: "رمز التحقق من بريدك الإلكتروني - Deal On It",
    preheader: "رمز التحقق الخاص بك صالح لمدة 5 دقائق",
    title: "رمز التحقق من البريد الإلكتروني",
    greeting: (name) => `مرحبًا ${name || "بك"}،`,
    intro: "لإكمال إنشاء حسابك في Deal On It، استخدم رمز التحقق التالي:",
    expiry: "رمز التحقق صالح لمدة 5 دقائق فقط ولا يمكن استخدامه إلا مرة واحدة.",
    ignore:
      "إذا لم تطلب هذا الرمز، فتجاهل هذه الرسالة ولا تشارك الرمز مع أي شخص.",
    footer: "Deal On It - سوقك الآمن للبيع والشراء",
  },
  en: {
    dir: "ltr",
    lang: "en",
    subject: "Your Deal On It email verification code",
    preheader: "Your verification code is valid for 5 minutes",
    title: "Verify your email address",
    greeting: (name) => `Hello ${name || "there"},`,
    intro: "Use the following verification code to finish creating your Deal On It account:",
    expiry: "This code is valid for 5 minutes only and can be used once.",
    ignore:
      "If you did not request this code, please ignore this email and never share the code with anyone.",
    footer: "Deal On It - your trusted marketplace",
  },
};

const buildOtpEmail = ({ to, otp, name = "", language = "en", config, env } = {}) => {
  const smtpConfig = config || getZohoConfig(env);
  if (!smtpConfig) throw new EmailConfigurationError();

  const copy = OTP_COPY[language === "ar" ? "ar" : "en"];
  const safeCode = escapeHtml(otp);
  const from = `"${smtpConfig.fromName.replace(/"/g, "'")}" <${smtpConfig.fromEmail}>`;

  const text = [
    copy.greeting(String(name || "").trim()),
    "",
    copy.intro,
    "",
    String(otp),
    "",
    copy.expiry,
    "",
    copy.ignore,
    "",
    copy.footer,
  ].join("\n");

  const html = `<!doctype html>
<html lang="${copy.lang}" dir="${copy.dir}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(copy.subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(copy.preheader)}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f8fafc;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;">
            <tr>
              <td style="background:#dc2626;padding:20px 24px;text-align:center;color:#ffffff;font-size:20px;font-weight:bold;">
                Deal On It
              </td>
            </tr>
            <tr>
              <td style="padding:28px 24px;text-align:${copy.dir === "rtl" ? "right" : "left"};">
                <h1 style="margin:0 0 16px;font-size:20px;line-height:1.4;color:#0f172a;">${escapeHtml(copy.title)}</h1>
                <p style="margin:0 0 16px;font-size:15px;line-height:1.7;color:#334155;">${escapeHtml(copy.greeting(String(name || "").trim()))}</p>
                <p style="margin:0 0 20px;font-size:15px;line-height:1.7;color:#334155;">${escapeHtml(copy.intro)}</p>
                <div style="margin:0 0 20px;padding:18px 12px;background:#fef2f2;border:1px solid #fecaca;border-radius:12px;text-align:center;">
                  <span style="display:inline-block;font-size:32px;letter-spacing:10px;font-weight:bold;color:#b91c1c;direction:ltr;">${safeCode}</span>
                </div>
                <p style="margin:0 0 12px;font-size:13px;line-height:1.7;color:#64748b;">${escapeHtml(copy.expiry)}</p>
                <p style="margin:0;font-size:13px;line-height:1.7;color:#64748b;">${escapeHtml(copy.ignore)}</p>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 24px;border-top:1px solid #e2e8f0;text-align:center;font-size:12px;color:#94a3b8;">
                ${escapeHtml(copy.footer)}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return {
    from,
    to,
    subject: copy.subject,
    text,
    html,
  };
};

const createZohoTransporter = (smtpConfig) =>
  nodemailer.createTransport({
    host: smtpConfig.host,
    port: smtpConfig.port,
    secure: smtpConfig.secure,
    auth: { user: smtpConfig.user, pass: smtpConfig.password },
  });

/**
 * Send a verification OTP through Zoho Mail SMTP using Nodemailer.
 * The OTP value is never logged or returned by this function.
 */
const sendOtpEmail = async (
  { to, otp, name = "", language = "en" },
  { env = process.env, transportFactory = createZohoTransporter, transporter } = {},
) => {
  const config = getZohoConfig(env);
  if (!config) throw new EmailConfigurationError();

  const message = buildOtpEmail({ to, otp, name, language, config });
  const mailer = transporter || transportFactory(config);

  try {
    await mailer.sendMail(message);
  } catch (error) {
    const deliveryError = new EmailDeliveryError();
    deliveryError.cause = error;
    throw deliveryError;
  }

  return { delivered: true };
};

module.exports = {
  EmailConfigurationError,
  EmailDeliveryError,
  getZohoConfig,
  buildOtpEmail,
  createZohoTransporter,
  sendOtpEmail,
};
