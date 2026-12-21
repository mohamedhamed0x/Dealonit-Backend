const SAUDI_CITIES = Object.freeze([
  Object.freeze({ code: "riyadh", nameAr: "الرياض", nameEn: "Riyadh" }),
  Object.freeze({ code: "jeddah", nameAr: "جدة", nameEn: "Jeddah" }),
  Object.freeze({ code: "makkah", nameAr: "مكة المكرمة", nameEn: "Makkah" }),
  Object.freeze({ code: "madinah", nameAr: "المدينة المنورة", nameEn: "Madinah" }),
  Object.freeze({ code: "dammam", nameAr: "الدمام", nameEn: "Dammam" }),
  Object.freeze({ code: "khobar", nameAr: "الخبر", nameEn: "Al Khobar" }),
  Object.freeze({ code: "dhahran", nameAr: "الظهران", nameEn: "Dhahran" }),
  Object.freeze({ code: "taif", nameAr: "الطائف", nameEn: "Taif" }),
  Object.freeze({ code: "tabuk", nameAr: "تبوك", nameEn: "Tabuk" }),
  Object.freeze({ code: "buraidah", nameAr: "بريدة", nameEn: "Buraidah" }),
  Object.freeze({
    code: "khamis_mushait",
    nameAr: "خميس مشيط",
    nameEn: "Khamis Mushait",
  }),
  Object.freeze({ code: "abha", nameAr: "أبها", nameEn: "Abha" }),
  Object.freeze({ code: "hail", nameAr: "حائل", nameEn: "Hail" }),
  Object.freeze({ code: "najran", nameAr: "نجران", nameEn: "Najran" }),
  Object.freeze({ code: "jazan", nameAr: "جازان", nameEn: "Jazan" }),
  Object.freeze({ code: "yanbu", nameAr: "ينبع", nameEn: "Yanbu" }),
  Object.freeze({ code: "jubail", nameAr: "الجبيل", nameEn: "Jubail" }),
  Object.freeze({ code: "qatif", nameAr: "القطيف", nameEn: "Qatif" }),
  Object.freeze({ code: "hofuf", nameAr: "الهفوف", nameEn: "Hofuf" }),
  Object.freeze({ code: "arar", nameAr: "عرعر", nameEn: "Arar" }),
  Object.freeze({ code: "sakaka", nameAr: "سكاكا", nameEn: "Sakaka" }),
  Object.freeze({ code: "al_baha", nameAr: "الباحة", nameEn: "Al Baha" }),
]);

const CITY_CODES = Object.freeze(SAUDI_CITIES.map((city) => city.code));

const normalizeCityCode = (value) =>
  String(value || "")
    .trim()
    .toLowerCase();

const isValidSaudiCity = (value) =>
  CITY_CODES.includes(normalizeCityCode(value));

const getSaudiCity = (value) => {
  const code = normalizeCityCode(value);
  return SAUDI_CITIES.find((city) => city.code === code) || null;
};

const getSaudiCityName = (value, language = "ar") => {
  const city = getSaudiCity(value);
  if (!city) return "";
  return language === "ar" ? city.nameAr : city.nameEn;
};

module.exports = {
  SAUDI_CITIES,
  CITY_CODES,
  normalizeCityCode,
  isValidSaudiCity,
  getSaudiCity,
  getSaudiCityName,
};
