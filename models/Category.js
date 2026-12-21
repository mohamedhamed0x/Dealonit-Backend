const mongoose = require("mongoose");
const slugify = require("slugify");

const CategorySchema = new mongoose.Schema({
  name: {
    type: String,
    unique: true,
    trim: true,
  },
  nameAr: {
    type: String,
    trim: true,
  },
  nameEn: {
    type: String,
    trim: true,
  },
  slug: {
    type: String,
    unique: true,
  },
  icon: {
    type: String,
    required: true,
  },
  isActive: {
    type: Boolean,
    default: true,
  },
});

CategorySchema.pre("save", function (next) {
  if (this.isModified("nameAr") || this.isModified("nameEn")) {
    this.name = this.nameEn || this.nameAr;
  }

  if (
    this.isModified("name") ||
    this.isModified("nameAr") ||
    this.isModified("nameEn")
  ) {
    this.slug = slugify(this.nameEn || this.nameAr || this.name, {
      lower: true,
    });
  }
  next();
});

module.exports = mongoose.model("Category", CategorySchema);
