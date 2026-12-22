const test = require("node:test");
const assert = require("node:assert/strict");

const createHarness = (messages = []) => {
  const calls = [];
  const query = {
    populate(path, select) {
      calls.push({ method: "populate", path, select });
      return query;
    },
    sort(sort) {
      calls.push({ method: "sort", sort });
      return query;
    },
    then(resolve, reject) {
      return Promise.resolve(messages).then(resolve, reject);
    },
  };
  const Message = {
    find(filter) {
      calls.push({ method: "find", filter });
      return query;
    },
    async create(payload) {
      calls.push({ method: "create", payload });
      const created = {
        _id: "message-1",
        ...payload,
        populated: [],
        async populate(specs) {
          this.populated.push(...specs);
          return this;
        },
      };
      return created;
    },
  };
  return { calls, Message };
};

const loadControllerWith = (Message) => {
  const controllerPath = require.resolve("../controllers/messageController");
  const modelPath = require.resolve("../models/Message");
  const previousModel = require.cache[modelPath];
  const previousController = require.cache[controllerPath];
  require.cache[modelPath] = {
    id: modelPath,
    filename: modelPath,
    loaded: true,
    exports: Message,
  };
  delete require.cache[controllerPath];
  const controller = require("../controllers/messageController");
  return {
    controller,
    restore() {
      delete require.cache[controllerPath];
      if (previousModel) require.cache[modelPath] = previousModel;
      else delete require.cache[modelPath];
      if (previousController) require.cache[controllerPath] = previousController;
    },
  };
};

const invoke = (handler, req) => {
  const result = { statusCode: 200, body: null, error: null };
  const res = {
    status(code) {
      result.statusCode = code;
      return res;
    },
    json(body) {
      result.body = body;
      return res;
    },
  };
  return handler(req, res, (error) => {
    result.error = error;
  }).then(() => result);
};

test("chat history populates both participant names without exposing other fields", async () => {
  const messages = [
    {
      _id: "m1",
      message: "hello",
      senderId: { _id: "u-partner", name: "Sara Ali" },
      receiverId: { _id: "u-me", name: "My Name" },
    },
  ];
  const { calls, Message } = createHarness(messages);
  const { controller, restore } = loadControllerWith(Message);
  try {
    const result = await invoke(controller.getChatHistory, {
      user: { _id: "u-me" },
      params: { userId: "u-partner" },
    });
    assert.equal(result.error, null);
    assert.equal(result.body.success, true);
    assert.deepEqual(result.body.data, messages);
    assert.deepEqual(
      calls.filter((call) => call.method === "populate"),
      [
        { method: "populate", path: "senderId", select: "name" },
        { method: "populate", path: "receiverId", select: "name" },
      ],
    );
    assert.equal(
      calls.some((call) => /email|password/i.test(call.select || "")),
      false,
    );
  } finally {
    restore();
  }
});

test("inbox populates participant names for thread list", async () => {
  const { calls, Message } = createHarness([]);
  const { controller, restore } = loadControllerWith(Message);
  try {
    const result = await invoke(controller.getInbox, { user: { _id: "u-me" } });
    assert.equal(result.body.success, true);
    assert.deepEqual(
      calls.filter((call) => call.method === "populate"),
      [
        { method: "populate", path: "senderId", select: "name" },
        { method: "populate", path: "receiverId", select: "name" },
      ],
    );
  } finally {
    restore();
  }
});

test("creating a message returns populated participant names", async () => {
  const { calls, Message } = createHarness();
  const { controller, restore } = loadControllerWith(Message);
  try {
    const result = await invoke(controller.sendMessage, {
      user: { _id: "u-me" },
      body: { receiverId: "u-partner", message: "Hi" },
    });
    assert.equal(result.statusCode, 201);
    assert.equal(result.body.success, true);
    assert.deepEqual(result.body.data.populated, [
      { path: "senderId", select: "name" },
      { path: "receiverId", select: "name" },
    ]);
    assert.equal(
      calls.some((call) => /email|password/i.test(call.select || "")),
      false,
    );
  } finally {
    restore();
  }
});
