"use strict";

importScripts("settings.js", "core.js", "calendar-api.js");

const Settings = globalThis.KosajiCalendarSettings;
const Core = globalThis.KosajiCalendarCore;
const CalendarApi = globalThis.KosajiCalendarApi;
const calendar = CalendarApi.createClient({ chromeApi: chrome, fetchFn: fetch });
const clientId = chrome.runtime.getManifest().oauth2?.client_id;
const setupRequired = !clientId || clientId.includes("development-only");

const STATE_KEY = "kosajiCalendarState";
const SYNC_ALARM = "kosaji.calendar.sync";
const RESUME_ALARM = "kosaji.calendar.resume";
const MEETING_ALARM_PREFIX = "kosaji.meeting.";
const CONFLICT_NOTIFICATION_PREFIX = "kosaji.conflict.";
const CHANGE_NOTIFICATION_PREFIX = "kosaji.change.";
const SYNC_PERIOD_MINUTES = 10;
const CHROME_REPLY_TIMEOUT_MS = 8_000;
const CACHE_FRESHNESS_MS = 2 * 60_000;
const CACHE_RETENTION_MS = 24 * 60 * 60_000;
const CHOICE_RETENTION_MS = 2 * 60 * 60_000;
const DIAGNOSTIC_RETENTION_MS = 30 * 24 * 60 * 60_000;
const HISTORY_LIMIT = 100;
const DIAGNOSTIC_CODES = new Set([
  "API_UNAVAILABLE", "AUTH_FAILED", "AUTH_REQUIRED", "CALENDAR_ACCESS_DENIED", "CALENDAR_ALARM_FAILED", "CALENDAR_INVALID_RESPONSE",
  "CALENDAR_PAGINATION_FAILED", "CALENDAR_REQUEST_FAILED", "CALENDAR_REQUEST_TIMEOUT", "EVENT_ID_REQUIRED",
  "CHROME_RESPONSE_TIMEOUT", "EVENT_NOT_FOUND", "JOIN_UNCONFIRMED", "LAUNCH_CANCELLED", "MEETING_RECHECK_FAILED",
  "STORAGE_READ_FAILED", "STORAGE_WRITE_FAILED", "STORAGE_WRITE_UNCONFIRMED", "TAB_OPEN_FAILED",
  "UNEXPECTED_ERROR", "UNSAFE_MEETING_URL"
]);
const DIAGNOSTIC_OUTCOMES = {
  alarm: new Set(["failed", "cleanup_failed", "restore_failed"]),
  sync: new Set(["success", "failed"]),
  meeting_launch: new Set([
    "automatic", "manual", "manual_choice", "disabled", "paused", "skipped_once", "stale", "stale_after_recheck",
    "recheck_failed", "changed", "ended", "blocked_url", "duplicate", "recovered_claim", "choice_required", "choice_skipped"
  ])
};
const CHOICE_PAGE_DEBOUNCE_MS = 2_000;
let operationQueue = Promise.resolve();
let activeCalendarRead = null;
let choicePageOpening = null;
let lastChoicePageOpenedAt = 0;
let lastChoicePageId = null;
const recentManualLaunches = new Map();
const pendingLaunchStops = new Set();
const unconfirmedWrites = new Map();

chrome.tabs.onRemoved.addListener((tabId) => {
  runSerialized(() => {
    for (const [key, launch] of recentManualLaunches) {
      if (launch.tabId === tabId) recentManualLaunches.delete(key);
    }
  }).catch(() => undefined);
});

chrome.runtime.onInstalled.addListener(() => {
  runSerialized(initialize).catch(() => undefined);
});

chrome.runtime.onStartup.addListener(() => {
  runSerialized(initialize).catch(() => undefined);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  runSerialized(() => handleAlarm(alarm)).catch((error) => {
    if (error?.code === "DISCONNECTING") return;
    runSerialized(() => recordDiagnostic("alarm", "failed", null, error)).catch(() => undefined);
  });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "sync" && changes[Settings.STORAGE_KEY]) {
    const settings = Settings.normalizeSettings(changes[Settings.STORAGE_KEY].newValue);
    runSerialized(() => refreshSchedule(false), launchStop({ type: "kosaji.updateSettings", settings }))
      .catch(() => undefined);
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  runSerialized(() => routeMessage(message), launchStop(message))
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((error) => sendResponse(failure(error)));
  return true;
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (notificationId.startsWith(CONFLICT_NOTIFICATION_PREFIX)) {
    runSerialized(() => openChoicePage(notificationId.slice(CONFLICT_NOTIFICATION_PREFIX.length))).catch(() => undefined);
  }
});

chrome.notifications.onButtonClicked.addListener((notificationId, buttonIndex) => {
  if (!notificationId.startsWith(CONFLICT_NOTIFICATION_PREFIX)) {
    return;
  }
  if (buttonIndex === 0) {
    runSerialized(() => openChoicePage(notificationId.slice(CONFLICT_NOTIFICATION_PREFIX.length))).catch(() => undefined);
  } else if (buttonIndex === 1) {
    runSerialized(() => skipPendingChoice(notificationId.slice(CONFLICT_NOTIFICATION_PREFIX.length))).catch(() => undefined);
  }
});

runSerialized(initialize).catch(() => undefined);

function launchStop(request) {
  if (request?.type === "kosaji.disconnect" || request?.type === "kosaji.pauseToday"
    || request?.type === "kosaji.skipOnce" || request?.type === "kosaji.updateSettings") return request;
  return null;
}

function automaticLaunchStopped(record, settings) {
  for (const stop of pendingLaunchStops) {
    if (stop.type === "kosaji.updateSettings") {
      const next = Settings.normalizeSettings({ ...settings, ...stop.settings });
      const deltaMs = Date.now() - record.startMs;
      // Changing tentative eligibility can change the entire simultaneous group.
      if (!next.meetingLaunchEnabled || Settings.isPaused(next, new Date()) || Settings.isPaused(next, new Date(record.startMs))
        || !Settings.isLaunchTimingValid(next)
        || next.includeTentative !== settings.includeTentative
        || (next.leadTimeMinutes < settings.leadTimeMinutes && deltaMs < -next.leadTimeMinutes * 60_000)
        || deltaMs > next.maximumLateMinutes * 60_000) return true;
      continue;
    }
    if (stop.type !== "kosaji.skipOnce") return true;
    if (stop.eventId === record.eventId && Number(stop.startMs) === record.startMs
      && matchesDisplayedMeeting(record, stop)) return true;
  }
  return false;
}

function runSerialized(task, stop) {
  // Let in-flight launches see queued stop requests immediately. State writes
  // still run in order and a failed request cannot block a later launch.
  if (stop) pendingLaunchStops.add(stop);
  if (stop?.type === "kosaji.disconnect") activeCalendarRead?.abort(disconnectingError());
  const run = () => {
    if (stop) pendingLaunchStops.delete(stop);
    return task();
  };
  const operation = operationQueue.then(run, run);
  operationQueue = operation.catch(() => undefined);
  return operation;
}

function disconnectingError() {
  return CalendarApi.codedError("DISCONNECTING", message(
    "calendar_disconnecting", "Calendar is disconnecting. The refresh was cancelled."
  ));
}

function disconnectQueued() {
  return [...pendingLaunchStops].some(stop => stop.type === "kosaji.disconnect");
}

// Serialized tasks have at most one read in flight. Stop that read promptly
// without letting disconnect race an earlier storage write or consent prompt.
async function readCalendar(read) {
  if (disconnectQueued()) throw disconnectingError();
  const controller = new AbortController();
  activeCalendarRead = controller;
  try {
    const result = await read(controller.signal);
    controller.signal.throwIfAborted();
    return result;
  } finally {
    activeCalendarRead = null;
  }
}

async function initialize() {
  await ensureSettings();
  await ensureSyncAlarm(await getAllAlarms());
  await refreshSchedule(false);
}

function emptyState() {
  return {
    connected: false,
    authorizationDisabled: false,
    disconnectPending: false,
    lastSyncAt: null,
    lastSyncAttemptAt: null,
    lastSyncError: null,
    events: [],
    scheduled: {},
    openedKeys: [],
    skippedKeys: [],
    launchClaims: {},
    pendingChoice: null,
    pendingChoices: {},
    diagnostics: []
  };
}

function normalizeState(value) {
  const access = Settings.accountAccess(value);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ...emptyState(), ...access };
  }
  const choices = normalizeChoices(value);
  return {
    ...access,
    connected: !setupRequired && access.connected,
    lastSyncAt: typeof value.lastSyncAt === "string" ? value.lastSyncAt : null,
    lastSyncAttemptAt: typeof value.lastSyncAttemptAt === "string"
      ? value.lastSyncAttemptAt
      : null,
    lastSyncError: typeof value.lastSyncError === "string" ? value.lastSyncError : null,
    events: Array.isArray(value.events) ? value.events : [],
    scheduled: value.scheduled && typeof value.scheduled === "object" && !Array.isArray(value.scheduled)
      ? value.scheduled : {},
    openedKeys: Array.isArray(value.openedKeys) ? value.openedKeys : [],
    skippedKeys: Array.isArray(value.skippedKeys) ? value.skippedKeys : [],
    launchClaims: value.launchClaims && typeof value.launchClaims === "object"
      ? value.launchClaims
      : {},
    pendingChoices: choices,
    pendingChoice: Object.values(choices)[0] || null,
    diagnostics: Array.isArray(value.diagnostics) ? value.diagnostics.slice(-HISTORY_LIMIT) : []
  };
}

// Keep the old single-choice view readable while migrating persisted state.
function normalizeChoices(value) {
  const choices = {};
  const candidates = value.pendingChoices && typeof value.pendingChoices === "object"
    ? Object.values(value.pendingChoices) : [];
  if (!candidates.length && value.pendingChoice) candidates.push(value.pendingChoice);
  for (const choice of candidates) {
    if (!choice || !Number.isFinite(choice.startMs) || !Array.isArray(choice.records)) continue;
    const id = String(choice.startMs);
    choices[id] = { ...choice, id };
  }
  return choices;
}

function setChoices(state, choices) {
  state.pendingChoices = choices;
  state.pendingChoice = Object.values(choices)[0] || null;
}

function findChoice(state, id) {
  if (!state.connected || state.authorizationDisabled) return null;
  if (id === undefined) return state.pendingChoice;
  if (typeof id !== "string" && !Number.isSafeInteger(id)) return null;
  return Object.hasOwn(state.pendingChoices, id) ? state.pendingChoices[id] : null;
}

function removeChoice(state, id) {
  const choices = { ...state.pendingChoices };
  delete choices[id];
  setChoices(state, choices);
}

function reconcilePendingChoices(state, events, now) {
  const previous = Object.values(state.pendingChoices);
  const choices = {};
  const changed = [];
  const signature = records => JSON.stringify(records.map(record => record
    && [record.key, record.title, record.meetingUrl, record.endMs]));
  for (const choice of previous) {
    if (pendingChoiceIsExpired(choice, now.getTime())) continue;
    const records = events
      .filter(event => event.startMs === choice.startMs && event.autoOpenEligible)
      .map(event => Core.buildManualRecord(event, now))
      .filter(record => record && !state.openedKeys.includes(record.key)
        && !state.skippedKeys.includes(record.key) && !state.launchClaims[record.key]);
    // A remaining single candidate still requires the user's explicit choice.
    if (records.length) {
      choices[choice.id] = { ...choice, records };
      if (signature(choice.records) !== signature(records)) changed.push(choices[choice.id]);
    }
  }
  setChoices(state, choices);
  return { changed, removed: previous.filter(choice => !choices[choice.id]) };
}

function failure(error) {
  const code = typeof error?.code === "string" ? error.code : "UNEXPECTED_ERROR";
  let text = typeof error?.message === "string" ? error.message : "Kosaji could not complete the request.";
  if (code === "AUTH_FAILED") {
    text = message("calendar_connect_failed", "Could not connect to Google Calendar. Check your Google account and try again.");
  } else if (code === "AUTH_REQUIRED") {
    text = message("calendar_reconnect_required", "Google Calendar authorization expired. Reconnect to continue.");
  } else if (code === "CALENDAR_ACCESS_DENIED") {
    text = message("calendar_access_denied", "Google Calendar denied access. Check your permissions and try again.");
  } else if (code === "CALENDAR_REQUEST_TIMEOUT") {
    text = message("calendar_request_timeout", "Google Calendar did not respond in time. Try again.");
  } else if (code === "CHROME_RESPONSE_TIMEOUT") {
    text = message("calendar_chrome_timeout", "Chrome did not respond in time. Check your schedule and try again.");
  } else if (["CALENDAR_REQUEST_FAILED", "CALENDAR_INVALID_RESPONSE", "CALENDAR_PAGINATION_FAILED"].includes(code)) {
    text = message("calendar_refresh_failed", "Could not refresh Google Calendar. Try again.");
  }
  return {
    ok: false,
    code,
    message: text
  };
}

function unconfirmedWriteError() {
  return CalendarApi.codedError("STORAGE_WRITE_UNCONFIRMED", message(
    "calendar_storage_unconfirmed", "Chrome has not confirmed the save. Check your Calendar data before trying again."
  ));
}

// Only used after a lost write reply. Chrome may reorder dictionary keys.
function storageSnapshot(value) {
  return JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

async function storageGet(area, key) {
  const pending = unconfirmedWrites.get(key);
  try {
    const result = await waitForChrome(new Promise((resolve, reject) => {
      area.get(key, value => {
        const error = chrome.runtime.lastError;
        if (error) reject(error);
        else resolve(value);
      });
    }));
    // Chrome returns an empty object for a missing key on first run.
    if (result && typeof result === "object" && !Array.isArray(result)
      && (Object.hasOwn(result, key) || Object.keys(result).length === 0)
      && (!pending || storageSnapshot(result[key]) === pending.snapshot)) {
      if (pending) unconfirmedWrites.delete(key);
      return result[key];
    }
  } catch (error) {
    if (!pending && error?.code === "CHROME_RESPONSE_TIMEOUT") throw error;
  }
  if (pending) throw unconfirmedWriteError();
  throw CalendarApi.codedError("STORAGE_READ_FAILED", message(
    "calendar_storage_read_failed", "Could not read saved Calendar data from Chrome. Try again."
  ));
}

async function storageSet(area, key, value) {
  // A timeout does not cancel the write. Do not race it with a rollback
  // or another change until a read confirms it or Chrome finally replies.
  if (unconfirmedWrites.has(key)) throw unconfirmedWriteError();
  const write = new Promise((resolve, reject) => {
    area.set({ [key]: value }, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(error);
      else resolve();
    });
  });
  try {
    await waitForChrome(write);
  } catch (error) {
    if (error?.code === "CHROME_RESPONSE_TIMEOUT") {
      const pending = { snapshot: storageSnapshot(value) };
      unconfirmedWrites.set(key, pending);
      const release = () => {
        if (unconfirmedWrites.get(key) === pending) unconfirmedWrites.delete(key);
      };
      write.then(release, release);
      await storageGet(area, key);
      return;
    }
    throw CalendarApi.codedError("STORAGE_WRITE_FAILED", message(
      "calendar_storage_write_failed", "Could not save Calendar data in Chrome. Try again."
    ));
  }
}

function syncSet(value) {
  return storageSet(chrome.storage.sync, Settings.STORAGE_KEY, value);
}

async function loadState() {
  const state = normalizeState(await storageGet(chrome.storage.local, STATE_KEY));
  const retention = pruneStateForRetention(state, Date.now());
  if (retention.changed) {
    await writeRetainedState(retention);
  }
  return retention.state;
}

async function saveState(state) {
  const retention = pruneStateForRetention(normalizeState(state), Date.now());
  await writeRetainedState(retention);
  return retention.state;
}

async function writeRetainedState({ state, expiredChoiceIds }) {
  await storageSet(chrome.storage.local, STATE_KEY, state);
  // Conflict prompts can outlive the worker. Hide their actions while the
  // account is unavailable but keep unexpired choices for reconciliation.
  const hidden = state.connected && !state.authorizationDisabled
    ? expiredChoiceIds : [...expiredChoiceIds, ...Object.keys(state.pendingChoices)];
  for (const id of hidden) {
    await clearNotification(`${CONFLICT_NOTIFICATION_PREFIX}${id}`);
  }
}

async function loadSettings() {
  return Settings.normalizeSettings(await storageGet(chrome.storage.sync, Settings.STORAGE_KEY));
}

async function ensureSettings() {
  const stored = await storageGet(chrome.storage.sync, Settings.STORAGE_KEY);
  const normalized = Settings.normalizeSettings(stored);
  if (!stored) {
    await syncSet(normalized);
  }
  return normalized;
}

// Bound individual Chrome calls so a lost reply cannot hold the serialized
// worker queue. Only the caller may continue with more scheduling or cleanup.
async function waitForChrome(pending) {
  const deadline = Date.now() + CHROME_REPLY_TIMEOUT_MS;
  const timeout = () => CalendarApi.codedError("CHROME_RESPONSE_TIMEOUT", "Chrome response timed out.");
  let timer;
  try {
    const result = await Promise.race([pending, new Promise((_, reject) => {
      timer = setTimeout(() => reject(timeout()), CHROME_REPLY_TIMEOUT_MS);
    })]);
    if (Date.now() >= deadline) throw timeout();
    return result;
  } finally {
    clearTimeout(timer);
  }
}

function alarmErrorMessage() {
  return message("calendar_alarm_failed", "Could not update meeting alarms in Chrome. Refresh to try again.");
}

async function alarmRequest(start) {
  try {
    return await waitForChrome(start());
  } catch (error) {
    if (error?.code === "CHROME_RESPONSE_TIMEOUT") throw error;
    throw CalendarApi.codedError("CALENDAR_ALARM_FAILED", alarmErrorMessage());
  }
}

function getAllAlarms() {
  return alarmRequest(() => new Promise((resolve, reject) => {
    chrome.alarms.getAll((alarms) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(error);
        return;
      }
      // Treat an unreadable list as unfinished cleanup, even on disconnect.
      if (!Array.isArray(alarms) || alarms.some(alarm => typeof alarm?.name !== "string")
        || new Set(alarms.map(alarm => alarm.name)).size !== alarms.length) {
        reject(new Error("Could not confirm the Chrome alarm list."));
        return;
      }
      resolve(alarms);
    });
  }));
}

function clearAlarm(name) {
  return alarmRequest(() => new Promise((resolve, reject) => {
    chrome.alarms.clear(name, (cleared) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(error);
        return;
      }
      if (typeof cleared !== "boolean") {
        reject(new Error("Could not confirm Chrome alarm removal."));
        return;
      }
      resolve(cleared);
    });
  }));
}

function createAlarm(name, details) {
  return alarmRequest(() => chrome.alarms.create(name, details));
}

async function ensureSyncAlarm(alarms) {
  if (!alarms.some(alarm => alarm.name === SYNC_ALARM && alarm.periodInMinutes === SYNC_PERIOD_MINUTES)) {
    await createAlarm(SYNC_ALARM, {
      delayInMinutes: SYNC_PERIOD_MINUTES,
      periodInMinutes: SYNC_PERIOD_MINUTES
    });
  }
}

async function syncMeetingAlarms(scheduled, { repairSyncTimer = false } = {}) {
  const alarms = await getAllAlarms();
  if (repairSyncTimer) await ensureSyncAlarm(alarms);
  const pending = new Map(Object.entries(scheduled));
  const obsolete = [];
  for (const alarm of alarms) {
    if (!alarm.name.startsWith(MEETING_ALARM_PREFIX)) continue;
    const record = pending.get(alarm.name);
    if (!record) obsolete.push(alarm.name);
    else if (alarm.scheduledTime === record.openAtMs && alarm.periodInMinutes === undefined) pending.delete(alarm.name);
  }
  await finishCleanup(obsolete.map(clearAlarm));
  // Creating an alarm with the same name updates its time without a gap.
  for (const [name, record] of pending) {
    await createAlarm(name, { when: record.openAtMs });
  }
}

function clearMeetingAlarms() {
  return syncMeetingAlarms({});
}

// Once removal is committed, a stale alarm no longer has a record to run.
// The next sync retries cleanup. Keep the launch result and any prompt usable.
async function clearCompletedAlarms(state, names) {
  if (!names.length) return;
  try {
    await finishCleanup(names.map(clearAlarm));
  } catch (error) {
    state.diagnostics = appendDiagnostic(state.diagnostics,
      diagnosticEntry("alarm", "cleanup_failed", null, error));
    await saveState(state);
  }
}

function keyStartMs(key) {
  const value = Number(String(key).split(":").pop());
  return Number.isFinite(value) ? value : 0;
}

function pruneKeys(keys, nowMs) {
  // These keys control future launches. A count limit could silently re-arm
  // an upcoming meeting after a large Skip all, even on the very next sync.
  const cutoff = nowMs - CACHE_RETENTION_MS;
  return [...new Set(keys)].filter(key => keyStartMs(key) >= cutoff);
}

function timestampMs(value) {
  const parsed = typeof value === "string" ? new Date(value).getTime() : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function eventCacheIsExpired(state, nowMs) {
  const lastSyncMs = timestampMs(state.lastSyncAt);
  return (
    !lastSyncMs
    || lastSyncMs > nowMs + CACHE_FRESHNESS_MS
    || nowMs - lastSyncMs >= CACHE_RETENTION_MS
  );
}

function choiceDeadline(choice) {
  return Math.min(timestampMs(choice.createdAt), Number(choice.startMs)) + CHOICE_RETENTION_MS;
}

function pendingChoiceIsExpired(choice, nowMs) {
  if (!choice || typeof choice !== "object") {
    return false;
  }
  const createdAtMs = timestampMs(choice.createdAt);
  const startMs = Number(choice.startMs);
  return (
    !createdAtMs
    || createdAtMs > nowMs + CACHE_FRESHNESS_MS
    || !Number.isFinite(startMs)
    || nowMs >= choiceDeadline(choice)
  );
}

function matchesScheduledAlarm(name, record) {
  if (typeof record?.eventId !== "string" || !record.eventId
    || !Number.isSafeInteger(record.startMs) || !Number.isSafeInteger(record.openAtMs)) return false;
  const event = { id: record.eventId, startMs: record.startMs };
  return record.alarmName === name && name === Core.alarmName(event) && record.key === Core.meetingKey(event);
}

function pruneStateForRetention(state, nowMs) {
  let changed = false;
  const previousChoices = state.pendingChoices;
  const cacheExpired = eventCacheIsExpired(state, nowMs);
  if (cacheExpired && (
    state.events.length
    || Object.keys(state.scheduled).length
    || Object.keys(state.launchClaims).length
    || state.openedKeys.length
    || state.skippedKeys.length
    || state.pendingChoice
  )) {
    state.events = [];
    state.scheduled = {};
    state.launchClaims = {};
    state.openedKeys = [];
    state.skippedKeys = [];
    setChoices(state, {});
    changed = true;
  }

  const openedKeys = pruneKeys(state.openedKeys, nowMs);
  const skippedKeys = pruneKeys(state.skippedKeys, nowMs);
  if (JSON.stringify(openedKeys) !== JSON.stringify(state.openedKeys)) {
    state.openedKeys = openedKeys;
    changed = true;
  }
  if (JSON.stringify(skippedKeys) !== JSON.stringify(state.skippedKeys)) {
    state.skippedKeys = skippedKeys;
    changed = true;
  }

  if (!cacheExpired) {
    // Rollback recreates alarms by storage key, while cleanup uses the
    // embedded name. Neither may target another meeting or a system timer.
    for (const [name, record] of Object.entries(state.scheduled)) {
      if (!matchesScheduledAlarm(name, record)) {
        delete state.scheduled[name];
        changed = true;
      }
    }
    const launchClaims = {};
    for (const [key, claimedAt] of Object.entries(state.launchClaims)) {
      const claimedAtMs = Number(claimedAt);
      if (
        keyStartMs(key) >= nowMs - CACHE_RETENTION_MS
        && Number.isFinite(claimedAtMs)
        && claimedAtMs >= nowMs - CACHE_RETENTION_MS
        && claimedAtMs <= nowMs
      ) {
        launchClaims[key] = claimedAt;
      } else {
        changed = true;
      }
    }
    state.launchClaims = launchClaims;
    for (const choice of Object.values(state.pendingChoices)) {
      if (pendingChoiceIsExpired(choice, nowMs)) {
        removeChoice(state, choice.id);
        changed = true;
      }
    }
  }

  const diagnosticCutoff = nowMs - DIAGNOSTIC_RETENTION_MS;
  const diagnostics = state.diagnostics
    .filter((entry) => {
      const atMs = typeof entry?.at === "string" && timestampMs(entry.at);
      return atMs > diagnosticCutoff && atMs <= nowMs + CACHE_FRESHNESS_MS;
    })
    .slice(-HISTORY_LIMIT);
  if (diagnostics.length !== state.diagnostics.length) {
    state.diagnostics = diagnostics;
    changed = true;
  }

  const expiredChoiceIds = Object.keys(previousChoices).filter(id => !state.pendingChoices[id]);
  return { changed, state, expiredChoiceIds };
}

function normalizeSchedule(rawEvents, settings) {
  // Ignore cancellations and all-day entries deliberately. Losing a timed
  // meeting could turn a required user choice into an automatic launch.
  const timed = rawEvents.filter(event => event.status !== "cancelled" && !(
    event.start?.date && event.end?.date &&
    event.start.dateTime === undefined && event.end.dateTime === undefined
  ));
  const events = Core.normalizeEvents(timed, settings);
  if (events.length !== timed.length) {
    throw CalendarApi.codedError("CALENDAR_INVALID_RESPONSE", "Google Calendar returned an invalid timed event.");
  }
  return events;
}

async function refreshSchedule(interactive) {
  if (setupRequired && interactive) {
    throw CalendarApi.codedError("OAUTH_NOT_CONFIGURED", message(
      "oauth_setup_required", "This build needs a Google OAuth client ID before it can connect."
    ));
  }
  const startedAt = new Date();
  const settings = await loadSettings();
  let state = await loadState();
  const wasConnected = state.connected;

  // Keep the periodic retention pass, even when the build cannot sign in.
  if (setupRequired) {
    await updateBadge(state, settings);
    return state;
  }

  if (state.authorizationDisabled && !interactive) {
    state.connected = false;
    state.lastSyncAttemptAt = startedAt.toISOString();
    state.lastSyncError = message("calendar_not_connected", "Google Calendar is not connected.");
    await saveState(state);
    await updateBadge(state, settings);
    return state;
  }

  let previousSchedule = null;
  try {
    // The next periodic sync can be ten minutes after midnight. Wake at
    // the end of the pause even if the current calendar request fails.
    if (settings.meetingLaunchEnabled && Settings.isPaused(settings, startedAt)) {
      await createAlarm(RESUME_ALARM, { when: Date.parse(settings.pausedUntil) });
    } else {
      await clearAlarm(RESUME_ALARM);
    }
    const rawEvents = await readCalendar(signal => calendar.listEvents({ interactive, now: startedAt, signal }));
    const events = normalizeSchedule(rawEvents, settings);
    // Consent, retries and pagination can cross midnight or a launch deadline.
    const now = new Date();
    // Stage replacements without mutating the last good schedule. Alarm
    // changes and the local write must both succeed before publishing it.
    previousSchedule = state;
    state = { ...state };
    const recoveredClaims = Object.keys(state.launchClaims);
    if (recoveredClaims.length) {
      state.openedKeys = pruneKeys(
        [...state.openedKeys, ...recoveredClaims],
        now.getTime()
      );
      state.launchClaims = {};
      state.diagnostics = appendDiagnostic(
        state.diagnostics,
        diagnosticEntry("meeting_launch", "recovered_claim", null, {
          eventCount: recoveredClaims.length
        })
      );
    }
    state.connected = true;
    state.authorizationDisabled = false;
    state.disconnectPending = false;
    state.lastSyncAt = now.toISOString();
    state.lastSyncAttemptAt = startedAt.toISOString();
    state.lastSyncError = null;
    state.events = events;
    state.openedKeys = pruneKeys(state.openedKeys, now.getTime());
    state.skippedKeys = pruneKeys(state.skippedKeys, now.getTime());
    const openedStarts = new Set(state.openedKeys.map(keyStartMs));
    state.skippedKeys = pruneKeys([...state.skippedKeys, ...events
      .filter(event => event.autoOpenEligible && openedStarts.has(event.startMs)
        && !state.openedKeys.includes(Core.meetingKey(event)))
      .map(Core.meetingKey)], now.getTime());
    const choiceChanges = reconcilePendingChoices(state, events, now);
    const pendingChoiceKeys = new Set(
      Object.values(state.pendingChoices).flatMap(choice =>
        choice.records.map(record => record && record.key).filter(Boolean))
    );

    const scheduled = {};
    if (settings.meetingLaunchEnabled && !Settings.isPaused(settings, now)) {
      for (const event of events) {
        // Yesterday's meetings remain skipped even inside the late allowance.
        if (Settings.isPaused(settings, new Date(event.startMs))) continue;
        const record = Core.buildAlarmRecord(event, settings, now);
        if (
          !record
          || state.openedKeys.includes(record.key)
          || state.skippedKeys.includes(record.key)
          || pendingChoiceKeys.has(record.key)
        ) {
          continue;
        }
        scheduled[record.alarmName] = record;
      }
    }
    await syncMeetingAlarms(scheduled, { repairSyncTimer: true });
    state.scheduled = scheduled;
    state.diagnostics = appendDiagnostic(
      state.diagnostics,
      diagnosticEntry("sync", "success", null, { eventCount: events.length })
    );
    await saveState(state);
    previousSchedule = null;
    for (const choice of choiceChanges.removed) {
      await clearNotification(`${CONFLICT_NOTIFICATION_PREFIX}${choice.startMs}`);
    }
    const prompts = wasConnected ? choiceChanges.changed : Object.values(state.pendingChoices);
    for (const choice of prompts) await notifyPendingChoice(choice);
    await updateBadge(state, settings);
    return state;
  } catch (error) {
    if (error?.code === "DISCONNECTING" || error?.code === "STORAGE_WRITE_UNCONFIRMED") throw error;
    if (previousSchedule) state = previousSchedule;
    if (state.authorizationDisabled) {
      await clearAlarm(RESUME_ALARM);
    }
    state.lastSyncAttemptAt = startedAt.toISOString();
    if (error?.code === "AUTH_REQUIRED" && (wasConnected || state.lastSyncAt)) {
      markAuthorizationExpired(state);
    } else if (error?.code === "AUTH_REQUIRED") {
      state.connected = false;
      state.lastSyncError = message("calendar_not_connected", "Google Calendar is not connected.");
    } else {
      state.lastSyncError = ["CALENDAR_REQUEST_TIMEOUT", "CHROME_RESPONSE_TIMEOUT", "CALENDAR_ALARM_FAILED"].includes(error?.code)
        ? failure(error).message
        : message("calendar_refresh_failed", "Could not refresh Google Calendar. Try again.");
    }
    state.diagnostics = appendDiagnostic(
      state.diagnostics,
      diagnosticEntry("sync", "failed", null, error)
    );
    if (previousSchedule && !eventCacheIsExpired(state, Date.now())) {
      if (!state.connected || !settings.meetingLaunchEnabled || Settings.isPaused(settings, new Date())) {
        state.scheduled = {};
      }
      try {
        await syncMeetingAlarms(state.scheduled);
      } catch (restoreError) {
        state.diagnostics = appendDiagnostic(
          state.diagnostics, diagnosticEntry("alarm", "restore_failed", null, restoreError)
        );
      }
    }
    // Keep the previous choice IDs until the retention write has committed
    // so it can dismiss their notifications even if alarm cleanup fails.
    state = await saveState(state);
    if (eventCacheIsExpired(state, Date.now())) await clearMeetingAlarms();
    await updateBadge(state, settings);
    if (interactive || (error && error.code !== "AUTH_REQUIRED")) {
      throw error;
    }
    return state;
  }
}

async function updateBadge(state, settings) {
  let text = "";
  let color = "#146c94";
  if (!state.connected) {
    text = "?";
    color = "#5f6368";
  } else if (settings.meetingLaunchEnabled && Settings.isPaused(settings, new Date())) {
    text = "II";
    color = "#7c5b18";
  } else if (settings.meetingGuardEnabled) {
    const deck = Core.buildTodayDeck(state.events, new Date(), settings);
    text = deck.alertCount ? String(Math.min(99, deck.alertCount)) : "";
    color = deck.alertCount ? "#b3261e" : "#146c94";
  }
  try {
    await waitForChrome(chrome.action.setBadgeBackgroundColor({ color }));
    await waitForChrome(chrome.action.setBadgeText({ text }));
  } catch (_error) {
    return;
  }
}

function appendDiagnostic(diagnostics, entry) {
  return [...(Array.isArray(diagnostics) ? diagnostics : []), entry].slice(-HISTORY_LIMIT);
}

function diagnosticEntry(action, outcome, event, detail) {
  const entry = {
    at: new Date().toISOString(),
    action,
    outcome
  };
  if (event && event.id) {
    entry.eventHash = Core.stableHash(event.id);
    const start = diagnosticTime(event.start) ?? diagnosticTimeFromMs(event.startMs);
    if (start) entry.start = start;
  }
  if (detail && typeof detail.eventCount === "number") {
    entry.eventCount = detail.eventCount;
  }
  if (DIAGNOSTIC_CODES.has(detail?.code)) {
    entry.code = detail.code;
  }
  if (detail && typeof detail.timingDeltaSeconds === "number") {
    entry.timingDeltaSeconds = detail.timingDeltaSeconds;
  }
  return entry;
}

async function recordDiagnostic(action, outcome, event, detail) {
  const state = await loadState();
  state.diagnostics = appendDiagnostic(
    state.diagnostics,
    diagnosticEntry(action, outcome, event, detail)
  );
  await saveState(state);
}

function markAuthorizationExpired(state) {
  state.connected = false;
  state.lastSyncError = message(
    "calendar_reconnect_required", "Google Calendar authorization expired. Reconnect to continue."
  );
}

async function failAlarmRecheck(state, settings, record, error) {
  if (error?.code === "DISCONNECTING") return;
  const expired = error?.code === "AUTH_REQUIRED";
  if (expired) markAuthorizationExpired(state);
  // A failed check is not a user decision to skip just this meeting. A
  // second alarm may already be queued for the same unresolved conflict.
  const siblings = Object.values(state.scheduled).filter(candidate =>
    candidate.startMs === record.startMs && candidate.key !== record.key);
  for (const sibling of siblings) {
    delete state.scheduled[sibling.alarmName];
    state.skippedKeys.push(sibling.key);
  }
  await finishRecord(state, record, "recheck_failed", false, error);
  await clearCompletedAlarms(state, siblings.map(sibling => sibling.alarmName));
  if (expired) await updateBadge(state, settings);
  await notify(
    `${CHANGE_NOTIFICATION_PREFIX}${Core.stableHash(record.key)}`,
    message("notification_recheck_title", "Meeting could not be re-checked"),
    expired ? state.lastSyncError
      : message("notification_recheck_body", "Kosaji did not open the meeting. Open Calendar to confirm the latest details.")
  );
}

async function handleAlarm(alarm) {
  if (!alarm || alarm.name === SYNC_ALARM || alarm.name === RESUME_ALARM) {
    await refreshSchedule(false);
    return;
  }
  if (!alarm.name.startsWith(MEETING_ALARM_PREFIX)) {
    return;
  }

  const state = await loadState();
  const settings = await loadSettings();
  const record = state.scheduled[alarm.name];
  if (!record || automaticLaunchStopped(record, settings)) {
    return;
  }

  if (!Settings.isLaunchTimingValid(settings) || !settings.meetingLaunchEnabled
    || !state.connected || state.authorizationDisabled) {
    await finishRecord(state, record, "disabled", false);
    return;
  }

  if (state.skippedKeys.includes(record.key)
    || [...state.openedKeys, ...Object.keys(state.launchClaims)]
      .some(key => keyStartMs(key) === record.startMs && key !== record.key)) {
    await finishRecord(state, record, "skipped_once", false);
    return;
  }

  if (Settings.isPaused(settings, new Date()) || Settings.isPaused(settings, new Date(record.startMs))) {
    await finishRecord(state, record, "paused", false);
    return;
  }

  const now = Date.now();
  // An alarm already queued by Chrome can outlive a shorter lead time.
  // A failed sync may also have left the original alarm as the only one.
  const earliest = record.startMs - settings.leadTimeMinutes * 60_000;
  if (now < earliest && (alarm.scheduledTime ?? record.openAtMs) < earliest) {
    if (record.openAtMs < earliest) {
      await createAlarm(record.alarmName, { when: earliest });
      record.openAtMs = earliest;
      await saveState(state);
    }
    return;
  }
  const maximumLateMs = settings.maximumLateMinutes * 60_000;
  if (now > record.startMs + maximumLateMs) {
    await finishRecord(state, record, "stale", false, {
      timingDeltaSeconds: Math.round((now - record.startMs) / 1000)
    });
    return;
  }

  let currentEvent;
  try {
    const rawEvent = await readCalendar(signal => calendar.getEvent(record.eventId, { signal }));
    currentEvent = Core.normalizeEvent(rawEvent, settings);
  } catch (error) {
    return failAlarmRecheck(state, settings, record, error);
  }

  if (automaticLaunchStopped(record, settings)) return;
  const recheckedAt = Date.now();
  if (recheckedAt > record.startMs + maximumLateMs) {
    await finishRecord(state, record, "stale_after_recheck", false, {
      timingDeltaSeconds: Math.round((recheckedAt - record.startMs) / 1000)
    });
    return;
  }

  if (!Core.sameMeetingState(record, currentEvent)) {
    await finishRecord(state, record, "changed", false);
    await notify(
      `${CHANGE_NOTIFICATION_PREFIX}${Core.stableHash(record.key)}`,
      message("notification_changed_title", "Meeting changed"),
      message("notification_changed_body", "Kosaji did not open it because the time, link, or response state changed.")
    );
    await refreshSchedule(false);
    return;
  }

  if (recheckedAt >= currentEvent.endMs) {
    await finishRecord(state, record, "ended", false);
    return;
  }

  let currentGroup;
  try {
    // Google ignores query milliseconds; use a real window, then filter exact starts.
    const rawEvents = await readCalendar(signal => calendar.listEvents({
      signal,
      timeMin: new Date(record.startMs),
      timeMax: new Date(record.startMs + 60_000)
    }));
    currentGroup = normalizeSchedule(rawEvents, settings)
      .filter(event => event.startMs === record.startMs);
  } catch (error) {
    return failAlarmRecheck(state, settings, record, error);
  }
  if (automaticLaunchStopped(record, settings)) return;
  const decisionAt = Date.now();
  if (decisionAt > record.startMs + maximumLateMs) {
    await finishRecord(state, record, "stale_after_recheck", false, {
      timingDeltaSeconds: Math.round((decisionAt - record.startMs) / 1000)
    });
    return;
  }
  const latestEvent = currentGroup.find(event => event.id === record.eventId);
  if (!Core.sameMeetingState(record, latestEvent)) {
    await finishRecord(state, record, "changed", false);
    await notify(
      `${CHANGE_NOTIFICATION_PREFIX}${Core.stableHash(record.key)}`,
      message("notification_changed_title", "Meeting changed"),
      message("notification_changed_body", "Kosaji did not open it because the time, link, or response state changed.")
    );
    await refreshSchedule(false);
    return;
  }
  if (decisionAt >= Math.min(currentEvent.endMs, latestEvent.endMs)) {
    await finishRecord(state, record, "ended", false);
    return;
  }
  const siblings = currentGroup
    .filter(event => event.autoOpenEligible && event.endMs > decisionAt)
    .map(event => Core.buildManualRecord(event, new Date(decisionAt)))
    .filter(candidate => !state.openedKeys.includes(candidate.key)
      && !state.skippedKeys.includes(candidate.key) && !state.launchClaims[candidate.key]);
  const currentKeys = new Set(siblings.map(candidate => candidate.key));
  const previousGroup = Object.values(state.scheduled).filter(candidate => candidate.startMs === record.startMs);
  const groupChanged = previousGroup.length !== siblings.length
    || previousGroup.some(candidate => !currentKeys.has(candidate.key));
  state.events = [...state.events.filter(event => event.startMs !== record.startMs), ...currentGroup]
    .sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
  for (const candidate of previousGroup) {
    if (!currentKeys.has(candidate.key)) {
      delete state.scheduled[candidate.alarmName];
      await clearAlarm(candidate.alarmName);
    }
  }

  if (siblings.length > 1) {
    await createPendingChoice(state, siblings);
    if (groupChanged) await refreshSchedule(false);
    return;
  }

  await openMeetingRecord(state, Core.buildManualRecord(latestEvent, new Date(decisionAt)), "automatic", { settings });
  if (groupChanged) await refreshSchedule(false);
}

async function finishRecord(state, record, outcome, opened, detail) {
  delete state.scheduled[record.alarmName];
  delete state.launchClaims[record.key];
  if (opened) {
    state.openedKeys = pruneKeys([...state.openedKeys, record.key], Date.now());
  } else if (outcome !== "duplicate") {
    state.skippedKeys = pruneKeys([...state.skippedKeys, record.key], Date.now());
  }
  state.diagnostics = appendDiagnostic(
    state.diagnostics,
    diagnosticEntry("meeting_launch", outcome, record, detail)
  );
  await saveState(state);
  await clearCompletedAlarms(state, [record.alarmName]);
}

function checkLaunchConnection() {
  if (disconnectQueued()) {
    throw CalendarApi.codedError("LAUNCH_CANCELLED", message(
      "meeting_disconnecting", "Calendar is disconnecting. The meeting did not open."
    ));
  }
}

function checkLaunchDeadline(deadline) {
  if (deadline !== undefined && (!Number.isSafeInteger(deadline) || Date.now() >= deadline)) {
    throw CalendarApi.codedError("LAUNCH_CANCELLED", message(
      "launch_expired", "The request expired before opening a tab. Check your schedule and try again."
    ));
  }
}

async function openActiveTab(url) {
  try {
    const tab = await waitForChrome(chrome.tabs.create({ url, active: true }));
    return Number.isSafeInteger(tab?.id) && tab.id >= 0 ? tab : null;
  } catch (error) {
    if (error?.code === "CHROME_RESPONSE_TIMEOUT") return null;
    // Browser errors can contain a private meeting URL.
    throw CalendarApi.codedError("TAB_OPEN_FAILED", message("tab_open_failed", "Chrome could not open a new tab. Try again."));
  }
}

function launchFollowupError(source, confirmed) {
  return CalendarApi.codedError(source === "manual_choice" ? "CHOICE_UNCONFIRMED" : "JOIN_UNCONFIRMED",
    confirmed ? message("join_update_failed",
      "Chrome opened the meeting tab, but Kosaji could not finish updating your schedule. Check your tabs before trying again.")
      : message("join_unconfirmed", "Could not confirm that the meeting opened. Check your tabs before trying again."));
}

async function openMeetingRecord(state, record, source, { onCommitted = () => {}, settings, choice, launchDeadlineMs } = {}) {
  const url = Core.normalizeZoomUrl(record && record.meetingUrl);
  if (!url) {
    await finishRecord(state, record, "blocked_url", false);
    throw CalendarApi.codedError("UNSAFE_MEETING_URL", "The meeting URL is not an allowed Zoom link.");
  }
  const manual = source === "manual" || source === "manual_choice";
  if (choice && pendingChoiceIsExpired(choice, Date.now())) throw choiceNotFound();
  if (manual) checkLaunchConnection();
  else if (automaticLaunchStopped(record, settings)) return;
  for (const [key, launch] of recentManualLaunches) {
    if (Date.now() - launch.at >= CHOICE_PAGE_DEBOUNCE_MS) recentManualLaunches.delete(key);
  }
  // A tab can be in the short-lived debounce map while the completion
  // save has failed. Recover its durable claim before clearing duplicates.
  if (state.launchClaims[record.key]) {
    onCommitted(false);
    await finishRecord(state, record, "recovered_claim", true);
    // Suppressing a duplicate resolves the scheduling request, but cannot
    // confirm that Chrome opened the original tab.
    return { launchConfirmed: false };
  }
  if ((!manual && state.openedKeys.includes(record.key)) || (manual && recentManualLaunches.has(record.key))) {
    onCommitted(true);
    await finishRecord(state, record, "duplicate", false);
    return;
  }

  state.launchClaims[record.key] = Date.now();
  try {
    await saveState(state);
  } catch (error) {
    delete state.launchClaims[record.key];
    throw error;
  }
  if (!manual && automaticLaunchStopped(record, settings)) {
    delete state.launchClaims[record.key];
    await saveState(state);
    return;
  }
  if (!manual && (Date.now() > record.startMs + settings.maximumLateMinutes * 60_000 || Date.now() >= record.endMs)) {
    await finishRecord(state, record, "stale_after_recheck", false, {
      timingDeltaSeconds: Math.round((Date.now() - record.startMs) / 1000)
    });
    return;
  }
  let tab;
  try {
    checkLaunchConnection();
    checkLaunchDeadline(launchDeadlineMs);
    if (choice && pendingChoiceIsExpired(choice, Date.now())) throw choiceNotFound();
    if (manual && Date.now() >= record.endMs) throw meetingChangedError();
    tab = await openActiveTab(url);
  } catch (error) {
    delete state.launchClaims[record.key];
    // The manual caller restores the choice and sibling alarms together with
    // the claim. Never persist a failed selection with its siblings skipped.
    if (!manual) await saveState(state);
    throw error;
  }
  // A lost acknowledgement can follow a successful launch. Keep the saved
  // claim and sibling suppression so an alarm or restart cannot repeat it.
  onCommitted(Boolean(tab));
  if (!tab) {
    if (manual) await clearNotification(`${CONFLICT_NOTIFICATION_PREFIX}${record.startMs}`);
    throw launchFollowupError(source, false);
  }
  if (manual) recentManualLaunches.set(record.key, { at: Date.now(), tabId: tab.id });
  await finishRecord(state, record, source, true, {
    timingDeltaSeconds: Math.round((Date.now() - record.startMs) / 1000)
  });
}

async function createPendingChoice(state, records) {
  const unique = records.filter(
    (record, index, values) => values.findIndex((item) => item.key === record.key) === index
  );
  for (const record of unique) {
    delete state.scheduled[record.alarmName];
  }
  const id = String(unique[0].startMs);
  setChoices(state, { ...state.pendingChoices, [id]: {
    id,
    createdAt: new Date().toISOString(),
    startMs: unique[0].startMs,
    records: unique
  } });
  state.diagnostics = appendDiagnostic(
    state.diagnostics,
    diagnosticEntry("meeting_launch", "choice_required", unique[0], {
      eventCount: unique.length
    })
  );
  await saveState(state);
  await clearCompletedAlarms(state, unique.map(record => record.alarmName));
  await notifyPendingChoice(state.pendingChoices[id]);
}

async function notifyPendingChoice(choice) {
  // A storage write or alarm cleanup can cross the two-hour deadline.
  if (pendingChoiceIsExpired(choice, Date.now())) {
    await clearNotification(`${CONFLICT_NOTIFICATION_PREFIX}${choice.startMs}`);
    return;
  }
  const count = choice.records.length;
  await notify(
    `${CONFLICT_NOTIFICATION_PREFIX}${choice.startMs}`,
    message("notification_conflict_title", "Choose a meeting"),
    count === 1 ? message(
      "notification_choice_single_body",
      "One meeting remains for this start time. Review it before opening."
    ) : message(
      "notification_conflict_body",
      `${count} meetings start at the same time. Kosaji did not open any of them.`,
      [String(count)]
    ),
    [
      { title: message("notification_choose_button", "Choose meeting") },
      { title: message("notification_skip_button", "Skip all") }
    ],
    true
  );
}

function notify(id, title, body, buttons, requireInteraction = false) {
  // The choice is already saved. Losing the notification acknowledgement
  // must not make the worker repeat the prompt or discard the choice.
  return waitForChrome(new Promise((resolve) => {
    chrome.notifications.create(id, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("assets/icon-128.png"),
      title,
      message: body,
      buttons: buttons || [],
      requireInteraction
    }, (notificationId) => {
      void chrome.runtime.lastError;
      resolve(notificationId);
    });
  })).catch(() => undefined);
}

function message(key, fallback, substitutions) {
  try {
    return chrome.i18n.getMessage(key, substitutions) || fallback;
  } catch (_error) {
    return fallback;
  }
}

async function routeMessage(request) {
  const type = request && request.type;
  if (type === "kosaji.openNow" || type === "kosaji.openChoice" || type === "kosaji.testZoom") {
    checkLaunchDeadline(request.launchDeadlineMs);
  }
  if (type === "kosaji.getDashboard") {
    return getDashboard({ cachedOnly: request.cachedOnly === true });
  }
  if (type === "kosaji.authorize") {
    // Only a successful interactive refresh may undo an explicit disconnect.
    await refreshSchedule(true);
    return getDashboard();
  }
  if (type === "kosaji.disconnect") {
    await disconnect();
    return getDashboard();
  }
  if (type === "kosaji.refresh") {
    await refreshSchedule(false);
    return getDashboard();
  }
  if (type === "kosaji.openNow") {
    const launch = await openNow(request);
    try {
      return { ...await getDashboard(), ...launch };
    } catch {
      throw launchFollowupError("manual", launch?.launchConfirmed !== false);
    }
  }
  if (type === "kosaji.skipOnce") {
    await skipOnce(request);
    return getDashboard();
  }
  if (type === "kosaji.pauseToday") {
    await pauseToday();
    return getDashboard();
  }
  if (type === "kosaji.resume") {
    await resume();
    return getDashboard();
  }
  if (type === "kosaji.getSettings") {
    return { settings: await loadSettings(), state: await loadState(), setupRequired };
  }
  if (type === "kosaji.updateSettings") {
    return updateSettings(request.settings, request.expectedSettings);
  }
  if (type === "kosaji.testZoom") {
    if (!await openActiveTab("https://zoom.us/test")) {
      throw CalendarApi.codedError("ZOOM_TEST_UNCONFIRMED", message("zoom_test_unconfirmed",
        "Could not confirm that the Zoom test opened. Check your tabs before trying again."));
    }
    return {};
  }
  if (type === "kosaji.exportDiagnostics") {
    return exportDiagnostics();
  }
  if (type === "kosaji.getPendingChoice") {
    const state = await loadState();
    const choice = findChoice(state, request.choiceId);
    return { pendingChoice: choice && { ...choice, expiresAtMs: choiceDeadline(choice) } };
  }
  if (type === "kosaji.openChoice") {
    return openChoice(request);
  }
  if (type === "kosaji.skipPendingChoice") {
    await skipPendingChoice(request.choiceId, request.expectedKeys, request.expectedRecords);
    return {};
  }
  throw CalendarApi.codedError("UNKNOWN_MESSAGE", "Unknown Kosaji request.");
}

async function getDashboard({ cachedOnly = false } = {}) {
  let state = await loadState();
  const settings = await loadSettings();
  const nowMs = Date.now();
  const lastSyncMs = timestampMs(state.lastSyncAt);
  const lastAttemptMs = timestampMs(state.lastSyncAttemptAt);
  const cacheIsStale = !lastSyncMs
    || lastSyncMs > nowMs + CACHE_FRESHNESS_MS
    || nowMs - lastSyncMs > CACHE_FRESHNESS_MS;
  const retryIsDue = !lastAttemptMs
    || lastAttemptMs > nowMs + CACHE_FRESHNESS_MS
    || nowMs - lastAttemptMs > CACHE_FRESHNESS_MS;
  if (!setupRequired && !cachedOnly && cacheIsStale && retryIsDue) {
    try {
      state = await refreshSchedule(false);
    } catch (error) {
      if (typeof error?.code !== "string"
        || (!error.code.startsWith("CALENDAR_") && error.code !== "CHROME_RESPONSE_TIMEOUT")) throw error;
      // Refresh persists its failure; retain the connected cache instead of inventing logout.
      state = await loadState();
    }
  }
  const deck = Core.buildTodayDeck(state.connected ? state.events : [], new Date(), settings);
  // Mark only the display copies. The first event also backs the Next card.
  if (settings.meetingLaunchEnabled) {
    const suppressed = new Set([...state.skippedKeys, ...state.openedKeys, ...Object.keys(state.launchClaims)]);
    for (const event of deck.events) {
      if (event.autoOpenEligible && suppressed.has(Core.meetingKey(event))) event.autoOpenSuppressed = true;
    }
  }
  return {
    connected: state.connected,
    setupRequired,
    lastSyncAt: state.lastSyncAt,
    lastSyncError: state.lastSyncError,
    paused: Settings.isPaused(settings, new Date()),
    settings,
    deck
  };
}

function requireConnection(state) {
  if (!state.connected || state.authorizationDisabled) {
    throw CalendarApi.codedError("AUTH_REQUIRED", "Reconnect to Google Calendar before opening a meeting.");
  }
}

async function openNow(request) {
  const { eventId, startMs } = request;
  const state = await loadState();
  requireConnection(state);
  const settings = await loadSettings();
  const event = state.events.find(
    (candidate) => candidate.id === eventId && candidate.startMs === Number(startMs)
  );
  if (!event || !event.meetingUrl) {
    throw CalendarApi.codedError("MEETING_NOT_FOUND", "A supported meeting link was not found.");
  }
  const record = Core.buildManualRecord(event, new Date());
  if (!record) {
    throw CalendarApi.codedError("MEETING_NOT_AVAILABLE", "This meeting can no longer be opened.");
  }
  const freshRecord = await recheckManualRecord(state, record, settings, false, request);
  return openSelectedMeeting(state, freshRecord, "manual", request.launchDeadlineMs);
}

function matchesDisplayedMeeting(event, { expectedTitle, expectedMeetingUrl, expectedEndMs }) {
  return (expectedTitle === undefined || expectedTitle === event.title)
    && (expectedEndMs === undefined || expectedEndMs === event.endMs)
    && (expectedMeetingUrl === undefined || expectedMeetingUrl === event.meetingUrl);
}

async function skipOnce(request) {
  const { eventId, startMs } = request;
  const state = await loadState();
  requireConnection(state);
  const event = state.events.find(
    (candidate) => candidate.id === eventId && candidate.startMs === Number(startMs)
  );
  if (!event) {
    throw CalendarApi.codedError("EVENT_NOT_FOUND", "The event was not found.");
  }
  if (!matchesDisplayedMeeting(event, request)) {
    throw meetingChangedError();
  }
  const key = Core.meetingKey(event);
  state.skippedKeys = pruneKeys([...state.skippedKeys, key], Date.now());
  const name = Core.alarmName(event);
  delete state.scheduled[name];
  const choice = state.pendingChoices[String(event.startMs)];
  if (choice) {
    choice.records = choice.records.filter(record => record.key !== key);
    if (!choice.records.length) removeChoice(state, choice.id);
  }
  state.diagnostics = appendDiagnostic(
    state.diagnostics,
    diagnosticEntry("meeting_launch", "skipped_once", event)
  );
  await saveState(state);
  await clearAlarm(name);
  if (choice?.records.length) await notifyPendingChoice(choice);
  else if (choice) await clearNotification(`${CONFLICT_NOTIFICATION_PREFIX}${choice.startMs}`);
}

async function pauseToday() {
  const settings = await loadSettings();
  settings.pausedUntil = Settings.pauseUntilTomorrow(new Date());
  await syncSet(Settings.normalizeSettings(settings));
  await clearMeetingAlarms();
  await refreshSchedule(false);
}

async function resume() {
  const settings = await loadSettings();
  settings.pausedUntil = null;
  await syncSet(Settings.normalizeSettings(settings));
  await refreshSchedule(false);
}

async function updateSettings(patch, expectedSettings) {
  const current = await loadSettings();
  const updated = { ...current, ...patch };
  const settings = Settings.normalizeSettings(updated);
  const validHours = Settings.isWorkingDayValid(updated.workingDayStart, updated.workingDayEnd);
  const validTiming = Settings.isLaunchTimingValid(settings);
  const draft = expectedSettings && { ...expectedSettings, ...patch };
  // A previous save can have persisted even if its schedule refresh failed.
  // Treat an identical retry as safe, but never overwrite a competing edit.
  // Two individually valid edits can also invalidate a pair of fields.
  if (draft && (
    Object.keys(patch).some(key => current[key] !== expectedSettings[key] && current[key] !== patch[key])
    || (!validHours && Settings.isWorkingDayValid(draft.workingDayStart, draft.workingDayEnd))
    || (!validTiming && Settings.isLaunchTimingValid(draft))
  )) {
    throw CalendarApi.codedError("SETTINGS_CHANGED", message(
      "settings_changed", "Another tab or device changed these settings. Your edits are still here. Reload to review the saved values."
    ));
  }
  if (!validHours) {
    throw CalendarApi.codedError("INVALID_WORKING_HOURS", message(
      "invalid_working_hours", "Enter a start time and a later end time."
    ));
  }
  if (!validTiming) {
    throw CalendarApi.codedError("INVALID_LAUNCH_TIMING", message(
      "invalid_launch_timing",
      "When Meeting Launch is enabled, the lead time and late allowance cannot both be zero."
    ));
  }
  await syncSet(settings);
  try {
    if (!settings.meetingLaunchEnabled) {
      await clearMeetingAlarms();
      const state = await loadState();
      state.scheduled = {};
      await saveState(state);
    }
    return { settings, state: await refreshSchedule(false) };
  } catch (error) {
    // The form must compare the next edit against what Chrome persisted,
    // including when the user immediately switches back to the old value.
    return { ...failure(error), savedSettings: settings };
  }
}

async function disconnect() {
  if (unconfirmedWrites.has(STATE_KEY)) await storageGet(chrome.storage.local, STATE_KEY);
  const state = emptyState();
  state.authorizationDisabled = true;
  // A worker restart between stopping sync and clearing Chrome data must
  // leave the user a way to retry cleanup without signing back in.
  state.disconnectPending = true;
  await saveState(state);
  recentManualLaunches.clear();
  lastChoicePageId = null;
  try {
    await finishCleanup([
      calendar.disconnect(),
      clearAlarm(RESUME_ALARM),
      clearMeetingAlarms(),
      clearMeetingNotifications(),
      updateBadge(state, Settings.DEFAULT_SETTINGS)
    ]);
    state.disconnectPending = false;
    await saveState(state);
  } catch (_error) {
    throw CalendarApi.codedError("DISCONNECT_CLEANUP_PENDING", "Calendar stopped syncing. Choose Disconnect again to finish cleanup.");
  }
}

// Finish every removal before allowing another queued sign-in.
async function finishCleanup(tasks) {
  const results = await Promise.allSettled(tasks);
  const failure = results.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
}

async function clearMeetingNotifications() {
  const notifications = await waitForChrome(chrome.notifications.getAll());
  if (!notifications || typeof notifications !== "object" || Array.isArray(notifications)) {
    throw new Error("Could not confirm the Calendar notification list.");
  }
  await finishCleanup(Object.keys(notifications)
    .filter(id => id.startsWith(CONFLICT_NOTIFICATION_PREFIX) || id.startsWith(CHANGE_NOTIFICATION_PREFIX))
    .map(id => clearNotification(id, true)));
}

function diagnosticTime(value) {
  if (typeof value !== "string") return null;
  return diagnosticTimeFromMs(Date.parse(value)) === value ? value : null;
}

function diagnosticTimeFromMs(value) {
  if (!Number.isSafeInteger(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

// Local history can predate this version. Rebuild the public report instead
// of forwarding arbitrary properties or free-form errors from storage.
function exportedDiagnostic(entry) {
  const { at, action, outcome } = entry;
  if (!diagnosticTime(at) || typeof action !== "string" || !Object.hasOwn(DIAGNOSTIC_OUTCOMES, action)
    || !DIAGNOSTIC_OUTCOMES[action].has(outcome)) return null;
  const result = { at, action, outcome };
  if (typeof entry.eventHash === "string" && /^[0-9a-z]{1,7}$/.test(entry.eventHash)) result.eventHash = entry.eventHash;
  if (diagnosticTime(entry.start)) result.start = entry.start;
  if (Number.isSafeInteger(entry.eventCount) && entry.eventCount >= 0) result.eventCount = entry.eventCount;
  if (Number.isSafeInteger(entry.timingDeltaSeconds)) result.timingDeltaSeconds = entry.timingDeltaSeconds;
  if (DIAGNOSTIC_CODES.has(entry.code)) result.code = entry.code;
  return result;
}

function exportedSyncError(value) {
  if (!value) return null;
  const known = [
    message("calendar_not_connected", "Google Calendar is not connected."),
    alarmErrorMessage(),
    failure({ code: "AUTH_REQUIRED" }).message,
    failure({ code: "CALENDAR_REQUEST_TIMEOUT" }).message,
    failure({ code: "CHROME_RESPONSE_TIMEOUT" }).message
  ];
  return known.includes(value) ? value : message("calendar_refresh_failed", "Could not refresh Google Calendar. Try again.");
}

async function exportDiagnostics() {
  const state = await loadState();
  const settings = await loadSettings();
  return {
    report: {
      product: "Kosaji Calendar",
      version: chrome.runtime.getManifest().version,
      generatedAt: new Date().toISOString(),
      connected: state.connected,
      lastSyncAt: diagnosticTime(state.lastSyncAt),
      lastSyncError: exportedSyncError(state.lastSyncError),
      settings: {
        todayDeckEnabled: settings.todayDeckEnabled,
        meetingGuardEnabled: settings.meetingGuardEnabled,
        meetingLaunchEnabled: settings.meetingLaunchEnabled,
        leadTimeMinutes: settings.leadTimeMinutes,
        includeTentative: settings.includeTentative,
        maximumLateMinutes: settings.maximumLateMinutes,
        paused: Settings.isPaused(settings, new Date())
      },
      diagnostics: state.diagnostics.map(exportedDiagnostic).filter(Boolean)
    }
  };
}

async function openChoicePage(choiceId) {
  const choice = findChoice(await loadState(), choiceId);
  if (!choice) return;
  choiceId = choice.id;
  if (choicePageOpening) {
    await choicePageOpening;
    return;
  }
  if (lastChoicePageId === choiceId && Date.now() - lastChoicePageOpenedAt < CHOICE_PAGE_DEBOUNCE_MS) {
    return;
  }
  choicePageOpening = openActiveTab(chrome.runtime.getURL(`src/chooser.html?choice=${encodeURIComponent(choiceId)}`));
  try {
    // Also debounce an unconfirmed opening. Queued clicks may already have
    // produced a tab even if the reply never reached the worker.
    await choicePageOpening;
    lastChoicePageOpenedAt = Date.now();
    lastChoicePageId = choiceId;
  } finally {
    choicePageOpening = null;
  }
}

function choiceNotFound() {
  return CalendarApi.codedError("CHOICE_NOT_FOUND", message(
    "choice_no_longer_available", "That meeting choice is no longer available."
  ));
}

async function openChoice(request) {
  const { key, choiceId } = request;
  const state = await loadState();
  requireConnection(state);
  const settings = await loadSettings();
  const choice = choiceId === undefined
    ? Object.values(state.pendingChoices).find(entry => entry.records.some(record => record.key === key))
    : findChoice(state, choiceId);
  const record = choice && Array.isArray(choice.records)
    ? choice.records.find((candidate) => candidate.key === key)
    : null;
  if (!record) throw choiceNotFound();
  // Opening one meeting also skips the other candidates at this start time.
  if (!matchesDisplayedChoices(choice.records, undefined, request.expectedRecords)) {
    throw CalendarApi.codedError("CHOICE_CHANGED", message(
      "chooser_updated", "The meeting list changed. Review the current meetings before choosing."
    ));
  }
  const freshRecord = await recheckManualRecord(state, record, settings, true, request);
  return openSelectedMeeting(state, freshRecord, "manual_choice", request.launchDeadlineMs);
}

async function openSelectedMeeting(state, record, source, launchDeadlineMs) {
  checkLaunchDeadline(launchDeadlineMs);
  const key = record.key;
  const rollbackState = {
    diagnostics: [...state.diagnostics],
    launchClaims: { ...state.launchClaims },
    openedKeys: [...state.openedKeys],
    pendingChoices: { ...state.pendingChoices },
    scheduled: { ...state.scheduled },
    skippedKeys: [...state.skippedKeys]
  };
  const candidates = [
    ...state.events.filter(event => event.autoOpenEligible).map(event => ({ key: Core.meetingKey(event), startMs: event.startMs })),
    ...Object.values(state.scheduled),
    ...Object.values(state.pendingChoices).flatMap(choice => choice.records)
  ];
  const otherKeys = candidates.filter(candidate => candidate && candidate.startMs === record.startMs && candidate.key !== key)
    .map(candidate => candidate.key);
  state.skippedKeys = pruneKeys([...state.skippedKeys, ...otherKeys], Date.now());
  const choice = state.pendingChoices[String(record.startMs)];
  if (choice) removeChoice(state, choice.id);
  let launchConfirmed;
  try {
    const launch = await openMeetingRecord(state, record, source, {
      launchDeadlineMs,
      choice: source === "manual_choice" ? choice : null,
      onCommitted: confirmed => { launchConfirmed = confirmed; }
    });
    const completed = [];
    for (const [name, candidate] of Object.entries(state.scheduled)) {
      if (candidate.startMs === record.startMs) {
        delete state.scheduled[name];
        completed.push(name);
      }
    }
    await saveState(state);
    await clearCompletedAlarms(state, completed);
    await clearNotification(`${CONFLICT_NOTIFICATION_PREFIX}${record.startMs}`);
    return launch;
  } catch (error) {
    // A committed launch or unresolved claim must survive completion failures.
    if (launchConfirmed !== undefined) throw launchFollowupError(source, launchConfirmed);
    if (state.launchClaims[key] || error?.code === "STORAGE_WRITE_UNCONFIRMED") throw error;
    state.diagnostics = rollbackState.diagnostics;
    state.launchClaims = rollbackState.launchClaims;
    state.openedKeys = rollbackState.openedKeys;
    setChoices(state, rollbackState.pendingChoices);
    state.scheduled = rollbackState.scheduled;
    state.skippedKeys = rollbackState.skippedKeys;
    await saveState(state);
    throw error;
  }
}

function meetingChangedError() {
  return CalendarApi.codedError("MEETING_CHANGED", message(
    "meeting_changed_retry", "The meeting changed. Refresh Kosaji and review the meeting before continuing."
  ));
}

async function recheckManualRecord(state, record, settings, requireAutoOpenEligibility, request) {
  checkLaunchConnection();
  // A sync may have changed the cached meeting since the user saw it.
  // Only the rechecked Calendar record can supply the URL to open.
  if (!matchesDisplayedMeeting(record, request)) {
    throw meetingChangedError();
  }
  let currentEvent;
  try {
    const rawEvent = await readCalendar(signal => calendar.getEvent(record.eventId, { signal }));
    currentEvent = Core.normalizeEvent(rawEvent, settings);
  } catch (error) {
    checkLaunchConnection();
    if (error?.code === "AUTH_REQUIRED") {
      markAuthorizationExpired(state);
      await saveState(state);
      await updateBadge(state, settings);
      throw error;
    }
    throw CalendarApi.codedError(
      "MEETING_RECHECK_FAILED",
      "The meeting could not be re-checked. Open Calendar to confirm the latest details."
    );
  }

  const now = new Date();
  if (
    !Core.sameManualMeetingState(record, currentEvent, now)
    || !matchesDisplayedMeeting(currentEvent, request)
    || (requireAutoOpenEligibility && !currentEvent.autoOpenEligible)
  ) {
    throw meetingChangedError();
  }
  return Core.buildManualRecord(currentEvent, now);
}

function matchesDisplayedChoices(records, expectedKeys, expectedRecords) {
  if (expectedKeys !== undefined) {
    if (!Array.isArray(expectedKeys) || expectedKeys.length !== records.length) return false;
    const keys = new Set(expectedKeys);
    if (keys.size !== records.length || records.some(record => !keys.has(record.key))) return false;
  }
  // Notification buttons and older chooser tabs have no detail snapshot.
  if (expectedRecords === undefined) return true;
  if (!Array.isArray(expectedRecords) || expectedRecords.length !== records.length) return false;
  const displayed = new Map(expectedRecords.map(record => [record?.key, record]));
  return displayed.size === records.length && records.every(record => {
    const previous = displayed.get(record.key);
    return previous && previous.title === record.title && previous.meetingUrl === record.meetingUrl
      && (previous.endMs === undefined || previous.endMs === record.endMs);
  });
}

async function skipPendingChoice(choiceId, expectedKeys, expectedRecords) {
  // A stale chooser must never apply its button to another pending group.
  if (choiceId === undefined) throw CalendarApi.codedError("CHOICE_NOT_FOUND", "Choose a meeting group first.");
  const state = await loadState();
  requireConnection(state);
  const choice = findChoice(state, choiceId);
  if (!choice) throw choiceNotFound();
  const records = choice.records;
  if (!matchesDisplayedChoices(records, expectedKeys, expectedRecords)) {
    throw CalendarApi.codedError("CHOICE_CHANGED", message(
      "choice_changed_retry", "The meeting list changed. Review the updated meetings before skipping them."
    ));
  }
  state.skippedKeys = pruneKeys(
    [...state.skippedKeys, ...records.map((record) => record.key)], Date.now()
  );
  removeChoice(state, choice.id);
  state.diagnostics = appendDiagnostic(state.diagnostics,
    diagnosticEntry("meeting_launch", "choice_skipped", records[0], { eventCount: records.length }));
  await saveState(state);
  await clearNotification(`${CONFLICT_NOTIFICATION_PREFIX}${choice.startMs}`);
}

function clearNotification(id, requireSuccess = false) {
  const pending = waitForChrome(new Promise((resolve, reject) => {
    chrome.notifications.clear(id, (cleared) => {
      const error = chrome.runtime.lastError;
      if (error || typeof cleared !== "boolean") {
        reject(new Error("Could not clear a Calendar notification."));
        return;
      }
      resolve(cleared);
    });
  }));
  return requireSuccess ? pending : pending.catch(() => false);
}
