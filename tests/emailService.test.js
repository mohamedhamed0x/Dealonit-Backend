const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildOtpEmail,
  getZohoConfig,
  sendOtpEmail,
  EmailConfigurationError,
  EmailDeliveryError,
} = require("../services/emailService");

const ENV = {
  ZOHO_SMTP_HOST: "smtp.zoho.com",
  ZOHO_SMTP_PORT: "465",
  ZOHO_SMTP_SECURE: "true",
  ZOHO_SMTP_USER: "noreply@example.com",
  ZOHO_SMTP_PASSWORD: "app-password",
  ZOHO_FROM_EMAIL: "noreply@example.com",
  ZOHO_FROM_NAME: "DealOnIt",
};

test("getZohoConfig returns null when required Zoho credentials are missing", () => {
  assert.equal(getZohoConfig({}), null);
  assert.equal(getZohoConfig({ ...ENV, ZOHO_SMTP_PASSWORD: "" }), null);
  assert.equal(getZohoConfig({ ...ENV, ZOHO_SMTP_HOST: "" }), null);
});

test("getZohoConfig parses port and secure flag", () => {
  const config = getZohoConfig(ENV);
  assert.equal(config.host, "smtp.zoho.com");
  assert.equal(config.port, 465);
  assert.equal(config.secure, true);
  assert.equal(config.fromName, "DealOnIt");
  assert.equal(getZohoConfig({ ...ENV, ZOHO_SMTP_PORT: "587", ZOHO_SMTP_SECURE: "false" }).secure, false);
  const defaultName = getZohoConfig({ ...ENV, ZOHO_FROM_NAME: "" });
  assert.equal(defaultName.fromName, "DealOnIt");
});

test("buildOtpEmail builds responsive RTL Arabic and LTR English emails with the code", () => {
  const config = getZohoConfig(ENV);
  const ar = buildOtpEmail({ to: "user@example.com", otp: "123456", name: "أحمد", language: "ar", config });
  assert.match(ar.subject, /DealOnIt/);
  assert.doesNotMatch(ar.subject, /Deal On It/);
  assert.match(ar.html, /dir="rtl"/);
  assert.match(ar.html, /123456/);
  assert.match(ar.html, /name="viewport"/);
  assert.match(ar.from, /DealOnIt/);
  assert.match(ar.html, /DealOnIt/);
  assert.doesNotMatch(ar.html, /Deal On It/);
  assert.match(ar.text, /123456/);

  const en = buildOtpEmail({ to: "user@example.com", otp: "654321", name: "Omar", language: "en", config });
  assert.match(en.html, /dir="ltr"/);
  assert.match(en.html, /654321/);
  assert.match(en.subject, /DealOnIt/);
  assert.doesNotMatch(en.subject, /Deal On It/);
  assert.match(en.subject, /verification code/i);
  assert.doesNotMatch(en.html, /Deal On It/);
});

test("buildOtpEmail escapes user-supplied name", () => {
  const config = getZohoConfig(ENV);
  const mail = buildOtpEmail({
    to: "user@example.com",
    otp: "111111",
    name: "<script>alert(1)</script>",
    language: "en",
    config,
  });
  assert.equal(mail.html.includes("<script>"), false);
  assert.match(mail.html, /&lt;script&gt;/);
});

test("buildOtpEmail rejects missing Zoho configuration", () => {
  assert.throws(
    () => buildOtpEmail({ to: "user@example.com", otp: "123456", env: {} }),
    EmailConfigurationError,
  );
});

test("sendOtpEmail sends through the injected transport without exposing OTP in errors", async () => {
  let sent = null;
  const transporter = {
    async sendMail(message) {
      sent = message;
      return { accepted: ["user@example.com"] };
    },
  };

  const result = await sendOtpEmail(
    { to: "user@example.com", otp: "123456", name: "Sara", language: "en" },
    { env: ENV, transporter },
  );

  assert.deepEqual(result, { delivered: true });
  assert.equal(sent.to, "user@example.com");
  assert.match(sent.html, /123456/);
});

test("sendOtpEmail wraps transport failures as EmailDeliveryError", async () => {
  const transporter = {
    async sendMail() {
      throw new Error("SMTP auth failed for password app-password");
    },
  };
  await assert.rejects(
    () =>
      sendOtpEmail(
        { to: "user@example.com", otp: "123456", language: "en" },
        { env: ENV, transporter },
      ),
    (error) => {
      assert.ok(error instanceof EmailDeliveryError);
      assert.equal(error.message.includes("123456"), false);
      assert.equal(error.message.includes("app-password"), false);
      return true;
    },
  );
});

test("sendOtpEmail fails safely without creating a transport when unconfigured", async () => {
  let called = false;
  await assert.rejects(
    () =>
      sendOtpEmail(
        { to: "user@example.com", otp: "123456", language: "en" },
        {
          env: {},
          transportFactory: () => {
            called = true;
            return { sendMail: async () => ({}) };
          },
        },
      ),
    EmailConfigurationError,
  );
  assert.equal(called, false);
});
