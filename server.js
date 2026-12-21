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
const fs = require("fs");
const jwt = require("jsonwebtoken");

// Routes
const authRoutes = require("./routes/auth");
const userRoutes = require("./routes/users");
const listingRoutes = require("./routes/listings");
const categoryRoutes = require("./routes/categories");
const messageRoutes = require("./routes/messages");
const adminRoutes = require("./routes/admin");
const notificationRoutes = require("./routes/notifications");
const paymentRoutes = require("./routes/payments");

// Middleware
const { errorHandler } = require("./middleware/error");

// Configuration
const PORT = Number(process.env.PORT) || 5000;
const HOST = "0.0.0.0";

const MONGO_URI = process.env.MONGO_URI;
const JWT_SECRET = process.env.JWT_SECRET;

const app = express();
const server = http.createServer(app);

// Socket.IO
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

app.set("io", io);

// Ensure uploads directory exists
const uploadsDirectory = path.join(__dirname, "uploads");

if (!fs.existsSync(uploadsDirectory)) {
  fs.mkdirSync(uploadsDirectory, { recursive: true });
}

// Trust proxy for reverse proxy deployments
app.set("trust proxy", 1);

// Middlewares
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

app.use(cors());

app.use(
  helmet({
    crossOriginResourcePolicy: false,
  })
);

app.use(compression());
app.use(morgan("combined"));

// Health checks
app.get("/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "DealOnIt API is running",
    timestamp: new Date().toISOString(),
  });
});

app.get("/ready", (req, res) => {
  const databaseReady = mongoose.connection.readyState === 1;

  if (!databaseReady) {
    return res.status(503).json({
      success: false,
      message: "Database is not ready",
      database: "disconnected",
    });
  }

  return res.status(200).json({
    success: true,
    message: "DealOnIt API is ready",
    database: "connected",
  });
});

// Rate limiter
const limiter = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_MAX) || 100,
  standardHeaders: true,
  legacyHeaders: false,

  // Do not rate-limit MyFatoorah webhooks
  skip: (req) =>
    req.method === "POST" &&
    String(req.originalUrl || req.url || "").startsWith(
      "/api/payments/myfatoorah/webhook"
    ),
});

app.use(limiter);

// Static uploads
app.use("/uploads", express.static(uploadsDirectory));

// API Routes
app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/listings", listingRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/messages", messageRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/payments", paymentRoutes);

// Error handler (must be after routes)
app.use(errorHandler);

// Socket.IO handlers
io.on("connection", (socket) => {
  console.log("Socket connected:", socket.id);

  socket.on("join", (room) => {
    if (room) {
      socket.join(room);
    }
  });

  socket.on("joinAdmin", async (token) => {
    try {
      if (!token || !JWT_SECRET) {
        return;
      }

      const decoded = jwt.verify(token, JWT_SECRET);

      const User = require("./models/User");

      const user = await User.findById(decoded.id).select("role");

      if (user && user.role === "admin") {
        socket.join("admins");
      }
    } catch (err) {
      console.error("Admin socket authentication failed");
    }
  });

  socket.on("sendMessage", async (data) => {
    try {
      if (!data || !data.senderId || !data.receiverId || !data.message) {
        return;
      }

      const Message = require("./models/Message");

      const msg = await Message.create({
        senderId: data.senderId,
        receiverId: data.receiverId,
        message: data.message,
      });

      io.to(data.receiverId).emit("newMessage", msg);
    } catch (err) {
      console.error("Socket message error:", err.message);
    }
  });

  socket.on("disconnect", () => {
    console.log("Socket disconnected:", socket.id);
  });
});

// MongoDB connection and server startup
async function startServer() {
  try {
    if (!MONGO_URI) {
      throw new Error("MONGO_URI environment variable is missing");
    }

    if (!JWT_SECRET) {
      throw new Error("JWT_SECRET environment variable is missing");
    }

    console.log("Connecting to MongoDB...");

    await mongoose.connect(MONGO_URI, {
      serverSelectionTimeoutMS: 15000,
    });

    console.log("MongoDB connected successfully");

    server.listen(PORT, HOST, () => {
      console.log(`DealOnIt API running on ${HOST}:${PORT}`);
      console.log(`Health endpoint: /health`);
      console.log(`Readiness endpoint: /ready`);
    });
  } catch (error) {
    console.error("Server startup failed:", error.message);

    await mongoose.disconnect().catch(() => {});

    process.exit(1);
  }
}

// MongoDB connection events
mongoose.connection.on("disconnected", () => {
  console.error("MongoDB disconnected");
});

mongoose.connection.on("error", (error) => {
  console.error("MongoDB error:", error.message);
});

// Graceful shutdown
async function shutdown(signal) {
  console.log(`${signal} received. Shutting down gracefully...`);

  server.close(async () => {
    try {
      await mongoose.disconnect();
      console.log("MongoDB disconnected");
      process.exit(0);
    } catch (error) {
      console.error("Shutdown error:", error.message);
      process.exit(1);
    }
  });

  setTimeout(() => {
    console.error("Graceful shutdown timeout");
    process.exit(1);
  }, 10000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// Start application
startServer();
