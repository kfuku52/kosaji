const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");

const guard = require("../src/guard-core.js");
const senderStorage = require("../src/sender-rules-storage.js");

const expectedBooleanFields = [
  "enabled",
  "guardListShifts",
  "guardUntilPointerMovesAfterInsertion",
  "holdNewRowsUntilLoaded",
  "autoExpandQuotedText",
  "autoEditReplySubject",
  "confirmListDeletes",
  "confirmUnreadDeletes",
  "confirmStarredImportantDeletes",
  "confirmAttachmentDeletes",
  "requireSecondClickDeletes",
  "rapidDeleteGuard",
  "senderRulesEnabled"
];
const expectedNumberFields = [
  "recentInsertionBlockMs",
  "recentRemovalBlockMs",
  "secondClickWindowMs",
  "rapidDeleteThreshold",
  "rapidDeleteWindowMs"
];
const expectedListFields = [
  "trustedSenders",
  "protectedSenders"
];

function createClassList() {
  const classes = new Set();

  return {
    classes,
    toggle(className, force) {
      if (force) {
        classes.add(className);
      } else {
        classes.delete(className);
      }
    }
  };
}

function createElement(id, initial = {}) {
  const label = {
    classList: createClassList()
  };

  return Object.assign({
    id,
    checked: false,
    value: "",
    disabled: false,
    textContent: "",
    listeners: {},
    addEventListener(type, callback) {
      this.listeners[type] = callback;
    },
    closest(selector) {
      return selector === "label" ? label : null;
    },
    label
  }, initial);
}

function changeDependentField(runtime, id) {
  runtime.elements[id].listeners.change();
}

function runOptionsPage(options = {}) {
  const pendingGets = [];
  const pendingSets = [];
  const pendingSetCallbacks = [];
  const createdTabs = [];
  const openedWindows = [];
  const windowListeners = {};
  const timers = [];
  const storageChangeListeners = [];
  let nextTimerId = 1;
  const elements = {
    "options-form": createElement("options-form"),
    save: createElement("save"),
    status: createElement("status"),
    reset: createElement("reset"),
    "copy-diagnostics": createElement("copy-diagnostics"),
    "diagnostics-status": createElement("diagnostics-status"),
    "diagnostics-output": createElement("diagnostics-output", {
      hidden: true,
      select() {}
    })
  };

  expectedBooleanFields.forEach((field) => {
    elements[field] = createElement(field);
  });
  expectedNumberFields.forEach((field) => {
    elements[field] = createElement(field);
  });
  expectedListFields.forEach((field) => {
    elements[field] = createElement(field);
  });

  const context = {
    document: {
      getElementById(id) {
        return elements[id] || null;
      }
    },
    setTimeout(callback, delay) {
      const timer = {
        id: nextTimerId,
        callback,
        delay,
        cleared: false
      };

      nextTimerId += 1;
      timers.push(timer);
      return timer.id;
    },
    clearTimeout(id) {
      const timer = timers.find((candidate) => candidate.id === id);

      if (timer) {
        timer.cleared = true;
      }
    },
    addEventListener(type, callback) {
      windowListeners[type] = callback;
    },
    KosajiInboxGuard: options.api || (options.noApi ? undefined : guard),
    KosajiSenderRulesStorage: options.senderStorage,
    KosajiDiagnostics: options.diagnosticsApi
  };

  if (!options.noWindowOpen) {
    context.open = function open(url, target, features) {
      openedWindows.push({ url, target, features });
    };
  }

  if (!options.noChrome) {
    context.chrome = {
      runtime: {
        lastError: null
      }
    };

    if (!options.noTabsApi) {
      context.chrome.tabs = {
        create(properties) {
          if (options.throwOnTabsCreate) {
            throw new Error("tabs create failed");
          }

          createdTabs.push(properties);
        }
      };
    }

    if (options.noStorageSync) {
      context.chrome.storage = {};
    } else {
      const syncStorage = {};

      syncStorage.get = function get(key, callback) {
        if (options.throwOnGet) {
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
        sync: syncStorage,
        onChanged: {
          addListener(listener) {
            storageChangeListeners.push(listener);
          }
        }
      };
    }
  }

  context.globalThis = context;
  vm.createContext(context);
  runSource("src/storage-change-guard.js", context);
  runSource("src/options.js", context);

  return {
    elements,
    pendingGets,
    pendingSets,
    pendingSetCallbacks,
    createdTabs,
    openedWindows,
    windowListeners,
    timers,
    storageChangeListeners,
    context
  };
}

test("options page blocks stale local writes after an external settings change", () => {
  const runtime = runOptionsPage();
  runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS });
  runtime.elements.confirmListDeletes.checked = !guard.DEFAULT_OPTIONS.confirmListDeletes;
  runtime.elements["options-form"].listeners.input({ target: runtime.elements.confirmListDeletes });

  runtime.storageChangeListeners[0]({
    [guard.STORAGE_KEY]: { newValue: { ...guard.DEFAULT_OPTIONS, enabled: false } }
  }, "sync");

  assertOptionsUnavailable(runtime, "Settings changed in another tab. Reload this page before editing again.");
  assert.equal(runtime.pendingSets.length, 0);
});

test("options page preserves edits made while reloading synced sender rules", () => {
  const runtime = runOptionsPage({ senderStorage });
  runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS });

  runtime.storageChangeListeners[0]({
    [guard.STORAGE_KEY]: { newValue: { ...guard.DEFAULT_OPTIONS, enabled: false } }
  }, "sync");
  const reload = runtime.pendingGets.shift();
  runtime.elements.trustedSenders.value = "new@example.com";
  runtime.elements["options-form"].listeners.input({ target: runtime.elements.trustedSenders });

  reload.callback({ [guard.STORAGE_KEY]: { ...guard.DEFAULT_OPTIONS, enabled: false } });

  assert.equal(runtime.elements.trustedSenders.value, "new@example.com");
  assertOptionsUnavailable(runtime, "Settings changed in another tab. Reload this page before editing again.");
  assert.equal(runtime.pendingSets.length, 0);
});

test("options page ignores stale sync reloads and preserves later conflicts", () => {
  const runtime = runOptionsPage({ senderStorage });
  const initialLoad = runtime.pendingGets.shift();
  const olderOptions = { ...guard.DEFAULT_OPTIONS, enabled: false };
  const newerOptions = { ...guard.DEFAULT_OPTIONS, trustedSenders: ["latest@example.com"] };
  const notify = (options) => runtime.storageChangeListeners[0]({
    [guard.STORAGE_KEY]: { newValue: options }
  }, "sync");

  notify(olderOptions);
  const olderLoad = runtime.pendingGets.shift();
  notify(newerOptions);
  runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: newerOptions });
  olderLoad.callback({ [guard.STORAGE_KEY]: olderOptions });
  initialLoad.callback({ [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS });
  assert.equal(runtime.elements.enabled.checked, true);
  assert.equal(runtime.elements.trustedSenders.value, "latest@example.com");
  assert.equal(runtime.elements.save.disabled, false);

  notify(olderOptions);
  const pendingReload = runtime.pendingGets.shift();
  runtime.elements.trustedSenders.value = "local@example.com";
  runtime.elements["options-form"].listeners.input({ target: runtime.elements.trustedSenders });
  notify(newerOptions);
  pendingReload.callback({ [guard.STORAGE_KEY]: olderOptions });
  assert.equal(runtime.elements.trustedSenders.value, "local@example.com");
  assertOptionsUnavailable(runtime, "Settings changed in another tab. Reload this page before editing again.");
});

test("guard save and reset stop when the final sync read sees newer settings before the change event", () => {
  for (const action of ["save", "reset"]) {
    const runtime = runOptionsPage({ senderStorage });
    const original = { ...guard.DEFAULT_OPTIONS, trustedSenders: ["original@example.test"] };
    runtime.pendingGets.shift().callback(senderStorage.buildEntries(original).entries);
    runtime.elements.trustedSenders.value = "unsaved@example.test";
    runtime.elements["options-form"].listeners.input({ target: runtime.elements.trustedSenders });
    if (action === "save") runtime.elements["options-form"].listeners.submit({ preventDefault() {} });
    else runtime.elements.reset.listeners.click();
    const newer = { ...original, protectedSenders: ["new@example.test"] };
    runtime.pendingGets.shift().callback(senderStorage.buildEntries(newer).entries);
    assert.equal(runtime.pendingSets.length, 0, action);
    assert.equal(runtime.elements.trustedSenders.value, "unsaved@example.test");
    assertOptionsUnavailable(runtime, "Settings changed in another tab. Reload this page before editing again.");
  }
});

test("options page notices settings changed elsewhere before a save finishes", () => {
  const runtime = runOptionsPage({ senderStorage, deferSetCallbacks: true });
  runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS });
  runtime.elements.confirmListDeletes.checked = true;
  runtime.elements["options-form"].listeners.change({ target: { type: "checkbox" } });
  runtime.timers.filter((timer) => !timer.cleared).at(-1).callback();
  runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS });
  const ownWrite = runtime.pendingSets[0];
  const notify = (entries) => runtime.storageChangeListeners[0](Object.fromEntries(
    Object.entries(entries).map(([key, newValue]) => [key, { newValue }])
  ), "sync");
  notify(ownWrite);
  const external = senderStorage.buildEntries({
    ...guard.DEFAULT_OPTIONS, enabled: false, trustedSenders: ["external@example.com"]
  }, "currentv1").entries;
  notify(external);
  runtime.pendingSetCallbacks.shift()();
  runtime.pendingGets.splice(0).forEach(({ callback }) => callback(external));

  assert.equal(runtime.elements.enabled.checked, false);
  assert.equal(runtime.elements.trustedSenders.value, "external@example.com");
  assert.equal(runtime.pendingSets.length, 1);
});

test("options page checks deferred writes before saving newer local edits", () => {
  for (const externalWrite of [false, true]) {
    const runtime = runOptionsPage({ senderStorage, deferSetCallbacks: true });
    runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS });
    runtime.elements.confirmListDeletes.checked = true;
    runtime.elements["options-form"].listeners.change({ target: { type: "checkbox" } });
    const firstSaveTimer = runtime.timers.filter((timer) => !timer.cleared).at(-1);
    firstSaveTimer.cleared = true;
    firstSaveTimer.callback();
    runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS });
    const ownWrite = runtime.pendingSets[0];
    runtime.storageChangeListeners[0]({
      [guard.STORAGE_KEY]: { newValue: ownWrite[guard.STORAGE_KEY] }
    }, "sync");
    runtime.elements.trustedSenders.value = "local@example.com";
    runtime.elements["options-form"].listeners.input({ target: runtime.elements.trustedSenders });
    runtime.pendingSetCallbacks.shift()();
    const reload = runtime.pendingGets.shift();

    runtime.elements["options-form"].listeners.submit({ preventDefault() {} });
    assert.equal(runtime.pendingSets.length, 1);
    assert.equal(runtime.pendingGets.length, 0);
    const stored = externalWrite
      ? senderStorage.buildEntries({ ...guard.DEFAULT_OPTIONS, enabled: false }, "currentv1").entries
      : ownWrite;
    reload.callback(stored);
    assert.equal(runtime.elements.trustedSenders.value, "local@example.com");

    if (externalWrite) {
      assertOptionsUnavailable(runtime, "Settings changed in another tab. Reload this page before editing again.");
      assert.equal(runtime.pendingSets.length, 1);
    } else {
      const nextSave = runtime.timers.filter((timer) => !timer.cleared && timer.delay === 0).at(-1);
      nextSave.callback();
      runtime.pendingGets.shift().callback(stored);
      assert.equal(runtime.pendingSets.length, 2);
      assert.deepEqual(senderStorage.readStoredOptions(runtime.pendingSets[1]).trustedSenders, ["local@example.com"]);
    }
  }
});

test("options page preserves unsaved sender rules when a sharded save fails", () => {
  for (const failurePhase of ["read", "write"]) {
    const runtime = runOptionsPage({ senderStorage, deferSetCallbacks: true });
    runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS });
    runtime.elements.trustedSenders.value = "unsaved@example.com";
    runtime.elements["options-form"].listeners.input({ target: runtime.elements.trustedSenders });
    runtime.elements["options-form"].listeners.submit({ preventDefault() {} });
    if (failurePhase === "read") runtime.context.chrome.runtime.lastError = { message: "Sync unavailable" };
    runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS });
    if (failurePhase === "write") {
      runtime.context.chrome.runtime.lastError = { message: "Sync quota exceeded" };
      runtime.pendingSetCallbacks.shift()();
    }
    runtime.context.chrome.runtime.lastError = null;
    assert.equal(runtime.elements.trustedSenders.value, "unsaved@example.com");
    assert.equal(runtime.elements.status.textContent, "Could not save settings.");
    assert.equal(runtime.elements.save.disabled, false);
    assert.equal(runtime.pendingSets.length, failurePhase === "read" ? 0 : 1);
  }
});

test("options page refuses incomplete synced sender-rule updates without erasing input", () => {
  const runtime = runOptionsPage({ senderStorage });
  runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS });
  runtime.storageChangeListeners[0]({ [senderStorage.INDEX_KEY]: { newValue: {} } }, "sync");
  runtime.elements.trustedSenders.value = "local@example.com";
  runtime.elements["options-form"].listeners.input({ target: runtime.elements.trustedSenders });
  const incomplete = senderStorage.buildEntries({
    ...guard.DEFAULT_OPTIONS, trustedSenders: ["remote@example.com"]
  }, "currentv1").entries;
  delete incomplete[`${senderStorage.CHUNK_PREFIX}currentv1:trustedSenders:0`];
  runtime.pendingGets.shift().callback(incomplete);

  assert.equal(runtime.elements.trustedSenders.value, "local@example.com");
  assertOptionsUnavailable(runtime, "Settings unavailable.");
  assert.equal(runtime.pendingSets.length, 0);
});



test("options diagnostics button previews and copies a privacy-safe report", async () => {
  const copied = [];
  const runtime = runOptionsPage({
    diagnosticsApi: {
      async collectReport() {
        return "Kosaji diagnostics\nExtension version: 1.0.0";
      },
      async copyText(report, _navigator, _document, output) {
        copied.push({ report, output });
        return true;
      }
    }
  });

  await runtime.elements["copy-diagnostics"].listeners.click();

  assert.equal(runtime.elements["diagnostics-output"].value, "Kosaji diagnostics\nExtension version: 1.0.0");
  assert.equal(runtime.elements["diagnostics-output"].hidden, false);
  assert.equal(runtime.elements["diagnostics-status"].textContent, "Diagnostic information copied.");
  assert.equal(runtime.elements["copy-diagnostics"].disabled, false);
  assert.equal(copied.length, 1);
  assert.equal(copied[0].output, runtime.elements["diagnostics-output"]);
});

test("options diagnostics button leaves a manual preview when copying fails", async () => {
  const runtime = runOptionsPage({
    diagnosticsApi: {
      async collectReport() {
        return "Kosaji diagnostics";
      },
      async copyText() {
        return false;
      }
    }
  });

  await runtime.elements["copy-diagnostics"].listeners.click();

  assert.equal(runtime.elements["diagnostics-output"].value, "Kosaji diagnostics");
  assert.equal(runtime.elements["diagnostics-output"].hidden, false);
  assert.equal(
    runtime.elements["diagnostics-status"].textContent,
    "Could not copy automatically. Review the text below and copy it manually."
  );
  assert.equal(runtime.elements["copy-diagnostics"].disabled, false);
});

function assertOptionsUnavailable(runtime, message) {
  expectedBooleanFields
    .concat(expectedNumberFields, expectedListFields)
    .forEach((field) => {
      assert.equal(runtime.elements[field].disabled, true, `${field} should be disabled`);
      assert.equal(runtime.elements[field].label.classList.classes.has("is-disabled"), true, `${field} label should look disabled`);
    });

  assert.equal(runtime.elements.save.disabled, true);
  assert.equal(runtime.elements.reset.disabled, true);
  assert.equal(runtime.elements.status.textContent, message);
  assert.equal(runtime.timers.filter((timer) => !timer.cleared).length, 0);
}

function assertManagedFieldsDisabled(runtime, disabled) {
  expectedBooleanFields
    .concat(expectedNumberFields, expectedListFields)
    .forEach((field) => {
      assert.equal(runtime.elements[field].disabled, disabled, `${field} disabled state`);
    });
}

test("options page disables controls when settings storage is unavailable", () => {
  const runtime = runOptionsPage({ noStorageSync: true });

  assert.equal(runtime.pendingGets.length, 0);
  assert.equal(runtime.elements["options-form"].listeners.submit, undefined);
  assertOptionsUnavailable(runtime, "Settings unavailable.");
});

test("options page disables controls and writes when settings cannot load", () => {
  const runtime = runOptionsPage();

  runtime.context.chrome.runtime.lastError = { message: "read failed" };
  runtime.pendingGets.shift().callback({});
  runtime.elements.enabled.checked = true;
  runtime.elements.senderRulesEnabled.checked = true;
  changeDependentField(runtime, "enabled");
  runtime.elements["options-form"].listeners.submit({
    preventDefault() {}
  });
  runtime.elements.reset.listeners.click();

  assertOptionsUnavailable(runtime, "Could not load settings.");
  assert.equal(runtime.pendingSets.length, 0);
});

test("options page disables controls when settings load throws", () => {
  const runtime = runOptionsPage({ throwOnGet: true });

  runtime.elements.enabled.checked = true;
  runtime.elements.senderRulesEnabled.checked = true;
  changeDependentField(runtime, "enabled");
  runtime.elements["options-form"].listeners.submit({
    preventDefault() {}
  });
  runtime.elements.reset.listeners.click();

  assert.equal(runtime.pendingGets.length, 0);
  assertOptionsUnavailable(runtime, "Could not load settings.");
  assert.equal(runtime.pendingSets.length, 0);
});

test("options page ignores writes before settings load", () => {
  const runtime = runOptionsPage();

  assert.equal(runtime.pendingGets.length, 1);
  assert.equal(runtime.elements.save.disabled, true);
  assert.equal(runtime.elements.reset.disabled, true);

  runtime.elements.enabled.checked = false;
  runtime.elements.confirmListDeletes.checked = true;
  runtime.elements["options-form"].listeners.submit({
    preventDefault() {}
  });
  runtime.elements.reset.listeners.click();

  assert.equal(runtime.pendingSets.length, 0);
  assert.equal(runtime.elements.status.textContent, "");

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS
  });

  assert.equal(runtime.elements.save.disabled, false);
  assert.equal(runtime.elements.reset.disabled, false);
});

test("options page auto-saves form changes after a short debounce", () => {
  const runtime = runOptionsPage();

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS
  });

  runtime.elements.confirmListDeletes.checked = !guard.DEFAULT_OPTIONS.confirmListDeletes;
  runtime.elements["options-form"].listeners.input();

  assert.equal(runtime.pendingSets.length, 0);
  assert.equal(runtime.elements.status.textContent, "Saving settings...");
  const autoSaveTimer = runtime.timers.filter((timer) => !timer.cleared).at(-1);
  assert.equal(autoSaveTimer.delay, 2500);

  autoSaveTimer.callback();

  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(
    runtime.pendingSets[0][guard.STORAGE_KEY].confirmListDeletes,
    !guard.DEFAULT_OPTIONS.confirmListDeletes
  );
  assert.equal(runtime.elements.status.textContent, "Saved.");
});

test("options page auto-saves checkbox changes without a typing debounce", () => {
  const runtime = runOptionsPage();

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS
  });

  runtime.elements.confirmListDeletes.checked = true;
  runtime.elements["options-form"].listeners.change({
    target: { type: "checkbox" }
  });

  const autoSaveTimer = runtime.timers.filter((timer) => !timer.cleared).at(-1);
  assert.equal(autoSaveTimer.delay, 0);
  autoSaveTimer.callback();
  assert.equal(runtime.pendingSets[0][guard.STORAGE_KEY].confirmListDeletes, true);
});

test("options page warns before leaving while auto-save is pending", () => {
  const runtime = runOptionsPage();
  let preventDefaultCalls = 0;

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS
  });

  runtime.elements.recentInsertionBlockMs.value = "900";
  runtime.elements["options-form"].listeners.input();
  const event = {
    preventDefault() {
      preventDefaultCalls += 1;
    },
    returnValue: undefined
  };

  runtime.windowListeners.beforeunload(event);

  assert.equal(preventDefaultCalls, 1);
  assert.equal(event.returnValue, "");

  runtime.timers.filter((timer) => !timer.cleared).at(-1).callback();
  runtime.windowListeners.beforeunload({
    preventDefault() {
      preventDefaultCalls += 1;
    }
  });
  assert.equal(preventDefaultCalls, 1);
});

test("options page debounces repeated form changes into one save", () => {
  const runtime = runOptionsPage();

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS
  });

  runtime.elements.recentInsertionBlockMs.value = "700";
  runtime.elements["options-form"].listeners.input();
  const firstTimer = runtime.timers.at(-1);

  runtime.elements.recentInsertionBlockMs.value = "800";
  runtime.elements["options-form"].listeners.input();
  const secondTimer = runtime.timers.at(-1);

  assert.equal(firstTimer.cleared, true);
  assert.equal(secondTimer.delay, 2500);
  secondTimer.callback();

  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.pendingSets[0][guard.STORAGE_KEY].recentInsertionBlockMs, 800);
});

test("options page queues edits made while an auto-save is in progress", () => {
  const runtime = runOptionsPage({ deferSetCallbacks: true });

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS
  });

  runtime.elements.confirmListDeletes.checked = true;
  runtime.elements["options-form"].listeners.input();
  runtime.timers.filter((timer) => !timer.cleared).at(-1).callback();

  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.elements.confirmListDeletes.disabled, false);

  runtime.elements.confirmListDeletes.checked = false;
  runtime.elements["options-form"].listeners.input();
  runtime.timers.filter((timer) => !timer.cleared && timer.delay === 2500).at(-1).callback();
  assert.equal(runtime.pendingSets.length, 1);

  runtime.pendingSetCallbacks.shift()();
  const queuedSaveTimer = runtime.timers.filter((timer) => !timer.cleared && timer.delay === 0).at(-1);
  queuedSaveTimer.callback();

  assert.equal(runtime.pendingSets.length, 2);
  assert.equal(runtime.pendingSets[1][guard.STORAGE_KEY].confirmListDeletes, false);
  runtime.pendingSetCallbacks.shift()();
  assert.equal(runtime.elements.status.textContent, "Saved.");
});

test("reply view remains configurable when inbox guard is disabled", () => {
  const runtime = runOptionsPage();

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: {
      ...guard.DEFAULT_OPTIONS,
      enabled: false,
      autoExpandQuotedText: true
    }
  });

  assert.equal(runtime.elements.guardListShifts.disabled, true);
  assert.equal(runtime.elements.autoExpandQuotedText.disabled, false);
  assert.equal(runtime.elements.autoExpandQuotedText.checked, true);
  assert.equal(runtime.elements.autoEditReplySubject.disabled, false);
  assert.equal(runtime.elements.autoEditReplySubject.checked, true);
});

test("reply subject opt-out is saved independently and restored in settings", () => {
  const runtime = runOptionsPage();
  runtime.pendingGets.shift().callback({ [guard.STORAGE_KEY]: { autoExpandQuotedText: false } });
  runtime.elements.autoEditReplySubject.checked = false;
  runtime.elements["options-form"].listeners.change({ target: { type: "checkbox" } });
  runtime.timers.filter(timer => !timer.cleared).at(-1).callback();
  assert.equal(runtime.pendingSets.at(-1)[guard.STORAGE_KEY].autoEditReplySubject, false);
  assert.equal(runtime.pendingSets.at(-1)[guard.STORAGE_KEY].autoExpandQuotedText, false);

  const reopened = runOptionsPage();
  reopened.pendingGets.shift().callback(runtime.pendingSets.at(-1));
  assert.equal(reopened.elements.autoEditReplySubject.checked, false);
});

test("pointer-movement guard defaults on and follows the core row-shift guard", () => {
  const runtime = runOptionsPage();

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: {
      settingsVersion: 4,
      enabled: true,
      guardListShifts: true
    }
  });

  assert.equal(runtime.elements.guardUntilPointerMovesAfterInsertion.checked, true);
  assert.equal(runtime.elements.guardUntilPointerMovesAfterInsertion.disabled, false);

  runtime.elements.guardListShifts.checked = false;
  changeDependentField(runtime, "guardListShifts");
  assert.equal(runtime.elements.guardUntilPointerMovesAfterInsertion.disabled, true);

  runtime.elements.guardListShifts.checked = true;
  changeDependentField(runtime, "guardListShifts");
  assert.equal(runtime.elements.guardUntilPointerMovesAfterInsertion.disabled, false);

  runtime.elements.enabled.checked = false;
  changeDependentField(runtime, "enabled");
  assert.equal(runtime.elements.guardUntilPointerMovesAfterInsertion.disabled, true);
});

test("options page treats blank number fields as defaults when saving", () => {
  const runtime = runOptionsPage();

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS
  });

  runtime.elements.secondClickWindowMs.value = "";
  runtime.elements.rapidDeleteThreshold.value = " ";
  runtime.elements.rapidDeleteWindowMs.value = "";

  runtime.elements["options-form"].listeners.submit({
    preventDefault() {}
  });

  const savedOptions = runtime.pendingSets[0][guard.STORAGE_KEY];

  assert.equal(savedOptions.secondClickWindowMs, guard.DEFAULT_OPTIONS.secondClickWindowMs);
  assert.equal(savedOptions.rapidDeleteThreshold, guard.DEFAULT_OPTIONS.rapidDeleteThreshold);
  assert.equal(savedOptions.rapidDeleteWindowMs, guard.DEFAULT_OPTIONS.rapidDeleteWindowMs);
  assert.equal(runtime.elements.secondClickWindowMs.value, String(guard.DEFAULT_OPTIONS.secondClickWindowMs));
  assert.equal(runtime.elements.rapidDeleteThreshold.value, String(guard.DEFAULT_OPTIONS.rapidDeleteThreshold));
  assert.equal(runtime.elements.rapidDeleteWindowMs.value, String(guard.DEFAULT_OPTIONS.rapidDeleteWindowMs));
});

test("options page refreshes the form with normalized values after saving", () => {
  const runtime = runOptionsPage();
  const preventDefaultCalls = [];

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS
  });

  runtime.elements.secondClickWindowMs.value = "10";
  runtime.elements.rapidDeleteThreshold.value = "999";
  runtime.elements.rapidDeleteWindowMs.value = "not a number";
  runtime.elements.senderRulesEnabled.checked = true;
  runtime.elements.trustedSenders.value = "*, *example.com; *.example.com; Person <Person@Example.com>";
  runtime.elements.protectedSenders.value = "@; example.com.; mailto:Boss@Example.com?subject=hello";

  runtime.elements["options-form"].listeners.submit({
    preventDefault() {
      preventDefaultCalls.push(true);
    }
  });

  assert.equal(preventDefaultCalls.length, 1);
  assert.equal(runtime.pendingSets.length, 1);
  assert.deepEqual(Array.from(runtime.pendingSets[0][guard.STORAGE_KEY].trustedSenders), ["*.example.com", "Person@example.com"]);
  assert.deepEqual(Array.from(runtime.pendingSets[0][guard.STORAGE_KEY].protectedSenders), ["Boss@example.com"]);
  assert.equal(runtime.elements.save.disabled, false);
  assert.equal(runtime.elements.reset.disabled, false);
  assert.equal(runtime.elements.secondClickWindowMs.value, "500");
  assert.equal(runtime.elements.rapidDeleteThreshold.value, "50");
  assert.equal(runtime.elements.rapidDeleteWindowMs.value, String(guard.DEFAULT_OPTIONS.rapidDeleteWindowMs));
  assert.equal(runtime.elements.trustedSenders.value, "*.example.com\nPerson@example.com");
  assert.equal(runtime.elements.protectedSenders.value, "Boss@example.com");
  assert.equal(runtime.elements.status.textContent, "Saved.");
});

test("options page bounds sender rule text before saving", () => {
  const mergeInputs = [];
  const api = Object.assign({}, guard, {
    mergeOptions(options) {
      mergeInputs.push(options);
      return guard.mergeOptions(options);
    }
  });
  const runtime = runOptionsPage({ api });

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS
  });
  mergeInputs.length = 0;

  runtime.elements.trustedSenders.value = Array.from({ length: 1002 }, (_value, index) => {
    if (index === 0) {
      return "first@example.com";
    }

    if (index === 999) {
      return "last@example.com";
    }

    if (index === 1000) {
      return "ignored@example.com";
    }

    return `invalid-${index}`;
  }).join(",");

  runtime.elements["options-form"].listeners.submit({
    preventDefault() {}
  });

  assert.equal(mergeInputs[0].trustedSenders.length, 1000);
  assert.equal(mergeInputs[0].trustedSenders[0], "first@example.com");
  assert.equal(mergeInputs[0].trustedSenders.at(-1), "last@example.com");
  assert.equal(mergeInputs[0].trustedSenders.includes("ignored@example.com"), false);
  assert.deepEqual(runtime.pendingSets[0][guard.STORAGE_KEY].trustedSenders, ["first@example.com", "last@example.com"]);
});

test("options page bounds single sender rule textarea values before saving", () => {
  const mergeInputs = [];
  const api = Object.assign({}, guard, {
    mergeOptions(options) {
      mergeInputs.push(options);
      return guard.mergeOptions(options);
    }
  });
  const runtime = runOptionsPage({ api });

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS
  });
  mergeInputs.length = 0;

  runtime.elements.trustedSenders.value = `${"a".repeat(100000)}ignored@example.com`;

  runtime.elements["options-form"].listeners.submit({
    preventDefault() {}
  });

  assert.equal(mergeInputs[0].trustedSenders.length, 1);
  assert.equal(mergeInputs[0].trustedSenders[0].length, 1000);
  assert.equal(mergeInputs[0].trustedSenders[0].includes("ignored@example.com"), false);
  assert.deepEqual(runtime.pendingSets[0][guard.STORAGE_KEY].trustedSenders, []);
});

test("options page keeps repeated status messages visible for the newest timer", () => {
  const runtime = runOptionsPage();

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS
  });

  runtime.elements["options-form"].listeners.submit({
    preventDefault() {}
  });
  runtime.elements["options-form"].listeners.submit({
    preventDefault() {}
  });

  assert.equal(runtime.timers.filter((timer) => !timer.cleared).length, 1);
  assert.equal(runtime.timers.at(-1).cleared, false);

  for (const timer of runtime.timers.slice(0, -1)) {
    if (!timer.cleared) {
      timer.callback();
    }
  }

  assert.equal(runtime.elements.status.textContent, "Saved.");

  runtime.timers.at(-1).callback();
  assert.equal(runtime.elements.status.textContent, "");
});

test("options page ignores duplicate writes while a save is pending", () => {
  const runtime = runOptionsPage({ deferSetCallbacks: true });

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: guard.DEFAULT_OPTIONS
  });

  runtime.elements["options-form"].listeners.submit({
    preventDefault() {}
  });
  runtime.elements["options-form"].listeners.submit({
    preventDefault() {}
  });
  runtime.elements.reset.listeners.click();

  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.pendingSetCallbacks.length, 1);
  assert.equal(runtime.elements.save.disabled, true);
  assert.equal(runtime.elements.reset.disabled, true);
  assert.equal(runtime.elements.enabled.disabled, false);
  assert.equal(runtime.elements.confirmListDeletes.disabled, false);
  assert.equal(runtime.elements.status.textContent, "Saving settings...");

  runtime.pendingSetCallbacks.shift()();

  assert.equal(runtime.elements.save.disabled, false);
  assert.equal(runtime.elements.reset.disabled, false);
  assert.equal(runtime.elements.confirmListDeletes.disabled, false);
  assert.equal(runtime.elements.secondClickWindowMs.disabled, true);
  assert.equal(runtime.elements.status.textContent, "Saved.");
});

test("options page preserves unsaved form values when saving fails", () => {
  const runtime = runOptionsPage({ deferSetCallbacks: true });
  const storedOptions = guard.mergeOptions({
    enabled: true,
    confirmListDeletes: true,
    requireSecondClickDeletes: true,
    secondClickWindowMs: 4200,
    senderRulesEnabled: true,
    trustedSenders: ["person@example.com"]
  });

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  runtime.elements.confirmListDeletes.checked = false;
  runtime.elements.secondClickWindowMs.value = "9999";
  runtime.elements.trustedSenders.value = "unsaved@example.com";

  runtime.elements["options-form"].listeners.submit({
    preventDefault() {}
  });

  assert.equal(runtime.elements.save.disabled, true);
  assert.equal(runtime.elements.reset.disabled, true);

  runtime.context.chrome.runtime.lastError = { message: "write failed" };
  runtime.pendingSetCallbacks.shift()();

  assert.equal(runtime.elements.save.disabled, false);
  assert.equal(runtime.elements.reset.disabled, false);
  assert.equal(runtime.elements.confirmListDeletes.checked, false);
  assert.equal(runtime.elements.secondClickWindowMs.value, "9999");
  assert.equal(runtime.elements.trustedSenders.value, "unsaved@example.com");
  assert.equal(runtime.elements.status.textContent, "Could not save settings.");
});

test("options page preserves unsaved form values when saving throws", () => {
  const runtime = runOptionsPage({ throwOnSet: true });
  const storedOptions = guard.mergeOptions({
    enabled: true,
    confirmListDeletes: true,
    requireSecondClickDeletes: true,
    secondClickWindowMs: 4200,
    senderRulesEnabled: true,
    trustedSenders: ["person@example.com"]
  });

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  runtime.elements.confirmListDeletes.checked = false;
  runtime.elements.secondClickWindowMs.value = "9999";
  runtime.elements.trustedSenders.value = "unsaved@example.com";

  runtime.elements["options-form"].listeners.submit({
    preventDefault() {}
  });

  assert.equal(runtime.pendingSets.length, 0);
  assert.equal(runtime.elements.save.disabled, false);
  assert.equal(runtime.elements.reset.disabled, false);
  assert.equal(runtime.elements.confirmListDeletes.checked, false);
  assert.equal(runtime.elements.secondClickWindowMs.value, "9999");
  assert.equal(runtime.elements.trustedSenders.value, "unsaved@example.com");
  assert.equal(runtime.elements.status.textContent, "Could not save settings.");
});

test("options reset updates the form after defaults are saved", () => {
  const runtime = runOptionsPage({ deferSetCallbacks: true });
  const storedOptions = guard.mergeOptions({
    enabled: true,
    confirmListDeletes: true,
    requireSecondClickDeletes: true,
    secondClickWindowMs: 4200,
    senderRulesEnabled: true,
    trustedSenders: ["person@example.com"]
  });

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  runtime.elements.reset.listeners.click();

  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.pendingSetCallbacks.length, 1);
  assert.equal(runtime.elements.save.disabled, true);
  assert.equal(runtime.elements.reset.disabled, true);
  assert.equal(runtime.elements.confirmListDeletes.checked, true);
  assert.equal(runtime.elements.secondClickWindowMs.value, "4200");

  runtime.pendingSetCallbacks.shift()();

  assert.equal(runtime.elements.save.disabled, false);
  assert.equal(runtime.elements.reset.disabled, false);
  assert.equal(runtime.elements.confirmListDeletes.checked, guard.DEFAULT_OPTIONS.confirmListDeletes);
  assert.equal(runtime.elements.secondClickWindowMs.value, String(guard.DEFAULT_OPTIONS.secondClickWindowMs));
  assert.equal(runtime.elements.trustedSenders.value, "");
  assert.equal(runtime.elements.status.textContent, "Defaults restored.");
});

test("options page ignores duplicate writes while reset is pending", () => {
  const runtime = runOptionsPage({ deferSetCallbacks: true });

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: guard.mergeOptions({
      confirmListDeletes: true
    })
  });

  runtime.elements.reset.listeners.click();
  runtime.elements.reset.listeners.click();
  runtime.elements["options-form"].listeners.submit({
    preventDefault() {}
  });

  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.pendingSetCallbacks.length, 1);
  assert.equal(runtime.elements.save.disabled, true);
  assert.equal(runtime.elements.reset.disabled, true);
  assertManagedFieldsDisabled(runtime, true);
  assert.equal(runtime.elements.status.textContent, "Restoring defaults...");

  runtime.pendingSetCallbacks.shift()();

  assert.equal(runtime.elements.save.disabled, false);
  assert.equal(runtime.elements.reset.disabled, false);
  assert.equal(runtime.elements.confirmListDeletes.disabled, false);
  assert.equal(runtime.elements.secondClickWindowMs.disabled, true);
  assert.equal(runtime.elements.status.textContent, "Defaults restored.");
});

test("options reset preserves unsaved form values when reset cannot be saved", () => {
  const runtime = runOptionsPage({ deferSetCallbacks: true });
  const storedOptions = guard.mergeOptions({
    enabled: true,
    confirmListDeletes: true,
    requireSecondClickDeletes: true,
    secondClickWindowMs: 4200,
    senderRulesEnabled: true,
    trustedSenders: ["person@example.com"]
  });

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  runtime.elements.confirmListDeletes.checked = false;
  runtime.elements.secondClickWindowMs.value = "9999";
  runtime.elements.trustedSenders.value = "unsaved@example.com";

  runtime.elements.reset.listeners.click();
  runtime.context.chrome.runtime.lastError = { message: "write failed" };
  runtime.pendingSetCallbacks.shift()();

  assert.equal(runtime.elements.confirmListDeletes.checked, false);
  assert.equal(runtime.elements.secondClickWindowMs.value, "9999");
  assert.equal(runtime.elements.trustedSenders.value, "unsaved@example.com");
  assert.equal(runtime.elements.save.disabled, false);
  assert.equal(runtime.elements.reset.disabled, false);
  assert.equal(runtime.elements.status.textContent, "Could not reset settings.");
});

test("options reset preserves unsaved form values when reset throws", () => {
  const runtime = runOptionsPage({ throwOnSet: true });
  const storedOptions = guard.mergeOptions({
    enabled: true,
    confirmListDeletes: true,
    requireSecondClickDeletes: true,
    secondClickWindowMs: 4200,
    senderRulesEnabled: true,
    trustedSenders: ["person@example.com"]
  });

  runtime.pendingGets.shift().callback({
    [guard.STORAGE_KEY]: storedOptions
  });

  runtime.elements.confirmListDeletes.checked = false;
  runtime.elements.secondClickWindowMs.value = "9999";
  runtime.elements.trustedSenders.value = "unsaved@example.com";

  runtime.elements.reset.listeners.click();

  assert.equal(runtime.pendingSets.length, 0);
  assert.equal(runtime.elements.confirmListDeletes.checked, false);
  assert.equal(runtime.elements.secondClickWindowMs.value, "9999");
  assert.equal(runtime.elements.trustedSenders.value, "unsaved@example.com");
  assert.equal(runtime.elements.save.disabled, false);
  assert.equal(runtime.elements.reset.disabled, false);
  assert.equal(runtime.elements.status.textContent, "Could not reset settings.");
});
