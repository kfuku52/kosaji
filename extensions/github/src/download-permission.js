(function initKosajiGithubDownloadPermission() {
  "use strict";

  if (readGlobalProperty("KosajiGithubDownloadPermission")) {
    return;
  }

  const DOWNLOAD_PERMISSION = Object.freeze({
    permissions: Object.freeze(["downloads"])
  });

  function readGlobalProperty(propertyName) {
    try {
      return globalThis[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function callChrome(start, callback) {
    let settled = false;
    function finish(value) {
      const error = chrome.runtime.lastError;
      if (settled) return;
      settled = true;
      callback(error ? null : value);
    }
    try {
      start(finish);
    } catch (_error) {
      if (settled) return;
      settled = true;
      callback(null);
    }
  }

  function readPermission(callback) {
    callChrome(done => chrome.permissions.contains(DOWNLOAD_PERMISSION, done), callback);
  }

  function contains(callback) {
    readPermission(result => callback(result === true));
  }

  function readState(key, callback) {
    callChrome(done => chrome.storage.local.get(key, done), local => {
      if (!local || typeof local !== "object" || Array.isArray(local) ||
          (local[key] !== undefined && typeof local[key] !== "boolean")) {
        callback(null);
        return;
      }
      readPermission(granted => callback(typeof granted === "boolean" ? { local, granted } : null));
    });
  }

  function request(callback) {
    callChrome(done => chrome.permissions.request(DOWNLOAD_PERMISSION, done),
      result => callback(result === true));
  }

  function remove(callback) {
    callChrome(done => chrome.permissions.remove(DOWNLOAD_PERMISSION, done), result => {
      if (result === null) {
        callback(false);
        return;
      }
      readPermission(granted => callback(granted === false));
    });
  }

  function removeUnused(key, callback) {
    // Another settings page may have re-enabled the feature since the button appeared.
    readState(key, state => {
      if (!state) return callback("unavailable");
      if (!state.granted) return callback("removed");
      if (state.local[key] === true) return callback("enabled");
      remove(removed => callback(removed ? "removed" : "failed"));
    });
  }

  const api = Object.freeze({
    DOWNLOAD_PERMISSION,
    contains,
    readState,
    remove,
    removeUnused,
    request
  });

  try {
    globalThis.KosajiGithubDownloadPermission = api;
  } catch (_error) {
    return;
  }
})();
