const Notification = require("../models/Notification");

exports.getNotifications = async (req, res, next) => {
  try {
    const notifications = await Notification.find()
      .populate("listing", "title")
      .populate("user", "name email")
      .sort({ createdAt: -1 })
      .limit(50);
    const unread = await Notification.countDocuments({ read: false });
    res.json({ success: true, data: notifications, unread });
  } catch (err) {
    next(err);
  }
};

exports.markNotificationRead = async (req, res, next) => {
  try {
    const notification = await Notification.findByIdAndUpdate(
      req.params.id,
      { read: true },
      { new: true },
    );
    if (!notification) {
      return res
        .status(404)
        .json({ success: false, message: "Notification not found" });
    }
    res.json({ success: true, data: notification });
  } catch (err) {
    next(err);
  }
};

exports.markAllNotificationsRead = async (req, res, next) => {
  try {
    await Notification.updateMany({ read: false }, { read: true });
    res.json({ success: true, message: "Notifications marked as read" });
  } catch (err) {
    next(err);
  }
};
