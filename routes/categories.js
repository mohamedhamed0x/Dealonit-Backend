const express = require("express");
const { body } = require("express-validator");
const {
  createCategory,
  getCategories,
  updateCategory,
  deleteCategory,
} = require("../controllers/categoryController");
const { protect, authorize } = require("../middleware/auth");

const router = express.Router();

router.post(
  "/",
  protect,
  authorize("admin"),
  [
    body().custom(({ name, nameAr, nameEn }) => {
      if (!(name || (nameAr && nameEn))) {
        throw new Error("validation.categoryNames");
      }
      return true;
    }),
  ],
  createCategory,
);
router.get("/", getCategories);
router.put("/:id", protect, authorize("admin"), updateCategory);
router.delete("/:id", protect, authorize("admin"), deleteCategory);
module.exports = router;
