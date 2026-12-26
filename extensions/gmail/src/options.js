(function initOptionsPage() {
  "use strict";

  const api = readGlobalProperty("Kosaji") || readGlobalProperty("KosajiInboxGuard");
  const guardStorage = readGlobalProperty("KosajiSenderRulesStorage");
  const copyRulesApi = readGlobalProperty("KosajiCopyRules") || readGlobalProperty("CopyRulesForGmail");
  const diagnosticsApi = readGlobalProperty("KosajiDiagnostics");
  const storageKey = readObjectProperty(api, "STORAGE_KEY");
  const form = safeGetElementById("options-form");
  const status = safeGetElementById("status");
  const saveButton = safeGetElementById("save");
  const resetButton = safeGetElementById("reset");
  const diagnosticsButton = safeGetElementById("copy-diagnostics");
  const diagnosticsStatus = safeGetElementById("diagnostics-status");
  const diagnosticsOutput = safeGetElementById("diagnostics-output");
  let lastSavedOptions = null;
  let statusTimer = null;
  let autoSaveTimer = null;
  let formRevision = 0;
  let savedFormRevision = 0;
  let settingsLoadRevision = 0;
  let externalReloadPending = false;
  let pendingExternalSettingsChange = null;
  let saveQueued = false;
  let writeInProgress = false;
  let managedFieldsLocked = false;
  let unavailable = false;
  let diagnosticsInProgress = false;
  const AUTO_SAVE_DELAY_MS = 2500;
  const MAX_LIST_RENDER_ITEMS = 1000;
  const MAX_LIST_RENDER_INPUT_CHARS = 4096;
  const MAX_LIST_INPUT_ITEMS = 1000;
  const MAX_LIST_INPUT_CHARS = 100000;
  const MAX_LIST_ITEM_CHARS = 1000;

  const booleanFields = [
    "enabled",
    "guardListShifts",
    "guardUntilPointerMovesAfterInsertion",
    "holdNewRowsUntilLoaded",
    "autoExpandQuotedText",
    "autoEditReplySubject",
    "confirmListDeletes",
    "confirmUnreadDeletes",
    "confirmStarredImportantDeletes",
    "confirmAttachmentDeletes",
    "requireSecondClickDeletes",
    "rapidDeleteGuard",
    "senderRulesEnabled"
  ];
  const numberFields = [
    "recentInsertionBlockMs",
    "recentRemovalBlockMs",
    "secondClickWindowMs",
    "rapidDeleteThreshold",
    "rapidDeleteWindowMs"
  ];
  const listFields = [
    "trustedSenders",
    "protectedSenders"
  ];
  const managedFields = booleanFields.concat(numberFields, listFields);
  const dependentFieldIds = [
    "enabled",
    "guardListShifts",
    "requireSecondClickDeletes",
    "rapidDeleteGuard",
    "senderRulesEnabled"
  ];

  function setStatus(message, persistent) {
    if (statusTimer) {
      try {
        clearTimeout(statusTimer);
      } catch (_error) {
        // A stale status timer should not block the next settings action.
      }

      statusTimer = null;
    }

    if (!setStatusText(message)) {
      return;
    }

    if (persistent) {
      return;
    }

    try {
      statusTimer = setTimeout(() => {
        try {
          if (readStatusText() === message) {
            setStatusText("");
          }
        } finally {
          statusTimer = null;
        }
      }, 2500);
    } catch (_error) {
      statusTimer = null;
    }
  }

  function setStatusText(message) {
    try {
      status.textContent = message;
      return true;
    } catch (_error) {
      return false;
    }
  }

  function readStatusText() {
    try {
      return status.textContent;
    } catch (_error) {
      return "";
    }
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

  function setDiagnosticsStatus(message) {
    if (!diagnosticsStatus) {
      return;
    }

    try {
      diagnosticsStatus.textContent = message;
    } catch (_error) {
      // Diagnostics remain available if the status element cannot be updated.
    }
  }

  function showDiagnosticsReport(report) {
    if (!diagnosticsOutput) {
      return false;
    }

    try {
      diagnosticsOutput.value = report;
      diagnosticsOutput.hidden = false;
      return true;
    } catch (_error) {
      return false;
    }
  }

  function setDiagnosticsButtonDisabled(disabled) {
    if (!diagnosticsButton) {
      return;
    }

    try {
      diagnosticsButton.disabled = disabled;
    } catch (_error) {
      // Duplicate clicks are still ignored by diagnosticsInProgress.
    }
  }

  async function handleCopyDiagnostics() {
    if (diagnosticsInProgress || !diagnosticsButton || !diagnosticsOutput) {
      return;
    }

    const collectReport = readObjectProperty(diagnosticsApi, "collectReport");
    const copyText = readObjectProperty(diagnosticsApi, "copyText");

    if (typeof collectReport !== "function" || typeof copyText !== "function") {
      setDiagnosticsStatus(t(
        "diagnostics_copy_failed",
        "Could not create diagnostic information. Review the text below and copy it manually."
      ));
      return;
    }

    diagnosticsInProgress = true;
    setDiagnosticsButtonDisabled(true);
    setDiagnosticsStatus(t("diagnostics_collecting", "Collecting diagnostic information..."));

    try {
      const report = await collectReport.call(diagnosticsApi, {
        chromeApi: readGlobalProperty("chrome"),
        guardApi: api,
        copyRulesApi
      });

      if (!showDiagnosticsReport(report)) {
        throw new Error("Diagnostic preview is unavailable.");
      }

      const copied = await copyText.call(
        diagnosticsApi,
        report,
        readGlobalProperty("navigator"),
        readGlobalProperty("document"),
        diagnosticsOutput
      );

      setDiagnosticsStatus(copied
        ? t("diagnostics_copied", "Diagnostic information copied.")
        : t(
          "diagnostics_copy_failed",
          "Could not copy automatically. Review the text below and copy it manually."
        ));
    } catch (_error) {
      setDiagnosticsStatus(t(
        "diagnostics_copy_failed",
        "Could not copy automatically. Review the text below and copy it manually."
      ));
    } finally {
      diagnosticsInProgress = false;
      setDiagnosticsButtonDisabled(false);
    }
  }

  function wireDiagnosticsButton() {
    if (!diagnosticsButton) {
      return;
    }

    try {
      diagnosticsButton.addEventListener("click", handleCopyDiagnostics);
    } catch (_error) {
      setDiagnosticsButtonDisabled(true);
      setDiagnosticsStatus(t(
        "diagnostics_copy_failed",
        "Could not create diagnostic information. Review the text below and copy it manually."
      ));
    }
  }

  function getElement(id) {
    return safeGetElementById(id);
  }

  function canUseStorage() {
    try {
      const storageSync = api && storageKey && globalThis.chrome && chrome.storage && chrome.storage.sync;
      return Boolean(storageSync && typeof storageSync.get === "function" && typeof storageSync.set === "function");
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

  function listToText(value) {
    if (!Array.isArray(value)) {
      return "";
    }

    const lines = [];
    let length = 0;

    try {
      length = Number(value.length) || 0;
    } catch (_error) {
      return "";
    }

    const limit = Math.min(Math.max(0, length), MAX_LIST_RENDER_ITEMS);

    for (let index = 0; index < limit; index += 1) {
      try {
        const text = normalizeRenderedListItem(value[index]);

        if (text) {
          lines.push(text);
        }
      } catch (_error) {
        // Keep rendering later saved rules if one entry cannot be stringified.
      }
    }

    return lines.join("\n");
  }

  function normalizeRenderedListItem(value) {
    return toBoundedTextInput(value, MAX_LIST_RENDER_INPUT_CHARS)
      .trim()
      .slice(0, MAX_LIST_ITEM_CHARS)
      .trim();
  }

  function toBoundedTextInput(value, maxChars) {
    const text = String(value || "");
    const limit = Math.max(0, Number(maxChars) || 0);

    if (!limit) {
      return "";
    }

    if (text.length <= limit) {
      return text;
    }

    const headLength = Math.ceil(limit * 0.75);
    const tailLength = Math.max(0, limit - headLength - 1);
    const tail = tailLength ? text.slice(-tailLength) : "";

    return `${text.slice(0, headLength)} ${tail}`;
  }

  function textToList(value) {
    const text = String(value || "").slice(0, MAX_LIST_INPUT_CHARS);
    const items = [];
    let start = 0;
    let segments = 0;

    for (let index = 0; index < text.length && segments < MAX_LIST_INPUT_ITEMS; index += 1) {
      const char = text[index];
      if (char === "\n" || char === "," || char === ";") {
        const end = char === "\n" && index > start && text[index - 1] === "\r" ? index - 1 : index;
        pushTrimmedListItem(items, text, start, end);
        start = index + 1;
        segments += 1;
      }
    }

    if (segments < MAX_LIST_INPUT_ITEMS) {
      pushTrimmedListItem(items, text, start, text.length);
    }

    return items;
  }

  function pushTrimmedListItem(items, text, start, end) {
    const item = text.slice(start, end).trim().slice(0, MAX_LIST_ITEM_CHARS).trim();
    if (item) {
      items.push(item);
    }
  }

  function readElementProperty(id, propertyName) {
    try {
      const element = getElement(id);
      return element ? element[propertyName] : undefined;
    } catch (_error) {
      return undefined;
    }
  }

  function readLastSavedField(id) {
    try {
      return lastSavedOptions ? lastSavedOptions[id] : undefined;
    } catch (_error) {
      return undefined;
    }
  }

  function readBooleanField(id) {
    const value = readElementProperty(id, "checked");
    return typeof value === "boolean" ? value : readLastSavedField(id);
  }

  function readCheckedControl(id) {
    const element = getElement(id);
    return Boolean(element && element.checked === true);
  }

  function readNumberField(id) {
    const value = readElementProperty(id, "value");

    if (value === undefined) {
      return readLastSavedField(id);
    }

    try {
      const text = String(value || "").trim();
      return text ? Number(text) : undefined;
    } catch (_error) {
      return readLastSavedField(id);
    }
  }

  function readListField(id) {
    const value = readElementProperty(id, "value");

    if (value === undefined) {
      return readLastSavedField(id);
    }

    try {
      return textToList(value);
    } catch (_error) {
      return readLastSavedField(id);
    }
  }

  function fillForm(options) {
    const merged = api.mergeOptions(options);

    booleanFields.forEach((field) => {
      getElement(field).checked = Boolean(merged[field]);
    });

    numberFields.forEach((field) => {
      getElement(field).value = String(merged[field]);
    });

    listFields.forEach((field) => {
      getElement(field).value = listToText(merged[field]);
    });

    updateDependentFields();
  }

  function mergeStoredOptions(options) {
    const migrate = readObjectProperty(api, "migrateStoredOptions");
    const migrated = typeof migrate === "function" ? migrate.call(api, options) : options;
    return api.mergeOptions(migrated);
  }

  function loadGuardOptions(callback) {
    const storageSync = chrome.storage.sync;
    const loadSharded = readObjectProperty(guardStorage, "load");
    if (typeof loadSharded === "function") {
      loadSharded.call(guardStorage, storageSync, chrome.runtime, callback);
      return;
    }
    try {
      storageSync.get(storageKey, (result) => {
        callback(
          hasRuntimeLastError() ? new Error("Could not load settings.") : null,
          result && result[storageKey],
        );
      });
    } catch (error) {
      callback(error);
    }
  }

  function saveGuardOptions(options, callback) {
    const storageSync = chrome.storage.sync;
    const saveSharded = readObjectProperty(guardStorage, "save");
    if (typeof saveSharded === "function") {
      // Sync can expose a new snapshot before its change event reaches this tab.
      const expected = JSON.stringify(lastSavedOptions);
      saveSharded.call(guardStorage, storageSync, chrome.runtime, options, (error) => {
        if (error?.code === "SENDER_RULES_CHANGED") {
          setWriteInProgress(false);
          pendingExternalSettingsChange = null;
          markExternalSettingsConflict();
          return;
        }
        callback(error);
      }, stored => JSON.stringify(mergeStoredOptions(stored)) === expected);
      return;
    }
    try {
      storageSync.set({ [storageKey]: options }, () => {
        callback(hasRuntimeLastError() ? new Error("Could not save settings.") : null);
      });
    } catch (error) {
      callback(error);
    }
  }

  function readForm() {
    const options = {};

    booleanFields.forEach((field) => {
      options[field] = readBooleanField(field);
    });

    numberFields.forEach((field) => {
      options[field] = readNumberField(field);
    });

    listFields.forEach((field) => {
      options[field] = readListField(field);
    });

    return api.mergeOptions(options);
  }

  function load() {
    const loadRevision = ++settingsLoadRevision;
    try {
      loadGuardOptions((error, storedOptions) => {
        try {
          if (unavailable || loadRevision !== settingsLoadRevision) return;
          if (error) {
            setUnavailable(t("status_could_not_load_settings", "Could not load settings."));
            return;
          }

          lastSavedOptions = mergeStoredOptions(storedOptions);
          savedFormRevision = formRevision;
          managedFields.forEach((field) => setDisabled(field, false));
          fillForm(lastSavedOptions);
          setElementDisabled(saveButton, false);
          setElementDisabled(resetButton, false);
        } catch (_error) {
          setUnavailable(t("status_could_not_load_settings", "Could not load settings."));
        }
      });
    } catch (_error) {
      setUnavailable(t("status_could_not_load_settings", "Could not load settings."));
    }
  }

  function hasPendingLocalChanges() {
    return formRevision !== savedFormRevision || saveQueued || Boolean(autoSaveTimer) || writeInProgress;
  }

  function markExternalSettingsConflict() {
    settingsLoadRevision += 1;
    externalReloadPending = false;
    setUnavailable(t(
      "status_settings_changed_elsewhere",
      "Settings changed in another tab. Reload this page before editing again."
    ));
  }

  function reloadExternalSettings(changes, afterWrite = false) {
    const loadRevision = ++settingsLoadRevision;
    const loadedFormRevision = formRevision;
    externalReloadPending = true;
    const apply = (error, storedOptions) => {
      if (unavailable || loadRevision !== settingsLoadRevision) return;
      externalReloadPending = false;
      if (error) {
        setUnavailable(t("status_settings_unavailable", "Settings unavailable."));
        return;
      }
      const incomingOptions = mergeStoredOptions(storedOptions);
      // Chrome also reports this page's own writes. Recheck deferred events
      // against storage so a later write from another page is not discarded.
      if (afterWrite && JSON.stringify(incomingOptions) === JSON.stringify(lastSavedOptions)) {
        if (hasPendingLocalChanges()) scheduleAutoSave(0);
        return;
      }
      if (formRevision !== loadedFormRevision || hasPendingLocalChanges()) {
        markExternalSettingsConflict();
        return;
      }
      if (!lastSavedOptions) {
        managedFields.forEach((field) => setDisabled(field, false));
        setElementDisabled(saveButton, false);
        setElementDisabled(resetButton, false);
      }
      lastSavedOptions = incomingOptions;
      fillForm(lastSavedOptions);
      savedFormRevision = formRevision;
      setStatus(t("status_settings_updated_elsewhere", "Settings updated from Chrome Sync."));
    };
    if (afterWrite || typeof readObjectProperty(guardStorage, "load") === "function") {
      loadGuardOptions(apply);
    } else {
      apply(null, changes[storageKey] && changes[storageKey].newValue);
    }
  }

  function flushPendingExternalSettingsChange() {
    const changes = pendingExternalSettingsChange;
    pendingExternalSettingsChange = null;
    if (!changes || unavailable) return false;
    clearAutoSaveTimer();
    reloadExternalSettings(changes, true);
    return true;
  }

  function wireExternalSettingsGuard() {
    const changeGuard = readGlobalProperty("KosajiStorageChangeGuard");
    const install = readObjectProperty(changeGuard, "install");
    if (typeof install !== "function") return;

    install.call(changeGuard, {
      storage: chrome.storage,
      isRelevant(changes, areaName) {
        if (areaName !== "sync" || !changes) return false;
        const isRelevantChange = readObjectProperty(guardStorage, "isRelevantChange");
        return typeof isRelevantChange === "function"
          ? isRelevantChange.call(guardStorage, changes)
          : Object.prototype.hasOwnProperty.call(changes, storageKey);
      },
      shouldIgnore(changes) {
        if (writeInProgress) pendingExternalSettingsChange = changes;
        return writeInProgress;
      },
      hasLocalChanges: hasPendingLocalChanges,
      onConflict: markExternalSettingsConflict,
      onExternalChange(changes) {
        reloadExternalSettings(changes);
      },
      onError() {
        setUnavailable(t("status_settings_unavailable", "Settings unavailable."));
      }
    });
  }

  function setElementDisabled(element, disabled) {
    if (!element) {
      return;
    }

    try {
      element.disabled = disabled;
    } catch (_error) {
      return;
    }

    let label = null;

    try {
      label = typeof element.closest === "function" ? element.closest("label") : null;
    } catch (_error) {
      label = null;
    }

    if (label && label.classList && typeof label.classList.toggle === "function") {
      try {
        label.classList.toggle("is-disabled", disabled);
      } catch (_error) {
        // Label styling is helpful, but must not block disabling the control.
      }
    }
  }

  function setDisabled(id, disabled) {
    setElementDisabled(getElement(id), disabled);
  }

  function setUnavailable(message) {
    unavailable = true;
    clearAutoSaveTimer();
    saveQueued = false;
    managedFields.forEach((field) => setDisabled(field, true));
    setElementDisabled(saveButton, true);
    setElementDisabled(resetButton, true);
    setStatus(message, true);
  }

  function setWriteInProgress(inProgress, lockManagedFields = false) {
    writeInProgress = inProgress;
    managedFieldsLocked = inProgress && lockManagedFields;
    setElementDisabled(saveButton, inProgress);
    setElementDisabled(resetButton, inProgress);

    if (managedFieldsLocked) {
      managedFields.forEach((field) => setDisabled(field, true));
    } else if (!inProgress) {
      managedFields.forEach((field) => setDisabled(field, false));
      updateDependentFields();
    }
  }

  function restoreAfterWriteFailure(message) {
    try {
      setWriteInProgress(false);
      saveQueued = false;
      setStatus(message, true);
      flushPendingExternalSettingsChange();
    } catch (_error) {
      setUnavailable(message);
    }
  }

  function updateDependentFields() {
    if (unavailable) {
      return;
    }

    const enabled = readCheckedControl("enabled");
    const guardListShiftsEnabled = readCheckedControl("guardListShifts");
    const secondClickEnabled = readCheckedControl("requireSecondClickDeletes");
    const rapidDeleteEnabled = readCheckedControl("rapidDeleteGuard");
    const senderRulesEnabled = readCheckedControl("senderRulesEnabled");

    [
      "guardListShifts",
      "holdNewRowsUntilLoaded",
      "confirmListDeletes",
      "confirmUnreadDeletes",
      "confirmStarredImportantDeletes",
      "confirmAttachmentDeletes",
      "requireSecondClickDeletes",
      "rapidDeleteGuard",
      "senderRulesEnabled"
    ].forEach((id) => setDisabled(id, !enabled));

    setDisabled(
      "guardUntilPointerMovesAfterInsertion",
      !enabled || !guardListShiftsEnabled
    );
    setDisabled("secondClickWindowMs", !enabled || !secondClickEnabled);
    setDisabled("rapidDeleteThreshold", !enabled || !rapidDeleteEnabled);
    setDisabled("rapidDeleteWindowMs", !enabled || !rapidDeleteEnabled);
    setDisabled("trustedSenders", !enabled || !senderRulesEnabled);
    setDisabled("protectedSenders", !enabled || !senderRulesEnabled);
  }

  function handleDependentFieldsChange() {
    try {
      updateDependentFields();
    } catch (_error) {
      setUnavailable(t("status_settings_unavailable", "Settings unavailable."));
    }
  }

  function clearAutoSaveTimer() {
    if (!autoSaveTimer) {
      return;
    }

    try {
      clearTimeout(autoSaveTimer);
    } catch (_error) {
      // A stale timer should not prevent the latest edit from being saved.
    }

    autoSaveTimer = null;
  }

  function scheduleAutoSave(delay = AUTO_SAVE_DELAY_MS) {
    if (unavailable || !lastSavedOptions) {
      return;
    }

    clearAutoSaveTimer();
    saveQueued = true;
    setStatus(t("status_saving_settings", "Saving settings..."), true);

    try {
      autoSaveTimer = setTimeout(() => {
        autoSaveTimer = null;
        saveNow();
      }, Math.max(0, Number(delay) || 0));
    } catch (_error) {
      autoSaveTimer = null;
      saveNow();
    }
  }

  function autoSaveDelayForEvent(event) {
    try {
      const target = event && event.target;
      const type = String(target && target.type || "").toLowerCase();
      const tagName = String(target && target.tagName || "").toLowerCase();
      return type === "checkbox" || type === "radio" || tagName === "select"
        ? 0
        : AUTO_SAVE_DELAY_MS;
    } catch (_error) {
      return AUTO_SAVE_DELAY_MS;
    }
  }

  function handleFormChanged(event) {
    formRevision += 1;
    scheduleAutoSave(autoSaveDelayForEvent(event));
  }

  function warnBeforeUnload(event) {
    if (
      formRevision === savedFormRevision &&
      !saveQueued &&
      !autoSaveTimer &&
      !writeInProgress
    ) {
      return;
    }

    try {
      if (event && typeof event.preventDefault === "function") {
        event.preventDefault();
      }
      if (event) {
        event.returnValue = "";
      }
    } catch (_error) {
      // The browser may decline to show a navigation warning.
    }
  }

  function wireBeforeUnloadWarning() {
    const addEventListener = readGlobalProperty("addEventListener");

    if (typeof addEventListener !== "function") {
      return;
    }

    try {
      addEventListener.call(globalThis, "beforeunload", warnBeforeUnload);
    } catch (_error) {
      // Auto-save remains available if navigation warnings cannot be installed.
    }
  }

  function preventFormSubmit(event) {
    try {
      if (event && typeof event.preventDefault === "function") {
        event.preventDefault();
        return true;
      }
    } catch (_error) {
      // Fall through to disabling writes below.
    }

    setUnavailable(t("status_settings_unavailable", "Settings unavailable."));
    return false;
  }

  wireDiagnosticsButton();

  if (!form || !status || !saveButton || !resetButton) {
    return;
  }

  if (!canUseStorage()) {
    setUnavailable(t("status_settings_unavailable", "Settings unavailable."));
    return;
  }

  function handleSubmit(event) {
    if (!preventFormSubmit(event)) {
      return;
    }

    clearAutoSaveTimer();

    if (writeInProgress) {
      return;
    }

    saveQueued = true;
    saveNow();
  }

  function saveNow() {
    if (unavailable || !lastSavedOptions) {
      return;
    }

    if (writeInProgress || externalReloadPending) {
      saveQueued = true;
      return;
    }

    saveQueued = false;
    const savedRevision = formRevision;
    setWriteInProgress(true);
    setStatus(t("status_saving_settings", "Saving settings..."), true);

    try {
      const savedOptions = readForm();

      saveGuardOptions(savedOptions, (error) => {
        try {
          if (error) {
            restoreAfterWriteFailure(t("status_could_not_save_settings", "Could not save settings."));
            return;
          }

          setWriteInProgress(false);
          lastSavedOptions = savedOptions;
          savedFormRevision = savedRevision;
          const hasNewerChanges = saveQueued || formRevision !== savedRevision;

          if (!hasNewerChanges) {
            fillForm(savedOptions);
          }

          setStatus(t("status_saved", "Saved."));

          if (!flushPendingExternalSettingsChange() && hasNewerChanges) {
            scheduleAutoSave(0);
          }
        } catch (_error) {
          setUnavailable(t("status_could_not_apply_saved_settings", "Could not apply saved settings."));
        }
      });
    } catch (_error) {
      restoreAfterWriteFailure(t("status_could_not_save_settings", "Could not save settings."));
    }
  }

  function handleReset() {
    if (writeInProgress || externalReloadPending || unavailable || !lastSavedOptions) {
      return;
    }

    clearAutoSaveTimer();
    saveQueued = false;
    setWriteInProgress(true, true);
    setStatus(t("status_restoring_defaults", "Restoring defaults..."));

    try {
      const defaultOptions = api.mergeOptions(api.DEFAULT_OPTIONS);

      saveGuardOptions(defaultOptions, (error) => {
        try {
          if (error) {
            restoreAfterWriteFailure(t("status_could_not_reset_settings", "Could not reset settings."));
            return;
          }

          setWriteInProgress(false);
          fillForm(defaultOptions);
          lastSavedOptions = defaultOptions;
          savedFormRevision = formRevision;
          setStatus(t("status_defaults_restored", "Defaults restored."));
          flushPendingExternalSettingsChange();
        } catch (_error) {
          setUnavailable(t("status_could_not_apply_reset_settings", "Could not apply reset settings."));
        }
      });
    } catch (_error) {
      restoreAfterWriteFailure(t("status_could_not_reset_settings", "Could not reset settings."));
    }
  }

  setElementDisabled(saveButton, true);
  setElementDisabled(resetButton, true);
  managedFields.forEach((field) => setDisabled(field, true));

  try {
    form.addEventListener("submit", handleSubmit);
    form.addEventListener("input", handleFormChanged);
    form.addEventListener("change", handleFormChanged);
    resetButton.addEventListener("click", handleReset);
    dependentFieldIds.forEach((id) => {
      getElement(id).addEventListener("change", handleDependentFieldsChange);
    });
    wireBeforeUnloadWarning();
    wireExternalSettingsGuard();
  } catch (_error) {
    setUnavailable(t("status_settings_unavailable", "Settings unavailable."));
    return;
  }

  load();
})();
