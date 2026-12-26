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
  // A sync covers at most today plus 36 hours. Even a stream of unique
  // cursors must release the queue for pause, disconnect and later refreshes.
  const MAX_EVENT_PAGES = 20;
  const MAX_RETRY_DELAY_MS = 5_000;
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

  function timeoutError() {
    return codedError("CALENDAR_REQUEST_TIMEOUT", "Google Calendar request timed out.");
  }

  function validIdentifier(value) {
    // URLSearchParams replaces lone surrogates and encodeURIComponent throws on them.
    return typeof value === "string" && value.length > 0 && value === value.trim()
      && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(value);
  }

  function validEventId(value) {
    // Even encoded dot segments would navigate away from the event resource.
    return validIdentifier(value) && value !== "." && value !== "..";
  }

  function createClient(options = {}) {
    const chromeApi = options.chromeApi || (
      typeof globalThis === "object" ? globalThis.chrome : undefined
    );
    const fetchFn = options.fetchFn || (
      typeof globalThis === "object" ? globalThis.fetch : undefined
    );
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

    async function waitForRead(signal, start, cancel) {
      if (!signal) return start();
      signal.throwIfAborted();
      let stop;
      const stopped = new Promise((_resolve, reject) => {
        stop = () => {
          reject(signal.reason);
          cancel?.();
        };
        signal.addEventListener("abort", stop, { once: true });
      });
      try {
        return await Promise.race([stopped, start()]);
      } finally {
        signal.removeEventListener("abort", stop);
      }
    }

    function waitToRetry(signal, milliseconds) {
      if (options.sleepFn) return waitForRead(signal, () => options.sleepFn(milliseconds));
      let timer;
      return waitForRead(signal, () => new Promise(resolve => {
        timer = setTimeout(resolve, milliseconds);
      }), () => clearTimeout(timer));
    }

    // Passive Chrome callbacks share the Calendar request timeout. A delayed
    // callback must still consume lastError, but cannot resume an expired call.
    function identityCall(start, interactive = false, signal) {
      let timer;
      const deadlineAt = interactive ? Infinity : Date.now() + requestTimeoutMs;
      // Let an open consent prompt settle before disconnect clears Chrome's tokens.
      return waitForRead(interactive ? null : signal, () => new Promise((resolve, reject) => {
        if (!interactive) {
          timer = setTimeout(() => reject(timeoutError()), requestTimeoutMs);
        }
        try {
          start(result => {
            const failed = hasRuntimeError();
            if (Date.now() >= deadlineAt) reject(timeoutError());
            else resolve({ result, failed });
          });
        } catch (_error) {
          reject(codedError("AUTH_FAILED", "Could not connect to Google Calendar."));
        }
      })).finally(() => clearTimeout(timer));
    }

    async function getToken(interactive, signal) {
      signal?.throwIfAborted();
      const { result, failed } = await identityCall(callback =>
        chromeApi.identity.getAuthToken({ interactive: Boolean(interactive) }, callback), interactive, signal);
      signal?.throwIfAborted();
      const token = typeof result === "string" ? result : result?.token;
      if (failed || typeof token !== "string" || !/^[!-~]+$/u.test(token)) {
        throw codedError(
          interactive ? "AUTH_FAILED" : "AUTH_REQUIRED",
          interactive ? "Could not connect to Google Calendar." : "Google Calendar is not connected."
        );
      }
      return token;
    }

    function removeToken(token, signal) {
      // Best effort. Chrome may still provide a fresh token on retry.
      return identityCall(callback => chromeApi.identity.removeCachedAuthToken({ token }, callback), false, signal)
        .catch(() => undefined);
    }

    async function readResponse(url, fetchOptions, mayRetry, deadlineAt) {
      const response = await fetchFn(url, fetchOptions);
      // Authentication and retries depend only on status and headers.
      // Discard late responses without starting another body read.
      const retry = mayRetry && RETRYABLE_STATUSES.has(response.status);
      const redirect = response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400);
      if (fetchOptions.signal?.aborted || Date.now() >= deadlineAt || redirect || response.status === 401 || retry) {
        try { response.body?.cancel().catch(() => {}); } catch (_error) { /* Best effort. */ }
        return { response, retry };
      }
      let payload = null;
      try {
        payload = await response.json();
      } catch (error) {
        if (response.ok) throw error;
      }
      return { response, payload };
    }

    async function fetchWithTimeout(url, fetchOptions, mayRetry, signal) {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const deadlineAt = Date.now() + requestTimeoutMs;
      let timer;
      const deadline = new Promise((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(timeoutError());
          controller?.abort();
        }, requestTimeoutMs);
      });
      try {
        const result = await waitForRead(signal, () => Promise.race([
          readResponse(url, { ...fetchOptions, signal: controller?.signal }, mayRetry, deadlineAt),
          deadline
        ]), () => controller?.abort());
        // A suspended worker can run the fetch or JSON continuation before its timer.
        if (Date.now() >= deadlineAt) throw timeoutError();
        return result;
      } catch (error) {
        signal?.throwIfAborted();
        if (Date.now() >= deadlineAt || error?.name === "AbortError" || error?.code === "CALENDAR_REQUEST_TIMEOUT") {
          controller?.abort();
          throw timeoutError();
        }
        throw codedError("CALENDAR_REQUEST_FAILED", "Google Calendar request failed.");
      } finally {
        clearTimeout(timer);
      }
    }

    function retryDelay(response, retryIndex) {
      let retryAfter = "";
      try {
        retryAfter = response.headers?.get("retry-after")?.trim() || "";
      } catch (_error) {
        retryAfter = "";
      }
      if (/^\d+$/u.test(retryAfter)) return Number(retryAfter) * 1000;
      if (retryAfter.endsWith(" GMT")) {
        const date = new Date(retryAfter);
        if (date.toUTCString() === retryAfter) return Math.max(0, date.getTime() - Date.now());
      }
      return Math.min(2_000, 250 * (2 ** retryIndex));
    }

    async function authorizedRead({ interactive, signal }, read) {
      const session = { token: await getToken(interactive, signal), signal, transientRetries: 0, pages: 0 };
      try {
        return await read(session);
      } catch (error) {
        if (error.code !== "AUTH_REQUIRED") throw error;
        // A replacement credential may represent another primary calendar.
        // Restart once without carrying over a page token or partial results.
        session.token = await getToken(interactive, signal);
        return read(session);
      }
    }

    async function request(path, session) {
      const { signal } = session;
      while (true) {
        signal?.throwIfAborted();
        let response;
        let payload;
        let retry;
        try {
          ({ response, payload, retry } = await fetchWithTimeout(`${API_ROOT}${path}`, {
            method: "GET",
            cache: "no-store",
            credentials: "omit",
            redirect: "manual",
            headers: {
              Authorization: `Bearer ${session.token}`,
              Accept: "application/json"
            }
          }, session.transientRetries < maxTransientRetries, signal));
        } catch (error) {
          signal?.throwIfAborted();
          if (session.transientRetries >= maxTransientRetries) {
            throw error;
          }
          await waitToRetry(signal, 250 * (2 ** session.transientRetries));
          session.transientRetries += 1;
          continue;
        }

        signal?.throwIfAborted();
        if (response.status === 401) {
          await removeToken(session.token, signal);
          signal?.throwIfAborted();
          throw codedError("AUTH_REQUIRED", "Google Calendar authorization expired. Reconnect to continue.");
        }

        if (retry) {
          const delay = retryDelay(response, session.transientRetries);
          // Keep the queue available without shortening a server-requested wait.
          if (delay <= MAX_RETRY_DELAY_MS) {
            session.transientRetries += 1;
            await waitToRetry(signal, delay);
            continue;
          }
        }

        if (!response.ok) {
          throw codedError(
            response.status === 403 ? "CALENDAR_ACCESS_DENIED" : "CALENDAR_REQUEST_FAILED",
            `Google Calendar request failed (${response.status}).`,
            payload
          );
        }
        session.transientRetries = 0;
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
      return authorizedRead(params, session => listPages(baseQuery, session));
    }

    async function listPages(baseQuery, session) {
      const events = [];
      const seenEventIds = new Set();
      const seenPageTokens = new Set();
      let pageToken = "";

      do {
        const query = new URLSearchParams(baseQuery);
        if (pageToken) {
          query.set("pageToken", pageToken);
        }
        const payload = await request(`/calendars/primary/events?${query}`, session);
        session.pages++;
        // Empty item collections may be omitted. A malformed page must never
        // turn a partial result into the complete set of meeting candidates.
        const { items = [], nextPageToken = "" } = payload ?? {};
        if (
          !payload || typeof payload !== "object" || Array.isArray(payload) || payload.error
          || !Array.isArray(items)
          || (nextPageToken !== "" && !validIdentifier(nextPageToken))
        ) {
          throw codedError("CALENDAR_INVALID_RESPONSE", "Google Calendar returned an invalid event page.");
        }
        // Schedule edits can shift page boundaries. Do not choose between
        // versions of the same event when preparing or rechecking an alarm.
        for (const event of items) {
          if (!validEventId(event?.id) || event.error || seenEventIds.has(event.id)) {
            throw codedError("CALENDAR_INVALID_RESPONSE", "Google Calendar returned an invalid or duplicate event.");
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
          if (session.pages >= MAX_EVENT_PAGES) {
            throw codedError("CALENDAR_PAGINATION_FAILED", "Google Calendar exceeded the event page limit.");
          }
        }
        pageToken = nextPageToken;
      } while (pageToken);

      return events;
    }

    async function getEvent(eventId, params = {}) {
      if (!validEventId(eventId)) {
        throw codedError("EVENT_ID_REQUIRED", "A calendar event ID is required.");
      }
      const query = new URLSearchParams({
        fields: EVENT_FIELDS
      });
      const path = `/calendars/primary/events/${encodeURIComponent(eventId)}?${query}`;
      const event = await authorizedRead(params, session => request(path, session));
      if (event?.id !== eventId || event.error) {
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
