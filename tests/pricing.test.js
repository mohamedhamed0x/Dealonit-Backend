const test = require("node:test");
const assert = require("node:assert/strict");
const pricing = require("../utils/pricing");
const { translate } = require("../utils/i18n");

test("PREPAID pricing constants match base 100 + 15% VAT = 115 SAR without double VAT", () => {
  assert.equal(pricing.PRICING_CURRENCY, "SAR");
  assert.equal(pricing.PREPAID_BASE_AMOUNT_MINOR, 10000);
  assert.equal(pricing.PREPAID_VAT_RATE_PERCENT, 15);
  assert.equal(pricing.PREPAID_VAT_AMOUNT_MINOR, 1500);
  assert.equal(pricing.PREPAID_TOTAL_AMOUNT_MINOR, 11500);
  assert.equal(
    pricing.PREPAID_BASE_AMOUNT_MINOR + pricing.PREPAID_VAT_AMOUNT_MINOR,
    pricing.PREPAID_TOTAL_AMOUNT_MINOR,
  );
  // VAT is calculated once on the base amount, not on base + VAT.
  assert.equal(
    pricing.PREPAID_TOTAL_AMOUNT_MINOR,
    Math.round((pricing.PREPAID_BASE_AMOUNT_MINOR * 115) / 100),
  );
  assert.notEqual(
    pricing.PREPAID_TOTAL_AMOUNT_MINOR,
    Math.round((pricing.PREPAID_BASE_AMOUNT_MINOR * 115 * 115) / 10000),
  );
  assert.equal(pricing.PREPAID_PAID_DAYS, 90);
  assert.equal(pricing.PREPAID_FREE_DAYS, 10);
  assert.equal(pricing.PREPAID_TOTAL_DAYS, 100);
  assert.equal(pricing.POST_SALE_COMMISSION_RATE_PERCENT, 1);
});

test("prepaid snapshot stores base, VAT rate, VAT amount, total, currency and day counts separately", () => {
  const snapshot = pricing.buildPrepaidPricingSnapshot();
  assert.deepEqual(
    { ...snapshot },
    {
      baseAmountMinor: 10000,
      vatRatePercent: 15,
      vatAmountMinor: 1500,
      totalAmountMinor: 11500,
      currency: "SAR",
      paidDays: 90,
      freeDays: 10,
      totalDays: 100,
    },
  );
  assert.ok(Object.isFrozen(snapshot));
  assert.equal(pricing.formatMinorAsSar(snapshot.totalAmountMinor), "115.00");
});

test("pricing model validation accepts only the two explicit models", () => {
  assert.deepEqual([...pricing.PRICING_MODELS], [
    "PREPAID",
    "POST_SALE_COMMISSION",
  ]);
  assert.equal(pricing.isValidPricingModel("PREPAID"), true);
  assert.equal(pricing.isValidPricingModel("POST_SALE_COMMISSION"), true);
  for (const value of [
    "",
    "prepaid",
    "FREE",
    "LEGACY",
    null,
    undefined,
    123,
    {},
  ]) {
    assert.equal(pricing.isValidPricingModel(value), false, String(value));
  }
});

test("parseSarAmountToMinor parses positive SAR amounts into integer halalas", () => {
  assert.equal(pricing.parseSarAmountToMinor("100"), 10000);
  assert.equal(pricing.parseSarAmountToMinor("115.5"), 11550);
  assert.equal(pricing.parseSarAmountToMinor("115.50"), 11550);
  assert.equal(pricing.parseSarAmountToMinor("  250.25  "), 25025);
  assert.equal(pricing.parseSarAmountToMinor("0.01"), 1);
  assert.equal(pricing.parseSarAmountToMinor(250), 25000);
  assert.equal(pricing.parseSarAmountToMinor(0.1), 10);
  assert.equal(pricing.parseSarAmountToMinor("00012.30"), 1230);
});

test("parseSarAmountToMinor rejects zero, negative, non-numeric and over-precision input", () => {
  for (const value of [
    "",
    "   ",
    "0",
    "0.00",
    "-1",
    "-0.50",
    "10.123",
    "1,000",
    "SAR 100",
    "1e3",
    "0x10",
    "abc",
    null,
    undefined,
    true,
    {},
    0,
    -1,
    NaN,
    Infinity,
    10.999,
  ]) {
    assert.equal(
      pricing.parseSarAmountToMinor(value),
      null,
      JSON.stringify(value) ?? String(value),
    );
  }
});

test("1% post-sale commission uses integer halalas with half-up rounding and a 1 SAR minimum", () => {
  assert.equal(pricing.MIN_POST_SALE_COMMISSION_MINOR, 100);
  assert.equal(pricing.computePostSaleCommissionMinor(10000), 100);
  assert.equal(pricing.computePostSaleCommissionMinor(10050), 101);
  assert.equal(pricing.computePostSaleCommissionMinor(10049), 100);
  // Raw 1% is below 100 halalas, so the payable amount is clamped to 100.
  assert.equal(pricing.computePostSaleCommissionMinor(5000), 100);
  assert.equal(pricing.computePostSaleCommissionMinor(9949), 100);
  assert.equal(pricing.computePostSaleCommissionMinor(9950), 100);
  assert.equal(pricing.computePostSaleCommissionMinor(99), 100);
  assert.equal(pricing.computePostSaleCommissionMinor(49), 100);
  for (const value of [0, -100, 10.5, null, undefined, NaN]) {
    assert.equal(pricing.computePostSaleCommissionMinor(value), null);
  }
});

test("minimum commission applied flag is true only when raw rounded commission is below 1 SAR", () => {
  const below = pricing.calculatePostSaleCommissionFromMinor(9949);
  assert.deepEqual(below, {
    salePriceMinor: 9949,
    commissionRatePercent: 1,
    rawCommissionAmountMinor: 99,
    commissionAmountMinor: 100,
    minimumCommissionApplied: true,
    currency: "SAR",
  });

  // 99.50 SAR * 1% = 0.995 SAR -> rounds half-up to exactly 1.00 SAR, so the
  // amount equals the minimum but the minimum-applied flag stays false.
  const exact = pricing.calculatePostSaleCommissionFromMinor(9950);
  assert.equal(exact.rawCommissionAmountMinor, 100);
  assert.equal(exact.commissionAmountMinor, 100);
  assert.equal(exact.minimumCommissionApplied, false);

  const above = pricing.calculatePostSaleCommissionFromMinor(10050);
  assert.equal(above.rawCommissionAmountMinor, 101);
  assert.equal(above.commissionAmountMinor, 101);
  assert.equal(above.minimumCommissionApplied, false);

  const verySmallSale = pricing.calculatePostSaleCommission("0.49");
  assert.equal(verySmallSale.rawCommissionAmountMinor, 0);
  assert.equal(verySmallSale.commissionAmountMinor, 100);
  assert.equal(verySmallSale.minimumCommissionApplied, true);
});

test("product price minimum is 10 SAR with exact boundary validation", () => {
  assert.equal(pricing.MIN_PRODUCT_PRICE_MINOR, 1000);
  assert.equal(pricing.isValidProductPrice("9.99"), false);
  assert.equal(pricing.isValidProductPrice("0.01"), false);
  assert.equal(pricing.isValidProductPrice("10"), true);
  assert.equal(pricing.isValidProductPrice("10.00"), true);
  assert.equal(pricing.isValidProductPrice("10.01"), true);
  assert.equal(pricing.isValidProductPrice(10), true);
  assert.equal(pricing.isValidProductPrice(10.01), true);
  assert.equal(pricing.isValidProductPrice("9.999"), false);
  assert.equal(pricing.isValidProductPrice("abc"), false);
  assert.equal(pricing.isValidProductPrice(""), false);
});

test("calculatePostSaleCommission uses the actual sale price, not the advertised price", () => {
  const result = pricing.calculatePostSaleCommission("1500.50");
  assert.deepEqual(result, {
    salePriceMinor: 150050,
    commissionRatePercent: 1,
    rawCommissionAmountMinor: 1501,
    // 150050 halalas * 1% = 1500.5 halalas -> half-up to 1501 halalas
    commissionAmountMinor: 1501,
    minimumCommissionApplied: false,
    currency: "SAR",
  });
  assert.equal(pricing.calculatePostSaleCommission(""), null);
  assert.equal(pricing.calculatePostSaleCommission("12.345"), null);
});

test("prepaid expiry is exactly 100 days after backend activation time", () => {
  const activatedAt = new Date("2026-12-20T09:00:00.000Z");
  const expiresAt = pricing.computePrepaidExpiryDate(activatedAt);
  assert.equal(expiresAt.getTime() - activatedAt.getTime(), 100 * 86400000);
  assert.equal(expiresAt.toISOString(), "2027-03-30T09:00:00.000Z");
  assert.equal(pricing.computePrepaidExpiryDate("not-a-date"), null);

  const listing = {
    pricingModel: "PREPAID",
    expiresAt,
  };
  assert.equal(
    pricing.isPrepaidListingExpired(
      listing,
      new Date(expiresAt.getTime() - 1),
    ),
    false,
  );
  assert.equal(
    pricing.isPrepaidListingExpired(listing, new Date(expiresAt)),
    true,
  );
  assert.equal(
    pricing.isPrepaidListingExpired({ expiresAt: new Date(0) }, new Date()),
    false,
  );
  assert.equal(
    pricing.isPrepaidListingExpired(
      { pricingModel: "PREPAID", expiresAt: null },
      new Date(),
    ),
    false,
  );
});

test("formatMinorAsSar formats integer halalas with two decimals", () => {
  assert.equal(pricing.formatMinorAsSar(11500), "115.00");
  assert.equal(pricing.formatMinorAsSar(5050), "50.50");
  assert.equal(pricing.formatMinorAsSar(1), "0.01");
  assert.equal(pricing.formatMinorAsSar(0), "0.00");
  assert.equal(pricing.formatMinorAsSar(-1), null);
  assert.equal(pricing.formatMinorAsSar(10.5), null);
});

test("new pricing and closure error messages are localized in Arabic and English", () => {
  const keys = [
    "validation.pricingModelRequired",
    "validation.pricingModelInvalid",
    "validation.amanahAckRequired",
    "closure.salePriceRequired",
    "closure.salePriceInvalid",
    "closure.salePriceMismatch",
    "closure.saleConfirmationRequired",
    "closure.amanahRequired",
    "closure.notPrepaid",
    "closure.prepaidAlreadyActivated",
    "closure.paymentStateConflict",
    "pricing.modelImmutable",
    "pricing.paymentPreserved",
    "pricing.prepaidPaymentRequired",
    "payment.prepaidPaymentCreated",
    "validation.priceMinimum",
    "pricing.minimumCommissionApplied",
  ];
  for (const key of keys) {
    const ar = translate({ query: { lang: "ar" } }, key);
    const en = translate({ query: { lang: "en" } }, key);
    assert.equal(typeof ar, "string", `${key} ar`);
    assert.equal(typeof en, "string", `${key} en`);
    assert.ok(ar.length > 0, `${key} ar non-empty`);
    assert.ok(en.length > 0, `${key} en non-empty`);
    assert.notEqual(ar, en, `${key} translated`);
    assert.match(ar, /[\u0600-\u06FF]/, `${key} arabic script`);
  }
  assert.equal(
    translate({ query: { lang: "ar" } }, "validation.priceMinimum"),
    "أقل سعر مسموح للمنتج هو 10 ريال سعودي.",
  );
  assert.equal(
    translate({ query: { lang: "en" } }, "validation.priceMinimum"),
    "The minimum product price is 10 SAR.",
  );
  assert.equal(
    translate({ query: { lang: "ar" } }, "pricing.minimumCommissionApplied"),
    "الحد الأدنى للعمولة هو 1 ريال سعودي.",
  );
  assert.equal(
    translate({ query: { lang: "en" } }, "pricing.minimumCommissionApplied"),
    "The minimum commission is 1 SAR.",
  );
});
