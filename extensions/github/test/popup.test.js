const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");

function element() {
  return {
    checked: false,
    classList: { add() {}, remove() {} },
    disabled: false,
    listeners: {},
    textContent: "",
    addEventListener(type, listener) {
      this.listeners[type] = listener;
    }
  };
}

function loadPopup({
  permissionGranted = false,
  attachmentEnabled = permissionGranted,
  permissionRemoveSucceeded = true,
  requestGranted = true,
  storageReadFails = false,
  storageWriteFails = false
} = {}) {
  const writes = [];
  const permissionRequests = [];
  const permissionRemovals = [];
  const timers = new Set();
  const events = {};
  const eventFor = name => ({ addListener(handler) { events[name] = handler; } });
  let permissionState = permissionGranted;
  const elements = Object.fromEntries([
    "timeline-enabled",
    "timeline-status",
    "auto-scroll-enabled",
    "auto-scroll-status",
    "attachment-filename-enabled",
    "attachment-filename-status",
    "popup-status",
    "retry-load",
    "remove-download-permission",
    "open-options",
  ].map((id) => [id, element()]));
  const context = {
    setTimeout(callback, delay) {
      assert.ok(delay > 0 && delay <= 10000);
      timers.add(callback);
      return callback;
    },
    clearTimeout(callback) { timers.delete(callback); },
    chrome: {
      permissions: {
        onAdded: eventFor("granted"),
        onRemoved: eventFor("revoked"),
        contains(_details, callback) {
          // A permission callback has its own lastError scope even when
          // requested from inside a failed storage callback.
          const previous = context.chrome.runtime.lastError;
          context.chrome.runtime.lastError = null;
          callback(permissionState);
          context.chrome.runtime.lastError = previous;
        },
        request(details, callback) {
          permissionRequests.push(details);
          permissionState = requestGranted;
          callback(permissionState);
        },
        remove(details, callback) {
          permissionRemovals.push(details);
          if (permissionRemoveSucceeded) {
            permissionState = false;
          }
          callback(permissionRemoveSucceeded);
        }
      },
      runtime: {
        lastError: null,
        openOptionsPage() {}
      },
      storage: {
        onChanged: eventFor("changed"),
        local: {
          get(key, callback) {
            callback({ [key]: attachmentEnabled });
          },
          set(value, callback) {
            writes.push({ area: "local", value });
            if (!storageWriteFails) attachmentEnabled = value[context.KosajiGithubSettings.ATTACHMENT_FILENAME_STORAGE_KEY];
            context.chrome.runtime.lastError = storageWriteFails
              ? { message: "write failed" }
              : null;
            callback();
            context.chrome.runtime.lastError = null;
          }
        },
        sync: {
          get(key, callback) {
            if (storageReadFails) context.chrome.runtime.lastError = { message: "read failed" };
            callback({});
            context.chrome.runtime.lastError = null;
          },
          set(value, callback) {
            writes.push({ area: "sync", value });
            context.chrome.runtime.lastError = storageWriteFails
              ? { message: "write failed" }
              : null;
            callback();
            context.chrome.runtime.lastError = null;
          }
        }
      },
      tabs: { create() {} }
    },
    document: {
      getElementById(id) {
        return elements[id] || null;
      }
    },
    KosajiI18n: {
      t(_name, _substitutions, fallback) {
        return fallback;
      }
    }
  };
  vm.createContext(context);
  context.document.body = {};
  context.document.activeElement = context.document.body;
  for (const control of Object.values(elements)) {
    control.focus = () => { context.document.activeElement = control; };
  }
  runSource("src/settings.js", context);
  runSource("src/download-permission.js", context);
  runSource("src/popup.js", context);
  return { context, elements, permissionRemovals, permissionRequests, writes, timers, events };
}

test("popup retries a failed settings load without enabling controls with defaults", () => {
  const { elements, context } = loadPopup({ storageReadFails: true });
  const retry = elements["retry-load"];
  assert.equal(elements["timeline-enabled"].disabled, true);
  assert.equal(retry.hidden, false);
  assert.equal(elements["popup-status"].textContent, "Could not load settings.");
  const key = context.KosajiGithubSettings.SYNC_STORAGE_KEYS.timelineLoaderEnabled;
  context.chrome.storage.sync.get = (_keys, respond) => respond({ [key]: false });
  retry.listeners.click();
  assert.equal(elements["timeline-enabled"].disabled, false);
  assert.equal(elements["timeline-enabled"].checked, false);
  assert.equal(retry.hidden, true);
  assert.equal(elements["popup-status"].textContent, "");
});

test("popup reports a rejected settings tab request and lets the user retry", async () => {
  const { elements, context } = loadPopup();
  const open = elements["open-options"];
  context.chrome.runtime.openOptionsPage = async () => { throw new Error("closed"); };
  await open.listeners.click();
  assert.equal(elements["popup-status"].textContent, "Could not open settings.");
  assert.equal(open.disabled, false);
});

test("a stalled settings tab open releases its button without stealing focus or reporting a late error", async () => {
  const { elements, context, timers } = loadPopup();
  const open = elements["open-options"];
  const pending = Promise.withResolvers();
  let calls = 0;
  context.chrome.runtime.openOptionsPage = () => { calls++; return pending.promise; };
  open.focus();
  const first = open.listeners.click();
  assert.ok(open.disabled);
  assert.equal(timers.size, 1);
  await open.listeners.click();
  assert.equal(calls, 1);
  context.document.activeElement = context.document.body;
  [...timers][0]();
  await first;
  assert.equal(timers.size, 0);
  assert.equal(open.disabled, false);
  assert.equal(context.document.activeElement, open);
  assert.equal(elements["popup-status"].textContent, "Could not open settings.");
  context.chrome.runtime.openOptionsPage = async () => {};
  const retry = open.listeners.click();
  elements["timeline-enabled"].focus();
  await retry;
  pending.reject(new Error("late failure"));
  await Promise.resolve();
  assert.equal(context.document.activeElement, elements["timeline-enabled"]);
  assert.equal(elements["popup-status"].textContent, "");
  assert.equal(timers.size, 0);
});

test("popup restores keyboard focus after saving, retrying and removing leftover access", () => {
  const { elements, context } = loadPopup({ permissionGranted: true, attachmentEnabled: false });
  const { document, chrome } = context;
  const timeline = elements["timeline-enabled"], open = elements["open-options"];
  const remove = elements["remove-download-permission"], retry = elements["retry-load"];
  let finish;
  chrome.storage.sync.set = (_entries, callback) => { finish = callback; };
  timeline.focus();
  timeline.listeners.change();
  document.activeElement = document.body;
  finish();
  assert.equal(document.activeElement, timeline);
  timeline.listeners.change();
  open.focus();
  finish();
  assert.equal(document.activeElement, open);
  remove.focus();
  chrome.permissions.remove = (_details, done) => {
    document.activeElement = document.body;
    chrome.permissions.contains = (_request, callback) => callback(false);
    done(true);
  };
  remove.listeners.click();
  assert.equal(document.activeElement, elements["attachment-filename-enabled"]);
  const { sync } = chrome.storage;
  sync.get = (_keys, done) => { document.activeElement = document.body; done(null); };
  retry.focus();
  retry.listeners.click();
  assert.equal(document.activeElement, retry);
  sync.get = (_keys, done) => { document.activeElement = document.body; done({}); };
  retry.listeners.click();
  assert.equal(document.activeElement, timeline);
});

test("popup recovers from stalled reads and ignores late results after a retry", () => {
  for (const stage of ["sync", "local", "permission"]) {
    const { elements, context, timers } = loadPopup({ storageReadFails: true });
    const { storage, permissions } = context.chrome;
    const api = context.KosajiGithubSettings;
    const timeline = api.SYNC_STORAGE_KEYS.timelineLoaderEnabled;
    storage.sync.get = (_keys, done) => done({ [timeline]: false });
    const owner = stage === "permission" ? permissions : storage[stage];
    const name = stage === "permission" ? "contains" : "get";
    const original = owner[name];
    let late;
    owner[name] = (_key, done) => { late = done; };
    const retry = elements["retry-load"];
    retry.listeners.click();
    assert.equal(timers.size, 1);
    [...timers][0]();
    assert.equal(retry.hidden, false, stage);
    assert.equal(elements["timeline-enabled"].disabled, true);
    owner[name] = original;
    storage.sync.get = (_keys, done) => done({ [timeline]: true });
    retry.listeners.click();
    assert.equal(timers.size, 0);
    late(stage === "permission" ? false : {});
    assert.equal(retry.hidden, true);
    assert.equal(elements["timeline-enabled"].checked, true);
    assert.equal(elements["timeline-enabled"].disabled, false);
  }
});

test("popup retries malformed storage and permission responses without saving defaults", () => {
  for (const mode of ["sync", "local", "permission"]) {
    const { elements, context, writes } = loadPopup({ storageReadFails: true });
    const { storage, permissions } = context.chrome;
    storage.sync.get = (_key, done) => done(mode === "sync" ? [] : {});
    storage.local.get = (_key, done) => done(mode === "local" ? null : {});
    permissions.contains = (_details, done) => done(mode === "permission" ? undefined : true);
    elements["retry-load"].listeners.click();
    assert.equal(elements["retry-load"].hidden, false, mode);
    assert.equal(elements["timeline-enabled"].disabled, true);
    assert.equal(elements["popup-status"].textContent, "Could not load settings.");
    elements["timeline-enabled"].listeners.change();
    assert.equal(writes.length, 0);
  }
});

test("popup grants optional download permission before enabling filename preservation", () => {
  const runtime = loadPopup();
  const checkbox = runtime.elements["attachment-filename-enabled"];
  const api = runtime.context.KosajiGithubSettings;

  checkbox.checked = true;
  checkbox.listeners.change();

  assert.equal(runtime.permissionRequests.length, 1);
  assert.equal(runtime.writes.length, 1);
  assert.equal(runtime.writes[0].area, "local");
  assert.equal(
    runtime.writes[0].value[api.ATTACHMENT_FILENAME_STORAGE_KEY],
    true
  );
  assert.equal(checkbox.checked, true);
});

test("popup keeps the feature off when optional permission is denied", () => {
  const runtime = loadPopup({ requestGranted: false });
  const checkbox = runtime.elements["attachment-filename-enabled"];

  checkbox.checked = true;
  checkbox.listeners.change();

  assert.equal(runtime.writes.length, 0);
  assert.equal(checkbox.checked, false);
  assert.equal(runtime.elements["popup-status"].textContent, "Download permission was not granted.");
});

test("popup removes download permission after disabling filename preservation", () => {
  const runtime = loadPopup({ permissionGranted: true });
  const checkbox = runtime.elements["attachment-filename-enabled"];

  checkbox.checked = false;
  checkbox.listeners.change();

  assert.equal(runtime.permissionRemovals.length, 1);
  assert.equal(runtime.writes[0].area, "local");
  assert.equal(
    runtime.writes[0].value[
      runtime.context.KosajiGithubSettings.ATTACHMENT_FILENAME_STORAGE_KEY
    ],
    false
  );
});

test("popup rollback and disable preserve access if another tab now uses the permission", () => {
  for (const enable of [true, false]) {
    const { context, elements, permissionRemovals } = loadPopup({ permissionGranted: !enable, storageWriteFails: enable });
    const checkbox = elements["attachment-filename-enabled"];
    context.chrome.storage.local.get = (key, done) => done({ [key]: true });
    checkbox.checked = enable;
    checkbox.listeners.change();
    assert.equal(permissionRemovals.length, 0);
    assert.equal(checkbox.checked, true);
    assert.equal(checkbox.disabled, false);
    assert.equal(elements["remove-download-permission"].hidden, true);
  }
});

test("popup waits for permission removal before accepting another change", () => {
  const { elements, context, permissionRequests, writes } = loadPopup({ permissionGranted: true });
  const checkbox = elements["attachment-filename-enabled"];
  const remove = context.chrome.permissions.remove;
  let finish;
  context.chrome.permissions.remove = (details, done) => { finish = () => remove(details, done); };
  checkbox.checked = false;
  checkbox.listeners.change();
  assert.equal(checkbox.disabled, true);
  checkbox.checked = true;
  checkbox.listeners.change();
  assert.equal(permissionRequests.length, 0);
  assert.equal(writes.length, 1);
  finish();
  assert.equal(checkbox.checked, false);
  assert.equal(checkbox.disabled, false);
  checkbox.checked = true;
  checkbox.listeners.change();
  assert.equal(checkbox.checked, true);
  assert.equal(permissionRequests.length, 1);
});

test("popup reports a permission left behind after an enable save failure", () => {
  const runtime = loadPopup({
    permissionRemoveSucceeded: false,
    storageWriteFails: true
  });
  const checkbox = runtime.elements["attachment-filename-enabled"];

  checkbox.checked = true;
  checkbox.listeners.change();

  assert.equal(runtime.permissionRemovals.length, 1);
  assert.equal(checkbox.checked, false);
  assert.equal(
    runtime.elements["popup-status"].textContent,
    "The feature is off, but Chrome could not remove the download permission."
  );
});

test("the popup can retry leftover download access removal without re-enabling the feature", () => {
  const runtime = loadPopup({ permissionGranted: true, attachmentEnabled: false, permissionRemoveSucceeded: false });
  const { elements, context, permissionRequests, permissionRemovals, writes } = runtime;
  const button = elements["remove-download-permission"];
  assert.equal(button.hidden, false);
  assert.match(elements["attachment-filename-status"].textContent, /Chrome still allows/);
  button.listeners.click();
  assert.equal(permissionRemovals.length, 1);
  assert.equal(button.hidden, false);
  assert.match(elements["popup-status"].textContent, /could not remove/);
  const { permissions } = context.chrome;
  let finish;
  permissions.remove = (_details, done) => { finish = () => {
    permissions.contains = (_request, callback) => callback(false);
    done(true);
  }; };
  button.listeners.click();
  assert.equal(button.disabled, true);
  finish();
  assert.equal(elements["attachment-filename-enabled"].checked, false);
  assert.equal(button.hidden, true);
  assert.equal(elements["popup-status"].textContent, "");
  assert.equal(permissionRequests.length, 0);
  assert.equal(writes.length, 0);
});

test("popup cleanup rechecks access and the latest local preference before removing permission", () => {
  for (const stage of ["enabled", "revoked", "unreadable"]) {
    const { context, elements, permissionRemovals } = loadPopup({ permissionGranted: true, attachmentEnabled: false });
    context.chrome.storage.local.get = (key, done) => done(stage === "unreadable" ? null : { [key]: stage === "enabled" });
    if (stage === "revoked") context.chrome.permissions.contains = (_details, done) => done(false);
    const button = elements["remove-download-permission"];
    button.listeners.click();
    assert.equal(permissionRemovals.length, 0);
    assert.equal(button.hidden, stage !== "unreadable");
    assert.equal(button.disabled, false);
    assert.equal(elements["attachment-filename-enabled"].checked, stage === "enabled");
    if (stage === "unreadable") assert.match(elements["popup-status"].textContent, /Could not load/);
  }
});

test("cleanup keeps access when another tab enables filenames while Chrome checks permission", () => {
  const { context, elements, permissionRemovals } = loadPopup({ permissionGranted: true, attachmentEnabled: false });
  const { permissions, storage } = context.chrome;
  const contains = permissions.contains;
  let finishCheck;
  permissions.contains = (_details, done) => { finishCheck = () => done(true); };
  const button = elements["remove-download-permission"];
  button.listeners.click();
  assert.equal(button.disabled, true);
  storage.local.get = (key, done) => done({ [key]: true });
  permissions.contains = contains;
  finishCheck();
  assert.equal(permissionRemovals.length, 0);
  assert.equal(elements["attachment-filename-enabled"].checked, true);
  assert.equal(button.hidden, true);
  assert.equal(button.disabled, false);
});

test("a stalled permission cleanup releases the popup and never starts a late removal", () => {
  for (const stage of ["read", "remove", "verify"]) {
    const { context, elements, timers, permissionRemovals } = loadPopup({
      permissionGranted: true, attachmentEnabled: false
    });
    const { permissions, storage } = context.chrome;
    const button = elements["remove-download-permission"];
    let resume;
    if (stage === "read") storage.local.get = (_key, done) => { resume = () => done({}); };
    if (stage === "remove") permissions.remove = (_key, done) => { resume = () => done(true); };
    if (stage === "verify") {
      let checks = 0;
      permissions.contains = (_key, done) => {
        if (++checks === 1) done(true);
        else resume = () => done(false);
      };
    }
    button.listeners.click();
    assert.equal(button.disabled, true);
    assert.equal(timers.size, 1);
    [...timers][0]();
    assert.equal(button.disabled, false);
    assert.equal(timers.size, 0);
    assert.match(elements["popup-status"].textContent, /Could not load|could not remove/);
    resume();
    assert.equal(button.hidden, false);
    if (stage === "read") assert.equal(permissionRemovals.length, 0);
  }
});

test("popup updates only the changed synchronized setting", () => {
  const runtime = loadPopup();
  const api = runtime.context.KosajiGithubSettings;
  const checkbox = runtime.elements["timeline-enabled"];

  checkbox.checked = true;
  checkbox.listeners.change();

  assert.equal(runtime.writes.length, 1);
  assert.equal(runtime.writes[0].area, "sync");
  assert.deepEqual(Object.keys(runtime.writes[0].value), [
    api.SYNC_STORAGE_KEYS.timelineLoaderEnabled
  ]);
  assert.equal(
    runtime.writes[0].value[api.SYNC_STORAGE_KEYS.timelineLoaderEnabled],
    true
  );
});

test("a lost popup save reply reloads switches without replaying writes or trusting a late result", () => {
  for (const committed of [true, false]) {
    const { elements, context, timers, events } = loadPopup();
    const { sync } = context.chrome.storage;
    const key = context.KosajiGithubSettings.SYNC_STORAGE_KEYS.timelineLoaderEnabled;
    const checkbox = elements["timeline-enabled"];
    const callbacks = [];
    sync.set = (_entries, done) => callbacks.push(done);
    sync.get = (_keys, done) => done({ [key]: committed });
    checkbox.checked = true;
    checkbox.listeners.change();
    events.changed({ [key]: { newValue: committed } }, "sync");
    assert.equal(checkbox.disabled, true);
    assert.equal(timers.size, 1);
    [...timers][0]();
    assert.equal(callbacks.length, 1);
    assert.equal(checkbox.disabled, false);
    assert.equal(checkbox.checked, committed);
    assert.equal(timers.size, 0);
    assert.equal(elements["popup-status"].textContent.includes("confirm"), !committed);
    checkbox.checked = !committed;
    checkbox.listeners.change();
    callbacks[0]();
    assert.equal(checkbox.disabled, true);
    callbacks[1]();
    assert.equal(checkbox.checked, !committed);
    assert.equal(checkbox.disabled, false);
    assert.equal(elements["popup-status"].textContent, "");
  }
});

test("uncertain popup attachment changes never revoke access based on a stale callback", () => {
  for (const enable of [true, false]) {
    const { elements, context, timers, permissionRemovals } = loadPopup({ permissionGranted: !enable });
    const { local } = context.chrome.storage;
    const checkbox = elements["attachment-filename-enabled"];
    let late;
    local.set = (_value, callback) => { late = callback; };
    checkbox.checked = enable;
    checkbox.listeners.change();
    local.get = (_key, callback) => callback(null);
    [...timers][0]();
    assert.equal(checkbox.disabled, true);
    assert.equal(elements["retry-load"].hidden, false);
    local.get = (key, callback) => callback({ [key]: true });
    elements["retry-load"].listeners.click();
    context.chrome.runtime.lastError = enable ? { message: "late error" } : null;
    late();
    assert.equal(checkbox.checked, true);
    assert.equal(checkbox.disabled, false);
    assert.equal(permissionRemovals.length, 0);
    assert.equal(timers.size, 0);
  }
});

test("popup save callbacks settle once even if storage throws", () => {
  for (const saved of [false, true]) {
    const { elements, context, timers } = loadPopup();
    context.chrome.storage.sync.set = (_values, done) => {
      if (saved) done();
      throw new Error("unavailable");
    };
    const checkbox = elements["timeline-enabled"];
    checkbox.checked = true;
    checkbox.listeners.change();
    assert.equal(checkbox.checked, saved);
    assert.equal(checkbox.disabled, false);
    assert.equal(timers.size, 0);
    assert.equal(elements["popup-status"].textContent, saved ? "" : "Could not save settings.");
  }
});

test("popup follows external timeline, local and permission changes without writing", () => {
  const { elements, context, events, writes } = loadPopup();
  const { storage, permissions } = context.chrome;
  const api = context.KosajiGithubSettings;
  const timeline = api.SYNC_STORAGE_KEYS.timelineLoaderEnabled;
  let reads = 0;
  storage.sync.get = (_keys, done) => { reads++; done({ [timeline]: true }); };
  events.changed({ unrelated: {} }, "sync");
  events.changed({ [timeline]: {} }, "session");
  events.granted({ permissions: ["nativeMessaging"] });
  assert.equal(reads, 0);
  events.changed({ [timeline]: { newValue: true } }, "sync");
  assert.equal(elements["timeline-enabled"].checked, true);
  const checkbox = elements["attachment-filename-enabled"];
  storage.local.get = (key, done) => done({ [key]: true });
  events.changed({ [api.ATTACHMENT_FILENAME_STORAGE_KEY]: { newValue: true } }, "local");
  assert.equal(checkbox.checked, false);
  permissions.contains = (_details, done) => done(true);
  events.granted({ permissions: ["downloads"] });
  assert.equal(checkbox.checked, true);
  permissions.contains = (_details, done) => done(false);
  events.revoked({ permissions: ["downloads"] });
  assert.equal(checkbox.checked, false);
  assert.equal(writes.length, 0);
});

test("popup ignores a superseded refresh and reconciles changes after an in-flight save", () => {
  const { elements, context, events } = loadPopup();
  const { sync } = context.chrome.storage;
  const keys = context.KosajiGithubSettings.SYNC_STORAGE_KEYS;
  const change = { [keys.autoScrollToLatestEnabled]: { newValue: true } };
  const reads = [];
  sync.get = (_keys, done) => reads.push(done);
  events.changed(change, "sync");
  events.changed(change, "sync");
  reads[1]({ [keys.autoScrollToLatestEnabled]: true });
  reads[0]({});
  assert.equal(elements["auto-scroll-enabled"].checked, true);
  let finish;
  sync.set = (_values, done) => { finish = done; };
  const toggle = elements["timeline-enabled"];
  toggle.checked = true;
  toggle.listeners.change();
  events.changed(change, "sync");
  events.changed(change, "sync");
  assert.equal(toggle.disabled, true);
  assert.equal(reads.length, 2);
  finish();
  assert.equal(reads.length, 3);
  reads[2]({ [keys.timelineLoaderEnabled]: true, [keys.autoScrollToLatestEnabled]: false });
  assert.equal(toggle.disabled, false);
  assert.equal(toggle.checked, true);
  assert.equal(elements["auto-scroll-enabled"].checked, false);
});
