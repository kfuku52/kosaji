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
    typeof attachmentApi.filenameSuggestionForLink !== "function" ||
    !settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY
  ) {
    return;
  }

  let filenamePreservationEnabled = false;
  let settingChanged = false;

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

  function finishDownload(success, url, reservedContext, sourceUrl) {
    if (reservedContext) {
      const { tab, blank } = reservedContext;
      try {
        // Chrome can finish after the user has closed or reused the new tab.
        if (tab.closed || tab.document !== blank || tab.location.href !== "about:blank") return;
        if (success) tab.close();
        else tab.location.href = url;
      } catch (_error) {
        // A cross-origin navigation also relinquishes this tab.
      }
      return;
    }

    if (success || location.href !== sourceUrl) return;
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
    const downloadDeadlineMs = Date.now() + 10_000;
    const sourceUrl = location.href;
    const reservedContext = reserveNewContext(openInNewContext);

    event.preventDefault();
    event.stopImmediatePropagation();

    try {
      chrome.runtime.sendMessage({ ...request, downloadDeadlineMs }, (response) => {
        const runtimeError = chrome.runtime.lastError;
        finishDownload(!runtimeError && response?.ok === true, request.url, reservedContext, sourceUrl);
      });
    } catch (_error) {
      finishDownload(false, request.url, reservedContext, sourceUrl);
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

    const request = attachmentApi.filenameSuggestionForLink(clickedLink(event));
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

  function loadSettings() {
    try {
      chrome.storage.local.get(settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY, (result) => {
        const runtimeError = chrome.runtime.lastError;
        if (settingChanged) return;
        if (runtimeError) {
          filenamePreservationEnabled = false;
          return;
        }
        applySettings(
          result && result[settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY]
        );
      });
    } catch (_error) {
      filenamePreservationEnabled = false;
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
