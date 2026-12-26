(function initKosajiCalendarApi(root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  try {
    root.KosajiCalendarApi = api;
  } catch (_error) {
    return;
  }
})(typeof globalThis === "object" ? globalThis : this, function createCalendarApi() {
  "use strict";

  const API_ROOT = "https://www.googleapis.com/calendar/v3";
  const EVENT_FIELDS = [
    "id",
    "status",
    "transparency",
    "summary",
    "description",
    "location",
    "hangoutLink",
    "start(dateTime,date)",
    "end(dateTime,date)",
    "organizer/self",
    "attendeesOmitted",
    "attendees(self,responseStatus,resource)",
    "conferenceData/entryPoints(entryPointType,uri)"
  ].join(",");
  const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

  function codedError(code, message, details) {
    const error = new Error(message);
    error.code = code;
    if (details !== undefined) {
      error.details = details;
    }
    return error;
  }

  function createClient(options = {}) {
    const chromeApi = options.chromeApi || (
      typeof globalThis === "object" ? globalThis.chrome : undefined
    );
    const fetchFn = options.fetchFn || (
      typeof globalThis === "object" ? globalThis.fetch : undefined
    );
    const sleepFn = options.sleepFn || ((milliseconds) => new Promise(
      (resolve) => setTimeout(resolve, milliseconds)
    ));
    const requestTimeoutMs = Number.isFinite(options.requestTimeoutMs)
      ? Math.max(1, options.requestTimeoutMs)
      : 12_000;
    const maxTransientRetries = Number.isFinite(options.maxTransientRetries)
      ? Math.max(0, Math.floor(options.maxTransientRetries))
      : 2;

    if (!chromeApi || !chromeApi.identity || typeof fetchFn !== "function") {
      throw codedError("API_UNAVAILABLE", "Google Calendar authorization is unavailable.");
    }

    function hasRuntimeError() {
      try {
        return Boolean(chromeApi.runtime?.lastError);
      } catch (_error) {
        return true;
      }
    }

    // Passive Chrome callbacks share the Calendar request timeout. A delayed
    // callback must still consume lastError, but cannot resume an expired call.
    function identityCall(start, interactive = false) {
      let timer;
      return new Promise((resolve, reject) => {
        if (!interactive) {
          timer = setTimeout(() => reject(codedError(
            "CALENDAR_REQUEST_TIMEOUT", "Google Calendar request timed out."
          )), requestTimeoutMs);
        }
        try {
          start(result => resolve({ result, failed: hasRuntimeError() }));
        } catch (_error) {
          reject(codedError("AUTH_FAILED", "Could not connect to Google Calendar."));
        }
      }).finally(() => clearTimeout(timer));
    }

    async function getToken(interactive) {
      const { result, failed } = await identityCall(callback =>
        chromeApi.identity.getAuthToken({ interactive: Boolean(interactive) }, callback), interactive);
      const token = typeof result === "string" ? result : result?.token;
      if (failed || typeof token !== "string" || !/^[!-~]+$/u.test(token)) {
        throw codedError(
          interactive ? "AUTH_FAILED" : "AUTH_REQUIRED",
          interactive ? "Could not connect to Google Calendar." : "Google Calendar is not connected."
        );
      }
      return token;
    }

    function removeToken(token) {
      // Best effort. Chrome may still provide a fresh token on retry.
      return identityCall(callback => chromeApi.identity.removeCachedAuthToken({ token }, callback))
        .catch(() => undefined);
    }

    async function fetchWithTimeout(url, fetchOptions, mayRetry) {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timeout = controller
        ? setTimeout(() => controller.abort(), requestTimeoutMs)
        : null;
      try {
        const response = await fetchFn(url, {
          ...fetchOptions,
          ...(controller ? { signal: controller.signal } : {})
        });
        // Authentication and retries depend only on status and headers.
        // Never let an unused body hold up recovery or mask a rejected token.
        const retry = mayRetry && RETRYABLE_STATUSES.has(response.status);
        if (response.status === 401 || retry) {
          try { response.body?.cancel().catch(() => {}); } catch (_error) { /* Best effort. */ }
          return { response, retry };
        }
        let payload = null;
        try {
          payload = await response.json();
        } catch (error) {
          if (response.ok || (controller && controller.signal.aborted)) throw error;
        }
        return { response, payload };
      } catch (error) {
        const timedOut = error && error.name === "AbortError";
        throw codedError(
          timedOut ? "CALENDAR_REQUEST_TIMEOUT" : "CALENDAR_REQUEST_FAILED",
          timedOut
            ? "Google Calendar request timed out."
            : "Google Calendar request failed."
        );
      } finally {
        if (timeout) {
          clearTimeout(timeout);
        }
      }
    }

    function retryDelay(response, retryIndex) {
      let retryAfter = "";
      try {
        retryAfter = response.headers && response.headers.get
          ? response.headers.get("retry-after") || ""
          : "";
      } catch (_error) {
        retryAfter = "";
      }
      const retryAfterSeconds = Number(retryAfter);
      if (retryAfter !== "" && Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0) {
        return Math.min(5_000, retryAfterSeconds * 1000);
      }
      return Math.min(2_000, 250 * (2 ** retryIndex));
    }

    async function request(path, requestOptions = {}) {
      const interactive = Boolean(requestOptions.interactive);
      let token = await getToken(interactive);
      let authorizationRetried = false;
      let transientRetries = 0;

      while (true) {
        let response;
        let payload;
        let retry;
        try {
          ({ response, payload, retry } = await fetchWithTimeout(`${API_ROOT}${path}`, {
            method: requestOptions.method || "GET",
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/json"
            }
          }, transientRetries < maxTransientRetries));
        } catch (error) {
          if (transientRetries >= maxTransientRetries) {
            throw error;
          }
          await sleepFn(250 * (2 ** transientRetries));
          transientRetries += 1;
          continue;
        }

        if (response.status === 401) {
          await removeToken(token);
          if (authorizationRetried) {
            throw codedError("AUTH_REQUIRED", "Google Calendar authorization expired. Reconnect to continue.");
          }
          token = await getToken(interactive);
          authorizationRetried = true;
          continue;
        }

        if (retry) {
          const delay = retryDelay(response, transientRetries);
          transientRetries += 1;
          await sleepFn(delay);
          continue;
        }

        if (!response.ok) {
          throw codedError(
            response.status === 403 ? "CALENDAR_ACCESS_DENIED" : "CALENDAR_REQUEST_FAILED",
            `Google Calendar request failed (${response.status}).`,
            payload
          );
        }
        return payload;
      }
    }

    async function listEvents(params = {}) {
      const now = params.now instanceof Date ? params.now : new Date();
      const timeMin = params.timeMin instanceof Date
        ? params.timeMin
        : new Date(new Date(now).setHours(0, 0, 0, 0));
      const timeMax = params.timeMax instanceof Date
        ? params.timeMax
        : new Date(now.getTime() + (36 * 60 * 60 * 1000));
      const baseQuery = {
        timeMin: timeMin.toISOString(),
        timeMax: timeMax.toISOString(),
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: "2500",
        fields: `nextPageToken,items(${EVENT_FIELDS})`
      };
      const events = [];
      const seenEventIds = new Set();
      const seenPageTokens = new Set();
      let pageToken = "";

      do {
        const query = new URLSearchParams(baseQuery);
        if (pageToken) {
          query.set("pageToken", pageToken);
        }
        const payload = await request(`/calendars/primary/events?${query}`, {
          interactive: params.interactive
        });
        // Empty item collections may be omitted. A malformed page must never
        // turn a partial result into the complete set of meeting candidates.
        const { items = [], nextPageToken = "" } = payload ?? {};
        if (
          !payload || typeof payload !== "object" || Array.isArray(payload) || payload.error
          || !Array.isArray(items)
          || typeof nextPageToken !== "string"
        ) {
          throw codedError("CALENDAR_INVALID_RESPONSE", "Google Calendar returned an invalid event page.");
        }
        // Schedule edits can shift page boundaries. Do not choose between
        // versions of the same event when preparing or rechecking an alarm.
        for (const event of items) {
          if (typeof event?.id !== "string" || !event.id.trim() || seenEventIds.has(event.id)) {
            throw codedError("CALENDAR_INVALID_RESPONSE", "Google Calendar returned a missing or duplicate event ID.");
          }
          seenEventIds.add(event.id);
          events.push(event);
        }
        if (nextPageToken && seenPageTokens.has(nextPageToken)) {
          throw codedError(
            "CALENDAR_PAGINATION_FAILED",
            "Google Calendar returned a repeated page token."
          );
        }
        if (nextPageToken) {
          seenPageTokens.add(nextPageToken);
        }
        pageToken = nextPageToken;
      } while (pageToken);

      return events;
    }

    async function getEvent(eventId, params = {}) {
      if (typeof eventId !== "string" || !eventId) {
        throw codedError("EVENT_ID_REQUIRED", "A calendar event ID is required.");
      }
      const query = new URLSearchParams({
        fields: EVENT_FIELDS
      });
      const event = await request(
        `/calendars/primary/events/${encodeURIComponent(eventId)}?${query}`,
        { interactive: params.interactive }
      );
      if (event?.id !== eventId) {
        throw codedError("CALENDAR_INVALID_RESPONSE", "Google Calendar did not return the requested event.");
      }
      return event;
    }

    async function disconnect() {
      const result = await identityCall(callback => chromeApi.identity.clearAllCachedAuthTokens(callback))
        .catch(() => null);
      if (!result || result.failed) {
        throw codedError("DISCONNECT_FAILED", "Could not clear Google Calendar authorization.");
      }
    }

    return Object.freeze({ disconnect, getEvent, getToken, listEvents });
  }

  return Object.freeze({ API_ROOT, EVENT_FIELDS, codedError, createClient });
});
