import test from "node:test";
import assert from "node:assert/strict";
import {
  completedIdempotency,
  ensureIdempotencyCapacity,
  IDEMPOTENCY_COMPLETED_RETENTION_MS,
  IDEMPOTENCY_MAX_COMPLETED_ENTRIES,
  IDEMPOTENCY_MAX_ENTRIES,
  IDEMPOTENCY_PRUNE_INTERVAL_MS,
  pendingIdempotency,
  pruneIdempotencyStore,
  replayIdempotency,
  startIdempotencyPruning,
  validateIdempotencyStore,
} from "../packages/bridge/src/idempotency.js";
import { canonicalJson, stableHash } from "../packages/bridge/src/audit.js";

const keyHash = "a".repeat(64);
const requestHash = "b".repeat(64);

test("replays only a durably completed insertion", () => {
  const result = { activeFieldId: "Ab3xY9" };
  const store = { [keyHash]: completedIdempotency(requestHash, result) };
  assert.deepEqual(validateIdempotencyStore(store), store);
  assert.deepEqual(replayIdempotency(store, keyHash, requestHash), result);
});

test("blocks retries whose mutation outcome is indeterminate", () => {
  const store = { [keyHash]: pendingIdempotency(requestHash) };
  assert.throws(
    () => replayIdempotency(store, keyHash, requestHash),
    { code: "IDEMPOTENCY_INDETERMINATE" },
  );
});

test("rejects idempotency conflicts and corrupt stores", () => {
  const store = { [keyHash]: completedIdempotency(requestHash, {}) };
  assert.throws(
    () => replayIdempotency(store, keyHash, "c".repeat(64)),
    { code: "IDEMPOTENCY_CONFLICT" },
  );
  assert.throws(
    () => validateIdempotencyStore({ [keyHash]: { state: "completed", requestHash } }),
    { code: "IDEMPOTENCY_STORE_CORRUPT" },
  );
});

test("store validation rejects coerced fields and impossible dates before pruning or replay", () => {
  const valid = completedIdempotency(requestHash, { activeFieldId: "Ab3xY9" });
  const legacy = { at: valid.at, requestHash, result: valid.result };
  const legacyStore = validateIdempotencyStore({ [keyHash]: legacy });
  assert.deepEqual(replayIdempotency(legacyStore, keyHash, requestHash), valid.result);
  for (const patch of [
    { state: null }, { requestHash: [requestHash] }, { at: [valid.at] },
    { at: "2026-02-29T12:34:56.000Z" }, { at: "2026-01-01T24:00:00.000Z" },
    { at: "2026-13-01T12:34:56.000Z" },
  ]) {
    const store = { [keyHash]: { ...valid, ...patch } };
    assert.throws(() => pruneIdempotencyStore(store), { code: "IDEMPOTENCY_STORE_CORRUPT" });
    assert.ok(store[keyHash]);
  }
});

test("hashes semantically identical requests independently of object key order", () => {
  const left = {
    selections: [{ libraryUri: "http://zotero.org/users/123456", itemKey: "HVG8QRU8" }],
    citationNumber: 1,
  };
  const right = {
    citationNumber: 1,
    selections: [{ itemKey: "HVG8QRU8", libraryUri: "http://zotero.org/users/123456" }],
  };
  assert.equal(stableHash(canonicalJson(left)), stableHash(canonicalJson(right)));
});

test("prunes expired and excess completed records without dropping pending outcomes", () => {
  const now = Date.parse("2026-08-10T00:00:00.000Z");
  const store = {
    ["1".repeat(64)]: {
      ...completedIdempotency(requestHash, {}),
      at: new Date(now - IDEMPOTENCY_COMPLETED_RETENTION_MS - 1).toISOString(),
    },
    ["2".repeat(64)]: {
      ...pendingIdempotency(requestHash),
      at: new Date(now - IDEMPOTENCY_COMPLETED_RETENTION_MS - 1).toISOString(),
    },
  };
  for (let index = 0; index < IDEMPOTENCY_MAX_COMPLETED_ENTRIES + 2; index += 1) {
    const key = index.toString(16).padStart(64, "0");
    store[key] = {
      ...completedIdempotency(requestHash, { index }),
      at: new Date(now - index).toISOString(),
    };
  }
  assert.equal(pruneIdempotencyStore(store, now), 3);
  assert.equal(store["1".repeat(64)], undefined);
  assert.equal(store["2".repeat(64)].state, "pending");
  assert.equal(
    Object.values(store).filter((entry) => (entry.state ?? "completed") === "completed").length,
    IDEMPOTENCY_MAX_COMPLETED_ENTRIES,
  );
});

test("fails closed when unresolved records consume the bounded store", () => {
  const store = {};
  for (let index = 0; index < IDEMPOTENCY_MAX_ENTRIES; index += 1) {
    store[index.toString(16).padStart(64, "0")] = pendingIdempotency(requestHash);
  }
  assert.throws(() => ensureIdempotencyCapacity(store), { code: "IDEMPOTENCY_STORE_FULL" });
});

test("periodically persists retention pruning while the daemon remains idle", () => {
  const now = Date.now();
  const store = {
    [keyHash]: {
      ...completedIdempotency(requestHash, {}),
      at: new Date(now - IDEMPOTENCY_COMPLETED_RETENTION_MS - 1).toISOString(),
    },
  };
  let callback;
  let interval;
  let cleared;
  let unreferenced = false;
  const writes = [];
  const timer = { unref: () => { unreferenced = true; } };
  const stop = startIdempotencyPruning(
    store,
    (value) => writes.push(structuredClone(value)),
    {
      setIntervalFn(value, milliseconds) {
        callback = value;
        interval = milliseconds;
        return timer;
      },
      clearIntervalFn(value) {
        cleared = value;
      },
    },
  );

  assert.equal(interval, IDEMPOTENCY_PRUNE_INTERVAL_MS);
  assert.equal(unreferenced, true);
  callback();
  assert.deepEqual(store, {});
  assert.deepEqual(writes, [{}]);
  callback();
  assert.equal(writes.length, 1);
  stop();
  assert.equal(cleared, timer);
});

test("a failed idle prune preserves receipts, warns without diagnostics and retries on the next tick", (t) => {
  const pendingKey = "c".repeat(64);
  const store = {
    [keyHash]: { ...completedIdempotency(requestHash, {}), at: "2001-01-01T00:00:00.000Z" },
    [pendingKey]: pendingIdempotency(requestHash),
  };
  let tick;
  const warnings = [];
  t.mock.method(process, "emitWarning", warning => warnings.push(String(warning)));
  const writes = [];
  startIdempotencyPruning(store, value => {
    writes.push(structuredClone(value));
    if (writes.length === 1) throw new Error("private disk path");
  }, { setIntervalFn: callback => { tick = callback; } });
  tick();
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], /private/);
  assert.deepEqual(replayIdempotency(store, keyHash, requestHash), {});
  assert.equal(store[pendingKey].state, "pending");
  tick();
  assert.equal(store[keyHash], undefined);
  assert.equal(store[pendingKey].state, "pending");
  assert.deepEqual(writes, [store, store]);
  tick();
  assert.equal(writes.length, 2);
});
