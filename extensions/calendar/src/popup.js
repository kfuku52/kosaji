(function initPopup() {
  "use strict";

  const elements = Object.freeze({
    actionError: document.getElementById("action-error"),
    alertCount: document.getElementById("alert-count"),
    connect: document.getElementById("connect"),
    connectionError: document.getElementById("connection-error"),
    countdown: document.getElementById("countdown"),
    dashboard: document.getElementById("dashboard"),
    disconnected: document.getElementById("disconnected"),
    eventCount: document.getElementById("event-count"),
    freeCount: document.getElementById("free-count"),
    guardList: document.getElementById("guard-list"),
    guardSection: document.getElementById("guard-section"),
    joinNext: document.getElementById("join-next"),
    loading: document.getElementById("loading"),
    meetingTime: document.getElementById("meeting-time"),
    moreAlerts: document.getElementById("more-alerts"),
    moreEvents: document.getElementById("more-events"),
    nextActions: document.getElementById("next-actions"),
    nextFlags: document.getElementById("next-flags"),
    nextHeading: document.getElementById("next-heading"),
    nextSection: document.getElementById("next-section"),
    nextTime: document.getElementById("next-time"),
    openSettings: document.getElementById("open-settings"),
    pause: document.getElementById("pause"),
    refresh: document.getElementById("refresh"),
    retryLoad: document.getElementById("retry-load"),
    settingsError: document.getElementById("settings-error"),
    skipNext: document.getElementById("skip-next"),
    syncDetail: document.getElementById("sync-detail"),
    syncStatus: document.getElementById("sync-status"),
    todayDate: document.getElementById("today-date"),
    todayDeck: document.getElementById("today-deck"),
    upcomingEmpty: document.getElementById("upcoming-empty"),
    upcomingList: document.getElementById("upcoming-list"),
    upcomingSection: document.getElementById("upcoming-section")
  });

  const batchSize = 6;
  let eventLimit = batchSize;
  let alertLimit = batchSize;
  let dashboard = null;
  let setupRequired = false;
  let openingSettings = false;
  let accessVersion = 0;
  let pendingSettings = null;
  let pendingLocalRead = false;
  let awaitingJoinReview = false;
  let upcomingMeetings = new WeakMap();
  let pendingSkipFocus = null;
  let pendingRecoveryFocus = null;
  let busy = false;
  let countdownTimer = null;
  let deckTimer = null;
  let timeFormatter = null;
  let datedTimeFormatter = null;
  let today = null;
  const formattedTimes = new Map();
  const labels = new Map();

  elements.connect.addEventListener("click", () => setupRequired
    ? openSettings()
    : runAction("kosaji.authorize"));
  elements.refresh.addEventListener("click", () => runAction("kosaji.refresh"));
  elements.retryLoad.addEventListener("click", () => {
    if (document.activeElement === elements.retryLoad) pendingRecoveryFocus = elements.retryLoad;
    awaitingJoinReview = false;
    return load();
  });
  elements.pause.addEventListener("click", () => {
    runAction(dashboard && dashboard.paused ? "kosaji.resume" : "kosaji.pauseToday");
  });
  elements.openSettings.addEventListener("click", openSettings);
  elements.joinNext.addEventListener("click", () => {
    const event = dashboard && dashboard.deck && dashboard.deck.nextEvent;
    if (event) requestMeetingAction("kosaji.openNow", event, elements.joinNext);
  });
  elements.skipNext.addEventListener("click", () => {
    const event = dashboard && dashboard.deck && dashboard.deck.nextEvent;
    if (event) requestMeetingAction("kosaji.skipOnce", event);
  });
  elements.upcomingList.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-event-id]");
    const selected = upcomingMeetings.get(button);
    if (!selected || !dashboard?.connected || busy) return;
    if (selected.type === "kosaji.skipOnce" && document.activeElement === button) {
      pendingSkipFocus = { button, id: selected.event.id, startMs: selected.event.startMs };
    }
    requestMeetingAction(selected.type, selected.event, button);
  });
  elements.moreEvents.addEventListener("click", () => {
    if (!dashboard || busy || elements.moreEvents.hidden) return;
    const firstNew = elements.upcomingList.children.length;
    eventLimit += batchSize;
    renderUpcoming(dashboard.deck.events, dashboard.settings?.meetingGuardEnabled !== false);
    focusRow(elements.upcomingList, firstNew);
  });
  elements.moreAlerts.addEventListener("click", () => {
    if (!dashboard || busy || elements.moreAlerts.hidden) return;
    const firstNew = elements.guardList.children.length;
    alertLimit += batchSize;
    renderGuard(dashboard.deck.alerts, true);
    focusRow(elements.guardList, firstNew);
  });

  function focusRow(list, index) {
    const row = list.children[index];
    row.tabIndex = -1;
    row.focus();
  }

  chrome.storage?.onChanged.addListener((changes, area) => {
    if (setupRequired) return;
    if (area === "sync" && changes[KosajiCalendarSettings.STORAGE_KEY]) {
      if (busy) pendingSettings = KosajiCalendarSettings.normalizeSettings(changes[KosajiCalendarSettings.STORAGE_KEY].newValue);
      else if (dashboard) load(true);
      return;
    }
    if (area !== "local" || !changes.kosajiCalendarState) return;
    const { oldValue, newValue: state } = changes.kosajiCalendarState;
    const access = KosajiCalendarSettings.accountAccess(state);
    // Another popup, a chooser or an alarm may have changed the displayed
    // schedule. Read the retained deck from the worker without another sync.
    if (access.connected) {
      // A delayed claim or completion write says nothing about whether the
      // tab appeared. Leave the warning visible until the user's next read.
      if (awaitingJoinReview) return;
      if (busy) pendingLocalRead = true;
      else load(true);
      return;
    }
    // A failed first sign-in has its own feedback. Invalidate pending reads
    // only for removal, explicit disconnect or loss of an existing grant.
    const lostGrant = state?.lastSyncAt || oldValue?.connected || dashboard?.connected;
    if (state && !access.authorizationDisabled && !lostGrant) return;
    accessVersion++;
    pendingLocalRead = false;
    showDisconnected(state?.lastSyncAt && !access.authorizationDisabled
      ? t("calendar_reconnect_required", "Google Calendar authorization expired. Reconnect to continue.")
      : t("calendar_not_connected", "Google Calendar is not connected."));
  });

  load();

  async function openSettings() {
    if (busy || openingSettings) return;
    openingSettings = true;
    updateSettingsButtons();
    hideError(elements.settingsError);
    let timer;
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(reject, 10_000); });
      await Promise.race([chrome.runtime.openOptionsPage(), timeout]);
    } catch {
      showError(elements.settingsError, t("settings_open_failed", "Could not confirm that settings opened. Check your tabs and try again."));
    } finally {
      clearTimeout(timer);
      openingSettings = false;
      updateSettingsButtons();
    }
  }

  function updateSettingsButtons() {
    elements.openSettings.disabled = busy || openingSettings;
    if (setupRequired) elements.connect.disabled = busy || openingSettings;
  }

  function requestMeetingAction(type, event, button) {
    if (!busy && type === "kosaji.openNow" && document.activeElement === button) pendingRecoveryFocus = button;
    runAction(type, {
      eventId: event.id,
      startMs: event.startMs,
      expectedTitle: event.title,
      expectedEndMs: event.endMs,
      expectedMeetingUrl: event.meetingUrl
    });
  }

  function t(key, fallback, substitutions) {
    return globalThis.KosajiI18n
      ? KosajiI18n.t(key, substitutions, fallback)
      : fallback;
  }

  // Only for fixed labels shared by multiple rows in the same render.
  function rowLabel(key, fallback) {
    if (!labels.has(key)) labels.set(key, t(key, fallback));
    return labels.get(key);
  }

  function missingReply(type) {
    if (type === "kosaji.openNow") {
      const error = new Error(t("join_unconfirmed", "Could not confirm that the meeting opened. Check your tabs before trying again."));
      error.code = "JOIN_UNCONFIRMED";
      return error;
    }
    return new Error(t("options_read_timeout", "Kosaji Calendar did not respond. Try again."));
  }

  async function send(type, payload = {}) {
    const response = await KosajiCalendarRequest({ type, ...payload }, missingReply, payload.cachedOnly ? 30_000 : 60_000);
    if (!response.ok) {
      const error = new Error(response.message || t("generic_error", "Kosaji could not complete the request."));
      error.code = response.code;
      throw error;
    }
    const { deck } = response;
    if (typeof response.connected !== "boolean" || (response.connected &&
      (!Array.isArray(deck?.events) || !Array.isArray(deck.alerts) || !Array.isArray(deck.freeBlocks)))) {
      throw missingReply(type);
    }
    return response;
  }

  function finishRequest(version) {
    busy = false;
    setButtonsDisabled(false);
    const latest = pendingSettings;
    pendingSettings = null;
    const settingsChanged = version === accessVersion && dashboard && latest &&
      Object.keys(latest).some(key => dashboard.settings?.[key] !== latest[key]);
    if (pendingLocalRead || settingsChanged) return load(true);
    const recovery = pendingRecoveryFocus;
    pendingRecoveryFocus = null;
    if (recovery && (document.activeElement === recovery || document.activeElement === document.body)) {
      if (!elements.retryLoad.hidden) elements.retryLoad.focus();
      else if (dashboard && recovery === elements.retryLoad) {
        // A second Enter after Retry must not join a newly displayed meeting.
        elements.syncStatus.tabIndex = -1;
        elements.syncStatus.focus();
      }
    }
    // A storage notification can replace the row again after Skip once.
    // Focus the result only after the final read, and only for this meeting.
    const target = pendingSkipFocus;
    pendingSkipFocus = null;
    if (!target || !dashboard || (document.activeElement !== target.button && document.activeElement !== document.body)) return;
    const index = dashboard.deck.events.findIndex(event => event.id === target.id && event.startMs === target.startMs);
    if (elements.upcomingList.children[index]) focusRow(elements.upcomingList, index);
  }

  async function readDashboard(version, cachedOnly = false) {
    pendingLocalRead = false;
    try {
      const response = await send("kosaji.getDashboard", cachedOnly ? { cachedOnly: true } : {});
      if (version === accessVersion && !pendingLocalRead) render(response);
    } catch (error) {
      if (version === accessVersion) showLoadFailure(error);
    }
  }

  async function load(cachedOnly = false) {
    if (busy) return;
    const version = accessVersion;
    busy = true;
    setButtonsDisabled(true);
    try {
      await readDashboard(version, cachedOnly);
    } finally {
      finishRequest(version);
    }
  }

  async function runAction(type, payload) {
    if (busy) {
      return;
    }
    const version = accessVersion;
    busy = true;
    setButtonsDisabled(true);
    hideError(elements.actionError);
    hideError(elements.connectionError);
    try {
      const response = await send(type, payload);
      if (version === accessVersion && !pendingLocalRead) {
        render(response);
      }
    } catch (error) {
      if (version !== accessVersion && type !== "kosaji.authorize") return;
      if (type === "kosaji.authorize" || error.code === "AUTH_REQUIRED") {
        showDisconnected(error.message);
      } else if (error.code === "JOIN_UNCONFIRMED"
        || (type === "kosaji.openNow" && error.code === "STORAGE_WRITE_UNCONFIRMED")) {
        awaitingJoinReview = true;
        pendingLocalRead = false;
        showLoadFailure(error);
      } else if (!dashboard) {
        showLoadFailure(error);
      } else {
        // Pause, Resume and Skip persist before alarm cleanup. Check the
        // saved state without retrying the failed operation or network call.
        if (pendingLocalRead || type === "kosaji.pauseToday" || type === "kosaji.resume" || type === "kosaji.skipOnce") {
          pendingSettings = null;
          await readDashboard(version, true);
          if (version !== accessVersion || !dashboard) return;
        }
        if (type === "kosaji.refresh") {
          render({ ...dashboard, lastSyncError: error.message });
        }
        showError(elements.actionError, error.message);
      }
    } finally {
      finishRequest(version);
    }
  }

  function render(value) {
    if (value.setupRequired) {
      setupRequired = true;
      showDisconnected();
      document.getElementById("connect-title").textContent = t("oauth_setup_title", "Set up Google Calendar");
      document.getElementById("connect-description").textContent = t(
        "oauth_setup_required", "This build needs a Google OAuth client ID before it can connect."
      );
      elements.connect.textContent = t("oauth_setup_button", "View setup steps");
      return;
    }
    if (!value.connected) {
      showDisconnected(value.lastSyncError);
      return;
    }
    stopDeckTimer();
    timeFormatter = null;
    datedTimeFormatter = null;
    const date = new Date(Date.now());
    if (date.toDateString() !== today?.toDateString()) eventLimit = alertLimit = batchSize;
    today = date;
    formattedTimes.clear();
    labels.clear();
    dashboard = value;
    elements.loading.hidden = true;
    elements.disconnected.hidden = true;
    elements.dashboard.hidden = false;
    elements.retryLoad.hidden = true;
    hideError(elements.actionError);
    hideError(elements.connectionError);

    const deck = value.deck;
    elements.todayDate.textContent = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      weekday: "short"
    }).format(today);
    elements.eventCount.textContent = String(deck.eventCount);
    elements.meetingTime.textContent = duration(deck.totalMinutes);
    elements.freeCount.textContent = String(deck.freeBlocks.length);
    const invalidTiming = value.settings && !KosajiCalendarSettings.isLaunchTimingValid(value.settings);
    const warnings = [];
    if (invalidTiming) warnings.push(t("invalid_launch_timing", "When Meeting Launch is enabled, the lead time and late allowance cannot both be zero."));
    if (value.lastSyncError) warnings.push(value.lastSyncError);
    if (warnings.length) showError(elements.actionError, warnings.join(" "));
    const launchEnabled = value.settings?.meetingLaunchEnabled !== false;
    elements.syncStatus.textContent = launchEnabled && value.paused
      ? t("status_paused", "Meeting Launch paused")
      : invalidTiming
        ? t("status_invalid_launch_timing", "Meeting Launch needs valid timing")
        : value.lastSyncError
          ? t("status_using_saved_calendar", "Using saved Calendar data")
          : t("status_calendar_ready", "Calendar ready");
    elements.pause.hidden = !launchEnabled;
    elements.pause.textContent = value.paused
      ? t("resume_button", "Resume")
      : t("pause_today_button", "Pause today");
    const todayDeckEnabled = value.settings?.todayDeckEnabled !== false;
    const guardEnabled = value.settings?.meetingGuardEnabled !== false;
    elements.todayDeck.hidden = !todayDeckEnabled;
    elements.nextSection.hidden = !todayDeckEnabled;
    elements.upcomingSection.hidden = !todayDeckEnabled;

    renderNext(todayDeckEnabled ? deck.nextEvent : null, guardEnabled, launchEnabled);
    renderGuard(deck.alerts || [], guardEnabled);
    renderUpcoming(todayDeckEnabled ? deck.events || [] : [], guardEnabled);
    scheduleDeckRefresh(deck, value.settings, Date.parse(value.lastSyncAt));
  }

  function stopDeckTimer() {
    if (deckTimer !== null) clearTimeout(deckTimer);
    deckTimer = null;
  }

  function scheduleDeckRefresh(deck, settings, lastSyncMs) {
    const snapshot = Date.parse(deck.now);
    if (!Number.isFinite(snapshot)) {
      updateSyncDetail(lastSyncMs, Date.now());
      return;
    }
    // A shorter overlapping meeting may finish before the one on the Next card.
    const midnight = new Date(snapshot);
    let boundary = midnight.setHours(24, 0, 0, 0);
    for (const event of deck.events || []) {
      if (event.endMs > snapshot && event.endMs < boundary) boundary = event.endMs;
    }
    // A gap still qualifies at exactly the minimum. Its count can change
    // between meetings without any change to the cached calendar.
    const minimum = (settings?.minimumFreeBlockMinutes ?? KosajiCalendarSettings.DEFAULT_SETTINGS.minimumFreeBlockMinutes) * 60_000;
    const expiries = deck.freeBlocks.map(block => Date.parse(block.end) - minimum + 1);
    function schedule() {
      const now = Date.now();
      const remaining = expiries.filter(expiry => expiry > now);
      elements.freeCount.textContent = String(remaining.length);
      const nextMinute = updateSyncDetail(lastSyncMs, now);
      const next = Math.min(boundary, remaining[0] ?? boundary, nextMinute);
      deckTimer = setTimeout(refresh, Math.max(0, next - now));
    }
    function refresh() {
      if (busy) {
        deckTimer = setTimeout(refresh, 1000);
        return;
      }
      deckTimer = null;
      if (Date.now() < boundary) return schedule();
      return load();
    }
    schedule();
  }

  function eventTitle(event) {
    return event.title || rowLabel("untitled_event", "Untitled event");
  }

  function renderNext(event, guardEnabled, launchEnabled) {
    stopCountdown();
    elements.nextFlags.replaceChildren();
    if (!event) {
      elements.nextHeading.textContent = t("no_more_events", "No more events today");
      elements.nextTime.textContent = "";
      elements.countdown.textContent = "—";
      elements.nextActions.hidden = true;
      return;
    }

    elements.nextHeading.textContent = eventTitle(event);
    elements.nextTime.textContent = eventTimeRange(event);
    renderFlags(elements.nextFlags, event, guardEnabled);
    elements.nextActions.hidden = !event.meetingUrl;
    elements.skipNext.hidden = !canSkip(event, launchEnabled);
    updateCountdown(event.startMs);
  }

  function renderGuard(alerts, enabled) {
    elements.guardList.replaceChildren();
    const visible = enabled && alerts.length > 0;
    elements.guardSection.hidden = !visible;
    elements.moreAlerts.hidden = !visible || alerts.length <= alertLimit;
    if (!visible) {
      alertLimit = batchSize;
      return;
    }
    const itemCount = alerts.reduce((count, alert) => count + alert.flags.length, 0);
    elements.alertCount.textContent = String(itemCount);
    alerts.slice(0, alertLimit).forEach((alert) => {
      alert.flags.forEach((flag) => {
        const item = document.createElement("li");
        const copy = document.createElement("span");
        copy.textContent = `${formatTime(alert.start)} · ${eventTitle(alert)}: ${flagText(flag)}`;
        item.append(copy);
        elements.guardList.append(item);
      });
    });
  }

  function upcomingDetail(event, guardEnabled) {
    if (event.autoOpenSuppressed) return rowLabel("auto_open_suppressed", "Won’t open automatically");
    if (event.provider) return rowLabel("zoom_meeting_label", "Zoom meeting");
    if (guardEnabled && event.flags.includes("missing_link")) {
      return rowLabel("meeting_link_missing_short", "Meeting link missing");
    }
    return rowLabel("calendar_event_label", "Calendar event");
  }

  function canSkip(event, launchEnabled) {
    return launchEnabled && event.autoOpenEligible && !event.autoOpenSuppressed;
  }

  function renderUpcoming(events, guardEnabled) {
    upcomingMeetings = new WeakMap();
    elements.upcomingList.replaceChildren();
    if (!events.length) eventLimit = batchSize;
    elements.moreEvents.hidden = events.length <= eventLimit;
    const visibleEvents = events.slice(0, eventLimit);
    elements.upcomingEmpty.hidden = visibleEvents.length > 0;
    elements.upcomingList.hidden = visibleEvents.length === 0;

    visibleEvents.forEach((event, index) => {
      const row = document.createElement("li");
      row.className = "event-row";

      const time = document.createElement("time");
      time.dateTime = event.start;
      // The deck is sorted by start, including rows beyond Show more.
      const simultaneous = events[index - 1]?.startMs === event.startMs || events[index + 1]?.startMs === event.startMs;
      const range = event.end ? eventTimeRange(event) : formatTime(event.start);
      time.textContent = simultaneous ? range : formatTime(event.start);
      time.title = range;

      const copy = document.createElement("div");
      copy.className = "event-copy";
      const title = document.createElement("strong");
      title.textContent = eventTitle(event);
      title.title = title.textContent;
      const detail = document.createElement("small");
      detail.textContent = upcomingDetail(event, guardEnabled);
      copy.append(title, detail);

      row.append(time, copy);
      if (event.meetingUrl) {
        const addAction = (type, label, className) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = className;
          button.dataset.eventId = event.id;
          button.dataset.startMs = String(event.startMs);
          upcomingMeetings.set(button, { type, event });
          button.textContent = label;
          button.ariaLabel = `${label} · ${title.textContent} · ${range}`;
          row.append(button);
        };
        if (canSkip(event, dashboard.settings?.meetingLaunchEnabled !== false)) {
          addAction("kosaji.skipOnce", rowLabel("skip_once_button", "Skip once"), "text-button skip-small");
        }
        addAction("kosaji.openNow", rowLabel("join_button", "Join"), "join-small");
      }
      elements.upcomingList.append(row);
    });
  }

  function renderFlags(container, event, guardEnabled) {
    if (event.provider === "zoom") {
      addChip(container, rowLabel("zoom_meeting_label", "Zoom meeting"), "");
    }
    if (event.autoOpenSuppressed) {
      addChip(container, rowLabel("auto_open_suppressed", "Won’t open automatically"), "");
    }
    if (!guardEnabled) return;
    event.flags.forEach((flag) => {
      addChip(
        container,
        flagText(flag),
        flag === "overlap" || flag === "missing_link" ? "danger" : "warning"
      );
    });
  }

  function addChip(container, text, style) {
    const chip = document.createElement("span");
    chip.className = `chip${style ? ` ${style}` : ""}`;
    chip.textContent = text;
    container.append(chip);
  }

  const flagLabels = {
    get missing_link() { return rowLabel("flag_missing_link", "Meeting link missing"); },
    get needs_action() { return rowLabel("flag_needs_action", "Response needed"); },
    get overlap() { return rowLabel("flag_overlap", "Overlapping event"); },
    get provisional() { return rowLabel("flag_provisional", "Event not confirmed"); },
    get tentative() { return rowLabel("flag_tentative", "Tentative"); }
  };

  function flagText(flag) {
    return flagLabels[flag] || flag;
  }

  function updateCountdown(startMs) {
    const delta = Number(startMs) - Date.now();
    if (delta <= 0) {
      countdownTimer = null;
      elements.countdown.textContent = t("in_progress", "In progress");
      return;
    }
    const minutes = Math.floor(delta / 60_000);
    // Keep the one-second display cadence but skip ticks that would show
    // the same whole minute. Recompute from the clock after every wakeup.
    const secondsToChange = minutes >= 1 ? Math.floor((delta % 60_000) / 1000) + 1 : 1;
    countdownTimer = setTimeout(() => updateCountdown(startMs), secondsToChange * 1000);
    if (minutes >= 60) {
      const hours = Math.floor(minutes / 60);
      const remainder = minutes % 60;
      elements.countdown.textContent = t(
        "starts_in_hours",
        `in ${hours}h ${remainder}m`,
        [String(hours), String(remainder)]
      );
      return;
    }
    if (minutes >= 1) {
      elements.countdown.textContent = t(
        "starts_in_minutes",
        `in ${minutes}m`,
        [String(minutes)]
      );
      return;
    }
    const seconds = Math.max(1, Math.ceil(delta / 1000));
    elements.countdown.textContent = t(
      "starts_in_seconds",
      `in ${seconds}s`,
      [String(seconds)]
    );
  }

  function stopCountdown() {
    if (countdownTimer !== null) {
      clearTimeout(countdownTimer);
      countdownTimer = null;
    }
  }

  function duration(minutes) {
    if (minutes < 60) {
      return t("duration_minutes", `${minutes}m`, [String(minutes)]);
    }
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    return remainder
      ? t("duration_hours_minutes", `${hours}h ${remainder}m`, [String(hours), String(remainder)])
      : t("duration_hours", `${hours}h`, [String(hours)]);
  }

  function eventTimeRange(event) {
    return `${formatTime(event.start)}–${formatTime(event.end)}`;
  }

  function formatTime(value) {
    if (formattedTimes.has(value)) return formattedTimes.get(value);
    const date = new Date(value);
    const options = { hour: "2-digit", minute: "2-digit" };
    const sameDay = date.toDateString() === today.toDateString();
    const formatter = sameDay
      ? (timeFormatter ||= new Intl.DateTimeFormat(undefined, options))
      : (datedTimeFormatter ||= new Intl.DateTimeFormat(undefined, { ...options, month: "numeric", day: "numeric" }));
    const result = formatter.format(date);
    formattedTimes.set(value, result);
    return result;
  }

  function updateSyncDetail(lastSyncMs, now) {
    if (!Number.isFinite(lastSyncMs)) {
      elements.syncDetail.textContent = "";
      return Infinity;
    }
    const minutes = Math.max(0, Math.floor((now - lastSyncMs) / 60_000));
    const age = minutes < 1
      ? t("just_now", "just now")
      : t("minutes_ago", `${minutes}m ago`, [String(minutes)]);
    elements.syncDetail.textContent = t("last_synced", `Updated ${age}`, [age]);
    return lastSyncMs + (minutes + 1) * 60_000;
  }

  function clearDeck() {
    dashboard = null;
    pendingSkipFocus = null;
    stopDeckTimer();
    formattedTimes.clear();
    renderNext(null, false, false);
    renderGuard([], false);
    renderUpcoming([], false);
    for (const field of ["eventCount", "meetingTime", "alertCount", "freeCount", "syncDetail", "syncStatus"]) {
      elements[field].textContent = "";
    }
  }

  function showDisconnected(errorMessage) {
    awaitingJoinReview = false;
    clearDeck();
    elements.loading.hidden = true;
    elements.dashboard.hidden = true;
    elements.disconnected.hidden = false;
    elements.retryLoad.hidden = true;
    hideError(elements.actionError);
    hideError(elements.connectionError);
    if (errorMessage) {
      showError(elements.connectionError, errorMessage);
    }
  }

  function showLoadFailure(error) {
    if (error.code === "AUTH_REQUIRED") {
      showDisconnected(error.message);
      return;
    }
    clearDeck();
    elements.loading.hidden = true;
    elements.dashboard.hidden = true;
    elements.disconnected.hidden = true;
    elements.retryLoad.hidden = false;
    hideError(elements.connectionError);
    showError(elements.actionError, error.message);
  }

  function showError(element, message) {
    element.textContent = message;
    element.hidden = false;
  }

  function hideError(element) {
    element.textContent = "";
    element.hidden = true;
  }

  function setButtonsDisabled(disabled) {
    document.querySelectorAll("button").forEach((button) => {
      button.disabled = disabled;
    });
    updateSettingsButtons();
  }
})();
