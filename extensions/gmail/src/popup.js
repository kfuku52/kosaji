(function initPopup() {
  "use strict";

  const api = readGlobalProperty("Kosaji") || readGlobalProperty("KosajiInboxGuard");
  const guardStorage = readGlobalProperty("KosajiSenderRulesStorage");
  const storageKey = readObjectProperty(api, "STORAGE_KEY");
  const copyRulesApi = readGlobalProperty("KosajiCopyRules") || readGlobalProperty("CopyRulesForGmail");
  const copyRulesStorageKey = readObjectProperty(copyRulesApi, "SETTINGS_KEY");
  const openOptionsButton = safeGetElementById("open-options");
  const enabledCheckbox = safeGetElementById("enabled");
  const status = safeGetElementById("status");
  const replyViewCheckbox = safeGetElementById("reply-view-enabled");
  const replyViewStatus = safeGetElementById("reply-view-status");
  const replySubjectCheckbox = safeGetElementById("reply-subject-enabled");
  const replySubjectStatus = safeGetElementById("reply-subject-status");
  const copyRulesCheckbox = safeGetElementById("copy-rules-enabled");
  const copyRulesStatus = safeGetElementById("copy-rules-status");
  let lastKnownEnabled = null;
  let lastKnownReplyViewEnabled = null;
  let lastKnownReplySubjectEnabled = null;
  let lastKnownCopyRulesEnabled = null;
  let settingsReady = false;
  let copyRulesReady = false;
  let guardWriteInProgress = false;
  let copyRulesWriteInProgress = false;

  if (
    !openOptionsButton ||
    !enabledCheckbox ||
    !status ||
    !replyViewCheckbox ||
    !replyViewStatus ||
    !replySubjectCheckbox ||
    !replySubjectStatus ||
    !copyRulesCheckbox ||
    !copyRulesStatus
  ) {
    return;
  }

  function readGlobalProperty(propertyName) {
    try {
      return globalThis[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function readObjectProperty(object, propertyName) {
    try {
      return object && object[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function t(messageName, fallback, substitutions) {
    const i18n = readGlobalProperty("KosajiI18n");
    const translate = readObjectProperty(i18n, "t");

    try {
      return typeof translate === "function"
        ? translate.call(i18n, messageName, substitutions, fallback)
        : fallback;
    } catch (_error) {
      return fallback;
    }
  }

  function safeGetElementById(id) {
    try {
      return document.getElementById(id);
    } catch (_error) {
      return null;
    }
  }

  function setStatusText(target, message) {
    try {
      target.textContent = message;
      return true;
    } catch (_error) {
      return false;
    }
  }

  function setStatus(message) {
    setStatusText(status, message);
  }

  function setControlDisabled(control, disabled) {
    try {
      control.disabled = disabled;
      return true;
    } catch (_error) {
      return false;
    }
  }

  function setControlChecked(control, checked) {
    try {
      control.checked = checked;
      return true;
    } catch (_error) {
      return false;
    }
  }

  function readControlChecked(control) {
    try {
      const checked = control.checked;
      return typeof checked === "boolean" ? checked : null;
    } catch (_error) {
      return null;
    }
  }

  function stateText(enabled) {
    return enabled
      ? t("popup_on", "On")
      : t("popup_off", "Off");
  }

  function renderGuardStatuses() {
    setStatusText(status, stateText(lastKnownEnabled));
    setStatusText(replyViewStatus, stateText(lastKnownReplyViewEnabled));
    setStatusText(replySubjectStatus, stateText(lastKnownReplySubjectEnabled));
  }

  function renderCopyRulesStatus() {
    setStatusText(copyRulesStatus, stateText(lastKnownCopyRulesEnabled));
  }

  function setGuardControlsDisabled(disabled) {
    const inboxUpdated = setControlDisabled(enabledCheckbox, disabled);
    const replyUpdated = setControlDisabled(replyViewCheckbox, disabled);
    const subjectUpdated = setControlDisabled(replySubjectCheckbox, disabled);
    return inboxUpdated && replyUpdated && subjectUpdated;
  }

  function disableGuardControls(message) {
    settingsReady = false;
    setGuardControlsDisabled(true);
    setStatusText(status, message);
    setStatusText(replyViewStatus, message);
    setStatusText(replySubjectStatus, message);
  }

  function disableCopyRulesControl(message) {
    copyRulesReady = false;
    setControlDisabled(copyRulesCheckbox, true);
    setStatusText(copyRulesStatus, message);
  }

  function disableAllControls(message) {
    disableGuardControls(message);
    disableCopyRulesControl(message);
  }

  function canUseStorage() {
    try {
      const storageSync = globalThis.chrome && chrome.storage && chrome.storage.sync;
      const mergeOptions = readObjectProperty(api, "mergeOptions");
      const normalizeCopyRules = readObjectProperty(copyRulesApi, "normalizeSettings");
      return Boolean(
        storageKey &&
        copyRulesStorageKey &&
        typeof mergeOptions === "function" &&
        typeof normalizeCopyRules === "function" &&
        storageSync &&
        typeof storageSync.get === "function" &&
        typeof storageSync.set === "function"
      );
    } catch (_error) {
      return false;
    }
  }

  function hasRuntimeLastError() {
    try {
      return Boolean(chrome.runtime && chrome.runtime.lastError);
    } catch (_error) {
      return true;
    }
  }

  function showInitialLoadFailure() {
    disableAllControls(t("status_could_not_load_settings_short", "Could not load settings"));
  }

  function mergeStoredOptions(options) {
    const migrate = readObjectProperty(api, "migrateStoredOptions");
    const migrated = typeof migrate === "function" ? migrate.call(api, options) : options;
    return api.mergeOptions(migrated);
  }

  function normalizeCopyRulesSettings(value) {
    return copyRulesApi.normalizeSettings(value);
  }

  function loadShardedGuardOptions(callback) {
    const load = readObjectProperty(guardStorage, "load");
    if (typeof load !== "function") return false;
    load.call(guardStorage, chrome.storage.sync, chrome.runtime, callback);
    return true;
  }

  function saveShardedGuardOptions(options, callback) {
    const save = readObjectProperty(guardStorage, "save");
    if (typeof save !== "function") return false;
    save.call(guardStorage, chrome.storage.sync, chrome.runtime, options, callback);
    return true;
  }

  function applyGuardOptions(options) {
    lastKnownEnabled = options.enabled;
    lastKnownReplyViewEnabled = options.autoExpandQuotedText;
    lastKnownReplySubjectEnabled = options.autoEditReplySubject;
    const inboxChecked = setControlChecked(enabledCheckbox, lastKnownEnabled);
    const replyChecked = setControlChecked(replyViewCheckbox, lastKnownReplyViewEnabled);
    const subjectChecked = setControlChecked(replySubjectCheckbox, lastKnownReplySubjectEnabled);
    const controlsEnabled = setGuardControlsDisabled(false);

    if (!inboxChecked || !replyChecked || !subjectChecked || !controlsEnabled) {
      return false;
    }

    settingsReady = true;
    renderGuardStatuses();
    return true;
  }

  function applyCopyRulesSettings(copyRulesSettings) {
    lastKnownCopyRulesEnabled = copyRulesSettings.enabled;
    const checked = setControlChecked(copyRulesCheckbox, lastKnownCopyRulesEnabled);
    const enabled = setControlDisabled(copyRulesCheckbox, false);

    if (!checked || !enabled) {
      return false;
    }

    copyRulesReady = true;
    renderCopyRulesStatus();
    return true;
  }

  function loadOptions() {
    if (!canUseStorage()) {
      disableAllControls(t("status_settings_unavailable_short", "Settings unavailable"));
      return;
    }

    if (loadShardedGuardOptions((error, storedOptions) => {
      if (error) {
        showInitialLoadFailure();
        return;
      }
      try {
        chrome.storage.sync.get(copyRulesStorageKey, (result) => {
          if (hasRuntimeLastError()) {
            showInitialLoadFailure();
            return;
          }
          const options = mergeStoredOptions(storedOptions);
          const copyRulesSettings = normalizeCopyRulesSettings(result && result[copyRulesStorageKey]);
          if (!applyGuardOptions(options) || !applyCopyRulesSettings(copyRulesSettings)) {
            showInitialLoadFailure();
          }
        });
      } catch (_error) {
        showInitialLoadFailure();
      }
    })) return;

    try {
      chrome.storage.sync.get([storageKey, copyRulesStorageKey], (result) => {
        try {
          if (hasRuntimeLastError()) {
            showInitialLoadFailure();
            return;
          }

          const options = mergeStoredOptions(result && result[storageKey]);
          const copyRulesSettings = normalizeCopyRulesSettings(result && result[copyRulesStorageKey]);

          if (!applyGuardOptions(options) || !applyCopyRulesSettings(copyRulesSettings)) {
            showInitialLoadFailure();
          }
        } catch (_error) {
          showInitialLoadFailure();
        }
      });
    } catch (_error) {
      showInitialLoadFailure();
    }
  }

  function restoreGuardCheckbox(optionName) {
    const control = optionName === "enabled" ? enabledCheckbox
      : optionName === "autoEditReplySubject" ? replySubjectCheckbox : replyViewCheckbox;
    const lastKnown = optionName === "enabled" ? lastKnownEnabled
      : optionName === "autoEditReplySubject" ? lastKnownReplySubjectEnabled : lastKnownReplyViewEnabled;

    if (typeof lastKnown === "boolean") {
      setControlChecked(control, lastKnown);
    }
  }

  function restoreGuardAfterFailure(targetStatus, message) {
    guardWriteInProgress = false;
    const inboxChecked = typeof lastKnownEnabled === "boolean" &&
      setControlChecked(enabledCheckbox, lastKnownEnabled);
    const replyChecked = typeof lastKnownReplyViewEnabled === "boolean" &&
      setControlChecked(replyViewCheckbox, lastKnownReplyViewEnabled);
    const subjectChecked = typeof lastKnownReplySubjectEnabled === "boolean" &&
      setControlChecked(replySubjectCheckbox, lastKnownReplySubjectEnabled);
    const controlsEnabled = setGuardControlsDisabled(false);

    if (!inboxChecked || !replyChecked || !subjectChecked || !controlsEnabled) {
      disableGuardControls(message);
      return;
    }

    settingsReady = true;
    renderGuardStatuses();
    setStatusText(targetStatus, message);
  }

  function saveGuardOption(optionName, enabled, targetStatus) {
    if (guardWriteInProgress || !settingsReady) {
      restoreGuardCheckbox(optionName);
      return;
    }

    if (!canUseStorage()) {
      restoreGuardCheckbox(optionName);
      disableAllControls(t("status_settings_unavailable_short", "Settings unavailable"));
      return;
    }

    guardWriteInProgress = true;
    if (!setGuardControlsDisabled(true)) {
      restoreGuardAfterFailure(targetStatus, t("status_settings_unavailable_short", "Settings unavailable"));
      return;
    }
    setStatusText(targetStatus, t("status_saving", "Saving..."));

    if (loadShardedGuardOptions((loadError, storedOptions) => {
      if (loadError) {
        restoreGuardAfterFailure(targetStatus, t("status_could_not_load_settings_short", "Could not load settings"));
        return;
      }
      const options = mergeStoredOptions(storedOptions);
      options[optionName] = enabled;
      if (!saveShardedGuardOptions(options, (saveError) => {
        guardWriteInProgress = false;
        if (saveError) {
          restoreGuardAfterFailure(targetStatus, t("status_could_not_save_settings_short", "Could not save settings"));
          return;
        }
        if (!applyGuardOptions(options)) {
          disableGuardControls(t("status_settings_unavailable_short", "Settings unavailable"));
        }
      })) {
        restoreGuardAfterFailure(targetStatus, t("status_could_not_save_settings_short", "Could not save settings"));
      }
    })) return;

    try {
      chrome.storage.sync.get(storageKey, (result) => {
        try {
          if (hasRuntimeLastError()) {
            restoreGuardAfterFailure(targetStatus, t("status_could_not_load_settings_short", "Could not load settings"));
            return;
          }

          const options = mergeStoredOptions(result && result[storageKey]);
          options[optionName] = enabled;

          try {
            chrome.storage.sync.set({ [storageKey]: options }, () => {
              try {
                guardWriteInProgress = false;

                if (hasRuntimeLastError()) {
                  restoreGuardAfterFailure(targetStatus, t("status_could_not_save_settings_short", "Could not save settings"));
                  return;
                }

                if (!applyGuardOptions(options)) {
                  disableGuardControls(t("status_settings_unavailable_short", "Settings unavailable"));
                }
              } catch (_error) {
                restoreGuardAfterFailure(targetStatus, t("status_could_not_save_settings_short", "Could not save settings"));
              }
            });
          } catch (_error) {
            restoreGuardAfterFailure(targetStatus, t("status_could_not_save_settings_short", "Could not save settings"));
          }
        } catch (_error) {
          restoreGuardAfterFailure(targetStatus, t("status_could_not_load_settings_short", "Could not load settings"));
        }
      });
    } catch (_error) {
      restoreGuardAfterFailure(targetStatus, t("status_could_not_load_settings_short", "Could not load settings"));
    }
  }

  function restoreCopyRulesAfterFailure(message) {
    copyRulesWriteInProgress = false;
    const checked = typeof lastKnownCopyRulesEnabled === "boolean" &&
      setControlChecked(copyRulesCheckbox, lastKnownCopyRulesEnabled);
    const enabled = setControlDisabled(copyRulesCheckbox, false);

    if (!checked || !enabled) {
      disableCopyRulesControl(message);
      return;
    }

    copyRulesReady = true;
    renderCopyRulesStatus();
    setStatusText(copyRulesStatus, message);
  }

  function saveCopyRulesEnabled(enabled) {
    if (copyRulesWriteInProgress || !copyRulesReady) {
      if (typeof lastKnownCopyRulesEnabled === "boolean") {
        setControlChecked(copyRulesCheckbox, lastKnownCopyRulesEnabled);
      }
      return;
    }

    if (!canUseStorage()) {
      restoreCopyRulesAfterFailure(t("status_settings_unavailable_short", "Settings unavailable"));
      return;
    }

    copyRulesWriteInProgress = true;
    if (!setControlDisabled(copyRulesCheckbox, true)) {
      restoreCopyRulesAfterFailure(t("status_settings_unavailable_short", "Settings unavailable"));
      return;
    }
    setStatusText(copyRulesStatus, t("status_saving", "Saving..."));

    try {
      chrome.storage.sync.get(copyRulesStorageKey, (result) => {
        try {
          if (hasRuntimeLastError()) {
            restoreCopyRulesAfterFailure(t("status_could_not_load_settings_short", "Could not load settings"));
            return;
          }

          const copyRulesSettings = normalizeCopyRulesSettings(result && result[copyRulesStorageKey]);
          copyRulesSettings.enabled = enabled;

          try {
            chrome.storage.sync.set({ [copyRulesStorageKey]: copyRulesSettings }, () => {
              try {
                copyRulesWriteInProgress = false;

                if (hasRuntimeLastError()) {
                  restoreCopyRulesAfterFailure(t("status_could_not_save_settings_short", "Could not save settings"));
                  return;
                }

                if (!applyCopyRulesSettings(copyRulesSettings)) {
                  disableCopyRulesControl(t("status_settings_unavailable_short", "Settings unavailable"));
                }
              } catch (_error) {
                restoreCopyRulesAfterFailure(t("status_could_not_save_settings_short", "Could not save settings"));
              }
            });
          } catch (_error) {
            restoreCopyRulesAfterFailure(t("status_could_not_save_settings_short", "Could not save settings"));
          }
        } catch (_error) {
          restoreCopyRulesAfterFailure(t("status_could_not_load_settings_short", "Could not load settings"));
        }
      });
    } catch (_error) {
      restoreCopyRulesAfterFailure(t("status_could_not_load_settings_short", "Could not load settings"));
    }
  }

  function openOptions() {
    try {
      if (!globalThis.chrome || !chrome.runtime || typeof chrome.runtime.openOptionsPage !== "function") {
        return;
      }

      chrome.runtime.openOptionsPage();

      if (globalThis.window && typeof window.close === "function") {
        window.close();
      }
    } catch (_error) {
      setStatus(t("popup_could_not_open_options", "Could not open options"));
    }
  }

  function handleEnabledChange() {
    const checked = readControlChecked(enabledCheckbox);

    if (checked === null) {
      disableGuardControls(t("status_settings_unavailable_short", "Settings unavailable"));
      return;
    }

    saveGuardOption("enabled", checked, status);
  }

  function handleReplyViewChange() {
    const checked = readControlChecked(replyViewCheckbox);

    if (checked === null) {
      disableGuardControls(t("status_settings_unavailable_short", "Settings unavailable"));
      return;
    }

    saveGuardOption("autoExpandQuotedText", checked, replyViewStatus);
  }

  function handleCopyRulesChange() {
    const checked = readControlChecked(copyRulesCheckbox);

    if (checked === null) {
      disableCopyRulesControl(t("status_settings_unavailable_short", "Settings unavailable"));
      return;
    }

    saveCopyRulesEnabled(checked);
  }

  function handleReplySubjectChange() {
    const checked = readControlChecked(replySubjectCheckbox);

    if (checked === null) {
      disableGuardControls(t("status_settings_unavailable_short", "Settings unavailable"));
      return;
    }

    saveGuardOption("autoEditReplySubject", checked, replySubjectStatus);
  }

  try {
    openOptionsButton.addEventListener("click", openOptions);
  } catch (_error) {
    // Quick controls can still work if the options shortcut cannot be wired.
  }

  try {
    enabledCheckbox.addEventListener("change", handleEnabledChange);
    replyViewCheckbox.addEventListener("change", handleReplyViewChange);
    replySubjectCheckbox.addEventListener("change", handleReplySubjectChange);
    copyRulesCheckbox.addEventListener("change", handleCopyRulesChange);
  } catch (_error) {
    disableAllControls(t("status_settings_unavailable_short", "Settings unavailable"));
    return;
  }

  loadOptions();
})();
