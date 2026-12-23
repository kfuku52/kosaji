const assert = require("node:assert/strict");
const test = require("node:test");

const diagnostics = require("../src/diagnostics.js");
const guard = require("../src/guard-core.js");
const copyRules = Object.freeze({
  SETTINGS_KEY: "copyRulesForGmailSettings",
  DEFAULT_SETTINGS: Object.freeze({ enabled: true, rules: Object.freeze([]) }),
  normalizeSettings(value) {
    const source = value && typeof value === "object" ? value : this.DEFAULT_SETTINGS;
    return {
      enabled: source.enabled !== false,
      rules: Array.isArray(source.rules) ? source.rules : []
    };
  }
});

function createChromeApi({ responses = {}, stored = {} } = {}) {
  const sentMessages = [];
  const runtime = {
    lastError: null,
    getManifest() {
      return { version: "1.2.3" };
    }
  };

  return {
    api: {
      runtime,
      i18n: {
        getUILanguage() {
          return "ja-JP";
        }
      },
      storage: {
        sync: {
          get(_keys, callback) {
            callback(stored);
          }
        }
      },
      tabs: {
        query(_queryInfo, callback) {
          callback([{ id: 1 }, { id: 2 }, { id: 3 }, { id: "invalid" }]);
        },
        sendMessage(tabId, message, callback) {
          sentMessages.push({ tabId, message });
          callback(responses[tabId]);
        }
      }
    },
    sentMessages
  };
}

test("diagnostic reports contain support state but exclude sensitive values", () => {
  const report = diagnostics.createReport({
    generatedAt: "2026-07-15T12:00:00.000Z",
    version: "1.2.3",
    uiLocale: "ja-JP",
    settings: {
      inboxGuard: true,
      replyView: false,
      copyRules: true,
      recipient: "person@example.com",
      subject: "private subject"
    },
    gmail: {
      collectionStatus: "available",
      states: [
        {
          inboxGuard: "active",
          replyView: "disabled",
          copyRules: "active",
          gmailAccountDetection: "found",
          url: "https://mail.google.com/mail/u/0/#inbox"
        },
        {
          inboxGuard: "limited",
          replyView: "active",
          copyRules: "unknown",
          gmailAccountDetection: "ambiguous"
        }
      ]
    }
  });

  assert.match(report, /Extension version: 1\.2\.3/);
  assert.match(report, /UI locale: ja-JP/);
  assert.match(report, /Inbox Guard: on/);
  assert.match(report, /Reply View: off/);
  assert.match(report, /Responsive Gmail tabs: 2/);
  assert.match(report, /Inbox Guard: active \(1\), limited \(1\)/);
  assert.match(report, /Gmail account detection: found \(1\), ambiguous \(1\)/);
  assert.doesNotMatch(report, /person@example\.com|private subject|mail\.google\.com/);
  assert.match(report, /No email addresses, message content, subjects, tab URLs, or rule values/);
});

test("Gmail state collection contacts tabs without copying tab metadata", async () => {
  const validResponse = {
    source: diagnostics.RESPONSE_SOURCE,
    inboxGuard: "active",
    replyView: "limited",
    copyRules: "disabled",
    gmailAccountDetection: "found",
    url: "https://mail.google.com/private"
  };
  const runtime = createChromeApi({
    responses: {
      1: validResponse,
      2: { source: "another-extension", inboxGuard: "active" },
      3: {
        source: diagnostics.RESPONSE_SOURCE,
        inboxGuard: "unexpected",
        replyView: "active",
        copyRules: "active",
        gmailAccountDetection: "unexpected"
      }
    }
  });

  const result = await diagnostics.collectGmailStates(runtime.api);

  assert.equal(result.collectionStatus, "available");
  assert.deepEqual(result.states, [
    {
      inboxGuard: "active",
      replyView: "limited",
      replySubject: "unknown",
      copyRules: "disabled",
      gmailAccountDetection: "found"
    },
    {
      inboxGuard: "unknown",
      replyView: "active",
      replySubject: "unknown",
      copyRules: "active",
      gmailAccountDetection: "unknown"
    }
  ]);
  assert.deepEqual(runtime.sentMessages, [
    { tabId: 1, message: { type: diagnostics.MESSAGE_TYPE } },
    { tabId: 2, message: { type: diagnostics.MESSAGE_TYPE } },
    { tabId: 3, message: { type: diagnostics.MESSAGE_TYPE } }
  ]);
  assert.equal(Object.hasOwn(result.states[0], "url"), false);
});

test("stored settings expose only module enablement", async () => {
  const runtime = createChromeApi({
    stored: {
      [guard.STORAGE_KEY]: {
        ...guard.DEFAULT_OPTIONS,
        enabled: false,
        autoExpandQuotedText: true,
        protectedSenders: ["boss@example.com"]
      },
      [copyRules.SETTINGS_KEY]: {
        ...copyRules.DEFAULT_SETTINGS,
        enabled: true,
        rules: [{ mode: "bcc", recipient: "person@example.com", enabled: true }]
      }
    }
  });

  const settings = await diagnostics.readStoredSettings(runtime.api, guard, copyRules);

  assert.deepEqual(settings, {
    inboxGuard: false,
    replyView: true,
    quotedText: true,
    replySubject: true,
    copyRules: true
  });
  assert.equal(JSON.stringify(settings).includes("@example.com"), false);
});

test("complete report collection includes manifest and locale metadata", async () => {
  const runtime = createChromeApi({
    stored: {
      [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS,
      [copyRules.SETTINGS_KEY]: copyRules.DEFAULT_SETTINGS
    },
    responses: {
      1: {
        source: diagnostics.RESPONSE_SOURCE,
        inboxGuard: "active",
        replyView: "active",
        copyRules: "active",
        gmailAccountDetection: "found"
      }
    }
  });

  const report = await diagnostics.collectReport({
    chromeApi: runtime.api,
    guardApi: guard,
    copyRulesApi: copyRules,
    now() {
      return new Date("2026-07-15T12:00:00.000Z");
    }
  });

  assert.match(report, /Generated: 2026-07-15T12:00:00\.000Z/);
  assert.match(report, /Extension version: 1\.2\.3/);
  assert.match(report, /UI locale: ja-JP/);
  assert.match(report, /Responsive Gmail tabs: 1/);
});

test("diagnostics distinguish quote expansion and subject display without reporting subject text", async () => {
  const runtime = createChromeApi({ stored: {
    [guard.STORAGE_KEY]: { autoExpandQuotedText: false, autoEditReplySubject: true }
  } });
  const settings = await diagnostics.readStoredSettings(runtime.api, guard, copyRules);
  assert.equal(settings.replyView, true);
  assert.equal(settings.quotedText, false);
  assert.equal(settings.replySubject, true);
  const report = diagnostics.createReport({ settings });
  assert.match(report, /Quoted text: off/);
  assert.match(report, /Reply subject: on/);
  assert.equal(diagnostics.normalizeGmailResponse({
    source: diagnostics.RESPONSE_SOURCE, replySubject: "private subject text"
  }).replySubject, "unknown");
});

test("diagnostic copy uses the clipboard and falls back to selected preview text", async () => {
  const clipboardWrites = [];
  const selected = [];
  const executed = [];

  assert.equal(await diagnostics.copyText(
    "report",
    {
      clipboard: {
        async writeText(value) {
          clipboardWrites.push(value);
        }
      }
    },
    null,
    null
  ), true);
  assert.deepEqual(clipboardWrites, ["report"]);

  assert.equal(await diagnostics.copyText(
    "fallback",
    {},
    {
      execCommand(command) {
        executed.push(command);
        return true;
      }
    },
    {
      select() {
        selected.push(true);
      }
    }
  ), true);
  assert.deepEqual(selected, [true]);
  assert.deepEqual(executed, ["copy"]);
});

test("diagnostics degrade safely when Chrome APIs are unavailable", async () => {
  assert.deepEqual(await diagnostics.collectGmailStates(null), {
    collectionStatus: "unavailable",
    states: []
  });
  assert.deepEqual(await diagnostics.readStoredSettings(null, null, null), {
    inboxGuard: null,
    replyView: null,
    quotedText: null,
    replySubject: null,
    copyRules: null
  });

  const report = await diagnostics.collectReport({ chromeApi: null });
  assert.match(report, /Extension version: unknown/);
  assert.match(report, /Collection: unavailable/);
  assert.match(report, /Responsive Gmail tabs: 0/);
});
