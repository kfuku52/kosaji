(function initOptions() {
  "use strict";

  const AUTO_SAVE_DELAY_MS = 5000;
  const settingsApi = globalThis.KosajiGithubSettings;
  const downloadPermissionApi = globalThis.KosajiGithubDownloadPermission;
  const form = document.getElementById("options-form");
  const enabled = document.getElementById("timeline-loader-enabled");
  const autoScrollToLatest = document.getElementById("auto-scroll-to-latest-enabled");
  const loadDelay = document.getElementById("load-delay");
  const autoExpandItemLimit = document.getElementById("auto-expand-item-limit");
  const manualBatchSize = document.getElementById("manual-batch-size");
  const attachmentFilenamePreservation = document.getElementById(
    "attachment-filename-preservation-enabled"
  );
  const attachmentPermissionStatus = document.getElementById("attachment-permission-status");
  const removeAccess = document.getElementById("remove-download-permission");
  const retryAttachment = document.getElementById("retry-attachment-load");
  const quickRepliesList = document.getElementById("quick-replies-list");
  const quickRepliesCount = document.getElementById("quick-replies-count");
  const addQuickReplyButton = document.getElementById("add-quick-reply");
  const saveButton = document.getElementById("save");
  const resetButton = document.getElementById("reset");
  const retryLoad = document.getElementById("retry-settings-load");
  const status = document.getElementById("status");
  const version = document.getElementById("version");
  const staticManagedFields = [
    enabled,
    autoScrollToLatest,
    loadDelay,
    autoExpandItemLimit,
    manualBatchSize,
    attachmentFilenamePreservation
  ];
  let lastSavedSettings = null;
  let lastSavedQuickReplies = [];
  let lastSavedQuickReplyRefs = [];
  let knownQuickReplyStorageKeys = [];
  let quickRepliesDraft = [];
  let replyError = null;
  let composingReply = null;
  let autoSaveTimer = null;
  let formRevision = 0;
  let savedFormRevision = 0;
  let saveQueued = false;
  let writeInProgress = false;
  let formControlsLocked = false;
  let unavailable = false;
  let generatedIdCount = 0;
  let generatedStorageTokenCount = 0;
  let downloadPermissionGranted = false;
  let attachmentState = "ready";
  let attachmentReadId = 0;
  let attachmentRefreshQueued = false;
  let attachmentWarning = "";
  let settingsLoadId = 0;
  let settingsLoadTimer = null;
  let syncRevision = 0;

  if (
    !settingsApi ||
    !downloadPermissionApi ||
    !form ||
    staticManagedFields.some((field) => !field) ||
    !quickRepliesList ||
    !quickRepliesCount ||
    !attachmentPermissionStatus ||
    !removeAccess ||
    !retryAttachment ||
    !addQuickReplyButton ||
    !saveButton ||
    !resetButton ||
    !retryLoad ||
    !status
  ) {
    return;
  }

  function t(messageName, fallback, substitutions) {
    try {
      return globalThis.KosajiI18n.t(messageName, substitutions, fallback);
    } catch (_error) {
      return fallback;
    }
  }

  function uiLanguage() {
    try {
      return chrome.i18n.getUILanguage() || "en";
    } catch (_error) {
      return "en";
    }
  }

  function setStatus(message, isError = false) {
    if (replyError) {
      replyError.control.removeAttribute("aria-invalid");
      replyError.control.removeAttribute("aria-describedby");
      replyError.note.parentElement?.removeChild(replyError.note);
      replyError = null;
    }
    status.textContent = message;
    status.classList.toggle("is-error", isError);
  }

  function stateText(enabled) {
    return enabled ? t("popup_on", "On") : t("popup_off", "Off");
  }

  function setAttachmentStatus(message, isError = false) {
    attachmentPermissionStatus.textContent = message;
    attachmentPermissionStatus.classList.toggle("is-error", isError);
  }

  function appendChildren(parent, children) {
    children.forEach((child) => parent.appendChild(child));
    return parent;
  }

  function clearElement(element) {
    if (typeof element.replaceChildren === "function") {
      element.replaceChildren();
      return;
    }
    while (element.firstChild) {
      element.removeChild(element.firstChild);
    }
  }

  function createTextElement(tagName, className, text) {
    const element = document.createElement(tagName);
    if (className) element.className = className;
    element.textContent = text;
    return element;
  }

  function replyHeading(index) {
    return `${t("options_quick_reply_heading", "Reply")} ${index + 1}`;
  }

  function actionSubject(index) {
    const label = quickRepliesDraft[index].label.trim();
    return label ? `${replyHeading(index)}: ${label}` : replyHeading(index);
  }

  function createActionButton(action, index, messageName, fallback, subject) {
    const actionLabel = t(messageName, fallback);
    const button = createTextElement("button", "", actionLabel);
    button.type = "button";
    button.dataset.quickReplyAction = action;
    button.dataset.quickReplyIndex = String(index);
    button.setAttribute("aria-label", `${actionLabel}: ${subject}`);
    return button;
  }

  function createQuickReplyField(index, fieldName, value) {
    const isBody = fieldName === "body";
    const wrapper = document.createElement("label");
    wrapper.className = "quick-reply-field";
    const label = createTextElement(
      "span",
      "",
      isBody
        ? t("options_quick_reply_body", "Comment text")
        : t("options_quick_reply_label", "Button label")
    );
    const control = document.createElement(isBody ? "textarea" : "input");
    if (!isBody) control.type = "text";
    if (isBody) control.rows = 4;
    control.maxLength = isBody
      ? settingsApi.MAX_QUICK_REPLY_BODY_LENGTH
      : settingsApi.MAX_QUICK_REPLY_LABEL_LENGTH;
    control.value = value;
    control.dataset.quickReplyField = fieldName;
    control.dataset.quickReplyIndex = String(index);
    control.placeholder = isBody
      ? t("options_quick_reply_body_placeholder", "Markdown inserted into the comment field")
      : t("options_quick_reply_label_placeholder", "Short button label");
    appendChildren(wrapper, [label, control]);
    return wrapper;
  }

  function renderQuickReplies() {
    clearElement(quickRepliesList);
    quickRepliesCount.textContent = `${quickRepliesDraft.length} / ${settingsApi.MAX_QUICK_REPLIES}`;

    if (!quickRepliesDraft.length) {
      const empty = createTextElement(
        "p",
        "quick-replies-empty",
        t("options_quick_replies_empty", "No reply buttons configured. The GitHub toolbar will stay hidden.")
      );
      quickRepliesList.appendChild(empty);
      syncControlStates();
      return;
    }

    quickRepliesDraft.forEach((reply, index) => {
      const card = document.createElement("article");
      card.className = "quick-reply-card";
      card.dataset.quickReplyIndex = String(index);

      const heading = createTextElement("h3", "", replyHeading(index));
      heading.id = `quick-reply-heading-${index}`;
      card.setAttribute("aria-labelledby", heading.id);
      const subject = actionSubject(index);
      const actions = document.createElement("div");
      actions.className = "quick-reply-card__actions";
      appendChildren(actions, [
        createActionButton("up", index, "options_move_quick_reply_up", "Move up", subject),
        createActionButton("down", index, "options_move_quick_reply_down", "Move down", subject),
        createActionButton("delete", index, "options_delete_quick_reply", "Delete", subject)
      ]);
      const header = document.createElement("div");
      header.className = "quick-reply-card__header";
      appendChildren(header, [heading, actions]);

      const fields = document.createElement("div");
      fields.className = "quick-reply-fields";
      appendChildren(fields, [
        createQuickReplyField(index, "label", reply.label),
        createQuickReplyField(index, "body", reply.body)
      ]);
      appendChildren(card, [header, fields]);
      quickRepliesList.appendChild(card);
    });
    syncControlStates();
  }

  function renderSettings(settings) {
    enabled.checked = settings.timelineLoaderEnabled;
    autoScrollToLatest.checked = settings.autoScrollToLatestEnabled;
    loadDelay.value = String(settings.loadDelayMs);
    autoExpandItemLimit.value = String(settings.autoExpandItemLimit);
    manualBatchSize.value = String(settings.manualBatchSize);
    renderAttachmentSetting(settings);
  }

  function renderAttachmentSetting(settings) {
    retryAttachment.hidden = attachmentState !== "failed";
    if (attachmentState !== "ready") {
      removeAccess.hidden = true;
      if (attachmentState === "failed") setAttachmentStatus(t("status_could_not_load_settings", "Could not load settings."), true);
      else setAttachmentStatus(t("status_loading_settings", "Loading settings..."));
      return;
    }
    attachmentFilenamePreservation.checked = Boolean(
      settings.attachmentFilenamePreservationEnabled && downloadPermissionGranted
    );
    const unused = downloadPermissionGranted && !attachmentFilenamePreservation.checked;
    removeAccess.hidden = !unused;
    const state = unused
      ? t("status_download_permission_remaining", "Off. Chrome still allows download access.")
      : stateText(attachmentFilenamePreservation.checked);
    setAttachmentStatus(attachmentWarning ? state + " " + attachmentWarning : state, unused || !!attachmentWarning);
  }

  function render(settings, quickReplies = quickRepliesDraft) {
    renderSettings(settings);
    quickRepliesDraft = quickReplies.map((reply) => ({ ...reply }));
    renderQuickReplies();
  }

  function readSettingsForm() {
    return settingsApi.normalizeSettings({
      timelineLoaderEnabled: enabled.checked,
      autoScrollToLatestEnabled: autoScrollToLatest.checked,
      loadDelayMs: loadDelay.value,
      autoExpandItemLimit: autoExpandItemLimit.value,
      manualBatchSize: manualBatchSize.value,
      attachmentFilenamePreservationEnabled: attachmentFilenamePreservation.checked
    });
  }

  function readQuickRepliesForm() {
    return quickRepliesDraft.map((reply) => ({
      id: reply.id,
      label: reply.label,
      body: reply.body
    }));
  }

  function quickReplyControls() {
    try {
      return Array.from(quickRepliesList.querySelectorAll("input, textarea, button"));
    } catch (_error) {
      return [];
    }
  }

  function quickReplyControl(index, name) {
    return quickReplyControls().find(control =>
      Number(control.dataset.quickReplyIndex) === index &&
      (control.dataset.quickReplyField === name || control.dataset.quickReplyAction === name));
  }

  function focusReply(index, action) {
    // Keep repeated keyboard moves possible, but never focus Delete on
    // the next reply when the previous one disappears.
    const move = action && quickReplyControl(index, action);
    const target = move && !move.disabled ? move : quickReplyControl(index, "label");
    (target || addQuickReplyButton).focus();
  }

  function syncControlStates() {
    const fieldsDisabled = unavailable || formControlsLocked || !lastSavedSettings;
    staticManagedFields.forEach((field) => {
      field.disabled = fieldsDisabled;
    });
    quickReplyControls().forEach((control) => {
      const action = control.dataset && control.dataset.quickReplyAction;
      const index = Number(control.dataset && control.dataset.quickReplyIndex);
      const allowCopy = unavailable && lastSavedSettings && control.dataset.quickReplyField;
      if (control.dataset.quickReplyField) control.readOnly = Boolean(allowCopy);
      control.disabled = (fieldsDisabled && !allowCopy) ||
        (action === "up" && index === 0) ||
        (action === "down" && index === quickRepliesDraft.length - 1);
    });
    addQuickReplyButton.disabled = fieldsDisabled || quickRepliesDraft.length >= settingsApi.MAX_QUICK_REPLIES;
    saveButton.disabled = unavailable || writeInProgress || !lastSavedSettings;
    retryAttachment.disabled = saveButton.disabled;
    resetButton.disabled = saveButton.disabled || attachmentState !== "ready";
    attachmentFilenamePreservation.disabled = resetButton.disabled;
    removeAccess.disabled = resetButton.disabled;
  }

  function clearAutoSaveTimer() {
    if (!autoSaveTimer) return;
    try {
      clearTimeout(autoSaveTimer);
    } catch (_error) {
      // A stale timer should not prevent the latest edit from being saved.
    }
    autoSaveTimer = null;
  }

  function setUnavailable(message) {
    unavailable = true;
    clearTimeout(settingsLoadTimer);
    retryLoad.hidden = true;
    clearAutoSaveTimer();
    saveQueued = false;
    syncControlStates();
    setStatus(message, true);
  }

  function setWriteInProgress(inProgress, lockFormControls = false) {
    writeInProgress = inProgress;
    formControlsLocked = inProgress && lockFormControls;
    if (inProgress && attachmentState === "loading") {
      attachmentReadId++;
      attachmentRefreshQueued = true;
    }
    syncControlStates();
    if (!inProgress && attachmentRefreshQueued) {
      attachmentRefreshQueued = false;
      refreshAttachment();
    }
  }

  function restoreAfterWriteFailure(message) {
    try {
      setWriteInProgress(false);
      saveQueued = false;
      setStatus(message, true);
    } catch (_error) {
      setUnavailable(message);
    }
  }

  function loadSettings() {
    if (unavailable) return;
    attachmentReadId++;
    const loadId = ++settingsLoadId;
    const loadRevision = formRevision;
    const savedSettingsAtLoad = lastSavedSettings;
    clearTimeout(settingsLoadTimer);
    retryLoad.hidden = true;
    function failLoad() {
      if (loadId !== settingsLoadId || unavailable) return;
      if (hasPendingLocalChanges() || formRevision !== loadRevision) {
        showSyncConflict();
        return;
      }
      setUnavailable(t("status_could_not_load_settings", "Could not load settings."));
      lastSavedSettings = null;
      retryLoad.hidden = false;
    }
    try {
      settingsLoadTimer = setTimeout(failLoad, 5000);
      chrome.storage.sync.get(null, (result) => {
        const failed = chrome.runtime.lastError;
        if (loadId !== settingsLoadId || unavailable) return;
        if (failed || !result || typeof result !== "object" || Array.isArray(result)) {
          failLoad();
          return;
        }
        const storageValues = result;
        downloadPermissionApi.readState(settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY, (state) => {
          if (loadId !== settingsLoadId || unavailable) return;
          clearTimeout(settingsLoadTimer);
          settingsLoadTimer = null;
          if (!state) {
            failLoad();
            return;
          }
          const { local, granted } = state;
          if (formRevision !== loadRevision || hasPendingLocalChanges()
            || lastSavedSettings !== savedSettingsAtLoad) {
            showSyncConflict();
            return;
          }
          try {
            const snapshot = settingsApi.readQuickReplySnapshot(storageValues, uiLanguage());
            if (!snapshot) {
              lastSavedSettings = null;
              syncControlStates();
              retryLoad.hidden = false;
              setStatus(t(
                "status_quick_reply_sync_incomplete",
                "Quick Replies sync is incomplete. Wait for Chrome Sync to finish before editing."
              ), true);
              return;
            }
            attachmentState = "ready";
            downloadPermissionGranted = granted;
            lastSavedSettings = settingsApi.settingsFromStorage(
              storageValues,
              local
            );
            if (!granted) {
              lastSavedSettings.attachmentFilenamePreservationEnabled = false;
            }
            lastSavedQuickReplyRefs = snapshot.references;
            const replies = snapshot.replies;
            lastSavedQuickReplies = replies.map((reply) => ({ ...reply }));
            // Unreferenced bodies may belong to a newer index still in transit.
            knownQuickReplyStorageKeys = [
              ...settingsApi.storedQuickReplyStorageKeys(storageValues),
              ...Object.keys(storageValues).filter(key =>
                key.startsWith(settingsApi.QUICK_REPLY_STORAGE_PREFIX) && storageValues[key] === null)
            ];
            savedFormRevision = formRevision;
            render(lastSavedSettings, replies);
            syncControlStates();
          } catch (_error) {
            failLoad();
          }
        });
      });
    } catch (_error) {
      failLoad();
    }
  }

  function retrySettingsLoad() {
    if (retryLoad.hidden || hasPendingLocalChanges()) return;
    unavailable = false;
    setStatus("");
    loadSettings();
  }

  function hasPendingLocalChanges() {
    return formRevision !== savedFormRevision || saveQueued || Boolean(autoSaveTimer)
      || writeInProgress || Boolean(composingReply);
  }

  function showSyncConflict() {
    setUnavailable(t(
      "status_settings_changed_elsewhere",
      "Settings changed in another tab. Copy any edits you want to keep, then reload this page."
    ));
  }

  function isSettingsStorageChange(changes, areaName) {
    if (!changes) return false;
    if (areaName === "local") {
      return Boolean(changes[settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY]);
    }
    if (areaName !== "sync") return false;
    return Object.keys(changes).some((key) => (
      key === settingsApi.STORAGE_KEY ||
      Object.values(settingsApi.SYNC_STORAGE_KEYS).includes(key) ||
      key === settingsApi.QUICK_REPLIES_INDEX_KEY ||
      key.startsWith(settingsApi.QUICK_REPLY_STORAGE_PREFIX)
    ));
  }

  // Download access and its local flag never share a Chrome Sync write with
  // Quick Replies. Refresh just this section without touching ongoing edits.
  function refreshAttachment() {
    if (unavailable) return;
    if (writeInProgress) {
      attachmentRefreshQueued = true;
      return;
    }
    if (!lastSavedSettings || settingsLoadTimer !== null) return loadSettings();
    const revision = ++attachmentReadId;
    const key = settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY;
    attachmentState = "loading";
    renderAttachmentSetting(lastSavedSettings);
    syncControlStates();
    storageCall(done => downloadPermissionApi.readState(key, done), (error, state) => {
      if (revision !== attachmentReadId || unavailable) return;
      attachmentState = error || !state ? "failed" : "ready";
      if (attachmentState === "ready") {
        downloadPermissionGranted = state.granted;
        lastSavedSettings.attachmentFilenamePreservationEnabled = state.granted && state.local[key] === true;
      }
      renderAttachmentSetting(lastSavedSettings);
      syncControlStates();
    });
  }

  function wireExternalSettingsGuard() {
    function checkAccess(details) {
      if (details?.permissions?.includes("downloads")) refreshAttachment();
    }
    chrome.permissions?.onAdded?.addListener(checkAccess);
    chrome.permissions?.onRemoved?.addListener(checkAccess);
    const guard = globalThis.KosajiStorageChangeGuard;
    if (!guard || typeof guard.install !== "function") return;
    guard.install({
      storage: chrome.storage,
      isRelevant: isSettingsStorageChange,
      shouldIgnore(_changes, areaName) {
        if (areaName === "local") {
          refreshAttachment();
          return true;
        }
        syncRevision++;
        return writeInProgress;
      },
      hasLocalChanges: hasPendingLocalChanges,
      onConflict: showSyncConflict,
      onExternalChange() {
        if (unavailable) return;
        setStatus(t("status_settings_updated_elsewhere", "Settings updated from Chrome Sync."));
        loadSettings();
      },
      onError() {
        setUnavailable(t("status_settings_unavailable", "Settings are unavailable."));
      }
    });
  }

  function scheduleAutoSave(delay = AUTO_SAVE_DELAY_MS) {
    if (unavailable || !lastSavedSettings) return;
    clearAutoSaveTimer();
    saveQueued = true;
    if (composingReply) return;
    setStatus(t("status_saving", "Saving..."));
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

  function updateQuickReplyDraft(event) {
    try {
      const target = event && event.target;
      const field = target && target.dataset && target.dataset.quickReplyField;
      const index = Number(target && target.dataset && target.dataset.quickReplyIndex);
      if (field === undefined) return true;
      const controls = quickReplyControls();
      if (!controls.includes(target) || !quickRepliesDraft[index]
        || (field !== "label" && field !== "body")) return false;
      // Focusing a validation error can blur the previously edited input.
      // Its delayed change event must not clear the message or restart autosave.
      if (event.type === "change" && quickRepliesDraft[index][field] === target.value) return false;
      quickRepliesDraft[index][field] = target.value;
      if (field === "label") {
        const subject = actionSubject(index);
        for (const button of controls) {
          if (button.dataset.quickReplyAction && Number(button.dataset.quickReplyIndex) === index) {
            button.setAttribute("aria-label", `${button.textContent}: ${subject}`);
          }
        }
      }
      return true;
    } catch (_error) {
      return false;
    }
  }

  function startReplyComposition(event) {
    if (unavailable || formControlsLocked || !lastSavedSettings) return;
    const field = event.target;
    if (!field?.dataset?.quickReplyField || !quickReplyControls().includes(field)) return;
    composingReply = field;
    clearAutoSaveTimer();
  }

  function finishReplyComposition(event) {
    if (!composingReply || event.target !== composingReply) return;
    const field = composingReply;
    composingReply = null;
    const reply = quickRepliesDraft[Number(field.dataset.quickReplyIndex)];
    // Some input methods commit the final value without another input event.
    if (reply && reply[field.dataset.quickReplyField] !== field.value) handleFormChanged(event);
    else if (saveQueued) scheduleAutoSave();
  }

  function handleFormChanged(event) {
    if (unavailable || !lastSavedSettings) return;
    if (event && event.target === attachmentFilenamePreservation) return;
    if (!updateQuickReplyDraft(event)) return;
    formRevision += 1;
    scheduleAutoSave(autoSaveDelayForEvent(event));
  }

  function finishAttachmentWrite(enabledValue, permissionGranted, message, isError = false) {
    attachmentWarning = "";
    downloadPermissionGranted = permissionGranted;
    lastSavedSettings = settingsApi.normalizeSettings({
      ...lastSavedSettings,
      attachmentFilenamePreservationEnabled: enabledValue
    });
    setWriteInProgress(false);
    renderAttachmentSetting(lastSavedSettings);
    setStatus(message, isError);
    if (saveQueued || formRevision !== savedFormRevision) scheduleAutoSave(0);
  }

  function writeAttachmentSetting(enabledValue, callback) {
    attachmentWarning = "";
    const entries = settingsApi.localStorageEntries({
      ...lastSavedSettings,
      attachmentFilenamePreservationEnabled: enabledValue
    });
    storageCall(done => chrome.storage.local.set(entries, done), error => {
      if (error !== "timeout") return callback(!error);
      // Do not run permission rollback or the rest of a reset after a lost
      // acknowledgement. Refresh the local switch and resume unrelated edits.
      attachmentRefreshQueued = true;
      attachmentWarning = t("status_switch_unconfirmed", "Chrome could not confirm this change. Check the switch before trying again.");
      setWriteInProgress(false);
      if (saveQueued) scheduleAutoSave(0);
      else setStatus(attachmentWarning, true);
    });
  }

  function removeUnusedDownloadAccess() {
    if (unavailable || writeInProgress || !lastSavedSettings || removeAccess.hidden) return;
    setWriteInProgress(true, true);
    setAttachmentStatus(t("status_saving", "Saving..."));
    downloadPermissionApi.removeUnused(settingsApi.ATTACHMENT_FILENAME_STORAGE_KEY, result => {
      if (result === "unavailable") {
        finishAttachmentWrite(false, true, t("status_could_not_load_settings", "Could not load settings."), true);
      } else if (result === "failed") {
        finishAttachmentWrite(false, true, t("status_download_permission_remove_failed",
          "The feature is off, but Chrome could not remove the download permission."), true);
      } else if (result === "enabled") {
        finishAttachmentWrite(true, true, stateText(true));
      } else {
        finishAttachmentWrite(false, false, stateText(false));
      }
    });
  }

  function handleAttachmentChanged() {
    if (unavailable || writeInProgress || !lastSavedSettings || attachmentState !== "ready") {
      if (lastSavedSettings) renderAttachmentSetting(lastSavedSettings);
      return;
    }

    const requestedEnabled = attachmentFilenamePreservation.checked;
    const previousEnabled = lastSavedSettings.attachmentFilenamePreservationEnabled;
    const previousPermission = downloadPermissionGranted;
    setWriteInProgress(true, true);

    if (requestedEnabled) {
      setAttachmentStatus(t(
        "status_download_permission_requesting",
        "Waiting for download permission..."
      ));
      downloadPermissionApi.request((granted) => {
        if (!granted) {
          finishAttachmentWrite(
            previousEnabled,
            previousPermission,
            t("status_download_permission_denied", "Download permission was not granted."),
            true
          );
          return;
        }
        writeAttachmentSetting(true, (saved) => {
          if (saved) {
            finishAttachmentWrite(true, true, t("status_saved", "Saved."));
            return;
          }
          downloadPermissionApi.remove((removed) => {
            finishAttachmentWrite(
              false,
              !removed,
              removed
                ? t("status_could_not_save_settings", "Could not save settings.")
                : t(
                  "status_download_permission_remove_failed",
                  "The feature is off, but Chrome could not remove the download permission."
                ),
              true
            );
          });
        });
      });
      return;
    }

    setAttachmentStatus(t("status_saving", "Saving..."));
    writeAttachmentSetting(false, (saved) => {
      if (!saved) {
        finishAttachmentWrite(
          previousEnabled,
          previousPermission,
          t("status_could_not_save_settings", "Could not save settings."),
          true
        );
        return;
      }
      downloadPermissionApi.remove((removed) => {
        finishAttachmentWrite(
          false,
          !removed,
          removed
            ? t("status_saved", "Saved.")
            : t(
              "status_download_permission_remove_failed",
              "The feature is off, but Chrome could not remove the download permission."
            ),
          !removed
        );
      });
    });
  }

  function validationStatus(validation) {
    const replyNumber = validation.index >= 0 ? validation.index + 1 : "";
    const messages = {
      "body-invalid": ["status_quick_reply_body_invalid", `Reply ${replyNumber} contains invalid text. Retype the affected part.`],
      "label-invalid": ["status_quick_reply_label_invalid", `Reply ${replyNumber} has an invalid button label. Retype the label.`],
      "body-required": ["status_quick_reply_body_required", `Reply ${replyNumber} needs comment text.`],
      "body-too-long": ["status_quick_reply_body_too_long", `Reply ${replyNumber} is too long.`],
      "invalid-id": ["status_quick_reply_invalid", `Reply ${replyNumber} is invalid.`],
      "item-too-large": ["status_quick_reply_item_too_large", `Reply ${replyNumber} is too large to sync.`],
      "label-required": ["status_quick_reply_label_required", `Reply ${replyNumber} needs a button label.`],
      "label-too-long": ["status_quick_reply_label_too_long", `Reply ${replyNumber} has a label that is too long.`],
      "not-array": ["status_quick_reply_invalid", "Quick replies are invalid."],
      "too-many": ["status_quick_reply_too_many", "Too many quick replies are configured."]
    };
    const entry = messages[validation.reason] || messages["not-array"];
    return t(entry[0], entry[1], replyNumber ? [String(replyNumber)] : undefined);
  }

  function showReplyError(validation, focus) {
    const message = validationStatus(validation);
    setStatus(message, true);
    const field = validation.reason.startsWith("label-") ? "label" : "body";
    const control = quickReplyControl(validation.index, field);
    if (!control) return;
    // Keep the explanation visible next to the field even when the live
    // status at the end of the form is several screens away.
    const note = createTextElement("span", "quick-reply-error", message);
    note.setAttribute("aria-hidden", "true");
    control.parentElement.appendChild(note);
    control.setAttribute("aria-invalid", "true");
    control.setAttribute("aria-describedby", "status");
    replyError = { control, note };
    if (focus) control.focus();
  }

  function generateQuickReplyStorageToken() {
    generatedStorageTokenCount += 1;
    let randomId = "";
    try {
      randomId = globalThis.crypto && typeof globalThis.crypto.randomUUID === "function"
        ? globalThis.crypto.randomUUID()
        : "";
    } catch (_error) {
      randomId = "";
    }
    if (randomId) return randomId.slice(0, 64);
    let randomText = "";
    try {
      randomText = Math.random().toString(36).slice(2, 12);
    } catch (_error) {
      randomText = "fallback";
    }
    return `v2-${Date.now().toString(36)}-${generatedStorageTokenCount}-${randomText}`.slice(0, 64);
  }

  function createQuickReplyStorageWrite(settings, quickReplies, writeAllSettings = false) {
    const storedReplies = settingsApi.normalizeQuickReplies(quickReplies, uiLanguage(), false);
    if (storedReplies.length !== quickReplies.length) {
      throw new Error("Quick replies changed during validation.");
    }
    const previousReplies = new Map(lastSavedQuickReplies.map((reply) => [reply.id, reply]));
    const previousRefs = new Map(lastSavedQuickReplyRefs.map((reference) => [reference.id, reference]));
    const nextRefs = storedReplies.map((reply) => {
      const previousReply = previousReplies.get(reply.id);
      const previousRef = previousRefs.get(reply.id);
      if (
        previousReply &&
        previousRef &&
        previousRef.token &&
        previousReply.label === reply.label &&
        previousReply.body === reply.body
      ) {
        return { id: reply.id, token: previousRef.token };
      }
      return { id: reply.id, token: generateQuickReplyStorageToken() };
    });
    const replyEntries = settingsApi.quickReplyStorageEntries(
      storedReplies,
      uiLanguage(),
      nextRefs
    );
    const nextStorageKeys = nextRefs.map((reference) => (
      settingsApi.quickReplyStorageKey(reference.id, reference.token)
    ));
    const nextKeySet = new Set(nextStorageKeys);
    const staleKeys = knownQuickReplyStorageKeys.filter((key) => !nextKeySet.has(key));
    const scalarEntries = settingsApi.syncStorageEntries(settings);
    if (!writeAllSettings) {
      for (const name of settingsApi.SYNC_SETTING_NAMES) {
        if (settings[name] === lastSavedSettings[name]) delete scalarEntries[settingsApi.SYNC_STORAGE_KEYS[name]];
      }
    }
    const payload = {
      ...scalarEntries,
      ...replyEntries
    };
    for (const staleKey of staleKeys) {
      payload[staleKey] = null;
    }
    return {
      nextRefs,
      nextStorageKeys,
      payload,
      staleKeys,
      storedReplies
    };
  }

  function storageCall(start, callback) {
    let timer = setTimeout(() => finish("timeout"), 5000);
    function finish(error, value) {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
      callback(error, value);
    }
    try {
      // Chrome requires reading lastError even on an expired callback.
      start(value => finish(chrome.runtime.lastError ? "failed" : null, value));
    } catch (_error) {
      finish("failed");
    }
  }

  function removeStaleQuickReplies(staleKeys, callback) {
    if (!staleKeys.length) {
      callback(null);
      return;
    }
    storageCall(done => chrome.storage.sync.remove(staleKeys, done), callback);
  }

  function finishSuccessfulWrite(
    settings,
    quickReplies,
    savedRevision,
    statusMessage,
    rerenderQuickReplies,
    storageWrite,
    cleanupError
  ) {
    lastSavedSettings = settings;
    setWriteInProgress(false);
    lastSavedQuickReplies = storageWrite.storedReplies.map((reply) => ({ ...reply }));
    lastSavedQuickReplyRefs = storageWrite.nextRefs.map((reference) => ({ ...reference }));
    knownQuickReplyStorageKeys = cleanupError
      ? Array.from(new Set([...knownQuickReplyStorageKeys, ...storageWrite.nextStorageKeys]))
      : [...storageWrite.nextStorageKeys];
    savedFormRevision = savedRevision;
    const hasNewerChanges = saveQueued || formRevision !== savedRevision;
    if (!hasNewerChanges) {
      renderSettings(settings);
      quickRepliesDraft = quickReplies.map((reply) => ({ ...reply }));
      if (rerenderQuickReplies) renderQuickReplies();
      else syncControlStates();
    }
    setStatus(
      cleanupError
        ? t(
          "status_saved_cleanup_pending",
          "Saved, but old synchronized reply data could not be removed. It will be retried on the next save."
        )
        : statusMessage,
      Boolean(cleanupError)
    );
    if (hasNewerChanges) scheduleAutoSave(0);
  }

  function matchesSync(values, expectedSettings, refs, replies) {
    const settings = settingsApi.settingsFromStorage(values);
    if (settingsApi.SYNC_SETTING_NAMES.some(name => settings[name] !== expectedSettings[name])) return false;
    const snapshot = settingsApi.readQuickReplySnapshot(values, uiLanguage());
    if (!snapshot || snapshot.references.length !== refs.length
      || snapshot.replies.length !== replies.length) return false;
    if (snapshot.references.some(({ id, token }, index) =>
      id !== refs[index].id || token !== refs[index].token)) return false;
    if (snapshot.replies.some(({ id, label, body }, index) => {
      const saved = replies[index];
      return id !== saved.id || label !== saved.label || body !== saved.body;
    })) return false;
    const active = new Set(settingsApi.storedQuickReplyStorageKeys(values));
    return knownQuickReplyStorageKeys.every(key => active.has(key) || values[key] == null);
  }

  // Storage notifications may arrive after a user presses Save. Also detect a
  // change while the read is pending, before the first write or stale cleanup.
  function withCurrentSync(failureMessage, write) {
    const beforeRead = syncRevision;
    storageCall(done => chrome.storage.sync.get(null, done), (error, values) => {
      if (error || !values || typeof values !== "object" || Array.isArray(values)) {
        restoreAfterWriteFailure(failureMessage);
        return;
      }
      try {
        if (syncRevision !== beforeRead
          || !matchesSync(values, lastSavedSettings, lastSavedQuickReplyRefs, lastSavedQuickReplies)) {
          setWriteInProgress(false);
          showSyncConflict();
          return;
        }
        write();
      } catch (_error) {
        restoreAfterWriteFailure(failureMessage);
      }
    });
  }

  function saveSync(settings, storageWrite, failureMessage, onSaved) {
    storageCall(done => chrome.storage.sync.set(storageWrite.payload, done), error => {
      if (!error) return onSaved();
      if (error !== "timeout") return restoreAfterWriteFailure(failureMessage);

      // A lost acknowledgement does not tell us whether the write committed.
      // Confirm the exact generation before cleanup or another queued edit.
      const beforeRead = syncRevision;
      storageCall(done => chrome.storage.sync.get(null, done), (readError, values) => {
        if (!readError && values && typeof values === "object" && !Array.isArray(values)
          && beforeRead === syncRevision
          && matchesSync(values, settings, storageWrite.nextRefs, storageWrite.storedReplies)) {
          onSaved();
          return;
        }
        setWriteInProgress(false);
        setUnavailable(t("status_sync_write_unconfirmed",
          "Chrome could not confirm the save. Copy any edits you want to keep, then reload this page."));
      });
    });
  }

  function writeSettings(
    settings,
    quickReplies,
    savedRevision,
    successMessage,
    failureMessage,
    rerenderQuickReplies = false
  ) {
    const storageWrite = createQuickReplyStorageWrite(settings, quickReplies, rerenderQuickReplies);
    withCurrentSync(failureMessage, () => saveSync(settings, storageWrite, failureMessage, () => {
      removeStaleQuickReplies(storageWrite.staleKeys, (removeError) => {
        try {
          finishSuccessfulWrite(
            settings,
            quickReplies,
            savedRevision,
            successMessage,
            rerenderQuickReplies,
            storageWrite,
            removeError
          );
        } catch (_error) {
          setUnavailable(failureMessage);
        }
      });
    }));
  }

  function saveNow(explicit = false) {
    if (unavailable || !lastSavedSettings) return;
    if (writeInProgress || composingReply) {
      saveQueued = true;
      return;
    }

    clearAutoSaveTimer();
    saveQueued = false;
    const savedRevision = formRevision;
    try {
      const settings = readSettingsForm();
      const quickReplies = readQuickRepliesForm();
      const validation = settingsApi.validateQuickReplies(quickReplies);
      if (!validation.valid) {
        showReplyError(validation, explicit);
        return;
      }
      setWriteInProgress(true);
      setStatus(t("status_saving", "Saving..."));
      writeSettings(
        settings,
        quickReplies,
        savedRevision,
        t("status_saved", "Saved."),
        t("status_could_not_save_settings", "Could not save settings.")
      );
    } catch (_error) {
      restoreAfterWriteFailure(t("status_could_not_save_settings", "Could not save settings."));
    }
  }

  function handleSubmit(event) {
    try {
      event.preventDefault();
    } catch (_error) {
      // Continue with an explicit save even if the event is incomplete.
    }
    if (unavailable || !lastSavedSettings) return;
    clearAutoSaveTimer();
    saveQueued = true;
    saveNow(true);
  }

  function generateQuickReplyId() {
    generatedIdCount += 1;
    let randomId = "";
    try {
      randomId = globalThis.crypto && typeof globalThis.crypto.randomUUID === "function"
        ? globalThis.crypto.randomUUID()
        : "";
    } catch (_error) {
      randomId = "";
    }
    const base = randomId || `reply-${Date.now().toString(36)}-${generatedIdCount}`;
    const used = new Set(quickRepliesDraft.map((reply) => reply.id));
    let candidate = base.slice(0, 64);
    while (used.has(candidate)) {
      generatedIdCount += 1;
      candidate = `reply-${Date.now().toString(36)}-${generatedIdCount}`.slice(0, 64);
    }
    return candidate;
  }

  function addQuickReply() {
    if (unavailable || composingReply || formControlsLocked || !lastSavedSettings) return;
    if (quickRepliesDraft.length >= settingsApi.MAX_QUICK_REPLIES) {
      setStatus(t("status_quick_reply_too_many", "Too many quick replies are configured."), true);
      return;
    }
    quickRepliesDraft.push({ id: generateQuickReplyId(), label: "", body: "" });
    formRevision += 1;
    renderQuickReplies();
    setStatus(t("status_quick_reply_complete_new", "Enter a button label and comment text."), true);
    focusReply(quickRepliesDraft.length - 1);
  }

  function actionTarget(value) {
    let current = value;
    for (let depth = 0; current && depth < 5; depth += 1) {
      if (current.dataset && current.dataset.quickReplyAction) return current;
      current = current.parentElement;
    }
    return null;
  }

  function handleQuickReplyAction(event) {
    if (unavailable || composingReply || formControlsLocked || !lastSavedSettings) return;
    const target = actionTarget(event && event.target);
    if (!target || target.disabled || !quickReplyControls().includes(target)) return;
    const action = target.dataset.quickReplyAction;
    const index = Number(target.dataset.quickReplyIndex);
    if (!Number.isInteger(index) || !quickRepliesDraft[index]) return;

    if (action === "delete") {
      quickRepliesDraft.splice(index, 1);
    } else if (action === "up" && index > 0) {
      [quickRepliesDraft[index - 1], quickRepliesDraft[index]] = [
        quickRepliesDraft[index],
        quickRepliesDraft[index - 1]
      ];
    } else if (action === "down" && index < quickRepliesDraft.length - 1) {
      [quickRepliesDraft[index], quickRepliesDraft[index + 1]] = [
        quickRepliesDraft[index + 1],
        quickRepliesDraft[index]
      ];
    } else {
      return;
    }
    formRevision += 1;
    renderQuickReplies();
    scheduleAutoSave(0);
    if (action === "delete") focusReply(Math.min(index, quickRepliesDraft.length - 1));
    else focusReply(index + (action === "up" ? -1 : 1), action);
  }

  function handleReset() {
    if (unavailable || composingReply || writeInProgress || !lastSavedSettings || attachmentState !== "ready") return;
    clearAutoSaveTimer();
    saveQueued = false;
    try {
      const defaults = settingsApi.normalizeSettings(settingsApi.DEFAULT_SETTINGS);
      const defaultReplies = settingsApi.defaultQuickReplies(uiLanguage());
      const savedRevision = formRevision;
      const failure = t("status_could_not_reset_settings", "Could not reset settings.");
      setWriteInProgress(true, true);
      setStatus(t("status_saving", "Saving..."));
      withCurrentSync(failure, () => writeAttachmentSetting(false, (saved) => {
        if (!saved) {
          restoreAfterWriteFailure(failure);
          return;
        }
        downloadPermissionApi.remove((removed) => {
          if (!removed) {
            finishAttachmentWrite(
              false,
              true,
              t(
                "status_download_permission_remove_failed",
                "The feature is off, but Chrome could not remove the download permission."
              ),
              true
            );
            return;
          }
          downloadPermissionGranted = false;
          lastSavedSettings = { ...lastSavedSettings, attachmentFilenamePreservationEnabled: false };
          renderAttachmentSetting(lastSavedSettings);
          writeSettings(
            defaults,
            defaultReplies,
            savedRevision,
            t("status_reset", "Reset to defaults."),
            failure,
            true
          );
        });
      }));
    } catch (_error) {
      restoreAfterWriteFailure(t("status_could_not_reset_settings", "Could not reset settings."));
    }
  }

  function warnBeforeUnload(event) {
    if (
      formRevision === savedFormRevision &&
      !saveQueued &&
      !autoSaveTimer &&
      !writeInProgress
    ) return;
    try {
      if (event && typeof event.preventDefault === "function") event.preventDefault();
      if (event) event.returnValue = "";
    } catch (_error) {
      // The browser may decline to show a navigation warning.
    }
  }

  function wireBeforeUnloadWarning() {
    try {
      if (typeof globalThis.addEventListener === "function") {
        globalThis.addEventListener("beforeunload", warnBeforeUnload);
      }
    } catch (_error) {
      // Auto-save remains available if navigation warnings cannot be installed.
    }
  }

  syncControlStates();

  try {
    form.addEventListener("submit", handleSubmit);
    form.addEventListener("compositionstart", startReplyComposition);
    form.addEventListener("compositionend", finishReplyComposition);
    form.addEventListener("focusout", finishReplyComposition);
    form.addEventListener("input", handleFormChanged);
    form.addEventListener("change", handleFormChanged);
    attachmentFilenamePreservation.addEventListener("change", handleAttachmentChanged);
    removeAccess.addEventListener("click", removeUnusedDownloadAccess);
    retryAttachment.addEventListener("click", refreshAttachment);
    addQuickReplyButton.addEventListener("click", addQuickReply);
    quickRepliesList.addEventListener("click", handleQuickReplyAction);
    resetButton.addEventListener("click", handleReset);
    retryLoad.addEventListener("click", retrySettingsLoad);
    wireBeforeUnloadWarning();
    wireExternalSettingsGuard();
  } catch (_error) {
    setUnavailable(t("status_settings_unavailable", "Settings are unavailable."));
    return;
  }

  if (version) {
    try {
      version.textContent = chrome.runtime.getManifest().version;
    } catch (_error) {
      version.textContent = "";
    }
  }

  loadSettings();
})();
