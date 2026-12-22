/**
 * In-memory Mongoose-like test doubles for the advertisement closure flow.
 * Models only the query/mutation methods used by services/closureService.js
 * and the closure routes so the state machine can be tested without MongoDB.
 */

const clone = (value) => (value ? { ...value } : value);

const matchesCondition = (actual, expected) => {
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    if ("$in" in expected) {
      if (!expected.$in.map(String).includes(String(actual))) return false;
    }
    if ("$nin" in expected) {
      if (expected.$nin.map(String).includes(String(actual))) return false;
    }
    if ("$ne" in expected) {
      if (expected.$ne === null || expected.$ne === undefined) {
        if (actual === undefined || actual === null) return false;
      } else if (
        actual !== undefined &&
        actual !== null &&
        String(actual) === String(expected.$ne)
      ) {
        return false;
      }
    }
    if ("$exists" in expected) {
      const exists = actual !== undefined && actual !== null;
      if (Boolean(expected.$exists) !== exists) return false;
    }
    for (const op of ["$gt", "$gte", "$lt", "$lte"]) {
      if (op in expected) {
        if (actual === undefined || actual === null) return false;
        const left =
          actual instanceof Date ? actual.getTime() : Number(actual);
        const right =
          expected[op] instanceof Date
            ? expected[op].getTime()
            : Number(expected[op]);
        if (Number.isNaN(left) || Number.isNaN(right)) return false;
        if (op === "$gt" && !(left > right)) return false;
        if (op === "$gte" && !(left >= right)) return false;
        if (op === "$lt" && !(left < right)) return false;
        if (op === "$lte" && !(left <= right)) return false;
      }
    }
    if ("$type" in expected) {
      if (expected.$type === "string" && typeof actual !== "string") {
        return false;
      }
    }
    return true;
  }
  if (actual === undefined && expected === null) return true;
  return String(actual) === String(expected);
};

const matchesFilter = (doc, filter = {}) => {
  for (const [key, expected] of Object.entries(filter)) {
    if (key === "$or") {
      if (!Array.isArray(expected) || expected.length === 0) return false;
      if (!expected.some((clause) => matchesFilter(doc, clause))) return false;
      continue;
    }
    if (key === "$and") {
      if (!Array.isArray(expected) || expected.length === 0) return false;
      if (!expected.every((clause) => matchesFilter(doc, clause))) return false;
      continue;
    }
    if (key === "$nor") {
      if (
        Array.isArray(expected) &&
        expected.some((clause) => matchesFilter(doc, clause))
      ) {
        return false;
      }
      continue;
    }
    if (!matchesCondition(doc[key], expected)) return false;
  }
  return true;
};

const applyUpdate = (doc, update = {}, now) => {
  const set = update.$set || {};
  for (const [key, value] of Object.entries(set)) {
    doc[key] = value;
  }
  doc.updatedAt = now;
  return doc;
};

const createQuery = (executor) => {
  let sortSpec = null;
  let skipCount = null;
  let limitCount = null;
  const query = {
    populate() {
      return query;
    },
    sort(spec) {
      sortSpec = spec;
      return query;
    },
    skip(count) {
      skipCount = count;
      return query;
    },
    limit(count) {
      limitCount = count;
      return query;
    },
    run() {
      return Promise.resolve()
        .then(() => executor(sortSpec))
        .then((result) => {
          if (!Array.isArray(result)) return result;
          let list = [...result];
          if (sortSpec && typeof sortSpec === "object") {
            const keys = Object.entries(sortSpec);
            list.sort((a, b) => {
              for (const [field, direction] of keys) {
                const factor = Number(direction) < 0 ? -1 : 1;
                const left = a[field];
                const right = b[field];
                const leftValue =
                  left instanceof Date ? left.getTime() : left;
                const rightValue =
                  right instanceof Date ? right.getTime() : right;
                if (leftValue === rightValue) continue;
                if (
                  typeof leftValue === "number" &&
                  typeof rightValue === "number"
                ) {
                  return (leftValue - rightValue) * factor;
                }
                const comparison = String(leftValue ?? "").localeCompare(
                  String(rightValue ?? ""),
                );
                if (comparison !== 0) return comparison * factor;
              }
              return 0;
            });
          }
          if (skipCount !== null) list = list.slice(Number(skipCount));
          if (limitCount !== null) list = list.slice(0, Number(limitCount));
          return list;
        });
    },
    then(onFulfilled, onRejected) {
      return query.run().then(onFulfilled, onRejected);
    },
    catch(onRejected) {
      return query.run().catch(onRejected);
    },
    finally(onFinally) {
      return query.run().finally(onFinally);
    },
  };
  return query;
};

const duplicateKeyError = (field) => {
  const error = new Error(
    `E11000 duplicate key error collection: test.${field}`,
  );
  error.code = 11000;
  error.name = "MongoServerError";
  return error;
};

const createClosureTestDoubles = () => {
  const listings = new Map();
  const closures = new Map();
  const payments = new Map();
  const commissionSettings = [];
  const counters = { listing: 0, closure: 0, payment: 0, commission: 0 };
  let clock = new Date("2026-12-20T09:00:00.000Z");

  const nextId = (prefix) => {
    counters[prefix] = (counters[prefix] || 0) + 1;
    return `${prefix}-${counters[prefix]}`;
  };
  const now = () => new Date(clock);
  const setNow = (value) => {
    clock = value instanceof Date ? value : new Date(value);
  };

  // ----- Listing -----
  const addListing = (listing) => {
    const id = String(listing._id || nextId("listing"));
    const doc = {
      _id: id,
      title: "Test listing",
      description: "Description",
      price: 1000,
      status: "approved",
      images: [],
      createdAt: now(),
      updatedAt: now(),
      ...listing,
      _id: id,
    };
    doc.save = async function save() {
      listings.set(id, { ...this });
      return this;
    };
    doc.deleteOne = async function deleteOne() {
      listings.delete(id);
      return this;
    };
    listings.set(id, doc);
    return clone(doc);
  };

  const Listing = {
    async create(payload) {
      const id = String(payload._id || nextId("listing"));
      const doc = addListing({ ...payload, _id: id });
      return clone(doc);
    },
    findById(id) {
      return createQuery(() => clone(listings.get(String(id)) || null));
    },
    findOne(filter) {
      return createQuery(() => {
        for (const doc of listings.values()) {
          if (matchesFilter(doc, filter)) return clone(doc);
        }
        return null;
      });
    },
    find(filter = {}) {
      return createQuery(() =>
        Array.from(listings.values())
          .filter((doc) => matchesFilter(doc, filter))
          .map(clone),
      );
    },
    countDocuments(filter = {}) {
      return Promise.resolve(
        Array.from(listings.values()).filter((doc) =>
          matchesFilter(doc, filter),
        ).length,
      );
    },
    async findOneAndUpdate(filter, update, options = {}) {
      for (const doc of listings.values()) {
        if (matchesFilter(doc, filter)) {
          applyUpdate(doc, update, now());
          return options.new === false ? clone(doc) : clone(doc);
        }
      }
      return null;
    },
  };

  // ----- ListingClosure -----
  const createClosure = (payload) => {
    const listingId = String(payload.listing);
    for (const existing of closures.values()) {
      if (existing.listing === listingId) {
        throw duplicateKeyError("listingclosures.listing");
      }
    }
    const id = nextId("closure");
    const doc = {
      _id: id,
      closureType: "sold",
      status: "awaiting_payment",
      commissionSetting: null,
      commissionAmountMinor: null,
      commissionCurrency: null,
      commissionVersion: null,
      lastPayment: null,
      lastAttemptAt: null,
      closedAt: null,
      ...payload,
      listing: listingId,
      user: String(payload.user),
      _id: id,
      createdAt: now(),
      updatedAt: now(),
    };
    closures.set(id, doc);
    return clone(doc);
  };

  const ListingClosure = {
    async create(payload) {
      return createClosure(payload);
    },
    findById(id) {
      return createQuery(() => clone(closures.get(String(id)) || null));
    },
    findOne(filter) {
      return createQuery(() => {
        for (const doc of closures.values()) {
          if (matchesFilter(doc, filter)) return clone(doc);
        }
        return null;
      });
    },
    find(filter = {}) {
      return createQuery(() =>
        Array.from(closures.values())
          .filter((doc) => matchesFilter(doc, filter))
          .map(clone),
      );
    },
    async findOneAndUpdate(filter, update, options = {}) {
      for (const doc of closures.values()) {
        if (matchesFilter(doc, filter)) {
          applyUpdate(doc, update, now());
          return options.new === false ? clone(doc) : clone(doc);
        }
      }
      return null;
    },
    async updateOne(filter, update) {
      for (const doc of closures.values()) {
        if (matchesFilter(doc, filter)) {
          applyUpdate(doc, update, now());
          return { matchedCount: 1, modifiedCount: 1 };
        }
      }
      return { matchedCount: 0, modifiedCount: 0 };
    },
    async deleteOne(filter) {
      for (const [id, doc] of closures.entries()) {
        if (matchesFilter(doc, filter)) {
          closures.delete(id);
          return { deletedCount: 1 };
        }
      }
      return { deletedCount: 0 };
    },
  };

  // ----- Payment -----
  const createPayment = (payload) => {
    if (
      Array.from(payments.values()).some(
        (existing) =>
          existing.internalReference === payload.internalReference,
      )
    ) {
      throw duplicateKeyError("payments.internalReference");
    }
    if (
      payload.activeAttempt === true &&
      Array.from(payments.values()).some(
        (existing) =>
          existing.activeAttempt === true &&
          String(existing.listing) === String(payload.listing) &&
          String(existing.paymentPurpose || "") ===
            String(payload.paymentPurpose || ""),
      )
    ) {
      throw duplicateKeyError("payments.activeAttempt");
    }
    for (const field of ["invoiceId", "paymentId"]) {
      const value = payload[field];
      if (
        value !== null &&
        value !== undefined &&
        Array.from(payments.values()).some(
          (existing) => existing[field] && existing[field] === value,
        )
      ) {
        throw duplicateKeyError(`payments.${field}`);
      }
    }
    const id = nextId("payment");
    const doc = {
      provider: "myfatoorah",
      currency: "SAR",
      status: "initiated",
      invoiceId: null,
      invoiceUrl: null,
      paymentId: null,
      method: "",
      transactionReference: "",
      trackId: "",
      failureCode: "",
      failureReason: "",
      failureHttpStatus: null,
      correlationId: null,
      lastFailureAt: null,
      lastVerifiedAt: null,
      webhookReceivedAt: null,
      webhookEventReference: "",
      paidAt: null,
      failedAt: null,
      canceledAt: null,
      ...payload,
      closure: payload.closure ? String(payload.closure) : null,
      listing: payload.listing ? String(payload.listing) : null,
      user: payload.user ? String(payload.user) : null,
      _id: id,
      createdAt: now(),
      updatedAt: now(),
    };
    payments.set(id, doc);
    return clone(doc);
  };

  const Payment = {
    async create(payload) {
      return createPayment(payload);
    },
    findById(id) {
      return createQuery(() => clone(payments.get(String(id)) || null));
    },
    findOne(filter) {
      return createQuery(() => {
        for (const doc of payments.values()) {
          if (matchesFilter(doc, filter)) return clone(doc);
        }
        return null;
      });
    },
    find(filter = {}) {
      return createQuery(() =>
        Array.from(payments.values())
          .filter((doc) => matchesFilter(doc, filter))
          .map(clone),
      );
    },
    async findOneAndUpdate(filter, update, options = {}) {
      for (const doc of payments.values()) {
        if (matchesFilter(doc, filter)) {
          const nextSet = { ...(update.$set || {}) };
          if (nextSet.activeAttempt === true) {
            for (const other of payments.values()) {
              if (
                other._id !== doc._id &&
                other.activeAttempt === true &&
                String(other.listing) === String(doc.listing) &&
                String(other.paymentPurpose || "") ===
                  String(
                    nextSet.paymentPurpose !== undefined
                      ? nextSet.paymentPurpose
                      : doc.paymentPurpose || "",
                  )
              ) {
                throw duplicateKeyError("payments.activeAttempt");
              }
            }
          }
          for (const field of ["invoiceId", "paymentId"]) {
            const value = nextSet[field];
            if (
              value &&
              Array.from(payments.values()).some(
                (other) =>
                  other._id !== doc._id && other[field] === value,
              )
            ) {
              throw duplicateKeyError(`payments.${field}`);
            }
          }
          applyUpdate(doc, update, now());
          return options.new === false ? clone(doc) : clone(doc);
        }
      }
      return null;
    },
  };

  // ----- CommissionSetting -----
  const addCommissionSetting = (setting) => {
    const id = String(setting._id || nextId("commission"));
    const doc = {
      _id: id,
      currency: "SAR",
      version: 1,
      isActive: true,
      createdBy: "admin-1",
      deactivatedAt: null,
      ...setting,
      _id: id,
    };
    commissionSettings.push(doc);
    return clone(doc);
  };

  const CommissionSetting = {
    findOne(filter = {}) {
      return createQuery((sortSpec) => {
        const matches = commissionSettings
          .filter((doc) => matchesFilter(doc, filter))
          .map(clone);
        if (sortSpec && sortSpec.version) {
          const direction = Number(sortSpec.version) < 0 ? -1 : 1;
          matches.sort((a, b) => (a.version - b.version) * direction);
        }
        return matches[0] || null;
      });
    },
  };

  const provider = () => {
    const fake = {
      config: { environment: "sandbox" },
      calls: [],
      statusCalls: [],
      failNext: null,
      failNextStatus: null,
      nextStatus: null,
      async createPayment(input) {
        fake.calls.push({ ...input });
        if (fake.failNext) {
          const error = fake.failNext;
          fake.failNext = null;
          throw error;
        }
        const number = fake.calls.length;
        return {
          invoiceId: `invoice-${number}`,
          invoiceUrl: `https://checkout.myfatoorah.test/pay/${number}`,
          customerReference: input.customerReference,
          userDefinedField: input.userDefinedField,
          message: "Invoice Created Successfully!",
        };
      },
      async getPaymentStatus(input) {
        fake.statusCalls.push({ ...input });
        if (fake.failNextStatus) {
          const error = fake.failNextStatus;
          fake.failNextStatus = null;
          throw error;
        }
        if (typeof fake.nextStatus === "function") {
          return fake.nextStatus(input);
        }
        if (fake.nextStatus) return { ...fake.nextStatus };
        throw new Error("No provider status configured for test");
      },
    };
    return fake;
  };

  const reset = () => {
    listings.clear();
    closures.clear();
    payments.clear();
    commissionSettings.length = 0;
    counters.listing = 0;
    counters.closure = 0;
    counters.payment = 0;
    counters.commission = 0;
    clock = new Date("2026-12-20T09:00:00.000Z");
  };

  return {
    Listing,
    ListingClosure,
    Payment,
    CommissionSetting,
    provider,
    addListing,
    addCommissionSetting,
    getListing: (id) => clone(listings.get(String(id)) || null),
    getClosures: () =>
      Array.from(closures.values()).map((doc) => clone(doc)),
    getPayments: () =>
      Array.from(payments.values()).map((doc) => clone(doc)),
    setNow,
    now,
    reset,
  };
};

module.exports = { createClosureTestDoubles };
