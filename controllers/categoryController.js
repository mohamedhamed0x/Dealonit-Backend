const { validationResult } = require("express-validator");
const Category = require("../models/Category");
const { validationErrors, translate } = require("../utils/i18n");

exports.createCategory = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty())
    return res
      .status(400)
      .json({ success: false, errors: validationErrors(req, errors) });
  try {
    const { name, nameAr, nameEn, icon } = req.body;
    const arabicName = (nameAr || name || "").trim();
    const englishName = (nameEn || name || "").trim();
    const exists = await Category.findOne({
      $or: [
        { nameAr: arabicName },
        { nameEn: englishName },
        { name: englishName },
      ],
    });
    if (exists)
      return res
        .status(400)
        .json({
          success: false,
          message: translate(req, "category.exists", "Category already exists"),
        });
    const category = await Category.create({
      name: englishName || arabicName,
      nameAr: arabicName,
      nameEn: englishName,
      icon,
    });
    res.status(201).json({ success: true, data: category });
  } catch (err) {
    next(err);
  }
};

exports.getCategories = async (req, res, next) => {
  try {
    const categories = await Category.find({ isActive: true });
    res.json({ success: true, data: categories });
  } catch (err) {
    next(err);
  }
};

exports.updateCategory = async (req, res, next) => {
  try {
    const { name, nameAr, nameEn, icon } = req.body;

    const category = await Category.findById(req.params.id);

    if (!category) {
      return res.status(404).json({
        success: false,
        message: "Category not found",
      });
    }

    if (nameAr || nameEn || name) {
      category.nameAr = (
        nameAr ||
        name ||
        category.nameAr ||
        category.name
      ).trim();
      category.nameEn = (
        nameEn ||
        name ||
        category.nameEn ||
        category.name
      ).trim();
    }
    if (icon) category.icon = icon;

    await category.save();

    res.json({
      success: true,
      data: category,
    });
  } catch (err) {
    next(err);
  }
};

exports.deleteCategory = async (req, res, next) => {
  try {
    const category = await Category.findById(req.params.id);

    if (!category) {
      return res.status(404).json({
        success: false,
        message: "Category not found",
      });
    }

    category.isActive = false;

    await category.save();

    res.json({
      success: true,
      message: "Category deleted successfully.",
    });
  } catch (err) {
    next(err);
  }
};
