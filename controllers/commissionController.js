const { validationResult } = require("express-validator");
const CommissionSetting = require("../models/CommissionSetting");
const { validationErrors, translate } = require("../utils/i18n");
const {
  COMMISSION_CURRENCY,
  parseAmountMinor,
  serializeCommissionSetting,
} = require("../utils/commission");

exports.getCommission = async (req, res, next) => {
  try {
    const setting = await CommissionSetting.findOne({
      isActive: true,
    }).sort({ version: -1 });
    res.json({
      success: true,
      data: setting ? serializeCommissionSetting(setting) : null,
    });
  } catch (err) {
    next(err);
  }
};

exports.getCommissionHistory = async (req, res, next) => {
  try {
    const settings = await CommissionSetting.find().sort({ version: -1 });
    res.json({
      success: true,
      data: settings.map(serializeCommissionSetting),
    });
  } catch (err) {
    next(err);
  }
};

exports.updateCommission = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res
      .status(400)
      .json({ success: false, errors: validationErrors(req, errors) });
  }

  const raw = req.body?.amountMinor;
  const isEmpty =
    raw === undefined ||
    raw === null ||
    (typeof raw === "string" && raw.trim() === "");
  if (isEmpty) {
    return res.status(400).json({
      success: false,
      errors: [
        {
          param: "amountMinor",
          msg: translate(req, "commission.amountRequired"),
        },
      ],
    });
  }
  const amountMinor = parseAmountMinor(raw);
  if (amountMinor === null) {
    return res.status(400).json({
      success: false,
      errors: [
        {
          param: "amountMinor",
          msg: translate(req, "commission.amountPositive"),
        },
      ],
    });
  }

  try {
    const latest = await CommissionSetting.findOne().sort({ version: -1 });
    const nextVersion =
      latest && Number.isInteger(latest.version) ? latest.version + 1 : 1;

    await CommissionSetting.updateMany(
      { isActive: true },
      { $set: { isActive: false, deactivatedAt: new Date() } },
    );

    const created = await CommissionSetting.create({
      amountMinor,
      currency: COMMISSION_CURRENCY,
      version: nextVersion,
      isActive: true,
      createdBy: req.user?._id,
    });

    return res.status(200).json({
      success: true,
      data: serializeCommissionSetting(created),
    });
  } catch (err) {
    return next(err);
  }
};
