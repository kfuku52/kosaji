(function initKosajiGithubAttachmentContent() {
  "use strict";

  const INSTALL_KEY = "__KosajiGithubAttachmentContentInstalled";
  const attachmentApi = readGlobalProperty("KosajiGithubAttachments");
  const settingsApi = readGlobalProperty("KosajiGithubSettings");

  if (
    readGlobalProperty(INSTALL_KEY) ||
    !attachmentApi ||
    !settingsApi ||
    typeof attachmentApi.downloadRequestForLink !== "function" ||
    typeof attachmentApi.contextMenuRequestForLink !== "function" ||
    !settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY
  ) {
    return;
  }

  let filenamePreservationEnabled = false;
  let settingChanged = false;
  let settingsTimer;
  let downloadNotice;

  try {
    globalThis[INSTALL_KEY] = true;
  } catch (_error) {
    return;
  }

  function readGlobalProperty(propertyName) {
    try {
      return globalThis[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function clickedLink(event) {
    let target = null;
    try {
      target = event.composedPath()[0];
    } catch (_error) {
      target = event.target;
    }

    if (target && target.nodeType === 3) {
      target = target.parentElement;
    }
    if (!target || typeof target.closest !== "function") {
      return null;
    }

    try {
      return target.closest("a[href]");
    } catch (_error) {
      return null;
    }
  }

  function isDownloadActivation(event, expectedButton) {
    return Boolean(
      event &&
      event.isTrusted &&
      event.button === expectedButton &&
      !event.defaultPrevented
    );
  }

  function linkOpensInNewContext(event, link) {
    if (
      event &&
      (event.button === 1 || event.ctrlKey || event.metaKey || event.shiftKey)
    ) {
      return true;
    }

    try {
      return String(link && link.target || "").toLowerCase() === "_blank";
    } catch (_error) {
      return false;
    }
  }

  function reserveNewContext(openInNewContext) {
    if (!openInNewContext) {
      return null;
    }
    try {
      const openedContext = globalThis.open("", "_blank");
      if (openedContext) {
        openedContext.opener = null;
        return { tab: openedContext, blank: openedContext.document };
      }
      return null;
    } catch (_error) {
      return null;
    }
  }

  function showUnconfirmedDownload() {
    downloadNotice?.remove();
    const notice = document.createElement("div");
    downloadNotice = notice;
    notice.className = "kosaji-download-notice";
    notice.setAttribute("role", "alert");
    let message;
    try {
      message = chrome.i18n?.getMessage("attachment_download_unconfirmed");
    } catch (_error) {
      // The extension may have been reloaded during the download.
    }
    notice.textContent = message || "Kosaji could not confirm the download. Check Chrome’s downloads before trying again.";
    document.body.append(notice);
    setTimeout(() => {
      notice.remove();
      if (downloadNotice === notice) downloadNotice = null;
    }, 12_000);
  }

  function finishDownload(fallback, url, reservedContext, sourceUrl) {
    if (reservedContext) {
      const { tab, blank } = reservedContext;
      try {
        // Chrome can finish after the user has closed or reused the new tab.
        if (tab.closed || tab.document !== blank || tab.location.href !== "about:blank") return;
        if (fallback) tab.location.href = url;
        else tab.close();
      } catch (_error) {
        // A cross-origin navigation also relinquishes this tab.
      }
      return;
    }

    if (!fallback || location.href !== sourceUrl) return;
    try {
      location.assign(url);
    } catch (_error) {
      try {
        location.href = url;
      } catch (_nestedError) {
        // A later click can retry GitHub's normal download behavior.
      }
    }
  }

  function handleDownloadActivation(event, expectedButton) {
    if (!filenamePreservationEnabled || !isDownloadActivation(event, expectedButton)) {
      return;
    }

    const link = clickedLink(event);
    const request = attachmentApi.downloadRequestForLink(link);
    if (!request) {
      return;
    }
    const openInNewContext = linkOpensInNewContext(event, link);
    const started = Date.now();
    const downloadDeadlineMs = started + 10_000;
    const sourceUrl = location.href;
    const reservedContext = reserveNewContext(openInNewContext);

    event.preventDefault();
    event.stopImmediatePropagation();

    // A lost response may follow a successful Chrome download. Only a
    // confirmed rejection can safely fall back to the original link.
    let settled = false;
    const timer = setTimeout(() => finish(), 15_000);
    function finish(response) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const fallback = response?.ok === false && !response.unconfirmed && Date.now() < started + 15_000;
      finishDownload(fallback, request.url, reservedContext, sourceUrl);
      if (!fallback && response?.ok !== true && location.href === sourceUrl) showUnconfirmedDownload();
    }
    try {
      chrome.runtime.sendMessage({ ...request, downloadDeadlineMs }, (response) => {
        const runtimeError = chrome.runtime.lastError;
        finish(runtimeError ? undefined : response);
      });
    } catch (_error) {
      finish({ ok: false });
    }
  }

  function handleClick(event) {
    handleDownloadActivation(event, 0);
  }

  function handleAuxClick(event) {
    handleDownloadActivation(event, 1);
  }

  function handleContextMenu(event) {
    if (
      !filenamePreservationEnabled ||
      !event ||
      !event.isTrusted ||
      event.defaultPrevented
    ) {
      return;
    }

    const request = attachmentApi.contextMenuRequestForLink(clickedLink(event));
    if (!request) {
      return;
    }

    try {
      chrome.runtime.sendMessage(request, () => {
        const runtimeError = chrome.runtime.lastError;
        void runtimeError;
      });
    } catch (_error) {
      // GitHub's context menu remains available without filename preservation.
    }
  }

  function applySettings(value) {
    filenamePreservationEnabled = value === true;
  }

  function loadSettings(canRetry = true) {
    if (settingChanged) return;
    const deadline = Date.now() + 5000;
    let settled = false;
    function finish(result) {
      if (settled || settingChanged) return;
      settled = true;
      clearTimeout(settingsTimer);
      if (Date.now() >= deadline || !settingsApi.isStorageResult(result)) {
        // Until Chrome confirms the opt-in, leave every gesture to GitHub.
        if (canRetry) settingsTimer = setTimeout(() => loadSettings(false), 1000);
        return;
      }
      applySettings(result[settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY]);
    }
    try {
      settingsTimer = setTimeout(() => finish(), 5000);
      chrome.storage.local.get(settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY, (result) => {
        finish(chrome.runtime.lastError ? undefined : result);
      });
    } catch (_error) {
      finish();
    }
  }

  function handleStorageChanged(changes, areaName) {
    if (
      areaName !== "local" ||
      !changes ||
      !changes[settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY]
    ) {
      return;
    }
    settingChanged = true;
    clearTimeout(settingsTimer);
    applySettings(changes[settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY].newValue);
  }

  document.addEventListener("click", handleClick, true);
  document.addEventListener("auxclick", handleAuxClick, true);
  document.addEventListener("contextmenu", handleContextMenu, true);
  try {
    chrome.storage.onChanged.addListener(handleStorageChanged);
  } catch (_error) {
    // The initially loaded setting remains active if change events are unavailable.
  }
  loadSettings();
})();
