const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "../src/options.js"), "utf8");
const settingsSource = fs.readFileSync(path.resolve(__dirname, "../src/settings.js"), "utf8");
const downloadPermissionSource = fs.readFileSync(
  path.resolve(__dirname, "../src/download-permission.js"),
  "utf8"
);
const storageGuardSource = fs.readFileSync(path.resolve(__dirname, "../src/storage-change-guard.js"), "utf8");

function createElement(initial = {}) {
  const element = Object.assign({
    checked: false,
    children: [],
    classList: {
      toggle() {}
    },
    className: "",
    dataset: {},
    disabled: false,
    listeners: {},
    parentElement: null,
    tagName: "DIV",
    textContent: "",
    value: "",
    addEventListener(type, callback) {
      this.listeners[type] = callback;
    },
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      const index = this.children.indexOf(child);
      if (index >= 0) this.children.splice(index, 1);
      child.parentElement = null;
      return child;
    },
    replaceChildren(...children) {
      this.children.forEach((child) => { child.parentElement = null; });
      this.children = [];
      children.forEach((child) => this.appendChild(child));
    },
    querySelectorAll(selector) {
      const tags = new Set(selector.split(",").map((part) => part.trim().toUpperCase()));
      const result = [];
      function visit(candidate) {
        if (tags.has(candidate.tagName)) result.push(candidate);
        candidate.children.forEach(visit);
      }
      this.children.forEach(visit);
      return result;
    },
    removeAttribute(name) {
      if (this.attributes) delete this.attributes[name];
    },
    setAttribute(name, value) {
      if (!this.attributes) this.attributes = {};
      this.attributes[name] = String(value);
    }
  }, initial);
  Object.defineProperty(element, "firstChild", {
    configurable: true,
    get() { return this.children[0] || null; }
  });
  return element;
}

function runOptionsPage(options = {}) {
  const pendingGets = [];
  const syncValues = {};
  let loaded = false;
  const pendingSets = [];
  const pendingSetCallbacks = [];
  const pendingRemoves = [];
  const localSets = [];
  const createdTabs = [];
  const timers = [];
  const windowListeners = {};
  const storageChangeListeners = [];
  const focusHistory = [];
  let nextTimerId = 1;
  let permissionGranted = options.permissionGranted === true;
  let attachmentEnabled = options.attachmentEnabled === true;
  const elements = {
    "options-form": createElement(),
    "timeline-loader-enabled": createElement({ type: "checkbox" }),
    "auto-scroll-to-latest-enabled": createElement({ type: "checkbox" }),
    "load-delay": createElement({ tagName: "SELECT" }),
    "auto-expand-item-limit": createElement({ type: "number" }),
    "manual-batch-size": createElement({ type: "number" }),
    "attachment-filename-preservation-enabled": createElement({ type: "checkbox" }),
    "attachment-permission-status": createElement(),
    "remove-download-permission": createElement({ tagName: "BUTTON" }),
    "retry-attachment-load": createElement({ tagName: "BUTTON", hidden: true }),
    "retry-settings-load": createElement({ tagName: "BUTTON", hidden: true }),
    "quick-replies-list": createElement(),
    "quick-replies-count": createElement(),
    "add-quick-reply": createElement({ tagName: "BUTTON" }),
    save: createElement(),
    reset: createElement(),
    status: createElement(),
    version: createElement()
  };
  elements["add-quick-reply"].focus = function () { focusHistory.push(this); };
  const context = {
    console,
    document: {
      createElement(tagName) {
        return createElement({
          tagName: String(tagName).toUpperCase(),
          focus() { focusHistory.push(this); }
        });
      },
      getElementById(id) {
        return elements[id] || null;
      }
    },
    chrome: {
      runtime: {
        lastError: null,
        getManifest() {
          return { version: "0.1.0" };
        }
      },
      i18n: {
        getUILanguage() {
          return options.language || "en";
        }
      },
      permissions: {
        onAdded: { addListener(fn) { windowListeners.permissionAdded = fn; } },
        onRemoved: { addListener(fn) { windowListeners.permissionRemoved = fn; } },
        contains(_details, callback) {
          callback(permissionGranted);
        },
        request(_details, callback) {
          permissionGranted = options.permissionRequestGranted === true;
          callback(permissionGranted);
        },
        remove(_details, callback) {
          if (options.permissionRemoveFails) {
            callback(false);
            return;
          }
          permissionGranted = false;
          callback(true);
        }
      },
      storage: {
        onChanged: {
          addListener(listener) {
            storageChangeListeners.push(listener);
          }
        },
        local: {
          get(key, callback) {
            callback({
              [key]: attachmentEnabled
            });
          },
          set(value, callback) {
            localSets.push(value);
            attachmentEnabled = value[context.KosajiGithubSettings.ATTACHMENT_FILENAME_STORAGE_KEY];
            callback();
          }
        },
        sync: {
          get(key, callback) {
            if (loaded && !options.deferReads) {
              callback({ ...syncValues });
              return;
            }
            pendingGets.push({ key, callback(value) {
              loaded = true;
              Object.assign(syncValues, value);
              callback(value);
            } });
          },
          set(value, callback) {
            if (options.throwOnSet) {
              throw new Error("write failed");
            }
            pendingSets.push(value);
            Object.assign(syncValues, value);
            if (options.deferSetCallbacks) {
              pendingSetCallbacks.push(callback);
            } else {
              callback();
            }
          },
          remove(keys, callback) {
            if (options.throwOnRemove) {
              throw new Error("remove failed");
            }
            pendingRemoves.push(keys);
            for (const key of keys) delete syncValues[key];
            callback();
          }
        }
      },
      tabs: {
        create(value) {
          createdTabs.push(value);
        }
      }
    },
    KosajiI18n: {
      t(_name, _substitutions, fallback) {
        return fallback;
      }
    },
    setTimeout(callback, delay) {
      const timer = { callback, cleared: false, delay, id: nextTimerId++ };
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
    }
  };

  vm.createContext(context);
  runSource("src/settings.js", context);
  runSource("src/download-permission.js", context);
  runSource("src/storage-change-guard.js", context);
  runSource("src/options.js", context);

  return {
    context,
    createdTabs,
    focusHistory,
    elements,
    localSets,
    pendingGets,
    syncValues,
    pendingSetCallbacks,
    pendingRemoves,
    pendingSets,
    timers,
    storageChangeListeners,
    windowListeners
  };
}

function finishLoad(runtime, settings, additionalStorage = {}) {
  const api = runtime.context.KosajiGithubSettings;
  runtime.pendingGets.shift().callback({
    ...additionalStorage,
    [api.STORAGE_KEY]: settings || api.DEFAULT_SETTINGS
  });
}

function latestActiveTimer(runtime, delay) {
  return runtime.timers.filter((timer) => (
    !timer.cleared && (delay === undefined || timer.delay === delay)
  )).at(-1);
}

test("attachment permission outcomes preserve pending settings edits", () => {
  for (const options of [
    { permissionRequestGranted: true },
    { permissionRequestGranted: false },
    { permissionGranted: true, attachmentEnabled: true }
  ]) {
    const runtime = runOptionsPage(options);
    finishLoad(runtime);
    const api = runtime.context.KosajiGithubSettings;
    const limit = runtime.elements["auto-expand-item-limit"];
    limit.value = "321";
    runtime.elements["options-form"].listeners.input({ target: limit });
    const checkbox = runtime.elements["attachment-filename-preservation-enabled"];
    checkbox.checked = !checkbox.checked;
    checkbox.listeners.change();
    assert.equal(limit.value, "321");
    latestActiveTimer(runtime).callback();
    assert.equal(runtime.pendingSets.at(-1)[api.SYNC_STORAGE_KEYS.autoExpandItemLimit], 321);
  }
});

test("an attachment toggle during a save preserves edits made after that save started", () => {
  const runtime = runOptionsPage({ deferSetCallbacks: true });
  finishLoad(runtime);
  const api = runtime.context.KosajiGithubSettings;
  const limit = runtime.elements["auto-expand-item-limit"];
  limit.value = "111";
  runtime.elements["options-form"].listeners.input({ target: limit });
  runtime.elements["options-form"].listeners.submit({ preventDefault() {} });
  limit.value = "321";
  runtime.elements["options-form"].listeners.input({ target: limit });
  const checkbox = runtime.elements["attachment-filename-preservation-enabled"];
  checkbox.checked = true;
  checkbox.listeners.change();
  assert.equal(limit.value, "321");
  assert.equal(checkbox.checked, false);
  runtime.pendingSetCallbacks.shift()();
  latestActiveTimer(runtime).callback();
  assert.equal(runtime.pendingSets.at(-1)[api.SYNC_STORAGE_KEYS.autoExpandItemLimit], 321);
});

test("external reads preserve newer scalar and reply drafts and block stale saves", () => {
  for (const fieldName of ["auto-expand-item-limit", "reply"]) {
    const runtime = runOptionsPage({ deferReads: true });
    finishLoad(runtime);
    const api = runtime.context.KosajiGithubSettings;
    runtime.storageChangeListeners[0]({
      [api.SYNC_STORAGE_KEYS.manualBatchSize]: { newValue: 75 }
    }, "sync");
    const field = fieldName === "reply" ? quickReplyInput(runtime, 0, "body") : runtime.elements[fieldName];
    field.value = fieldName === "reply" ? "Unsaved reply draft" : "654";
    runtime.elements["options-form"].listeners.input({ target: field });
    finishLoad(runtime, { ...api.DEFAULT_SETTINGS, manualBatchSize: 75 });
    assert.equal(field.value, fieldName === "reply" ? "Unsaved reply draft" : "654");
    assert.equal(runtime.elements.save.disabled, true);
    assert.match(runtime.elements.status.textContent, /Settings changed in another tab/);
    assert.equal(latestActiveTimer(runtime), undefined);
    assert.equal(runtime.pendingSets.length, 0);
  }
});

test("a Sync conflict leaves draft text selectable and blocks all edits and destructive controls", () => {
  const runtime = runOptionsPage();
  const api = runtime.context.KosajiGithubSettings;
  finishLoad(runtime);
  const body = quickReplyInput(runtime, 0, "body");
  body.value = "Keep this reply";
  runtime.elements["options-form"].listeners.input({ target: body });
  runtime.storageChangeListeners[0]({ [api.QUICK_REPLIES_INDEX_KEY]: { newValue: [] } }, "sync");
  for (const field of [body, quickReplyInput(runtime, 0, "label")]) {
    assert.equal(field.disabled, false);
    assert.equal(field.readOnly, true);
  }
  assert.equal(body.value, "Keep this reply");
  assert.equal(quickReplyAction(runtime, 0, 2).disabled, true);
  assert.equal(runtime.elements["add-quick-reply"].disabled, true);
  assert.equal(runtime.elements.reset.disabled, true);
  assert.equal(runtime.elements.save.disabled, true);
  assert.match(runtime.elements.status.textContent, /Copy/);
});

test("a late external read cannot replace a newer settings snapshot", () => {
  const runtime = runOptionsPage({ deferReads: true });
  finishLoad(runtime);
  const api = runtime.context.KosajiGithubSettings;
  for (const value of [75, 90]) {
    runtime.storageChangeListeners[0]({ [api.SYNC_STORAGE_KEYS.manualBatchSize]: { newValue: value } }, "sync");
  }
  const older = runtime.pendingGets.shift();
  const newer = runtime.pendingGets.shift();
  newer.callback({ [api.STORAGE_KEY]: { ...api.DEFAULT_SETTINGS, manualBatchSize: 90 } });
  older.callback({ [api.STORAGE_KEY]: { ...api.DEFAULT_SETTINGS, manualBatchSize: 75 } });
  assert.equal(runtime.elements["manual-batch-size"].value, "90");
  assert.equal(runtime.elements.save.disabled, false);
});

test("options page blocks stale local writes after an external settings change", () => {
  const runtime = runOptionsPage();
  finishLoad(runtime);
  runtime.elements["timeline-loader-enabled"].checked = true;
  runtime.elements["options-form"].listeners.input({ target: runtime.elements["timeline-loader-enabled"] });

  const api = runtime.context.KosajiGithubSettings;
  runtime.storageChangeListeners[0]({
    [api.STORAGE_KEY]: { newValue: { ...api.DEFAULT_SETTINGS, timelineLoaderEnabled: false } }
  }, "sync");

  assert.equal(runtime.elements.status.textContent, "Settings changed in another tab. Copy any edits you want to keep, then reload this page.");
  assert.equal(runtime.elements.status.classList.toggle instanceof Function, true);
  assert.equal(runtime.elements.save.disabled, true);
  assert.equal(runtime.pendingSets.length, 0);
});

test("incomplete Chrome Sync reply data remains read-only until all referenced items arrive", () => {
  const runtime = runOptionsPage({ deferReads: true });
  const api = runtime.context.KosajiGithubSettings;
  const entries = api.quickReplyStorageEntries([{ id: "one", label: "Review", body: "Will review." }]);
  finishLoad(runtime, api.DEFAULT_SETTINGS, { [api.QUICK_REPLIES_INDEX_KEY]: ["one"] });
  assert.match(runtime.elements.status.textContent, /Quick Replies.*incomplete/);
  assert.equal(runtime.elements.save.disabled, true);
  assert.equal(runtime.elements.reset.disabled, true);
  runtime.elements["options-form"].listeners.submit({ preventDefault() {} });
  runtime.elements.reset.listeners.click();
  assert.equal(runtime.pendingSets.length, 0);
  assert.equal(runtime.localSets.length, 0);
  const key = api.quickReplyStorageKey("one");
  runtime.storageChangeListeners[0]({ [key]: { newValue: entries[key] } }, "sync");
  finishLoad(runtime, api.DEFAULT_SETTINGS, entries);
  assert.equal(runtime.elements.save.disabled, false);
  assert.equal(quickReplyInput(runtime, 0, "body").value, "Will review.");
});

test("quick reply cleanup preserves a body that arrived before its new index", () => {
  const runtime = runOptionsPage();
  const api = runtime.context.KosajiGithubSettings;
  const entries = api.quickReplyStorageEntries([{ id: "one", label: "Review", body: "First" }]);
  const incoming = api.quickReplyStorageKey("one", "incoming");
  finishLoad(runtime, api.DEFAULT_SETTINGS, { ...entries, [incoming]: { label: "Review", body: "Second" } });
  runtime.elements["options-form"].listeners.submit({ preventDefault() {} });
  assert.equal(Object.hasOwn(runtime.pendingSets[0], incoming), false);
  assert.deepEqual(Array.from(runtime.pendingRemoves[0]), [api.quickReplyStorageKey("one")]);
});

test("options page keeps settings disabled until storage has loaded", () => {
  const runtime = runOptionsPage();

  assert.equal(runtime.elements["timeline-loader-enabled"].disabled, true);
  assert.equal(runtime.elements["load-delay"].disabled, true);
  assert.equal(runtime.elements.save.disabled, true);
  assert.equal(runtime.elements.reset.disabled, true);

  finishLoad(runtime, {
    timelineLoaderEnabled: false,
    autoScrollToLatestEnabled: true,
    loadDelayMs: 2000,
    autoExpandItemLimit: 250,
    manualBatchSize: 75
  });

  assert.equal(runtime.elements["timeline-loader-enabled"].checked, false);
  assert.equal(runtime.elements["auto-scroll-to-latest-enabled"].checked, true);
  assert.equal(runtime.elements["load-delay"].value, "2000");
  assert.equal(runtime.elements["auto-expand-item-limit"].value, "250");
  assert.equal(runtime.elements["manual-batch-size"].value, "75");
  assert.equal(runtime.elements["timeline-loader-enabled"].disabled, false);
  assert.equal(runtime.elements.save.disabled, false);
  assert.equal(runtime.elements.reset.disabled, false);
});

test("options page grants and removes the optional download permission with the feature", () => {
  const runtime = runOptionsPage({ permissionRequestGranted: true });
  const api = runtime.context.KosajiGithubSettings;
  finishLoad(runtime);
  const checkbox = runtime.elements["attachment-filename-preservation-enabled"];

  checkbox.checked = true;
  checkbox.listeners.change();
  assert.equal(
    runtime.localSets[0][api.ATTACHMENT_FILENAME_STORAGE_KEY],
    true
  );
  assert.equal(checkbox.checked, true);
  assert.equal(runtime.elements.status.textContent, "Saved.");

  checkbox.checked = false;
  checkbox.listeners.change();
  assert.equal(
    runtime.localSets[1][api.ATTACHMENT_FILENAME_STORAGE_KEY],
    false
  );
  assert.equal(checkbox.checked, false);
});

test("unreadable settings never unlock a Repo options form with default values", () => {
  for (const mode of ["sync", "local", "permission"]) {
    const runtime = runOptionsPage();
    const { chrome } = runtime.context;
    if (mode === "local") chrome.storage.local.get = (_key, done) => done(null);
    if (mode === "permission") chrome.permissions.contains = (_details, done) => done(undefined);
    runtime.pendingGets.shift().callback(mode === "sync" ? [] : {});
    assert.equal(runtime.elements.save.disabled, true, mode);
    assert.equal(runtime.elements.reset.disabled, true, mode);
    assert.equal(runtime.elements.status.textContent, "Could not load settings.");
  }
});

test("settings can retry a stalled initial read without accepting its late result", () => {
  for (const stage of ["sync", "local", "permission"]) {
    const runtime = runOptionsPage({ deferReads: true });
    const { chrome } = runtime.context;
    const { elements } = runtime;
    const retry = elements["retry-settings-load"];
    let stale;
    if (stage === "sync") {
      stale = runtime.pendingGets.shift().callback;
    } else {
      const owner = stage === "local" ? chrome.storage.local : chrome.permissions;
      const name = stage === "local" ? "get" : "contains";
      const original = owner[name];
      owner[name] = (_key, done) => { stale = done; };
      finishLoad(runtime);
      owner[name] = original;
    }
    latestActiveTimer(runtime).callback();
    assert.equal(retry.hidden, false);
    assert.equal(elements.save.disabled, true);
    retry.listeners.click();
    assert.equal(retry.hidden, true);
    assert.equal(elements.save.disabled, true);
    finishLoad(runtime, { manualBatchSize: 96 });
    stale(stage === "permission" ? true : {});
    assert.equal(latestActiveTimer(runtime), undefined);
    assert.equal(elements.save.disabled, false);
    assert.equal(elements["manual-batch-size"].value, "96");
    assert.equal(elements.status.textContent, "");
  }
});

test("settings load retry is available after transient errors but never discards a local draft", () => {
  const runtime = runOptionsPage({ deferReads: true });
  const { elements, context, pendingGets, storageChangeListeners } = runtime;
  const retry = elements["retry-settings-load"];
  pendingGets.shift().callback(null);
  assert.equal(retry.hidden, false);
  storageChangeListeners[0]({ [context.KosajiGithubSettings.STORAGE_KEY]: {} }, "sync");
  assert.equal(elements.status.textContent, "Could not load settings.");
  retry.listeners.click();
  finishLoad(runtime);
  const draft = quickReplyInput(runtime, 0, "body");
  draft.value = "Unsaved";
  elements["options-form"].listeners.input({ target: draft });
  storageChangeListeners[0]({ [context.KosajiGithubSettings.STORAGE_KEY]: {} }, "sync");
  assert.equal(retry.hidden, true);
  retry.listeners.click();
  assert.equal(pendingGets.length, 0);
  assert.equal(draft.value, "Unsaved");
  assert.equal(elements.save.disabled, true);
});

test("options page keeps attachment filenames off when permission is denied", () => {
  const runtime = runOptionsPage({ permissionRequestGranted: false });
  finishLoad(runtime);
  const checkbox = runtime.elements["attachment-filename-preservation-enabled"];

  checkbox.checked = true;
  checkbox.listeners.change();

  assert.equal(runtime.localSets.length, 0);
  assert.equal(checkbox.checked, false);
  assert.equal(runtime.elements.status.textContent, "Download permission was not granted.");
});

test("options can remove leftover download access without losing an unsaved reply", () => {
  const options = { permissionGranted: true, permissionRemoveFails: true };
  const runtime = runOptionsPage(options);
  finishLoad(runtime);
  const { elements, context, localSets, pendingSets } = runtime;
  const button = elements["remove-download-permission"];
  assert.equal(button.hidden, false);
  assert.match(elements["attachment-permission-status"].textContent, /Chrome still allows/);
  button.listeners.click();
  assert.match(elements.status.textContent, /could not remove/);
  assert.equal(button.hidden, false);
  const draft = quickReplyInput(runtime, 0, "body");
  draft.value = "Keep these edits.";
  elements["options-form"].listeners.input({ target: draft });
  options.permissionRemoveFails = false;
  button.listeners.click();
  assert.equal(button.hidden, true);
  assert.equal(elements["attachment-filename-preservation-enabled"].checked, false);
  assert.equal(elements["attachment-permission-status"].textContent, "Off");
  assert.equal(localSets.length, 0);
  assert.equal(draft.value, "Keep these edits.");
  latestActiveTimer(runtime).callback();
  assert.equal(pendingSets.length, 1);
  assert.equal(context.KosajiGithubSettings.readStoredQuickReplies(runtime.syncValues)[0].body, draft.value);
});

test("popup changes and permission events refresh only the local setting during a Quick Reply edit", () => {
  const runtime = runOptionsPage();
  finishLoad(runtime);
  const { elements, context, windowListeners, storageChangeListeners } = runtime;
  const key = context.KosajiGithubSettings.ATTACHMENT_FILENAME_STORAGE_KEY;
  const field = quickReplyInput(runtime, 0, "body");
  field.value = "Do not lose my draft";
  elements["options-form"].listeners.input({ target: field });
  const autosave = latestActiveTimer(runtime);
  const toggle = elements["attachment-filename-preservation-enabled"];
  context.chrome.permissions.contains = (_details, done) => done(true);
  context.chrome.storage.local.get = (name, done) => done({ [name]: true });
  windowListeners.permissionAdded({ permissions: ["nativeMessaging"] });
  assert.equal(toggle.checked, false);
  storageChangeListeners[0]({ [key]: { newValue: true } }, "local");
  assert.equal(toggle.checked, true);
  context.chrome.permissions.contains = (_details, done) => done(false);
  windowListeners.permissionRemoved({ permissions: ["downloads"] });
  assert.equal(toggle.checked, false);
  assert.equal(elements.save.disabled, false);
  assert.equal(quickReplyInput(runtime, 0, "body"), field);
  assert.equal(field.value, "Do not lose my draft");
  assert.equal(field.readOnly, false);
  assert.equal(latestActiveTimer(runtime), autosave);
  autosave.callback();
  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.localSets.length, 0);
  assert.equal(context.KosajiGithubSettings.readStoredQuickReplies(runtime.syncValues)[0].body, field.value);
});

test("attachment refreshes survive a pending Sync save and ignore superseded replies", () => {
  const runtime = runOptionsPage({ deferSetCallbacks: true, permissionGranted: true });
  finishLoad(runtime);
  const { elements, context, windowListeners } = runtime;
  const toggle = elements["attachment-filename-preservation-enabled"];
  const read = () => windowListeners.permissionAdded({ permissions: ["downloads"] });
  const responses = [];
  context.chrome.storage.local.get = (key, done) => responses.push(value => done({ [key]: value }));
  read();
  read();
  assert.equal(toggle.disabled, true);
  assert.equal(elements.save.disabled, false);
  assert.equal(elements.reset.disabled, true);
  responses[1](true);
  responses[0](false);
  assert.equal(toggle.checked, true);
  elements["options-form"].listeners.submit({ preventDefault() {} });
  read();
  read();
  runtime.pendingSetCallbacks.shift()();
  responses.at(-1)(false);
  assert.equal(toggle.checked, false);
  assert.equal(toggle.disabled, false);
  assert.equal(elements["remove-download-permission"].hidden, false);
  assert.equal(runtime.pendingSets.length, 1);
});

test("a stalled attachment refresh offers a local retry without clearing an invalid reply", () => {
  const runtime = runOptionsPage({ permissionGranted: true });
  finishLoad(runtime);
  const { elements, context, windowListeners } = runtime;
  const field = quickReplyInput(runtime, 0, "label");
  field.value = "";
  elements["options-form"].listeners.input({ target: field });
  elements["options-form"].listeners.submit({ preventDefault() {} });
  const warning = elements.status.textContent;
  const retry = elements["retry-attachment-load"];
  const toggle = elements["attachment-filename-preservation-enabled"];
  let late;
  context.chrome.storage.local.get = (key, done) => { late = () => done({ [key]: false }); };
  windowListeners.permissionAdded({ permissions: ["downloads"] });
  latestActiveTimer(runtime, 5000).callback();
  assert.equal(toggle.disabled, true);
  assert.equal(elements.reset.disabled, true);
  assert.equal(retry.hidden, false);
  assert.match(elements["attachment-permission-status"].textContent, /Could not load/);
  context.chrome.storage.local.get = (key, done) => done({ [key]: true });
  retry.listeners.click();
  late();
  assert.equal(toggle.disabled, false);
  assert.equal(toggle.checked, true);
  assert.equal(elements.reset.disabled, false);
  assert.equal(retry.hidden, true);
  assert.equal(elements.status.textContent, warning);
  assert.equal(quickReplyInput(runtime, 0, "label"), field);
  assert.equal(field.value, "");
  assert.equal(runtime.localSets.length, 0);
});

test("lost attachment write replies release settings without revoking access or continuing a reset", () => {
  for (const mode of ["enable", "disable", "reset"]) {
    const runtime = runOptionsPage({
      permissionGranted: mode !== "enable", attachmentEnabled: mode !== "enable", permissionRequestGranted: true
    });
    finishLoad(runtime);
    const { elements, context } = runtime;
    const field = quickReplyInput(runtime, 0, "body");
    field.value = "Keep this draft";
    elements["options-form"].listeners.input({ target: field });
    const toggle = elements["attachment-filename-preservation-enabled"];
    const { storage, permissions } = context.chrome;
    let reply, removes = 0, writes = 0;
    permissions.remove = () => { removes++; };
    storage.local.set = (_entries, done) => { reply = done; writes++; };
    if (mode === "reset") elements.reset.listeners.click();
    else { toggle.checked = mode === "enable"; toggle.listeners.change(); }
    assert.equal(elements.reset.disabled, true);
    storage.local.get = (key, done) => done({ [key]: mode !== "reset" });
    latestActiveTimer(runtime, 5000).callback();
    assert.equal(elements.save.disabled, false);
    assert.equal(toggle.checked, mode !== "reset");
    assert.equal(elements["remove-download-permission"].hidden, mode !== "reset");
    assert.match(elements["attachment-permission-status"].textContent, /\nChrome could not confirm/);
    context.chrome.runtime.lastError = mode === "enable" ? { message: "late" } : null;
    reply();
    context.chrome.runtime.lastError = null;
    assert.equal(removes, 0);
    assert.equal(writes, 1);
    assert.equal(runtime.pendingSets.length, 0);
    assert.equal(field.value, "Keep this draft");
    if (mode === "reset") {
      assert.match(elements.status.textContent, /confirm/);
      assert.equal(latestActiveTimer(runtime), undefined);
    } else {
      latestActiveTimer(runtime).callback();
      assert.equal(runtime.pendingSets.length, 1);
      assert.match(elements["attachment-permission-status"].textContent, /confirm/);
    }
  }
});

test("automatic permission cleanup stops when a newer local preference requires access", () => {
  for (const mode of ["enable-failed", "disable", "reset"]) {
    const enable = mode === "enable-failed";
    const runtime = runOptionsPage({ permissionRequestGranted: true, permissionGranted: !enable, attachmentEnabled: !enable });
    finishLoad(runtime);
    const { elements, context, pendingSets } = runtime;
    const toggle = elements["attachment-filename-preservation-enabled"];
    const { storage, permissions } = context.chrome;
    let removals = 0;
    permissions.remove = () => { removals++; };
    storage.local.get = (key, done) => done({ [key]: true });
    if (enable) storage.local.set = () => { throw new Error("unavailable"); };
    if (mode === "reset") elements.reset.listeners.click();
    else { toggle.checked = enable; toggle.listeners.change(); }
    assert.equal(removals, 0);
    assert.equal(pendingSets.length, 0);
    assert.equal(toggle.checked, true);
    assert.equal(toggle.disabled, false);
    assert.equal(elements.reset.disabled, false);
    assert.equal(elements["remove-download-permission"].hidden, true);
  }
});

test("options cleanup keeps access when another tab has just enabled the feature", () => {
  for (const reread of ["enabled", "unavailable"]) {
    const runtime = runOptionsPage({ permissionGranted: true });
    finishLoad(runtime);
    const { elements, context } = runtime;
    const button = elements["remove-download-permission"];
    let resume;
    let removals = 0;
    context.chrome.storage.local.get = (key, done) => {
      resume = () => done(reread === "enabled" ? { [key]: true } : null);
    };
    context.chrome.permissions.remove = () => { removals++; };
    button.listeners.click();
    assert.equal(button.disabled, true);
    assert.equal(elements.reset.disabled, true);
    resume();
    assert.equal(removals, 0);
    assert.equal(elements.reset.disabled, false);
    assert.equal(button.hidden, reread === "enabled");
    assert.equal(elements["attachment-filename-preservation-enabled"].checked, reread === "enabled");
    if (reread === "unavailable") assert.match(elements.status.textContent, /Could not load/);
  }
});

test("options page auto-saves typed values after a quota-safe debounce", () => {
  const runtime = runOptionsPage();
  const api = runtime.context.KosajiGithubSettings;
  finishLoad(runtime);

  runtime.elements["auto-expand-item-limit"].value = "230";
  runtime.elements["options-form"].listeners.input({
    target: runtime.elements["auto-expand-item-limit"]
  });

  assert.equal(runtime.pendingSets.length, 0);
  assert.equal(runtime.elements.status.textContent, "Saving...");
  const timer = latestActiveTimer(runtime);
  assert.equal(timer.delay, 5000);
  timer.callback();

  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.pendingSets[0][api.SYNC_STORAGE_KEYS.autoExpandItemLimit], 230);
  assert.equal(runtime.elements.status.textContent, "Saved.");
});

test("options page auto-saves checkbox and select changes without a typing delay", () => {
  const runtime = runOptionsPage();
  const api = runtime.context.KosajiGithubSettings;
  finishLoad(runtime);

  runtime.elements["timeline-loader-enabled"].checked = true;
  runtime.elements["options-form"].listeners.change({
    target: runtime.elements["timeline-loader-enabled"]
  });

  const checkboxTimer = latestActiveTimer(runtime);
  assert.equal(checkboxTimer.delay, 0);
  checkboxTimer.callback();
  assert.equal(runtime.pendingSets[0][api.SYNC_STORAGE_KEYS.timelineLoaderEnabled], true);
  const firstReplyRefs = runtime.pendingSets[0][api.QUICK_REPLIES_INDEX_KEY].replies;

  runtime.elements["load-delay"].value = "2000";
  runtime.elements["options-form"].listeners.change({
    target: runtime.elements["load-delay"]
  });

  const selectTimer = latestActiveTimer(runtime);
  assert.equal(selectTimer.delay, 0);
  selectTimer.callback();
  assert.equal(runtime.pendingSets[1][api.SYNC_STORAGE_KEYS.loadDelayMs], 2000);
  assert.equal(Object.hasOwn(runtime.pendingSets[1], api.SYNC_STORAGE_KEYS.timelineLoaderEnabled), false);
  const secondReplyRefs = runtime.pendingSets[1][api.QUICK_REPLIES_INDEX_KEY].replies;
  assert.deepEqual(
    Array.from(secondReplyRefs, (reference) => reference.token),
    Array.from(firstReplyRefs, (reference) => reference.token)
  );
  assert.equal(runtime.pendingRemoves.length, 0);
});

test("options page debounces repeated input into one save", () => {
  const runtime = runOptionsPage();
  const api = runtime.context.KosajiGithubSettings;
  finishLoad(runtime);

  runtime.elements["manual-batch-size"].value = "60";
  runtime.elements["options-form"].listeners.input({
    target: runtime.elements["manual-batch-size"]
  });
  const firstTimer = latestActiveTimer(runtime);

  runtime.elements["manual-batch-size"].value = "70";
  runtime.elements["options-form"].listeners.input({
    target: runtime.elements["manual-batch-size"]
  });
  const secondTimer = latestActiveTimer(runtime);

  assert.equal(firstTimer.cleared, true);
  assert.equal(secondTimer.delay, 5000);
  secondTimer.callback();
  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.pendingSets[0][api.SYNC_STORAGE_KEYS.manualBatchSize], 70);
});

test("options page keeps fields responsive and queues edits during an auto-save", () => {
  const runtime = runOptionsPage({ deferSetCallbacks: true });
  const api = runtime.context.KosajiGithubSettings;
  finishLoad(runtime);

  runtime.elements["timeline-loader-enabled"].checked = false;
  runtime.elements["options-form"].listeners.change({
    target: runtime.elements["timeline-loader-enabled"]
  });
  latestActiveTimer(runtime, 0).callback();

  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.elements["timeline-loader-enabled"].disabled, false);
  assert.equal(runtime.elements["manual-batch-size"].disabled, false);

  runtime.elements["manual-batch-size"].value = "80";
  runtime.elements["options-form"].listeners.input({
    target: runtime.elements["manual-batch-size"]
  });
  latestActiveTimer(runtime, 5000).callback();
  assert.equal(runtime.pendingSets.length, 1);

  runtime.pendingSetCallbacks.shift()();
  latestActiveTimer(runtime, 0).callback();
  assert.equal(runtime.pendingSets.length, 2);
  assert.equal(runtime.pendingSets[1][api.SYNC_STORAGE_KEYS.manualBatchSize], 80);

  runtime.pendingSetCallbacks.shift()();
  assert.equal(runtime.elements.status.textContent, "Saved.");
});

test("options page warns before leaving only while a save is pending", () => {
  const runtime = runOptionsPage();
  let preventDefaultCalls = 0;
  finishLoad(runtime);

  runtime.elements["manual-batch-size"].value = "90";
  runtime.elements["options-form"].listeners.input({
    target: runtime.elements["manual-batch-size"]
  });
  const event = {
    preventDefault() {
      preventDefaultCalls += 1;
    },
    returnValue: undefined
  };

  runtime.windowListeners.beforeunload(event);
  assert.equal(preventDefaultCalls, 1);
  assert.equal(event.returnValue, "");

  latestActiveTimer(runtime).callback();
  runtime.windowListeners.beforeunload({
    preventDefault() {
      preventDefaultCalls += 1;
    }
  });
  assert.equal(preventDefaultCalls, 1);
});

test("options page preserves edited values when auto-save fails", () => {
  const runtime = runOptionsPage({ throwOnSet: true });
  finishLoad(runtime);

  runtime.elements["auto-expand-item-limit"].value = "333";
  runtime.elements["options-form"].listeners.input({
    target: runtime.elements["auto-expand-item-limit"]
  });
  latestActiveTimer(runtime).callback();

  assert.equal(runtime.elements["auto-expand-item-limit"].value, "333");
  assert.equal(runtime.elements["auto-expand-item-limit"].disabled, false);
  assert.equal(runtime.elements.save.disabled, false);
  assert.equal(runtime.elements.reset.disabled, false);
  assert.equal(runtime.elements.status.textContent, "Could not save settings.");
});

test("Repo checks saved data before autosave, explicit save and reset even without a storage notification", () => {
  for (const action of ["auto", "save", "reset"]) {
    for (const changed of ["body", "index", "scalar", "missing"]) {
      const runtime = runOptionsPage({ permissionGranted: true, attachmentEnabled: true });
      const api = runtime.context.KosajiGithubSettings;
      const key = api.quickReplyStorageKey("one");
      const entries = api.quickReplyStorageEntries([{ id: "one", label: "One", body: "Initial" }]);
      finishLoad(runtime, api.DEFAULT_SETTINGS, entries);
      const field = quickReplyInput(runtime, 0, "body");
      field.value = "Keep my draft";
      runtime.elements["options-form"].listeners.input({ target: field });
      if (changed === "body") runtime.syncValues[key] = { label: "One", body: "New from Sync" };
      if (changed === "missing") delete runtime.syncValues[key];
      if (changed === "index") runtime.syncValues[api.QUICK_REPLIES_INDEX_KEY] = [];
      if (changed === "scalar") runtime.syncValues[api.SYNC_STORAGE_KEYS.manualBatchSize] = 99;
      if (action === "auto") latestActiveTimer(runtime, 5000).callback();
      if (action === "save") runtime.elements["options-form"].listeners.submit({ preventDefault() {} });
      if (action === "reset") runtime.elements.reset.listeners.click();
      assert.equal(runtime.pendingSets.length, 0, action + " " + changed);
      assert.equal(runtime.pendingRemoves.length, 0);
      assert.equal(runtime.localSets.length, 0);
      assert.equal(field.value, "Keep my draft");
      assert.match(runtime.elements.status.textContent, /Settings changed in another tab/);
      assert.equal(runtime.elements.save.disabled, true);
    }
  }
});

test("a Sync notification during the final read invalidates even a previously matching response", () => {
  const runtime = runOptionsPage({ deferReads: true });
  finishLoad(runtime);
  const api = runtime.context.KosajiGithubSettings;
  runtime.elements["options-form"].listeners.submit({ preventDefault() {} });
  assert.equal(runtime.pendingSets.length, 0);
  runtime.storageChangeListeners[0]({ [api.QUICK_REPLIES_INDEX_KEY]: { newValue: [] } }, "sync");
  finishLoad(runtime);
  assert.equal(runtime.pendingSets.length, 0);
  assert.match(runtime.elements.status.textContent, /Settings changed in another tab/);
});

test("reset rechecks Sync after removing download permission and reflects the completed local change", () => {
  const runtime = runOptionsPage({ deferReads: true, permissionGranted: true, attachmentEnabled: true });
  const api = runtime.context.KosajiGithubSettings;
  finishLoad(runtime);
  runtime.elements.reset.listeners.click();
  assert.equal(runtime.localSets.length, 0);
  finishLoad(runtime);
  assert.equal(runtime.localSets.length, 1);
  finishLoad(runtime, api.DEFAULT_SETTINGS, { [api.QUICK_REPLIES_INDEX_KEY]: [] });
  assert.equal(runtime.pendingSets.length, 0);
  assert.equal(runtime.elements["attachment-filename-preservation-enabled"].checked, false);
  assert.match(runtime.elements.status.textContent, /Settings changed in another tab/);
});

test("storage read failures leave the draft editable for retry without attempting cleanup", () => {
  const runtime = runOptionsPage();
  finishLoad(runtime);
  const { chrome } = runtime.context;
  const get = chrome.storage.sync.get;
  const field = quickReplyInput(runtime, 0, "body");
  field.value = "Pending reply";
  runtime.elements["options-form"].listeners.input({ target: field });
  const submit = () => runtime.elements["options-form"].listeners.submit({ preventDefault() {} });
  for (const failure of [
    () => { throw new Error("Sync unavailable"); },
    (_key, callback) => {
      chrome.runtime.lastError = { message: "Read failed" };
      callback({});
      chrome.runtime.lastError = null;
    }
  ]) {
    chrome.storage.sync.get = failure;
    submit();
    assert.equal(runtime.pendingSets.length, 0);
    assert.equal(runtime.pendingRemoves.length, 0);
    assert.equal(runtime.elements.save.disabled, false);
    assert.equal(field.value, "Pending reply");
    assert.match(runtime.elements.status.textContent, /Could not save/);
  }
  chrome.storage.sync.get = get;
  submit();
  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.elements.status.textContent, "Saved.");
});

test("a stalled Sync read before Save or Reset cannot block editing or start a late write", () => {
  for (const stage of ["save", "reset", "reset-after-permission"]) {
    const runtime = runOptionsPage({ deferReads: true, permissionGranted: true, attachmentEnabled: true });
    finishLoad(runtime);
    const body = quickReplyInput(runtime, 0, "body");
    body.value = "My draft";
    const form = runtime.elements["options-form"];
    form.listeners.input({ target: body });
    if (stage === "save") form.listeners.submit({ preventDefault() {} });
    else runtime.elements.reset.listeners.click();
    if (stage === "reset-after-permission") finishLoad(runtime);
    const late = runtime.pendingGets.shift();
    const expired = latestActiveTimer(runtime, 5000);
    assert.ok(expired);
    expired.callback();
    assert.equal(body.disabled, false);
    assert.equal(body.value, "My draft");
    assert.equal(runtime.elements.save.disabled, false);
    assert.match(runtime.elements.status.textContent, /Could not (save|reset)/);
    form.listeners.submit({ preventDefault() {} });
    late.callback({ ...runtime.syncValues });
    assert.equal(runtime.pendingSets.length, 0);
    assert.equal(runtime.localSets.length, stage === "reset-after-permission" ? 1 : 0);
    assert.equal(runtime.elements.save.disabled, true);
    finishLoad(runtime);
    assert.equal(runtime.pendingSets.length, 1);
    assert.equal(runtime.elements.status.textContent, "Saved.");
  }
});

test("a missing Sync write callback verifies the stored generation and preserves edits queued meanwhile", () => {
  const runtime = runOptionsPage({ deferSetCallbacks: true });
  const api = runtime.context.KosajiGithubSettings;
  finishLoad(runtime);
  const body = quickReplyInput(runtime, 0, "body");
  const form = runtime.elements["options-form"];
  body.value = "First draft";
  form.listeners.input({ target: body });
  form.listeners.submit({ preventDefault() {} });
  const late = runtime.pendingSetCallbacks.shift();
  const deadline = latestActiveTimer(runtime);
  body.value = "Keep this edit";
  form.listeners.input({ target: body });
  deadline.callback();
  assert.equal(runtime.elements.save.disabled, false);
  assert.equal(body.value, "Keep this edit");
  latestActiveTimer(runtime, 0).callback();
  assert.equal(runtime.pendingSets.length, 2);
  late();
  assert.equal(runtime.elements.save.disabled, true);
  runtime.pendingSetCallbacks.shift()();
  assert.equal(runtime.elements.status.textContent, "Saved.");
  assert.equal(api.readQuickReplySnapshot(runtime.syncValues).replies[0].body, "Keep this edit");
});

test("an unconfirmed Sync write never starts cleanup or overwrites a competing reply", () => {
  for (const stage of ["changed", "unreadable", "stalled"]) {
    const runtime = runOptionsPage({ deferSetCallbacks: true });
    const api = runtime.context.KosajiGithubSettings;
    finishLoad(runtime, api.DEFAULT_SETTINGS, api.quickReplyStorageEntries([
      { id: "one", label: "One", body: "Initial" }
    ]));
    const body = quickReplyInput(runtime, 0, "body");
    const form = runtime.elements["options-form"];
    body.value = "Keep this draft";
    form.listeners.input({ target: body });
    form.listeners.submit({ preventDefault() {} });
    if (stage === "changed") runtime.syncValues[api.QUICK_REPLIES_INDEX_KEY] = [];
    if (stage === "unreadable") runtime.context.chrome.storage.sync.get = (_key, done) => done(null);
    if (stage === "stalled") runtime.context.chrome.storage.sync.get = () => {};
    latestActiveTimer(runtime).callback();
    if (stage === "stalled") latestActiveTimer(runtime).callback();
    runtime.pendingSetCallbacks.shift()();
    form.listeners.submit({ preventDefault() {} });
    assert.equal(runtime.pendingSets.length, 1);
    assert.equal(runtime.pendingRemoves.length, 0);
    assert.equal(runtime.elements.save.disabled, true);
    assert.equal(body.readOnly, true);
    assert.equal(body.value, "Keep this draft");
    assert.match(runtime.elements.status.textContent, /could not confirm/i);
  }
});

test("options reset locks fields during its write and renders defaults on success", () => {
  const runtime = runOptionsPage({ deferSetCallbacks: true });
  const api = runtime.context.KosajiGithubSettings;
  finishLoad(runtime, {
    timelineLoaderEnabled: true,
    autoScrollToLatestEnabled: true,
    loadDelayMs: 2000,
    autoExpandItemLimit: 300,
    manualBatchSize: 90
  });

  runtime.elements.reset.listeners.click();

  assert.equal(runtime.elements["timeline-loader-enabled"].disabled, true);
  assert.equal(runtime.elements["manual-batch-size"].disabled, true);
  assert.deepEqual(
    api.settingsFromStorage(runtime.pendingSets[0]),
    api.normalizeSettings(api.DEFAULT_SETTINGS)
  );

  runtime.pendingSetCallbacks.shift()();
  assert.equal(runtime.elements["timeline-loader-enabled"].checked, false);
  assert.equal(runtime.elements["auto-scroll-to-latest-enabled"].checked, false);
  assert.equal(runtime.elements["manual-batch-size"].value, "50");
  assert.equal(runtime.elements["timeline-loader-enabled"].disabled, false);
  assert.equal(runtime.elements.status.textContent, "Reset to defaults.");
});

function quickReplyCard(runtime, index) {
  return runtime.elements["quick-replies-list"].children[index];
}

function quickReplyInput(runtime, index, field) {
  const card = quickReplyCard(runtime, index);
  const fields = card.children[1];
  return fields.children[field === "label" ? 0 : 1].children[1];
}

function quickReplyAction(runtime, index, actionIndex) {
  return quickReplyCard(runtime, index).children[0].children[1].children[actionIndex];
}

function writtenQuickReplyRefs(runtime, writeIndex) {
  const api = runtime.context.KosajiGithubSettings;
  return runtime.pendingSets[writeIndex][api.QUICK_REPLIES_INDEX_KEY].replies;
}

test("options render localized starter replies and expose the configured button count", () => {
  const runtime = runOptionsPage({ language: "ja-JP" });
  finishLoad(runtime);

  assert.equal(runtime.elements["quick-replies-count"].textContent, "4 / 10");
  assert.equal(runtime.elements["quick-replies-list"].children.length, 4);
  assert.equal(quickReplyInput(runtime, 0, "label").value, "確認します");
  assert.equal(quickReplyInput(runtime, 0, "body").value, "ご報告ありがとうございます。内容を確認します。");
  assert.equal(quickReplyAction(runtime, 0, 0).disabled, true);
  assert.equal(quickReplyAction(runtime, 3, 1).disabled, true);
  assert.equal(quickReplyCard(runtime, 0).attributes["aria-labelledby"], "quick-reply-heading-0");
  assert.equal(quickReplyAction(runtime, 0, 2).attributes["aria-label"], "Delete: Reply 1: 確認します");
});

test("keyboard focus follows Quick Reply edits without landing on the next delete action", () => {
  const runtime = runOptionsPage();
  finishLoad(runtime);
  const add = runtime.elements["add-quick-reply"];
  const list = runtime.elements["quick-replies-list"];
  const act = (index, button) => list.listeners.click({ target: quickReplyAction(runtime, index, button) });
  assert.equal(runtime.focusHistory.length, 0);
  add.listeners.click();
  assert.equal(runtime.focusHistory.at(-1), quickReplyInput(runtime, 4, "label"));
  act(4, 0);
  assert.equal(runtime.focusHistory.at(-1), quickReplyAction(runtime, 3, 0));
  act(3, 1);
  assert.equal(runtime.focusHistory.at(-1), quickReplyInput(runtime, 4, "label"));
  act(4, 2);
  assert.equal(runtime.focusHistory.at(-1), quickReplyInput(runtime, 3, "label"));
  act(0, 2);
  assert.equal(runtime.focusHistory.at(-1), quickReplyInput(runtime, 0, "label"));
  for (let i = 0; i < 3; i++) act(0, 2);
  assert.equal(runtime.focusHistory.at(-1), add);
});

test("action names follow live Quick Reply label edits without replacing the input", () => {
  const runtime = runOptionsPage();
  finishLoad(runtime);
  const label = quickReplyInput(runtime, 1, "label");
  const action = quickReplyAction(runtime, 1, 2);
  for (const [text, expected] of [["  追加の確認  ", "Delete: Reply 2: 追加の確認"], ["  ", "Delete: Reply 2"]]) {
    label.value = text;
    runtime.elements["options-form"].listeners.input({ target: label });
    assert.equal(action.attributes["aria-label"], expected);
    assert.equal(quickReplyInput(runtime, 1, "label"), label);
  }
});

test("old Quick Reply events cannot edit or delete a different reply after reordering", () => {
  const runtime = runOptionsPage();
  finishLoad(runtime);
  const oldBody = quickReplyInput(runtime, 0, "body");
  const oldDelete = quickReplyAction(runtime, 0, 2);
  const list = runtime.elements["quick-replies-list"];
  list.listeners.click({ target: quickReplyAction(runtime, 0, 1) });
  const moved = quickReplyInput(runtime, 0, "body");
  oldBody.value = "Leftover edit";
  runtime.elements["options-form"].listeners.input({ target: oldBody });
  list.listeners.click({ target: oldDelete });
  assert.equal(list.children.length, 4);
  assert.equal(quickReplyInput(runtime, 0, "body"), moved);
  latestActiveTimer(runtime, 0).callback();
  const saved = runtime.context.KosajiGithubSettings.readQuickReplySnapshot(runtime.syncValues);
  assert.equal(saved.replies[0].id, "details");
  assert.equal(saved.replies[0].body, moved.value);
});

test("IME composition suspends pending saves and list changes until the final Quick Reply text is available", () => {
  const runtime = runOptionsPage({ language: "ja" });
  finishLoad(runtime);
  const { listeners } = runtime.elements["options-form"];
  const body = quickReplyInput(runtime, 0, "body");
  body.value = "前";
  listeners.input({ target: body });
  const previous = latestActiveTimer(runtime, 5000);
  listeners.compositionstart({ target: body });
  assert.equal(previous.cleared, true);
  body.value = "前へんしん";
  listeners.input({ target: body, isComposing: true });
  listeners.submit({ preventDefault() {} });
  runtime.elements["quick-replies-list"].listeners.click({ target: quickReplyAction(runtime, 0, 2) });
  runtime.elements["add-quick-reply"].listeners.click();
  runtime.elements.reset.listeners.click();
  previous.callback();
  assert.equal(runtime.pendingSets.length, 0);
  assert.equal(runtime.localSets.length, 0);
  assert.equal(quickReplyInput(runtime, 0, "body"), body);
  assert.equal(latestActiveTimer(runtime), undefined);
  listeners.compositionend({ target: quickReplyInput(runtime, 1, "body") });
  assert.equal(latestActiveTimer(runtime), undefined);
  body.value = "前返信";
  listeners.compositionend({ target: body });
  latestActiveTimer(runtime, 5000).callback();
  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.context.KosajiGithubSettings.readQuickReplySnapshot(runtime.syncValues).replies[0].body, "前返信");
});

test("a previous Repo save completing during composition cannot persist the intermediate text", () => {
  const runtime = runOptionsPage({ deferSetCallbacks: true });
  finishLoad(runtime);
  const { listeners } = runtime.elements["options-form"];
  const label = quickReplyInput(runtime, 0, "label");
  listeners.submit({ preventDefault() {} });
  listeners.compositionstart({ target: label });
  label.value = "かくにん";
  listeners.input({ target: label, isComposing: true });
  runtime.pendingSetCallbacks.shift()();
  assert.equal(latestActiveTimer(runtime), undefined);
  label.value = "確認";
  listeners.compositionend({ target: label });
  latestActiveTimer(runtime, 5000).callback();
  assert.equal(runtime.pendingSets.length, 2);
  const current = runtime.context.KosajiGithubSettings.readQuickReplySnapshot(runtime.syncValues);
  assert.equal(current.replies[0].label, "確認");
});

test("blur recovers an interrupted composition without blocking other settings", () => {
  const runtime = runOptionsPage();
  finishLoad(runtime);
  const { listeners } = runtime.elements["options-form"];
  const label = quickReplyInput(runtime, 0, "label");
  listeners.compositionstart({ target: label });
  listeners.compositionend({ target: label });
  assert.equal(latestActiveTimer(runtime), undefined);
  listeners.compositionstart({ target: label });
  label.value = "詳しく";
  listeners.input({ target: label, isComposing: true });
  listeners.focusout({ target: label });
  listeners.compositionstart({ target: runtime.elements["manual-batch-size"] });
  latestActiveTimer(runtime, 5000).callback();
  assert.equal(runtime.pendingSets.length, 1);
  assert.equal(runtime.context.KosajiGithubSettings.readQuickReplySnapshot(runtime.syncValues).replies[0].label, "詳しく");
});

test("editing a quick reply saves its order and body in separate sync items", () => {
  const runtime = runOptionsPage();
  const api = runtime.context.KosajiGithubSettings;
  finishLoad(runtime);
  const label = quickReplyInput(runtime, 0, "label");
  const body = quickReplyInput(runtime, 0, "body");

  label.value = "Investigating";
  runtime.elements["options-form"].listeners.input({ target: label });
  body.value = "We are investigating this now.";
  runtime.elements["options-form"].listeners.input({ target: body });
  latestActiveTimer(runtime, 5000).callback();

  const references = writtenQuickReplyRefs(runtime, 0);
  assert.equal(runtime.pendingSets[0][api.QUICK_REPLIES_INDEX_KEY].version, 2);
  assert.deepEqual(Array.from(references, (reference) => reference.id), [
    "checking", "details", "duplicate", "fixed"
  ]);
  assert.deepEqual(
    JSON.parse(JSON.stringify(runtime.pendingSets[0][
      api.quickReplyStorageKey("checking", references[0].token)
    ])),
    { label: "Investigating", body: "We are investigating this now." }
  );
  assert.equal(quickReplyInput(runtime, 0, "body"), body);
});

test("maximum Unicode quick replies replace old generations without a transient sync quota spike", () => {
  const runtime = runOptionsPage({ language: "ja" });
  const api = runtime.context.KosajiGithubSettings;
  const replies = Array.from({ length: api.MAX_QUICK_REPLIES }, (_value, index) => ({
    id: `reply-${index}`,
    label: `返信${index}`,
    body: "旧".repeat(api.MAX_QUICK_REPLY_BODY_LENGTH)
  }));
  const refs = replies.map((reply, index) => ({
    id: reply.id,
    token: `old-generation-${index}`
  }));
  const previousEntries = api.quickReplyStorageEntries(replies, "ja", refs);
  finishLoad(runtime, api.DEFAULT_SETTINGS, previousEntries);

  for (let index = 0; index < replies.length; index += 1) {
    const body = quickReplyInput(runtime, index, "body");
    body.value = "新".repeat(api.MAX_QUICK_REPLY_BODY_LENGTH);
    runtime.elements["options-form"].listeners.input({ target: body });
  }
  latestActiveTimer(runtime, 5000).callback();

  const payload = runtime.pendingSets[0];
  for (const reference of refs) {
    assert.equal(payload[api.quickReplyStorageKey(reference.id, reference.token)], null);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(payload), "utf8") < 102400);
});

test("quick replies can be reordered and deleted with stale sync entries removed", () => {
  const runtime = runOptionsPage();
  const api = runtime.context.KosajiGithubSettings;
  const replies = [
    { id: "one", label: "One", body: "First" },
    { id: "two", label: "Two", body: "Second" }
  ];
  finishLoad(runtime, api.DEFAULT_SETTINGS, api.quickReplyStorageEntries(replies));

  runtime.elements["quick-replies-list"].listeners.click({
    target: quickReplyAction(runtime, 0, 1)
  });
  latestActiveTimer(runtime, 0).callback();
  const reorderedRefs = writtenQuickReplyRefs(runtime, 0);
  assert.deepEqual(Array.from(reorderedRefs, (reference) => reference.id), ["two", "one"]);
  assert.equal(runtime.pendingSets[0][api.quickReplyStorageKey("one")], null);
  assert.equal(runtime.pendingSets[0][api.quickReplyStorageKey("two")], null);
  assert.deepEqual(Array.from(runtime.pendingRemoves[0]), [
    api.quickReplyStorageKey("one"),
    api.quickReplyStorageKey("two")
  ]);

  runtime.elements["quick-replies-list"].listeners.click({
    target: quickReplyAction(runtime, 0, 2)
  });
  latestActiveTimer(runtime, 0).callback();
  const remainingRefs = writtenQuickReplyRefs(runtime, 1);
  assert.deepEqual(Array.from(remainingRefs, (reference) => reference.id), ["one"]);
  assert.equal(remainingRefs[0].token, reorderedRefs[1].token);
  assert.equal(
    runtime.pendingSets[1][api.quickReplyStorageKey("two", reorderedRefs[0].token)],
    null
  );
  assert.deepEqual(Array.from(runtime.pendingRemoves.at(-1)), [
    api.quickReplyStorageKey("two", reorderedRefs[0].token)
  ]);
});

test("invalid Quick Replies identify the field and take focus only on explicit Save", () => {
  const runtime = runOptionsPage();
  finishLoad(runtime);
  const form = runtime.elements["options-form"];
  const submit = () => form.listeners.submit({ preventDefault() {} });
  for (const field of ["label", "body"]) {
    const control = quickReplyInput(runtime, 1, field);
    const good = control.value;
    const focusCount = runtime.focusHistory.length;
    control.value = "broken\ud800";
    form.listeners.input({ target: control });
    latestActiveTimer(runtime, 5000).callback();
    assert.equal(runtime.pendingSets.length, 0);
    assert.equal(runtime.focusHistory.length, focusCount);
    assert.equal(control.attributes?.["aria-invalid"], "true");
    assert.equal(control.attributes["aria-describedby"], "status");
    assert.match(runtime.elements.status.textContent, /Reply 2/);
    assert.equal(control.parentElement.children.at(-1).textContent, runtime.elements.status.textContent);
    submit();
    assert.equal(runtime.focusHistory.at(-1), control);
    control.value = good;
    form.listeners.input({ target: control });
    assert.equal(control.attributes["aria-invalid"], undefined);
    assert.equal(control.attributes["aria-describedby"], undefined);
    assert.equal(control.parentElement.children.length, 2);
  }
  submit();
  assert.equal(runtime.pendingSets.length, 1);
});

test("a blur change from the previous label cannot clear the body validation message", () => {
  const runtime = runOptionsPage();
  finishLoad(runtime);
  runtime.elements["add-quick-reply"].listeners.click();
  const label = quickReplyInput(runtime, 4, "label");
  const body = quickReplyInput(runtime, 4, "body");
  const { listeners } = runtime.elements["options-form"];
  label.value = "Label";
  listeners.input({ type: "input", target: label });
  body.focus = () => listeners.change({ type: "change", target: label });
  listeners.submit({ preventDefault() {} });
  assert.equal(runtime.elements.status.textContent, "Reply 5 needs comment text.");
  assert.equal(body.attributes["aria-invalid"], "true");
  assert.equal(latestActiveTimer(runtime), undefined);
  body.value = "Only a change event";
  listeners.change({ type: "change", target: body });
  latestActiveTimer(runtime, 5000).callback();
  assert.equal(runtime.pendingSets.length, 1);
});

test("adding a reply requires both fields before auto-save can persist it", () => {
  const runtime = runOptionsPage();
  const api = runtime.context.KosajiGithubSettings;
  finishLoad(runtime);

  runtime.elements["add-quick-reply"].listeners.click();
  assert.equal(runtime.elements["quick-replies-count"].textContent, "5 / 10");
  assert.equal(runtime.pendingSets.length, 0);

  runtime.elements["options-form"].listeners.submit({ preventDefault() {} });
  assert.equal(runtime.pendingSets.length, 0);
  assert.equal(runtime.elements.status.textContent, "Reply 5 needs a button label.");

  const label = quickReplyInput(runtime, 4, "label");
  const body = quickReplyInput(runtime, 4, "body");
  label.value = "Custom";
  runtime.elements["options-form"].listeners.input({ target: label });
  body.value = "Custom body";
  runtime.elements["options-form"].listeners.input({ target: body });
  latestActiveTimer(runtime, 5000).callback();

  const references = writtenQuickReplyRefs(runtime, 0);
  assert.equal(references.length, 5);
  const customId = references[4].id;
  assert.deepEqual(
    JSON.parse(JSON.stringify(runtime.pendingSets[0][
      api.quickReplyStorageKey(customId, references[4].token)
    ])),
    { label: "Custom", body: "Custom body" }
  );
});

test("deleting the final reply persists an empty index and hides the configured list", () => {
  const runtime = runOptionsPage();
  const api = runtime.context.KosajiGithubSettings;
  const replies = [{ id: "only", label: "Only", body: "Body" }];
  finishLoad(runtime, api.DEFAULT_SETTINGS, api.quickReplyStorageEntries(replies));

  runtime.elements["quick-replies-list"].listeners.click({
    target: quickReplyAction(runtime, 0, 2)
  });
  latestActiveTimer(runtime, 0).callback();

  assert.deepEqual(
    JSON.parse(JSON.stringify(runtime.pendingSets[0][api.QUICK_REPLIES_INDEX_KEY])),
    { version: 2, replies: [] }
  );
  assert.equal(runtime.elements["quick-replies-count"].textContent, "0 / 10");
  assert.equal(runtime.elements["quick-replies-list"].children[0].className, "quick-replies-empty");
  assert.deepEqual(Array.from(runtime.pendingRemoves[0]), [api.quickReplyStorageKey("only")]);
});

test("a missing cleanup callback preserves saved replies and a retry ignores the late result", () => {
  const runtime = runOptionsPage();
  const api = runtime.context.KosajiGithubSettings;
  const key = api.quickReplyStorageKey("legacy");
  finishLoad(runtime, api.DEFAULT_SETTINGS, api.quickReplyStorageEntries([
    { id: "legacy", label: "Old", body: "Old body" }
  ]));
  let late;
  const sync = runtime.context.chrome.storage.sync;
  const remove = sync.remove;
  sync.remove = (_keys, callback) => { late = callback; };
  const body = quickReplyInput(runtime, 0, "body");
  const form = runtime.elements["options-form"];
  body.value = "First edit";
  form.listeners.input({ target: body });
  form.listeners.submit({ preventDefault() {} });
  assert.equal(runtime.syncValues[key], null);
  latestActiveTimer(runtime, 5000).callback();
  assert.match(runtime.elements.status.textContent, /Saved, but/);
  assert.equal(runtime.elements.save.disabled, false);
  sync.remove = remove;
  body.value = "New edit";
  form.listeners.input({ target: body });
  form.listeners.submit({ preventDefault() {} });
  late();
  assert.equal(runtime.syncValues[key], undefined);
  assert.equal(runtime.elements.status.textContent, "Saved.");
  assert.equal(api.readQuickReplySnapshot(runtime.syncValues).replies[0].body, "New edit");
  form.listeners.submit({ preventDefault() {} });
  assert.equal(runtime.elements.status.textContent, "Saved.");
});

test("a stale-entry removal failure keeps the saved value and reports pending cleanup", () => {
  const runtime = runOptionsPage({ throwOnRemove: true });
  const api = runtime.context.KosajiGithubSettings;
  const replies = [{ id: "only", label: "Only", body: "Body" }];
  finishLoad(runtime, api.DEFAULT_SETTINGS, api.quickReplyStorageEntries(replies));

  runtime.elements["quick-replies-list"].listeners.click({
    target: quickReplyAction(runtime, 0, 2)
  });
  latestActiveTimer(runtime, 0).callback();

  assert.equal(
    runtime.elements.status.textContent,
    "Saved, but old synchronized reply data could not be removed. It will be retried on the next save."
  );
  assert.equal(runtime.elements["add-quick-reply"].disabled, false);
  assert.equal(runtime.elements.save.disabled, false);
});
