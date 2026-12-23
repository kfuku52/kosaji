#!/usr/bin/env node
const { runSource } = require("../../../../packages/shared/vm-source.cjs");
"use strict";

const assert = require("assert/strict");
const vm = require("vm");

let id = 0;
const sandbox = {
  crypto: {
    randomUUID: () => `test-id-${++id}`
  },
  document: {
    addEventListener() {}
  },
  window: {
    addEventListener() {},
    clearTimeout() {},
    setTimeout() {}
  }
};

vm.createContext(sandbox);
runSource("src/copy-rules/settings.js", sandbox);
sandbox.CopyRulesForGmailTestMode = true;
runSource("src/copy-rules/editor-model.js", sandbox);
runSource("src/copy-rules/options.js", sandbox);

const options = sandbox.CopyRulesForGmailOptionsTest;

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

// Pure editor-model cases complement the event-driven UI tests.
assert.equal(options.exportFileName(new Date(2026, 5, 26)), "kosaji-copy-rules-settings-2026-06-26.json");
assert.throws(() => options.parseSettingsJson(""), /Settings file is empty\./);
assert.throws(() => options.parseSettingsJson("{not json}"), /Settings file must contain valid JSON\./);
assert.throws(() => options.parseSettingsJson("[]"), /Settings file must contain a JSON object\./);
assert.deepEqual(plain(options.parseSettingsJson('{"enabled":false}')), { enabled: false });
assert.deepEqual(plain(options.parseSettingsJson('\uFEFF{"enabled":false}')), { enabled: false });

const result = options.sanitizeSettings({
  enabled: true,
  guardBeforeSend: true,
  showStatus: false,
  rules: [
    { id: "empty", mode: "cc", recipient: "" },
    { id: "bad", mode: "cc", recipient: "bad address" },
    { id: "first", mode: "cc", enabled: false, recipient: "User@Example.COM" },
    { id: "duplicate", mode: "cc", enabled: true, recipient: "user@example.com" },
    { id: "display", mode: "cc", recipient: "Example User <Display@Example.COM>" },
    { id: "mailto", mode: "bcc", recipient: "mailto:Hidden@Example.NET?subject=Hi" },
    { id: "bcc", mode: "bcc", recipient: "copy@example.com" }
  ]
});

assert.deepEqual(plain(result.invalid), [
  { id: "bad", enabled: true, mode: "cc", recipient: "bad address" }
]);
assert.deepEqual(plain(result.invalidFields), [
  { id: "bad", accountEmail: false, recipient: true }
]);
assert.deepEqual(plain(result.cleanup), {
  emptyCount: 1,
  duplicateCount: 1,
  extraCount: 0
});
assert.equal(result.removedCount, 2);
assert.deepEqual(plain(result.settings), {
  enabled: true,
  guardBeforeSend: true,
  showStatus: false,
  rules: [
    { id: "first", enabled: true, mode: "cc", recipient: "User@example.com" },
    { id: "display", enabled: true, mode: "cc", recipient: "Display@example.com" },
    { id: "mailto", enabled: true, mode: "bcc", recipient: "Hidden@example.net" },
    { id: "bcc", enabled: true, mode: "bcc", recipient: "copy@example.com" }
  ]
});

const accountScopedResult = options.sanitizeSettings({
  rules: [
    {
      id: "work-off",
      enabled: false,
      accountEmail: "Work@Example.COM",
      mode: "bcc",
      recipient: "archive@example.com"
    },
    {
      id: "work-on",
      enabled: true,
      accountEmail: "work@example.com",
      mode: "bcc",
      recipient: "archive@example.com"
    },
    {
      id: "personal",
      accountEmail: "personal@example.com",
      mode: "bcc",
      recipient: "archive@example.com"
    },
    {
      id: "invalid-account",
      accountEmail: "not an account",
      mode: "cc",
      recipient: "copy@example.com"
    }
  ]
});
assert.deepEqual(plain(accountScopedResult.invalid), [{
  id: "invalid-account",
  enabled: true,
  mode: "cc",
  recipient: "copy@example.com",
  accountEmail: "not an account"
}]);
assert.deepEqual(plain(accountScopedResult.invalidFields), [{
  id: "invalid-account",
  accountEmail: true,
  recipient: false
}]);
assert.deepEqual(plain(accountScopedResult.settings.rules), [
  {
    id: "work-off",
    enabled: true,
    mode: "bcc",
    recipient: "archive@example.com",
      accountEmail: "Work@example.com"
  },
  {
    id: "personal",
    enabled: true,
    mode: "bcc",
    recipient: "archive@example.com",
    accountEmail: "personal@example.com"
  }
]);
assert.equal(accountScopedResult.cleanup.duplicateCount, 1);

const selfResult = options.sanitizeSettings({
  rules: [
    { id: "self-off", enabled: false, recipientType: "self", recipient: "stale@example.com" },
    { id: "self-on", enabled: true, recipientType: "self" },
    { id: "self-cc", recipientType: "self", mode: "cc" },
    {
      id: "invalid-self-account",
      recipientType: "self",
      accountEmail: "not an account"
    }
  ]
});
assert.deepEqual(plain(selfResult.invalid), [{
  id: "invalid-self-account",
  enabled: true,
  mode: "bcc",
  recipient: "",
  accountEmail: "not an account",
  recipientType: "self"
}]);
assert.deepEqual(plain(selfResult.invalidFields), [{
  id: "invalid-self-account",
  accountEmail: true,
  recipient: false
}]);
assert.deepEqual(plain(selfResult.settings.rules), [
  {
    id: "self-off",
    enabled: true,
    mode: "bcc",
    recipient: "",
    recipientType: "self"
  },
  {
    id: "self-cc",
    enabled: true,
    mode: "cc",
    recipient: "",
    recipientType: "self"
  }
]);
assert.deepEqual(plain(selfResult.cleanup), {
  emptyCount: 0,
  duplicateCount: 1,
  extraCount: 0
});

const falseyRecipientCleanup = options.sanitizeSettings({
  rules: [
    { id: "zero-recipient", recipient: 0 },
    { id: "false-recipient", recipient: false },
    { id: "null-recipient", recipient: null }
  ]
});
assert.deepEqual(plain(falseyRecipientCleanup.invalid), [
  { id: "zero-recipient", enabled: true, mode: "bcc", recipient: "0" },
  { id: "false-recipient", enabled: true, mode: "bcc", recipient: "false" }
]);
assert.deepEqual(plain(falseyRecipientCleanup.cleanup), {
  emptyCount: 1,
  duplicateCount: 0,
  extraCount: 0
});

const cleanupBeforeLimit = options.sanitizeSettings({
  rules: [
    ...Array.from({ length: 50 }, (_, index) => ({
      id: `empty-${index}`,
      recipient: ""
    })),
    ...Array.from({ length: 55 }, (_, index) => ({
      id: `valid-${index}`,
      recipient: `valid-${index}@example.com`
    }))
  ]
});
assert.equal(cleanupBeforeLimit.settings.rules.length, 50);
assert.equal(cleanupBeforeLimit.settings.rules.at(0).recipient, "valid-0@example.com");
assert.equal(cleanupBeforeLimit.settings.rules.at(-1).recipient, "valid-49@example.com");
assert.deepEqual(plain(cleanupBeforeLimit.cleanup), {
  emptyCount: 50,
  duplicateCount: 0,
  extraCount: 5
});
assert.equal(cleanupBeforeLimit.removedCount, 55);
const autoSaveCandidate = options.sanitizeSettings({
  rules: [{ id: "autosave", recipient: "auto@example.com" }]
});
assert.equal(options.isAutoSaveCandidate(autoSaveCandidate), true);
assert.equal(options.isAutoSaveCandidate(result), false);
assert.equal(options.isAutoSaveCandidate(selfResult), false);
assert.equal(options.isAutoSaveCandidate(falseyRecipientCleanup), false);
assert.equal(options.isAutoSaveCandidate(null), false);
const autoSaveDraft = options.prepareAutoSaveSettings({
  rules: [
    { id: "draft", recipient: "" },
    { id: "complete", recipient: "complete@example.com" }
  ]
});
assert.equal(options.isAutoSaveCandidate(autoSaveDraft), true);
assert.equal(autoSaveDraft.settings.rules.length, 2);
assert.equal(autoSaveDraft.settings.rules[0].recipient, "");

const oversized = options.settingsStorageBudget({
  enabled: true,
  guardBeforeSend: false,
  showStatus: true,
  rules: Array.from({ length: 50 }, (_, index) => ({
    id: `rule-${index}`,
    enabled: true,
    mode: "bcc",
    recipient: `${"a".repeat(64)}@${"b".repeat(61)}${index}.example.com`
  }))
});
assert.equal(oversized.tooLarge, true);
assert.equal(oversized.notSerializable, false);
assert.match(
  options.storageBudgetErrorStatus(oversized, "Import failed."),
  /^Import failed\. Settings are too large for Chrome sync storage \(\d+ \/ 7600 bytes\)\.$/
);

assert.equal(options.isImportFileTooLarge({ size: 65536 }), false);
assert.equal(options.isImportFileTooLarge({ size: 65537 }), true);

process.stdout.write("options tests ok\n");
