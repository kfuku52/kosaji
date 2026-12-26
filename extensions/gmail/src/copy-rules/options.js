(() => {
  "use strict";

  const {
    SETTINGS_KEY,
    MAX_RULES,
    DEFAULT_SETTINGS,
    cloneSettings,
    createId,
    emailComparisonKey,
    isEmail,
    jsonByteLength,
    normalizeBoolean,
    normalizeEmail,
    normalizeEmailInput,
    normalizeSettings
  } = globalThis.KosajiCopyRules || globalThis.CopyRulesForGmail;

  const { settingsSignature, settingsStorageBudget, isAutoSaveCandidate, reconcileAutoSaveState, sanitizeSettings, prepareAutoSaveSettings } = globalThis.KosajiCopyRulesEditorModel;

  const elements = {};
  const RESET_CONFIRMATION_MS = 6000;
  const CONFLICT_CONFIRMATION_MS = 6000;
  const AUTO_SAVE_DELAY_MS = 2500;
  const SYNC_STORAGE_SOFT_LIMIT_BYTES = 7600;
  const IMPORT_FILE_MAX_BYTES = 65536;
  let settings = cloneSettings(DEFAULT_SETTINGS);
  let savedSettingsSignature = "";
  let dirty = false;
  let externalSettingsConflict = false;
  let writeInProgress = false;
  let formControlsLocked = false;
  let autoSaveTimer = 0;
  let autoSaveQueued = false;
  let pendingStorageChange = null;
  let settingsRevision = 0;
  let resetConfirmationArmed = false;
  let resetConfirmationTimer = 0;
  let resetConfirmationApprovedSignature = "";
  let conflictSaveConfirmationArmed = false;
  let conflictSaveConfirmationTimer = 0;
  let conflictSaveApprovedSignature = "";
  let conflictImportConfirmationArmed = false;
  let conflictImportConfirmationTimer = 0;
  let conflictImportApprovedSignature = "";
  let importRequestSignature = "";
  let statusMessageId = 0;

  document.addEventListener("DOMContentLoaded", init);

  function t(messageName, fallback, substitutions) {
    try {
      const i18n = globalThis.KosajiI18n;
      return i18n && typeof i18n.t === "function"
        ? i18n.t(messageName, substitutions, fallback)
        : fallback;
    } catch (error) {
      return fallback;
    }
  }

  function localizeSubtree(root) {
    try {
      const i18n = globalThis.KosajiI18n;
      if (i18n && typeof i18n.localizeDocument === "function") {
        i18n.localizeDocument(root);
      }
    } catch (error) {
      // The English template remains usable if localization is unavailable.
    }
  }

  async function init() {
    elements.enabled = document.getElementById("copy-rules-enabled");
    elements.guardBeforeSend = document.getElementById("copy-rules-guard-before-send");
    elements.showStatus = document.getElementById("copy-rules-show-status");
    elements.rules = document.getElementById("copy-rules-list");
    elements.emptyState = document.getElementById("copy-rules-empty-state");
    elements.ruleLimit = document.getElementById("copy-rules-rule-limit");
    elements.template = document.getElementById("copy-rules-rule-template");
    elements.status = document.getElementById("copy-rules-status");
    elements.addRule = document.getElementById("copy-rules-add-rule");
    elements.save = document.getElementById("copy-rules-save");
    elements.export = document.getElementById("copy-rules-export");
    elements.import = document.getElementById("copy-rules-import");
    elements.importFile = document.getElementById("copy-rules-import-file");
    elements.reset = document.getElementById("copy-rules-reset");
    elements.dirtyIndicator = document.getElementById("copy-rules-dirty-indicator");
    setWriteInProgress(true);
    chrome.storage.onChanged.addListener(handleStorageChanged);

    try {
      settings = await loadSettings();
    } catch (error) {
      settings = cloneSettings(DEFAULT_SETTINGS);
      showStatus(loadFailedStatus(error), true);
    }
    rememberSavedSettings();
    render();
    window.addEventListener("beforeunload", warnBeforeUnload);

    elements.enabled.addEventListener("change", () => {
      clearResetConfirmation();
      clearConflictConfirmations();
      settings.enabled = elements.enabled.checked;
      updateDirtyState();
    });
    elements.guardBeforeSend.addEventListener("change", () => {
      clearResetConfirmation();
      clearConflictConfirmations();
      settings.guardBeforeSend = elements.guardBeforeSend.checked;
      updateDirtyState();
    });
    elements.showStatus.addEventListener("change", () => {
      clearResetConfirmation();
      clearConflictConfirmations();
      settings.showStatus = elements.showStatus.checked;
      updateDirtyState();
    });
    elements.addRule.addEventListener("click", addRule);
    elements.save.addEventListener("click", saveSettings);
    elements.export.addEventListener("click", exportSettings);
    elements.import.addEventListener("click", requestImport);
    elements.importFile.addEventListener("change", importSettings);
    elements.reset.addEventListener("click", resetSettings);
    setWriteInProgress(false);
  }

  function loadSettings() {
    return loadSettingsFrom(chrome.storage.sync, chrome.runtime);
  }

  function loadSettingsFrom(storageSync, runtime) {
    return new Promise((resolve, reject) => {
      try {
        storageSync.get({ [SETTINGS_KEY]: DEFAULT_SETTINGS }, (items) => {
          const error = runtimeLastError(runtime);
          if (error) {
            reject(lastErrorAsError(error));
            return;
          }

          resolve(normalizeSettings(items && items[SETTINGS_KEY]));
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function render() {
    elements.enabled.checked = settings.enabled;
    elements.guardBeforeSend.checked = settings.guardBeforeSend;
    elements.showStatus.checked = settings.showStatus;
    elements.rules.replaceChildren();

    for (const rule of settings.rules) {
      elements.rules.appendChild(renderRule(rule));
    }

    elements.emptyState.classList.toggle("is-visible", settings.rules.length === 0);
    elements.ruleLimit.textContent = t(
      "copy_rules_limit_status",
      `${settings.rules.length} / ${MAX_RULES} rules`,
      [String(settings.rules.length), String(MAX_RULES)]
    );
    elements.ruleLimit.classList.toggle("is-visible", settings.rules.length > 0);
    syncFormControlStates();
    syncActionStates();
  }

  function renderRule(rule) {
    const node = elements.template.content.firstElementChild.cloneNode(true);
    localizeSubtree(node);
    const mode = node.querySelector('[data-field="mode"]');
    const accountEmail = node.querySelector('[data-field="account-email"]');
    const recipientType = node.querySelector('[data-field="recipient-type"]');
    const recipient = node.querySelector('[data-field="recipient"]');
    const enabled = node.querySelector('[data-field="enabled"]');
    const remove = node.querySelector('[data-action="remove"]');
    const error = node.querySelector('[data-field="error"]');
    const accountError = node.querySelector('[data-field="account-error"]');
    const errorId = `rule-error-${rule.id}`;
    const accountErrorId = `rule-account-error-${rule.id}`;

    node.dataset.ruleId = rule.id;
    error.id = errorId;
    accountError.id = accountErrorId;
    recipient.setAttribute("aria-describedby", errorId);
    accountEmail.setAttribute("aria-describedby", accountErrorId);

    mode.value = rule.mode;
    accountEmail.value = rule.accountEmail || "";
    recipientType.value = rule.recipientType === "self" ? "self" : "email";
    recipient.value = rule.recipient;
    enabled.checked = rule.enabled;
    syncRecipientTypeState(node, rule, recipientType, recipient, remove);

    mode.addEventListener("change", () => {
      clearResetConfirmation();
      clearConflictConfirmations();
      rule.mode = mode.value === "cc" ? "cc" : "bcc";
      updateDirtyState();
    });
    accountEmail.addEventListener("input", () => {
      clearResetConfirmation();
      clearConflictConfirmations();
      setRuleAccountEmail(rule, accountEmail.value.trim());
      clearRuleError(node);
      updateDirtyState();
    });
    accountEmail.addEventListener("blur", () => {
      const normalizedAccountEmail = normalizeAccountEmailFieldValue(accountEmail.value);
      if (normalizedAccountEmail === accountEmail.value) {
        return;
      }

      clearResetConfirmation();
      clearConflictConfirmations();
      accountEmail.value = normalizedAccountEmail;
      setRuleAccountEmail(rule, normalizedAccountEmail);
      clearRuleError(node);
      updateDirtyState();
    });
    recipientType.addEventListener("change", () => {
      clearResetConfirmation();
      clearConflictConfirmations();
      setRuleRecipientType(rule, recipientType.value);
      if (rule.recipientType === "self") {
        recipient.value = "";
      }
      syncRecipientTypeState(node, rule, recipientType, recipient, remove);
      clearRuleError(node);
      updateDirtyState();
    });
    recipient.addEventListener("input", () => {
      clearResetConfirmation();
      clearConflictConfirmations();
      rule.recipient = recipient.value.trim();
      updateRemoveButtonLabel(remove, rule.recipient, rule.recipientType);
      clearRuleError(node);
      updateDirtyState();
    });
    recipient.addEventListener("blur", () => {
      const normalizedRecipient = normalizeRecipientFieldValue(recipient.value);
      if (normalizedRecipient === recipient.value) {
        return;
      }

      clearResetConfirmation();
      clearConflictConfirmations();
      recipient.value = normalizedRecipient;
      rule.recipient = normalizedRecipient;
      updateRemoveButtonLabel(remove, rule.recipient, rule.recipientType);
      clearRuleError(node);
      updateDirtyState();
    });
    enabled.addEventListener("change", () => {
      clearResetConfirmation();
      clearConflictConfirmations();
      rule.enabled = enabled.checked;
      updateDirtyState();
    });
    remove.addEventListener("click", () => {
      clearResetConfirmation();
      clearConflictConfirmations();
      settings.rules = settings.rules.filter((item) => item.id !== rule.id);
      render();
      updateDirtyState();
    });

    return node;
  }

  function addRule() {
    clearResetConfirmation();
    clearConflictConfirmations();

    if (settings.rules.length >= MAX_RULES) {
      showStatus(t(
        "copy_rules_limit_reached",
        `Rule limit reached. Keep ${MAX_RULES} or fewer rules.`,
        [String(MAX_RULES)]
      ), true);
      return;
    }

    const rule = {
      id: createId(),
      enabled: true,
      mode: "bcc",
      recipient: ""
    };
    settings.rules.push(rule);
    render();
    focusRuleRecipient(rule.id);
    updateDirtyState();
  }

  async function saveSettings() {
    if (writeInProgress) {
      return;
    }

    clearAutoSave();
    clearResetConfirmation();
    clearConflictImportConfirmation();
    clearRuleErrors();
    const result = prepareAutoSaveSettings(settings);
    if (result.invalid.length) {
      clearConflictConfirmations();
      markInvalidRules(result.invalid, result.invalidFields);
      showStatus(saveInvalidStatus(result.invalid.length), true);
      return;
    }
    const budget = settingsStorageBudget(result.settings);
    if (budget.tooLarge) {
      clearConflictConfirmations();
      showStorageBudgetError(budget);
      return;
    }
    if (externalSettingsConflict && !conflictSaveConfirmationArmed) {
      armConflictSaveConfirmation();
      return;
    }
    if (!isSaveConflictConfirmationCurrent(
      externalSettingsConflict,
      conflictSaveApprovedSignature,
      savedSettingsSignature
    )) {
      clearConflictSaveConfirmation();
      showStatus(t(
        "copy_rules_save_conflict_changed_again",
        "Saved settings changed again. Click Save and Confirm Save again."
      ), true);
      return;
    }

    try {
      clearConflictConfirmations();
      setWriteInProgress(true);
      await persistSettings(result.settings);
      showStatus(savedOrImportedStatus("Saved", result.cleanup));
    } catch (error) {
      const message = errorMessage(error);
      showStatus(t("copy_rules_save_failed", `Could not save settings: ${message}`, [message]), true);
    } finally {
      setWriteInProgress(false);
    }
  }

  function exportSettings() {
    clearResetConfirmation();
    clearConflictConfirmations();
    clearRuleErrors();
    // Keep incomplete rows while auto-saving. Removing an empty row here would
    // leave its rendered controls pointing at a rule that is no longer in the
    // settings model, so later edits could appear saved while being discarded.
    const result = prepareAutoSaveSettings(settings);
    if (result.invalid.length) {
      markInvalidRules(result.invalid, result.invalidFields);
      showStatus(exportInvalidStatus(result.invalid.length), true);
      return;
    }
    const budget = settingsStorageBudget(result.settings);
    if (budget.tooLarge) {
      showStorageBudgetError(budget, t("copy_rules_export_failed_prefix", "Could not export settings."));
      return;
    }

    try {
      downloadSettingsJson(result.settings);
      showStatus(exportedStatus(result.cleanup));
    } catch (error) {
      showStatus(exportFailedStatus(error), true);
    }
  }

  function requestImport() {
    if (writeInProgress) {
      return;
    }

    clearResetConfirmation();
    clearConflictSaveConfirmation();

    if (externalSettingsConflict && !conflictImportConfirmationArmed) {
      clearConflictImportApproval();
      armConflictImportConfirmation();
      return;
    }

    rememberConflictImportApproval();
    clearConflictImportConfirmation();
    rememberImportRequestSignature();
    try {
      elements.importFile.click();
    } catch (error) {
      clearImportRequestSignature();
      clearConflictImportApproval();
      showStatus(importPickerFailedStatus(error), true);
    }
  }

  async function importSettings() {
    const file = elements.importFile.files && elements.importFile.files[0];
    elements.importFile.value = "";

    if (!file) {
      clearImportRequestSignature();
      return;
    }

    if (writeInProgress) {
      clearImportRequestSignature();
      return;
    }

    clearAutoSave();
    const importRequestCurrent = isImportRequestCurrent(importRequestSignature, savedSettingsSignature);
    const importApprovalCurrent = isImportConflictApprovalCurrent(
      externalSettingsConflict,
      conflictImportApprovedSignature,
      savedSettingsSignature
    );
    clearImportRequestSignature();
    clearResetConfirmation();
    clearConflictConfirmations();
    if (!importRequestCurrent) {
      showStatus(t(
        "copy_rules_import_changed_before_selection",
        "Saved settings changed before the file was selected. Click Import again."
      ), true);
      return;
    }
    if (!importApprovalCurrent) {
      showStatus(t(
        "copy_rules_import_conflict_changed_again",
        "Saved settings changed again. Click Import and Confirm Import again."
      ), true);
      return;
    }
    if (isImportFileTooLarge(file)) {
      showStatus(t(
        "copy_rules_import_file_too_large",
        `Import failed. Settings file is too large (${file.size} / ${IMPORT_FILE_MAX_BYTES} bytes).`,
        [String(file.size), String(IMPORT_FILE_MAX_BYTES)]
      ), true);
      return;
    }

    try {
      setWriteInProgress(true);
      const beforeRead = savedSettingsSignature;
      const source = await readFileAsText(file);
      // Storage events are deferred while the picker result is being read.
      applyStorageChange(takePendingStorageChange());
      if (savedSettingsSignature !== beforeRead) {
        showStatus(t(
          "copy_rules_import_changed_during_read",
          "Saved settings changed while reading the file. Review them and import again."
        ), true);
        return;
      }
      const imported = parseSettingsJson(source);
      const result = sanitizeSettings(imported);

      if (result.invalid.length) {
        showStatus(importInvalidStatus(result.invalid.length), true);
        return;
      }
      const budget = settingsStorageBudget(result.settings);
      if (budget.tooLarge) {
        showStorageBudgetError(budget, t("copy_rules_import_failed_prefix", "Import failed."));
        return;
      }

      await persistSettings(result.settings);
      showStatus(savedOrImportedStatus("Imported", result.cleanup));
    } catch (error) {
      const message = errorMessage(error);
      showStatus(t("copy_rules_import_failed", `Import failed: ${message}`, [message]), true);
    } finally {
      setWriteInProgress(false);
    }
  }

  async function resetSettings() {
    if (writeInProgress) {
      return;
    }

    clearAutoSave();
    if (!resetConfirmationArmed) {
      clearConflictConfirmations();
      armResetConfirmation();
      return;
    }
    if (!isResetConfirmationCurrent(resetConfirmationApprovedSignature, savedSettingsSignature)) {
      clearResetConfirmation();
      showStatus(t(
        "copy_rules_reset_conflict_changed_again",
        "Saved settings changed again. Click Reset and Confirm Reset again."
      ), true);
      return;
    }

    try {
      clearResetConfirmation();
      setWriteInProgress(true);
      await persistSettings(cloneSettings(DEFAULT_SETTINGS));
      showStatus(t("copy_rules_reset_complete", "Reset."));
    } catch (error) {
      const message = errorMessage(error);
      showStatus(t("copy_rules_reset_failed", `Could not reset settings: ${message}`, [message]), true);
    } finally {
      setWriteInProgress(false);
    }
  }

  function armResetConfirmation() {
    safeClearTimeout(resetConfirmationTimer);
    resetConfirmationArmed = true;
    resetConfirmationApprovedSignature = savedSettingsSignature;
    elements.reset.textContent = t("button_confirm_reset", "Confirm Reset");
    elements.reset.classList.add("is-danger");
    showStatus(t(
      "copy_rules_confirm_reset_instruction",
      "Click Confirm Reset to clear all rules and restore defaults."
    ), true);
    resetConfirmationTimer = safeSetTimeout(clearResetConfirmation, RESET_CONFIRMATION_MS);
  }

  function clearResetConfirmation() {
    if (!resetConfirmationArmed && !resetConfirmationTimer) {
      return;
    }

    resetConfirmationArmed = false;
    resetConfirmationApprovedSignature = "";
    safeClearTimeout(resetConfirmationTimer);
    resetConfirmationTimer = 0;
    elements.reset.textContent = t("button_reset", "Reset");
    elements.reset.classList.remove("is-danger");
  }

  function armConflictSaveConfirmation() {
    safeClearTimeout(conflictSaveConfirmationTimer);
    conflictSaveConfirmationArmed = true;
    conflictSaveApprovedSignature = savedSettingsSignature;
    elements.save.textContent = t("button_confirm_save", "Confirm Save");
    elements.save.classList.add("is-warning");
    showStatus(t(
      "copy_rules_confirm_save_instruction",
      "Saved settings changed in another window. Click Confirm Save to overwrite them."
    ), true);
    conflictSaveConfirmationTimer = safeSetTimeout(clearConflictSaveConfirmation, CONFLICT_CONFIRMATION_MS);
  }

  function clearConflictSaveConfirmation() {
    if (!conflictSaveConfirmationArmed && !conflictSaveConfirmationTimer) {
      return;
    }

    conflictSaveConfirmationArmed = false;
    conflictSaveApprovedSignature = "";
    safeClearTimeout(conflictSaveConfirmationTimer);
    conflictSaveConfirmationTimer = 0;
    elements.save.textContent = t("button_save", "Save");
    elements.save.classList.remove("is-warning");
  }

  function armConflictImportConfirmation() {
    safeClearTimeout(conflictImportConfirmationTimer);
    clearConflictImportApproval();
    conflictImportConfirmationArmed = true;
    elements.import.textContent = t("button_confirm_import", "Confirm Import");
    elements.import.classList.add("is-warning");
    showStatus(t(
      "copy_rules_confirm_import_instruction",
      "Saved settings changed in another window. Click Confirm Import to choose a file and overwrite them."
    ), true);
    conflictImportConfirmationTimer = safeSetTimeout(clearConflictImportConfirmation, CONFLICT_CONFIRMATION_MS);
  }

  function clearConflictImportConfirmation() {
    if (!conflictImportConfirmationArmed && !conflictImportConfirmationTimer) {
      return;
    }

    conflictImportConfirmationArmed = false;
    safeClearTimeout(conflictImportConfirmationTimer);
    conflictImportConfirmationTimer = 0;
    elements.import.textContent = t("button_import", "Import");
    elements.import.classList.remove("is-warning");
  }

  function clearConflictConfirmations() {
    clearConflictSaveConfirmation();
    clearConflictImportConfirmation();
    clearConflictImportApproval();
  }

  function rememberConflictImportApproval() {
    conflictImportApprovedSignature = externalSettingsConflict ? savedSettingsSignature : "";
  }

  function clearConflictImportApproval() {
    conflictImportApprovedSignature = "";
  }

  function rememberImportRequestSignature() {
    importRequestSignature = savedSettingsSignature;
  }

  function clearImportRequestSignature() {
    importRequestSignature = "";
  }

  function isImportRequestCurrent(requestSignature, currentSavedSignature) {
    return Boolean(requestSignature) && requestSignature === currentSavedSignature;
  }

  function isImportFileTooLarge(file) {
    const size = Number(file && file.size);
    return Number.isFinite(size) && size > IMPORT_FILE_MAX_BYTES;
  }

  function isImportConflictApprovalCurrent(hasExternalConflict, approvedSignature, currentSavedSignature) {
    return isConflictApprovalCurrent(hasExternalConflict, approvedSignature, currentSavedSignature);
  }

  function isSaveConflictConfirmationCurrent(hasExternalConflict, approvedSignature, currentSavedSignature) {
    return isConflictApprovalCurrent(hasExternalConflict, approvedSignature, currentSavedSignature);
  }

  function isResetConfirmationCurrent(approvedSignature, currentSavedSignature) {
    return Boolean(approvedSignature) && approvedSignature === currentSavedSignature;
  }

  function isConflictApprovalCurrent(hasExternalConflict, approvedSignature, currentSavedSignature) {
    return !hasExternalConflict || approvedSignature === currentSavedSignature;
  }

  function setWriteInProgress(isInProgress, lockFormControls = isInProgress) {
    writeInProgress = isInProgress;
    formControlsLocked = isInProgress && lockFormControls;
    syncFormControlStates();
    syncActionStates();

    if (!writeInProgress) {
      flushPendingStorageChange();
    }
  }

  async function persistSettings(nextSettings) {
    await saveToStorage(nextSettings);
    settings = nextSettings;
    rememberSavedSettings();
    render();
  }

  function rememberSavedSettings() {
    savedSettingsSignature = settingsSignature(settings);
    externalSettingsConflict = false;
    clearAutoSave();
    clearConflictConfirmations();
    setDirtyState(false);
  }

  function updateDirtyState() {
    settingsRevision += 1;
    const isDirty = settingsSignature(settings) !== savedSettingsSignature;
    setDirtyState(isDirty);

    if (isDirty) {
      scheduleAutoSave();
    } else {
      clearAutoSave();
    }
  }

  function setDirtyState(isDirty) {
    dirty = isDirty;
    if (!dirty) {
      externalSettingsConflict = false;
      clearConflictConfirmations();
    }
    syncActionStates();
  }

  function scheduleAutoSave(delay = AUTO_SAVE_DELAY_MS) {
    if (!dirty || externalSettingsConflict) {
      return;
    }

    clearAutoSaveTimer();
    autoSaveQueued = true;
    autoSaveTimer = safeSetTimeout(() => {
      autoSaveTimer = 0;
      void autoSaveSettings();
    }, Math.max(0, Number(delay) || 0));

    if (!autoSaveTimer) {
      void autoSaveSettings();
    }
  }

  function clearAutoSaveTimer() {
    safeClearTimeout(autoSaveTimer);
    autoSaveTimer = 0;
  }

  function clearAutoSave() {
    clearAutoSaveTimer();
    autoSaveQueued = false;
  }

  async function autoSaveSettings() {
    if (!dirty || externalSettingsConflict) {
      autoSaveQueued = false;
      return;
    }

    if (writeInProgress) {
      autoSaveQueued = true;
      return;
    }

    const result = sanitizeSettings(settings);
    if (!isAutoSaveCandidate(result)) {
      autoSaveQueued = false;
      return;
    }

    const budget = settingsStorageBudget(result.settings);
    if (budget.tooLarge) {
      autoSaveQueued = false;
      showStorageBudgetError(budget);
      return;
    }

    const savedRevision = settingsRevision;
    autoSaveQueued = false;

    try {
      setWriteInProgress(true, false);
      showStatus(t("status_saving_settings", "Saving settings..."));
      await saveToStorage(result.settings);
      const reconciled = reconcileAutoSaveState(settings, result.settings);
      settings = reconciled.settings;
      savedSettingsSignature = reconciled.savedSettingsSignature;
      externalSettingsConflict = false;
      setDirtyState(reconciled.dirty);

      showStatus(t("status_saved", "Saved."));
    } catch (error) {
      const message = errorMessage(error);
      showStatus(t("copy_rules_save_failed", `Could not save settings: ${message}`, [message]), true);
    } finally {
      setWriteInProgress(false);

      if (dirty && !externalSettingsConflict && (autoSaveQueued || settingsRevision !== savedRevision)) {
        scheduleAutoSave(0);
      }
    }
  }

  function syncActionStates() {
    elements.save.disabled = writeInProgress || !dirty;
    elements.export.disabled = writeInProgress;
    elements.import.disabled = writeInProgress;
    elements.reset.disabled = writeInProgress;
    elements.addRule.disabled = writeInProgress || settings.rules.length >= MAX_RULES;
    setTextIfChanged(elements.dirtyIndicator, dirtyIndicatorText(dirty, externalSettingsConflict));
    elements.dirtyIndicator.classList.toggle("is-warning", dirty && externalSettingsConflict);
  }

  function syncFormControlStates() {
    elements.enabled.disabled = formControlsLocked;
    elements.guardBeforeSend.disabled = formControlsLocked;
    elements.showStatus.disabled = formControlsLocked;
    elements.importFile.disabled = formControlsLocked;

    for (const control of safeQuerySelectorAll(elements.rules, "input, select, button")) {
      control.disabled = formControlsLocked;
    }

    for (const row of safeQuerySelectorAll(elements.rules, "[data-rule-id]")) {
      const recipientType = findRuleField(row, '[data-field="recipient-type"]');
      const recipient = findRuleField(row, '[data-field="recipient"]');
      if (recipient && recipientType) {
        recipient.disabled = formControlsLocked || recipientType.value === "self";
      }
    }
  }

  function normalizeRecipientFieldValue(value) {
    return normalizeEmailInput(value);
  }

  function normalizeAccountEmailFieldValue(value) {
    return normalizeEmailInput(value);
  }

  function setRuleAccountEmail(rule, value) {
    const accountEmail = String(value || "").trim();
    if (accountEmail) {
      rule.accountEmail = accountEmail;
    } else {
      delete rule.accountEmail;
    }
  }

  function setRuleRecipientType(rule, value) {
    if (value === "self") {
      rule.recipientType = "self";
      rule.recipient = "";
    } else {
      delete rule.recipientType;
    }
  }

  function syncRecipientTypeState(row, rule, recipientType, recipient, remove) {
    const isSelf = recipientType.value === "self";
    recipient.disabled = formControlsLocked || isSelf;
    recipient.placeholder = isSelf
      ? t("copy_rules_current_account", "Current Gmail account")
      : "name@example.com";
    row.dataset.recipientType = isSelf ? "self" : "email";
    updateRemoveButtonLabel(remove, rule.recipient, rule.recipientType);
  }

  function removeButtonLabel(recipient, recipientType = "email") {
    if (recipientType === "self") {
      return t("copy_rules_remove_self", "Remove self rule");
    }

    const normalizedRecipient = normalizeEmail(normalizeRecipientFieldValue(recipient));
    return normalizedRecipient
      ? t("copy_rules_remove_for_recipient", `Remove rule for ${normalizedRecipient}`, [normalizedRecipient])
      : t("copy_rules_remove_empty", "Remove empty rule");
  }

  function dirtyIndicatorText(isDirty, hasExternalConflict) {
    if (!isDirty) {
      return "";
    }

    return hasExternalConflict
      ? t("copy_rules_unsaved_external_change", "Unsaved changes - saved settings changed elsewhere")
      : t("copy_rules_unsaved_changes", "Unsaved changes");
  }

  function setTextIfChanged(element, text) {
    if (element.textContent !== text) {
      element.textContent = text;
    }
  }

  function updateRemoveButtonLabel(button, recipient, recipientType) {
    button.setAttribute("aria-label", removeButtonLabel(recipient, recipientType));
  }

  function showStorageBudgetError(budget, prefix = "Could not save settings.") {
    showStatus(storageBudgetErrorStatus(budget, prefix), true);
  }

  function storageBudgetErrorStatus(budget, prefix = "Could not save settings.") {
    const localizedPrefix = localizeStoragePrefix(prefix);

    if (budget.notSerializable) {
      return t(
        "copy_rules_storage_not_serializable",
        `${localizedPrefix} Settings contain values that Chrome sync storage cannot save.`,
        [localizedPrefix]
      );
    }

    return t(
      "copy_rules_storage_too_large",
      `${localizedPrefix} Settings are too large for Chrome sync storage (${budget.bytes} / ${budget.limit} bytes).`,
      [localizedPrefix, String(budget.bytes), String(budget.limit)]
    );
  }

  function localizeStoragePrefix(prefix) {
    if (prefix === "Could not save settings.") {
      return t("status_could_not_save_settings", prefix);
    }
    if (prefix === "Could not export settings.") {
      return t("copy_rules_export_failed_prefix", prefix);
    }
    if (prefix === "Import failed.") {
      return t("copy_rules_import_failed_prefix", prefix);
    }

    return prefix;
  }

  function savedOrImportedStatus(action, cleanup) {
    if (!cleanupRemovedCount(cleanup)) {
      return action === "Imported"
        ? t("copy_rules_imported_settings", "Imported settings.")
        : t("copy_rules_saved", `${action}.`);
    }

    const cleanupText = cleanupCountText(cleanup);
    return action === "Imported"
      ? t("copy_rules_imported_removed", `${action}. Removed ${cleanupText}.`, [cleanupText])
      : t("copy_rules_saved_removed", `${action}. Removed ${cleanupText}.`, [cleanupText]);
  }

  function exportedStatus(cleanup) {
    if (!cleanupRemovedCount(cleanup)) {
      return t("copy_rules_exported_settings", "Exported settings.");
    }

    const cleanupText = cleanupCountText(cleanup);
    return t(
      "copy_rules_exported_omitted",
      `Exported settings. Omitted ${cleanupText} from the file.`,
      [cleanupText]
    );
  }

  function saveInvalidStatus(count) {
    const invalidText = invalidEmailCountText(count);
    return t("copy_rules_fix_invalid", `Please fix ${invalidText}.`, [invalidText]);
  }

  function exportInvalidStatus(count) {
    const invalidText = invalidEmailCountText(count);
    return t("copy_rules_fix_invalid_before_export", `Fix ${invalidText} before exporting.`, [invalidText]);
  }

  function importInvalidStatus(count) {
    const invalidText = invalidEmailCountText(count);
    return t("copy_rules_import_invalid", `Import failed. The file contains ${invalidText}.`, [invalidText]);
  }

  function importPickerFailedStatus(error) {
    const message = errorMessage(error);
    return t("copy_rules_import_picker_failed", `Could not open import picker: ${message}`, [message]);
  }

  function loadFailedStatus(error) {
    const message = errorMessage(error);
    return t("copy_rules_load_failed", `Could not load settings: ${message}`, [message]);
  }

  function invalidEmailCountText(count) {
    const normalizedCount = displayCount(count);
    const fallback = `${normalizedCount} invalid email ${normalizedCount === 1 ? "address" : "addresses"}`;
    return normalizedCount === 1
      ? t("copy_rules_one_invalid_email", fallback, [String(normalizedCount)])
      : t("copy_rules_invalid_emails", fallback, [String(normalizedCount)]);
  }

  function exportFailedStatus(error) {
    const message = errorMessage(error);
    return t("copy_rules_export_failed", `Could not export settings: ${message}`, [message]);
  }

  function downloadSettingsJson(value) {
    const blob = new Blob([
      `${JSON.stringify(value, null, 2)}\n`
    ], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    let link = null;
    try {
      link = document.createElement("a");
      link.href = url;
      link.download = exportFileName();
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
    } finally {
      removeElementSafely(link);
      revokeObjectUrlLater(url);
    }
  }

  function removeElementSafely(element) {
    if (!element || typeof element.remove !== "function") {
      return;
    }

    try {
      element.remove();
    } catch (error) {
      // Ignore cleanup failures; object URL cleanup must still run.
    }
  }

  function revokeObjectUrlLater(url) {
    const revoke = () => {
      try {
        URL.revokeObjectURL(url);
      } catch (error) {
        // Ignore cleanup failures; the export result or original error is more useful.
      }
    };

    try {
      window.setTimeout(revoke, 0);
    } catch (error) {
      revoke();
    }
  }

  function exportFileName(now = new Date()) {
    return `kosaji-copy-rules-settings-${formatDateStamp(now)}.json`;
  }

  function formatDateStamp(date) {
    const parts = dateStampParts(date);
    if (!parts) {
      return "unknown-date";
    }

    const { year, month, day } = parts;
    return `${year}-${month}-${day}`;
  }

  function dateStampParts(date) {
    try {
      const year = date.getFullYear();
      const month = date.getMonth() + 1;
      const day = date.getDate();

      if (!isValidDatePart(year, 1, 9999) || !isValidDatePart(month, 1, 12) || !isValidDatePart(day, 1, 31)) {
        return null;
      }

      return {
        year: String(year).padStart(4, "0"),
        month: String(month).padStart(2, "0"),
        day: String(day).padStart(2, "0")
      };
    } catch (error) {
      return null;
    }
  }

  function isValidDatePart(value, min, max) {
    return Number.isInteger(value) && value >= min && value <= max;
  }

  function cleanupRemovedCount(cleanup) {
    return cleanupReasonCount(cleanup, "emptyCount") +
      cleanupReasonCount(cleanup, "duplicateCount") +
      cleanupReasonCount(cleanup, "extraCount");
  }

  function cleanupCountText(cleanup) {
    const emptyCount = cleanupReasonCount(cleanup, "emptyCount");
    const duplicateCount = cleanupReasonCount(cleanup, "duplicateCount");
    const extraCount = cleanupReasonCount(cleanup, "extraCount");

    return joinList([
      emptyCount ? cleanupReasonText("empty", emptyCount) : "",
      duplicateCount ? cleanupReasonText("duplicate", duplicateCount) : "",
      extraCount ? cleanupReasonText("extra", extraCount) : ""
    ].filter(Boolean));
  }

  function cleanupReasonText(reason, count) {
    const fallback = `${count} ${reason} ${ruleNoun(count)}`;
    const suffix = count === 1 ? "one" : "other";
    return t(`copy_rules_cleanup_${reason}_${suffix}`, fallback, [String(count)]);
  }

  function cleanupReasonCount(cleanup, key) {
    return displayCount(cleanup && cleanup[key]);
  }

  function displayCount(value) {
    const count = Number(value);
    return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  }

  function joinList(items) {
    if (items.length <= 1) {
      return items[0] || "";
    }

    try {
      const i18n = globalThis.KosajiI18n;
      if (i18n && typeof i18n.getUiLocale === "function" && typeof Intl.ListFormat === "function") {
        return new Intl.ListFormat(i18n.getUiLocale(), {
          style: "long",
          type: "conjunction"
        }).format(items);
      }
    } catch (error) {
      // Preserve the established English formatting as a safe fallback.
    }

    return items.length === 2
      ? `${items[0]} and ${items[1]}`
      : `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
  }

  function ruleNoun(count) {
    return count === 1 ? "rule" : "rules";
  }

  function errorMessage(error) {
    const message = safeErrorMessageText(error);
    if (message) {
      return message;
    }

    if (typeof error === "string" && error.trim()) {
      return error.trim();
    }

    return t("error_unknown", "Unknown error");
  }

  function safeErrorMessageText(error) {
    try {
      const message = error && error.message;
      return typeof message === "string" ? message.trim() : "";
    } catch (readError) {
      return "";
    }
  }

  function lastErrorAsError(error) {
    return new Error(errorMessage(error));
  }

  function runtimeLastError(runtime) {
    try {
      return runtime && runtime.lastError;
    } catch (error) {
      return error;
    }
  }

  function handleStorageChanged(changes, areaName) {
    if (areaName !== "sync" || !changes[SETTINGS_KEY]) {
      return;
    }

    if (writeInProgress) {
      deferStorageChange(changes[SETTINGS_KEY]);
      return;
    }

    applyStorageChange(changes[SETTINGS_KEY]);
  }

  function deferStorageChange(change) {
    pendingStorageChange = change;
  }

  function takePendingStorageChange() {
    const change = pendingStorageChange;
    pendingStorageChange = null;
    return change;
  }

  function flushPendingStorageChange() {
    if (writeInProgress) {
      return;
    }

    const change = takePendingStorageChange();
    if (change) {
      applyStorageChange(change);
    }
  }

  function applyStorageChange(change) {
    if (!change) {
      return;
    }

    const incomingSettings = normalizeSettings(change.newValue);
    const incomingSignature = settingsSignature(incomingSettings);
    const currentSignature = settingsSignature(settings);

    if (incomingSignature === savedSettingsSignature) {
      return;
    }

    clearResetConfirmation();

    if (!dirty || incomingSignature === currentSignature) {
      clearAutoSave();
      settings = incomingSettings;
      savedSettingsSignature = incomingSignature;
      externalSettingsConflict = false;
      clearConflictConfirmations();
      setDirtyState(false);
      render();
      showStatus(t("copy_rules_updated_from_another_window", "Settings updated from another window."));
      return;
    }

    savedSettingsSignature = incomingSignature;
    externalSettingsConflict = true;
    clearAutoSave();
    clearConflictConfirmations();
    setDirtyState(true);
    showStatus(t(
      "copy_rules_external_change_review",
      "Saved settings changed in another window. Review before saving."
    ), true);
  }

  function warnBeforeUnload(event) {
    if (!dirty) {
      return;
    }

    event.preventDefault();
    event.returnValue = "";
  }

  function saveToStorage(value) {
    return saveSettingsToStorage(chrome.storage.sync, chrome.runtime, value);
  }

  function saveSettingsToStorage(storageSync, runtime, value) {
    return new Promise((resolve, reject) => {
      try {
        storageSync.set({ [SETTINGS_KEY]: value }, () => {
          const error = runtimeLastError(runtime);
          if (error) {
            reject(lastErrorAsError(error));
            return;
          }

          resolve();
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function readFileAsText(file) {
    return new Promise((resolve, reject) => {
      try {
        const reader = new FileReader();
        reader.addEventListener("load", () => {
          try {
            resolve(fileReaderResultText(reader));
          } catch (error) {
            reject(error);
          }
        });
        reader.addEventListener("error", () => reject(fileReaderError(reader)));
        reader.addEventListener("abort", () => reject(new Error(t(
          "copy_rules_file_read_cancelled",
          "File reading was cancelled."
        ))));
        reader.readAsText(file);
      } catch (error) {
        reject(error);
      }
    });
  }

  function fileReaderResultText(reader) {
    try {
      return String(reader.result ?? "");
    } catch (error) {
      throw new Error(t("copy_rules_could_not_read_file", "Could not read file."));
    }
  }

  function fileReaderError(reader) {
    try {
      return reader.error || new Error(t("copy_rules_could_not_read_file", "Could not read file."));
    } catch (error) {
      return new Error(t("copy_rules_could_not_read_file", "Could not read file."));
    }
  }

  function hasValidImportFields(value) {
    const keys = Object.keys(value);
    if (keys.length && !keys.some(key => Object.hasOwn(DEFAULT_SETTINGS, key))) return false;
    const validFlag = flag => flag === undefined || normalizeBoolean(flag, null) !== null;
    if (![value.enabled, value.guardBeforeSend, value.showStatus].every(validFlag)) return false;
    if (value.rules === undefined) return true;
    return Array.isArray(value.rules) && value.rules.every(rule =>
      rule && typeof rule === "object" && !Array.isArray(rule) && validFlag(rule.enabled) &&
      ["recipient", "recipientType", "accountEmail", "mode"].every(key =>
        rule[key] === undefined || typeof rule[key] === "string"
      )
    );
  }

  function parseSettingsJson(text) {
    const source = String(text ?? "").replace(/^\uFEFF/, "");
    if (!source.trim()) {
      throw new Error(t("copy_rules_settings_file_empty", "Settings file is empty."));
    }

    let parsed;
    try {
      parsed = JSON.parse(source);
    } catch (error) {
      throw new Error(t("copy_rules_settings_file_invalid_json", "Settings file must contain valid JSON."));
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(t("copy_rules_settings_file_not_object", "Settings file must contain a JSON object."));
    }
    if (!hasValidImportFields(parsed)) {
      throw new Error(t("copy_rules_settings_file_invalid_fields", "Check the Copy Rules file format and field types."));
    }

    return parsed;
  }

  function markInvalidRules(invalidRules, invalidFields = []) {
    let firstInvalidInput = null;

    for (const rule of invalidRules) {
      const row = findRuleRowById(rule.id);
      if (!row) {
        continue;
      }

      const fields = invalidFields.find((item) => item.id === rule.id) || {
        accountEmail: false,
        recipient: true
      };
      const recipientInput = findRuleField(row, '[data-field="recipient"]');
      const recipientError = findRuleField(row, '[data-field="error"]');
      const accountInput = findRuleField(row, '[data-field="account-email"]');
      const accountError = findRuleField(row, '[data-field="account-error"]');
      if (fields.accountEmail && accountInput) {
        accountInput.setAttribute("aria-invalid", "true");
        firstInvalidInput ||= accountInput;
      }
      if (fields.accountEmail && accountError) {
        accountError.textContent = t(
          "copy_rules_enter_valid_account_email",
          "Enter a valid Gmail account address or leave it blank."
        );
        accountError.classList.add("is-visible");
      }
      if (fields.recipient && recipientInput) {
        recipientInput.setAttribute("aria-invalid", "true");
        firstInvalidInput ||= recipientInput;
      }
      if (fields.recipient && recipientError) {
        recipientError.textContent = t("copy_rules_enter_valid_email", "Enter a valid email address.");
        recipientError.classList.add("is-visible");
      }
    }

    focusElementSafely(firstInvalidInput);
  }

  function findRuleRowById(ruleId) {
    return safeQuerySelectorAll(elements.rules, "[data-rule-id]")
      .find((row) => row.dataset.ruleId === ruleId) || null;
  }

  function focusRuleRecipient(ruleId) {
    const row = findRuleRowById(ruleId);
    focusElementSafely(findRuleField(row, '[data-field="recipient"]'));
  }

  function clearRuleErrors() {
    for (const row of safeQuerySelectorAll(elements.rules, "[data-rule-id]")) {
      clearRuleError(row);
    }
  }

  function clearRuleError(row) {
    for (const input of [
      findRuleField(row, '[data-field="account-email"]'),
      findRuleField(row, '[data-field="recipient"]')
    ]) {
      if (input) {
        input.removeAttribute("aria-invalid");
      }
    }
    for (const error of [
      findRuleField(row, '[data-field="account-error"]'),
      findRuleField(row, '[data-field="error"]')
    ]) {
      if (error) {
        error.textContent = "";
        error.classList.remove("is-visible");
      }
    }
  }

  function findRuleField(row, selector) {
    if (!row || typeof row.querySelector !== "function") {
      return null;
    }

    try {
      return row.querySelector(selector);
    } catch (error) {
      return null;
    }
  }

  function safeQuerySelectorAll(root, selector) {
    if (!root || typeof root.querySelectorAll !== "function") {
      return [];
    }

    try {
      return Array.from(root.querySelectorAll(selector));
    } catch (error) {
      return [];
    }
  }

  function focusElementSafely(element) {
    if (!element || typeof element.focus !== "function") {
      return false;
    }

    try {
      element.focus();
      return true;
    } catch (error) {
      return false;
    }
  }

  function showStatus(message, isError = false) {
    const messageId = ++statusMessageId;
    elements.status.textContent = message;
    elements.status.style.color = isError ? "#b3261e" : "#5f6368";
    safeSetTimeout(() => {
      if (statusMessageId === messageId) {
        elements.status.textContent = "";
      }
    }, 3000);
  }

  function safeSetTimeout(callback, delay) {
    try {
      return window.setTimeout(callback, delay);
    } catch (error) {
      return 0;
    }
  }

  function safeClearTimeout(timerId) {
    if (!timerId || typeof window.clearTimeout !== "function") {
      return;
    }

    try {
      window.clearTimeout(timerId);
    } catch (error) {
      // Ignore timer cleanup failures; UI state should still be updated.
    }
  }

  if (globalThis.CopyRulesForGmailTestMode) {
    globalThis.CopyRulesForGmailOptionsTest = Object.freeze({
      isConflictApprovalCurrent,
      isAutoSaveCandidate,
      isImportFileTooLarge,
      isImportConflictApprovalCurrent,
      isImportRequestCurrent,
      isResetConfirmationCurrent,
      isSaveConflictConfirmationCurrent,
      dirtyIndicatorText,
      errorMessage,
      safeErrorMessageText,
      lastErrorAsError,
      loadSettingsFrom,
      cleanupCountText,
      cleanupRemovedCount,
      dateStampParts,
      downloadSettingsJson,
      exportFailedStatus,
      exportFileName,
      fileReaderError,
      fileReaderResultText,
      findRuleField,
      focusElementSafely,
      formatDateStamp,
      isValidDatePart,
      normalizeAccountEmailFieldValue,
      normalizeRecipientFieldValue,
      parseSettingsJson,
      prepareAutoSaveSettings,
      reconcileAutoSaveState,
      readFileAsText,
      removeElementSafely,
      removeButtonLabel,
      revokeObjectUrlLater,
      savedOrImportedStatus,
      saveInvalidStatus,
      saveSettingsToStorage,
      safeClearTimeout,
      safeQuerySelectorAll,
      safeSetTimeout,
      runtimeLastError,
      sanitizeSettings,
      storageBudgetErrorStatus,
      exportedStatus,
      exportInvalidStatus,
      importInvalidStatus,
      importPickerFailedStatus,
      loadFailedStatus,
      invalidEmailCountText,
      settingsStorageBudget,
      deferStorageChange,
      takePendingStorageChange
    });
  }

})();
