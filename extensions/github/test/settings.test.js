const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadApi() {
  const source = fs.readFileSync(path.resolve(__dirname, "../src/settings.js"), "utf8");
  const context = {};
  vm.createContext(context);
  runSource("src/settings.js", context);
  return context.KosajiGithubSettings;
}

test("settings default to a disabled and bounded timeline loader", () => {
  const api = loadApi();
  const value = api.normalizeSettings(null);

  assert.equal(value.timelineLoaderEnabled, false);
  assert.equal(value.autoScrollToLatestEnabled, false);
  assert.equal(value.attachmentFilenamePreservationEnabled, false);
  assert.equal(value.loadDelayMs, 250);
  assert.equal(value.autoExpandItemLimit, 100);
  assert.equal(value.manualBatchSize, 50);
  assert.equal(api.STORAGE_KEY, "kosajiGithubSettings");
});

test("synchronized settings migrate to independent keys while attachment permission stays local", () => {
  const api = loadApi();
  const syncValues = {
    [api.STORAGE_KEY]: {
      ...api.DEFAULT_SETTINGS,
      timelineLoaderEnabled: true,
      manualBatchSize: 25
    },
    [api.SYNC_STORAGE_KEYS.manualBatchSize]: 75
  };
  const localValues = {
    [api.ATTACHMENT_FILENAME_STORAGE_KEY]: true
  };
  const settings = api.settingsFromStorage(syncValues, localValues);

  assert.equal(settings.timelineLoaderEnabled, true);
  assert.equal(settings.manualBatchSize, 75);
  assert.equal(settings.attachmentFilenamePreservationEnabled, true);
  assert.deepEqual(
    Object.keys(api.syncStorageEntries(settings)).sort(),
    Object.values(api.SYNC_STORAGE_KEYS).sort()
  );
  assert.equal(
    api.localStorageEntries(settings)[api.ATTACHMENT_FILENAME_STORAGE_KEY],
    true
  );
});

test("settings preserve valid values and clamp unsafe values", () => {
  const api = loadApi();
  const valid = api.normalizeSettings({
    timelineLoaderEnabled: true,
    autoScrollToLatestEnabled: true,
    loadDelayMs: 2000,
    autoExpandItemLimit: 250,
    manualBatchSize: 75
  });
  const clamped = api.normalizeSettings({
    loadDelayMs: 1,
    autoExpandItemLimit: 99999,
    manualBatchSize: 0
  });

  assert.equal(valid.timelineLoaderEnabled, true);
  assert.equal(valid.autoScrollToLatestEnabled, true);
  assert.equal(valid.loadDelayMs, 2000);
  assert.equal(valid.autoExpandItemLimit, 250);
  assert.equal(valid.manualBatchSize, 75);
  assert.equal(clamped.loadDelayMs, 250);
  assert.equal(clamped.autoExpandItemLimit, 5000);
  assert.equal(clamped.manualBatchSize, 1);
});

test("settings accept only retry delays exposed by the options page", () => {
  const api = loadApi();

  assert.deepEqual(Array.from(api.LOAD_DELAY_OPTIONS_MS), [250, 500, 1000, 2000]);
  for (const loadDelayMs of api.LOAD_DELAY_OPTIONS_MS) {
    assert.equal(api.normalizeSettings({ loadDelayMs }).loadDelayMs, loadDelayMs);
  }
  assert.equal(api.normalizeSettings({ loadDelayMs: 3000 }).loadDelayMs, 250);
  assert.equal(api.normalizeSettings({ loadDelayMs: "500" }).loadDelayMs, 500);
});

test("quick replies provide localized defaults without sharing mutable objects", () => {
  const api = loadApi();
  const english = api.defaultQuickReplies("en-US");
  const japanese = api.defaultQuickReplies("ja-JP");

  assert.equal(english.length, 4);
  assert.equal(japanese.length, 4);
  assert.equal(english[0].label, "We'll check");
  assert.equal(japanese[0].label, "確認します");
  english[0].label = "Changed";
  assert.equal(api.defaultQuickReplies("en")[0].label, "We'll check");
  assert.equal(api.MAX_QUICK_REPLIES, 10);
  assert.equal(api.QUICK_REPLIES_INDEX_KEY, "kosajiGithubQuickReplyIndex");
});

test("missing quick reply storage uses defaults while an empty index hides the toolbar", () => {
  const api = loadApi();

  assert.equal(api.readStoredQuickReplies({}, "ja").length, 4);
  assert.deepEqual(Array.from(api.readStoredQuickReplies({
    [api.QUICK_REPLIES_INDEX_KEY]: []
  }, "ja")), []);
});

test("editable reply snapshots distinguish absent, empty, partial and invalid synchronized lists", () => {
  const api = loadApi();
  const index = api.QUICK_REPLIES_INDEX_KEY;
  const legacy = api.quickReplyStorageKey("one");
  const current = api.quickReplyStorageKey("one", "current");
  const reply = { label: "Label", body: "Body" };
  const refs = { version: 2, replies: [{ id: "one", token: "current" }] };
  const read = data => api.readQuickReplySnapshot(data, "ja");
  for (const invalid of [undefined, null, false, 1, "bad", []]) {
    assert.equal(read(invalid) === null, true, String(invalid));
  }
  assert.equal(read({}).replies.length, 4);
  assert.equal(read({ [index]: [] }).replies.length, 0);
  assert.equal(read({ [index]: { version: 2, replies: [] } }).replies.length, 0);
  assert.equal(read({ [index]: ["one"], [legacy]: reply }).replies[0].body, "Body");
  assert.equal(read({ [index]: refs, [current]: reply }).references[0].token, "current");
  for (const data of [
    { [current]: reply }, { [index]: null }, { [index]: {} }, { [index]: { version: 3, replies: [] } },
    { [index]: ["one", "one"], [legacy]: reply },
    { [index]: { version: 2, replies: [{ id: "one" }] }, [legacy]: reply },
    { [index]: ["one", "missing"], [legacy]: reply },
    { [index]: refs, [legacy]: reply }, { [index]: refs, [current]: null },
    { [index]: refs, [current]: { ...reply, body: "x".repeat(api.MAX_QUICK_REPLY_BODY_LENGTH + 1) } }
  ]) assert.equal(read(data), null);
});

test("quick reply storage preserves order and keeps each reply in a versioned sync item", () => {
  const api = loadApi();
  const replies = [
    { id: "second", label: "Second", body: "Body 2" },
    { id: "first", label: "First", body: "Body 1" }
  ];
  const references = [
    { id: "second", token: "revision-second" },
    { id: "first", token: "revision-first" }
  ];
  const entries = api.quickReplyStorageEntries(replies, "en", references);

  assert.deepEqual(
    JSON.parse(JSON.stringify(entries[api.QUICK_REPLIES_INDEX_KEY])),
    { version: 2, replies: references }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(entries[api.quickReplyStorageKey("second", "revision-second")])),
    { label: "Second", body: "Body 2" }
  );
  assert.equal(Object.hasOwn(entries, api.STORAGE_KEY), false);
  assert.deepEqual(
    JSON.parse(JSON.stringify(api.readStoredQuickReplies(entries, "en"))),
    replies
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(api.storedQuickReplyRefs(entries))),
    references
  );
});

test("legacy quick reply storage remains readable during the versioned-key migration", () => {
  const api = loadApi();
  const legacy = api.quickReplyStorageEntries([
    { id: "legacy", label: "Legacy", body: "Legacy body" }
  ]);

  assert.deepEqual(
    JSON.parse(JSON.stringify(api.storedQuickReplyRefs(legacy))),
    [{ id: "legacy", token: null }]
  );
  assert.equal(api.readStoredQuickReplies(legacy, "en")[0].body, "Legacy body");
});

test("versioned reply keys prevent stale cleanup from deleting a concurrent update", () => {
  const api = loadApi();
  const initialReplies = [
    { id: "one", label: "One", body: "Initial one" },
    { id: "two", label: "Two", body: "Initial two" }
  ];
  const initialRefs = [
    { id: "one", token: "initial-one" },
    { id: "two", token: "initial-two" }
  ];
  const state = api.quickReplyStorageEntries(initialReplies, "en", initialRefs);
  const deleteWrite = api.quickReplyStorageEntries(
    [initialReplies[0]],
    "en",
    [{ id: "one", token: "delete-tab-one" }]
  );
  const concurrentReplies = [
    initialReplies[0],
    { id: "two", label: "Two", body: "Updated in another tab" }
  ];
  const concurrentRefs = [
    { id: "one", token: "other-tab-one" },
    { id: "two", token: "other-tab-two" }
  ];

  Object.assign(state, deleteWrite);
  Object.assign(state, api.quickReplyStorageEntries(concurrentReplies, "en", concurrentRefs));
  for (const key of initialRefs.map((reference) => api.quickReplyStorageKey(reference.id, reference.token))) {
    delete state[key];
  }

  assert.deepEqual(
    JSON.parse(JSON.stringify(api.readStoredQuickReplies(state, "en"))),
    concurrentReplies
  );
});

test("quick reply normalization drops missing items and repairs unsafe or duplicate ids", () => {
  const api = loadApi();
  const normalized = api.normalizeQuickReplies([
    { id: "same", label: " One ", body: "Body" },
    { id: "same", label: "Two", body: "Body" },
    { id: "bad id", label: "Three", body: "Body" },
    { id: "empty", label: "", body: "Body" }
  ], "en", false);

  assert.deepEqual(
    JSON.parse(JSON.stringify(normalized)),
    [
      { id: "same", label: "One", body: "Body" },
      { id: "same-2", label: "Two", body: "Body" },
      { id: "reply-3", label: "Three", body: "Body" }
    ]
  );
});

test("quick reply validation rejects blank, oversized, duplicate, and excess entries", () => {
  const api = loadApi();
  const valid = [{ id: "reply", label: "Label", body: "Body" }];

  assert.equal(api.validateQuickReplies(valid).valid, true);
  assert.equal(api.validateQuickReplies([{ ...valid[0], label: "" }]).reason, "label-required");
  assert.equal(api.validateQuickReplies([{ ...valid[0], body: "" }]).reason, "body-required");
  assert.equal(api.validateQuickReplies([
    valid[0],
    { ...valid[0], label: "Other" }
  ]).reason, "invalid-id");
  assert.equal(api.validateQuickReplies(Array.from({ length: 11 }, (_, index) => ({
    id: `reply-${index}`,
    label: "Label",
    body: "Body"
  }))).reason, "too-many");
  assert.equal(api.validateQuickReplies([{
    id: "emoji-label",
    label: "😀".repeat(20),
    body: "Body"
  }]).valid, true);
  assert.equal(api.validateQuickReplies([{
    id: "emoji-label-large",
    label: "😀".repeat(21),
    body: "Body"
  }]).reason, "label-too-long");
  assert.equal(api.validateQuickReplies([{
    id: "emoji-body",
    label: "Label",
    body: "😀".repeat(1000)
  }]).valid, true);
  assert.equal(api.validateQuickReplies([{
    id: "emoji-body-large",
    label: "Label",
    body: "😀".repeat(1001)
  }]).reason, "body-too-long");
});

test("quick reply limits never split a supplementary character in a label or Markdown body", () => {
  const api = loadApi();
  const label = "あ".repeat(39);
  const body = "b".repeat(1999);
  const [reply] = api.normalizeQuickReplies([{ id: "one", label: label + "🙂", body: body + "🌿" }]);
  assert.equal(reply.label, label);
  assert.equal(reply.body, body);
  const exact = { id: "two", label: "🙂".repeat(20), body: "🌿".repeat(1000) };
  assert.equal(api.validateQuickReplies([exact]).valid, true);
  const stored = api.quickReplyStorageEntries([exact]);
  assert.equal(api.readQuickReplySnapshot(stored).replies[0].body, exact.body);
});

test("malformed quick replies cannot silently change on their way through Chrome Sync", () => {
  const api = loadApi();
  const valid = { id: "example", label: "こんにちは", body: "👩‍💻\n\n\t日本語" };
  for (const field of ["label", "body"]) {
    for (const text of ["x\ud800", "\udc00y", "x\u0000y"]) {
      const broken = { ...valid, [field]: text };
      assert.equal(api.validateQuickReplies([broken]).reason, field + "-invalid");
      assert.equal(api.normalizeQuickReplies([broken]).length, 0);
      const stored = api.quickReplyStorageEntries([valid]);
      stored[api.quickReplyStorageKey(valid.id)][field] = text;
      assert.equal(api.readQuickReplySnapshot(stored), null);
    }
  }
});

test("ten maximum-length Japanese replies remain below Chrome sync's total quota", () => {
  const api = loadApi();
  const replies = Array.from({ length: api.MAX_QUICK_REPLIES }, (_, index) => ({
    id: `reply-${index}`,
    label: `定型コメント${index}`,
    body: "あ".repeat(api.MAX_QUICK_REPLY_BODY_LENGTH)
  }));
  const references = replies.map((reply) => ({
    id: reply.id,
    token: `revision-${reply.id}`
  }));
  const entries = api.quickReplyStorageEntries(replies, "ja", references);
  const totalBytes = Object.entries(entries).reduce((total, [key, value]) => (
    total + Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value))
  ), 0);

  assert.equal(api.validateQuickReplies(replies).valid, true);
  assert.equal(totalBytes < 102400, true);
  for (const reply of replies) {
    assert.equal(api.quickReplyItemBytes(reply) <= api.MAX_QUICK_REPLY_ITEM_BYTES, true);
  }
});
