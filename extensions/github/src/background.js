"use strict";

importScripts("settings.js", "attachment-core.js", "comment-ai/shared.js", "comment-ai/background.js");

(function initKosajiGithubBackground() {
  const SUGGESTION_TTL_MS = 60000;
  const DOWNLOAD_CHECK_MS = 5000;
  const PENDING_SUGGESTIONS_STORAGE_KEY = "kosajiGithubPendingFilenameSuggestions";
  const attachmentApi = globalThis.KosajiGithubAttachments;
  const settingsApi = globalThis.KosajiGithubSettings;
  const downloadPermission = Object.freeze({ permissions: ["downloads"] });
  const mutationQueue = [];
  let filenameListenerInstalled = false;
  let mutationInProgress = false;
  let clearSuggestionsPending = false;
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
        // Failed reads must block downloads without overwriting a saved opt-in.
        callback(!runtimeError && typeof granted === "boolean" ? granted : null);
      });
    } catch (_error) {
      callback(null);
    }
  }

  function readFilenamePreservationSetting(callback) {
    try {
      chrome.storage.local.get(settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY, (result) => {
        const runtimeError = chrome.runtime.lastError;
        if (runtimeError || !settingsApi.isStorageResult(result)) return callback(null);
        const value = result[settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY];
        callback(value === undefined || typeof value === "boolean" ? value === true : null);
      });
    } catch (_error) {
      callback(null);
    }
  }

  function hasEnabledDownloadFeature(callback) {
    hasDownloadPermission((granted) => {
      if (!granted) {
        // Preserve null for an unavailable check and false for a known opt-out.
        callback(granted, granted);
        return;
      }
      readFilenamePreservationSetting(enabled => callback(enabled, granted));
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

  function isLiveSuggestion(suggestion, now = Date.now()) {
    return Number.isSafeInteger(suggestion?.expiresAt) &&
      suggestion.expiresAt > now && suggestion.expiresAt <= now + SUGGESTION_TTL_MS;
  }

  function normalizeStoredSuggestions(value, now = Date.now()) {
    const normalized = {};
    if (!value || typeof value !== "object") return normalized;
    for (const [url, suggestions] of Object.entries(value)) {
      // The menu writes exactly one hint per URL. Keep the session format
      // across worker restarts without guessing between competing labels.
      if (!Array.isArray(suggestions) || suggestions.length !== 1) continue;
      const [suggestion] = suggestions;
      if (!isLiveSuggestion(suggestion, now) || suggestion.kind !== "context" ||
          typeof suggestion.id !== "string" || !suggestion.id) continue;
      const safe = attachmentApi.normalizeSuggestionMessage({
        filename: suggestion.filename,
        originalFilename: suggestion.originalFilename,
        type: attachmentApi.ATTACHMENT_SUGGESTION_MESSAGE_TYPE,
        url
      });
      if (!safe || safe.url !== url) continue;
      normalized[url] = [{
        expiresAt: suggestion.expiresAt,
        filename: safe.filename,
        originalFilename: safe.originalFilename,
        id: suggestion.id,
        kind: suggestion.kind
      }];
    }
    return normalized;
  }

  function readPendingSuggestions(callback) {
    try {
      chrome.storage.session.get(PENDING_SUGGESTIONS_STORAGE_KEY, (result) => {
        const runtimeError = chrome.runtime.lastError;
        if (runtimeError || !settingsApi.isStorageResult(result)) {
          callback(false, {});
          return;
        }
        // If clearing the session failed, the next queued write must start
        // from an empty list even if access has since been granted again.
        callback(true, clearSuggestionsPending ? {} : normalizeStoredSuggestions(result[PENDING_SUGGESTIONS_STORAGE_KEY]));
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

  function discardHint(url) {
    return { mutate(suggestions) { delete suggestions[url]; }, callback() {} };
  }

  function drainMutationQueue() {
    if (mutationInProgress || !mutationQueue.length) return;
    mutationInProgress = true;
    const request = mutationQueue.shift();
    let done = false;
    const overdue = () => request.deadline !== undefined && Date.now() >= request.deadline;
    const current = () => !done && (request.revision === undefined || request.revision === permissionRevision);
    request.finish = finish;
    const timer = request.timer ?? setTimeout(() => finish(false), DOWNLOAD_CHECK_MS);
    function finish(success, result = null, permissionRequired = false) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (success) clearSuggestionsPending = false;
      if (!success && !permissionRequired && request.url) {
        // Chrome can still download with the default name after a failed
        // permission or storage read. Retire the previous label either way.
        mutationQueue.unshift(discardHint(request.url));
      }
      mutationInProgress = false;
      try { request.callback(success, success ? result : null, permissionRequired); }
      finally { drainMutationQueue(); }
    }

    function read() {
      readPendingSuggestions((readSucceeded, suggestions) => {
        if (!readSucceeded || !current() || overdue()) return finish(false);
        let result;
        try { result = request.mutate(suggestions); }
        catch (_error) { return finish(false); }
        writePendingSuggestions(suggestions, succeeded => finish(succeeded && !overdue(), result));
      });
    }

    // Preserve gesture order even if Chrome resolves permission checks out of
    // order. Cleanup must still run when the feature has been turned off.
    if (request.revision === undefined) return read();
    if (overdue()) return finish(false);
    hasEnabledDownloadFeature(enabled => {
      if (enabled === null || overdue()) return finish(false);
      if (!enabled || !current()) return finish(false, null, true);
      read();
    });
  }

  function mutatePendingSuggestions(mutate, callback = () => {}, revision, url) {
    const request = { callback, mutate, revision, url };
    if (url) {
      // Chrome waits from the filename event, including time spent queued.
      request.deadline = Date.now() + DOWNLOAD_CHECK_MS;
      request.timer = setTimeout(() => {
        if (request.finish) return request.finish(false);
        const index = mutationQueue.indexOf(request);
        mutationQueue[index] = discardHint(url);
        callback(false, null);
      }, DOWNLOAD_CHECK_MS);
    }
    mutationQueue.push(request);
    drainMutationQueue();
  }

  function clearPendingSuggestions() {
    mutatePendingSuggestions((suggestions) => {
      for (const url of Object.keys(suggestions)) {
        delete suggestions[url];
      }
      return null;
    }, success => { clearSuggestionsPending = !success; });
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
    if (!attachmentUrl || attachmentUrl.href !== downloadItem.url) {
      suggest();
      return false;
    }

    const determiningRevision = permissionRevision;
    mutatePendingSuggestions((suggestions) => {
      const suggestion = suggestions[attachmentUrl.href]?.[0];
      delete suggestions[attachmentUrl.href];
      return suggestion;
    }, (succeeded, suggestion) => {
      if (!succeeded || !isLiveSuggestion(suggestion) || determiningRevision !== permissionRevision) {
        suggest();
        return;
      }
      suggest({ conflictAction: "uniquify", filename: suggestion.filename });
    }, determiningRevision, attachmentUrl.href);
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
      if (!isLiveSuggestion(contextSuggestion) || !ensureFilenameListener()) return false;
      suggestions[request.url] = [contextSuggestion];
      return true;
    }, (succeeded, stored, permissionRequired) => {
      if (permissionRequired) {
        sendResponse({ ok: false, permissionRequired: true });
        return;
      }
      if (stored && (requestRevision !== permissionRevision || !isLiveSuggestion(contextSuggestion))) {
        removeSuggestion(request.url, contextSuggestion.id, () => {
          sendResponse({ ok: false });
        });
        return;
      }
      sendResponse({ ok: succeeded && stored });
    }, requestRevision, request.url);
  }

  function removeSuggestion(url, suggestionId, callback = () => {}) {
    mutatePendingSuggestions((suggestions) => {
      if (suggestions[url]?.[0].id === suggestionId) delete suggestions[url];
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
        if (runtimeError) sendResponse({ ok: false });
        else if (Number.isSafeInteger(downloadId) && downloadId >= 0) sendResponse({ ok: true });
        else sendResponse({ ok: false, unconfirmed: true });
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

    const openReplies = message?.type === "kosaji-open-quick-reply-settings";
    if (openReplies || (message?.type === "kosaji-open-comment-ai-settings" && isCommentAiPage(new URL(sender.url).pathname))) {
      try {
        const path = openReplies ? "src/options.html#quick-replies" : "src/options.html#comment-ai";
        chrome.tabs.create({ url: chrome.runtime.getURL(path) }, tab => {
          sendResponse({ ok: !chrome.runtime.lastError && Boolean(tab) });
        });
        return true;
      } catch (_error) {
        sendResponse({ ok: false });
        return false;
      }
    }

    if (message?.type === attachmentApi.ATTACHMENT_CLEAR_MESSAGE_TYPE) {
      const url = attachmentApi.parseAttachmentUrl(message.url);
      if (!url || url.href !== message.url) {
        sendResponse({ ok: false });
        return false;
      }
      mutatePendingSuggestions(suggestions => {
        delete suggestions[url.href];
      }, ok => sendResponse({ ok }), permissionRevision, url.href);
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
    // Only the checks can safely time out. Once Chrome has accepted a download
    // request, falling back to navigation could download the file twice.
    const now = Date.now();
    const { downloadDeadlineMs = now + DOWNLOAD_CHECK_MS } = message;
    if (!Number.isSafeInteger(downloadDeadlineMs) || downloadDeadlineMs <= now) {
      sendResponse({ ok: false });
      return false;
    }
    const deadline = Math.min(downloadDeadlineMs, now + DOWNLOAD_CHECK_MS);
    let checking = true;
    const timer = setTimeout(() => {
      checking = false;
      sendResponse({ ok: false });
    }, deadline - now);
    hasEnabledDownloadFeature((enabled) => {
      if (!checking) return;
      checking = false;
      clearTimeout(timer);
      // On wake, storage callbacks may run before expired timers.
      if (Date.now() >= deadline) {
        sendResponse({ ok: false });
        return;
      }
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
            clearPendingSuggestions();
            removeFilenameListener();
            if (granted === false) setFilenamePreservationEnabled(false);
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
  hasEnabledDownloadFeature((enabled, granted) => {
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
    if (granted === false) setFilenamePreservationEnabled(false);
  });
})();
