const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const guard = require("../src/guard-core.js");
const senderStorage = require("../src/sender-rules-storage.js");

const root = path.resolve(__dirname, "..");

function readText(filePath) {
  return fs.readFileSync(path.join(root, filePath), "utf8");
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function createElement(id, initial = {}) {
  return Object.assign({
    id,
    checked: false,
    disabled: false,
    textContent: "",
    listeners: {},
    addEventListener(type, callback) {
      this.listeners[type] = callback;
    }
  }, initial);
}

function runPopup(options = {}) {
  const pendingGets = [];
  const pendingSets = [];
  const pendingSetCallbacks = [];
  const createdTabs = [];
  const openedWindows = [];
  let getCallCount = 0;
  const elements = {
    "open-options": createElement("open-options"),
    "options-status": createElement("options-status"),
    enabled: createElement("enabled", { disabled: true }),
    status: createElement("status", { textContent: "Loading settings..." }),
    "reply-view-enabled": createElement("reply-view-enabled", { disabled: true }),
    "reply-view-status": createElement("reply-view-status", { textContent: "Loading settings..." }),
    "reply-subject-enabled": createElement("reply-subject-enabled", { disabled: true }),
    "reply-subject-status": createElement("reply-subject-status", { textContent: "Loading settings..." }),
    "copy-rules-enabled": createElement("copy-rules-enabled", { disabled: true }),
    "copy-rules-status": createElement("copy-rules-status", { textContent: "Loading settings..." })
  };

  const context = {
    document: {
      getElementById(id) {
        if (options.missingElementIds && options.missingElementIds.includes(id)) {
          return null;
        }

        return elements[id] || null;
      }
    },
    window: {
      closed: false,
      close() {
        if (options.throwOnWindowClose) {
          throw new Error("window close failed");
        }

        this.closed = true;
      }
    },
    KosajiInboxGuard: options.api || guard,
    KosajiSenderRulesStorage: options.senderStorage,
    open(url, target, features) {
      openedWindows.push({ url, target, features });
      return {};
    },
    chrome: {
      runtime: {
        lastError: null,
        openedOptions: false,
        openOptionsPage() {
          if (options.throwOnOpenOptionsPage) {
            throw new Error("open options failed");
          }

          this.openedOptions = true;
        }
      }
    }
  };

  if (!options.noTabsCreate) {
    context.chrome.tabs = {
      create(createOptions) {
        createdTabs.push(createOptions);
      }
    };
  }

  const syncStorage = {};

  syncStorage.get = function get(key, callback) {
    getCallCount += 1;

    if (options.throwOnGet || options.throwOnGetOnCall === getCallCount) {
      throw new Error("storage get failed");
    }

    pendingGets.push({ key, callback });
  };

  syncStorage.set = function set(value, callback) {
    if (options.throwOnSet) {
      throw new Error("storage set failed");
    }

    pendingSets.push(value);
    if (options.deferSetCallbacks) {
      pendingSetCallbacks.push(callback);
    } else {
      callback();
    }
  };

  context.chrome.storage = {
    sync: syncStorage
  };

  if (options.lastError) {
    context.chrome.runtime.lastError = options.lastError;
  }

  context.globalThis = context;
  vm.createContext(context);
  runSource("src/copy-rules/settings.js", context);
  runSource("src/popup.js", context);

  return {
    context,
    elements,
    pendingGets,
    pendingSets,
    pendingSetCallbacks,
    createdTabs,
    openedWindows
  };
}

test("popup starts the quick toggle disabled until settings load", () => {
  const html = readText("src/popup.html");
  const runtime = runPopup();
  const copyRulesStorageKey = runtime.context.KosajiCopyRules.SETTINGS_KEY;

  assert.match(html, /<input id="enabled" type="checkbox" disabled>/);
  assert.match(html, /<input id="reply-view-enabled" type="checkbox" disabled>/);
  assert.match(html, /<input id="copy-rules-enabled" type="checkbox" disabled>/);
  assert.match(html, /href="options\.html#copy-rules"/);
  assert.match(html, /src="copy-rules\/settings\.js"/);
  assert.equal(runtime.elements.enabled.disabled, true);
  assert.equal(runtime.elements["reply-view-enabled"].disabled, true);
  assert.equal(runtime.elements["copy-rules-enabled"].disabled, true);
  assert.equal(runtime.pendingGets.length, 1);
  assert.deepEqual(plain(runtime.pendingGets[0].key), [guard.STORAGE_KEY, copyRulesStorageKey]);

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: {
      enabled: true,
      autoExpandQuotedText: false
    },
    [copyRulesStorageKey]: {
      enabled: true
    }
  });

  assert.equal(runtime.elements.enabled.checked, true);
  assert.equal(runtime.elements.enabled.disabled, false);
  assert.equal(runtime.elements.status.textContent, "On");
  assert.equal(runtime.elements["reply-view-enabled"].checked, false);
  assert.equal(runtime.elements["reply-view-enabled"].disabled, false);
  assert.equal(runtime.elements["reply-view-status"].textContent, "Off");
  assert.equal(runtime.elements["copy-rules-enabled"].checked, true);
  assert.equal(runtime.elements["copy-rules-enabled"].disabled, false);
  assert.equal(runtime.elements["copy-rules-status"].textContent, "On");
});

test("popup exits quietly when required DOM elements are missing", () => {
  for (const missingElementId of [
    "open-options",
    "enabled",
    "status",
    "reply-view-enabled",
    "reply-view-status",
    "reply-subject-enabled",
    "reply-subject-status",
    "copy-rules-enabled",
    "copy-rules-status"
  ]) {
    assert.doesNotThrow(() => {
      const runtime = runPopup({ missingElementIds: [missingElementId] });

      assert.equal(runtime.pendingGets.length, 0);
      assert.equal(runtime.elements.enabled.listeners.change, undefined);
      assert.equal(runtime.elements["open-options"].listeners.click, undefined);
    }, missingElementId);
  }
});

test("popup waits for the settings page to open before closing", async () => {
  const runtime = runPopup();
  const opened = Promise.withResolvers();
  runtime.context.chrome.runtime.openOptionsPage = () => opened.promise;
  const click = runtime.elements["open-options"].listeners.click();
  assert.equal(runtime.elements["open-options"].disabled, true);
  assert.equal(runtime.context.window.closed, false);
  opened.resolve();
  await click;
  assert.equal(runtime.context.window.closed, true);
});

test("popup reports shortcut failures separately and preserves the Inbox Guard status", async () => {
  for (const options of [
    { throwOnOpenOptionsPage: true },
    { rejectOpen: true },
    { missingOpen: true },
    { throwOnWindowClose: true }
  ]) {
    const runtime = runPopup(options);
    runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: { enabled: true } });
    if (options.rejectOpen) runtime.context.chrome.runtime.openOptionsPage = async () => { throw new Error("Failed"); };
    if (options.missingOpen) delete runtime.context.chrome.runtime.openOptionsPage;
    await runtime.elements["open-options"].listeners.click();
    assert.equal(runtime.elements["options-status"].textContent, "Could not open options");
    assert.equal(runtime.elements.status.textContent, "On");
    assert.equal(runtime.elements["open-options"].disabled, false);
    assert.equal(runtime.context.window.closed, false);
  }
});

test("popup keeps the quick toggle disabled when settings cannot load", () => {
  const runtime = runPopup({ lastError: { message: "storage unavailable" } });

  runtime.pendingGets.shift().callback({});

  assert.equal(runtime.elements.enabled.disabled, true);
  assert.equal(runtime.elements.status.textContent, "Could not load settings");
});

test("popup keeps the quick toggle disabled when settings load throws", () => {
  const runtime = runPopup({ throwOnGet: true });

  assert.equal(runtime.pendingGets.length, 0);
  assert.equal(runtime.elements.enabled.disabled, true);
  assert.equal(runtime.elements.status.textContent, "Could not load settings");
});

test("popup ignores quick toggle changes before settings load", () => {
  const runtime = runPopup();

  runtime.elements.enabled.checked = true;
  runtime.elements.enabled.listeners.change();

  assert.equal(runtime.pendingGets.length, 1);
  assert.equal(runtime.pendingSets.length, 0);
  assert.equal(runtime.elements.enabled.disabled, true);
  assert.equal(runtime.elements.status.textContent, "Loading settings...");
});

test("popup quick toggle preserves existing detailed settings", () => {
  const runtime = runPopup();
  const storedOptions = {
    enabled: true,
    confirmUnreadDeletes: true,
    confirmAttachmentDeletes: true,
    requireSecondClickDeletes: true,
    secondClickWindowMs: 4200,
    rapidDeleteGuard: true,
    rapidDeleteThreshold: 4,
    rapidDeleteWindowMs: 30000,
    senderRulesEnabled: true,
    trustedSenders: ["newsletter@example.com"],
    protectedSenders: ["boss@example.com"]
  };

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  runtime.elements.enabled.checked = false;
  runtime.elements.enabled.listeners.change();

  assert.equal(runtime.elements.enabled.disabled, true);
  assert.equal(runtime.elements.status.textContent, "Saving...");
  assert.equal(runtime.pendingGets.length, 1);

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  assert.equal(runtime.pendingSets.length, 1);
  assert.deepEqual(runtime.pendingSets[0][guard.STORAGE_KEY], Object.assign({}, guard.mergeOptions(storedOptions), {
    enabled: false
  }));
  assert.equal(runtime.elements.enabled.disabled, false);
  assert.equal(runtime.elements.status.textContent, "Off");
});

test("partial sender sync does not disable independently stored Copy Rules", () => {
  const runtime = runPopup({ senderStorage });
  const { entries, index } = senderStorage.buildEntries({ enabled: true, protectedSenders: ["owner@example.test"] });
  delete entries[index.fields.protectedSenders[0]];
  runtime.pendingGets.shift().callback({ ...entries, copyRulesForGmailSettings: { enabled: true } });
  assert.equal(runtime.elements.enabled.disabled, true);
  assert.equal(runtime.elements.status.textContent, "Could not load settings");
  assert.equal(runtime.elements["copy-rules-enabled"].disabled, false);
  assert.equal(runtime.elements["copy-rules-enabled"].checked, true);
});

test("quick controls validate the latest generation but never publish sender chunks or an index", () => {
  for (const sharded of [true, false]) {
    const runtime = runPopup({ senderStorage });
    const saved = { enabled: true, trustedSenders: ["owner@example.test"], protectedSenders: [] };
    const stored = sharded ? senderStorage.buildEntries(saved).entries : { [guard.STORAGE_KEY]: saved };
    runtime.pendingGets.shift().callback(stored);
    stored[guard.STORAGE_KEY] = { ...stored[guard.STORAGE_KEY], autoExpandQuotedText: false, futureField: 12 };
    runtime.elements.enabled.checked = false;
    runtime.elements.enabled.listeners.change();
    runtime.pendingGets.shift().callback(stored);
    assert.equal(runtime.pendingGets.length, 0);
    assert.equal(runtime.pendingSets.length, 1);
    assert.deepEqual(plain(runtime.pendingSets[0]), {
      [guard.STORAGE_KEY]: { ...stored[guard.STORAGE_KEY], enabled: false }
    });
    assert.equal(runtime.elements["reply-view-enabled"].checked, false);
    const after = senderStorage.readStoredOptions({ ...stored, ...runtime.pendingSets[0] });
    assert.deepEqual(after.trustedSenders, saved.trustedSenders);
  }
});

test("quick controls roll back when a referenced sender chunk is missing during sync", () => {
  const runtime = runPopup({ senderStorage });
  const { entries, index } = senderStorage.buildEntries({ enabled: true, protectedSenders: ["owner@example.test"] });
  runtime.pendingGets.shift().callback(entries);
  runtime.elements.enabled.checked = false;
  runtime.elements.enabled.listeners.change();
  delete entries[index.fields.protectedSenders[0]];
  runtime.pendingGets.shift().callback(entries);
  assert.equal(runtime.pendingSets.length, 0);
  assert.equal(runtime.elements.enabled.checked, true);
  assert.equal(runtime.elements.status.textContent, "Could not load settings");
});

test("popup Reply View toggle preserves the other Kosaji settings", () => {
  const runtime = runPopup();
  const storedOptions = {
    enabled: false,
    autoExpandQuotedText: false,
    confirmUnreadDeletes: true,
    requireSecondClickDeletes: true,
    trustedSenders: ["newsletter@example.com"]
  };

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  runtime.elements["reply-view-enabled"].checked = true;
  runtime.elements["reply-view-enabled"].listeners.change();

  assert.equal(runtime.elements["reply-view-enabled"].disabled, true);
  assert.equal(runtime.elements["reply-view-status"].textContent, "Saving...");
  assert.equal(runtime.pendingGets.length, 1);

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  assert.deepEqual(runtime.pendingSets[0][guard.STORAGE_KEY], Object.assign({}, guard.mergeOptions(storedOptions), {
    autoExpandQuotedText: true
  }));
  assert.equal(runtime.elements.enabled.checked, false);
  assert.equal(runtime.elements["reply-view-enabled"].checked, true);
  assert.equal(runtime.elements["reply-view-enabled"].disabled, false);
  assert.equal(runtime.elements["reply-view-status"].textContent, "On");
});

test("popup Copy Rules toggle preserves configured recipients", () => {
  const runtime = runPopup();
  const copyRulesApi = runtime.context.KosajiCopyRules;
  const storedCopyRules = {
    enabled: true,
    guardBeforeSend: true,
    showStatus: false,
    rules: [{
      id: "rule-1",
      enabled: true,
      mode: "bcc",
      recipient: "archive@example.com"
    }]
  };

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: {
      enabled: true
    },
    [copyRulesApi.SETTINGS_KEY]: storedCopyRules
  });

  runtime.elements["copy-rules-enabled"].checked = false;
  runtime.elements["copy-rules-enabled"].listeners.change();

  assert.equal(runtime.elements["copy-rules-enabled"].disabled, true);
  assert.equal(runtime.elements["copy-rules-status"].textContent, "Saving...");
  assert.equal(runtime.pendingGets.length, 1);

  runtime.pendingGets.shift().callback({
    [copyRulesApi.SETTINGS_KEY]: storedCopyRules
  });

  const expected = copyRulesApi.normalizeSettings(storedCopyRules);
  expected.enabled = false;
  assert.deepEqual(runtime.pendingSets[0][copyRulesApi.SETTINGS_KEY], expected);
  assert.equal(runtime.elements["copy-rules-enabled"].checked, false);
  assert.equal(runtime.elements["copy-rules-enabled"].disabled, false);
  assert.equal(runtime.elements["copy-rules-status"].textContent, "Off");
});

test("popup reply subject toggle defaults on, preserves quotes and rolls back failed saves", () => {
  const runtime = runPopup({ deferSetCallbacks: true });
  const storedOptions = { enabled: false, autoExpandQuotedText: false, confirmUnreadDeletes: true };
  runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: storedOptions });
  assert.equal(runtime.elements["reply-subject-enabled"].checked, true);
  runtime.elements["reply-subject-enabled"].checked = false;
  runtime.elements["reply-subject-enabled"].listeners.change();
  runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: storedOptions });
  assert.equal(runtime.pendingSets[0][guard.STORAGE_KEY].autoEditReplySubject, false);
  assert.equal(runtime.pendingSets[0][guard.STORAGE_KEY].autoExpandQuotedText, false);
  assert.equal(runtime.pendingSets[0][guard.STORAGE_KEY].confirmUnreadDeletes, true);
  assert.equal(runtime.elements["reply-view-enabled"].disabled, true);
  runtime.context.chrome.runtime.lastError = { message: "save failed" };
  runtime.pendingSetCallbacks.shift()();
  assert.equal(runtime.elements["reply-subject-enabled"].checked, true);
  assert.equal(runtime.elements["reply-subject-enabled"].disabled, false);
  assert.equal(runtime.elements["reply-subject-status"].textContent, "Could not save settings");
});

test("popup reply subject opt-out survives quote-toggle changes", () => {
  const runtime = runPopup();
  const storedOptions = { autoEditReplySubject: false, autoExpandQuotedText: false };
  runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: storedOptions });
  runtime.elements["reply-view-enabled"].checked = true;
  runtime.elements["reply-view-enabled"].listeners.change();
  runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: storedOptions });
  assert.equal(runtime.pendingSets[0][guard.STORAGE_KEY].autoEditReplySubject, false);
  assert.equal(runtime.elements["reply-subject-enabled"].checked, false);
  assert.equal(runtime.elements["reply-subject-status"].textContent, "Off");
});

test("popup ignores duplicate quick toggle writes while a save is pending", () => {
  const runtime = runPopup({ deferSetCallbacks: true });
  const storedOptions = {
    enabled: true,
    confirmUnreadDeletes: true
  };

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  runtime.elements.enabled.checked = false;
  runtime.elements.enabled.listeners.change();

  assert.equal(runtime.pendingGets.length, 1);
  assert.equal(runtime.elements.enabled.disabled, true);
  assert.equal(runtime.elements.status.textContent, "Saving...");

  runtime.elements.enabled.checked = true;
  runtime.elements.enabled.listeners.change();

  assert.equal(runtime.pendingGets.length, 1);
  assert.equal(runtime.elements.enabled.checked, true);
  assert.equal(runtime.pendingSets.length, 0);

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  assert.equal(runtime.pendingSets.length, 1);
  assert.deepEqual(runtime.pendingSets[0][guard.STORAGE_KEY], Object.assign({}, guard.mergeOptions(storedOptions), {
    enabled: false
  }));

  runtime.elements.enabled.checked = true;
  runtime.elements.enabled.listeners.change();

  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.elements.enabled.checked, true);

  runtime.pendingSetCallbacks.shift()();

  assert.equal(runtime.elements.enabled.checked, false);
  assert.equal(runtime.elements.enabled.disabled, false);
  assert.equal(runtime.elements.status.textContent, "Off");
});

test("popup restores last known state when toggle reload fails", () => {
  const runtime = runPopup();

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: {
      enabled: true
    }
  });

  runtime.elements.enabled.checked = false;
  runtime.elements.enabled.listeners.change();
  runtime.context.chrome.runtime.lastError = { message: "storage unavailable" };
  runtime.pendingGets.shift().callback({});

  assert.equal(runtime.elements.enabled.checked, true);
  assert.equal(runtime.elements.enabled.disabled, false);
  assert.equal(runtime.elements.status.textContent, "Could not load settings");
  assert.equal(runtime.pendingSets.length, 0);
});

test("popup restores last known state when toggle reload throws", () => {
  const runtime = runPopup({ throwOnGetOnCall: 2 });

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: {
      enabled: true
    }
  });

  runtime.elements.enabled.checked = false;
  runtime.elements.enabled.listeners.change();

  assert.equal(runtime.elements.enabled.checked, true);
  assert.equal(runtime.elements.enabled.disabled, false);
  assert.equal(runtime.elements.status.textContent, "Could not load settings");
  assert.equal(runtime.pendingSets.length, 0);
});

test("popup restores last known state when toggle save fails", () => {
  const runtime = runPopup({ deferSetCallbacks: true });
  const storedOptions = {
    enabled: false,
    confirmUnreadDeletes: true
  };

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  runtime.elements.enabled.checked = true;
  runtime.elements.enabled.listeners.change();
  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.pendingSetCallbacks.length, 1);
  assert.deepEqual(runtime.pendingSets[0][guard.STORAGE_KEY], Object.assign({}, guard.mergeOptions(storedOptions), {
    enabled: true
  }));
  assert.equal(runtime.elements.enabled.disabled, true);

  runtime.context.chrome.runtime.lastError = { message: "write failed" };
  runtime.pendingSetCallbacks.shift()();

  assert.equal(runtime.elements.enabled.checked, false);
  assert.equal(runtime.elements.enabled.disabled, false);
  assert.equal(runtime.elements.status.textContent, "Could not save settings");
});

test("popup restores last known state when toggle save throws", () => {
  const runtime = runPopup({ throwOnSet: true });
  const storedOptions = {
    enabled: false,
    confirmUnreadDeletes: true
  };

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  runtime.elements.enabled.checked = true;
  runtime.elements.enabled.listeners.change();
  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  assert.equal(runtime.pendingSets.length, 0);
  assert.equal(runtime.elements.enabled.checked, false);
  assert.equal(runtime.elements.enabled.disabled, false);
  assert.equal(runtime.elements.status.textContent, "Could not save settings");
});
