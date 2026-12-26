(function initKosajiCalendarSettings(root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  try {
    root.KosajiCalendarSettings = api;
  } catch (_error) {
    return;
  }
})(typeof globalThis === "object" ? globalThis : this, function createSettingsApi() {
  "use strict";

  const STORAGE_KEY = "kosajiCalendarSettings";
  const DEFAULT_SETTINGS = Object.freeze({
    todayDeckEnabled: true,
    meetingGuardEnabled: true,
    meetingLaunchEnabled: true,
    leadTimeMinutes: 3,
    includeTentative: false,
    workingDayStart: "09:00",
    workingDayEnd: "18:00",
    minimumFreeBlockMinutes: 30,
    maximumLateMinutes: 2,
    pausedUntil: null
  });

  function read(value, propertyName) {
    try {
      return value == null ? undefined : value[propertyName];
    } catch (_error) {
      return undefined;
    }
  }

  function booleanValue(value, fallback) {
    return typeof value === "boolean" ? value : fallback;
  }

  // A pending disconnect or malformed stored flag must take precedence
  // over a cached connection in both the worker and open Calendar pages.
  function accountAccess(state) {
    const disconnectPending = state?.disconnectPending !== undefined && state.disconnectPending !== false;
    const authorizationDisabled = disconnectPending
      || (state?.authorizationDisabled !== undefined && state.authorizationDisabled !== false)
      || (state !== undefined && typeof state?.connected !== "boolean");
    return { connected: !authorizationDisabled && state?.connected === true, authorizationDisabled, disconnectPending };
  }

  function numericValue(value) {
    if (typeof value === "number") return value;
    return typeof value === "string" && value.trim() ? Number(value) : NaN;
  }

  function boundedInteger(value, fallback, minimum, maximum) {
    const number = numericValue(value);
    if (!Number.isFinite(number)) {
      return fallback;
    }
    return Math.min(maximum, Math.max(minimum, Math.round(number)));
  }

  function timeValue(value, fallback) {
    return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)
      ? value
      : fallback;
  }

  function normalizeNullableDate(value) {
    // A pause syncs across time zones. Reject local dates and values that
    // Date would silently interpret as a different day or an expired year.
    if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/iu.test(value)) return null;
    const day = Number(value.slice(8, 10));
    if (day > 28 && new Date(value.slice(0, 10)).getUTCDate() !== day) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }

  function normalizeSettings(value) {
    const launch = read(value, "meetingLaunchEnabled");
    const pause = read(value, "pausedUntil");
    const lead = read(value, "leadTimeMinutes");
    const late = read(value, "maximumLateMinutes");
    const pausedUntil = normalizeNullableDate(pause);
    // Missing fields use the original defaults. Never enable a launch by
    // discarding a damaged stop flag, pause or timing control from Sync.
    const canLaunch = (value === undefined || (value !== null && typeof value === "object" && !Array.isArray(value)))
      && (pause == null || pausedUntil !== null)
      && (lead === undefined || Number.isFinite(numericValue(lead)))
      && (late === undefined || Number.isFinite(numericValue(late)));
    const settings = {
      todayDeckEnabled: booleanValue(
        read(value, "todayDeckEnabled"),
        DEFAULT_SETTINGS.todayDeckEnabled
      ),
      meetingGuardEnabled: booleanValue(
        read(value, "meetingGuardEnabled"),
        DEFAULT_SETTINGS.meetingGuardEnabled
      ),
      meetingLaunchEnabled: canLaunch && (launch === undefined ? DEFAULT_SETTINGS.meetingLaunchEnabled : launch === true),
      leadTimeMinutes: boundedInteger(
        lead,
        DEFAULT_SETTINGS.leadTimeMinutes,
        0,
        10
      ),
      includeTentative: booleanValue(
        read(value, "includeTentative"),
        DEFAULT_SETTINGS.includeTentative
      ),
      workingDayStart: timeValue(
        read(value, "workingDayStart"),
        DEFAULT_SETTINGS.workingDayStart
      ),
      workingDayEnd: timeValue(
        read(value, "workingDayEnd"),
        DEFAULT_SETTINGS.workingDayEnd
      ),
      minimumFreeBlockMinutes: boundedInteger(
        read(value, "minimumFreeBlockMinutes"),
        DEFAULT_SETTINGS.minimumFreeBlockMinutes,
        15,
        120
      ),
      maximumLateMinutes: boundedInteger(
        late,
        DEFAULT_SETTINGS.maximumLateMinutes,
        0,
        10
      ),
      pausedUntil
    };

    if (!isWorkingDayValid(settings.workingDayStart, settings.workingDayEnd)) {
      settings.workingDayStart = DEFAULT_SETTINGS.workingDayStart;
      settings.workingDayEnd = DEFAULT_SETTINGS.workingDayEnd;
    }

    return settings;
  }

  function isWorkingDayValid(start, end) {
    return Boolean(timeValue(start, null) && timeValue(end, null) && start < end);
  }

  function isPaused(settings, now = new Date()) {
    const pausedUntil = normalizeNullableDate(settings && settings.pausedUntil);
    return Boolean(pausedUntil && new Date(pausedUntil).getTime() > now.getTime());
  }

  function isLaunchTimingValid(settings) {
    return !settings.meetingLaunchEnabled
      || settings.leadTimeMinutes > 0
      || settings.maximumLateMinutes > 0;
  }

  function pauseUntilTomorrow(now = new Date()) {
    const tomorrow = new Date(now);
    tomorrow.setHours(24, 0, 0, 0);
    return tomorrow.toISOString();
  }

  return Object.freeze({
    DEFAULT_SETTINGS,
    STORAGE_KEY,
    accountAccess,
    isLaunchTimingValid,
    isPaused,
    isWorkingDayValid,
    normalizeSettings,
    pauseUntilTomorrow
  });
});
