(function initChooser() {
  "use strict";

  const choiceList = document.getElementById("choice-list");
  const choicePanel = document.getElementById("choice-panel");
  const empty = document.getElementById("empty");
  const error = document.getElementById("error");
  const loading = document.getElementById("loading");
  const retryLoad = document.getElementById("retry-load");
  const skipAll = document.getElementById("skip-all");
  const meetingTime = new Intl.DateTimeFormat(undefined, {
    weekday: "short", hour: "2-digit", minute: "2-digit"
  });
  let busy = false;
  let restoreAfterRequest;
  let accessVersion = 0;
  let refreshNeeded = false;
  let pendingUpdate;
  let displayed = new WeakMap();
  let records = [];
  let expiresAtMs;
  let expiryTimer;
  const ids = new URLSearchParams(window.location.search).getAll("choice");
  let choiceId = ids[0];
  // Only an unscoped chooser may request the first pending group.
  if (ids.length > 1 || (choiceId !== undefined && !/^\d+$/u.test(choiceId))) {
    render(null);
    return;
  }

  choiceList.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-choice-key]");
    const record = displayed.get(button);
    if (record) choose(record);
  });
  skipAll.addEventListener("click", skip);
  retryLoad.addEventListener("click", load);
  document.addEventListener?.("visibilitychange", expireChoice);
  chrome.storage?.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.kosajiCalendarState) return;
    const restore = !busy && captureFocus();
    const state = changes.kosajiCalendarState.newValue;
    const access = KosajiCalendarSettings.accountAccess(state);
    if (!access.connected) {
      accessVersion += 1;
      pendingUpdate = null;
      refreshNeeded = false;
      offerReload(state?.lastSyncAt && !access.authorizationDisabled
        ? t("calendar_reconnect_required", "Google Calendar authorization expired. Reconnect to continue.")
        : t("calendar_not_connected", "Google Calendar is not connected."));
    } else if (busy) {
      pendingUpdate = { pendingChoices: state.pendingChoices, launchClaims: state.launchClaims };
    } else {
      reconcileChoice(state);
    }
    if (restore) restore();
  });
  load();

  function reconcileChoice(state) {
    if (!records.length || expireChoice()) return;
    const choice = state.pendingChoices?.[choiceId];
    if (!choice) {
      // Another tab may have resolved this group. An in-progress launch
      // temporarily removes its own group and can still roll it back.
      if (records.some(record => Object.hasOwn(state.launchClaims ?? {}, record.key))) {
        // A second chooser must not queue a competing Open or Skip while
        // the first waits for Chrome. Retain the snapshot only for rollback.
        choicePanel.hidden = true;
        displayed = new WeakMap();
        choiceList.replaceChildren();
        showError(t("chooser_opening_elsewhere",
          "Another tab requested a meeting from this list. Check your tabs before trying again."));
        retryLoad.textContent = t("retry_button", "Retry");
        retryLoad.hidden = false;
        return;
      }
      render(null);
      error.hidden = true;
      return;
    }
    if (!validChoice(choice)) return offerReview();
    const current = new Map(choice.records.map(item => [item.key, item]));
    const unchanged = current.size === records.length && records.every(record => {
      const next = current.get(record.key);
      return next && next.title === record.title && next.meetingUrl === record.meetingUrl
        && next.start === record.start && next.endMs === record.endMs;
    });
    if (unchanged) {
      if (choicePanel.hidden) {
        render({ id: choiceId, records, expiresAtMs });
        error.hidden = true;
      }
      return;
    }
    // Replacing the list under a pointer could redirect a click to a new meeting.
    offerReview();
  }

  function offerReview() {
    offerReload(t("chooser_updated", "The meeting list changed. Review the current meetings before choosing."));
    retryLoad.textContent = t("review_meetings_button", "Review meetings");
  }

  function t(key, fallback) {
    return globalThis.KosajiI18n ? KosajiI18n.t(key, undefined, fallback) : fallback;
  }

  function requestError() {
    return new Error(t("generic_error", "Request failed."));
  }

  function missingReply(type, expired) {
    if (type !== "kosaji.openChoice" && type !== "kosaji.skipPendingChoice") {
      return expired ? new Error(t("options_read_timeout", "Kosaji Calendar did not respond. Try again.")) : requestError();
    }
    const failure = new Error(type === "kosaji.openChoice"
      ? t("join_unconfirmed", "Could not confirm that the meeting opened. Check your tabs before trying again.")
      : t("skip_all_unconfirmed", "Could not confirm Skip all. Reload the list to check which meetings remain."));
    failure.code = "CHOICE_UNCONFIRMED";
    return failure;
  }

  async function send(type, payload = {}) {
    const timeoutMs = type === "kosaji.openChoice" || type === "kosaji.refresh" ? 60_000 : 30_000;
    const response = await KosajiCalendarRequest({ type, choiceId, ...payload }, missingReply, timeoutMs);
    if (!response.ok) {
      const failure = response.message ? new Error(response.message) : requestError();
      failure.code = response.code;
      throw failure;
    }
    return response;
  }

  async function load() {
    if (busy) return;
    setBusy(true);
    try {
      await readChoice();
    } finally {
      setBusy(false);
    }
  }

  function validChoice(choice) {
    if (typeof choice?.id !== "string" || !choice.id || (choiceId !== undefined && choice.id !== choiceId)
      || (choice.startMs !== undefined && choice.id !== String(choice.startMs))
      || !Array.isArray(choice.records) || !choice.records.length
      || (choice.expiresAtMs !== undefined && !Number.isSafeInteger(choice.expiresAtMs))) return false;
    const keys = new Set();
    for (const record of choice.records) {
      if (typeof record?.key !== "string" || !record.key || keys.has(record.key)) return false;
      keys.add(record.key);
      const start = typeof record.start === "string" ? Date.parse(record.start) : NaN;
      if (!Number.isFinite(start) || (record.startMs !== undefined && record.startMs !== start)
        || (choice.startMs !== undefined && choice.startMs !== start)
        || (record.endMs !== undefined && (!Number.isSafeInteger(record.endMs) || record.endMs <= start
          || !Number.isFinite(new Date(record.endMs).getTime())))
        || (record.title !== undefined && typeof record.title !== "string")
        || (record.meetingUrl !== undefined && typeof record.meetingUrl !== "string")) return false;
    }
    return true;
  }

  async function readChoice() {
    const version = accessVersion;
    retryLoad.hidden = true;
    loading.hidden = false;
    try {
      if (refreshNeeded) {
        await send("kosaji.refresh");
        if (version !== accessVersion) return;
        refreshNeeded = false;
      }
      const { pendingChoice } = await send("kosaji.getPendingChoice");
      if (version !== accessVersion) return;
      if (pendingChoice !== null && !validChoice(pendingChoice)) throw requestError();
      render(pendingChoice);
    } catch (caught) {
      if (version === accessVersion) offerReload(caught.message);
    }
  }

  function offerReload(message) {
    render(null);
    empty.hidden = true;
    showError(message);
    retryLoad.textContent = refreshNeeded ? t("refresh_button", "Refresh") : t("retry_button", "Retry");
    retryLoad.hidden = false;
  }

  function expireChoice() {
    if (expiresAtMs === undefined || Date.now() < expiresAtMs) return false;
    const restore = !busy && captureFocus();
    accessVersion++;
    pendingUpdate = null;
    render(null);
    error.hidden = true;
    if (restore) restore();
    return true;
  }

  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    if (expiresAtMs === undefined) return false;
    if (expireChoice()) return true;
    expiryTimer = setTimeout(scheduleExpiry, expiresAtMs - Date.now());
    return false;
  }

  function render(choice) {
    loading.hidden = true;
    retryLoad.hidden = true;
    displayed = new WeakMap();
    if (choice) choiceId = choice.id;
    expiresAtMs = choice?.expiresAtMs;
    if (scheduleExpiry()) return;
    records = choice && Array.isArray(choice.records) ? choice.records : [];
    empty.hidden = records.length > 0;
    choicePanel.hidden = records.length === 0;
    choiceList.replaceChildren();
    records.forEach((record) => {
      const row = document.createElement("article");
      row.className = "choice";
      const copy = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = record.title || t("untitled_event", "Untitled event");
      const detail = document.createElement("small");
      const start = Date.parse(record.start);
      const end = Number.isSafeInteger(record.endMs) ? new Date(record.endMs).getTime() : NaN;
      detail.textContent = end > start ? meetingTime.formatRange(start, end) : meetingTime.format(start);
      copy.append(title, detail);
      const button = document.createElement("button");
      button.className = "primary";
      button.type = "button";
      button.dataset.choiceKey = record.key;
      displayed.set(button, record);
      button.textContent = t("open_this_meeting_button", "Open this meeting");
      button.ariaLabel = `${button.textContent} · ${title.textContent} · ${detail.textContent}`;
      row.append(copy, button);
      choiceList.append(row);
    });
  }

  function displayedRecords() {
    return records.map(({ key, title, meetingUrl, endMs }) => ({ key, title, meetingUrl, endMs }));
  }

  async function choose(record) {
    if (busy || expireChoice()) {
      return;
    }
    setBusy(true);
    const version = accessVersion;
    try {
      await send("kosaji.openChoice", {
        expectedRecords: displayedRecords(),
        key: record.key, expectedTitle: record.title, expectedMeetingUrl: record.meetingUrl, expectedEndMs: record.endMs
      });
      if (version === accessVersion) {
        render(null);
        window.close();
      }
    } catch (caught) {
      if (version !== accessVersion) return;
      if (caught.code === "CHOICE_CHANGED") {
        offerReview();
      } else if (caught.code === "MEETING_CHANGED") {
        refreshNeeded = true;
        offerReload(caught.message);
      } else {
        showActionError(caught);
      }
    } finally {
      setBusy(false);
    }
  }

  async function skip() {
    if (busy || choicePanel.hidden || !records.length || expireChoice()) {
      return;
    }
    setBusy(true);
    const version = accessVersion;
    try {
      await send("kosaji.skipPendingChoice", {
        expectedKeys: records.map(record => record.key),
        expectedRecords: displayedRecords()
      });
      if (version === accessVersion) render(null);
    } catch (caught) {
      if (version !== accessVersion) return;
      showActionError(caught);
      // Reload only this group. The new list needs a separate user decision.
      if (caught.code === "CHOICE_CHANGED") await readChoice();
    } finally {
      setBusy(false);
    }
  }

  function showActionError(caught) {
    if (caught.code === "CHOICE_UNCONFIRMED" || caught.code === "STORAGE_WRITE_UNCONFIRMED") {
      offerReload(caught.message);
      return;
    }
    if (caught.code === "CHOICE_NOT_FOUND" || caught.code === "AUTH_REQUIRED") render(null);
    showError(caught.message);
  }

  function captureFocus() {
    const control = document.activeElement;
    if (control !== retryLoad && control !== skipAll && control !== choiceList && !displayed.has(control)) return;
    const originalList = displayed;
    return () => {
      const active = document.activeElement;
      if (active && active !== document.body && active !== control) return;
      // A second Enter must never act on a different set of meetings.
      if (!retryLoad.hidden) retryLoad.focus();
      else if (!empty.hidden) empty.focus();
      else if (originalList !== displayed) choiceList.focus();
      else if (active !== control) control.focus();
    };
  }

  function setBusy(value) {
    busy = value;
    if (value) {
      restoreAfterRequest = captureFocus();
      error.hidden = true;
      error.textContent = "";
    }
    document.querySelectorAll("button").forEach((button) => {
      button.disabled = value;
    });
    if (!value && pendingUpdate) {
      const state = pendingUpdate;
      pendingUpdate = null;
      reconcileChoice(state);
    }
    if (!value) {
      restoreAfterRequest?.();
      restoreAfterRequest = null;
    }
  }

  function showError(message) {
    loading.hidden = true;
    error.textContent = message;
    error.hidden = false;
  }
})();
