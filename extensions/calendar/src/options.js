(function initOptions() {
  "use strict";

  const controls = Object.freeze({
    accountStatus: document.getElementById("account-status"),
    connect: document.getElementById("connect"),
    disconnect: document.getElementById("disconnect"),
    diagnosticsStatus: document.getElementById("diagnostics-status"),
    exportDiagnostics: document.getElementById("export-diagnostics"),
    freeBlockMinimum: document.getElementById("free-block-minimum"),
    includeTentative: document.getElementById("include-tentative"),
    lateLimit: document.getElementById("late-limit"),
    leadTime: document.getElementById("lead-time"),
    meetingGuardEnabled: document.getElementById("meeting-guard-enabled"),
    meetingLaunchEnabled: document.getElementById("meeting-launch-enabled"),
    oauthSetup: document.getElementById("oauth-setup"),
    reloadSettings: document.getElementById("reload-settings"),
    retrySettings: document.getElementById("retry-settings"),
    saveStatus: document.getElementById("save-status"),
    settingsForm: document.getElementById("settings-form"),
    testZoom: document.getElementById("test-zoom"),
    testZoomStatus: document.getElementById("test-zoom-status"),
    todayDeckEnabled: document.getElementById("today-deck-enabled"),
    workEnd: document.getElementById("work-end"),
    workStart: document.getElementById("work-start")
  });

  const fields = Object.entries({
    todayDeckEnabled: controls.todayDeckEnabled,
    meetingGuardEnabled: controls.meetingGuardEnabled,
    meetingLaunchEnabled: controls.meetingLaunchEnabled,
    leadTimeMinutes: controls.leadTime,
    maximumLateMinutes: controls.lateLimit,
    includeTentative: controls.includeTentative,
    workingDayStart: controls.workStart,
    workingDayEnd: controls.workEnd,
    minimumFreeBlockMinutes: controls.freeBlockMinimum
  });
  let busy = false;
  let savedSettings = null;
  let unconfirmedEdits = null;
  let pendingSettings = null;
  let accountVersion = 0;
  let displayedAccount = null;

  chrome.storage?.onChanged.addListener((changes, area) => {
    if (area === "sync" && changes[KosajiCalendarSettings.STORAGE_KEY]) {
      pendingSettings = KosajiCalendarSettings.normalizeSettings(changes[KosajiCalendarSettings.STORAGE_KEY].newValue);
      reconcileSettings();
      return;
    }
    if (area !== "local" || !changes.kosajiCalendarState) return;
    const state = changes.kosajiCalendarState.newValue ?? { connected: false };
    if (displayedAccount === accountMode(state)) return;
    accountVersion++;
    renderAccount(state);
  });

  controls.settingsForm.addEventListener("submit", save);
  controls.retrySettings.addEventListener("click", load);
  controls.reloadSettings.addEventListener("click", load);
  controls.connect.addEventListener("click", () => accountAction("kosaji.authorize"));
  controls.disconnect.addEventListener("click", () => accountAction("kosaji.disconnect"));
  controls.testZoom.addEventListener("click", testZoom);
  controls.exportDiagnostics.addEventListener("click", exportDiagnostics);
  for (const control of [controls.leadTime, controls.lateLimit, controls.meetingLaunchEnabled, controls.workStart, controls.workEnd]) {
    control.addEventListener("input", validateSettings);
  }

  load();

  function t(key, fallback, substitutions) {
    return globalThis.KosajiI18n
      ? KosajiI18n.t(key, substitutions, fallback)
      : fallback;
  }

  function missingReply(type) {
    if (type === "kosaji.updateSettings") {
      const error = new Error(t("settings_save_unconfirmed",
        "Could not confirm the save. Your edits are still here. Save again to retry or reload to see the saved settings."));
      error.code = "SAVE_UNCONFIRMED";
      return error;
    }
    if (type === "kosaji.disconnect") {
      return new Error(t("disconnect_unconfirmed", "Could not confirm disconnection. Check the account status before trying again."));
    }
    if (type === "kosaji.testZoom") {
      return new Error(t("zoom_test_unconfirmed", "Could not confirm that the Zoom test opened. Check your tabs before trying again."));
    }
    return new Error(t("options_read_timeout", "Kosaji Calendar did not respond. Try again."));
  }

  function completeSettings(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const normalized = KosajiCalendarSettings.normalizeSettings(value);
    return fields.every(([key]) => value[key] === normalized[key]);
  }

  function send(type, payload = {}) {
    let timer;
    return new Promise((resolve, reject) => {
      // A user may still be responding to Google's interactive sign-in.
      if (type !== "kosaji.authorize") {
        timer = setTimeout(() => reject(missingReply(type)), type === "kosaji.updateSettings" ? 60_000 : 30_000);
      }
      chrome.runtime.sendMessage({ type, ...payload }, (response) => {
        const runtimeError = chrome.runtime.lastError;
        if (runtimeError || typeof response?.ok !== "boolean") {
          reject(missingReply(type));
          return;
        }
        if (type === "kosaji.getSettings" && response.ok &&
          (!completeSettings(response.settings) || typeof response.state?.connected !== "boolean")) {
          reject(new Error(t("generic_error", "Request failed.")));
          return;
        }
        if (type === "kosaji.updateSettings" && (response.ok ? !completeSettings(response.settings)
          : response.savedSettings !== undefined && !completeSettings(response.savedSettings))) {
          reject(missingReply(type));
          return;
        }
        if (!response.ok) {
          const failure = new Error(response.message || t("generic_error", "Request failed."));
          failure.code = response.code;
          failure.savedSettings = response.savedSettings;
          reject(failure);
          return;
        }
        resolve(response);
      });
    }).finally(() => clearTimeout(timer));
  }

  async function load() {
    if (busy) return;
    const version = accountVersion;
    setBusy(true);
    try {
      const response = await send("kosaji.getSettings");
      applySettings(response.settings);
      if (response.setupRequired) {
        controls.oauthSetup.hidden = false;
        document.getElementById("extension-id").textContent = chrome.runtime.id;
        controls.connect.hidden = true;
      }
      if (version === accountVersion) renderAccount(response.state);
      showStatus("");
    } catch (error) {
      if (savedSettings) showStatus(error.message, true);
      else {
        showAccountStatus(error.message, true);
        controls.retrySettings.hidden = false;
      }
    } finally {
      setBusy(false);
    }
  }

  function applySettings(settings) {
    for (const [key, control] of fields) {
      if (typeof settings[key] === "boolean") control.checked = settings[key];
      else control.value = String(settings[key]);
    }
    validateSettings();
    savedSettings = settings;
    unconfirmedEdits = null;
    controls.settingsForm.hidden = false;
    controls.retrySettings.hidden = true;
    controls.reloadSettings.hidden = true;
  }

  function editedFields() {
    const edits = {};
    for (const [key, control] of fields) {
      const saved = savedSettings[key];
      const value = typeof saved === "boolean" ? control.checked
        : typeof saved === "number" && control.value !== "" ? Number(control.value) : control.value;
      // Reverting an unconfirmed edit to the original value is still an edit
      // if Chrome persisted the first attempt before its reply was lost.
      if (value !== saved || (unconfirmedEdits && Object.hasOwn(unconfirmedEdits, key))) edits[key] = value;
    }
    return edits;
  }

  function reconcileSettings() {
    if (busy || !pendingSettings) return;
    const latest = pendingSettings;
    pendingSettings = null;
    if (!savedSettings || fields.every(([key]) => savedSettings[key] === latest[key])) return;
    if (Object.keys(editedFields()).length) {
      if (controls.reloadSettings.hidden) {
        controls.reloadSettings.hidden = false;
        showStatus(t("settings_pending", "Settings changed elsewhere. Save to merge your edits or reload to discard them."));
      }
      return;
    }
    applySettings(latest);
    showStatus(t("settings_synced", "Updated settings from another tab or device."));
  }

  function validateSettings() {
    const workingDayValid = KosajiCalendarSettings.isWorkingDayValid(controls.workStart.value, controls.workEnd.value);
    controls.workEnd.setCustomValidity(workingDayValid ? "" : t(
      "invalid_working_hours", "Enter a start time and a later end time."
    ));
    const valid = KosajiCalendarSettings.isLaunchTimingValid({
      meetingLaunchEnabled: controls.meetingLaunchEnabled.checked,
      leadTimeMinutes: Number(controls.leadTime.value),
      maximumLateMinutes: Number(controls.lateLimit.value)
    });
    controls.lateLimit.setCustomValidity(valid ? "" : t(
      "invalid_launch_timing",
      "When Meeting Launch is enabled, the lead time and late allowance cannot both be zero."
    ));
  }

  function showAccountStatus(text, error = false) {
    controls.accountStatus.textContent = text;
    controls.accountStatus.classList.toggle("error", error);
  }

  function accountMode(state) {
    if (state.disconnectPending) return "cleanup";
    if (state.connected) return "connected";
    return !state.authorizationDisabled && state.lastSyncAt ? "expired" : "disconnected";
  }

  function renderAccount(state) {
    displayedAccount = accountMode(state);
    const lostConnection = displayedAccount === "expired";
    controls.connect.hidden = !controls.oauthSetup.hidden || Boolean(state.connected);
    controls.disconnect.hidden = !state.connected && !state.disconnectPending && !lostConnection;
    if (state.disconnectPending) {
      showAccountStatus(t(
        "calendar_disconnect_pending",
        "Calendar stopped syncing. Choose Disconnect again to finish removing Calendar data from Chrome."
      ), true);
      return;
    }
    if (!controls.oauthSetup.hidden) {
      showAccountStatus(t("oauth_setup_required", "This build needs a Google OAuth client ID before it can connect."));
      return;
    }
    if (lostConnection) {
      showAccountStatus(t("calendar_reconnect_required", "Google Calendar authorization expired. Reconnect to continue."), true);
      return;
    }
    showAccountStatus(state.connected
      ? t("account_connected", "Connected to the primary calendar.")
      : t("account_disconnected", "Google Calendar is not connected."));
  }

  async function save(event) {
    event.preventDefault();
    if (busy || !savedSettings) {
      return;
    }
    validateSettings();
    if (!controls.settingsForm.reportValidity()) return;
    const edits = editedFields();
    const version = accountVersion;
    setBusy(true);
    showStatus(t("status_saving", "Saving…"));
    try {
      if (unconfirmedEdits) {
        // Recheck only on explicit retry. Another editor's different value
        // still has to pass the worker's original conflict check.
        const { settings } = await send("kosaji.getSettings");
        savedSettings = { ...savedSettings };
        for (const [key, value] of Object.entries(unconfirmedEdits)) {
          if (settings[key] === value) savedSettings[key] = value;
        }
      }
      const response = await send("kosaji.updateSettings", { settings: edits, expectedSettings: savedSettings });
      applySettings(response.settings);
      if (response.state && version === accountVersion) renderAccount(response.state);
      showStatus(t("status_saved", "Saved."));
    } catch (error) {
      if (error.savedSettings) {
        applySettings(error.savedSettings);
        showStatus(t("settings_refresh_failed",
          "Settings saved, but the meeting schedule could not refresh. Save again to retry."), true);
        return;
      }
      if (error.code === "SAVE_UNCONFIRMED") unconfirmedEdits = edits;
      if (error.code === "SETTINGS_CHANGED" || unconfirmedEdits) controls.reloadSettings.hidden = false;
      showStatus(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  async function accountAction(type) {
    if (busy) {
      return;
    }
    const version = accountVersion;
    setBusy(true);
    try {
      const response = await send(type);
      if (version === accountVersion) renderAccount(response);
    } catch (error) {
      if (version !== accountVersion) return;
      if (error.code === "DISCONNECT_CLEANUP_PENDING") renderAccount({ connected: false, disconnectPending: true });
      else showAccountStatus(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  async function testZoom() {
    if (busy) {
      return;
    }
    setBusy(true);
    controls.testZoomStatus.hidden = true;
    try {
      await send("kosaji.testZoom");
    } catch (error) {
      controls.testZoomStatus.textContent = error.message;
      controls.testZoomStatus.hidden = false;
    } finally {
      setBusy(false);
    }
  }

  async function exportDiagnostics() {
    if (busy) {
      return;
    }
    const version = accountVersion;
    setBusy(true);
    const status = controls.diagnosticsStatus;
    status.hidden = true;
    status.classList.toggle("error", false);
    try {
      const response = await send("kosaji.exportDiagnostics");
      if (version !== accountVersion) {
        throw new Error(t("diagnostics_connection_changed", "Calendar connection changed. Export diagnostics again."));
      }
      if (response.report?.product !== "Kosaji Calendar") {
        throw new Error(t("diagnostics_unavailable", "Could not prepare diagnostics. Try again."));
      }
      const blob = new Blob([`${JSON.stringify(response.report, null, 2)}\n`], {
        type: "application/json"
      });
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `kosaji-calendar-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
        anchor.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      status.textContent = t("diagnostics_exported", "Download requested. Check Chrome’s downloads for the JSON file.");
    } catch (error) {
      status.textContent = error.message;
      status.classList.toggle("error", true);
    } finally {
      status.hidden = false;
      setBusy(false);
    }
  }

  function setBusy(value) {
    busy = value;
    if (!busy) reconcileSettings();
    document.querySelectorAll("button, input").forEach((element) => {
      element.disabled = value;
    });
  }

  function showStatus(message, error = false) {
    controls.saveStatus.textContent = message;
    controls.saveStatus.classList.toggle("error", error);
  }
})();
