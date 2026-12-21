const test = require("node:test");
const assert = require("node:assert/strict");

const users = new Map([
  ["u1", { _id: "u1", name: "Candidate", email: "c@example.com", phone: "0512345678", verificationStatus: "pending" }],
]);

let requests = [];
let nextId = 1;

const userModelPath = require.resolve("../models/User");
require.cache[userModelPath] = {
  id: userModelPath,
  filename: userModelPath,
  loaded: true,
  exports: {
    async findById(id) {
      return users.get(String(id)) || null;
    },
    async findByIdAndUpdate(id, update, options) {
      const user = users.get(String(id));
      if (!user) return null;
      Object.assign(user, update.$set || {});
      return options?.new ? user : user;
    },
  },
};

const requestModelPath = require.resolve("../models/VerificationRequest");
const makeQuery = (result) => {
  const query = {
    populate() {
      return query;
    },
    sort() {
      return Promise.resolve(result);
    },
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return query;
};

require.cache[requestModelPath] = {
  id: requestModelPath,
  filename: requestModelPath,
  loaded: true,
  exports: {
    find(filter) {
      const result = requests
        .filter((item) => !filter?.status || item.status === filter.status)
        .map((item) => ({
          ...item,
          user: users.get(String(item.user)) ? { ...users.get(String(item.user)) } : item.user,
        }));
      return makeQuery(result);
    },
    findById(id) {
      return Promise.resolve(
        requests.find((item) => String(item._id) === String(id)) || null,
      );
    },
    async findOneAndUpdate(filter, update) {
      const item = requests.find(
        (candidate) =>
          String(candidate._id) === String(filter._id) &&
          candidate.status === filter.status,
      );
      if (!item) return null;
      Object.assign(item, update.$set || {});
      return { ...item };
    },
  },
};

const {
  listVerificationRequests,
  reviewVerificationRequest,
} = require("../controllers/verificationController");

const createRes = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
});

const createReq = ({ params = {}, query = {}, body = {}, user = { _id: "a1", name: "Admin", email: "a@example.com" } } = {}) => ({
  params,
  query,
  body,
  headers: { "accept-language": "en" },
  user,
});

test.beforeEach(() => {
  requests = [];
  nextId = 1;
  users.set("u1", {
    _id: "u1",
    name: "Candidate",
    email: "c@example.com",
    phone: "0512345678",
    verificationStatus: "pending",
  });
});

const seedPending = (overrides = {}) => {
  const request = {
    _id: `req${nextId++}`,
    user: "u1",
    status: "pending",
    documents: [
      {
        _id: "doc1",
        storageKey: "identities/hidden.jpg",
        originalName: "id.jpg",
        mimeType: "image/jpeg",
        size: 1234,
      },
    ],
    createdAt: new Date("2026-12-19T10:00:00Z"),
    ...overrides,
  };
  requests.push(request);
  return request;
};

test("listVerificationRequests returns requests without storage keys and supports status filter", async () => {
  seedPending();
  seedPending({ status: "verified", reviewedAt: new Date("2026-12-18T10:00:00Z") });

  const res = createRes();
  await listVerificationRequests(createReq(), res, (err) => {
    if (err) throw err;
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.length, 2);
  for (const item of res.body.data) {
    assert.equal(item.documents[0].storageKey, undefined);
    assert.equal(item.documents[0].originalName, "id.jpg");
    assert.equal(item.user.name, "Candidate");
  }

  const filteredRes = createRes();
  await listVerificationRequests(
    createReq({ query: { status: "pending" } }),
    filteredRes,
    (err) => {
      if (err) throw err;
    },
  );
  assert.equal(filteredRes.body.data.length, 1);
  assert.equal(filteredRes.body.data[0].status, "pending");
});

test("reviewVerificationRequest approves a pending request and updates the user", async () => {
  const request = seedPending();
  const res = createRes();
  await reviewVerificationRequest(
    createReq({
      params: { requestId: request._id },
      body: { decision: "approve" },
    }),
    res,
    (err) => {
      if (err) throw err;
    },
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.status, "verified");
  assert.equal(res.body.data.reviewedBy.name, "Admin");
  assert.equal(users.get("u1").verificationStatus, "verified");
  assert.equal(users.get("u1").verificationRejectionReason, "");
});

test("reviewVerificationRequest rejects with a required reason and stores it on user", async () => {
  const request = seedPending();

  const missingReasonRes = createRes();
  await reviewVerificationRequest(
    createReq({
      params: { requestId: request._id },
      body: { decision: "reject", reason: "   " },
    }),
    missingReasonRes,
    (err) => {
      if (err) throw err;
    },
  );
  assert.equal(missingReasonRes.statusCode, 400);
  assert.equal(missingReasonRes.body.errors[0].param, "reason");
  assert.equal(users.get("u1").verificationStatus, "pending");

  const res = createRes();
  await reviewVerificationRequest(
    createReq({
      params: { requestId: request._id },
      body: { decision: "reject", reason: "Document is blurry" },
    }),
    res,
    (err) => {
      if (err) throw err;
    },
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.status, "rejected");
  assert.equal(res.body.data.rejectionReason, "Document is blurry");
  assert.equal(users.get("u1").verificationStatus, "rejected");
  assert.equal(users.get("u1").verificationRejectionReason, "Document is blurry");
});

test("reviewVerificationRequest rejects invalid decisions and already-reviewed requests", async () => {
  const request = seedPending();

  const invalidRes = createRes();
  await reviewVerificationRequest(
    createReq({
      params: { requestId: request._id },
      body: { decision: "maybe" },
    }),
    invalidRes,
    (err) => {
      if (err) throw err;
    },
  );
  assert.equal(invalidRes.statusCode, 400);
  assert.equal(invalidRes.body.errors[0].param, "decision");

  const missingRes = createRes();
  await reviewVerificationRequest(
    createReq({ params: { requestId: "unknown" }, body: { decision: "approve" } }),
    missingRes,
    (err) => {
      if (err) throw err;
    },
  );
  assert.equal(missingRes.statusCode, 404);

  const approvedRes = createRes();
  await reviewVerificationRequest(
    createReq({
      params: { requestId: request._id },
      body: { decision: "approve" },
    }),
    approvedRes,
    (err) => {
      if (err) throw err;
    },
  );
  assert.equal(approvedRes.statusCode, 200);

  const secondRes = createRes();
  await reviewVerificationRequest(
    createReq({
      params: { requestId: request._id },
      body: { decision: "reject", reason: "Too late" },
    }),
    secondRes,
    (err) => {
      if (err) throw err;
    },
  );
  assert.equal(secondRes.statusCode, 409);
  assert.equal(secondRes.body.code, "VERIFICATION_ALREADY_REVIEWED");
  assert.equal(users.get("u1").verificationStatus, "verified");
});

test("reviewVerificationRequest handles a concurrent claim conflict", async () => {
  const request = seedPending();
  const originalFindById = require.cache[requestModelPath].exports.findById;
  let calls = 0;
  // Simulate two admins loading the same pending request; the second update loses.
  const exportsObj = require.cache[requestModelPath].exports;
  const originalFindOneAndUpdate = exportsObj.findOneAndUpdate;
  exportsObj.findOneAndUpdate = async () => {
    calls += 1;
    return null;
  };
  try {
    const res = createRes();
    await reviewVerificationRequest(
      createReq({
        params: { requestId: request._id },
        body: { decision: "approve" },
      }),
      res,
      (err) => {
        if (err) throw err;
      },
    );
    assert.equal(calls, 1);
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "VERIFICATION_ALREADY_REVIEWED");
    assert.equal(users.get("u1").verificationStatus, "pending");
  } finally {
    exportsObj.findOneAndUpdate = originalFindOneAndUpdate;
    exportsObj.findById = originalFindById;
  }
});
