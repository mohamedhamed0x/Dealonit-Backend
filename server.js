require("dotenv").config();
const http = require("http");
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const compression = require("compression");
const { Server } = require("socket.io");
const rateLimit = require("express-rate-limit");
const path = require("path");
const jwt = require("jsonwebtoken");

const authRoutes = require("./routes/auth");
const userRoutes = require("./routes/users");
const listingRoutes = require("./routes/listings");
const categoryRoutes = require("./routes/categories");
const messageRoutes = require("./routes/messages");
const adminRoutes = require("./routes/admin");
const notificationRoutes = require("./routes/notifications");
const paymentRoutes = require("./routes/payments");
const { errorHandler } = require("./middleware/error");

const app = express();
const server = http.createServer(app);
// Socket.io
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

app.set("io", io);

// ...existing code...
// Middlewares
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cors());
app.use(
  helmet({
    crossOriginResourcePolicy: false,
  }),
);
app.use(compression());
app.use(morgan("dev"));

// Rate limiter
const limiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
  max: parseInt(process.env.RATE_LIMIT_MAX) || 100,
  // Provider webhooks must not be throttled by browser API limits.
  skip: (req) =>
    req.method === "POST" &&
    String(req.originalUrl || req.url || "").startsWith(
      "/api/payments/myfatoorah/webhook",
    ),
});
app.use(limiter);
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// Routes
app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/listings", listingRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/messages", messageRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/payments", paymentRoutes);

// Error handler
app.use(errorHandler);

// Socket io handlers
io.on("connection", (socket) => {
  console.log("Client connected", socket.id);

  socket.on("join", (room) => {
    socket.join(room);
  });

  socket.on("joinAdmin", async (token) => {
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const User = require("./models/User");
      const user = await User.findById(decoded.id).select("role");
      if (user && user.role === "admin") socket.join("admins");
    } catch (err) {
      console.error("Admin socket authentication failed");
    }
  });

  socket.on("sendMessage", async (data) => {
    // data: { senderId, receiverId, message }
    const Message = require("./models/Message");
    try {
      const msg = await Message.create({
        senderId: data.senderId,
        receiverId: data.receiverId,
        message: data.message,
      });
      io.to(data.receiverId).emit("newMessage", msg);
    } catch (err) {
      console.error(err);
    }
  });

  socket.on("disconnect", () => {
    console.log("Client disconnected", socket.id);
  });
});

console.log(__dirname);
console.log(path.join(__dirname, "uploads"));
// DB connection
mongoose
  .connect(process.env.MONGO_URI, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  })
  .then(() => console.log("MongoDB connected"))
  .catch((err) => console.error("MongoDB connection error", err));

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
