(function initPopup() {
  "use strict";

  const settingsApi = globalThis.KosajiGithubSettings;
  const downloadPermissionApi = globalThis.KosajiGithubDownloadPermission;
  const enabledCheckbox = document.getElementById("timeline-enabled");
  const timelineStatus = document.getElementById("timeline-status");
  const autoScrollCheckbox = document.getElementById("auto-scroll-enabled");
  const autoScrollStatus = document.getElementById("auto-scroll-status");
  const attachmentFilenameCheckbox = document.getElementById("attachment-filename-enabled");
  const attachmentFilenameStatus = document.getElementById("attachment-filename-status");
  const popupStatus = document.getElementById("popup-status");
  const openOptionsButton = document.getElementById("open-options");
  let currentSettings = null;
  let downloadPermissionGranted = false;
  let writeInProgress = false;

  if (
    !settingsApi ||
    !downloadPermissionApi ||
    !enabledCheckbox ||
    !timelineStatus ||
    !autoScrollCheckbox ||
    !autoScrollStatus ||
    !attachmentFilenameCheckbox ||
    !attachmentFilenameStatus ||
    !openOptionsButton
  ) {
    return;
  }

  function t(messageName, fallback) {
    try {
      return globalThis.KosajiI18n.t(messageName, undefined, fallback);
    } catch (_error) {
      return fallback;
    }
  }

  function stateText(enabled) {
    return enabled ? t("popup_on", "On") : t("popup_off", "Off");
  }

  function render() {
    enabledCheckbox.checked = currentSettings.timelineLoaderEnabled;
    autoScrollCheckbox.checked = currentSettings.autoScrollToLatestEnabled;
    attachmentFilenameCheckbox.checked = Boolean(
      currentSettings.attachmentFilenamePreservationEnabled &&
      downloadPermissionGranted
    );
    enabledCheckbox.disabled = writeInProgress;
    autoScrollCheckbox.disabled = writeInProgress;
    attachmentFilenameCheckbox.disabled = writeInProgress;
    timelineStatus.textContent = stateText(currentSettings.timelineLoaderEnabled);
    autoScrollStatus.textContent = stateText(currentSettings.autoScrollToLatestEnabled);
    attachmentFilenameStatus.textContent = stateText(attachmentFilenameCheckbox.checked);
  }

  function showError(message) {
    popupStatus.textContent = message;
    popupStatus.classList.add("is-error");
  }

  function loadSettings() {
    let syncResult = null;
    let localResult = null;
    let permissionResult = null;
    let failed = false;

    function finishLoadPart() {
      if (failed || syncResult === null || localResult === null || permissionResult === null) {
        return;
      }
      downloadPermissionGranted = permissionResult;
      currentSettings = settingsApi.settingsFromStorage(syncResult, localResult);
      render();
    }

    function failLoad() {
      if (!failed) {
        failed = true;
        showError(t("status_could_not_load_settings", "Could not load settings."));
      }
    }

    try {
      chrome.storage.sync.get(settingsApi.syncStorageGetKeys(), (result) => {
        if (chrome.runtime.lastError) {
          failLoad();
          return;
        }
        syncResult = result || {};
        finishLoadPart();
      });
      chrome.storage.local.get(settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY, (result) => {
        if (chrome.runtime.lastError) {
          failLoad();
          return;
        }
        localResult = result || {};
        finishLoadPart();
      });
      downloadPermissionApi.contains((granted) => {
        permissionResult = granted;
        finishLoadPart();
      });
    } catch (_error) {
      showError(t("status_settings_unavailable", "Settings are unavailable."));
    }
  }

  function saveBooleanSetting(
    settingName,
    checkbox,
    statusElement,
    onSaved = null,
    onFailed = null
  ) {
    if (!currentSettings || writeInProgress) {
      if (currentSettings) {
        render();
      }
      return;
    }

    const previous = currentSettings;
    const next = settingsApi.normalizeSettings({
      ...currentSettings,
      [settingName]: checkbox.checked
    });
    writeInProgress = true;
    enabledCheckbox.disabled = true;
    autoScrollCheckbox.disabled = true;
    attachmentFilenameCheckbox.disabled = true;
    statusElement.textContent = t("status_saving", "Saving...");

    const isLocalSetting = settingName === "attachmentFilenamePreservationEnabled";
    const storageArea = isLocalSetting ? chrome.storage.local : chrome.storage.sync;
    const entries = isLocalSetting
      ? settingsApi.localStorageEntries(next, [settingName])
      : settingsApi.syncStorageEntries(next, [settingName]);

    try {
      storageArea.set(entries, () => {
        writeInProgress = false;
        if (chrome.runtime.lastError) {
          currentSettings = previous;
          render();
          showError(t("status_could_not_save_settings", "Could not save settings."));
          if (onFailed) {
            onFailed();
          }
          return;
        }

        currentSettings = next;
        popupStatus.textContent = "";
        popupStatus.classList.remove("is-error");
        render();
        if (onSaved) {
          onSaved();
        }
      });
    } catch (_error) {
      writeInProgress = false;
      currentSettings = previous;
      render();
      showError(t("status_could_not_save_settings", "Could not save settings."));
      if (onFailed) {
        onFailed();
      }
    }
  }

  enabledCheckbox.addEventListener("change", () => {
    saveBooleanSetting("timelineLoaderEnabled", enabledCheckbox, timelineStatus);
  });

  autoScrollCheckbox.addEventListener("change", () => {
    saveBooleanSetting("autoScrollToLatestEnabled", autoScrollCheckbox, autoScrollStatus);
  });

  attachmentFilenameCheckbox.addEventListener("change", () => {
    if (!currentSettings || writeInProgress) {
      if (currentSettings) {
        render();
      }
      return;
    }

    if (attachmentFilenameCheckbox.checked) {
      writeInProgress = true;
      enabledCheckbox.disabled = true;
      autoScrollCheckbox.disabled = true;
      attachmentFilenameCheckbox.disabled = true;
      attachmentFilenameStatus.textContent = t(
        "status_download_permission_requesting",
        "Waiting for download permission..."
      );
      downloadPermissionApi.request((granted) => {
        writeInProgress = false;
        downloadPermissionGranted = granted;
        if (!granted) {
          render();
          showError(t(
            "status_download_permission_denied",
            "Download permission was not granted."
          ));
          return;
        }
        attachmentFilenameCheckbox.checked = true;
        saveBooleanSetting(
          "attachmentFilenamePreservationEnabled",
          attachmentFilenameCheckbox,
          attachmentFilenameStatus,
          null,
          () => {
            writeInProgress = true;
            render();
            downloadPermissionApi.remove((removed) => {
              writeInProgress = false;
              downloadPermissionGranted = removed ? false : downloadPermissionGranted;
              render();
              if (!removed) {
                showError(t(
                  "status_download_permission_remove_failed",
                  "The feature is off, but Chrome could not remove the download permission."
                ));
              }
            });
          }
        );
      });
      return;
    }

    saveBooleanSetting(
      "attachmentFilenamePreservationEnabled",
      attachmentFilenameCheckbox,
      attachmentFilenameStatus,
      () => downloadPermissionApi.remove((removed) => {
        downloadPermissionGranted = removed ? false : downloadPermissionGranted;
        render();
        if (!removed) {
          showError(t(
            "status_download_permission_remove_failed",
            "The feature is off, but Chrome could not remove the download permission."
          ));
        }
      })
    );
  });

  openOptionsButton.addEventListener("click", () => {
    try {
      chrome.runtime.openOptionsPage();
    } catch (_error) {
      showError(t("popup_could_not_open_options", "Could not open settings."));
    }
  });

  loadSettings();
})();
