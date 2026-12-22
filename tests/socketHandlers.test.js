const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ADMIN_ROOM,
  isAdminRole,
  registerSocketHandlers,
} = require("../socketHandlers");

const createHarness = ({
  user = null,
  verifyImpl = () => {
    throw new Error("invalid token");
  },
} = {}) => {
  let connectionHandler = null;
  const emitted = [];
  const rooms = [];
  const io = {
    on(event, handler) {
      if (event === "connection") connectionHandler = handler;
    },
    to(room) {
      return {
        emit(event, payload) {
          emitted.push({ room, event, payload });
        },
      };
    },
  };
  const socket = {
    id: "socket-1",
    handlers: {},
    rooms,
    on(event, handler) {
      this.handlers[event] = handler;
    },
    join(room) {
      rooms.push(room);
    },
  };
  const logs = [];
  const errors = [];
  const UserModel = {
    findById() {
      return {
        async select() {
          return user;
        },
      };
    },
  };

  registerSocketHandlers(io, {
    jwt: { verify: verifyImpl },
    getJwtSecret: () => "test-secret",
    getUserModel: () => UserModel,
    getMessageModel: () => ({
      async create(payload) {
        return { _id: "message-1", ...payload };
      },
    }),
    logger: {
      log: (message) => logs.push(String(message)),
      error: (message) => errors.push(String(message)),
    },
  });

  connectionHandler(socket);
  return { socket, emitted, logs, errors };
};

test("generic join cannot add a socket to the reserved admins room", () => {
  const { socket } = createHarness();

  socket.handlers.join("admins");
  socket.handlers.join(" admins ");
  socket.handlers.join("buyer-room");

  assert.deepEqual(socket.rooms, ["buyer-room"]);
  assert.equal(socket.rooms.includes(ADMIN_ROOM), false);
});

test("joinAdmin only grants the admins room after JWT and role verification", async () => {
  const nonAdmin = createHarness({
    user: { role: "user" },
    verifyImpl: () => ({ id: "u-user" }),
  });
  await nonAdmin.socket.handlers.joinAdmin("token");
  assert.deepEqual(nonAdmin.socket.rooms, []);

  const admin = createHarness({
    user: { role: " ADMIN " },
    verifyImpl: () => ({ id: "u-admin" }),
  });
  await admin.socket.handlers.joinAdmin("token");
  assert.deepEqual(admin.socket.rooms, [ADMIN_ROOM]);

  const invalid = createHarness();
  await invalid.socket.handlers.joinAdmin("invalid");
  assert.deepEqual(invalid.socket.rooms, []);
  assert.equal(invalid.errors.length, 1);
  assert.match(invalid.errors[0], /Admin socket authentication failed/);
});

test("admin role normalization is case-insensitive and whitespace tolerant", () => {
  assert.equal(isAdminRole("admin"), true);
  assert.equal(isAdminRole(" ADMIN "), true);
  assert.equal(isAdminRole("administrator"), false);
  assert.equal(isAdminRole("user"), false);
  assert.equal(isAdminRole(null), false);
});
