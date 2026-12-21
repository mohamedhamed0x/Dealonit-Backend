const express = require("express");
const { body } = require("express-validator");
const {
  sendMessage,
  getChatHistory,
  getInbox, // 1. استدعاء دالة getInbox هنا
} = require("../controllers/messageController");
const { protect } = require("../middleware/auth");

const router = express.Router();

// 2. مسار جلب كل المحادثات (Inbox)
// مهم جداً يكون قبل مسار (/:userId)
router.get("/inbox", protect, getInbox);

// مسار إرسال رسالة
router.post(
  "/",
  protect,
  [body("receiverId").notEmpty(), body("message").notEmpty()],
  sendMessage,
);

// مسار جلب شات محدد بين شخصين
router.get("/:userId", protect, getChatHistory);

module.exports = router;
