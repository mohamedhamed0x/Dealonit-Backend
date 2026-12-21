const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

const fakeUsers = new Map();
let verificationRequests = [];
let idCounter = 1;
const userModelPath = require.resolve("../models/User");
const verificationModelPath = require.resolve("../models/VerificationRequest");

const clone = (value) => JSON.parse(JSON.stringify(value));

const makeUser = (overrides = {}) => {
  const user = {
    _id: "507f1f77bcf86cd799439021",
    name: "Test User",
    email: "user@example.com",
    verificationStatus: undefined,
    verificationRejectionReason: "",
    verificationSubmittedAt: null,
    verificationReviewedAt: null,
    ...overrides,
    async save() {
      fakeUsers.set(String(this._id), this);
      return this;
    },
  };
  fakeUsers.set(String(user._id), user);
  return user;
};

const createQuery = (result) => {
  const promise = Promise.resolve(result);
  promise.sort = () => Promise.resolve(result);
  return promise;
};

const fakeUserModel = {
  async findById(id) {
    return fakeUsers.get(String(id)) || null;
  },
};

const fakeVerificationModel = {
  async findById(id) {
    return verificationRequests.find((req) => String(req._id) === String(id)) || null;
  },
  findOne(query) {
    let matches = verificationRequests.filter(
      (req) => String(req.user) === String(query.user),
    );
    if (query.status) {
      matches = matches.filter((req) => req.status === query.status);
    }
    const result = matches.length > 0 ? matches[matches.length - 1] : null;
    return createQuery(result);
  },
  async create(data) {
    if (
      data.status === "pending" &&
      verificationRequests.some(
        (req) => String(req.user) === String(data.user) && req.status === "pending",
      )
    ) {
      const error = new Error("duplicate pending request");
      error.code = 11000;
      throw error;
    }
    const request = {
      _id: `req-${idCounter++}`,
      createdAt: new Date("2026-12-19T10:00:00.000Z"),
      reviewedAt: null,
      rejectionReason: "",
      ...data,
      documents: (data.documents || []).map((doc) => ({
        _id: `doc-${idCounter++}`,
        ...doc,
      })),
    };
    verificationRequests.push(request);
    return request;
  },
  async deleteOne(query) {
    const before = verificationRequests.length;
    verificationRequests = verificationRequests.filter(
      (req) => String(req._id) !== String(query._id),
    );
    return { deletedCount: before - verificationRequests.length };
  },
};

require.cache[userModelPath] = {
  id: userModelPath,
  filename: userModelPath,
  loaded: true,
  exports: fakeUserModel,
};
require.cache[verificationModelPath] = {
  id: verificationModelPath,
  filename: verificationModelPath,
  loaded: true,
  exports: fakeVerificationModel,
};

const {
  getVerificationStatus,
  submitVerification,
  getVerificationDocument,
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

const createReq = (userId, overrides = {}) => ({
  user: { _id: userId },
  query: { lang: "en" },
  headers: {},
  files: [],
  ...overrides,
});

const jpegFile = (name = "id.jpg") => ({
  originalname: name,
  mimetype: "image/jpeg",
  size: 4,
  buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
});

let tempDir;

test.before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "deal-onit-verification-"));
  process.env.IDENTITY_PRIVATE_DIR = tempDir;
});

test.after(async () => {
  delete process.env.IDENTITY_PRIVATE_DIR;
  await fs.rm(tempDir, { recursive: true, force: true });
});

test.beforeEach(() => {
  fakeUsers.clear();
  verificationRequests = [];
  idCounter = 1;
});

test("new users are reported as unverified and can submit", async () => {
  const user = makeUser();
  const res = createRes();
  await getVerificationStatus(createReq(user._id), res, (err) => {
    if (err) throw err;
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.data.status, "unverified");
  assert.equal(res.body.data.canSubmit, true);
  assert.equal(res.body.data.latestRequest, null);
});

test("submitting a valid request stores documents privately, sets pending, and hides storage keys", async () => {
  const user = makeUser();
  const req = createReq(user._id, { files: [jpegFile()] });
  const res = createRes();

  await submitVerification(req, res, (err) => {
    if (err) throw err;
  });

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.success, true);
  assert.match(res.body.message, /within 24 hours/i);
  assert.equal(res.body.data.status, "pending");
  assert.equal(res.body.data.canSubmit, false);
  assert.equal(user.verificationStatus, "pending");
  assert.equal(verificationRequests.length, 1);
  assert.equal(res.body.data.latestRequest.documents.length, 1);
  assert.equal(
    JSON.stringify(res.body).includes("storageKey"),
    false,
  );
  assert.equal(
    JSON.stringify(res.body).includes("private-uploads"),
    false,
  );

  const stored = verificationRequests[0].documents[0];
  assert.match(stored.storageKey, /^identities\/[a-f0-9]{32}\.jpg$/);
  const filePath = path.join(tempDir, stored.storageKey);
  const contents = await fs.readFile(filePath);
  assert.deepEqual(contents, jpegFile().buffer);
  const entries = await fs.readdir(path.join(tempDir, "identities"));
  assert.equal(entries.includes(path.basename(stored.storageKey)), true);
});

test("pending users cannot submit a duplicate request", async () => {
  const user = makeUser({ verificationStatus: "pending" });
  verificationRequests.push({
    _id: "existing-pending",
    user: user._id,
    status: "pending",
    documents: [{ _id: "d1", storageKey: "identities/existing.jpg" }],
    createdAt: new Date(),
    rejectionReason: "",
  });
  const req = createReq(user._id, { files: [jpegFile()] });
  const res = createRes();

  await submitVerification(req, res, (err) => {
    if (err) throw err;
  });

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "VERIFICATION_ALREADY_PENDING");
  assert.equal(verificationRequests.length, 1);
});

test("verified users cannot submit another request", async () => {
  const user = makeUser({ verificationStatus: "verified" });
  const res = createRes();

  await submitVerification(
    createReq(user._id, { files: [jpegFile()] }),
    res,
    (err) => {
      if (err) throw err;
    },
  );

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "VERIFICATION_ALREADY_VERIFIED");
  assert.equal(verificationRequests.length, 0);
});

test("rejected users see the rejection reason and may resubmit", async () => {
  const user = makeUser({
    verificationStatus: "rejected",
    verificationRejectionReason: "Document photo is blurry",
  });
  const previous = {
    _id: "old-rejected",
    user: user._id,
    status: "rejected",
    documents: [{ _id: "d0", storageKey: "identities/old.jpg" }],
    createdAt: new Date("2026-12-18T10:00:00.000Z"),
    reviewedAt: new Date("2026-12-18T12:00:00.000Z"),
    rejectionReason: "Document photo is blurry",
  };
  verificationRequests.push(previous);

  const statusRes = createRes();
  await getVerificationStatus(createReq(user._id), statusRes, (err) => {
    if (err) throw err;
  });
  assert.equal(statusRes.body.data.status, "rejected");
  assert.equal(statusRes.body.data.rejectionReason, "Document photo is blurry");
  assert.equal(statusRes.body.data.canSubmit, true);

  const submitRes = createRes();
  await submitVerification(
    createReq(user._id, { files: [jpegFile("new.jpg")] }),
    submitRes,
    (err) => {
      if (err) throw err;
    },
  );
  assert.equal(submitRes.statusCode, 201);
  assert.equal(submitRes.body.data.status, "pending");
  assert.equal(submitRes.body.data.rejectionReason, "");
  assert.equal(user.verificationStatus, "pending");
  assert.equal(user.verificationRejectionReason, "");
});

test("missing or spoofed documents are rejected without creating a request", async () => {
  const user = makeUser();

  const missingRes = createRes();
  await submitVerification(createReq(user._id), missingRes, (err) => {
    if (err) throw err;
  });
  assert.equal(missingRes.statusCode, 400);
  assert.equal(missingRes.body.code, "VERIFICATION_DOCUMENTS_REQUIRED");

  const spoofedRes = createRes();
  await submitVerification(
    createReq(user._id, {
      files: [
        {
          originalname: "fake.jpg",
          mimetype: "image/jpeg",
          buffer: Buffer.from("not a jpeg"),
          size: 10,
        },
      ],
    }),
    spoofedRes,
    (err) => {
      if (err) throw err;
    },
  );
  assert.equal(spoofedRes.statusCode, 400);
  assert.equal(spoofedRes.body.code, "VERIFICATION_DOCUMENT_INVALID");

  const spoofedExtensionRes = createRes();
  await submitVerification(
    createReq(user._id, {
      files: [
        {
          originalname: "fake.png",
          mimetype: "image/jpeg",
          buffer: jpegFile().buffer,
          size: 4,
        },
      ],
    }),
    spoofedExtensionRes,
    (err) => {
      if (err) throw err;
    },
  );
  assert.equal(spoofedExtensionRes.statusCode, 400);
  assert.equal(spoofedExtensionRes.body.code, "VERIFICATION_DOCUMENT_INVALID");

  assert.equal(verificationRequests.length, 0);
  assert.equal(user.verificationStatus, undefined);
});

test("admin document retrieval serves private files with safe headers", async () => {
  const storedKey = "identities/retrieval-test.jpg";
  await fs.mkdir(path.join(tempDir, "identities"), { recursive: true });
  await fs.writeFile(path.join(tempDir, storedKey), jpegFile().buffer);

  verificationRequests.push({
    _id: "req-retrieval",
    user: "507f1f77bcf86cd799439021",
    status: "pending",
    documents: [
      {
        _id: "doc-retrieval",
        storageKey: storedKey,
        mimeType: "image/jpeg",
        originalName: "id.jpg",
        size: jpegFile().buffer.length,
      },
    ],
    createdAt: new Date(),
  });

  const headers = {};
  let sentFile = null;
  const res = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    setHeader(key, value) {
      headers[key] = value;
    },
    sendFile(filePath) {
      sentFile = filePath;
      return this;
    },
  };

  await getVerificationDocument(
    {
      params: { requestId: "req-retrieval", documentId: "doc-retrieval" },
      query: { lang: "en" },
      headers: {},
    },
    res,
    (err) => {
      if (err) throw err;
    },
  );

  assert.equal(sentFile, path.join(tempDir, storedKey));
  assert.equal(headers["Content-Type"], "image/jpeg");
  assert.equal(headers["Cache-Control"], "private, no-store");
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.match(headers["Content-Disposition"], /^inline; filename="identity-doc-retrieval\.jpg"$/);
});

test("document retrieval refuses path-traversal storage keys and missing files", async () => {
  await fs.writeFile(path.join(tempDir, "secret.txt"), "secret");
  verificationRequests.push(
    {
      _id: "req-traversal",
      user: "u1",
      status: "pending",
      documents: [
        {
          _id: "doc-traversal",
          storageKey: "../secret.txt",
          mimeType: "image/jpeg",
        },
      ],
    },
    {
      _id: "req-missing",
      user: "u1",
      status: "pending",
      documents: [
        {
          _id: "doc-missing",
          storageKey: "identities/missing.jpg",
          mimeType: "image/jpeg",
        },
      ],
    },
  );

  for (const [requestId, documentId] of [
    ["req-traversal", "doc-traversal"],
    ["req-missing", "doc-missing"],
    ["req-unknown", "doc-x"],
  ]) {
    let sentFile = null;
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
      setHeader() {},
      sendFile(filePath) {
        sentFile = filePath;
      },
    };
    await getVerificationDocument(
      {
        params: { requestId, documentId },
        query: { lang: "en" },
        headers: {},
      },
      res,
      (err) => {
        if (err) throw err;
      },
    );
    assert.equal(res.statusCode, 404);
    assert.equal(res.body.success, false);
    assert.equal(sentFile, null);
  }
});
