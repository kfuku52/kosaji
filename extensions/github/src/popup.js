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
  const retryLoad = document.getElementById("retry-load");
  const removeAccess = document.getElementById("remove-download-permission");
  const openOptionsButton = document.getElementById("open-options");
  let currentSettings = null;
  let downloadPermissionGranted = false;
  let writeInProgress = false;
  let loadRevision = 0;
  let loadTimer = null;
  let refreshQueued = false;
  let returnFocus = null;

  if (
    !settingsApi ||
    !downloadPermissionApi ||
    !enabledCheckbox ||
    !timelineStatus ||
    !autoScrollCheckbox ||
    !autoScrollStatus ||
    !attachmentFilenameCheckbox ||
    !attachmentFilenameStatus ||
    !popupStatus ||
    !retryLoad ||
    !removeAccess ||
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

  function restoreFocus(target) {
    const previous = returnFocus;
    returnFocus = null;
    if (!previous || (document.activeElement !== document.body && document.activeElement !== previous)) return;
    if (target) target.focus();
    else if (previous === retryLoad) enabledCheckbox.focus();
    else if (previous === removeAccess && removeAccess.hidden) attachmentFilenameCheckbox.focus();
    else previous.focus();
  }

  function setDisabled(value) {
    const switches = [enabledCheckbox, autoScrollCheckbox, attachmentFilenameCheckbox, removeAccess];
    if (value && (switches.includes(document.activeElement) || document.activeElement === retryLoad)) {
      returnFocus = document.activeElement;
    }
    for (const control of switches) control.disabled = value;
    if (!value) restoreFocus();
  }

  function render() {
    enabledCheckbox.checked = currentSettings.timelineLoaderEnabled;
    autoScrollCheckbox.checked = currentSettings.autoScrollToLatestEnabled;
    attachmentFilenameCheckbox.checked = Boolean(
      currentSettings.attachmentFilenamePreservationEnabled &&
      downloadPermissionGranted
    );
    timelineStatus.textContent = stateText(currentSettings.timelineLoaderEnabled);
    autoScrollStatus.textContent = stateText(currentSettings.autoScrollToLatestEnabled);
    const unused = downloadPermissionGranted && !attachmentFilenameCheckbox.checked;
    removeAccess.hidden = !unused;
    attachmentFilenameStatus.textContent = unused
      ? t("status_download_permission_remaining", "Off. Chrome still allows download access.")
      : stateText(attachmentFilenameCheckbox.checked);
    setDisabled(writeInProgress);
  }

  function showError(message) {
    popupStatus.textContent = message;
    popupStatus.classList.add("is-error");
  }

  function loadSettings(verify = null) {
    if (writeInProgress) {
      refreshQueued = true;
      return;
    }
    refreshQueued = false;
    const revision = ++loadRevision;
    clearTimeout(loadTimer);
    currentSettings = null;
    let syncResult = null;
    let localResult = null;
    let permissionResult = null;
    if (!retryLoad.hidden) clearError();
    setDisabled(true);
    retryLoad.hidden = true;
    const statuses = [timelineStatus, autoScrollStatus, attachmentFilenameStatus];
    for (const status of statuses) status.textContent = t("status_loading_settings", "Loading settings...");

    function finishLoadPart() {
      if (loadRevision !== revision || syncResult === null || localResult === null || permissionResult === null) {
        return;
      }
      loadRevision++;
      clearTimeout(loadTimer);
      downloadPermissionGranted = permissionResult;
      currentSettings = settingsApi.settingsFromStorage(syncResult, localResult);
      render();
      if (verify && verify.checkbox.checked !== verify.expected) {
        showError(t("status_switch_unconfirmed", "Chrome could not confirm this change. Check the switch before trying again."));
      }
    }

    function failLoad(message = t("status_could_not_load_settings", "Could not load settings.")) {
      if (loadRevision !== revision) return;
      loadRevision++;
      clearTimeout(loadTimer);
      for (const status of statuses) status.textContent = "";
      retryLoad.hidden = false;
      showError(message);
      restoreFocus(retryLoad);
    }

    try {
      loadTimer = setTimeout(() => failLoad(), 5000);
      chrome.storage.sync.get(settingsApi.syncStorageGetKeys(), (result) => {
        if (chrome.runtime.lastError || !result || typeof result !== "object" || Array.isArray(result)) {
          failLoad();
          return;
        }
        syncResult = result;
        finishLoadPart();
      });
      downloadPermissionApi.readState(settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY, (state) => {
        if (!state) {
          failLoad();
          return;
        }
        localResult = state.local;
        permissionResult = state.granted;
        finishLoadPart();
      });
    } catch (_error) {
      failLoad(t("status_settings_unavailable", "Settings are unavailable."));
    }
  }

  function clearError() {
    popupStatus.textContent = "";
    popupStatus.classList.remove("is-error");
  }

  function finishRefresh() {
    if (!writeInProgress && refreshQueued) loadSettings();
  }

  function watchSettings() {
    chrome.storage.onChanged?.addListener((changes, area) => {
      if ((area === "sync" && settingsApi.hasSyncSettingChange(changes)) ||
          (area === "local" && changes?.[settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY])) {
        loadSettings();
      }
    });
    const checkAccess = details => {
      if (details?.permissions?.includes("downloads")) loadSettings();
    };
    chrome.permissions?.onAdded?.addListener(checkAccess);
    chrome.permissions?.onRemoved?.addListener(checkAccess);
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
    clearError();
    const next = settingsApi.normalizeSettings({
      ...currentSettings,
      [settingName]: checkbox.checked
    });
    writeInProgress = true;
    setDisabled(true);
    statusElement.textContent = t("status_saving", "Saving...");

    const isLocalSetting = settingName === "attachmentFilenamePreservationEnabled";
    const storageArea = isLocalSetting ? chrome.storage.local : chrome.storage.sync;
    const entries = isLocalSetting
      ? settingsApi.localStorageEntries(next, [settingName])
      : settingsApi.syncStorageEntries(next, [settingName]);

    // A lost callback is not a rejection. Read back the effective switches
    // without replaying the write or revoking a possibly active permission.
    let timer = setTimeout(() => finish("timeout"), 5000);
    function finish(error) {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
      writeInProgress = false;
      if (error === "timeout") {
        loadSettings({ checkbox, expected: next[settingName] });
        return;
      }
      currentSettings = error ? previous : next;
      render();
      if (error) {
        showError(t("status_could_not_save_settings", "Could not save settings."));
        if (onFailed) onFailed();
      } else {
        clearError();
        if (onSaved) onSaved();
      }
      finishRefresh();
    }
    try {
      storageArea.set(entries, () => finish(chrome.runtime.lastError ? "failed" : null));
    } catch (_error) {
      finish("failed");
    }
  }

  enabledCheckbox.addEventListener("change", () => {
    saveBooleanSetting("timelineLoaderEnabled", enabledCheckbox, timelineStatus);
  });

  autoScrollCheckbox.addEventListener("change", () => {
    saveBooleanSetting("autoScrollToLatestEnabled", autoScrollCheckbox, autoScrollStatus);
  });

  function removeDownloadPermission() {
    writeInProgress = true;
    render();
    downloadPermissionApi.remove((removed) => {
      writeInProgress = false;
      if (removed) downloadPermissionGranted = false;
      render();
      if (!removed) {
        showError(t(
          "status_download_permission_remove_failed",
          "The feature is off, but Chrome could not remove the download permission."
        ));
      }
      finishRefresh();
    });
  }

  removeAccess.addEventListener("click", () => {
    if (!currentSettings || writeInProgress || removeAccess.hidden) return;
    writeInProgress = true;
    setDisabled(true);
    clearError();
    downloadPermissionApi.removeUnused(settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY, result => {
      writeInProgress = false;
      if (result === "removed") downloadPermissionGranted = false;
      if (result === "enabled") currentSettings.attachmentFilenamePreservationEnabled = true;
      render();
      if (result === "unavailable") {
        showError(t("status_could_not_load_settings", "Could not load settings."));
      } else if (result === "failed") {
        showError(t("status_download_permission_remove_failed",
          "The feature is off, but Chrome could not remove the download permission."));
      }
      finishRefresh();
    });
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
      setDisabled(true);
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
          finishRefresh();
          return;
        }
        attachmentFilenameCheckbox.checked = true;
        saveBooleanSetting(
          "attachmentFilenamePreservationEnabled",
          attachmentFilenameCheckbox,
          attachmentFilenameStatus,
          null,
          removeDownloadPermission
        );
      });
      return;
    }

    saveBooleanSetting(
      "attachmentFilenamePreservationEnabled",
      attachmentFilenameCheckbox,
      attachmentFilenameStatus,
      removeDownloadPermission
    );
  });

  retryLoad.addEventListener("click", () => loadSettings());

  openOptionsButton.addEventListener("click", async () => {
    if (openOptionsButton.disabled) return;
    const focused = document.activeElement === openOptionsButton;
    const failure = t("popup_could_not_open_options", "Could not open settings.");
    if (popupStatus.textContent === failure) clearError();
    openOptionsButton.disabled = true;
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), 5000);
      });
      await Promise.race([chrome.runtime.openOptionsPage(), deadline]);
    } catch (_error) {
      showError(failure);
    } finally {
      clearTimeout(timer);
      openOptionsButton.disabled = false;
      if (focused && document.activeElement === document.body) openOptionsButton.focus();
    }
  });

  try {
    watchSettings();
  } catch (_error) {
    // The popup can still load on demand when live updates are unavailable.
  }
  loadSettings();
})();
