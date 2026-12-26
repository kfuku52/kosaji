#!/usr/bin/env node
const { runSource } = require("../../../../packages/shared/vm-source.cjs");
"use strict";

const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const source = fs.readFileSync(path.resolve(__dirname, "../../src/copy-rules/settings.js"), "utf8");
let id = 0;
const sandbox = {
  crypto: {
    randomUUID: () => `test-id-${++id}`
  }
};

vm.createContext(sandbox);
runSource("src/copy-rules/settings.js", sandbox);

const settings = sandbox.CopyRulesForGmail;

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

assert.equal(settings.SETTINGS_KEY, "copyRulesForGmailSettings");
assert.equal(settings.MAX_RULES, 50);
assert.deepEqual(plain(settings.DEFAULT_SETTINGS), {
  enabled: true,
  guardBeforeSend: false,
  showStatus: true,
  rules: []
});

const normalized = settings.normalizeSettings({
  enabled: false,
  guardBeforeSend: true,
  showStatus: false,
  rules: [
    { id: "cc-rule", enabled: false, mode: "cc", recipient: " User@Example.COM " },
    { id: "spaced-cc", mode: " CC ", recipient: "spaced@example.com" },
    { mode: "invalid", recipient: "bcc@example.com" },
    { recipient: "" }
  ]
});

assert.equal(normalized.enabled, false);
assert.equal(normalized.guardBeforeSend, true);
assert.equal(normalized.showStatus, false);
assert.deepEqual(plain(normalized.rules), [
  { id: "cc-rule", enabled: false, mode: "cc", recipient: "User@example.com" },
  { id: "spaced-cc", enabled: true, mode: "cc", recipient: "spaced@example.com" },
  { id: "test-id-1", enabled: true, mode: "bcc", recipient: "bcc@example.com" },
  { id: "test-id-2", enabled: true, mode: "bcc", recipient: "" }
]);

const stringBooleans = settings.normalizeSettings({
  enabled: " false ",
  guardBeforeSend: " true ",
  showStatus: " false ",
  rules: [
    { id: "off", enabled: " false ", recipient: "off@example.com" },
    { id: "on", enabled: " true ", recipient: "on@example.com" },
    { id: "zero-string", enabled: " 0 ", recipient: "zero-string@example.com" },
    { id: "one-string", enabled: " 1 ", recipient: "one-string@example.com" },
    { id: "fallback", enabled: "maybe", recipient: "fallback@example.com" }
  ]
});
assert.equal(stringBooleans.enabled, false);
assert.equal(stringBooleans.guardBeforeSend, true);
assert.equal(stringBooleans.showStatus, false);
assert.deepEqual(plain(stringBooleans.rules.map((rule) => rule.enabled)), [
  false,
  true,
  false,
  true,
  true
]);

const numericBooleans = settings.normalizeSettings({
  enabled: 0,
  guardBeforeSend: 1,
  showStatus: 0,
  rules: [
    { id: "zero", enabled: 0, recipient: "zero@example.com" },
    { id: "one", enabled: 1, recipient: "one@example.com" },
    { id: "unknown", enabled: 2, recipient: "unknown@example.com" }
  ]
});
assert.equal(numericBooleans.enabled, false);
assert.equal(numericBooleans.guardBeforeSend, true);
assert.equal(numericBooleans.showStatus, false);
assert.deepEqual(plain(numericBooleans.rules.map((rule) => rule.enabled)), [
  false,
  true,
  true
]);

const withoutEmpty = settings.normalizeSettings(normalized, { keepEmptyRules: false });
assert.equal(withoutEmpty.rules.length, 3);
assert.deepEqual(plain(withoutEmpty.rules.map((rule) => rule.recipient)), [
  "User@example.com",
  "spaced@example.com",
  "bcc@example.com"
]);
assert.doesNotThrow(() => settings.normalizeSettings(normalized, null));
assert.equal(settings.normalizeSettings(normalized, null).rules.length, 4);

const normalizedIds = settings.normalizeSettings({
  rules: [
    { id: "same-id", recipient: "one@example.com" },
    { id: "same-id", recipient: "two@example.com" },
    { id: "unsafe id", recipient: "three@example.com" },
    { id: "a".repeat(81), recipient: "four@example.com" },
    { id: 0, recipient: "zero-id@example.com" },
    { id: false, recipient: "false-id@example.com" },
    null
  ]
});
const ruleIds = normalizedIds.rules.map((rule) => rule.id);
assert.equal(ruleIds[0], "same-id");
assert.notEqual(ruleIds[3], "a".repeat(81));
assert.equal(ruleIds[4], "0");
assert.equal(ruleIds[5], "false");
assert.equal(new Set(ruleIds).size, ruleIds.length);
for (const ruleId of ruleIds) {
  assert.match(ruleId, /^[A-Za-z0-9_-]+$/);
}
assert.deepEqual(plain(normalizedIds.rules.at(-1)), {
  id: ruleIds.at(-1),
  enabled: true,
  mode: "bcc",
  recipient: ""
});

const lateValidRules = settings.normalizeSettings({
  rules: [
    ...Array.from({ length: 50 }, (_, index) => ({
      id: `empty-${index}`,
      recipient: ""
    })),
    { id: "late-valid", recipient: "late@example.com" }
  ]
}, { keepEmptyRules: false });
assert.deepEqual(plain(lateValidRules.rules), [
  { id: "late-valid", enabled: true, mode: "bcc", recipient: "late@example.com" }
]);

const tooManyRules = settings.normalizeSettings({
  rules: Array.from({ length: 55 }, (_, index) => ({
    id: `rule-${index}`,
    recipient: `user-${index}@example.com`
  }))
});
assert.equal(tooManyRules.rules.length, 50);
assert.equal(tooManyRules.rules.at(-1).recipient, "user-49@example.com");

const uncappedRules = settings.normalizeSettings({
  rules: Array.from({ length: 55 }, (_, index) => ({
    id: `uncapped-${index}`,
    recipient: `uncapped-${index}@example.com`
  }))
}, { maxRules: false });
assert.equal(uncappedRules.rules.length, 55);
assert.equal(uncappedRules.rules.at(-1).recipient, "uncapped-54@example.com");

assert.equal(settings.isEmail("USER@example.com"), true);
assert.equal(settings.isEmail("first.last+tag@example.co.jp"), true);
assert.equal(settings.isEmail("not an email"), false);
assert.equal(settings.isEmail("two@@example.com"), false);
assert.equal(settings.isEmail("two@example.com,other@example.com"), false);
assert.equal(settings.isEmail("local,part@example.com"), false);
assert.equal(settings.isEmail(".local@example.com"), false);
assert.equal(settings.isEmail("local.@example.com"), false);
assert.equal(settings.isEmail("local@example..com"), false);
assert.equal(settings.isEmail("local@example.com."), false);
assert.equal(settings.isEmail("local@-example.com"), false);
assert.equal(settings.isEmail("local@example-.com"), false);
assert.equal(settings.isEmail(`${"a".repeat(65)}@example.com`), false);
assert.equal(settings.isEmail(`${"a".repeat(64)}@example.com`), true);
assert.equal(settings.isEmail("利用者@例え.テスト"), true);
assert.equal(settings.isEmail("пользователь@пример.рф"), true);
assert.equal(settings.normalizeEmail(" Mixed@Example.COM "), "Mixed@example.com");
assert.equal(settings.normalizeEmail("利用者@例え.テスト"), "利用者@例え.テスト");
assert.equal(settings.emailComparisonKey("Mixed@Example.COM"), "mixed@example.com");
assert.equal(
  settings.emailComparisonKey("E\u0301X@Example.COM"),
  settings.emailComparisonKey("Éx@example.com")
);
assert.equal(settings.normalizeEmail(" Mixed\u200b@\u200eExample.COM "), "Mixed@example.com");
assert.equal(settings.normalizeEmail(0), "0");
assert.equal(settings.normalizeEmail(false), "false");
assert.deepEqual(plain(settings.extractEmailCandidates("first@example.com bad@@example.com second@example.net")), [
  "first@example.com",
  "second@example.net"
]);
assert.deepEqual(plain(settings.uniqueEmailCandidates("User@Example.com user@example.com other@example.net")), [
  "User@example.com",
  "other@example.net"
]);
for (const header of ["to", "cc", "bcc"]) {
  for (const plus of ["+", "%2B"]) {
    const input = `mailto:?subject=Update&${header}=Alice${plus}Team%40Example.ORG`;
    assert.equal(settings.normalizeEmailInput(input), "Alice+Team@example.org");
  }
}
assert.equal(settings.normalizeEmailInput("mailto:Alice+Team@example.org?cc=alice+team@example.org"), "Alice+Team@example.org");
assert.equal(settings.normalizeEmailInput("Group #2 <Alice+Team@Example.ORG>"), "Alice+Team@example.org");
const taggedRule = {
  id: "tagged", mode: "cc", accountEmail: "mailto:?to=Owner+work@example.org",
  recipient: "mailto:?cc=Alice+Team@Example.ORG"
};
assert.deepEqual(plain(settings.activeRulesForSettings({ rules: [taggedRule] }, "work@example.org")), []);
assert.deepEqual(plain(settings.activeRulesForSettings({ rules: [taggedRule] }, "owner+work@example.org")), [
  { id: "tagged", mode: "cc", recipient: "Alice+Team@example.org" }
]);
for (const input of [
  "https://example.org/?to=unrelated@example.org",
  "mailto:#fragment?to=unrelated@example.org",
  "mailto:team@example.org?bcc=alice+team@example.org"
]) {
  assert.equal(settings.normalizeEmailInput(input), input);
  assert.deepEqual(plain(settings.activeRulesForSettings({ rules: [{ id: "invalid", recipient: input }] })), []);
}
assert.deepEqual(plain(settings.normalizeSettings({
  rules: [
    { id: "display", recipient: "Example User <Display@Example.COM>" },
    { id: "mailto", recipient: "mailto:Mailto@Example.NET?subject=Hi" },
    { id: "encoded-mailto", recipient: "mailto:Encoded%2Btag%40Example.ORG?subject=Hi" },
    { id: "encoded-display-mailto", recipient: "mailto:Display%20Name%20%3CDisplay%40Example.ORG%3E" },
    { id: "query-mailto", recipient: "mailto:?to=Query%40Example.ORG" },
    { id: "same-query-mailto", recipient: "mailto:Same@Example.ORG?cc=same%40example.org" },
    { id: "multi-query-mailto", recipient: "mailto:Main@Example.ORG?cc=Other%40Example.ORG" },
    { id: "bad-encoded-mailto", recipient: "mailto:%E0%A4%A@example.org" },
    { id: "bad-query-mailto", recipient: "mailto:?to=%E0%A4%A@example.org" },
    { id: "bad-secondary-query-mailto", recipient: "mailto:Main@Example.ORG?cc=%E0%A4%A@example.org" },
    { id: "body-mailto", recipient: "mailto:?body=Body%40Example.ORG" },
    { id: "body-plain-mailto", recipient: "mailto:?body=plain@example.org" },
    { id: "same-twice", recipient: "Same <Same@Example.COM> same@example.com" },
    { id: "multi", recipient: "one@example.com two@example.com" }
  ]
}).rules), [
  { id: "display", enabled: true, mode: "bcc", recipient: "Display@example.com" },
  { id: "mailto", enabled: true, mode: "bcc", recipient: "Mailto@example.net" },
  { id: "encoded-mailto", enabled: true, mode: "bcc", recipient: "Encoded+tag@example.org" },
  { id: "encoded-display-mailto", enabled: true, mode: "bcc", recipient: "Display@example.org" },
  { id: "query-mailto", enabled: true, mode: "bcc", recipient: "Query@example.org" },
  { id: "same-query-mailto", enabled: true, mode: "bcc", recipient: "Same@example.org" },
  { id: "multi-query-mailto", enabled: true, mode: "bcc", recipient: "mailto:Main@Example.ORG?cc=Other%40Example.ORG" },
  { id: "bad-encoded-mailto", enabled: true, mode: "bcc", recipient: "mailto:%E0%A4%A@example.org" },
  { id: "bad-query-mailto", enabled: true, mode: "bcc", recipient: "mailto:?to=%E0%A4%A@example.org" },
  { id: "bad-secondary-query-mailto", enabled: true, mode: "bcc", recipient: "mailto:Main@Example.ORG?cc=%E0%A4%A@example.org" },
  { id: "body-mailto", enabled: true, mode: "bcc", recipient: "mailto:?body=Body%40Example.ORG" },
  { id: "body-plain-mailto", enabled: true, mode: "bcc", recipient: "mailto:?body=plain@example.org" },
  { id: "same-twice", enabled: true, mode: "bcc", recipient: "Same@example.com" },
  { id: "multi", enabled: true, mode: "bcc", recipient: "one@example.com two@example.com" }
]);
assert.deepEqual(plain(settings.activeRulesForSettings({
  enabled: true,
  rules: [
    { id: "cc", enabled: true, mode: "cc", recipient: "User@Example.com" },
    { id: "cc-dupe", enabled: true, mode: "cc", recipient: " user@example.com " },
    { id: "bcc", enabled: true, mode: "bcc", recipient: "user@example.com" },
    { id: "disabled", enabled: false, mode: "bcc", recipient: "disabled@example.com" },
    { id: "bad", enabled: true, mode: "bcc", recipient: "not an email" }
  ]
})), [
  { id: "cc", mode: "cc", recipient: "User@example.com" },
  { id: "bcc", mode: "bcc", recipient: "user@example.com" }
]);
assert.deepEqual(plain(settings.activeRulesForSettings({
  enabled: false,
  rules: [{ id: "paused", recipient: "paused@example.com" }]
})), []);
const accountScopedSettings = {
  enabled: true,
  rules: [
    { id: "all", mode: "bcc", recipient: "all@example.com" },
    {
      id: "work",
      accountEmail: "Work@Example.COM",
      mode: "bcc",
      recipient: "archive@example.com"
    },
    {
      id: "personal",
      accountEmail: "personal@example.com",
      mode: "cc",
      recipient: "archive@example.com"
    },
    {
      id: "bad-account",
      accountEmail: "not an account",
      mode: "cc",
      recipient: "bad-account@example.com"
    }
  ]
};
assert.deepEqual(plain(settings.normalizeSettings(accountScopedSettings).rules[1]), {
  id: "work",
  enabled: true,
  mode: "bcc",
  recipient: "archive@example.com",
  accountEmail: "Work@example.com"
});
assert.deepEqual(plain(settings.activeRulesForSettings(accountScopedSettings, "WORK@example.com")), [
  { id: "all", mode: "bcc", recipient: "all@example.com" },
  { id: "work", mode: "bcc", recipient: "archive@example.com" }
]);
assert.deepEqual(plain(settings.activeRulesForSettings(accountScopedSettings, "personal@example.com")), [
  { id: "all", mode: "bcc", recipient: "all@example.com" },
  { id: "personal", mode: "cc", recipient: "archive@example.com" }
]);
assert.deepEqual(plain(settings.activeRulesForSettings(accountScopedSettings)), [
  { id: "all", mode: "bcc", recipient: "all@example.com" }
]);
assert.equal(settings.hasActiveAccountScopedRules(accountScopedSettings), true);
assert.equal(settings.hasActiveAccountScopedRules({
  enabled: false,
  rules: accountScopedSettings.rules
}), false);
assert.equal(settings.hasActiveAccountScopedRules({
  rules: [{ accountEmail: "not an account", recipient: "recipient@example.com" }]
}), false);
const selfSettings = {
  enabled: true,
  rules: [
    { id: "self-bcc", recipientType: "self", recipient: "stale@example.com", mode: "bcc" },
    {
      id: "work-self-cc",
      recipientType: "SELF",
      accountEmail: "work@example.com",
      mode: "cc"
    },
    { id: "normal", recipient: "normal@example.com", mode: "cc" }
  ]
};
assert.deepEqual(plain(settings.normalizeSettings(selfSettings).rules.slice(0, 2)), [
  {
    id: "self-bcc",
    enabled: true,
    mode: "bcc",
    recipient: "",
    recipientType: "self"
  },
  {
    id: "work-self-cc",
    enabled: true,
    mode: "cc",
    recipient: "",
    accountEmail: "work@example.com",
    recipientType: "self"
  }
]);
assert.deepEqual(plain(settings.activeRulesForSettings(selfSettings, "work@example.com")), [
  { id: "self-bcc", mode: "bcc", recipient: "work@example.com" },
  { id: "work-self-cc", mode: "cc", recipient: "work@example.com" },
  { id: "normal", mode: "cc", recipient: "normal@example.com" }
]);
assert.deepEqual(plain(settings.activeRulesForSettings(selfSettings, "personal@example.com")), [
  { id: "self-bcc", mode: "bcc", recipient: "personal@example.com" },
  { id: "normal", mode: "cc", recipient: "normal@example.com" }
]);
assert.deepEqual(plain(settings.activeRulesForSettings(selfSettings)), [
  { id: "normal", mode: "cc", recipient: "normal@example.com" }
]);
assert.equal(settings.hasActiveAccountDependentRules(selfSettings), true);
assert.equal(settings.hasActiveAccountScopedRules({
  rules: [{
    recipientType: "self",
    accountEmail: "work@example.com"
  }]
}), true);
assert.equal(settings.hasActiveAccountDependentRules({
  enabled: false,
  rules: [{ recipientType: "self" }]
}), false);
// UTF-8 quota accounting matters for non-ASCII recipient settings.
assert.equal(settings.jsonByteLength("é🙂"), 8);
process.stdout.write("settings tests ok\n");
