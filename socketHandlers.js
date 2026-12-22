const jwt = require("jsonwebtoken");

const ADMIN_ROOM = "admins";

const isAdminRole = (role) =>
  String(role || "").trim().toLowerCase() === "admin";

const normalizeRoomName = (room) => {
  if (!room) return "";
  return String(room).trim();
};

/**
 * Registers Socket.IO handlers.
 *
 * The "admins" room is reserved for authenticated administrators and can only
 * be joined through joinAdmin after verifying the JWT and reloading the user
 * role from the database. The generic join event must never grant access to it.
 */
const registerSocketHandlers = (io, options = {}) => {
  const jwtLib = options.jwt || jwt;
  const getJwtSecret =
    options.getJwtSecret || (() => process.env.JWT_SECRET);
  const getUserModel =
    options.getUserModel || (() => require("./models/User"));
  const getMessageModel =
    options.getMessageModel || (() => require("./models/Message"));
  const logger = options.logger || console;

  io.on("connection", (socket) => {
    logger.log("Socket connected:", socket.id);

    socket.on("join", (room) => {
      const roomName = normalizeRoomName(room);
      if (!roomName || roomName === ADMIN_ROOM) {
        return;
      }
      socket.join(roomName);
    });

    socket.on("joinAdmin", async (token) => {
      try {
        if (!token || !getJwtSecret()) {
          return;
        }

        const decoded = jwtLib.verify(token, getJwtSecret());
        const User = getUserModel();
        const user = await User.findById(decoded.id).select("role");

        if (user && isAdminRole(user.role)) {
          socket.join(ADMIN_ROOM);
        }
      } catch (err) {
        logger.error("Admin socket authentication failed");
      }
    });

    socket.on("sendMessage", async (data) => {
      try {
        if (!data || !data.senderId || !data.receiverId || !data.message) {
          return;
        }

        const Message = getMessageModel();
        const msg = await Message.create({
          senderId: data.senderId,
          receiverId: data.receiverId,
          message: data.message,
        });
        if (typeof msg.populate === "function") {
          await msg.populate([
            { path: "senderId", select: "name" },
            { path: "receiverId", select: "name" },
          ]);
        }

        io.to(data.receiverId).emit("newMessage", msg);
      } catch (err) {
        logger.error("Socket message error:", err.message);
      }
    });

    socket.on("disconnect", () => {
      logger.log("Socket disconnected:", socket.id);
    });
  });
};

module.exports = {
  ADMIN_ROOM,
  isAdminRole,
  normalizeRoomName,
  registerSocketHandlers,
};
