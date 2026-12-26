const assert = require("node:assert/strict");
const test = require("node:test");

const storageApi = require("../src/sender-rules-storage.js");

function longEmail(index) {
  return `${"a".repeat(60)}${String(index).padStart(4, "0")}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(60)}`;
}

test("legacy single-key sender rules remain readable", () => {
  const legacy = {
    enabled: true,
    trustedSenders: ["trusted@example.com"],
    protectedSenders: ["protected@example.com"]
  };
  assert.deepEqual(storageApi.readStoredOptions({ [storageApi.BASE_KEY]: legacy }), legacy);
});

test("sender rules are split below Chrome Sync per-item quota and round-trip", () => {
  const options = {
    enabled: true,
    trustedSenders: Array.from({ length: 1000 }, (_, index) => `sender${index}@example.com`),
    protectedSenders: Array.from({ length: 30 }, (_, index) => longEmail(index))
  };
  const built = storageApi.buildEntries(options, "fixedtoken123456");
  for (const [key, value] of Object.entries(built.entries)) {
    assert.ok(storageApi.itemBytes(key, value) <= storageApi.MAX_ITEM_BYTES);
  }
  assert.ok(built.bytes <= storageApi.MAX_SENDER_STORAGE_BYTES);
  assert.deepEqual(storageApi.readStoredOptions(built.entries), options);
  assert.equal(Object.prototype.hasOwnProperty.call(built.entries[storageApi.BASE_KEY], "trustedSenders"), false);
});

test("sender rules fail before exceeding the reserved Chrome Sync budget", () => {
  const options = {
    trustedSenders: Array.from({ length: 400 }, (_, index) => longEmail(index)),
    protectedSenders: []
  };
  assert.throws(
    () => storageApi.buildEntries(options, "fixedtoken123456"),
    (error) => error && error.code === "SENDER_RULES_TOO_LARGE"
  );
});

test("sender-rule budget leaves room for other sync settings", () => {
  assert.ok(
    storageApi.MAX_SENDER_STORAGE_BYTES + storageApi.RESERVED_OTHER_SYNC_BYTES
      <= storageApi.CHROME_SYNC_TOTAL_BYTES
  );
});

test("save publishes a stable generation and empties stale chunks in one write", async () => {
  let stored = {
    [storageApi.BASE_KEY]: { enabled: false },
    [`${storageApi.CHUNK_PREFIX}oldtoken:trustedSenders:0`]: ["old@example.com"]
  };
  const storage = {
    get(_keys, callback) { callback({ ...stored }); },
    set(entries, callback) { stored = { ...stored, ...entries }; callback(); }
  };
  const runtime = { lastError: null };
  const options = {
    enabled: true,
    trustedSenders: ["new@example.com"],
    protectedSenders: []
  };

  await new Promise((resolve, reject) => {
    storageApi.save(storage, runtime, options, (error) => error ? reject(error) : resolve());
  });
  assert.deepEqual(storageApi.readStoredOptions(stored), options);
  assert.deepEqual(stored[`${storageApi.CHUNK_PREFIX}oldtoken:trustedSenders:0`], []);
  assert.equal(stored[storageApi.INDEX_KEY].token, storageApi.STORAGE_GENERATION_TOKEN);
});

test("incomplete sharded generations fail closed", () => {
  assert.throws(
    () => storageApi.readStoredOptions({
      [storageApi.BASE_KEY]: { enabled: true },
      [storageApi.INDEX_KEY]: {
        version: storageApi.FORMAT_VERSION,
        token: "fixedtoken123456",
        fields: {
          trustedSenders: [`${storageApi.CHUNK_PREFIX}fixedtoken123456:trustedSenders:0`],
          protectedSenders: []
        }
      }
    }),
    (error) => error && error.code === "INCOMPLETE_SENDER_RULES"
  );
});

test("a referenced empty cleanup chunk or missing base cannot clear sender settings", () => {
  const options = { enabled: false, trustedSenders: ["owner@example.test"], protectedSenders: [] };
  const { entries, index } = storageApi.buildEntries(options);
  const [key] = index.fields.trustedSenders;
  for (const invalid of [{ ...entries, [key]: [] }, { ...entries, [storageApi.BASE_KEY]: null }]) {
    assert.throws(() => storageApi.readStoredOptions(invalid), { code: "INCOMPLETE_SENDER_RULES" });
    let result;
    const storage = {
      get(_keys, callback) { callback(invalid); },
      set() { assert.fail("Incomplete storage must not be overwritten"); }
    };
    storageApi.save(storage, {}, options, error => { result = error; });
    assert.equal(result.code, "INCOMPLETE_SENDER_RULES");
  }
  const cleared = storageApi.buildEntries({ ...options, trustedSenders: [] });
  assert.deepEqual(storageApi.readStoredOptions({ ...cleared.entries, [key]: [] }).trustedSenders, []);
});

test("sender-rule metadata rejects duplicate or out-of-order chunk references", () => {
  const key = `${storageApi.CHUNK_PREFIX}fixedtoken123456:trustedSenders:0`;
  assert.throws(
    () => storageApi.readStoredOptions({
      [storageApi.BASE_KEY]: { enabled: true },
      [storageApi.INDEX_KEY]: {
        version: storageApi.FORMAT_VERSION,
        token: "fixedtoken123456",
        fields: { trustedSenders: [key, key], protectedSenders: [] }
      },
      [key]: ["trusted@example.com"]
    }),
    (error) => error && error.code === "INVALID_SENDER_RULES_INDEX"
  );
});
