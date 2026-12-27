"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createServer } = require("node:http");
const CalendarApi = require("../src/calendar-api.js");

function chromeMock(tokens = ["token-1"]) {
  const values = [...tokens];
  return {
    runtime: { lastError: null },
    identity: {
      getAuthToken(_options, callback) {
        callback(values.shift());
      },
      removeCachedAuthToken(_options, callback) {
        callback();
      },
      clearAllCachedAuthTokens(callback) {
        callback();
      }
    }
  };
}

test("listEvents requests the primary calendar with read-only query parameters", async () => {
  let request;
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(),
    fetchFn: async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        status: 200,
        async json() {
          return { items: [{ id: "one" }] };
        }
      };
    }
  });

  const events = await client.listEvents({
    now: new Date("2026-07-30T00:00:00.000Z")
  });
  const url = new URL(request.url);

  assert.deepEqual(events, [{ id: "one" }]);
  assert.equal(url.pathname, "/calendar/v3/calendars/primary/events");
  assert.equal(url.searchParams.get("singleEvents"), "true");
  assert.equal(url.searchParams.get("orderBy"), "startTime");
  assert.equal(url.searchParams.get("maxResults"), "2500");
  assert.equal(url.searchParams.has("supportsAttachments"), false);
  assert.match(url.searchParams.get("fields"), /^nextPageToken,items\(/u);
  assert.equal(url.searchParams.get("fields").includes("attachments"), false);
  assert.equal(url.searchParams.get("fields").includes("htmlLink"), false);
  assert.equal(url.searchParams.get("fields").includes("organizer/self"), true);
  assert.equal(url.searchParams.get("fields").includes("attendeesOmitted"), true);
  assert.equal(
    url.searchParams.get("fields").includes("attendees(self,responseStatus,resource)"),
    true
  );
  assert.equal(
    url.searchParams.get("fields").includes("conferenceData/entryPoints(entryPointType,uri)"),
    true
  );
  assert.equal(url.searchParams.get("fields").includes("organizer,"), false);
  assert.equal(request.options.headers.Authorization, "Bearer token-1");
  assert.equal(request.options.credentials, "omit");
  assert.equal(request.options.cache, "no-store");
});

test("event rechecks neither follow a redirect nor read its response body", async () => {
  const paths = [];
  const server = createServer((request, response) => {
    paths.push(request.url);
    if (request.url === "/event") {
      response.writeHead(307, { Location: "/other" });
      response.end(JSON.stringify({ id: "selected" }));
    } else {
      response.end(JSON.stringify({ id: "selected" }));
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(),
    sleepFn: async () => {},
    fetchFn: async (_url, options) => fetch(`http://127.0.0.1:${server.address().port}/event`, options)
  });
  try {
    await assert.rejects(client.getEvent("selected"), error =>
      error.code === "CALENDAR_REQUEST_FAILED" && error.details === undefined);
    assert.deepEqual(paths, ["/event"]);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test("listEvents follows every Calendar page token", async () => {
  const requests = [];
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(["token-1", "token-2"]),
    fetchFn: async (url) => {
      requests.push(new URL(url));
      const pageToken = requests.at(-1).searchParams.get("pageToken");
      return {
        ok: true,
        status: 200,
        async json() {
          return pageToken
            ? { items: [{ id: "second" }] }
            : { items: [{ id: "first" }], nextPageToken: "page-2" };
        }
      };
    }
  });

  assert.deepEqual(await client.listEvents(), [{ id: "first" }, { id: "second" }]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].searchParams.has("pageToken"), false);
  assert.equal(requests[1].searchParams.get("pageToken"), "page-2");
});

test("each Calendar list uses one token across pages and gets a new one on the next read", async () => {
  const calls = [];
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(["first", "second"]),
    fetchFn: async (url, { headers }) => {
      calls.push(headers.Authorization);
      return Response.json(new URL(url).searchParams.has("pageToken") ? {} : { nextPageToken: "next" });
    }
  });
  assert.deepEqual(await client.listEvents(), []);
  assert.deepEqual(await client.listEvents(), []);
  assert.deepEqual(calls, ["Bearer first", "Bearer first", "Bearer second", "Bearer second"]);
});

test("replacing a token restarts pagination without reusing the previous account's cursor or events", async () => {
  const chromeApi = chromeMock(["initial", "replacement"]);
  const removed = [];
  chromeApi.identity.removeCachedAuthToken = ({ token }, callback) => { removed.push(token); callback(); };
  const calls = [];
  const client = CalendarApi.createClient({
    chromeApi,
    fetchFn: async (url, { headers }) => {
      const page = new URL(url).searchParams.get("pageToken");
      calls.push([headers.Authorization, page]);
      if (page === "old") return new Response(null, { status: 401 });
      if (page === "new") return Response.json({ items: [{ id: "last" }] });
      const initial = headers.Authorization === "Bearer initial";
      return Response.json({ items: [{ id: initial ? "discard" : "keep" }], nextPageToken: initial ? "old" : "new" });
    }
  });
  assert.deepEqual(await client.listEvents({ interactive: true }), [{ id: "keep" }, { id: "last" }]);
  assert.deepEqual(removed, ["initial"]);
  assert.deepEqual(calls, [
    ["Bearer initial", null], ["Bearer initial", "old"],
    ["Bearer replacement", null], ["Bearer replacement", "new"]
  ]);
});

test("an authorization restart cannot reset the page or transient retry limits", async () => {
  for (const failure of ["pages", "retries"]) {
    let calls = 0;
    const client = CalendarApi.createClient({
      chromeApi: chromeMock(Array(25).fill("token")),
      maxTransientRetries: 1, sleepFn: async () => {},
      fetchFn: async () => {
        calls++;
        if (calls === 2) return new Response(null, { status: 401 });
        if (failure === "retries") return new Response(null, { status: 503 });
        return Response.json({ nextPageToken: "next-" + calls });
      }
    });
    await assert.rejects(client.listEvents(), {
      code: failure === "pages" ? "CALENDAR_PAGINATION_FAILED" : "CALENDAR_REQUEST_FAILED"
    });
    assert.equal(calls, failure === "pages" ? 21 : 3);
  }
});

test("listEvents rejects a repeated page token instead of looping", async () => {
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(["token-1", "token-2"]),
    fetchFn: async () => ({
      ok: true,
      status: 200,
      async json() {
        return { items: [], nextPageToken: "same-page" };
      }
    })
  });

  await assert.rejects(
    client.listEvents(),
    (error) => error.code === "CALENDAR_PAGINATION_FAILED"
  );
});

test("pagination can finish at the page limit but must not follow an endless sequence of new tokens", async () => {
  for (const finish of [true, false]) {
    let pages = 0;
    const client = CalendarApi.createClient({
      chromeApi: chromeMock(Array(21).fill("token")),
      fetchFn: async () => {
        pages++;
        if (finish && pages === 20) return Response.json({ items: [{ id: "last" }] });
        return Response.json({ nextPageToken: String(pages) });
      }
    });
    if (finish) assert.deepEqual(await client.listEvents(), [{ id: "last" }]);
    else await assert.rejects(client.listEvents(), { code: "CALENDAR_PAGINATION_FAILED" });
    assert.equal(pages, 20);
  }
});

test("listEvents never returns a partial schedule after a malformed later page", async () => {
  for (const page of [
    null, "not an event page", [], { error: { code: 403 } },
    { items: {} }, { items: null }, { items: [null] }, { items: [{ id: " " }] },
    { items: [{ id: "second" }], nextPageToken: 42 }
  ]) {
    const client = CalendarApi.createClient({
      chromeApi: chromeMock(["one", "two"]),
      fetchFn: async url => ({
        ok: true, status: 200,
        json: async () => new URL(url).searchParams.has("pageToken")
          ? page : { items: [{ id: "first" }], nextPageToken: "another" }
      })
    });
    await assert.rejects(client.listEvents(), { code: "CALENDAR_INVALID_RESPONSE" });
  }
});

test("invalid page tokens cannot change during URL encoding or initiate another request", async () => {
  for (const nextPageToken of [" ", " next", "next\n", "a\0b", "a\ud800b"]) {
    const client = CalendarApi.createClient({
      chromeApi: chromeMock(),
      fetchFn: async () => Response.json({ items: [{ id: "first" }], nextPageToken })
    });
    await assert.rejects(client.listEvents(), { code: "CALENDAR_INVALID_RESPONSE" });
  }
});

test("a single schedule cannot contain two versions of one Calendar event", async () => {
  const first = { id: "event", summary: "Original" };
  const changed = { id: first.id, summary: "Replacement" };
  for (const pages of [
    [{ items: [first, first] }],
    [{ items: [first], nextPageToken: "next" }, { items: [changed] }]
  ]) {
    const client = CalendarApi.createClient({
      chromeApi: chromeMock(["first", "second"]),
      fetchFn: async () => Response.json(pages.shift())
    });
    await assert.rejects(client.listEvents(), { code: "CALENDAR_INVALID_RESPONSE" });
  }
});

test("a page with omitted empty items can still lead to a later page", async () => {
  const pages = [{ nextPageToken: "next" }, { items: [{ id: "only" }], nextPageToken: "last" }, {}];
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(["one", "two", "three"]),
    fetchFn: async () => ({ ok: true, status: 200, json: async () => pages.shift() })
  });
  assert.deepEqual(await client.listEvents(), [{ id: "only" }]);
  assert.equal(pages.length, 0);
});

test("event IDs must survive a round trip through the lookup URL", async () => {
  for (const id of [".", "..", " ", " padded", "a\tb", "a\0b", "a\udfff"]) {
    const client = CalendarApi.createClient({
      chromeApi: chromeMock(),
      fetchFn: async () => Response.json({ items: [{ id }] })
    });
    await assert.rejects(client.getEvent(id), { code: "EVENT_ID_REQUIRED" });
    await assert.rejects(client.listEvents(), { code: "CALENDAR_INVALID_RESPONSE" });
  }
});

test("an event lookup must return the requested event without an API error", async () => {
  for (const result of [{ id: "other" }, { id: "selected", error: { code: 403 } }]) {
    const client = CalendarApi.createClient({
      chromeApi: chromeMock(),
      fetchFn: async () => Response.json(result)
    });
    await assert.rejects(client.getEvent("selected"), { code: "CALENDAR_INVALID_RESPONSE" });
  }
});

test("a 401 removes the stale token and retries once", async () => {
  let calls = 0;
  let removed = 0;
  const chromeApi = chromeMock(["old-token", "new-token"]);
  chromeApi.identity.removeCachedAuthToken = (_options, callback) => {
    removed += 1;
    callback();
  };
  const client = CalendarApi.createClient({
    chromeApi,
    fetchFn: async (_url, options) => {
      calls += 1;
      if (calls === 1) {
        assert.equal(options.headers.Authorization, "Bearer old-token");
        return { ok: false, status: 401, async json() { return {}; } };
      }
      assert.equal(options.headers.Authorization, "Bearer new-token");
      return { ok: true, status: 200, async json() { return { items: [] }; } };
    }
  });

  await client.listEvents();
  assert.equal(calls, 2);
  assert.equal(removed, 1);
});

test("current Chrome identity result objects are accepted", async () => {
  const chromeApi = chromeMock();
  chromeApi.identity.getAuthToken = (_options, callback) => {
    callback({ token: "object-token", grantedScopes: [] });
  };
  let authorization;
  const client = CalendarApi.createClient({
    chromeApi,
    fetchFn: async (_url, options) => {
      authorization = options.headers.Authorization;
      return { ok: true, status: 200, async json() { return { items: [] }; } };
    }
  });

  await client.listEvents();
  assert.equal(authorization, "Bearer object-token");
});

test("a stalled passive token read frees the queue without sending late credentials or timing out consent", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const chromeApi = chromeMock();
  let reply;
  chromeApi.identity.getAuthToken = (_options, callback) => { reply = callback; };
  const calls = [];
  const client = CalendarApi.createClient({
    chromeApi, requestTimeoutMs: 50,
    fetchFn: async (_url, { headers }) => { calls.push(headers.Authorization); return Response.json({ items: [] }); }
  });
  const passive = client.listEvents().catch(error => error);
  t.mock.timers.tick(50);
  const timeout = await Promise.race([passive, new Promise(resolve => setImmediate(resolve))]);
  assert.equal(timeout?.code, "CALENDAR_REQUEST_TIMEOUT");
  reply("stale-token");
  const consent = client.listEvents({ interactive: true });
  t.mock.timers.tick(5_000);
  reply("new-token");
  assert.deepEqual(await consent, []);
  assert.deepEqual(calls, ["Bearer new-token"]);
});

test("passive credentials delivered after sleep expire even before the timer can fire", async t => {
  let now = 100;
  t.mock.method(Date, "now", () => now);
  const chromeApi = chromeMock();
  let lastErrors = 0;
  let calls = 0;
  chromeApi.runtime = { get lastError() { lastErrors++; return null; } };
  chromeApi.identity.getAuthToken = (_options, callback) => {
    now += 50;
    callback("token");
  };
  const client = CalendarApi.createClient({
    chromeApi, requestTimeoutMs: 50,
    fetchFn: async () => { calls++; return Response.json({ items: [] }); }
  });
  await assert.rejects(client.listEvents(), { code: "CALENDAR_REQUEST_TIMEOUT" });
  assert.equal(calls, 0);
  assert.equal(lastErrors, 1);
  assert.deepEqual(await client.listEvents({ interactive: true }), []);
  assert.equal(calls, 1);
});

test("stalled token removal allows one refresh and stalled disconnect cleanup remains retryable", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const chromeApi = chromeMock(["expired", "fresh"]);
  const callbacks = [];
  chromeApi.identity.removeCachedAuthToken = (_options, callback) => callbacks.push(callback);
  chromeApi.identity.clearAllCachedAuthTokens = callback => callbacks.push(callback);
  const client = CalendarApi.createClient({
    chromeApi, requestTimeoutMs: 100,
    fetchFn: async (_url, { headers }) => headers.Authorization === "Bearer expired"
      ? Response.json({}, { status: 401 }) : Response.json({ items: [{ id: "fresh" }] })
  });
  const events = client.listEvents();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(callbacks.length, 1);
  t.mock.timers.tick(100);
  assert.deepEqual(await Promise.race([events, new Promise(resolve => setImmediate(resolve))]), [{ id: "fresh" }]);
  const cleanup = client.disconnect().catch(error => error);
  t.mock.timers.tick(100);
  const failure = await Promise.race([cleanup, new Promise(resolve => setImmediate(resolve))]);
  assert.equal(failure?.code, "DISCONNECT_FAILED");
  let errorsRead = 0;
  chromeApi.runtime = { get lastError() { errorsRead++; return { message: "private" }; } };
  for (const callback of callbacks) callback();
  assert.equal(errorsRead, 2);
  chromeApi.runtime = {};
  chromeApi.identity.clearAllCachedAuthTokens = callback => callback();
  await client.disconnect();
});

test("invalid identity responses never reach Calendar as bearer tokens", async () => {
  for (const token of [true, 7, [], {}, " ", "bad token", "token\r\n", "token\0", " token", "token\t"]) {
    for (const interactive of [false, true]) {
      const chromeApi = chromeMock([{ token }]);
      let requests = 0;
      const client = CalendarApi.createClient({
        chromeApi, fetchFn: async () => {
          requests++;
          return { ok: true, json: async () => ({}) };
        }
      });
      await assert.rejects(client.listEvents({ interactive }), { code: interactive ? "AUTH_FAILED" : "AUTH_REQUIRED" });
      assert.equal(requests, 0);
    }
  }
});

test("identity errors reject even with a token and never echo Chrome diagnostics", async () => {
  for (const mode of ["empty", "message", "throw"]) {
    const chromeApi = chromeMock(["unused", "unused"]);
    if (mode === "throw") {
      const fail = () => { throw new Error("private identity details"); };
      chromeApi.identity.getAuthToken = chromeApi.identity.clearAllCachedAuthTokens = fail;
    } else {
      chromeApi.runtime.lastError = mode === "message" ? { message: "private identity details" } : {};
    }
    const client = CalendarApi.createClient({ chromeApi, fetchFn: async () => assert.fail() });
    await assert.rejects(client.getToken(true), error =>
      error.code === "AUTH_FAILED" && !error.message.includes("private"));
    await assert.rejects(client.disconnect(), error =>
      error.code === "DISCONNECT_FAILED" && !error.message.includes("private"));
  }
});

test("eviction failure after a 401 consumes Chrome's error and still tries a replacement token", async () => {
  const chromeApi = chromeMock(["expired", "replacement"]);
  let consumed = false;
  chromeApi.identity.removeCachedAuthToken = (_details, callback) => {
    chromeApi.runtime = { get lastError() { consumed = true; return { message: "eviction failed" }; } };
    callback();
    chromeApi.runtime = {};
  };
  const client = CalendarApi.createClient({
    chromeApi, fetchFn: async (_url, { headers }) => headers.Authorization === "Bearer expired"
      ? { ok: false, status: 401, json: async () => ({}) }
      : { ok: true, status: 200, json: async () => ({ items: [] }) }
  });
  assert.deepEqual(await client.listEvents(), []);
  assert.equal(consumed, true);
});

test("a second 401 invalidates the replacement token and asks for reconnection", async () => {
  for (const interactive of [false, true]) {
    const chromeApi = chromeMock(["old-token", "replacement-token", "unused"]);
    const removed = [];
    chromeApi.identity.removeCachedAuthToken = ({ token }, callback) => {
      removed.push(token);
      callback();
    };
    let calls = 0;
    const client = CalendarApi.createClient({
      chromeApi,
      fetchFn: async () => {
        calls++;
        return { ok: false, status: 401, json: async () => ({ error: "private details" }) };
      }
    });
    await assert.rejects(client.listEvents({ interactive }), { code: "AUTH_REQUIRED" });
    assert.equal(calls, 2);
    assert.deepEqual(removed, ["old-token", "replacement-token"]);
  }
});

test("stalled 401 and transient error bodies cannot prevent token replacement or a scheduled retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const chromeApi = chromeMock(["expired", "replacement"]);
  const removed = [], attempts = [], delays = [], cancelled = [];
  chromeApi.identity.removeCachedAuthToken = ({ token }, callback) => { removed.push(token); callback(); };
  const client = CalendarApi.createClient({
    chromeApi, sleepFn: async delay => delays.push(delay),
    fetchFn: async (_url, { headers }) => {
      attempts.push(headers.Authorization);
      const status = [401, 429, 503][attempts.length - 1];
      if (!status) return Response.json({ items: [{ id: "recovered" }] });
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode('{"error":')); },
        cancel() {
          cancelled.push(status);
          if (status === 429) throw new Error("private provider failure");
          return new Promise(() => {});
        }
      }), { status, headers: { "Retry-After": "2" } });
    }
  });
  const result = await Promise.race([client.listEvents(), new Promise(resolve => setImmediate(resolve))]);
  assert.deepEqual(result, [{ id: "recovered" }]);
  assert.deepEqual(removed, ["expired"]);
  assert.deepEqual(attempts, ["Bearer expired", "Bearer replacement", "Bearer replacement", "Bearer replacement"]);
  assert.deepEqual(delays, [2_000, 2_000]);
  assert.deepEqual(cancelled, [401, 429, 503]);
});

test("transient Calendar failures retry with bounded delays", async () => {
  let calls = 0;
  const delays = [];
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(),
    sleepFn: async (milliseconds) => delays.push(milliseconds),
    fetchFn: async () => {
      calls += 1;
      if (calls < 3) {
        return { ok: false, status: 503, headers: { get() { return null; } } };
      }
      return { ok: true, status: 200, async json() { return { items: [] }; } };
    }
  });

  assert.deepEqual(await client.listEvents(), []);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [250, 500]);
});

test("Retry-After seconds are honored within the bounded delay", async () => {
  let calls = 0;
  const delays = [];
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(),
    maxTransientRetries: 1,
    sleepFn: async (milliseconds) => delays.push(milliseconds),
    fetchFn: async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          status: 429,
          headers: { get(name) { return name === "retry-after" ? "1" : null; } }
        };
      }
      return { ok: true, status: 200, async json() { return { items: [] }; } };
    }
  });

  await client.listEvents();
  assert.deepEqual(delays, [1000]);
});

test("Calendar respects Retry-After dates and stops instead of retrying before a long delay", async t => {
  const now = Date.UTC(2026, 11, 26, 12, 0, 0, 250);
  t.mock.method(Date, "now", () => now);
  const at = seconds => new Date(now + seconds * 1000).toUTCString();
  for (const [header, delay] of [
    [at(3), 2_750], [at(-1), 0], ["0", 0], ["5", 5_000],
    ["1e0", 250], ["0x2", 250], ["-1", 250], ["bad", 250],
    [at(8), null], ["6", null], ["9".repeat(350), null]
  ]) {
    const delays = [];
    let calls = 0;
    const client = CalendarApi.createClient({
      chromeApi: chromeMock(),
      sleepFn: async ms => delays.push(ms),
      fetchFn: async () => ++calls === 1
        ? new Response(null, { status: 429, headers: { "Retry-After": header } })
        : Response.json({ items: [] })
    });
    if (delay === null) {
      await assert.rejects(client.listEvents(), { code: "CALENDAR_REQUEST_FAILED" });
      assert.equal(calls, 1);
      assert.deepEqual(delays, []);
    } else {
      assert.deepEqual(await client.listEvents(), []);
      assert.deepEqual(delays, [delay], header);
    }
  }
});

test("cancelling a passive Calendar read releases each wait and prevents more requests", async () => {
  for (const stage of ["queued", "identity", "fetch", "json", "backoff", "replacement"]) {
    const controller = new AbortController();
    const reason = new Error("stopped");
    const chromeApi = chromeMock();
    let reply, fetched, tokens = 0, attempts = 0;
    const stop = () => controller.abort(reason);
    const stalled = () => new Promise(() => {});
    chromeApi.identity.getAuthToken = (_, callback) => {
      tokens++;
      if (stage === "identity") { reply = callback; stop(); }
      else callback("token");
    };
    chromeApi.identity.removeCachedAuthToken = (_, callback) => { stop(); callback(); };
    const client = CalendarApi.createClient({
      chromeApi,
      sleepFn: () => { stop(); return stalled(); },
      fetchFn: async (_url, { signal }) => {
        attempts++;
        fetched = signal;
        if (stage === "fetch") { stop(); return stalled(); }
        if (stage === "json") return { status: 200, ok: true, json() { stop(); return stalled(); } };
        if (stage === "replacement") return new Response(null, { status: 401 });
        return new Response(null, { status: 503 });
      }
    });
    if (stage === "queued") stop();
    const result = client.getEvent("event", { signal: controller.signal }).catch(error => error);
    assert.equal(await Promise.race([result, new Promise(resolve => setImmediate(resolve))]), reason, stage);
    reply?.("late");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(tokens, stage === "queued" ? 0 : 1);
    assert.equal(attempts, stage === "queued" || stage === "identity" ? 0 : 1);
    if (stage === "fetch" || stage === "json") assert.equal(fetched.aborted, true);
  }
});

test("network failures stop after the configured retry bound", async () => {
  let calls = 0;
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(),
    maxTransientRetries: 1,
    sleepFn: async () => undefined,
    fetchFn: async () => {
      calls += 1;
      throw new Error("offline");
    }
  });

  await assert.rejects(
    client.listEvents(),
    (error) => error.code === "CALENDAR_REQUEST_FAILED"
  );
  assert.equal(calls, 2);
});

test("Calendar requests have a stable timeout error", async () => {
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(),
    requestTimeoutMs: 5,
    maxTransientRetries: 0,
    fetchFn: async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
    })
  });

  await assert.rejects(
    client.listEvents(),
    (error) => error.code === "CALENDAR_REQUEST_TIMEOUT"
  );
});

test("response body stalls time out for success and error responses", async () => {
  for (const status of [200, 403]) {
    const client = CalendarApi.createClient({
      chromeApi: chromeMock(), requestTimeoutMs: 5, maxTransientRetries: 0,
      fetchFn: async (_url, { signal }) => ({
        status, ok: status === 200,
        json: () => new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        })
      })
    });
    await assert.rejects(client.listEvents(), { code: "CALENDAR_REQUEST_TIMEOUT" });
  }
});

test("a deadline releases retries even if fetch or JSON ignores cancellation", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const stage of ["headers", "body"]) {
    let release;
    const stalled = new Promise(resolve => { release = resolve; });
    let attempts = 0;
    let expiredSignal;
    let cancellations = 0;
    let bodyReads = 0;
    const response = {
      ok: true, status: 200,
      body: { async cancel() { cancellations++; } },
      json() { bodyReads++; return stalled; }
    };
    const client = CalendarApi.createClient({
      chromeApi: chromeMock(), requestTimeoutMs: 50, maxTransientRetries: 1,
      sleepFn: async () => {},
      fetchFn: async (_url, { signal }) => {
        if (++attempts > 1) return Response.json({ items: [{ id: "fresh" }] });
        expiredSignal = signal;
        return stage === "headers" ? stalled : response;
      }
    });
    const turn = () => new Promise(resolve => setImmediate(resolve));
    const events = client.listEvents();
    await turn();
    t.mock.timers.tick(50);
    assert.equal(expiredSignal.aborted, true);
    assert.deepEqual(await Promise.race([events, turn()]), [{ id: "fresh" }]);
    release(stage === "headers" ? response : { nextPageToken: "expired" });
    await turn();
    assert.equal(attempts, 2);
    assert.equal(cancellations, stage === "headers" ? 1 : 0);
    assert.equal(bodyReads, stage === "headers" ? 0 : 1);
  }
});

test("overdue headers and JSON cannot beat the timeout after a suspended event loop", async t => {
  let now = 100;
  t.mock.method(Date, "now", () => now);
  for (const stage of ["headers", "body"]) {
    const signals = [];
    let cancelled = 0;
    let reads = 0;
    const client = CalendarApi.createClient({
      chromeApi: chromeMock(), requestTimeoutMs: 50, maxTransientRetries: 1,
      sleepFn: async () => {},
      fetchFn: async (_url, { signal }) => {
        signals.push(signal);
        if (signals.length > 1) return Response.json({ items: [{ id: "fresh" }] });
        if (stage === "headers") now += 50;
        return {
          ok: true, status: 200,
          body: { async cancel() { cancelled++; } },
          async json() { reads++; now += 50; return { items: [{ id: "late" }] }; }
        };
      }
    });
    assert.deepEqual(await client.listEvents(), [{ id: "fresh" }]);
    assert.deepEqual(signals.map(signal => signal.aborted), [true, false]);
    assert.equal(cancelled, stage === "headers" ? 1 : 0);
    assert.equal(reads, stage === "headers" ? 0 : 1);
  }
});

test("timeout covers a partial real HTTP body and permits a later request", async t => {
  const setGuard = setTimeout, clearGuard = clearTimeout;
  // Keep the client's Date.now() deadline on the same clock as its timer.
  // Host scheduling delays must not expire the second loopback request.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  let stall = true;
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    if (stall) response.write('{"items":[');
    else response.end('{"items":[]}');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let watchdog;
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(["test-token", "test-token"]), requestTimeoutMs: 200, maxTransientRetries: 0,
    fetchFn: async (_url, options) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}`, options);
      // Advance the request deadline after fetch has delivered the headers.
      if (stall) setImmediate(() => t.mock.timers.tick(200));
      return response;
    }
  });
  try {
    const guard = new Promise((_resolve, reject) => {
      watchdog = setGuard(() => reject(new Error("Calendar timeout test stalled")), 10000);
    });
    await assert.rejects(Promise.race([client.listEvents(), guard]), { code: "CALENDAR_REQUEST_TIMEOUT" });
    stall = false;
    assert.deepEqual(await Promise.race([client.listEvents(), guard]), []);
  } finally {
    clearGuard(watchdog);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test("afternoon refresh includes morning events in today's total", async () => {
  const Core = require("../src/core.js");
  const now = new Date(2026, 8, 8, 16);
  const event = { id: "morning", start: { dateTime: new Date(2026, 8, 8, 9).toISOString() }, end: { dateTime: new Date(2026, 8, 8, 10).toISOString() } };
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(),
    fetchFn: async (url) => {
      const minimum = Date.parse(new URL(url).searchParams.get("timeMin"));
      assert.equal(minimum, new Date(2026, 8, 8).getTime());
      return { status: 200, ok: true, json: async () => ({ items: Date.parse(event.end.dateTime) > minimum ? [event] : [] }) };
    }
  });
  const deck = Core.buildTodayDeck(Core.normalizeEvents(await client.listEvents({ now })), now);
  assert.equal(deck.totalMinutes, 60);
  assert.equal(deck.eventCount, 1);
});

test("non-interactive missing authorization has a stable error code", async () => {
  const chromeApi = chromeMock([]);
  chromeApi.runtime.lastError = { message: "OAuth2 not granted" };
  const client = CalendarApi.createClient({
    chromeApi,
    fetchFn: async () => {
      throw new Error("fetch should not run");
    }
  });

  await assert.rejects(
    client.listEvents(),
    (error) => error.code === "AUTH_REQUIRED"
  );
});

test("getEvent validates and safely encodes Calendar event IDs", async () => {
  let requestedUrl = "";
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(),
    fetchFn: async (url) => {
      requestedUrl = url;
      return { ok: true, status: 200, async json() { return { id: "event/one" }; } };
    }
  });

  await assert.rejects(
    client.getEvent(""),
    (error) => error.code === "EVENT_ID_REQUIRED"
  );
  assert.deepEqual(await client.getEvent("event/one"), { id: "event/one" });
  assert.match(requestedUrl, /events\/event%2Fone\?/u);
  const fields = new URL(requestedUrl).searchParams.get("fields");
  assert.equal(fields.includes("organizer/self"), true);
  assert.equal(fields.includes("attendeesOmitted"), true);
  assert.equal(fields.includes("attendees(self,responseStatus,resource)"), true);
});

test("Calendar access errors preserve a stable code and response details", async () => {
  const client = CalendarApi.createClient({
    chromeApi: chromeMock(),
    maxTransientRetries: 0,
    fetchFn: async () => ({
      ok: false,
      status: 403,
      async json() { return { error: { reason: "forbidden" } }; }
    })
  });

  await assert.rejects(
    client.listEvents(),
    (error) => (
      error.code === "CALENDAR_ACCESS_DENIED"
      && error.details.error.reason === "forbidden"
    )
  );
});

test("disconnect reports Chrome identity failures", async () => {
  const chromeApi = chromeMock();
  chromeApi.identity.clearAllCachedAuthTokens = (callback) => {
    chromeApi.runtime.lastError = { message: "Could not clear tokens" };
    callback();
    chromeApi.runtime.lastError = null;
  };
  const client = CalendarApi.createClient({ chromeApi, fetchFn: async () => undefined });

  await assert.rejects(
    client.disconnect(),
    (error) => error.code === "DISCONNECT_FAILED"
  );
});
