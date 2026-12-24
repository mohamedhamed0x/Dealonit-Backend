const messages = {
  "validation.required": {
    ar: "هذا الحقل مطلوب",
    en: "This field is required",
  },
  "validation.email": {
    ar: "أدخل بريدًا إلكترونيًا صحيحًا",
    en: "Enter a valid email address",
  },
  "validation.password": {
    ar: "كلمة المرور يجب أن تكون 6 أحرف على الأقل",
    en: "Password must be at least 6 characters",
  },
  "validation.phone": {
    ar: "أدخل رقم جوال سعودي صحيح يبدأ بـ 05 ويتكون من 10 أرقام",
    en: "Enter a valid Saudi mobile number starting with 05 (10 digits)",
  },
  "validation.otp": {
    ar: "أدخل رمز تحقق صحيحًا مكوّنًا من 6 أرقام",
    en: "Enter a valid 6-digit verification code",
  },
  "validation.number": {
    ar: "يجب أن تكون القيمة رقمًا",
    en: "Value must be a number",
  },
  "validation.priceMinimum": {
    ar: "أقل سعر مسموح للمنتج هو 10 ريال سعودي.",
    en: "The minimum product price is 10 SAR.",
  },
  "pricing.minimumCommissionApplied": {
    ar: "الحد الأدنى للعمولة هو 1 ريال سعودي.",
    en: "The minimum commission is 1 SAR.",
  },
  "validation.condition": {
    ar: "الحالة يجب أن تكون جديد أو مستعمل",
    en: "Condition must be new or used",
  },
  "validation.petCondition": {
    ar: "الحالة يجب أن تكون مدرب أو غير مدرب",
    en: "Condition must be trained or untrained",
  },
  "validation.conditionRequired": {
    ar: "يرجى اختيار حالة الإعلان",
    en: "Please select the item condition",
  },
  "validation.animalType": {
    ar: "يرجى اختيار نوع حيوان صالح",
    en: "Please select a valid animal type",
  },
  "validation.cityRequired": {
    ar: "يرجى اختيار المدينة",
    en: "Please select a city",
  },
  "validation.city": {
    ar: "يرجى اختيار مدينة سعودية صالحة",
    en: "Please select a valid Saudi city",
  },
  "validation.addressTooLong": {
    ar: "العنوان التفصيلي طويل جدًا (300 حرف كحد أقصى)",
    en: "Detailed address is too long (maximum 300 characters)",
  },
  "validation.coordinatesBothRequired": {
    ar: "يجب إدخال خطي العرض والطول معًا",
    en: "Both latitude and longitude are required together",
  },
  "validation.coordinatesInvalid": {
    ar: "صيغة الإحداثيات غير صالحة",
    en: "Invalid coordinates format",
  },
  "validation.latitude": {
    ar: "خط العرض يجب أن يكون بين -90 و 90",
    en: "Latitude must be between -90 and 90",
  },
  "validation.longitude": {
    ar: "خط الطول يجب أن يكون بين -180 و 180",
    en: "Longitude must be between -180 and 180",
  },
  "commission.amountRequired": {
    ar: "مبلغ العمولة مطلوب",
    en: "Commission amount is required",
  },
  "commission.amountPositive": {
    ar: "مبلغ العمولة يجب أن يكون مبلغًا موجبًا صحيحًا بالهللات",
    en: "Commission amount must be a positive integer amount in halalas",
  },
  "validation.closureSoldRequired": {
    ar: "يرجى تحديد ما إذا كان الإعلان قد تم بيعه",
    en: "Please specify whether the advertisement was sold",
  },
  "closure.listingNotFound": {
    ar: "الإعلان غير موجود",
    en: "Listing not found",
  },
  "closure.notAllowed": {
    ar: "غير مصرح لك بإغلاق هذا الإعلان",
    en: "You are not authorized to close this listing",
  },
  "closure.notActive": {
    ar: "لا يمكن إغلاق هذا الإعلان لأنه غير نشط",
    en: "This listing is not active and cannot be closed",
  },
  "closure.alreadyClosed": {
    ar: "تم إغلاق هذا الإعلان بالفعل",
    en: "This listing has already been closed",
  },
  "closure.paymentPending": {
    ar: "يوجد طلب دفع قيد الانتظار لإغلاق هذا الإعلان",
    en: "A paid closure request is already pending for this listing",
  },
  "closure.commissionNotConfigured": {
    ar: "لم يتم إعداد قيمة العمولة بعد. يرجى التواصل مع الإدارة",
    en: "Commission has not been configured yet. Please contact the administration",
  },
  "closure.paymentUnavailable": {
    ar: "خدمة الدفع غير متاحة حاليًا. يرجى المحاولة لاحقًا",
    en: "Payment service is currently unavailable. Please try again later",
  },
  "closure.paymentInitFailed": {
    ar: "تعذر إنشاء رابط الدفع. يرجى المحاولة مرة أخرى",
    en: "Unable to create the payment link. Please try again",
  },
  "closure.notFound": {
    ar: "لا يوجد سجل إغلاق لهذا الإعلان",
    en: "No closure record found for this listing",
  },
  "closure.paymentNotFound": {
    ar: "سجل الدفع غير موجود",
    en: "Payment record not found",
  },
  "closure.paymentStateConflict": {
    ar: "لا يمكن تحديث حالة الدفع لهذا الإغلاق",
    en: "The closure record is not awaiting payment",
  },
  "closure.paymentAmountMismatch": {
    ar: "قيمة الدفع لا تطابق العمولة المطلوبة",
    en: "Payment amount does not match the required commission",
  },
  "closure.paymentCurrencyMismatch": {
    ar: "عملة الدفع يجب أن تكون بالريال السعودي",
    en: "Payment currency does not match SAR",
  },
  "closure.paymentReferenceMismatch": {
    ar: "مرجع الدفع لا يطابق هذا الطلب",
    en: "Payment reference does not match this closure",
  },
  "closure.invalidPaymentStatus": {
    ar: "حالة الدفع غير صالحة",
    en: "Invalid payment status",
  },
  "closure.genericError": {
    ar: "تعذر إكمال إغلاق الإعلان",
    en: "Unable to complete the advertisement closure",
  },
  "closure.closedSuccess": {
    ar: "تم إغلاق الإعلان بنجاح",
    en: "Advertisement closed successfully",
  },
  "closure.closedLocked": {
    ar: "لا يمكن تعديل أو حذف إعلان مُغلق للحفاظ على سجل العمولة والدفع",
    en: "Closed listings cannot be modified or deleted to preserve commission and payment records",
  },
  "closure.soldSuccess": {
    ar: "تم إنشاء طلب الدفع لإغلاق الإعلان",
    en: "Payment request created to close the advertisement",
  },
  "payment.notFound": {
    ar: "سجل الدفع غير موجود",
    en: "Payment record not found",
  },
  "payment.notAllowed": {
    ar: "غير مصرح لك بالتحقق من حالة هذا الدفع",
    en: "You are not authorized to verify this payment",
  },
  "payment.lookupRequired": {
    ar: "يرجى تحديد الإعلان أو مرجع الدفع للتحقق من الحالة",
    en: "Provide a listing or provider payment reference to verify",
  },
  "payment.unavailable": {
    ar: "خدمة الدفع غير متاحة حاليًا. يرجى المحاولة لاحقًا",
    en: "Payment service is currently unavailable",
  },
  "payment.verificationUnavailable": {
    ar: "تعذر التحقق من حالة الدفع لدى ميفاتورح. يرجى المحاولة لاحقًا",
    en: "Unable to verify the payment status with MyFatoorah",
  },
  "payment.webhookUnavailable": {
    ar: "التحقق من إشعارات الدفع غير مهيأ حاليًا",
    en: "Payment webhook verification is not configured",
  },
  "payment.invalidSignature": {
    ar: "توقيع إشعار الدفع غير صالح",
    en: "Invalid MyFatoorah webhook signature",
  },
  "payment.invalidWebhook": {
    ar: "محتوى إشعار الدفع غير صالح",
    en: "Invalid MyFatoorah webhook payload",
  },
  "payment.verified": {
    ar: "تم التحقق من حالة الدفع",
    en: "Payment status verified",
  },
  "validation.categoryNames": {
    ar: "أدخل اسم التصنيف بالعربية والإنجليزية",
    en: "Provide Arabic and English category names",
  },
  "auth.userExists": { ar: "المستخدم موجود بالفعل", en: "User already exists" },
  "auth.userNotFound": { ar: "المستخدم غير موجود", en: "User not found" },
  "verification.submitted": {
    ar: "تم إرسال طلب التوثيق بنجاح. سيتم مراجعة طلب التوثيق خلال 24 ساعة.",
    en: "Your verification request has been submitted successfully. Your verification request will be reviewed within 24 hours.",
  },
  "verification.alreadyPending": {
    ar: "لديك طلب توثيق قيد المراجعة بالفعل",
    en: "You already have a verification request pending review",
  },
  "verification.alreadyVerified": {
    ar: "حسابك موثق بالفعل",
    en: "Your account is already verified",
  },
  "verification.documentsRequired": {
    ar: "يرجى إرفاق صورة الهوية (JPG أو PNG)",
    en: "Please attach an identity document image (JPG or PNG)",
  },
  "verification.tooManyDocuments": {
    ar: "يمكنك إرفاق ملفين للهوية كحد أقصى",
    en: "You can attach at most two identity documents",
  },
  "verification.documentInvalid": {
    ar: "صيغة المستند غير مدعومة أو محتواه غير صالح. يُسمح فقط بصور JPG أو PNG بحجم أقصى 5 ميجابايت",
    en: "Unsupported or invalid document. Only JPG or PNG images up to 5 MB are allowed",
  },
  "verification.requestNotFound": {
    ar: "طلب التوثيق غير موجود",
    en: "Verification request not found",
  },
  "verification.documentNotFound": {
    ar: "مستند التوثيق غير موجود",
    en: "Verification document not found",
  },
  "verification.alreadyReviewed": {
    ar: "تمت مراجعة طلب التوثيق بالفعل",
    en: "This verification request has already been reviewed",
  },
  "verification.approved": {
    ar: "تمت الموافقة على طلب التوثيق",
    en: "Verification request approved",
  },
  "verification.rejected": {
    ar: "تم رفض طلب التوثيق",
    en: "Verification request rejected",
  },
  "validation.reasonRequired": {
    ar: "يرجى إدخال سبب الرفض",
    en: "Please provide a rejection reason",
  },
  "validation.reasonTooLong": {
    ar: "سبب الرفض طويل جدًا (1000 حرف كحد أقصى)",
    en: "Rejection reason is too long (maximum 1000 characters)",
  },
  "validation.decision": {
    ar: "القرار يجب أن يكون موافقة أو رفضًا",
    en: "Decision must be approve or reject",
  },
  "auth.invalidCredentials": {
    ar: "البريد الإلكتروني أو كلمة المرور غير صحيحة",
    en: "Invalid credentials",
  },
  "auth.emailNotVerified": {
    ar: "يرجى تأكيد بريدك الإلكتروني باستخدام رمز التحقق قبل تسجيل الدخول",
    en: "Please verify your email address with the verification code before logging in",
  },
  "auth.otpSent": {
    ar: "تم إرسال رمز التحقق إلى بريدك الإلكتروني",
    en: "A verification code has been sent to your email",
  },
  "auth.otpResent": {
    ar: "إذا كان الحساب يحتاج إلى تأكيد، فقد تم إرسال رمز تحقق جديد إلى بريدك الإلكتروني",
    en: "If the account requires verification, a new verification code has been sent to your email",
  },
  "auth.otpInvalid": {
    ar: "رمز التحقق غير صحيح",
    en: "The verification code is invalid",
  },
  "auth.otpExpired": {
    ar: "انتهت صلاحية رمز التحقق، يرجى طلب رمز جديد",
    en: "The verification code has expired. Please request a new code",
  },
  "auth.otpTooManyAttempts": {
    ar: "عدد المحاولات غير الصحيحة كبير جدًا، يرجى طلب رمز تحقق جديد",
    en: "Too many incorrect attempts. Please request a new verification code",
  },
  "auth.otpResendCooldown": {
    ar: "يرجى الانتظار قبل طلب رمز تحقق جديد",
    en: "Please wait before requesting another verification code",
  },
  "auth.emailVerified": {
    ar: "تم تأكيد بريدك الإلكتروني بنجاح، يمكنك تسجيل الدخول الآن",
    en: "Your email has been verified successfully. You can now log in",
  },
  "auth.emailUnavailable": {
    ar: "تعذر إرسال رمز التحقق حاليًا، يرجى المحاولة لاحقًا",
    en: "Unable to send the verification code right now. Please try again later",
  },
  "auth.tooManyRequests": {
    ar: "عدد الطلبات كبير جدًا، يرجى المحاولة لاحقًا",
    en: "Too many requests. Please try again later",
  },
  "category.exists": {
    ar: "التصنيف موجود بالفعل",
    en: "Category already exists",
  },
  "errors.validationFailed": {
    ar: "البيانات المدخلة غير صالحة",
    en: "Validation failed",
  },
  "errors.invalidId": {
    ar: "المعرّف غير صالح",
    en: "Invalid identifier",
  },
  "errors.duplicate": {
    ar: "العنصر موجود بالفعل",
    en: "Resource already exists",
  },
  "errors.payloadTooLarge": {
    ar: "حجم البيانات المرسل كبير جدًا",
    en: "Request payload is too large",
  },
  "errors.invalidJson": {
    ar: "صيغة JSON غير صالحة",
    en: "Invalid JSON payload",
  },
  "errors.fileTooLarge": {
    ar: "حجم الملف كبير جدًا (الحد الأقصى 5 ميجابايت)",
    en: "File is too large (maximum 5 MB)",
  },
  "errors.tooManyFiles": {
    ar: "عدد الملفات كبير جدًا",
    en: "Too many files",
  },
  "errors.unexpectedFile": {
    ar: "حقل ملف غير متوقع",
    en: "Unexpected file field",
  },
  "errors.listingImageType": {
    ar: "يُسمح فقط بصور JPG أو PNG",
    en: "Only JPG or PNG images are allowed",
  },
  "errors.listingImageSize": {
    ar: "يجب ألا يتجاوز حجم كل صورة 5 ميجابايت",
    en: "Each image must be 5 MB or smaller",
  },
  "errors.listingImageInvalid": {
    ar: "صورة غير صالحة. يُسمح فقط بصور JPG أو PNG حقيقية بحجم أقصى 5 ميجابايت",
    en: "Invalid image. Only genuine JPG or PNG images up to 5 MB are allowed",
  },
  "errors.tooManyImages": {
    ar: "يمكنك رفع 5 صور كحد أقصى",
    en: "You can upload at most 5 images",
  },
  "errors.invalidMultipart": {
    ar: "طلب رفع غير صالح. يرجى المحاولة مرة أخرى",
    en: "Invalid upload request. Please try again",
  },
  "errors.uploadFailed": {
    ar: "تعذر رفع الملف",
    en: "File upload failed",
  },
  "validation.pricingModelRequired": {
    ar: "يرجى اختيار خيار التسعير للإعلان",
    en: "Please select a pricing option for the advertisement",
  },
  "validation.pricingModelInvalid": {
    ar: "خيار التسعير غير صالح",
    en: "Invalid pricing option",
  },
  "validation.amanahAckRequired": {
    ar: "يرجى الإقرار بشروط الأمانة قبل اختيار العمولة عند البيع",
    en: "Please acknowledge the Amanah post-sale commission terms before selecting this option",
  },
  "closure.salePriceRequired": {
    ar: "يرجى إدخال سعر البيع الفعلي",
    en: "Please enter the actual selling price",
  },
  "closure.salePriceInvalid": {
    ar: "أدخل سعر بيع موجبًا بالريال السعودي بخانة عشرية واحدة أو خانتين كحد أقصى",
    en: "Enter a positive selling price in SAR with at most two decimal places",
  },
  "closure.salePriceMismatch": {
    ar: "سعر البيع لا يطابق سعر البيع المُعلن مسبقًا لهذا الإعلان",
    en: "The selling price does not match the already declared sale price for this listing",
  },
  "closure.saleConfirmationRequired": {
    ar: "يرجى تأكيد سعر البيع الفعلي وعمولة البيع 1% قبل المتابعة إلى الدفع",
    en: "Please confirm the actual sale price and the 1% post-sale commission before continuing to payment",
  },
  "closure.amanahRequired": {
    ar: "يجب الإقرار بشروط الأمانة قبل إغلاق هذا الإعلان كإعلان مبيع",
    en: "The Amanah post-sale terms must be acknowledged before closing this listing as sold",
  },
  "closure.notPrepaid": {
    ar: "هذا الإعلان لا يستخدم خيار الدفع المسبق",
    en: "This listing does not use the prepaid pricing option",
  },
  "closure.prepaidAlreadyActivated": {
    ar: "تم تفعيل هذا الإعلان المدفوع مسبقًا ودفعه بالفعل",
    en: "This prepaid listing is already activated and paid",
  },
  "closure.paymentStateConflict": {
    ar: "تعذر إكمال العملية بسبب تعارض في حالة الدفع. يرجى تحديث الصفحة والمحاولة مجددًا",
    en: "The payment state is no longer valid for this action. Please refresh and try again",
  },
  "pricing.modelImmutable": {
    ar: "لا يمكن تغيير خيار التسعير بعد إنشاء الإعلان",
    en: "The pricing option cannot be changed after the listing is created",
  },
  "pricing.paymentPreserved": {
    ar: "لا يمكن حذف إعلان مدفوع مسبقًا للحفاظ على سجل الدفع الموثق",
    en: "A paid prepaid listing cannot be deleted because its verified payment record must be preserved",
  },
  "pricing.prepaidPaymentRequired": {
    ar: "لا يُنشر الإعلان المدفوع مسبقًا إلا بعد التحقق من الدفع عبر ميفاتورح",
    en: "A prepaid listing is published only after MyFatoorah payment is verified by the backend",
  },
  "payment.prepaidPaymentCreated": {
    ar: "رابط دفع الإعلان المدفوع مسبقًا جاهز",
    en: "Prepaid listing payment is ready",
  },
  "Server error": { ar: "حدث خطأ في الخادم", en: "Server error" },
};

const getLanguage = (req) => {
  const requested = String(
    req.query.lang || req.headers["accept-language"] || "",
  )
    .toLowerCase()
    .split(/[,-]/)[0];
  return requested === "ar" ? "ar" : "en";
};

const translate = (req, key, fallback) => {
  const entry = messages[key];
  return entry ? entry[getLanguage(req)] : fallback;
};

const validationErrors = (req, errors) =>
  errors.array().map((error) => ({
    ...error,
    msg: translate(req, error.msg, error.msg),
  }));

module.exports = { getLanguage, translate, validationErrors };
