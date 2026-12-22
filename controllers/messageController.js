const Message = require("../models/Message");

exports.sendMessage = async (req, res, next) => {
  try {
    const { receiverId, message } = req.body;
    const msg = await Message.create({
      senderId: req.user._id,
      receiverId,
      message,
    });
    if (typeof msg.populate === "function") {
      await msg.populate([
        { path: "senderId", select: "name" },
        { path: "receiverId", select: "name" },
      ]);
    }
    res.status(201).json({ success: true, data: msg });
  } catch (err) {
    next(err);
  }
};

exports.getChatHistory = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const messages = await Message.find({
      $or: [
        { senderId: req.user._id, receiverId: userId },
        { senderId: userId, receiverId: req.user._id },
      ],
    })
      .populate("senderId", "name")
      .populate("receiverId", "name")
      .sort({ createdAt: 1 });
    res.json({ success: true, data: messages });
  } catch (err) {
    next(err);
  }
};

exports.getInbox = async (req, res, next) => {
  try {
    const messages = await Message.find({
      $or: [{ senderId: req.user._id }, { receiverId: req.user._id }],
    })
      .populate("senderId", "name")
      .populate("receiverId", "name")
      .sort({ createdAt: -1 });

    res.json({
      success: true,
      data: messages,
    });
  } catch (err) {
    next(err);
  }
};