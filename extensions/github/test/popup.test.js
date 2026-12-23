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
  storageWriteFails = false
} = {}) {
  const writes = [];
  const permissionRequests = [];
  const permissionRemovals = [];
  let permissionState = permissionGranted;
  const elements = Object.fromEntries([
    "timeline-enabled",
    "timeline-status",
    "auto-scroll-enabled",
    "auto-scroll-status",
    "attachment-filename-enabled",
    "attachment-filename-status",
    "popup-status",
    "open-options",
  ].map((id) => [id, element()]));
  const context = {
    chrome: {
      permissions: {
        contains(_details, callback) {
          callback(permissionState);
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
        local: {
          get(key, callback) {
            callback({ [key]: attachmentEnabled });
          },
          set(value, callback) {
            writes.push({ area: "local", value });
            context.chrome.runtime.lastError = storageWriteFails
              ? { message: "write failed" }
              : null;
            callback();
            context.chrome.runtime.lastError = null;
          }
        },
        sync: {
          get(key, callback) {
            callback({});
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
  runSource("src/settings.js", context);
  runSource("src/download-permission.js", context);
  runSource("src/popup.js", context);
  return { context, elements, permissionRemovals, permissionRequests, writes };
}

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
