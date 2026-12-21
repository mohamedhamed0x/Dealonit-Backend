const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const jwt = require("jsonwebtoken");

const SECRET = "commission-routes-test-secret";
process.env.JWT_SECRET = SECRET;

const fakeUsers = {
  u1: { _id: "u1", name: "Regular", role: "user" },
  u2: { _id: "u2", name: "Admin", role: "ADMIN" },
};

const userModelPath = require.resolve("../models/User");
require.cache[userModelPath] = {
  id: userModelPath,
  filename: userModelPath,
  loaded: true,
  exports: {
    findById(id) {
      return {
        select() {
          return Promise.resolve(fakeUsers[String(id)] || null);
        },
      };
    },
  },
};

let settings = [];
let idCounter = 0;

const sortByVersion = (list, spec) => {
  const direction = spec && spec.version === 1 ? 1 : -1;
  return [...list].sort((a, b) => (a.version - b.version) * direction);
};

const commissionModelPath = require.resolve("../models/CommissionSetting");
require.cache[commissionModelPath] = {
  id: commissionModelPath,
  filename: commissionModelPath,
  loaded: true,
  exports: {
    findOne(filter = {}) {
      const matches = () =>
        settings.filter((item) =>
          Object.entries(filter).every(([key, value]) => item[key] === value),
        );
      return {
        sort(spec) {
          return Promise.resolve(sortByVersion(matches(), spec)[0] || null);
        },
        then(resolve, reject) {
          return Promise.resolve(matches()[0] || null).then(resolve, reject);
        },
      };
    },
    find() {
      return {
        sort(spec) {
          return Promise.resolve(sortByVersion(settings, spec));
        },
        then(resolve, reject) {
          return Promise.resolve([...settings]).then(resolve, reject);
        },
      };
    },
    async updateMany(filter, update) {
      let modified = 0;
      for (const item of settings) {
        if (
          Object.entries(filter).every(([key, value]) => item[key] === value)
        ) {
          Object.assign(item, update.$set || {});
          modified += 1;
        }
      }
      return { modifiedCount: modified };
    },
    async create(payload) {
      idCounter += 1;
      const now = new Date();
      const doc = {
        _id: `cs${idCounter}`,
        ...payload,
        deactivatedAt: payload.deactivatedAt ?? null,
        createdAt: now,
        updatedAt: now,
      };
      settings.push(doc);
      return doc;
    },
  },
};

const express = require("express");
const adminRoutes = require("../routes/admin");

let server;
let baseUrl;

const requestJson = (method, path, { token, body, lang } = {}) =>
  new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = {
      "Content-Type": "application/json",
      "Accept-Language": lang || "en",
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (payload !== null) headers["Content-Length"] = Buffer.byteLength(payload);
    const req = http.request(
      `${baseUrl}${path}`,
      { method, headers },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch {
            parsed = raw;
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      },
    );
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });

const adminToken = jwt.sign({ id: "u2" }, SECRET);
const userToken = jwt.sign({ id: "u1" }, SECRET);

test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/admin", adminRoutes);
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    return res.status(500).json({ success: false, error: err.message });
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}/api/admin`;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

test.beforeEach(() => {
  settings = [];
  idCounter = 0;
});

test("commission endpoints require authentication and admin role", async () => {
  const endpoints = [
    ["GET", "/commission"],
    ["GET", "/commission/history"],
    ["PUT", "/commission"],
  ];
  for (const [method, path] of endpoints) {
    const anonymous = await requestJson(method, path, {
      body: method === "PUT" ? { amountMinor: 5000 } : undefined,
    });
    assert.equal(anonymous.status, 401, `${method} ${path} anonymous`);

    const nonAdmin = await requestJson(method, path, {
      token: userToken,
      body: method === "PUT" ? { amountMinor: 5000 } : undefined,
    });
    assert.equal(nonAdmin.status, 403, `${method} ${path} non-admin`);
  }
  assert.equal(settings.length, 0);
});

test("admin reads unconfigured commission as null with empty history and no fallback", async () => {
  const current = await requestJson("GET", "/commission", { token: adminToken });
  assert.equal(current.status, 200);
  assert.equal(current.body.success, true);
  assert.equal(current.body.data, null);

  const history = await requestJson("GET", "/commission/history", {
    token: adminToken,
  });
  assert.equal(history.status, 200);
  assert.equal(history.body.success, true);
  assert.deepEqual(history.body.data, []);
});

test("admin commission update validates positive integer minor-unit amount", async () => {
  const missing = await requestJson("PUT", "/commission", {
    token: adminToken,
    body: {},
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.success, false);
  assert.equal(missing.body.errors[0].param, "amountMinor");
  assert.equal(missing.body.errors[0].msg, "Commission amount is required");

  const blank = await requestJson("PUT", "/commission", {
    token: adminToken,
    body: { amountMinor: "   " },
  });
  assert.equal(blank.status, 400);
  assert.equal(blank.body.errors[0].msg, "Commission amount is required");

  for (const bad of [0, -500, 10.5, "10.5", "abc", true]) {
    const res = await requestJson("PUT", "/commission", {
      token: adminToken,
      body: { amountMinor: bad },
    });
    assert.equal(res.status, 400, `amount ${JSON.stringify(bad)}`);
    assert.equal(res.body.errors[0].param, "amountMinor");
    assert.equal(
      res.body.errors[0].msg,
      "Commission amount must be a positive integer amount in halalas",
    );
  }
  assert.equal(settings.length, 0);
});

test("admin commission update returns localized Arabic validation messages", async () => {
  const res = await requestJson("PUT", "/commission", {
    token: adminToken,
    lang: "ar",
    body: { amountMinor: 0 },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.errors[0].param, "amountMinor");
  assert.match(res.body.errors[0].msg, /[\u0600-\u06FF]/);
  assert.notEqual(res.body.errors[0].msg, "Commission amount must be a positive integer amount in halalas");
});

test("first commission setting creates version 1 in SAR with audit fields", async () => {
  const res = await requestJson("PUT", "/commission", {
    token: adminToken,
    body: { amountMinor: 5000 },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.amountMinor, 5000);
  assert.equal(res.body.data.amountSar, "50.00");
  assert.equal(res.body.data.currency, "SAR");
  assert.equal(res.body.data.version, 1);
  assert.equal(res.body.data.isActive, true);
  assert.equal(res.body.data.createdBy, "u2");
  assert.ok(res.body.data.createdAt);
  assert.equal(res.body.data.deactivatedAt, null);
  assert.equal(settings.length, 1);

  const current = await requestJson("GET", "/commission", { token: adminToken });
  assert.equal(current.body.data.id, res.body.data.id);
  assert.equal(current.body.data.amountMinor, 5000);
});

test("updating commission creates a new version, deactivates prior, and preserves history", async () => {
  const first = await requestJson("PUT", "/commission", {
    token: adminToken,
    body: { amountMinor: 5000 },
  });
  assert.equal(first.body.data.version, 1);

  const second = await requestJson("PUT", "/commission", {
    token: adminToken,
    body: { amountMinor: 7500 },
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.data.version, 2);
  assert.equal(second.body.data.amountMinor, 7500);
  assert.equal(second.body.data.amountSar, "75.00");
  assert.equal(second.body.data.isActive, true);
  assert.notEqual(second.body.data.id, first.body.data.id);

  assert.equal(settings.length, 2);
  const previous = settings.find((item) => item._id === first.body.data.id);
  assert.equal(previous.amountMinor, 5000);
  assert.equal(previous.isActive, false);
  assert.ok(previous.deactivatedAt instanceof Date);

  const current = await requestJson("GET", "/commission", { token: adminToken });
  assert.equal(current.body.data.version, 2);
  assert.equal(current.body.data.amountMinor, 7500);

  const history = await requestJson("GET", "/commission/history", {
    token: adminToken,
  });
  assert.equal(history.status, 200);
  assert.equal(history.body.data.length, 2);
  assert.deepEqual(
    history.body.data.map((item) => [item.version, item.amountMinor, item.isActive]),
    [
      [2, 7500, true],
      [1, 5000, false],
    ],
  );
  assert.ok(history.body.data[1].deactivatedAt);

  const third = await requestJson("PUT", "/commission", {
    token: adminToken,
    body: { amountMinor: "12345" },
  });
  assert.equal(third.body.data.version, 3);
  assert.equal(third.body.data.amountMinor, 12345);
  assert.equal(third.body.data.amountSar, "123.45");
  assert.equal(settings.filter((item) => item.isActive).length, 1);
  assert.equal(settings.filter((item) => item.isActive)[0].version, 3);
});

test("only one active setting exists after repeated updates and history stays append-only", async () => {
  for (const amount of [100, 200, 300]) {
    const res = await requestJson("PUT", "/commission", {
      token: adminToken,
      body: { amountMinor: amount },
    });
    assert.equal(res.status, 200);
  }
  assert.equal(settings.length, 3);
  assert.deepEqual(
    settings.map((item) => item.version),
    [1, 2, 3],
  );
  assert.deepEqual(
    settings.map((item) => item.amountMinor),
    [100, 200, 300],
  );
  assert.deepEqual(
    settings.map((item) => item.isActive),
    [false, false, true],
  );
  assert.equal(settings[2].amountMinor, 300);
  const history = await requestJson("GET", "/commission/history", {
    token: adminToken,
  });
  assert.deepEqual(
    history.body.data.map((item) => item.version),
    [3, 2, 1],
  );
});
