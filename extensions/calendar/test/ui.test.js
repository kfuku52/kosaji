"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const Settings = require("../src/settings.js");
const Core = require("../src/core.js");

const root = path.resolve(__dirname, "..");

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function messageKeys(html) {
  return [...html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/gu)].map((match) => match[1]);
}

async function pageHarness(page, responder, i18n, clock = {}) {
  const nodes = new Map();
  const downloads = [];
  let focused;
  function element(tag = "div") {
    const listeners = {};
    return {
      tag, hidden: false, disabled: false, textContent: "", value: "", checked: false, children: [], dataset: {},
      classList: { toggle() {} },
      addEventListener(type, listener) { listeners[type] = listener; },
      async trigger(type, target) { await listeners[type]({ preventDefault() {}, target }); },
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
      focus() { this.focused = true; focused = this; },
      blur() { if (focused === this) focused = undefined; },
      click() {
        assert.equal(this.tag, "a");
        downloads.push({ href: this.href, name: this.download });
      },
      setCustomValidity(value) { this.validationMessage = value; }
    };
  }
  for (const match of read(`src/${page}.html`).matchAll(/<([a-z][a-z0-9]*)\b[^>]*\bid="([^"]+)"[^>]*>/gu)) {
    const node = element(match[1]);
    node.hidden = /\bhidden\b/u.test(match[0]);
    nodes.set(match[2], node);
  }
  const requests = [];
  let optionsOpened = 0;
  let storageChanged;
  const context = vm.createContext({
    Date, Intl, URLSearchParams, Blob, window: { location: { search: "" }, close() {} },
    setTimeout: () => 1, clearTimeout() {}, ...clock,
    KosajiCalendarSettings: Settings,
    document: {
      get activeElement() { return focused; },
      documentElement: {},
      getElementById: id => nodes.get(id),
      createElement: element,
      querySelectorAll: selector => selector.startsWith("[data-i18n]")
        ? []
        : [...nodes.values()].filter(node => node.tag === "button" || node.tag === "input")
    },
    chrome: { i18n, storage: { onChanged: { addListener(listener) { storageChanged = listener; } } }, runtime: {
      id: "a".repeat(32),
      lastError: null,
      sendMessage(request, callback) {
        requests.push(request);
        const result = responder(request);
        if (result instanceof Promise) result.then(callback);
        else callback(result);
      },
      openOptionsPage() { optionsOpened++; }
    } }
  });
  if (nodes.has("settings-form")) {
    nodes.get("settings-form").reportValidity = () => [...nodes.values()].every(node => !node.validationMessage);
  }
  if (i18n) vm.runInContext(read("src/i18n.js"), context);
  if (read(`src/${page}.html`).includes('src="request.js"')) vm.runInContext(read("src/request.js"), context);
  vm.runInContext(read(`src/${page}.js`), context);
  await new Promise(resolve => setImmediate(resolve));
  return { nodes, requests, storageChanged, downloads, runtime: context.chrome.runtime,
    get activeElement() { return focused; }, get optionsOpened() { return optionsOpened; } };
}

function dashboard(overrides = {}) {
  return {
    ok: true, connected: true, settings: Settings.DEFAULT_SETTINGS, paused: false,
    lastSyncAt: new Date().toISOString(), lastSyncError: null,
    deck: { events: [], eventCount: 0, totalMinutes: 0, freeBlocks: [], alerts: [], alertCount: 0 },
    ...overrides
  };
}

test("unconfigured Calendar builds show localized setup instead of trying to sign in", async () => {
  for (const language of ["en", "ja"]) {
    const messages = JSON.parse(read(`_locales/${language}/messages.json`));
    const i18n = { getUILanguage: () => language, getMessage: key => messages[key]?.message };
    const value = dashboard({ connected: false, setupRequired: true, lastSyncError: "Stale error" });
    const popup = await pageHarness("popup", () => value, i18n);
    assert.equal(popup.nodes.get("connect-description").textContent, messages.oauth_setup_required.message);
    assert.equal(popup.nodes.get("connect").textContent, messages.oauth_setup_button.message);
    assert.equal(popup.nodes.get("connection-error").hidden, true);
    await popup.nodes.get("connect").trigger("click");
    assert.equal(popup.optionsOpened, 1);
    assert.deepEqual(popup.requests.map(request => request.type), ["kosaji.getDashboard"]);

    const options = await pageHarness("options", () => ({ ...value, state: { connected: false } }), i18n);
    assert.equal(options.nodes.get("account-status").textContent, messages.oauth_setup_required.message);
    assert.equal(options.nodes.get("oauth-setup").hidden, false);
    assert.equal(options.nodes.get("extension-id").textContent, "a".repeat(32));
    assert.equal(options.nodes.get("connect").hidden, true);
    options.storageChanged({ kosajiCalendarState: { newValue: { connected: false, disconnectPending: true } } }, "local");
    assert.equal(options.nodes.get("disconnect").hidden, false);
    assert.equal(options.nodes.get("connect").hidden, true);
    assert.equal(options.nodes.get("account-status").textContent, messages.calendar_disconnect_pending.message);
  }
});

test("Calendar setup and settings actions can retry a missing or rejected options window without hiding other errors", async () => {
  for (const setupRequired of [false, true]) {
    const { clock, pending } = popupClock(Date.now);
    const response = setupRequired ? dashboard({ setupRequired, connected: false }) : { ok: false, message: "Storage unavailable" };
    const { nodes, runtime, requests } = await pageHarness("popup", () => response, undefined, clock);
    const open = nodes.get("open-settings");
    const target = setupRequired ? nodes.get("connect") : open;
    const status = nodes.get("settings-error");
    let calls = 0, complete;
    runtime.openOptionsPage = () => {
      calls++;
      if (calls === 1) return new Promise(resolve => { complete = resolve; });
      if (calls === 2) return Promise.reject(new Error("private failure"));
      if (calls === 3) throw new Error("private failure");
    };
    const stalled = target.trigger("click");
    assert.equal(target.disabled, true);
    assert.equal(open.disabled, true);
    await open.trigger("click");
    assert.equal(calls, 1);
    assert.deepEqual([...pending.values()], [10_000]);
    pending.keys().next().value();
    await stalled;
    assert.match(status.textContent, /settings/i);
    assert.equal(target.disabled, false);
    for (const call of [2, 3]) {
      await target.trigger("click");
      assert.equal(calls, call);
      assert.equal(status.hidden, false);
      assert.doesNotMatch(status.textContent, /private/);
      assert.equal(target.disabled, false);
    }
    await target.trigger("click");
    complete();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(status.hidden, true);
    assert.equal(pending.size, 0);
    assert.equal(requests.length, 1);
    if (!setupRequired) assert.equal(nodes.get("action-error").textContent, "Storage unavailable");
  }
});

test("Join and chooser actions identify their displayed meetings without putting URLs in the DOM", async () => {
  const startMs = Date.now() + 60_000;
  const event = {
    id: "test", title: "Planning", flags: [], startMs, endMs: startMs + 60_000,
    start: new Date(startMs).toISOString(), end: new Date(startMs + 60_000).toISOString(),
    meetingUrl: "https://zoom.us/j/123456789"
  };
  const value = dashboard();
  value.deck.events = [event];
  value.deck.nextEvent = event;
  const popup = await pageHarness("popup", () => value);
  await popup.nodes.get("join-next").trigger("click");
  assert.equal(popup.requests.at(-1).expectedTitle, event.title);
  assert.equal(popup.requests.at(-1).expectedMeetingUrl, event.meetingUrl);
  const list = popup.nodes.get("upcoming-list");
  const join = list.children[0].children.at(-1);
  assert.doesNotMatch(JSON.stringify(join.dataset), /zoom\.us/);
  await list.trigger("click", { closest: () => join });
  assert.equal(popup.requests.length, 3);
  assert.equal(popup.requests.at(-1).type, "kosaji.openNow");
  assert.equal(popup.requests.at(-1).expectedEndMs, event.endMs);
  assert.equal(popup.requests.at(-1).expectedTitle, event.title);
  assert.equal(popup.requests.at(-1).expectedMeetingUrl, event.meetingUrl);
  await popup.nodes.get("skip-next").trigger("click");
  assert.equal(popup.requests.at(-1).type, "kosaji.skipOnce");
  assert.equal(popup.requests.at(-1).expectedEndMs, event.endMs);
  assert.equal(popup.requests.at(-1).expectedTitle, event.title);
  assert.equal(popup.requests.at(-1).expectedMeetingUrl, event.meetingUrl);

  const pendingChoice = { id: String(startMs), records: [{ ...event, key: "a" }, { ...event, key: "b" }] };
  const chooser = await pageHarness("chooser", () => ({ ok: true, pendingChoice }));
  const choices = chooser.nodes.get("choice-list");
  const button = choices.children[1].children.at(-1);
  assert.deepEqual(button.dataset, { choiceKey: "b" });
  await choices.trigger("click", { closest: () => button });
  assert.equal(chooser.requests.at(-1).expectedTitle, event.title);
  assert.equal(chooser.requests.at(-1).expectedMeetingUrl, event.meetingUrl);
  assert.equal(chooser.requests.at(-1).key, "b");
  assert.equal(chooser.requests.at(-1).expectedEndMs, event.endMs);
  assert.deepEqual(Array.from(chooser.requests.at(-1).expectedRecords, record => ({ ...record })),
    ["a", "b"].map(key => ({ key, title: event.title, meetingUrl: event.meetingUrl, endMs: event.endMs })));
  const skip = await pageHarness("chooser", () => ({ ok: true, pendingChoice }));
  await skip.nodes.get("skip-all").trigger("click");
  assert.equal(skip.requests.at(-1).choiceId, pendingChoice.id);
  assert.deepEqual(Array.from(skip.requests.at(-1).expectedKeys), ["a", "b"]);
  assert.deepEqual(Array.from(skip.requests.at(-1).expectedRecords, record => ({ ...record })),
    ["a", "b"].map(key => ({ key, title: event.title, meetingUrl: event.meetingUrl, endMs: event.endMs })));
});

test("untitled meetings use localized labels without substituting them in Join requests", async () => {
  const startMs = Date.now() + 60_000;
  const event = Core.normalizeEvent({
    id: "untitled", summary: "  ", location: "https://zoom.us/j/123456789",
    start: { dateTime: new Date(startMs).toISOString() },
    end: { dateTime: new Date(startMs + 60_000).toISOString() },
    attendees: [{ self: true, responseStatus: "tentative" }]
  });
  const value = dashboard();
  Object.assign(value.deck, { events: [event], nextEvent: event, alerts: [event] });
  for (const [language, label] of [["en", "Untitled event"], ["ja", "無題の予定"]]) {
    const messages = JSON.parse(read(`_locales/${language}/messages.json`));
    const i18n = { getUILanguage: () => language, getMessage: key => messages[key]?.message };
    const popup = await pageHarness("popup", () => value, i18n);
    assert.equal(popup.nodes.get("next-heading").textContent, label);
    assert.ok(popup.nodes.get("guard-list").children[0].children[0].textContent.includes(label));
    const upcoming = popup.nodes.get("upcoming-list").children[0];
    assert.equal(upcoming.children[1].children[0].title, label);
    assert.ok(upcoming.children.at(-1).ariaLabel.includes(label));
    await popup.nodes.get("join-next").trigger("click");
    assert.equal(popup.requests.at(-1).expectedTitle, "");

    const pendingChoice = { id: String(startMs), records: [
      { ...event, key: "a" }, { ...event, key: "b", title: "Untitled event" }
    ] };
    const chooser = await pageHarness("chooser", () => ({ ok: true, pendingChoice }), i18n);
    const choices = chooser.nodes.get("choice-list");
    assert.deepEqual(choices.children.map(row => row.children[0].children[0].textContent), [label, "Untitled event"]);
    const join = choices.children[0].children.at(-1);
    assert.ok(join.ariaLabel.includes(label));
    await choices.trigger("click", { closest: () => join });
    assert.equal(chooser.requests.at(-1).expectedTitle, "");
  }
});

test("a detached Upcoming button cannot join a replacement meeting after refresh", async () => {
  const startMs = Date.now() + 60_000;
  const event = {
    id: "same-id", title: "Planning", startMs, start: new Date(startMs).toISOString(), flags: [],
    meetingUrl: "https://zoom.us/j/123456789"
  };
  const { nodes, requests } = await pageHarness("popup", request => {
    const value = dashboard();
    value.deck.events = [request.type === "kosaji.refresh"
      ? { ...event, meetingUrl: "https://zoom.us/j/987654321" } : event];
    return value;
  });
  const list = nodes.get("upcoming-list");
  const old = list.children[0].children.at(-1);
  await nodes.get("refresh").trigger("click");
  await list.trigger("click", { closest: () => old });
  assert.equal(requests.length, 2);
  await list.trigger("click", { closest: () => list.children[0].children.at(-1) });
  assert.equal(requests.at(-1).expectedMeetingUrl, "https://zoom.us/j/987654321");
});

test("the popup reveals additional meetings and warnings in independent batches without another request", async () => {
  const events = Array.from({ length: 13 }, (_, index) => {
    const startMs = Date.now() + (index + 1) * 60_000;
    return { id: String(index), title: "Meeting " + index, flags: ["tentative", "overlap"], startMs,
      start: new Date(startMs).toISOString(), meetingUrl: "https://zoom.us/j/123456789" };
  });
  const value = dashboard();
  Object.assign(value.deck, { events, alerts: events });
  const { nodes, requests, storageChanged } = await pageHarness("popup", () => value);
  const meetings = nodes.get("upcoming-list"), alerts = nodes.get("guard-list");
  assert.equal(meetings.children.length, 6);
  assert.equal(alerts.children.length, 12);
  assert.equal(nodes.get("alert-count").textContent, "26");
  for (const [button, list, rows] of [["more-events", meetings, 1], ["more-alerts", alerts, 2]]) {
    assert.equal(nodes.get(button).hidden, false);
    await nodes.get(button).trigger("click");
    assert.equal(list.children.length, 12 * rows);
    assert.ok(list.children[6 * rows].focused);
    await nodes.get(button).trigger("click");
    assert.equal(list.children.length, 13 * rows);
    assert.equal(nodes.get(button).hidden, true);
  }
  assert.equal(requests.length, 1);
  const join = meetings.children[12].children.at(-1);
  await meetings.trigger("click", { closest: () => join });
  assert.equal(requests.at(-1).eventId, "12");
  assert.equal(meetings.children.length, 13);
  storageChanged({ kosajiCalendarState: { newValue: { authorizationDisabled: true } } }, "local");
  assert.equal(meetings.children.length, 0);
  assert.equal(alerts.children.length, 0);
  await nodes.get("connect").trigger("click");
  assert.equal(meetings.children.length, 6);
  assert.equal(alerts.children.length, 12);
});

test("repeated meeting actions identify the event and its time for assistive technology", async () => {
  const startMs = Date.now() + 60_000;
  const events = ["Planning", "Review"].map((title, index) => ({
    id: String(index), key: String(index), title, startMs, start: new Date(startMs).toISOString(),
    end: new Date(startMs + 60_000).toISOString(), flags: [], meetingUrl: "https://zoom.us/j/123456789"
  }));
  const value = dashboard();
  value.deck.events = events;
  const popup = await pageHarness("popup", () => value);
  const chooser = await pageHarness("chooser", () => ({ ok: true, pendingChoice: { id: "group", records: events } }));
  for (const list of [popup.nodes.get("upcoming-list"), chooser.nodes.get("choice-list")]) {
    assert.equal(list.children.length, 2);
    list.children.forEach((row, index) => {
      const button = row.children.at(-1);
      const time = row.children[0].tag === "time" ? row.children[0] : row.children[0].children[1];
      assert.ok(button.ariaLabel.startsWith(button.textContent));
      assert.ok(button.ariaLabel.includes(events[index].title));
      assert.ok(button.ariaLabel.includes(time.textContent));
      assert.doesNotMatch(button.ariaLabel, /zoom\.us/);
    });
  }
});

test("Upcoming distinguishes simultaneous meetings by end time before a join or skip", async () => {
  const startMs = Date.now() + 60_000;
  const value = dashboard();
  value.deck.events = [30, 60].map(minutes => ({
    id: String(minutes), title: "Review", flags: [], startMs, start: new Date(startMs).toISOString(),
    end: new Date(startMs + minutes * 60_000).toISOString(), autoOpenEligible: true,
    meetingUrl: "https://zoom.us/j/123456789"
  }));
  const { nodes } = await pageHarness("popup", () => value);
  const [short, long] = nodes.get("upcoming-list").children;
  assert.notEqual(short.children[0].textContent, long.children[0].textContent);
  for (const row of [short, long]) {
    const time = row.children[0].textContent;
    assert.match(time, /–/);
    for (const button of row.children.slice(-2)) assert.ok(button.ariaLabel.includes(time));
  }
});

test("same-name meetings starting together show distinct end times in the chooser and its action labels", async () => {
  const start = "2026-01-02T12:00:00Z";
  const records = [30, 60].map(minutes => ({
    key: String(minutes), title: "Review", start, endMs: Date.parse(start) + minutes * 60_000
  }));
  const { nodes } = await pageHarness("chooser", () => ({ ok: true, pendingChoice: { id: "1", records } }));
  const [short, long] = nodes.get("choice-list").children;
  assert.notEqual(short.children[0].children[1].textContent, long.children[0].children[1].textContent);
  assert.notEqual(short.children.at(-1).ariaLabel, long.children.at(-1).ariaLabel);
});

test("invalid chooser links never fall back to the first pending group", async () => {
  for (const search of ["?choice=", "?choice=123&choice=456", "?choice=constructor", "?choice=%20"]) {
    const { nodes, requests } = await pageHarness("chooser", () => ({ ok: true, pendingChoice: null }),
      undefined, { window: { location: { search } } });
    assert.equal(requests.length, 0, search);
    assert.equal(nodes.get("empty").hidden, false);
    assert.equal(nodes.get("choice-panel").hidden, true);
  }
  const { nodes, requests } = await pageHarness("chooser", () => ({
    ok: true, pendingChoice: {
      id: "456", records: [{ key: "a", title: "Other group", start: "2026-01-02T12:00:00Z" }]
    }
  }), undefined, { window: { location: { search: "?choice=123" } } });
  assert.equal(requests[0].choiceId, "123");
  assert.equal(nodes.get("choice-panel").hidden, true);
  assert.equal(nodes.get("choice-list").children.length, 0);
  await nodes.get("retry-load").trigger("click");
  assert.equal(requests[1].choiceId, "123");
});

test("chooser load failures leave a retry instead of an empty group or raw browser error", async () => {
  let attempts = 0;
  const { nodes } = await pageHarness("chooser", () => {
    attempts += 1;
    if (attempts === 1) throw new Error("private extension details");
    if (attempts === 2) return { ok: true };
    if (attempts === 3) return { ok: true, pendingChoice: { id: "group", records: [{ start: "invalid" }] } };
    return { ok: true, pendingChoice: null };
  });
  const retry = nodes.get("retry-load");
  for (let failure = 1; failure <= 3; failure += 1) {
    assert.equal(nodes.get("loading").hidden, true);
    assert.equal(nodes.get("empty").hidden, true);
    assert.equal(nodes.get("choice-panel").hidden, true);
    assert.equal(nodes.get("error").textContent, "Request failed.");
    assert.equal(retry.hidden, false);
    assert.equal(retry.disabled, false);
    await retry.trigger("click");
  }
  assert.equal(nodes.get("empty").hidden, false);
  assert.equal(nodes.get("error").hidden, true);
  assert.equal(retry.hidden, true);
});

test("stalled chooser reads and actions retire stale buttons and retry only the displayed group", async () => {
  for (const action of ["kosaji.getPendingChoice", "kosaji.openChoice", "kosaji.skipPendingChoice"]) {
    const now = Date.now();
    const { clock, pending } = popupClock(() => now);
    let finish;
    const pendingChoice = { id: "123", records: [{ key: "a", title: "Fixture", start: new Date(now).toISOString() }] };
    const { nodes, requests } = await pageHarness("chooser", request => {
      if (request.type === action && !finish) return new Promise(resolve => { finish = resolve; });
      return { ok: true, pendingChoice };
    }, undefined, { ...clock, window: { location: { search: "?choice=123" }, close() { assert.fail("unexpected close"); } } });
    const list = nodes.get("choice-list");
    const oldButton = list.children[0]?.children.at(-1);
    const click = action === "kosaji.skipPendingChoice" ? nodes.get("skip-all").trigger("click")
      : action === "kosaji.openChoice" ? list.trigger("click", { closest: () => oldButton }) : undefined;
    assert.equal(pending.size, 1);
    const [timer, delay] = pending.entries().next().value;
    assert.equal(delay, action === "kosaji.openChoice" ? 60_000 : 30_000);
    if (action === "kosaji.openChoice") assert.equal(requests.at(-1).launchDeadlineMs, now + delay);
    timer();
    await click;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(list.children.length, 0);
    assert.equal(nodes.get("retry-load").disabled, false);
    assert.equal(nodes.get("retry-load").hidden, false);
    assert.match(nodes.get("error").textContent, action === "kosaji.openChoice" ? /tabs/ : /respond|skip/i);
    await nodes.get("retry-load").trigger("click");
    finish({ ok: true, pendingChoice: null });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(list.children.length, 1);
    if (oldButton) await list.trigger("click", { closest: () => oldButton });
    assert.equal(requests.at(-1).type, "kosaji.getPendingChoice");
    assert.equal(requests.at(-1).choiceId, "123");
    assert.equal(requests.length, oldButton ? 3 : 2);
    assert.equal(pending.size, 0);
  }
});

test("a chooser never enables a duplicate, unscoped or inconsistent set of meeting actions", async () => {
  const startMs = Date.now() + 60_000;
  const record = { key: "a", title: "Review", startMs, start: new Date(startMs).toISOString(), endMs: startMs + 60_000 };
  const group = { id: String(startMs), startMs, records: [record] };
  const invalid = [
    { ...group, id: undefined }, { ...group, id: "other" }, { ...group, records: [record, { ...record, title: "Other" }] },
    { ...group, records: [{ ...record, endMs: Number.MAX_SAFE_INTEGER }] },
    ...[{ key: ["a"] }, { start: [record.start] }, { startMs: startMs + 1 }, { endMs: startMs }, { endMs: "bad" },
      { title: ["Other"] }, { meetingUrl: 123 }].map(patch => ({ ...group, records: [{ ...record, ...patch }] })),
    { ...group, startMs: startMs + 1 }
  ];
  let index = 0;
  const { nodes, requests, storageChanged } = await pageHarness("chooser", () => ({ ok: true, pendingChoice: invalid[index++] || group }));
  for (let attempt = 0; attempt < invalid.length; attempt++) {
    assert.equal(nodes.get("choice-list").children.length, 0, String(attempt));
    assert.equal(nodes.get("retry-load").hidden, false);
    await nodes.get("skip-all").trigger("click");
    await nodes.get("retry-load").trigger("click");
  }
  assert.equal(nodes.get("choice-list").children.length, 1);
  const duplicate = { ...group, records: [record, record] };
  storageChanged({ kosajiCalendarState: { newValue: {
    connected: true, pendingChoices: { [group.id]: duplicate }
  } } }, "local");
  assert.equal(nodes.get("choice-list").children.length, 0);
  assert.equal(nodes.get("retry-load").textContent, "Review meetings");
  assert.ok(requests.every(request => request.type === "kosaji.getPendingChoice"));
});

test("a failed chooser reload clears previous actions and retries only the same group", async () => {
  let reads = 0;
  const { nodes, requests } = await pageHarness("chooser", request => {
    if (request.type === "kosaji.skipPendingChoice") return { ok: false, code: "CHOICE_CHANGED" };
    if (++reads === 2) return { ok: false, message: "Unavailable" };
    const records = [{ key: "a", title: String(reads), start: "2026-01-02T12:00:00Z" }];
    return { ok: true, pendingChoice: { id: "group", records } };
  });
  const list = nodes.get("choice-list");
  const oldButton = list.children[0].children.at(-1);
  await nodes.get("skip-all").trigger("click");
  assert.equal(list.children.length, 0);
  assert.equal(nodes.get("error").textContent, "Unavailable");
  await nodes.get("skip-all").trigger("click");
  await nodes.get("retry-load").trigger("click");
  assert.equal(list.children.length, 1);
  await list.trigger("click", { closest: () => oldButton });
  assert.equal(requests.length, 4);
  assert.equal(requests.at(-1).choiceId, "group");
  assert.equal(requests.at(-1).type, "kosaji.getPendingChoice");
});

test("chooser keyboard retries keep the same meeting or focus a safe review target", async () => {
  const records = ["a", "b"].map(key => ({ key, title: key, start: "2026-01-02T12:00:00Z" }));
  const pendingChoice = { id: "group", records };
  let finish;
  const page = await pageHarness("chooser", request => request.type === "kosaji.getPendingChoice"
    ? { ok: true, pendingChoice }
    : new Promise(resolve => { finish = resolve; }));
  const list = page.nodes.get("choice-list");
  const button = list.children[1].children.at(-1);
  const retry = page.nodes.get("retry-load");
  assert.equal(page.activeElement, undefined);
  for (const outcome of ["failed", "moved", "changed"]) {
    button.focus();
    await list.trigger("click", { closest: () => button });
    button.blur();
    if (outcome === "moved") list.focus();
    finish({ ok: false, code: outcome === "changed" ? "CHOICE_CHANGED" : "ERROR", message: "Failed" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page.activeElement, { failed: button, moved: list, changed: retry }[outcome], outcome);
  }
  await retry.trigger("click");
  assert.equal(page.activeElement, list);
  assert.equal(page.requests.at(-1).type, "kosaji.getPendingChoice");
  list.children[0].children.at(-1).focus();
  page.storageChanged({ kosajiCalendarState: { newValue: { connected: false } } }, "local");
  assert.equal(page.activeElement, retry);
});

test("a group change during Join offers review without repeating the open action", async () => {
  const records = [{ key: "a", title: "Meeting", start: "2026-01-02T12:00:00Z" }];
  const { nodes, requests } = await pageHarness("chooser", request => {
    if (request.type === "kosaji.openChoice") return { ok: false, code: "CHOICE_CHANGED", message: "Review" };
    return { ok: true, pendingChoice: { id: "group", records } };
  });
  const list = nodes.get("choice-list");
  await list.trigger("click", { closest: () => list.children[0].children.at(-1) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(list.children.length, 0);
  assert.equal(nodes.get("retry-load").textContent, "Review meetings");
  await nodes.get("retry-load").trigger("click");
  assert.deepEqual(requests.slice(2).map(request => request.type), ["kosaji.getPendingChoice"]);
  assert.equal(list.children.length, 1);
});

test("a changed meeting offers a calendar refresh without repeating the open action", async () => {
  const records = [{ key: "a", title: "Meeting", start: "2026-01-02T12:00:00Z" }];
  const { nodes, requests } = await pageHarness("chooser", request => {
    if (request.type === "kosaji.openChoice") return { ok: false, code: "MEETING_CHANGED", message: "Refresh" };
    return { ok: true, pendingChoice: { id: "group", records } };
  });
  const list = nodes.get("choice-list");
  await list.trigger("click", { closest: () => list.children[0].children.at(-1) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(list.children.length, 0);
  assert.equal(requests.length, 2);
  const retry = nodes.get("retry-load");
  assert.equal(retry.textContent, "Refresh");
  assert.equal(retry.hidden, false);
  await retry.trigger("click");
  assert.deepEqual(requests.slice(2).map(request => request.type), ["kosaji.refresh", "kosaji.getPendingChoice"]);
  assert.equal(requests.at(-1).choiceId, "group");
  assert.equal(list.children.length, 1);
  assert.equal(retry.hidden, true);
});

test("a changed meeting list is reloaded for review without retrying Skip all", async () => {
  let skips = 0;
  const { nodes, requests } = await pageHarness("chooser", request => {
    if (request.type === "kosaji.skipPendingChoice") {
      return ++skips === 1 ? { ok: false, code: "CHOICE_CHANGED", message: "Review the list" } : { ok: true };
    }
    const records = (skips ? ["b", "c"] : ["a", "b"]).map(key => ({
      key, title: key, start: "2026-01-02T12:00:00Z"
    }));
    return { ok: true, pendingChoice: { id: "group", records } };
  });
  const skip = nodes.get("skip-all");
  skip.focus();
  await skip.trigger("click");
  assert.equal(requests.at(-1).type, "kosaji.getPendingChoice");
  assert.equal(requests.at(-1).choiceId, "group");
  assert.equal(skips, 1);
  assert.equal(nodes.get("choice-list").focused, true);
  assert.equal(nodes.get("error").textContent, "Review the list");
  const displayed = nodes.get("choice-list").children.map(row => row.children.at(-1).dataset.choiceKey);
  assert.deepEqual(displayed, ["b", "c"]);
  assert.equal(skip.disabled, false);
  await skip.trigger("click");
  assert.deepEqual(Array.from(requests.at(-1).expectedKeys), ["b", "c"]);
  assert.equal(nodes.get("error").hidden, true);
  assert.equal(nodes.get("choice-panel").hidden, true);
  assert.equal(nodes.get("empty").hidden, false);
});

test("an open chooser forgets its titles and actions at expiry even if the timer was suspended", async () => {
  for (const trigger of ["timer", "join", "skip", "already expired"]) {
    let now = Date.now();
    const { clock, pending } = popupClock(() => now);
    const pendingChoice = {
      id: "group", expiresAtMs: now + (trigger === "already expired" ? 0 : 5_000),
      records: [{ key: "a", title: "Private title", start: new Date(now).toISOString() }]
    };
    const { nodes, requests } = await pageHarness("chooser", () => ({ ok: true, pendingChoice }), undefined, clock);
    const list = nodes.get("choice-list");
    const button = list.children[0]?.children.at(-1);
    if (trigger !== "already expired") {
      assert.equal(list.children.length, 1);
      assert.deepEqual([...pending.values()], [5_000]);
      now += 5_000;
      if (trigger === "timer") [...pending.keys()][0]();
      if (trigger === "join") await list.trigger("click", { closest: () => button });
      if (trigger === "skip") await nodes.get("skip-all").trigger("click");
    }
    assert.equal(list.children.length, 0, trigger);
    assert.equal(nodes.get("empty").hidden, false);
    assert.equal(nodes.get("choice-panel").hidden, true);
    assert.equal(pending.size, 0);
    await list.trigger("click", { closest: () => button });
    await nodes.get("skip-all").trigger("click");
    assert.equal(requests.length, 1);
  }
});

test("the Calendar pages agree when saved account flags conflict", async () => {
  const pendingChoice = { id: "group", records: [{ key: "a", title: "Private", start: "2026-01-02T12:00:00Z" }] };
  for (const patch of [{ connected: "false" }, { authorizationDisabled: true }, { disconnectPending: true }]) {
    const popup = await pageHarness("popup", () => dashboard());
    const options = await pageHarness("options", () => ({ ...dashboard(), state: { connected: true } }));
    const chooser = await pageHarness("chooser", () => ({ ok: true, pendingChoice }));
    const newValue = { connected: true, pendingChoices: { group: pendingChoice }, ...patch };
    for (const page of [popup, options, chooser]) {
      page.storageChanged({ kosajiCalendarState: { newValue } }, "local");
    }
    assert.equal(popup.nodes.get("dashboard").hidden, true);
    assert.equal(popup.requests.length, 1);
    assert.equal(options.nodes.get("connect").hidden, false);
    assert.equal(options.nodes.get("disconnect").hidden, !patch.disconnectPending);
    assert.equal(chooser.nodes.get("choice-list").children.length, 0);
  }
});

test("open chooser tabs discard private titles when access is lost or the group ends elsewhere", async () => {
  const pendingChoice = { id: "group", records: [{ key: "a", title: "Private title", start: "2026-01-02T12:00:00Z" }] };
  for (const newValue of [undefined, { connected: false }, { connected: true, authorizationDisabled: true },
    { connected: true, pendingChoices: {} }]) {
    const { nodes, requests, storageChanged } = await pageHarness("chooser", () => ({ ok: true, pendingChoice }));
    const list = nodes.get("choice-list");
    const button = list.children[0].children.at(-1);
    const change = { kosajiCalendarState: { newValue } };
    storageChanged(change, "sync");
    storageChanged({ otherKey: { newValue: false } }, "local");
    storageChanged({ kosajiCalendarState: { newValue: { connected: true, pendingChoices: { group: pendingChoice } } } }, "local");
    assert.equal(list.children.length, 1);
    storageChanged(change, "local");
    assert.equal(list.children.length, 0);
    assert.equal(nodes.get("choice-panel").hidden, true);
    await list.trigger("click", { closest: () => button });
    await nodes.get("skip-all").trigger("click");
    assert.equal(requests.length, 1);
  }
});

test("a chooser retires changed records until the user reviews the same group", async () => {
  for (const change of ["title", "meetingUrl", "endMs", "membership"]) {
    let choice = { id: "group", records: ["a", "b"].map(key => ({
      key, title: key, start: "2026-01-02T12:00:00Z", meetingUrl: "https://zoom.us/j/123456789"
    })) };
    const { nodes, requests, storageChanged } = await pageHarness("chooser", () => ({ ok: true, pendingChoice: choice }));
    const list = nodes.get("choice-list");
    const original = list.children[0].children.at(-1);
    const update = () => storageChanged({ kosajiCalendarState: {
      newValue: { connected: true, pendingChoices: { group: choice } }
    } }, "local");
    choice = structuredClone(choice);
    choice.records.reverse();
    update();
    assert.equal(list.children[0].children.at(-1), original);
    if (change === "membership") choice.records.pop();
    else choice.records[0][change] = change === "endMs" ? Date.parse(choice.records[0].start) + 60_000 : "changed";
    update();
    assert.equal(list.children.length, 0, change);
    assert.equal(nodes.get("retry-load").textContent, "Review meetings");
    assert.equal(nodes.get("retry-load").hidden, false);
    await list.trigger("click", { closest: () => original });
    await nodes.get("skip-all").trigger("click");
    assert.equal(requests.length, 1);
    await nodes.get("retry-load").trigger("click");
    assert.deepEqual(requests.map(item => item.type), ["kosaji.getPendingChoice", "kosaji.getPendingChoice"]);
    assert.equal(requests.at(-1).choiceId, "group");
    assert.equal(list.children.length, choice.records.length);
    assert.equal(nodes.get("error").hidden, true);
    await list.trigger("click", { closest: () => original });
    assert.equal(requests.length, 2);
  }
});

test("a second chooser keeps its choices if another tab fails to finish a launch", async () => {
  const records = ["a", "b"].map(key => ({ key, title: key, start: "2026-01-02T12:00:00Z" }));
  const pendingChoice = { id: "group", records };
  const page = await pageHarness("chooser", () => ({ ok: true, pendingChoice }));
  const { nodes, storageChanged, requests } = page;
  const update = (pendingChoices, launchClaims) => storageChanged({
    kosajiCalendarState: { newValue: { connected: true, pendingChoices, launchClaims } }
  }, "local");
  const list = nodes.get("choice-list");
  const original = list.children[0].children.at(-1);
  original.focus();
  update({}, { a: 123 });
  assert.equal(nodes.get("choice-panel").hidden, true);
  assert.match(nodes.get("error").textContent, /another tab/i);
  assert.equal(page.activeElement, nodes.get("retry-load"));
  await list.trigger("click", { closest: () => original });
  await nodes.get("skip-all").trigger("click");
  assert.equal(requests.length, 1);
  update({ group: pendingChoice }, {});
  assert.equal(list.children.length, 2);
  assert.equal(nodes.get("choice-panel").hidden, false);
  assert.equal(nodes.get("retry-load").hidden, true);
  assert.equal(nodes.get("error").hidden, true);
  assert.equal(page.activeElement, list);
  await list.trigger("click", { closest: () => original });
  assert.equal(requests.length, 1);
  update({}, { b: 456 });
  update({}, { unrelated: 789 });
  assert.equal(list.children.length, 0);
  assert.equal(nodes.get("retry-load").hidden, true);
  assert.equal(page.activeElement, nodes.get("empty"));
});

test("a rollback cannot replace a chooser's suspended list with different meeting details", async () => {
  const original = { key: "a", title: "Original", start: "2026-01-02T12:00:00Z" };
  const group = { id: "group", records: [original] };
  const page = await pageHarness("chooser", () => ({ ok: true, pendingChoice: group }));
  const update = state => page.storageChanged({ kosajiCalendarState: { newValue: { connected: true, ...state } } }, "local");
  update({ launchClaims: { a: 42 } });
  assert.equal(page.nodes.get("choice-list").children.length, 0);
  update({ pendingChoices: { group: { ...group, records: [{ ...original, title: "Changed" }] } } });
  assert.equal(page.nodes.get("choice-list").children.length, 0);
  assert.equal(page.nodes.get("retry-load").textContent, "Review meetings");
  await page.nodes.get("skip-all").trigger("click");
  assert.equal(page.requests.length, 1);
});

test("chooser changes during an initial read or a failed action supersede the older response", async () => {
  for (const stage of ["load", "join", "skip"]) {
    const pendingChoice = { id: "group", records: [{ key: "a", title: "Private title", start: "2026-01-02T12:00:00Z" }] };
    const pending = Promise.withResolvers();
    const { nodes, storageChanged } = await pageHarness("chooser", request =>
      stage !== "load" && request.type === "kosaji.getPendingChoice" ? { ok: true, pendingChoice } : pending.promise);
    const list = nodes.get("choice-list");
    if (stage === "join") await list.trigger("click", { closest: () => list.children[0].children.at(-1) });
    const skipping = stage === "skip" && nodes.get("skip-all").trigger("click");
    storageChanged({ kosajiCalendarState: { newValue: { connected: true, pendingChoices: {} } } }, "local");
    pending.resolve(stage === "load" ? { ok: true, pendingChoice } : { ok: false, message: "Failed" });
    await skipping;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(list.children.length, 0, stage);
    assert.equal(nodes.get("empty").hidden, false);
    assert.equal(nodes.get("error").hidden, true);
  }
});

test("a chooser clears private details even when Chrome leaves the tab open after Join", async () => {
  const pendingChoice = { id: "group", records: [{ key: "a", title: "Private title", start: "2026-01-02T12:00:00Z" }] };
  const { nodes, requests } = await pageHarness("chooser", () => ({ ok: true, pendingChoice }));
  const list = nodes.get("choice-list");
  const button = list.children[0].children.at(-1);
  await list.trigger("click", { closest: () => button });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(list.children.length, 0);
  assert.equal(nodes.get("empty").hidden, false);
  await list.trigger("click", { closest: () => button });
  assert.equal(requests.length, 2);
});

test("a chooser read that finishes after disconnect cannot restore private titles", async () => {
  let finish;
  const pendingChoice = { id: "group", records: [{ key: "a", title: "Private title", start: "2026-01-02T12:00:00Z" }] };
  const { nodes, storageChanged } = await pageHarness("chooser", () => new Promise(resolve => { finish = resolve; }));
  storageChanged({ kosajiCalendarState: { newValue: { connected: false, lastSyncAt: "2026-01-02" } } }, "local");
  finish({ ok: true, pendingChoice });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get("choice-list").children.length, 0);
  assert.match(nodes.get("error").textContent, /Reconnect/);
  assert.equal(nodes.get("retry-load").hidden, false);
});

test("an expired choice or authorization leaves no stale meeting buttons", async () => {
  const pendingChoice = { id: "group", records: [{ key: "a", title: "Meeting", start: "2026-01-02T12:00:00Z" }] };
  for (const code of ["CHOICE_NOT_FOUND", "AUTH_REQUIRED"]) {
    const { nodes } = await pageHarness("chooser", request => request.type === "kosaji.getPendingChoice"
      ? { ok: true, pendingChoice }
      : { ok: false, code, message: "Expired" });
    const list = nodes.get("choice-list");
    await list.trigger("click", { closest: () => list.children[0].children.at(-1) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(list.children.length, 0);
    assert.equal(nodes.get("choice-panel").hidden, true);
    assert.equal(nodes.get("empty").hidden, false);
    assert.equal(nodes.get("error").textContent, "Expired");
  }
});

test("the popup honors Today Deck and Meeting Guard separately on every refresh", async () => {
  const startMs = Date.now() + 60_000;
  const meeting = {
    id: "review", title: "Review", flags: ["overlap"], startMs,
    start: new Date(startMs).toISOString(), end: new Date(startMs + 60_000).toISOString(),
    provider: "zoom", meetingUrl: "https://zoom.us/j/123456789", autoOpenEligible: true
  };
  const missing = { ...meeting, id: "sync", title: "Sync", provider: null, meetingUrl: null, flags: ["missing_link"] };
  const value = dashboard({ settings: { ...Settings.DEFAULT_SETTINGS, meetingGuardEnabled: false } });
  value.deck = { ...value.deck, events: [meeting, missing], nextEvent: meeting, alerts: [meeting, missing] };
  const { nodes } = await pageHarness("popup", () => value);
  const detail = () => nodes.get("upcoming-list").children[1].children[1].children[1].textContent;
  assert.equal(nodes.get("guard-section").hidden, true);
  assert.deepEqual(nodes.get("next-flags").children.map(chip => chip.textContent), ["Zoom meeting"]);
  assert.equal(detail(), "Calendar event");
  assert.equal(nodes.get("next-actions").hidden, false);

  value.settings.meetingGuardEnabled = true;
  value.settings.todayDeckEnabled = false;
  await nodes.get("refresh").trigger("click");
  for (const id of ["today-deck", "next-section", "upcoming-section"]) assert.equal(nodes.get(id).hidden, true);
  assert.equal(nodes.get("upcoming-list").children.length, 0);
  assert.equal(nodes.get("next-actions").hidden, true);
  assert.equal(nodes.get("guard-section").hidden, false);
  assert.equal(nodes.get("guard-list").children.length, 2);

  value.settings.todayDeckEnabled = true;
  value.settings.meetingLaunchEnabled = false;
  value.paused = true;
  await nodes.get("refresh").trigger("click");
  assert.equal(nodes.get("sync-status").textContent, "Calendar ready");
  assert.equal(nodes.get("next-section").hidden, false);
  assert.equal(nodes.get("next-actions").hidden, false);
  assert.equal(nodes.get("skip-next").hidden, true);
  assert.equal(nodes.get("pause").hidden, true);
  assert.equal(detail(), "Meeting link missing");
  assert.equal(nodes.get("next-flags").children.length, 2);
});

test("Skip once confirms automatic opening is off, with manual Join still available", async () => {
  const startMs = Date.now() + 600_000;
  const event = {
    id: "planning", title: "Planning", flags: [], startMs, autoOpenEligible: true,
    start: new Date(startMs).toISOString(), end: new Date(startMs + 600_000).toISOString(),
    provider: "zoom", meetingUrl: "https://zoom.us/j/123456789"
  };
  for (const [language, label] of [["en", "Won’t open automatically"], ["ja", "自動で開きません"]]) {
    const messages = JSON.parse(read(`_locales/${language}/messages.json`));
    let skipped = false;
    const { nodes, requests } = await pageHarness("popup", request => {
      if (request.type === "kosaji.skipOnce") skipped = true;
      const nextEvent = { ...event, autoOpenSuppressed: skipped };
      const value = dashboard({ settings: { ...Settings.DEFAULT_SETTINGS, meetingGuardEnabled: false } });
      Object.assign(value.deck, { nextEvent, events: [nextEvent] });
      return value;
    }, { getUILanguage: () => language, getMessage: key => messages[key]?.message });
    assert.equal(nodes.get("skip-next").hidden, false);
    await nodes.get("skip-next").trigger("click");
    assert.equal(nodes.get("skip-next").hidden, true);
    assert.equal(nodes.get("next-flags").children.at(-1).textContent, label);
    assert.equal(nodes.get("upcoming-list").children[0].children[1].children[1].textContent, label);
    assert.equal(nodes.get("next-actions").hidden, false);
    await nodes.get("join-next").trigger("click");
    assert.equal(requests.at(-1).type, "kosaji.openNow");
    assert.equal(requests.at(-1).eventId, event.id);
  }
});

test("Skip once in Upcoming targets the selected occurrence and leaves Join available", async () => {
  const startMs = Date.now() + 600_000;
  const events = Array.from({ length: 7 }, (_, index) => ({
    id: String(index), title: "Review " + index, flags: [], provider: "zoom",
    startMs, start: new Date(startMs).toISOString(),
    endMs: startMs + (index + 1) * 60_000, end: new Date(startMs + (index + 1) * 60_000).toISOString(),
    meetingUrl: "https://zoom.us/j/123456789?pwd=private", autoOpenEligible: index !== 1
  }));
  const messages = JSON.parse(read("_locales/ja/messages.json"));
  let enabled = true;
  const { nodes, requests } = await pageHarness("popup", request => {
    if (request.type === "kosaji.skipOnce") events[6] = { ...events[6], autoOpenSuppressed: true };
    const value = dashboard({ settings: { ...Settings.DEFAULT_SETTINGS, meetingLaunchEnabled: enabled } });
    Object.assign(value.deck, { events, nextEvent: events[0] });
    return value;
  }, { getUILanguage: () => "ja", getMessage: key => messages[key]?.message });
  const list = nodes.get("upcoming-list");
  const buttons = index => list.children[index].children.filter(item => item.tag === "button");
  assert.equal(buttons(1).length, 1);
  await nodes.get("more-events").trigger("click");
  assert.equal(buttons(6).length, 2);
  const [skip, join] = buttons(6);
  assert.equal(skip.textContent, messages.skip_once_button.message);
  assert.equal(join.textContent, messages.join_button.message);
  assert.ok(skip.ariaLabel.includes(events[6].title));
  assert.doesNotMatch(JSON.stringify(skip), /private|zoom\.us/);
  skip.focus();
  await list.trigger("click", { closest: () => skip });
  assert.deepEqual({ ...requests.at(-1) }, {
    type: "kosaji.skipOnce", eventId: "6", startMs, expectedTitle: events[6].title,
    expectedEndMs: events[6].endMs, expectedMeetingUrl: events[6].meetingUrl
  });
  assert.equal(nodes.get("skip-next").hidden, false);
  assert.equal(buttons(6).length, 1);
  assert.ok(list.children[6].focused);
  assert.equal(list.children[6].children[1].children[1].textContent, messages.auto_open_suppressed.message);
  await list.trigger("click", { closest: () => skip });
  assert.equal(requests.length, 2);
  await list.trigger("click", { closest: () => buttons(6)[0] });
  assert.equal(requests.at(-1).type, "kosaji.openNow");
  assert.equal(requests.at(-1).eventId, "6");
  enabled = false;
  await nodes.get("refresh").trigger("click");
  assert.equal(buttons(3).length, 1);
});

test("an Upcoming skip follows the meeting after a cached read without stealing focus", async () => {
  const startMs = Date.now() + 600_000;
  const event = {
    id: "review", title: "Review", flags: [], startMs, autoOpenEligible: true,
    start: new Date(startMs).toISOString(), end: new Date(startMs + 600_000).toISOString(),
    provider: "zoom", meetingUrl: "https://zoom.us/j/123456789"
  };
  for (const moved of [true, false]) {
    let finish;
    let skipped = false;
    const { nodes, requests, storageChanged } = await pageHarness("popup", request => {
      if (request.type === "kosaji.skipOnce") return new Promise(resolve => { finish = resolve; });
      const value = dashboard();
      value.deck.events = skipped ? [{ ...event, id: "new" }, { ...event, autoOpenSuppressed: true }] : [event];
      return value;
    });
    const list = nodes.get("upcoming-list");
    const skip = list.children[0].children[2];
    skip.focus();
    await list.trigger("click", { closest: () => skip });
    if (moved) nodes.get("open-settings").focus();
    skipped = true;
    storageChanged({ kosajiCalendarState: { newValue: { connected: true } } }, "local");
    finish(dashboard());
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.at(-1).cachedOnly, true);
    assert.equal(Boolean(list.children[0].focused), false);
    assert.equal(Boolean(list.children[1].focused), !moved);
  }
});

test("a failed Skip cleanup reflects the saved result without repeating the action", async () => {
  for (const saved of [false, true]) {
    const startMs = Date.now() + 60_000;
    const event = {
      id: "review", title: "Review", flags: [], startMs, autoOpenEligible: true,
      start: new Date(startMs).toISOString(), end: new Date(startMs + 60_000).toISOString(),
      meetingUrl: "https://zoom.us/j/123456789"
    };
    const { nodes, requests } = await pageHarness("popup", request => {
      if (request.type === "kosaji.skipOnce") return { ok: false, message: "Cleanup failed" };
      const value = dashboard();
      value.deck.nextEvent = { ...event, autoOpenSuppressed: request.cachedOnly && saved };
      return value;
    });
    await nodes.get("skip-next").trigger("click");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nodes.get("skip-next").hidden, saved);
    assert.equal(nodes.get("action-error").textContent, "Cleanup failed");
    assert.deepEqual(requests.map(request => request.type), ["kosaji.getDashboard", "kosaji.skipOnce", "kosaji.getDashboard"]);
    assert.equal(requests.at(-1).cachedOnly, true);
  }
});

test("the Calendar popup rechecks persisted pause and resume after a failed schedule update", async () => {
  let paused = false;
  const { nodes, requests } = await pageHarness("popup", request => {
    if (request.type === "kosaji.getDashboard") return dashboard({ paused });
    paused = request.type === "kosaji.pauseToday";
    return { ok: false, code: "CALENDAR_ACCESS_DENIED", message: "Cannot refresh" };
  });
  for (const [type, label] of [["kosaji.pauseToday", "Resume"], ["kosaji.resume", "Pause today"]]) {
    await nodes.get("pause").trigger("click");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nodes.get("pause").textContent, label);
    assert.equal(nodes.get("action-error").textContent, "Cannot refresh");
    assert.deepEqual(requests.slice(-2).map(r => r.type), [type, "kosaji.getDashboard"]);
    assert.equal(requests.at(-1).cachedOnly, true);
  }
});

test("a failed Calendar pause readback offers Retry and cannot undo a concurrent disconnect", async () => {
  for (const disconnect of [false, true]) {
    let reads = 0;
    let finish;
    const { nodes, storageChanged } = await pageHarness("popup", request => {
      if (request.type === "kosaji.pauseToday") return { ok: false, message: "Pause failed" };
      if (++reads === 2) return new Promise(resolve => { finish = resolve; });
      return dashboard();
    });
    await nodes.get("pause").trigger("click");
    await new Promise(resolve => setImmediate(resolve));
    if (disconnect) storageChanged({ kosajiCalendarState: { newValue: { authorizationDisabled: true } } }, "local");
    finish(disconnect ? dashboard() : { ok: false, message: "Storage unavailable" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nodes.get("dashboard").hidden, true);
    assert.equal(nodes.get("retry-load").hidden, disconnect);
    assert.equal(nodes.get("disconnected").hidden, !disconnect);
    if (!disconnect) {
      assert.equal(nodes.get("action-error").textContent, "Storage unavailable");
      await nodes.get("retry-load").trigger("click");
      assert.equal(nodes.get("dashboard").hidden, false);
    }
  }
});

test("the Calendar popup coalesces synced setting changes during refresh and honors disconnect", async () => {
  let latest = dashboard();
  let finish;
  const { nodes, requests, storageChanged } = await pageHarness("popup", request =>
    request.type === "kosaji.refresh" ? new Promise(resolve => { finish = resolve; }) : latest);
  const sync = patch => {
    latest = dashboard({ settings: { ...latest.settings, ...patch } });
    storageChanged({ [Settings.STORAGE_KEY]: { newValue: latest.settings } }, "sync");
  };
  sync({ todayDeckEnabled: false });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get("today-deck").hidden, true);
  const refresh = nodes.get("refresh").trigger("click");
  sync({ todayDeckEnabled: true });
  sync({ meetingLaunchEnabled: false });
  finish(dashboard());
  await refresh;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get("today-deck").hidden, false);
  assert.equal(nodes.get("pause").hidden, true);
  assert.equal(requests.length, 4);
  const pending = nodes.get("refresh").trigger("click");
  sync({ meetingGuardEnabled: false });
  storageChanged({ kosajiCalendarState: { newValue: { authorizationDisabled: true } } }, "local");
  finish(latest);
  await pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get("dashboard").hidden, true);
  assert.equal(requests.length, 5);
});

test("an open popup follows background sync, skips and reconnects through cached reads", async () => {
  let current = dashboard({ connected: false });
  const { nodes, requests, storageChanged } = await pageHarness("popup", () => current);
  const changed = async state => {
    storageChanged({ kosajiCalendarState: { newValue: state } }, "local");
    await new Promise(resolve => setImmediate(resolve));
  };
  const startMs = Date.now() + 600_000;
  const event = { id: "meeting", title: "Review", startMs, autoOpenEligible: true, flags: [],
    start: new Date(startMs).toISOString(), end: new Date(startMs + 600_000).toISOString(),
    meetingUrl: "https://zoom.us/j/123456789" };
  current = dashboard();
  current.deck.nextEvent = event;
  await changed({ connected: true, lastSyncAt: current.lastSyncAt });
  assert.equal(nodes.get("dashboard").hidden, false);
  assert.equal(nodes.get("next-heading").textContent, "Review");
  assert.equal(nodes.get("skip-next").hidden, false);
  current.deck.nextEvent = { ...event, autoOpenSuppressed: true };
  await changed({ connected: true, skippedKeys: [Core.meetingKey(event)] });
  assert.equal(nodes.get("skip-next").hidden, true);
  current = dashboard({ lastSyncError: "Offline" });
  await changed({ connected: true, lastSyncError: "Offline" });
  assert.equal(nodes.get("action-error").textContent, "Offline");
  assert.equal(nodes.get("next-actions").hidden, true);
  assert.equal(requests.length, 4);
  assert.ok(requests.slice(1).every(request => request.type === "kosaji.getDashboard" && request.cachedOnly));
});

test("local writes coalesce during a popup request and disconnect takes priority until reconnect", async () => {
  for (const reconnect of [true, false]) {
    let finish;
    const { nodes, requests, storageChanged } = await pageHarness("popup", request => request.cachedOnly
      ? dashboard({ paused: true }) : new Promise(resolve => { finish = resolve; }));
    const changed = state => storageChanged({ kosajiCalendarState: { newValue: state } }, "local");
    changed({ connected: true });
    changed({ connected: true });
    changed({ authorizationDisabled: true });
    if (reconnect) {
      changed({ connected: true });
      changed({ connected: true });
    }
    finish(dashboard());
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, reconnect ? 2 : 1);
    assert.equal(nodes.get("dashboard").hidden, !reconnect);
    if (reconnect) assert.equal(nodes.get("pause").textContent, "Resume");
  }
});

test("popup shows cached sync failure instead of ready or disconnected", async () => {
  const { nodes } = await pageHarness("popup", () => dashboard({ lastSyncError: "Could not refresh Google Calendar." }));
  assert.equal(nodes.get("dashboard").hidden, false);
  assert.equal(nodes.get("disconnected").hidden, true);
  assert.equal(nodes.get("sync-status").textContent, "Using saved Calendar data");
  assert.equal(nodes.get("action-error").hidden, false);
  assert.match(nodes.get("action-error").textContent, /Could not refresh/u);
});

test("a failed manual refresh also marks the displayed cache as stale", async () => {
  const { nodes } = await pageHarness("popup", request => request.type === "kosaji.getDashboard"
    ? dashboard()
    : { ok: false, code: "CALENDAR_REQUEST_FAILED", message: "Refresh failed" });
  await nodes.get("refresh").trigger("click");
  assert.equal(nodes.get("dashboard").hidden, false);
  assert.equal(nodes.get("disconnected").hidden, true);
  assert.equal(nodes.get("sync-status").textContent, "Using saved Calendar data");
  assert.equal(nodes.get("action-error").textContent, "Refresh failed");
});

function popupClock(readTime) {
  const pending = new Map();
  const clock = {
    Date: class extends Date { static now() { return readTime(); } },
    setTimeout(callback, delay) { pending.set(callback, delay); return callback; },
    clearTimeout(callback) { pending.delete(callback); }
  };
  return { clock, pending };
}

test("countdown skips unchanged minutes, switches to seconds, and stops on refresh or start", async () => {
  let now = Date.parse("2026-10-23T01:00:00Z");
  const { clock, pending } = popupClock(() => now);
  const startMs = now + 3_600_000;
  const nextEvent = {
    startMs, start: new Date(startMs).toISOString(), end: new Date(startMs + 60_000).toISOString(),
    flags: [], title: "Planning"
  };
  const value = dashboard();
  value.deck.nextEvent = nextEvent;
  const { nodes } = await pageHarness("popup", () => value, undefined, clock);
  const countdown = nodes.get("countdown");
  assert.equal(countdown.textContent, "in 1h 0m");
  value.deck.nextEvent = null;
  await nodes.get("refresh").trigger("click");
  assert.equal(pending.size, 0);
  value.deck.nextEvent = nextEvent;
  await nodes.get("refresh").trigger("click");
  let ticks = 0;
  for (let second = 1; second <= 3600; second++) {
    assert.equal(pending.size, 1);
    const [[callback, delay]] = pending;
    now += 1000;
    if (delay === 1000) {
      pending.delete(callback);
      callback();
      ticks++;
    } else {
      pending.set(callback, delay - 1000);
    }
    const left = 3600 - second;
    const expected = left >= 60 ? `in ${Math.floor(left / 60)}m` : left ? `in ${left}s` : "In progress";
    assert.equal(countdown.textContent, expected);
  }
  assert.equal(ticks, 119);
  assert.equal(pending.size, 0);
});

test("overnight meetings show the other date and an ongoing status on both sides of midnight", async () => {
  const start = new Date(2026, 9, 23, 23, 30);
  const end = new Date(2026, 9, 24, 1, 15);
  let now = new Date(2026, 9, 23, 23, 45);
  const clock = { Date: class extends Date { static now() { return now.getTime(); } } };
  const event = Core.normalizeEvent({
    id: "night", summary: "Planning", start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() },
    location: "https://zoom.us/j/123456789", attendees: [{ self: true, responseStatus: "tentative" }]
  });
  const messages = JSON.parse(read("_locales/ja/messages.json"));
  const { nodes } = await pageHarness("popup", () => dashboard({ deck: Core.buildTodayDeck([event], now) }), {
    getUILanguage: () => "ja", getMessage: key => messages[key]?.message
  }, clock);
  const timeOptions = { hour: "2-digit", minute: "2-digit" };
  const short = new Intl.DateTimeFormat(undefined, timeOptions);
  const dated = new Intl.DateTimeFormat(undefined, { ...timeOptions, month: "numeric", day: "numeric" });
  assert.equal(nodes.get("next-time").textContent, `${short.format(start)}–${dated.format(end)}`);
  assert.equal(nodes.get("countdown").textContent, "進行中");
  now = new Date(2026, 9, 24, 0, 30);
  await nodes.get("refresh").trigger("click");
  assert.equal(nodes.get("next-time").textContent, `${dated.format(start)}–${short.format(end)}`);
  assert.equal(nodes.get("countdown").textContent, "進行中");
  const row = nodes.get("upcoming-list").children[0];
  assert.equal(row.children[0].textContent, dated.format(start));
  assert.ok(row.children.at(-1).ariaLabel.includes(dated.format(start)));
  assert.ok(nodes.get("guard-list").children[0].children[0].textContent.startsWith(dated.format(start)));
});

test("the popup drops free blocks only after the remaining time falls below the minimum", async () => {
  let now = new Date(2026, 9, 23, 9).getTime();
  const { clock, pending } = popupClock(() => now);
  const settings = { ...Settings.DEFAULT_SETTINGS, minimumFreeBlockMinutes: 25, workingDayEnd: "09:30" };
  const { nodes, requests, storageChanged } = await pageHarness("popup", () => dashboard({
    settings, lastSyncAt: null, deck: Core.buildTodayDeck([], new Date(now), settings)
  }), undefined, clock);
  const count = nodes.get("free-count");
  assert.equal(count.textContent, "1");
  assert.equal(pending.size, 1);
  const [[callback, delay]] = pending;
  assert.equal(delay, 5 * 60_000 + 1);
  now += delay - 1;
  assert.equal(Core.buildTodayDeck([], new Date(now), settings).freeBlocks.length, 1);
  pending.delete(callback);
  now += 1;
  await callback();
  assert.equal(count.textContent, "0");
  assert.equal(requests.length, 1);
  assert.deepEqual([...pending.values()], [new Date(2026, 9, 24).getTime() - now]);
  storageChanged({ kosajiCalendarState: { newValue: { authorizationDisabled: true } } }, "local");
  assert.equal(pending.size, 0);
});

test("the popup updates the sync age locally on whole minutes and catches up after sleep", async () => {
  let now = new Date(2026, 9, 23, 10, 0, 50).getTime();
  const { clock, pending } = popupClock(() => now);
  const lastSyncAt = new Date(now - 50_000).toISOString();
  const { nodes, requests, storageChanged } = await pageHarness("popup", () => dashboard({
    lastSyncAt, deck: Core.buildTodayDeck([], new Date(now))
  }), undefined, clock);
  const detail = nodes.get("sync-detail");
  assert.equal(detail.textContent, "Updated just now");
  for (const [delay, late, minutes] of [[10_000, 0, 1], [60_000, 195_000, 5], [45_000, 0, 6]]) {
    assert.equal(pending.size, 1);
    const [[callback, due]] = pending;
    assert.equal(due, delay);
    pending.delete(callback);
    now += due + late;
    await callback();
    assert.equal(detail.textContent, `Updated ${minutes}m ago`);
  }
  assert.equal(requests.length, 1);
  storageChanged({ kosajiCalendarState: { newValue: { authorizationDisabled: true } } }, "local");
  assert.equal(detail.textContent, "");
  assert.equal(pending.size, 0);
});

test("an open popup updates at each meeting end and at local midnight without polling", async () => {
  let now = new Date(2026, 9, 23, 23, 55).getTime();
  const { clock, pending } = popupClock(() => now);
  const event = (id, from, until) => Core.normalizeEvent({
    id, summary: id,
    start: { dateTime: new Date(now + from * 60_000).toISOString() },
    end: { dateTime: new Date(now + until * 60_000).toISOString() },
    description: "https://zoom.us/j/123456789"
  });
  const events = [event("Review", -15, 3), event("Check-in", -1, 1), event("Tomorrow", 5, 30)];
  let deferred;
  const { nodes, requests } = await pageHarness("popup", request => {
    if (request.type === "kosaji.pauseToday") return { ok: false, code: "AUTH_REQUIRED", message: "Reconnect" };
    if (request.type === "kosaji.refresh") {
      // Simulate a boundary firing while the manual refresh is still in progress.
      const [callback] = pending.keys();
      pending.delete(callback);
      callback();
      deferred = [...pending.values()];
    }
    // Isolate meeting boundaries from the separate relative sync label.
    return dashboard({ lastSyncAt: null, deck: Core.buildTodayDeck(events, new Date(now)) });
  }, undefined, clock);
  async function advance(minutes) {
    assert.equal(pending.size, 1);
    const [[callback, delay]] = pending;
    assert.equal(delay, minutes * 60_000);
    pending.delete(callback);
    now += delay;
    await callback();
  }
  assert.equal(nodes.get("next-heading").textContent, "Review");
  const today = nodes.get("today-date").textContent;
  assert.equal(nodes.get("upcoming-list").children.length, 2);
  assert.equal(nodes.get("alert-count").textContent, "2");
  await advance(1);
  assert.equal(nodes.get("upcoming-list").children.length, 1);
  assert.equal(nodes.get("guard-section").hidden, true);
  assert.equal(nodes.get("guard-list").children.length, 0);
  await advance(2);
  assert.equal(nodes.get("next-actions").hidden, true);
  assert.equal(nodes.get("upcoming-list").children.length, 0);
  await advance(2);
  assert.equal(nodes.get("next-heading").textContent, "Tomorrow");
  assert.notEqual(nodes.get("today-date").textContent, today);
  assert.equal(nodes.get("next-actions").hidden, false);
  assert.deepEqual(requests.map(request => request.type), Array(4).fill("kosaji.getDashboard"));
  await nodes.get("refresh").trigger("click");
  // The in-flight refresh has its own deadline alongside the deferred deck timer.
  assert.deepEqual(deferred, [60_000, 1000]);
  assert.deepEqual([...pending.values()], [25 * 60_000]);
  await nodes.get("pause").trigger("click");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get("disconnected").hidden, false);
  assert.equal(pending.size, 0);
});

test("Meeting Guard distinguishes a provisional event from a tentative reply", async () => {
  const events = ["accepted", "tentative"].map(responseStatus => Core.normalizeEvent({
    status: "tentative", start: { dateTime: "2026-09-01T10:00:00Z" }, end: { dateTime: "2026-09-01T11:00:00Z" },
    attendees: [{ self: true, responseStatus }]
  }));
  const messages = JSON.parse(read("_locales/ja/messages.json"));
  const value = dashboard();
  value.deck.alerts = events;
  const { nodes } = await pageHarness("popup", () => value, {
    getUILanguage: () => "ja", getMessage: key => messages[key]?.message
  });
  const alerts = nodes.get("guard-list").children;
  assert.match(alerts[0].children[0].textContent, /予定が未確定です$/u);
  assert.match(alerts[1].children[0].textContent, /仮承諾です$/u);
});

test("popup refreshes flag translations and retains fallback and unknown labels", async () => {
  let language = "en";
  let fallback = false;
  const messages = {
    en: { flag_overlap: "Overlapping meeting", flag_tentative: "Unconfirmed meeting" },
    ja: { flag_overlap: "予定が重複しています", flag_tentative: "仮承諾の予定" }
  };
  const startMs = Date.now() + 3_600_000;
  const event = {
    id: "planning", title: "Planning", startMs,
    start: new Date(startMs).toISOString(), end: new Date(startMs + 1_800_000).toISOString(),
    flags: ["overlap", "tentative", "unknown_flag"]
  };
  const value = dashboard({ deck: {
    events: [event], nextEvent: event, eventCount: 1, totalMinutes: 30,
    freeBlocks: [], alerts: [event], alertCount: 3
  } });
  const { nodes } = await pageHarness("popup", () => value, {
    getUILanguage: () => language,
    getMessage(key) {
      if (fallback && key === "flag_overlap") return "";
      if (fallback && key === "flag_tentative") throw new Error("Translations unavailable");
      return messages[language][key] || "";
    }
  });
  function assertLabels(expected) {
    assert.deepEqual(nodes.get("next-flags").children.map(chip => chip.textContent), expected);
    const guardRows = nodes.get("guard-list").children;
    assert.equal(guardRows.length, expected.length);
    expected.forEach((label, index) => {
      assert.equal(guardRows[index].children[0].textContent.endsWith(`: ${label}`), true);
    });
  }
  assertLabels(["Overlapping meeting", "Unconfirmed meeting", "unknown_flag"]);
  language = "ja";
  await nodes.get("refresh").trigger("click");
  assertLabels(["予定が重複しています", "仮承諾の予定", "unknown_flag"]);
  fallback = true;
  await nodes.get("refresh").trigger("click");
  assertLabels(["Overlapping event", "Tentative", "unknown_flag"]);
  fallback = false;
  language = "en";
  await nodes.get("refresh").trigger("click");
  assertLabels(["Overlapping meeting", "Unconfirmed meeting", "unknown_flag"]);
});

test("disconnect clears the open popup and late refresh results cannot restore meeting details", async () => {
  const startMs = Date.now() + 60_000;
  const event = {
    id: "meeting", title: "Private title", flags: ["overlap"], startMs,
    start: new Date(startMs).toISOString(), end: new Date(startMs + 60_000).toISOString(),
    meetingUrl: "https://zoom.us/j/123456789"
  };
  const value = dashboard();
  Object.assign(value.deck, { events: [event], nextEvent: event, alerts: [event] });
  let finish;
  const { nodes, requests, storageChanged } = await pageHarness("popup", request =>
    request.type === "kosaji.refresh" ? new Promise(resolve => { finish = resolve; }) : value);
  const list = nodes.get("upcoming-list");
  const join = list.children[0].children.at(-1);
  const refresh = nodes.get("refresh").trigger("click");
  const change = { kosajiCalendarState: { newValue: { connected: false, authorizationDisabled: true } } };
  storageChanged(change, "sync");
  assert.equal(nodes.get("next-heading").textContent, "Private title");
  storageChanged(change, "local");
  assert.equal(nodes.get("dashboard").hidden, true);
  assert.equal(nodes.get("disconnected").hidden, false);
  assert.equal(list.children.length, 0);
  assert.equal(nodes.get("guard-list").children.length, 0);
  assert.equal(nodes.get("meeting-time").textContent, "");
  assert.doesNotMatch(nodes.get("next-heading").textContent, /Private/);
  finish(value);
  await refresh;
  await list.trigger("click", { closest: () => join });
  await nodes.get("join-next").trigger("click");
  assert.equal(requests.length, 2);
  assert.equal(nodes.get("dashboard").hidden, true);
  await nodes.get("connect").trigger("click");
  assert.equal(nodes.get("dashboard").hidden, false);
});

test("an expired Calendar grant overrides a delayed popup load", async () => {
  let finish;
  const { nodes, storageChanged } = await pageHarness("popup", () => new Promise(resolve => { finish = resolve; }));
  storageChanged({ kosajiCalendarState: { newValue: { connected: false, lastSyncAt: "2026-01-02" } } }, "local");
  finish(dashboard());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get("dashboard").hidden, true);
  assert.match(nodes.get("connection-error").textContent, /Reconnect/);
  assert.equal(nodes.get("connect").disabled, false);
});

test("popup reads release lost replies, reject incomplete decks and keep interactive sign-in open", async () => {
  let now = Date.now();
  const { clock, pending } = popupClock(() => now);
  const results = [null, { ok: "false", connected: true }, { ok: true }, { ok: true, connected: true },
    { ok: true, connected: true, deck: {} }, dashboard({ connected: false }), null];
  let finish;
  const { nodes, requests } = await pageHarness("popup", () =>
    results.shift() ?? new Promise(resolve => { finish = resolve; }), undefined, clock);
  assert.deepEqual([...pending.values()], [60_000]);
  const late = finish;
  pending.keys().next().value();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(nodes.get("action-error").textContent, /respond/);
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal(nodes.get("retry-load").hidden, false);
    assert.equal(nodes.get("retry-load").disabled, false);
    assert.equal(nodes.get("dashboard").hidden, true);
    assert.equal(nodes.get("disconnected").hidden, true);
    await nodes.get("retry-load").trigger("click");
  }
  late(dashboard());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get("disconnected").hidden, false);
  const signingIn = nodes.get("connect").trigger("click");
  assert.equal(pending.size, 0);
  now += 180_000;
  finish(dashboard());
  await signingIn;
  assert.equal(nodes.get("dashboard").hidden, false);
  assert.equal(requests.at(-1).type, "kosaji.authorize");
});

test("a recovered launch claim does not tell a popup or chooser that a meeting opened", async () => {
  const startMs = Date.now() + 60_000;
  const event = { id: "review", title: "Review", flags: [], startMs, endMs: startMs + 600_000,
    start: new Date(startMs).toISOString(), end: new Date(startMs + 600_000).toISOString(),
    meetingUrl: "https://zoom.us/j/123456789" };
  const value = dashboard();
  value.deck.events = [event];
  value.deck.nextEvent = event;
  const popup = await pageHarness("popup", request => request.type === "kosaji.openNow"
    ? { ...value, launchConfirmed: false } : value);
  await popup.nodes.get("join-next").trigger("click");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(popup.nodes.get("dashboard").hidden, true);
  assert.match(popup.nodes.get("action-error").textContent, /tabs/);
  assert.equal(popup.nodes.get("retry-load").hidden, false);
  popup.storageChanged({ kosajiCalendarState: { newValue: { connected: true } } }, "local");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(popup.requests.length, 2, "late storage writes cannot dismiss the warning");
  assert.match(popup.nodes.get("action-error").textContent, /tabs/);
  await popup.nodes.get("retry-load").trigger("click");
  assert.equal(popup.requests.filter(r => r.type === "kosaji.openNow").length, 1);
  popup.storageChanged({ kosajiCalendarState: { newValue: { connected: true } } }, "local");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(popup.requests.at(-1).cachedOnly, true);
  assert.equal(popup.nodes.get("dashboard").hidden, false);
  const chooser = await pageHarness("chooser", request => request.type === "kosaji.getPendingChoice"
    ? { ok: true, pendingChoice: { id: "group", records: [{ ...event, key: "a" }] } }
    : { ok: true, launchConfirmed: false });
  const list = chooser.nodes.get("choice-list");
  await list.trigger("click", { closest: () => list.children[0].children.at(-1) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(list.children.length, 0);
  assert.equal(chooser.nodes.get("retry-load").hidden, false);
  assert.match(chooser.nodes.get("error").textContent, /tabs/);
});

test("uncertain Calendar writes replace stale Join and chooser controls with a read-only retry", async () => {
  const event = { id: "test", title: "Review", flags: [], start: "2026-01-02T10:00:00Z",
    end: "2026-01-02T11:00:00Z", meetingUrl: "https://zoom.us/j/123456789" };
  const failed = { ok: false, code: "STORAGE_WRITE_UNCONFIRMED", message: "Check saved data." };
  const value = dashboard();
  value.deck.nextEvent = event;
  const popup = await pageHarness("popup", request => request.type === "kosaji.openNow" ? failed : value);
  await popup.nodes.get("join-next").trigger("click");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(popup.nodes.get("dashboard").hidden, true);
  assert.equal(popup.nodes.get("retry-load").hidden, false);
  assert.equal(popup.nodes.get("action-error").textContent, failed.message);
  await popup.nodes.get("retry-load").trigger("click");
  assert.deepEqual(popup.requests.map(r => r.type), ["kosaji.getDashboard", "kosaji.openNow", "kosaji.getDashboard"]);

  for (const action of ["kosaji.openChoice", "kosaji.skipPendingChoice"]) {
    const chooser = await pageHarness("chooser", request => request.type === "kosaji.getPendingChoice"
      ? { ok: true, pendingChoice: { id: "group", records: [{ ...event, key: "a" }] } } : failed);
    const list = chooser.nodes.get("choice-list");
    if (action === "kosaji.openChoice") await list.trigger("click", { closest: () => list.children[0].children.at(-1) });
    else await chooser.nodes.get("skip-all").trigger("click");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(list.children.length, 0);
    assert.equal(chooser.nodes.get("retry-load").hidden, false);
    assert.equal(chooser.nodes.get("error").textContent, failed.message);
    await chooser.nodes.get("retry-load").trigger("click");
    assert.deepEqual(chooser.requests.map(r => r.type), ["kosaji.getPendingChoice", action, "kosaji.getPendingChoice"]);
  }
});

test("keyboard Join recovery focuses Retry then the schedule status without selecting another meeting", async () => {
  const startMs = Date.now() + 60_000;
  const event = { id: "test", title: "Synthetic", flags: [], startMs, endMs: startMs + 60_000,
    start: new Date(startMs).toISOString(), end: new Date(startMs + 60_000).toISOString(),
    meetingUrl: "https://zoom.us/j/123456789" };
  const value = dashboard();
  Object.assign(value.deck, { events: [event], nextEvent: event });
  for (const from of ["next", "upcoming", "moved"]) {
    const waiting = Promise.withResolvers();
    const page = await pageHarness("popup", request => request.type === "kosaji.openNow" ? waiting.promise : value);
    const list = page.nodes.get("upcoming-list");
    const join = from === "next" ? page.nodes.get("join-next") : list.children[0].children.at(-1);
    join.focus();
    if (from === "next") await join.trigger("click");
    else await list.trigger("click", { closest: () => join });
    if (from === "moved") page.nodes.get("open-settings").focus();
    else join.blur();
    waiting.resolve({ ...value, launchConfirmed: false });
    await new Promise(resolve => setImmediate(resolve));
    if (from === "moved") {
      assert.equal(page.activeElement, page.nodes.get("open-settings"));
      continue;
    }
    assert.equal(page.activeElement, page.nodes.get("retry-load"));
    await page.activeElement.trigger("click");
    assert.equal(page.activeElement, page.nodes.get("sync-status"));
    assert.equal(page.activeElement.tabIndex, -1);
    assert.equal(page.requests.filter(r => r.type === "kosaji.openNow").length, 1);
  }
});

test("disconnect supersedes a Join warning and a later reconnect restores the deck", async () => {
  const value = dashboard();
  value.deck.nextEvent = { id: "test", flags: [], title: "Synthetic", start: "2026-01-02T10:00:00Z",
    end: "2026-01-02T11:00:00Z", meetingUrl: "https://zoom.us/j/123456789" };
  const page = await pageHarness("popup", request => request.type === "kosaji.openNow"
    ? { ok: false, code: "JOIN_UNCONFIRMED", message: "Check your tabs." } : value);
  await page.nodes.get("join-next").trigger("click");
  await new Promise(resolve => setImmediate(resolve));
  assert.match(page.nodes.get("action-error").textContent, /tabs/);
  page.storageChanged({ kosajiCalendarState: { newValue: { authorizationDisabled: true } } }, "local");
  assert.equal(page.nodes.get("action-error").hidden, true);
  assert.equal(page.nodes.get("disconnected").hidden, false);
  page.storageChanged({ kosajiCalendarState: { newValue: { connected: true } } }, "local");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.nodes.get("dashboard").hidden, false);
  assert.equal(page.requests.filter(r => r.type === "kosaji.openNow").length, 1);
});

test("a popup Join with no confirmation stops offering the stale action and never launches twice", async () => {
  const now = Date.now();
  const { clock, pending } = popupClock(() => now);
  const event = { id: "review", title: "Review", flags: [], startMs: now - 1000, endMs: now + 600_000,
    start: new Date(now - 1000).toISOString(), end: new Date(now + 600_000).toISOString(),
    meetingUrl: "https://zoom.us/j/123456789" };
  const value = dashboard();
  value.deck.events = [event];
  value.deck.nextEvent = event;
  let finish;
  const { nodes, requests } = await pageHarness("popup", request => request.type === "kosaji.openNow"
    ? new Promise(resolve => { finish = resolve; }) : value, undefined, clock);
  const join = nodes.get("join-next").trigger("click");
  assert.equal(requests.at(-1).launchDeadlineMs, now + 60_000);
  assert.deepEqual([...pending.values()], [60_000]);
  pending.keys().next().value();
  await join;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get("dashboard").hidden, true);
  assert.equal(nodes.get("retry-load").hidden, false);
  assert.match(nodes.get("action-error").textContent, /tabs/);
  await nodes.get("retry-load").trigger("click");
  finish(dashboard({ connected: false }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get("dashboard").hidden, false);
  assert.equal(requests.filter(r => r.type === "kosaji.openNow").length, 1);
});

test("an unconfirmed pause checks cached state once and an overdue read cannot resurrect the old deck", async () => {
  let now = Date.now();
  const { clock, pending } = popupClock(() => now);
  let finishPause, finishRead;
  const { nodes, requests } = await pageHarness("popup", request => {
    if (request.type === "kosaji.pauseToday") return new Promise(resolve => { finishPause = resolve; });
    if (request.cachedOnly) return new Promise(resolve => { finishRead = resolve; });
    return dashboard();
  }, undefined, clock);
  await nodes.get("pause").trigger("click");
  assert.deepEqual([...pending.values()], [60_000]);
  pending.keys().next().value();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...pending.values()], [30_000]);
  assert.equal(requests.at(-1).cachedOnly, true);
  now += 30_000;
  finishRead(dashboard({ paused: true }));
  finishPause(dashboard({ paused: true }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get("retry-load").hidden, false);
  assert.equal(nodes.get("retry-load").disabled, false);
  assert.equal(nodes.get("dashboard").hidden, true);
  assert.equal(pending.size, 0);
  assert.deepEqual(requests.map(request => request.type), ["kosaji.getDashboard", "kosaji.pauseToday", "kosaji.getDashboard"]);
});

test("popup distinguishes unknown load errors from authorization and supports retry", async () => {
  let response = { ok: false, code: "UNEXPECTED_ERROR", message: "Storage unavailable" };
  const { nodes, requests } = await pageHarness("popup", () => response);
  assert.equal(nodes.get("disconnected").hidden, true);
  assert.equal(nodes.get("dashboard").hidden, true);
  assert.equal(nodes.get("retry-load").hidden, false);
  assert.equal(nodes.get("action-error").textContent, "Storage unavailable");
  response = dashboard();
  await nodes.get("retry-load").trigger("click");
  assert.equal(requests.length, 2);
  assert.equal(nodes.get("dashboard").hidden, false);
  assert.equal(nodes.get("retry-load").hidden, true);
  assert.equal(nodes.get("action-error").hidden, true);
  const auth = await pageHarness("popup", () => dashboard({ connected: false, lastSyncError: "Reconnect" }));
  assert.equal(auth.nodes.get("disconnected").hidden, false);
  assert.equal(auth.nodes.get("connection-error").textContent, "Reconnect");
});

test("popup keeps Connect available through repeated authorization failures", async () => {
  const failures = ["AUTH_FAILED", "CALENDAR_ACCESS_DENIED"];
  const { nodes, requests } = await pageHarness("popup", request => {
    if (request.type === "kosaji.getDashboard") return dashboard({ connected: false });
    const code = failures.shift();
    return code ? { ok: false, code, message: code } : dashboard();
  });
  for (const code of [...failures]) {
    await nodes.get("connect").trigger("click");
    assert.equal(nodes.get("disconnected").hidden, false);
    assert.equal(nodes.get("connect").disabled, false);
    assert.equal(nodes.get("connection-error").textContent, code);
    assert.equal(nodes.get("retry-load").hidden, true);
  }
  await nodes.get("connect").trigger("click");
  assert.equal(nodes.get("dashboard").hidden, false);
  assert.equal(nodes.get("connection-error").hidden, true);
  assert.equal(requests.filter(request => request.type === "kosaji.authorize").length, 3);
});

test("account actions update the Calendar account panel and preserve pending settings edits and conflicts", async () => {
  let allow = false;
  const { nodes, requests } = await pageHarness("options", request => {
    if (request.type === "kosaji.getSettings") return { ok: true, settings: Settings.DEFAULT_SETTINGS, state: { connected: false } };
    if (request.type === "kosaji.updateSettings") return { ok: false, code: "SETTINGS_CHANGED", message: "Review your edits" };
    if (!allow) return { ok: false, code: "AUTH_FAILED", message: "Could not connect" };
    return request.type === "kosaji.authorize" ? dashboard() : dashboard({ connected: false, lastSyncAt: null });
  });
  nodes.get("work-end").value = "19:30";
  await nodes.get("settings-form").trigger("submit");
  await nodes.get("connect").trigger("click");
  assert.equal(nodes.get("account-status").textContent, "Could not connect");
  assert.equal(nodes.get("connect").hidden, false);
  allow = true;
  await nodes.get("connect").trigger("click");
  assert.equal(nodes.get("connect").hidden, true);
  assert.equal(nodes.get("disconnect").hidden, false);
  assert.match(nodes.get("account-status").textContent, /Connected/);
  await nodes.get("disconnect").trigger("click");
  assert.equal(nodes.get("disconnect").hidden, true);
  assert.equal(nodes.get("connect").hidden, false);
  assert.equal(nodes.get("save-status").textContent, "Review your edits");
  assert.equal(nodes.get("reload-settings").hidden, false);
  assert.equal(nodes.get("work-end").value, "19:30");
  assert.equal(requests.filter(request => request.type === "kosaji.getSettings").length, 1);
});

test("Calendar settings follow account changes without replacing edits or accepting a stale save response", async () => {
  let finishSave;
  const initial = Settings.DEFAULT_SETTINGS;
  const { nodes, requests, storageChanged } = await pageHarness("options", request => request.type === "kosaji.getSettings"
    ? { ok: true, settings: initial, state: { connected: true } }
    : new Promise(resolve => { finishSave = resolve; }));
  const stateChanged = (newValue, area = "local") => storageChanged({ kosajiCalendarState: { newValue } }, area);
  nodes.get("work-end").value = "19:30";
  stateChanged({ connected: false }, "sync");
  assert.equal(nodes.get("connect").hidden, true);
  stateChanged({ connected: false, lastSyncAt: "2026-01-01" });
  assert.match(nodes.get("account-status").textContent, /Reconnect/);
  assert.equal(nodes.get("disconnect").hidden, false);
  assert.equal(nodes.get("connect").hidden, false);
  assert.equal(nodes.get("work-end").value, "19:30");
  stateChanged({ connected: true });
  assert.equal(nodes.get("connect").hidden, true);
  const saving = nodes.get("settings-form").trigger("submit");
  assert.equal(nodes.get("work-end").disabled, true);
  stateChanged({ connected: false, authorizationDisabled: true, disconnectPending: true });
  finishSave({ ok: true, settings: { ...initial, workingDayEnd: "19:30" }, state: { connected: true } });
  await saving;
  assert.equal(nodes.get("save-status").textContent, "Saved.");
  assert.match(nodes.get("account-status").textContent, /Disconnect again/);
  assert.equal(nodes.get("work-end").value, "19:30");
  stateChanged(undefined);
  assert.equal(nodes.get("disconnect").hidden, true);
  assert.equal(nodes.get("connect").hidden, false);
  assert.equal(requests.length, 2);
});

test("a failed Calendar connection stays visible through unrelated local storage writes", async () => {
  const { nodes, storageChanged } = await pageHarness("options", request => request.type === "kosaji.getSettings"
    ? { ok: true, settings: Settings.DEFAULT_SETTINGS, state: { connected: false } }
    : { ok: false, message: "Connection failed", code: "AUTH_FAILED" });
  await nodes.get("connect").trigger("click");
  storageChanged({ kosajiCalendarState: { oldValue: { connected: false },
    newValue: { connected: false, lastSyncAttemptAt: "later" } } }, "local");
  assert.equal(nodes.get("account-status").textContent, "Connection failed");
});

test("Calendar settings keep incomplete disconnect cleanup visible and retryable after reload", async () => {
  let pending = false;
  const respond = request => {
    if (request.type === "kosaji.getSettings") {
      return { ok: true, settings: Settings.DEFAULT_SETTINGS, state: { connected: !pending, disconnectPending: pending } };
    }
    if (!pending) {
      pending = true;
      return { ok: false, code: "DISCONNECT_CLEANUP_PENDING", message: "Partial cleanup" };
    }
    return dashboard({ connected: false, lastSyncAt: null });
  };
  const initial = await pageHarness("options", respond);
  await initial.nodes.get("disconnect").trigger("click");
  const reloaded = await pageHarness("options", respond);
  for (const { nodes } of [initial, reloaded]) {
    assert.match(nodes.get("account-status").textContent, /Disconnect again/);
    assert.equal(nodes.get("disconnect").hidden, false);
    assert.equal(nodes.get("disconnect").disabled, false);
  }
  await reloaded.nodes.get("disconnect").trigger("click");
  assert.equal(reloaded.nodes.get("disconnect").hidden, true);
  assert.equal(reloaded.nodes.get("connect").hidden, false);
  assert.doesNotMatch(reloaded.nodes.get("account-status").textContent, /Disconnect again/);
});

test("settings offer Disconnect to clear a previously synced Calendar after authorization expires", async () => {
  const { nodes } = await pageHarness("options", request => request.type === "kosaji.getSettings"
    ? { ok: true, settings: Settings.DEFAULT_SETTINGS, state: { connected: false, lastSyncAt: new Date().toISOString() } }
    : dashboard({ connected: false, lastSyncAt: null }));
  assert.equal(nodes.get("connect").hidden, false);
  assert.equal(nodes.get("disconnect").hidden, false);
  assert.match(nodes.get("account-status").textContent, /Reconnect/);
  await nodes.get("disconnect").trigger("click");
  assert.equal(nodes.get("disconnect").hidden, true);
});

test("Calendar settings submit only edits, preserve conflicts and reload only on request", async () => {
  let saved = { ...Settings.DEFAULT_SETTINGS };
  const { nodes, requests } = await pageHarness("options", request => {
    if (request.type === "kosaji.getSettings") return { ok: true, settings: saved, state: { connected: true } };
    if (request.expectedSettings?.leadTimeMinutes !== saved.leadTimeMinutes) {
      return { ok: false, code: "SETTINGS_CHANGED", message: "Updated elsewhere" };
    }
    saved = { ...saved, ...request.settings };
    return { ok: true, settings: saved };
  });
  saved = { ...saved, meetingLaunchEnabled: false };
  nodes.get("work-end").value = "18:30";
  const form = nodes.get("settings-form");
  await form.trigger("submit");
  assert.deepEqual({ ...requests.at(-1).settings }, { workingDayEnd: "18:30" });
  assert.equal(nodes.get("meeting-launch-enabled").checked, false);
  assert.equal(nodes.get("reload-settings").hidden, true);
  saved = { ...saved, leadTimeMinutes: 6 };
  nodes.get("lead-time").value = "7";
  await form.trigger("submit");
  assert.equal(requests.at(-1).expectedSettings.workingDayEnd, "18:30");
  assert.equal(nodes.get("lead-time").value, "7");
  assert.equal(nodes.get("save-status").textContent, "Updated elsewhere");
  assert.equal(nodes.get("reload-settings").hidden, false);
  await nodes.get("reload-settings").trigger("click");
  assert.equal(nodes.get("lead-time").value, "6");
  assert.equal(nodes.get("save-status").textContent, "");
  assert.equal(nodes.get("reload-settings").hidden, true);
});

test("synced settings update an idle Calendar form and leave partial edits untouched", async () => {
  let saved = { ...Settings.DEFAULT_SETTINGS, leadTimeMinutes: 0 };
  const { nodes, requests, storageChanged } = await pageHarness("options", request => {
    if (request.type === "kosaji.getSettings") return { ok: true, settings: saved, state: { connected: true } };
    saved = { ...saved, ...request.settings };
    return { ok: true, settings: saved };
  });
  const sync = patch => {
    saved = { ...saved, ...patch };
    storageChanged({ [Settings.STORAGE_KEY]: { newValue: saved } }, "sync");
  };
  sync({ meetingGuardEnabled: false, workingDayEnd: "20:30" });
  assert.equal(nodes.get("meeting-guard-enabled").checked, false);
  assert.equal(nodes.get("work-end").value, "20:30");
  assert.equal(nodes.get("reload-settings").hidden, true);
  nodes.get("lead-time").value = "";
  sync({ pausedUntil: new Date(Date.now() + 60000).toISOString() });
  assert.equal(nodes.get("reload-settings").hidden, true);
  sync({ workingDayEnd: "21:00" });
  assert.equal(nodes.get("lead-time").value, "");
  assert.equal(nodes.get("work-end").value, "20:30");
  assert.equal(nodes.get("reload-settings").hidden, false);
  assert.match(nodes.get("save-status").textContent, /edits/);
  nodes.get("lead-time").value = "2";
  await nodes.get("settings-form").trigger("submit");
  assert.deepEqual({ ...requests.at(-1).settings }, { leadTimeMinutes: 2 });
  assert.equal(nodes.get("work-end").value, "21:00");
  assert.equal(nodes.get("reload-settings").hidden, true);
});

test("a newer Calendar settings notification wins over a late save response", async () => {
  let finish;
  const first = Settings.DEFAULT_SETTINGS;
  const { nodes, storageChanged } = await pageHarness("options", request => request.type === "kosaji.getSettings"
    ? { ok: true, settings: first, state: { connected: true } }
    : new Promise(resolve => { finish = resolve; }));
  nodes.get("lead-time").value = "9";
  const saving = nodes.get("settings-form").trigger("submit");
  for (const leadTimeMinutes of [9, 4]) {
    storageChanged({ [Settings.STORAGE_KEY]: { newValue: { ...first, leadTimeMinutes } } }, "sync");
  }
  assert.equal(nodes.get("lead-time").value, "9");
  finish({ ok: true, settings: { ...first, leadTimeMinutes: 9 } });
  await saving;
  assert.equal(nodes.get("lead-time").value, "4");
  assert.notEqual(nodes.get("save-status").textContent, "Saved.");
  assert.equal(nodes.get("reload-settings").hidden, true);
});

test("after a lost save reply Calendar can reverse its own change without overwriting another editor", async () => {
  for (const [savedLead, outcome] of [[7, "timeout"], [4, "lost"], [3, "lost"], [7, "unconfirmed"]]) {
    const language = outcome === "lost" ? "ja" : "en";
    const messages = JSON.parse(read(`_locales/${language}/messages.json`));
    const i18n = { getUILanguage: () => language, getMessage: key => messages[key]?.message };
    const { clock, pending } = popupClock(Date.now);
    let finish;
    let saved = { ...Settings.DEFAULT_SETTINGS };
    let attempts = 0;
    const { nodes, requests, storageChanged } = await pageHarness("options", request => {
      if (request.type === "kosaji.getSettings") return { ok: true, settings: saved, state: { connected: true } };
      if (++attempts === 1) {
        saved = { ...saved, leadTimeMinutes: savedLead, workingDayEnd: "21:00" };
        if (outcome === "lost") return undefined;
        if (outcome === "unconfirmed") return { ok: false, code: "STORAGE_WRITE_UNCONFIRMED" };
        return new Promise(resolve => { finish = resolve; });
      }
      if (request.expectedSettings.leadTimeMinutes !== saved.leadTimeMinutes) {
        return { ok: false, code: "SETTINGS_CHANGED", message: "Conflict" };
      }
      saved = { ...saved, ...request.settings };
      return { ok: true, settings: saved };
    }, i18n, clock);
    const lead = nodes.get("lead-time");
    const save = () => nodes.get("settings-form").trigger("submit");
    lead.value = "7";
    const saving = save();
    if (outcome === "timeout") {
      assert.equal(pending.size, 1);
      const [timer, delay] = pending.entries().next().value;
      assert.equal(delay, 60_000);
      timer();
    }
    await saving;
    assert.equal(attempts, 1);
    assert.equal(lead.disabled, false);
    assert.equal(lead.value, "7");
    assert.match(nodes.get("save-status").textContent, language === "ja" ? /保存.*確認/ : /confirm.*save/i);
    assert.equal(nodes.get("reload-settings").hidden, false);
    lead.value = "3";
    storageChanged({ [Settings.STORAGE_KEY]: { newValue: saved } }, "sync");
    assert.equal(lead.value, "3");
    await save();
    assert.deepEqual(requests.map(r => r.type), ["kosaji.getSettings", "kosaji.updateSettings", "kosaji.getSettings", "kosaji.updateSettings"]);
    assert.deepEqual({ ...requests.at(-1).settings }, { leadTimeMinutes: 3 });
    assert.equal(attempts, 2);
    finish?.({ ok: true, settings: { ...saved, leadTimeMinutes: 7 } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(lead.value, "3");
    assert.equal(saved.leadTimeMinutes, savedLead === 4 ? 4 : 3);
    assert.equal(nodes.get("reload-settings").hidden, savedLead !== 4);
    assert.equal(nodes.get("work-end").value, savedLead === 4 ? "18:00" : "21:00");
    assert.equal(pending.size, 0);
  }
});

test("an incomplete Calendar settings reply cannot reset the form or authorize a retry write", async () => {
  const full = { ok: true, settings: Settings.DEFAULT_SETTINGS, state: { connected: true } };
  for (const damaged of [
    { ok: true, settings: {} }, { ok: true, settings: { ...Settings.DEFAULT_SETTINGS, leadTimeMinutes: "9" } },
    { ok: false, savedSettings: { workingDayEnd: "12:00" } }, { ok: "true", settings: Settings.DEFAULT_SETTINGS }
  ]) {
    let response = { ...full, settings: {} };
    const { nodes, requests } = await pageHarness("options", () => response);
    assert.equal(nodes.get("settings-form").hidden, true);
    assert.equal(nodes.get("retry-settings").hidden, false);
    response = full;
    await nodes.get("retry-settings").trigger("click");
    nodes.get("work-end").value = "20:00";
    response = damaged;
    await nodes.get("settings-form").trigger("submit");
    assert.match(nodes.get("save-status").textContent, /confirm.*save/i);
    assert.equal(nodes.get("work-end").value, "20:00");
    response = { ...full, state: null };
    await nodes.get("settings-form").trigger("submit");
    assert.equal(requests.at(-1).type, "kosaji.getSettings");
    assert.equal(requests.filter(r => r.type === "kosaji.updateSettings").length, 1);
    await nodes.get("reload-settings").trigger("click");
    assert.equal(nodes.get("work-end").value, "20:00");
    assert.equal(nodes.get("reload-settings").hidden, false);
    response = full;
    await nodes.get("reload-settings").trigger("click");
    assert.equal(nodes.get("work-end").value, "18:00");
    assert.equal(nodes.get("reload-settings").hidden, true);
  }
});

test("options distinguish a persisted save from a failed refresh and can undo that save", async () => {
  for (const language of ["en", "ja"]) {
    const messages = JSON.parse(read(`_locales/${language}/messages.json`));
    const i18n = { getUILanguage: () => language, getMessage: key => messages[key]?.message };
    const first = Settings.DEFAULT_SETTINGS;
    const savedSettings = { ...first, meetingLaunchEnabled: false, workingDayStart: "08:00" };
    const { nodes, requests } = await pageHarness("options", request => {
      if (request.type === "kosaji.getSettings") return { ok: true, settings: first, state: { connected: true } };
      if (request.settings.meetingLaunchEnabled === false) {
        return { ok: false, code: "CALENDAR_ACCESS_DENIED", message: "Refresh failed", savedSettings };
      }
      return { ok: true, settings: { ...savedSettings, ...request.settings } };
    }, i18n);
    const toggle = nodes.get("meeting-launch-enabled");
    toggle.checked = false;
    await nodes.get("settings-form").trigger("submit");
    assert.match(nodes.get("save-status").textContent, language === "ja" ? /保存しましたが/ : /saved.*refresh/i);
    assert.equal(nodes.get("work-start").value, "08:00");
    toggle.checked = true;
    await nodes.get("settings-form").trigger("submit");
    assert.deepEqual({ ...requests.at(-1).settings }, { meetingLaunchEnabled: true });
    assert.equal(requests.at(-1).expectedSettings.meetingLaunchEnabled, false);
    assert.equal(toggle.checked, true);
  }
});

test("Calendar releases unconfirmed disconnect and Zoom test actions without replay or timing out consent", async () => {
  const { clock, pending } = popupClock(Date.now);
  let finish;
  const { nodes, storageChanged, requests } = await pageHarness("options", request => {
    if (request.type === "kosaji.getSettings") return { ok: true, settings: Settings.DEFAULT_SETTINGS, state: { connected: true } };
    if (request.type === "kosaji.updateSettings") return { ok: false, code: "SETTINGS_CHANGED", message: "Review your edits" };
    return new Promise(resolve => { finish = resolve; });
  }, undefined, clock);
  const expire = async task => {
    assert.equal(pending.size, 1);
    const [timer, delay] = pending.entries().next().value;
    assert.equal(delay, 30_000);
    timer();
    await task;
    assert.equal(pending.size, 0);
  };
  nodes.get("work-start").value = "10:00";
  await nodes.get("settings-form").trigger("submit");
  await expire(nodes.get("test-zoom").trigger("click"));
  assert.equal(nodes.get("test-zoom").disabled, false);
  assert.equal(nodes.get("save-status").textContent, "Review your edits");
  assert.match(nodes.get("test-zoom-status").textContent, /tabs/);
  assert.equal(nodes.get("test-zoom-status").hidden, false);
  assert.equal(requests.filter(r => r.type === "kosaji.testZoom").length, 1);
  const delayed = finish;
  const test = nodes.get("test-zoom").trigger("click");
  finish({ ok: false, message: "Tab unavailable" });
  await test;
  delayed({ ok: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get("test-zoom-status").textContent, "Tab unavailable");
  await expire(nodes.get("disconnect").trigger("click"));
  assert.equal(nodes.get("disconnect").disabled, false);
  assert.match(nodes.get("account-status").textContent, /confirm.*disconnect/i);
  assert.equal(requests.filter(r => r.type === "kosaji.disconnect").length, 1);
  storageChanged({ kosajiCalendarState: { newValue: { connected: false, authorizationDisabled: true } } }, "local");
  const signIn = nodes.get("connect").trigger("click");
  assert.equal(pending.size, 0);
  finish(dashboard());
  await signIn;
  assert.equal(nodes.get("connect").hidden, true);
  assert.equal(nodes.get("work-start").value, "10:00");
  assert.equal(nodes.get("save-status").textContent, "Review your edits");
});

test("a delayed Calendar reply cannot complete an old settings read when a suspended timer has not fired", async () => {
  let now = Date.now();
  const { clock, pending } = popupClock(() => now);
  let complete;
  const saved = { ok: true, settings: Settings.DEFAULT_SETTINGS, state: { connected: true } };
  const { nodes } = await pageHarness("options", () => complete ? saved :
    new Promise(resolve => { complete = resolve; }), undefined, clock);
  now += 30_000;
  complete(saved);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.get("retry-settings").hidden, false);
  assert.equal(nodes.get("settings-form").hidden, true);
  await nodes.get("retry-settings").trigger("click");
  assert.equal(nodes.get("settings-form").hidden, false);
  assert.equal(pending.size, 0);
});

test("Calendar settings and diagnostics release stalled reads and ignore late replies after retry", async () => {
  for (const language of ["en", "ja"]) {
    const messages = JSON.parse(read(`_locales/${language}/messages.json`));
    const i18n = { getUILanguage: () => language, getMessage: key => messages[key]?.message };
    const { clock, pending } = popupClock(Date.now);
    const expire = () => {
      assert.equal(pending.size, 1);
      const [timer, delay] = pending.entries().next().value;
      assert.equal(delay, 30_000);
      timer();
    };
    let finish;
    let stalled = true;
    const loaded = { ok: true, settings: Settings.DEFAULT_SETTINGS, state: { connected: true } };
    const { nodes, downloads, requests } = await pageHarness("options", () => stalled
      ? new Promise(resolve => { finish = resolve; }) : loaded, i18n, clock);
    expire();
    await new Promise(resolve => setImmediate(resolve));
    const warning = language === "ja" ? /応答/ : /respond/i;
    assert.match(nodes.get("account-status").textContent, warning);
    assert.equal(nodes.get("retry-settings").hidden, false);
    assert.equal(nodes.get("retry-settings").disabled, false);
    assert.equal(nodes.get("settings-form").hidden, true);
    stalled = false;
    await nodes.get("retry-settings").trigger("click");
    finish({ ok: true, settings: { ...Settings.DEFAULT_SETTINGS, workingDayEnd: "19:00" }, state: { connected: false } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(nodes.get("work-end").value, "18:00");
    assert.equal(nodes.get("connect").hidden, true);
    assert.equal(pending.size, 0);
    stalled = true;
    const exportTask = nodes.get("export-diagnostics").trigger("click");
    expire();
    await exportTask;
    assert.match(nodes.get("diagnostics-status").textContent, warning);
    assert.equal(nodes.get("export-diagnostics").disabled, false);
    finish({ ok: true, report: { product: "Kosaji Calendar", version: "fixture" } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(downloads.length, 0);
    assert.equal(requests.length, 3);
    assert.equal(pending.size, 0);
  }
});

test("diagnostics avoid stale downloads across disconnects and distinguish starting a download from saving a file", async () => {
  for (const language of ["en", "ja"]) {
    const messages = JSON.parse(read(`_locales/${language}/messages.json`));
    const i18n = { getUILanguage: () => language, getMessage: key => messages[key]?.message };
    const { clock, pending } = popupClock(Date.now);
    const blobs = [], revoked = [];
    clock.URL = {
      createObjectURL(blob) { blobs.push(blob); return "blob:fixture"; },
      revokeObjectURL(url) { revoked.push(url); }
    };
    let finish;
    const { nodes, storageChanged, downloads } = await pageHarness("options", request => request.type === "kosaji.getSettings"
      ? { ok: true, settings: Settings.DEFAULT_SETTINGS, state: { connected: true } }
      : new Promise(resolve => { finish = resolve; }), i18n, clock);
    const button = nodes.get("export-diagnostics");
    const status = nodes.get("diagnostics-status");
    const report = { product: "Kosaji Calendar", version: "fixture", diagnostics: [] };
    let task = button.trigger("click");
    storageChanged({ kosajiCalendarState: { newValue: { connected: false, authorizationDisabled: true } } }, "local");
    finish({ ok: true, report });
    await task;
    assert.equal(blobs.length, 0);
    assert.equal(downloads.length, 0);
    assert.match(status.textContent, language === "ja" ? /接続/ : /connection/i);
    task = button.trigger("click");
    finish({ ok: true });
    await task;
    assert.equal(blobs.length, 0);
    assert.equal(button.disabled, false);
    task = button.trigger("click");
    finish({ ok: true, report });
    await task;
    assert.equal(blobs.length, 1);
    assert.deepEqual(JSON.parse(await blobs[0].text()), report);
    assert.equal(blobs[0].type, "application/json");
    assert.equal(downloads[0].href, "blob:fixture");
    assert.match(downloads[0].name, /^kosaji-calendar-diagnostics-\d{4}-\d\d-\d\d\.json$/);
    assert.match(status.textContent, language === "ja" ? /ダウンロード/ : /download/i);
    assert.equal(pending.size, 1);
    pending.keys().next().value();
    assert.deepEqual(revoked, ["blob:fixture"]);
  }
});

test("an initial Calendar settings read failure blocks writes and offers an in-page retry", async () => {
  let reads = 0;
  const { nodes, requests } = await pageHarness("options", request => {
    if (request.type === "kosaji.exportDiagnostics") return { ok: false, message: "Export failed" };
    if (++reads === 1) return { ok: false, message: "Storage unavailable" };
    return { ok: true, settings: Settings.DEFAULT_SETTINGS, state: { connected: false } };
  });
  assert.equal(nodes.get("account-status").textContent, "Storage unavailable");
  assert.equal(nodes.get("retry-settings").hidden, false);
  assert.equal(nodes.get("settings-form").hidden, true);
  await nodes.get("settings-form").trigger("submit");
  assert.equal(requests.length, 1);
  await nodes.get("export-diagnostics").trigger("click");
  assert.equal(nodes.get("diagnostics-status").hidden, false);
  assert.equal(nodes.get("diagnostics-status").textContent, "Export failed");
  assert.equal(nodes.get("account-status").textContent, "Storage unavailable");
  await nodes.get("retry-settings").trigger("click");
  assert.equal(nodes.get("retry-settings").hidden, true);
  assert.equal(nodes.get("settings-form").hidden, false);
  assert.equal(nodes.get("lead-time").value, "3");
});

test("legacy zero-zero timing is visible in popup and cannot be saved until repaired or disabled", async () => {
  const invalid = { ...Settings.DEFAULT_SETTINGS, leadTimeMinutes: 0, maximumLateMinutes: 0 };
  const popup = await pageHarness("popup", () => dashboard({ settings: invalid }));
  assert.equal(popup.nodes.get("sync-status").textContent, "Meeting Launch needs valid timing");
  assert.equal(popup.nodes.get("action-error").hidden, false);
  const options = await pageHarness("options", request => request.type === "kosaji.getSettings"
    ? { ok: true, settings: invalid, state: { connected: true } }
    : { ok: true, settings: { ...invalid, ...request.settings } });
  assert.match(options.nodes.get("late-limit").validationMessage, /cannot both be zero/u);
  await options.nodes.get("settings-form").trigger("submit");
  assert.equal(options.requests.length, 1);
  options.nodes.get("lead-time").value = "1";
  await options.nodes.get("lead-time").trigger("input");
  assert.equal(options.nodes.get("late-limit").validationMessage, "");
  options.nodes.get("lead-time").value = "0";
  options.nodes.get("meeting-launch-enabled").checked = false;
  await options.nodes.get("meeting-launch-enabled").trigger("input");
  await options.nodes.get("settings-form").trigger("submit");
  assert.equal(options.requests.at(-1).settings.meetingLaunchEnabled, false);
  options.nodes.get("work-end").value = options.nodes.get("work-start").value;
  await options.nodes.get("work-end").trigger("input");
  assert.match(options.nodes.get("work-end").validationMessage, /later end time/);
  const count = options.requests.length;
  await options.nodes.get("settings-form").trigger("submit");
  assert.equal(options.requests.length, count);
});

test("the free-block input accepts every whole-minute minimum supported by Calendar", () => {
  const field = read("src/options.html").match(/<input[^>]*id="free-block-minimum"[^>]*>/u)[0];
  const number = attribute => Number(field.match(new RegExp(attribute + '="([0-9]+)"'))[1]);
  const min = number("min"), max = number("max"), step = number("step");
  for (let minutes = 14; minutes <= 121; minutes++) {
    const accepted = minutes >= min && minutes <= max && (minutes - min) % step === 0;
    const saved = Settings.normalizeSettings({ minimumFreeBlockMinutes: minutes });
    assert.equal(accepted, saved.minimumFreeBlockMinutes === minutes, String(minutes));
  }
});

test("all static UI messages exist in English and Japanese", () => {
  const english = JSON.parse(read("_locales/en/messages.json"));
  const japanese = JSON.parse(read("_locales/ja/messages.json"));
  const keys = new Set([
    ...messageKeys(read("src/popup.html")),
    ...messageKeys(read("src/options.html")),
    ...messageKeys(read("src/chooser.html"))
  ]);

  keys.forEach((key) => {
    assert.equal(Boolean(english[key] && english[key].message), true, `Missing English ${key}`);
    assert.equal(Boolean(japanese[key] && japanese[key].message), true, `Missing Japanese ${key}`);
  });
});

test("all dynamic UI and notification messages exist in English and Japanese", () => {
  const english = JSON.parse(read("_locales/en/messages.json"));
  const japanese = JSON.parse(read("_locales/ja/messages.json"));
  const sources = [
    read("src/popup.js"),
    read("src/options.js"),
    read("src/chooser.js"),
    read("src/background.js")
  ].join("\n");
  const keys = new Set([
    ...[...sources.matchAll(/\bt\("([^"]+)"/gu)].map((match) => match[1]),
    ...[...sources.matchAll(/\bmessage\("([^"]+)"/gu)].map((match) => match[1])
  ]);

  keys.forEach((key) => {
    assert.equal(Boolean(english[key] && english[key].message), true, `Missing English ${key}`);
    assert.equal(Boolean(japanese[key] && japanese[key].message), true, `Missing Japanese ${key}`);
  });
});

test("extension pages load only local scripts and styles", () => {
  for (const file of ["src/popup.html", "src/options.html", "src/chooser.html"]) {
    const html = read(file);
    assert.doesNotMatch(html, /<(?:script|link)[^>]+(?:src|href)="https?:/u);
    const scripts = [...html.matchAll(/<script([^>]*)>[\s\S]*?<\/script>/gu)];
    assert.equal(scripts.every((match) => /\bsrc="[^"]+"/u.test(match[1])), true);
    assert.match(html, /i18n\.js/u);
  }
});
