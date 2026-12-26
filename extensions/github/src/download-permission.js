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

  function callPermissionMethod(methodName, callback, resultIsSuccess) {
    try {
      chrome.permissions[methodName](DOWNLOAD_PERMISSION, (result) => {
        const runtimeError = chrome.runtime.lastError;
        callback(!runtimeError && resultIsSuccess(result));
      });
    } catch (_error) {
      callback(false);
    }
  }

  function contains(callback) {
    callPermissionMethod("contains", callback, (result) => result === true);
  }

  function request(callback) {
    callPermissionMethod("request", callback, (result) => result === true);
  }

  function remove(callback) {
    try {
      chrome.permissions.remove(DOWNLOAD_PERMISSION, () => {
        const removeError = chrome.runtime.lastError;
        if (removeError) {
          callback(false);
          return;
        }
        try {
          chrome.permissions.contains(DOWNLOAD_PERMISSION, (stillGranted) => {
            const containsError = chrome.runtime.lastError;
            callback(!containsError && stillGranted === false);
          });
        } catch (_error) {
          callback(false);
        }
      });
    } catch (_error) {
      callback(false);
    }
  }

  const api = Object.freeze({
    DOWNLOAD_PERMISSION,
    contains,
    remove,
    request
  });

  try {
    globalThis.KosajiGithubDownloadPermission = api;
  } catch (_error) {
    return;
  }
})();
