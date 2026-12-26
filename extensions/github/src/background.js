"use strict";

importScripts("settings.js", "attachment-core.js", "comment-ai/shared.js", "comment-ai/background.js");

(function initKosajiGithubBackground() {
  const SUGGESTION_TTL_MS = 60000;
  const PENDING_SUGGESTIONS_STORAGE_KEY = "kosajiGithubPendingFilenameSuggestions";
  const attachmentApi = globalThis.KosajiGithubAttachments;
  const settingsApi = globalThis.KosajiGithubSettings;
  const downloadPermission = Object.freeze({ permissions: ["downloads"] });
  const mutationQueue = [];
  let filenameListenerInstalled = false;
  let mutationInProgress = false;
  let permissionRevision = 0;
  let suggestionCounter = 0;

  if (
    !attachmentApi ||
    !settingsApi ||
    !settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY ||
    typeof attachmentApi.normalizeDownloadMessage !== "function" ||
    typeof attachmentApi.normalizeSuggestionMessage !== "function"
  ) {
    return;
  }

  function isTrustedSender(sender) {
    return sender?.id === chrome.runtime.id && sender.frameId === 0 &&
      Number.isInteger(sender.tab?.id) && sender.tab.id >= 0 &&
      attachmentApi.isGithubPageUrl(sender.url);
  }

  function isCommentAiPage(pathname) {
    const api = globalThis.KosajiGithubCommentAiProtocol;
    return api.issuePath(pathname) || api.issueCreationPath(pathname);
  }

  function hasDownloadPermission(callback) {
    try {
      chrome.permissions.contains(downloadPermission, (granted) => {
        const runtimeError = chrome.runtime.lastError;
        callback(!runtimeError && granted === true);
      });
    } catch (_error) {
      callback(false);
    }
  }

  function readFilenamePreservationSetting(callback) {
    try {
      chrome.storage.local.get(settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY, (result) => {
        const runtimeError = chrome.runtime.lastError;
        callback(Boolean(
          !runtimeError &&
          result &&
          result[settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY] === true
        ));
      });
    } catch (_error) {
      callback(false);
    }
  }

  function hasEnabledDownloadFeature(callback) {
    hasDownloadPermission((granted) => {
      if (!granted) {
        callback(false);
        return;
      }
      readFilenamePreservationSetting(callback);
    });
  }

  function setFilenamePreservationEnabled(enabled) {
    try {
      chrome.storage.local.set({
        [settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY]: enabled === true
      }, () => {
        const runtimeError = chrome.runtime.lastError;
        void runtimeError;
      });
    } catch (_error) {
      // Per-message checks still keep the download feature fail-closed.
    }
  }

  function normalizeStoredSuggestions(value, now = Date.now()) {
    const normalized = {};
    if (!value || typeof value !== "object") {
      return normalized;
    }

    for (const [url, suggestions] of Object.entries(value)) {
      const attachmentUrl = attachmentApi.parseAttachmentUrl(url);
      if (!attachmentUrl || !Array.isArray(suggestions)) {
        continue;
      }
      const active = [];
      for (const suggestion of suggestions) {
        if (
          !suggestion ||
          typeof suggestion.id !== "string" ||
          !Number.isFinite(suggestion.expiresAt) ||
          suggestion.expiresAt <= now ||
          suggestion.kind !== "context"
        ) {
          continue;
        }
        const safe = attachmentApi.normalizeSuggestionMessage({
          filename: suggestion.filename,
          originalFilename: suggestion.originalFilename,
          type: attachmentApi.ATTACHMENT_SUGGESTION_MESSAGE_TYPE,
          url: attachmentUrl.href
        });
        if (!safe) {
          continue;
        }
        active.push({
          expiresAt: suggestion.expiresAt,
          filename: safe.filename,
          originalFilename: safe.originalFilename,
          id: suggestion.id,
          kind: suggestion.kind
        });
      }
      if (active.length) {
        normalized[attachmentUrl.href] = active;
      }
    }
    return normalized;
  }

  function readPendingSuggestions(callback) {
    try {
      chrome.storage.session.get(PENDING_SUGGESTIONS_STORAGE_KEY, (result) => {
        const runtimeError = chrome.runtime.lastError;
        if (runtimeError) {
          callback(false, {});
          return;
        }
        callback(true, normalizeStoredSuggestions(
          result && result[PENDING_SUGGESTIONS_STORAGE_KEY]
        ));
      });
    } catch (_error) {
      callback(false, {});
    }
  }

  function writePendingSuggestions(suggestions, callback) {
    try {
      chrome.storage.session.set({
        [PENDING_SUGGESTIONS_STORAGE_KEY]: suggestions
      }, () => {
        const runtimeError = chrome.runtime.lastError;
        callback(!runtimeError);
      });
    } catch (_error) {
      callback(false);
    }
  }

  function drainMutationQueue() {
    if (mutationInProgress || !mutationQueue.length) return;
    mutationInProgress = true;
    const request = mutationQueue.shift();
    const current = () => request.revision === undefined || request.revision === permissionRevision;
    function finish(success, result = null, permissionRequired = false) {
      mutationInProgress = false;
      try { request.callback(success, success ? result : null, permissionRequired); }
      finally { drainMutationQueue(); }
    }

    function read() {
      readPendingSuggestions((readSucceeded, suggestions) => {
        if (!readSucceeded || !current()) return finish(false);
        let result;
        try { result = request.mutate(suggestions); }
        catch (_error) { return finish(false); }
        writePendingSuggestions(suggestions, succeeded => finish(succeeded, result));
      });
    }

    // Preserve gesture order even if Chrome resolves permission checks out of
    // order. Cleanup must still run when the feature has been turned off.
    if (request.revision === undefined) return read();
    hasEnabledDownloadFeature(enabled => {
      if (!enabled || !current()) return finish(false, null, true);
      read();
    });
  }

  function mutatePendingSuggestions(mutate, callback = () => {}, revision) {
    mutationQueue.push({ callback, mutate, revision });
    drainMutationQueue();
  }

  function clearPendingSuggestions() {
    mutatePendingSuggestions((suggestions) => {
      for (const url of Object.keys(suggestions)) {
        delete suggestions[url];
      }
      return null;
    });
  }

  function prunePendingSuggestions() {
    mutatePendingSuggestions(() => null);
  }

  function handleDeterminingFilename(downloadItem, suggest) {
    // download({ filename }) already binds the name to this exact download.
    // Extension-initiated downloads must never consume a URL-only menu hint.
    if (downloadItem && downloadItem.byExtensionId) {
      suggest();
      return false;
    }
    const attachmentUrl = attachmentApi.parseAttachmentUrl(downloadItem && downloadItem.url);
    if (!attachmentUrl) {
      suggest();
      return false;
    }

    const determiningRevision = permissionRevision;
    mutatePendingSuggestions((suggestions) => {
      const pending = suggestions[attachmentUrl.href] || [];
      const suggestion = pending.shift() || null;
      if (pending.length) {
        suggestions[attachmentUrl.href] = pending;
      } else {
        delete suggestions[attachmentUrl.href];
      }
      return suggestion;
    }, (succeeded, suggestion) => {
      if (!succeeded || !suggestion || determiningRevision !== permissionRevision) {
        suggest();
        return;
      }
      suggest({ conflictAction: "uniquify", filename: suggestion.filename });
    }, determiningRevision);
    return true;
  }

  function ensureFilenameListener() {
    if (filenameListenerInstalled) {
      return true;
    }
    try {
      if (!chrome.downloads || !chrome.downloads.onDeterminingFilename) {
        return false;
      }
      chrome.downloads.onDeterminingFilename.addListener(handleDeterminingFilename);
      filenameListenerInstalled = true;
      return true;
    } catch (_error) {
      return false;
    }
  }

  function removeFilenameListener() {
    if (!filenameListenerInstalled) {
      return;
    }
    try {
      const event = chrome.downloads && chrome.downloads.onDeterminingFilename;
      if (event && typeof event.removeListener === "function") {
        event.removeListener(handleDeterminingFilename);
      }
    } catch (_error) {
      // A removed permission also prevents further filename events.
    }
    filenameListenerInstalled = false;
  }

  function nextSuggestion(request, kind) {
    suggestionCounter += 1;
    return {
      expiresAt: Date.now() + SUGGESTION_TTL_MS,
      filename: request.filename,
      originalFilename: request.originalFilename,
      id: `${Date.now()}-${suggestionCounter}`,
      kind
    };
  }

  function rememberSuggestion(request, sendResponse, requestRevision) {
    const contextSuggestion = nextSuggestion(request, "context");
    mutatePendingSuggestions((suggestions) => {
      if (!ensureFilenameListener()) return false;
      suggestions[request.url] = [contextSuggestion];
      return true;
    }, (succeeded, stored, permissionRequired) => {
      if (permissionRequired) {
        sendResponse({ ok: false, permissionRequired: true });
        return;
      }
      if (stored && requestRevision !== permissionRevision) {
        removeSuggestion(request.url, contextSuggestion.id, () => {
          sendResponse({ ok: false });
        });
        return;
      }
      sendResponse({ ok: succeeded && stored });
    }, requestRevision);
  }

  function removeSuggestion(url, suggestionId, callback = () => {}) {
    mutatePendingSuggestions((suggestions) => {
      const remaining = (suggestions[url] || [])
        .filter((suggestion) => suggestion.id !== suggestionId);
      if (remaining.length) {
        suggestions[url] = remaining;
      } else {
        delete suggestions[url];
      }
      return null;
    }, () => callback());
  }

  function startDownload(request, sendResponse) {
    // The caller has just checked permission and settings. Direct downloads
    // carry their filename in this request and do not depend on a URL hint.
    try {
      chrome.downloads.download({
        conflictAction: "uniquify",
        filename: request.filename,
        url: request.url
      }, (downloadId) => {
        const runtimeError = chrome.runtime.lastError;
        sendResponse({ ok: !runtimeError && Number.isInteger(downloadId) });
      });
    } catch (_error) {
      sendResponse({ ok: false });
    }
  }

  // Register synchronously so Chrome can wake the MV3 worker for filename events.
  ensureFilenameListener();

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isTrustedSender(sender)) {
      sendResponse({ ok: false });
      return false;
    }

    if (message?.type === "kosaji-open-quick-reply-settings") {
      chrome.tabs.create({ url: chrome.runtime.getURL("src/options.html#quick-replies") }, (tab) => {
        sendResponse({ ok: !chrome.runtime.lastError && Boolean(tab) });
      });
      return true;
    }

    if (message?.type === "kosaji-open-comment-ai-settings" && isCommentAiPage(new URL(sender.url).pathname)) {
      chrome.tabs.create({ url: chrome.runtime.getURL("src/options.html#comment-ai") }, tab => {
        sendResponse({ ok: !chrome.runtime.lastError && Boolean(tab) });
      });
      return true;
    }

    const downloadRequest = attachmentApi.normalizeDownloadMessage(message);
    const suggestionRequest = downloadRequest
      ? null
      : attachmentApi.normalizeSuggestionMessage(message);
    if (!downloadRequest && !suggestionRequest) {
      sendResponse({ ok: false });
      return false;
    }

    const requestRevision = permissionRevision;
    if (suggestionRequest) {
      rememberSuggestion(suggestionRequest, sendResponse, requestRevision);
      return true;
    }
    hasEnabledDownloadFeature((enabled) => {
      if (!enabled || requestRevision !== permissionRevision) {
        sendResponse({ ok: false, permissionRequired: true });
        return;
      }
      startDownload(downloadRequest, sendResponse);
    });
    return true;
  });

  try {
    chrome.permissions.onAdded.addListener((permissions) => {
      if (permissions && Array.isArray(permissions.permissions) && permissions.permissions.includes("downloads")) {
        permissionRevision += 1;
        ensureFilenameListener();
        setFilenamePreservationEnabled(true);
      }
    });
    chrome.permissions.onRemoved.addListener((permissions) => {
      if (permissions && Array.isArray(permissions.permissions) && permissions.permissions.includes("downloads")) {
        permissionRevision += 1;
        clearPendingSuggestions();
        removeFilenameListener();
        setFilenamePreservationEnabled(false);
      }
    });
    chrome.storage.onChanged.addListener((changes, areaName) => {
      const change = areaName === "local" && changes &&
        changes[settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY];
      if (!change) {
        return;
      }
      permissionRevision += 1;
      if (change.newValue === true) {
        const enablingRevision = permissionRevision;
        hasDownloadPermission((granted) => {
          if (enablingRevision !== permissionRevision) return;
          if (granted) {
            ensureFilenameListener();
            prunePendingSuggestions();
          } else {
            setFilenamePreservationEnabled(false);
          }
        });
        return;
      }
      clearPendingSuggestions();
      removeFilenameListener();
    });
  } catch (_error) {
    // Per-message checks still prevent unauthorized downloads.
  }

  const startupRevision = ++permissionRevision;
  hasEnabledDownloadFeature((enabled) => {
    if (startupRevision !== permissionRevision) {
      return;
    }
    if (enabled) {
      ensureFilenameListener();
      prunePendingSuggestions();
      return;
    }
    clearPendingSuggestions();
    removeFilenameListener();
    hasDownloadPermission((granted) => {
      if (!granted && startupRevision === permissionRevision) {
        setFilenamePreservationEnabled(false);
      }
    });
  });
})();
