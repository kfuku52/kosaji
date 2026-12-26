"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const CalendarApi = require("../src/calendar-api.js");
const Core = require("../src/core.js");
const Settings = require("../src/settings.js");
const { placeholderClientId } = require("../scripts/build-extension.js");

const root = path.resolve(__dirname, "..");
const backgroundSource = fs.readFileSync(path.join(root, "src/background.js"), "utf8");

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function futureEvent(overrides = {}) {
  const start = new Date(Date.now() + (30 * 60_000));
  const end = new Date(start.getTime() + (30 * 60_000));
  return {
    id: "event-1",
    status: "confirmed",
    summary: "Kosaji background test",
    start: { dateTime: start.toISOString() },
    end: { dateTime: end.toISOString() },
    organizer: { self: true },
    conferenceData: {
      entryPoints: [{
        entryPointType: "video",
        uri: "https://zoom.us/j/123456789"
      }]
    },
    ...overrides
  };
}

async function createHarness(options = {}) {
  const listeners = {};
  const alarms = new Map();
  const tabs = [];
  const notifications = new Map();
  const getEventCalls = [];
  const callLog = [];
  let badgeText;
  let localState = options.localState === undefined
    ? undefined
    : structuredClone(options.localState);
  let syncSettings = { ...Settings.DEFAULT_SETTINGS, ...(options.syncSettings || {}) };
  let getEventGate = options.getEventGate || null;
  let tabCreateFailures = Number(options.tabCreateFailures) || 0;
  let failClaimSave = Boolean(options.failClaimSave);
  let failStateSave = false;
  let alarmGetFailures = 0;
  let alarmCreateFailures = 0;
  let listRequestCount = 0;
  let listedEvents = options.listedEvents || [];
  const eventById = new Map(
    Object.entries(options.eventById || {}).map(([id, event]) => [id, event])
  );

  function eventApiResponse(payload, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() {
        return payload;
      }
    };
  }

  const chrome = {
    action: {
      async setBadgeBackgroundColor() {},
      async setBadgeText({ text }) { badgeText = text; }
    },
    alarms: {
      clear(name, callback) {
        if (options.badAlarmClear === name) return callback(undefined);
        if (options.alarmClearFailure === name) {
          chrome.runtime.lastError = { message: "Alarm clear failed" };
          callback(false);
          chrome.runtime.lastError = null;
          return;
        }
        const existed = alarms.delete(name);
        if (callback) {
          callback(existed);
        }
      },
      create(name, details) {
        if (alarmCreateFailures > 0) {
          alarmCreateFailures -= 1;
          throw new Error("Alarm creation failed");
        }
        alarms.set(name, { name, scheduledTime: details.when, ...details });
      },
      getAll(callback) {
        if (options.badAlarmList) return callback(options.badAlarmList);
        if (alarmGetFailures > 0) {
          alarmGetFailures -= 1;
          chrome.runtime.lastError = { message: "Alarm read failed" };
          callback();
          chrome.runtime.lastError = null;
          return;
        }
        callback([...alarms.values()]);
      },
      onAlarm: {
        addListener(listener) {
          listeners.alarm = listener;
        }
      }
    },
    i18n: {
      getMessage() {
        return "";
      }
    },
    identity: {
      clearAllCachedAuthTokens(callback) {
        options.onClearTokens?.();
        if (options.clearTokensFailure) chrome.runtime.lastError = { message: "Token cleanup failed" };
        callback();
        chrome.runtime.lastError = null;
      },
      getAuthToken(details, callback) {
        if (options.getToken) return options.getToken(details, callback);
        callback("test-token");
      },
      removeCachedAuthToken(_details, callback) {
        callback();
      }
    },
    notifications: {
      async getAll() {
        if (options.badNotificationList) return options.badNotificationList;
        return Object.fromEntries([...notifications.keys()].map(id => [id, true]));
      },
      clear(id, callback) {
        if (options.badNotificationClear === id) return callback("private");
        if (options.notificationClearFailure === id) {
          chrome.runtime.lastError = { message: "Notification cleanup failed" };
          callback(false);
          chrome.runtime.lastError = null;
          return;
        }
        const existed = notifications.delete(id);
        if (callback) {
          callback(existed);
        }
      },
      create(id, details, callback) {
        notifications.set(id, details);
        callback(id);
      },
      onButtonClicked: {
        addListener(listener) {
          listeners.notificationButton = listener;
        }
      },
      onClicked: {
        addListener(listener) {
          listeners.notification = listener;
        }
      }
    },
    runtime: {
      lastError: null,
      getManifest() {
        return { version: "0.1.5", oauth2: {
          client_id: options.clientId ?? "123456789012-abcdefghijklmnop.apps.googleusercontent.com"
        } };
      },
      getURL(value) {
        return `chrome-extension://test/${value}`;
      },
      onInstalled: {
        addListener(listener) {
          listeners.installed = listener;
        }
      },
      onMessage: {
        addListener(listener) {
          listeners.message = listener;
        }
      },
      onStartup: {
        addListener(listener) {
          listeners.startup = listener;
        }
      }
    },
    storage: {
      local: {
        get(key, callback) {
          callback({ [key]: localState === undefined ? undefined : structuredClone(localState) });
        },
        set(values, callback) {
          const nextState = values.kosajiCalendarState;
          if (failStateSave || (failClaimSave && Object.keys(nextState.launchClaims || {}).length)) {
            failClaimSave = false;
            failStateSave = false;
            chrome.runtime.lastError = { message: "Local storage write failed" };
            callback();
            chrome.runtime.lastError = null;
            return;
          }
          localState = structuredClone(nextState);
          callLog.push({
            type: "state_save",
            launchClaims: Object.keys(localState.launchClaims || {}),
            openedKeys: [...(localState.openedKeys || [])]
          });
          if (options.onClaimSave && Object.keys(localState.launchClaims || {}).length) options.onClaimSave();
          options.onStateSave?.();
          callback();
        }
      },
      onChanged: {
        addListener(listener) {
          listeners.storage = listener;
        }
      },
      sync: {
        get(key, callback) {
          callback({ [key]: structuredClone(syncSettings) });
        },
        set(values, callback) {
          syncSettings = structuredClone(values[Settings.STORAGE_KEY]);
          callback();
        }
      }
    },
    tabs: {
      onRemoved: { addListener(listener) { listeners.tabRemoved = listener; } },
      async create(details) {
        callLog.push({ type: "tab_create", url: details.url });
        if (tabCreateFailures > 0) {
          tabCreateFailures -= 1;
          throw new Error("Tab creation failed");
        }
        tabs.push(details);
        if (options.failSaveAfterTabCreate) failStateSave = true;
        return { id: tabs.length };
      }
    }
  };

  async function fetchFn(value, { signal }) {
    const url = new URL(value);
    const eventMatch = url.pathname.match(/\/events\/([^/]+)$/u);
    if (!eventMatch) {
      listRequestCount += 1;
      if (options.onListRequest) await options.onListRequest(url, signal);
      if (Number(options.listFailureStatus)) {
        return eventApiResponse(
          { error: { code: Number(options.listFailureStatus) } },
          Number(options.listFailureStatus)
        );
      }
      return eventApiResponse(options.listPage ? options.listPage(url) : { items: listedEvents });
    }

    const eventId = decodeURIComponent(eventMatch[1]);
    getEventCalls.push(eventId);
    if (options.getFailureStatus) return eventApiResponse({}, options.getFailureStatus);
    if (getEventGate) {
      await getEventGate.promise;
    }
    const event = eventById.get(eventId);
    return event
      ? eventApiResponse(event)
      : eventApiResponse({ error: { code: 404 } }, 404);
  }

  class HarnessDate extends Date {
    constructor(...args) { super(...(args.length ? args : [HarnessDate.now()])); }
    static now() { return options.nowMs === undefined ? Date.now() : options.nowMs; }
  }
  const context = vm.createContext({
    AbortController,
    Date: HarnessDate,
    URL,
    URLSearchParams,
    chrome,
    fetch: fetchFn,
    importScripts() {},
    KosajiCalendarApi: CalendarApi,
    KosajiCalendarCore: Core,
    KosajiCalendarSettings: Settings,
    clearTimeout,
    setTimeout
  });
  vm.runInContext(
    `${backgroundSource}
globalThis.__kosajiTest = {
  createAlarm,
  getAllAlarms,
  loadState,
  saveState,
  waitForIdle: () => operationQueue
};`,
    context,
    { filename: "background.js" }
  );
  await context.__kosajiTest.waitForIdle();

  return {
    alarms,
    chrome,
    get badgeText() { return badgeText; },
    failNextStateSave() { failStateSave = true; },
    setCalendarEvents(events) {
      listedEvents = events;
      eventById.clear();
      for (const event of events) eventById.set(event.id, event);
    },
    changeSyncedSettings(patch) {
      syncSettings = { ...syncSettings, ...patch };
      listeners.storage({ [Settings.STORAGE_KEY]: { newValue: structuredClone(syncSettings) } }, "sync");
      return context.__kosajiTest.waitForIdle();
    },
    async clickNotificationButton(id, index) { listeners.notificationButton(id, index); await context.__kosajiTest.waitForIdle(); },
    failNextAlarmRead() { alarmGetFailures += 1; },
    failNextAlarmCreation() { alarmCreateFailures += 1; },
    callLog,
    getEventCalls,
    get listRequestCount() {
      return listRequestCount;
    },
    notifications,
    tabs,
    async closeTab(tabId) {
      tabs.splice(tabId - 1, 1);
      listeners.tabRemoved(tabId);
      await context.__kosajiTest.waitForIdle();
    },
    async fireAlarm(name, scheduledTime = alarms.get(name)?.when) {
      listeners.alarm({ name, scheduledTime });
      await context.__kosajiTest.waitForIdle();
    },
    async startup() {
      listeners.startup();
      await context.__kosajiTest.waitForIdle();
    },
    async getState() {
      return context.__kosajiTest.loadState();
    },
    replaceStoredState(value) {
      localState = structuredClone(value);
    },
    async probeAlarmCreation() {
      alarmCreateFailures += 1;
      return context.__kosajiTest.createAlarm("kosaji.test.failure", { when: Date.now() });
    },
    async probeAlarmRead() {
      alarmGetFailures += 1;
      return context.__kosajiTest.getAllAlarms();
    },
    async clickNotification(id, times = 1) {
      for (let index = 0; index < times; index += 1) {
        listeners.notification(id);
      }
      await context.__kosajiTest.waitForIdle();
    },
    releaseGetEventGate() {
      if (getEventGate) {
        getEventGate.resolve();
        getEventGate = null;
      }
    },
    send(message) {
      return new Promise((resolve) => {
        listeners.message(message, {}, resolve);
      });
    },
    async setState(state) {
      await context.__kosajiTest.saveState(state);
    },
    waitForIdle() {
      return context.__kosajiTest.waitForIdle();
    }
  };
}

test("a build without OAuth shows setup and never requests a token, even with a connected cache", async () => {
  const configured = await createHarness({ listedEvents: [futureEvent()] });
  const cache = await configured.getState();
  assert.equal(cache.connected, true);
  for (const clientId of [placeholderClientId, ""]) {
    let calls = 0;
    const harness = await createHarness({
      clientId, localState: cache,
      getToken(_details, callback) { calls++; callback("test-token"); }
    });
    await harness.fireAlarm("kosaji.calendar.sync");
    const dashboard = await harness.send({ type: "kosaji.getDashboard" });
    assert.equal(dashboard.setupRequired, true);
    assert.equal(dashboard.connected, false);
    assert.equal(dashboard.deck.events.length, 0);
    const options = await harness.send({ type: "kosaji.getSettings" });
    assert.equal(options.setupRequired, true);
    assert.equal(options.state.connected, false);
    const result = await harness.send({ type: "kosaji.authorize" });
    assert.equal(result.code, "OAUTH_NOT_CONFIGURED");
    assert.match(result.message, /OAuth/);
    assert.equal(calls, 0);
    assert.equal(harness.listRequestCount, 0);
    const rebuilt = await createHarness({ localState: await harness.getState() });
    const connected = await rebuilt.send({ type: "kosaji.authorize" });
    assert.equal(connected.setupRequired, false);
    assert.equal(connected.connected, true);
  }
});

test("manual selection suppresses simultaneous automatic launches across refresh and restart", async () => {
  const first = futureEvent({ id: "manual-a" });
  const second = { ...first, id: "manual-b" };
  const events = [first, second];
  const options = { listedEvents: events, eventById: Object.fromEntries(events.map(event => [event.id, event])) };
  const harness = await createHarness(options);
  const records = Object.values((await harness.getState()).scheduled);
  const chosen = records.find(record => record.eventId === first.id);
  const sibling = records.find(record => record.eventId === second.id);
  assert.equal((await harness.send({ type: "kosaji.openNow", eventId: chosen.eventId, startMs: chosen.startMs })).ok, true);
  await harness.fireAlarm(sibling.alarmName);
  assert.equal(harness.tabs.length, 1);
  assert.ok((await harness.getState()).skippedKeys.includes(sibling.key));
  await harness.fireAlarm("kosaji.calendar.sync");
  const restarted = await createHarness({ ...options, localState: await harness.getState() });
  await restarted.fireAlarm(sibling.alarmName);
  assert.equal(Object.keys((await restarted.getState()).scheduled).length, 0);
  assert.equal(restarted.tabs.length, 0);
});

test("failed manual selection preserves its sibling alarm and retry state", async () => {
  const first = futureEvent({ id: "manual-fail-a" });
  const second = { ...first, id: "manual-fail-b" };
  const harness = await createHarness({ listedEvents: [first, second], eventById: { [first.id]: first, [second.id]: second }, tabCreateFailures: 1 });
  const before = await harness.getState();
  const chosen = Object.values(before.scheduled).find(record => record.eventId === first.id);
  const response = await harness.send({ type: "kosaji.openNow", eventId: first.id, startMs: chosen.startMs });
  assert.equal(response.ok, false);
  const after = await harness.getState();
  assert.deepEqual(after.skippedKeys, before.skippedKeys);
  assert.deepEqual(after.scheduled, before.scheduled);
  assert.equal(Object.keys(after.launchClaims).length, 0);
  assert.equal(harness.alarms.size, 3);
});

test("manual completion failure retains both its durable claim and sibling suppression", async () => {
  const first = futureEvent({ id: "manual-save-a" });
  const second = { ...first, id: "manual-save-b" };
  const events = { listedEvents: [first, second], eventById: { [first.id]: first, [second.id]: second } };
  const harness = await createHarness({ ...events, failSaveAfterTabCreate: true });
  const records = Object.values((await harness.getState()).scheduled);
  const chosen = records.find(record => record.eventId === first.id);
  const sibling = records.find(record => record.eventId === second.id);
  const response = await harness.send({ type: "kosaji.openNow", eventId: first.id, startMs: chosen.startMs });
  assert.equal(response.ok, false);
  assert.equal(response.code, "JOIN_UNCONFIRMED");
  assert.match(response.message, /opened the meeting tab.*check your tabs/i);
  assert.equal(harness.tabs.length, 1);
  const saved = await harness.getState();
  assert.ok(saved.launchClaims[chosen.key]);
  assert.ok(saved.skippedKeys.includes(sibling.key));
  const restarted = await createHarness({ ...events, localState: saved });
  await restarted.fireAlarm(sibling.alarmName);
  assert.equal(restarted.tabs.length, 0);
  assert.equal(Object.keys((await restarted.getState()).scheduled).length, 0);
});

test("disconnect leaves a durable retry when alarm, notification or token cleanup fails", async () => {
  for (const failure of ["alarms", "notifications", "tokens"]) {
    const event = futureEvent();
    const options = { listedEvents: [event], eventById: { [event.id]: event } };
    const harness = await createHarness(options);
    const alarm = Object.keys((await harness.getState()).scheduled)[0];
    harness.notifications.set("kosaji.conflict.100", {});
    harness.notifications.set("kosaji.change.123", {});
    harness.notifications.set("other", {});
    if (failure === "alarms") harness.failNextAlarmRead();
    else if (failure === "notifications") options.notificationClearFailure = "kosaji.conflict.100";
    else options.clearTokensFailure = true;
    const result = await harness.send({ type: "kosaji.disconnect" });
    assert.equal(result.ok, false);
    assert.equal(result.code, "DISCONNECT_CLEANUP_PENDING");
    assert.equal((await harness.getState()).authorizationDisabled, true);
    assert.deepEqual([...harness.notifications.keys()], failure === "notifications" ? ["kosaji.conflict.100", "other"] : ["other"]);
    if (failure !== "alarms") assert.equal(harness.alarms.has(alarm), false);
    assert.equal(harness.alarms.has("kosaji.calendar.sync"), true);
    await harness.fireAlarm(alarm);
    await harness.fireAlarm("kosaji.calendar.sync");
    assert.equal(harness.tabs.length, 0);
    assert.equal((await harness.getState()).connected, false);
    assert.equal((await harness.getState()).disconnectPending, true);
    const restarted = await createHarness({ localState: await harness.getState() });
    assert.equal((await restarted.send({ type: "kosaji.getSettings" })).state.disconnectPending, true);
    assert.equal(restarted.listRequestCount, 0);

    options.clearTokensFailure = false;
    options.notificationClearFailure = "";
    assert.equal((await harness.send({ type: "kosaji.disconnect" })).ok, true);
    assert.deepEqual([...harness.notifications.keys()], ["other"]);
    assert.equal(harness.alarms.has(alarm), false);
    assert.equal((await harness.getState()).disconnectPending, false);
    assert.equal((await harness.getState()).authorizationDisabled, true);
  }
});

test("disconnect keeps a cleanup retry for unconfirmed Chrome listings and removals", async () => {
  for (const failure of [
    { badAlarmList: {} }, { badAlarmList: [{ name: 7 }] }, { badAlarmList: [null] },
    { badAlarmList: [{ name: "same" }, { name: "same" }] },
    { badAlarmClear: true }, { badNotificationList: [] }, { badNotificationList: "private" },
    { badNotificationClear: "kosaji.conflict.100" }
  ]) {
    const options = { listedEvents: [futureEvent()] };
    const harness = await createHarness(options);
    const [name] = Object.keys((await harness.getState()).scheduled);
    harness.notifications.set("kosaji.conflict.100", {});
    Object.assign(options, failure);
    if (options.badAlarmClear) options.badAlarmClear = name;
    const result = await harness.send({ type: "kosaji.disconnect" });
    assert.equal(result.code, "DISCONNECT_CLEANUP_PENDING", JSON.stringify(failure));
    assert.doesNotMatch(JSON.stringify(result), /private/);
    assert.equal((await harness.getState()).disconnectPending, true);
    for (const key of Object.keys(failure)) delete options[key];
    assert.equal((await harness.send({ type: "kosaji.disconnect" })).ok, true);
    assert.equal((await harness.getState()).disconnectPending, false);
    assert.equal(harness.alarms.has(name), false);
    assert.equal(harness.notifications.size, 0);
  }
});

test("missing notification replies cannot strand a saved choice or block a disconnect retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = futureEvent(), second = { ...first, id: "second" };
  const h = await createHarness({ listedEvents: [first, second], eventById: { [first.id]: first } });
  const [name] = Object.keys((await h.getState()).scheduled);
  const api = h.chrome.notifications;
  for (const method of ["create", "getAll", "clear"]) {
    const original = api[method], started = deferred();
    api[method] = (...args) => {
      started.resolve();
      if (method === "create") return original(args[0], args[1], () => {});
      return new Promise(() => {});
    };
    const prompt = method === "create";
    const pending = prompt ? h.fireAlarm(name) : h.send({ type: "kosaji.disconnect" });
    await started.promise;
    const settings = h.send({ type: "kosaji.getSettings" });
    t.mock.timers.tick(8_000);
    const result = await Promise.race([settings, new Promise(resolve => setImmediate(resolve))]);
    assert.equal(result?.ok, true, method);
    if (prompt) {
      assert.equal(result.state.pendingChoice.records.length, 2);
      assert.equal(h.notifications.size, 1);
    } else {
      assert.equal((await pending).code, "DISCONNECT_CLEANUP_PENDING");
      assert.equal(result.state.disconnectPending, true);
    }
    api[method] = original;
  }
  assert.equal((await h.send({ type: "kosaji.disconnect" })).ok, true);
  assert.equal(h.notifications.size, 0);
  assert.equal(h.tabs.length, 0);
});

test("a stalled badge cannot delay disconnect indefinitely or overwrite the reconnected badge", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const method of ["setBadgeBackgroundColor", "setBadgeText"]) {
    const h = await createHarness();
    const started = deferred(), late = deferred();
    const action = h.chrome.action;
    const original = action[method];
    action[method] = () => {
      action[method] = original;
      started.resolve();
      return late.promise;
    };
    const pending = h.send({ type: "kosaji.disconnect" });
    await started.promise;
    // Allow parallel token and alarm cleanup to settle before expiring the badge.
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(8_000);
    const result = await Promise.race([pending, new Promise(resolve => setImmediate(resolve))]);
    assert.equal(result?.ok, true);
    assert.equal(result.connected, false);
    assert.equal((await h.send({ type: "kosaji.authorize" })).connected, true);
    late.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.badgeText, "");
  }
});

test("initial disconnect storage failure never reports that background access was stopped", async () => {
  const harness = await createHarness({ listedEvents: [futureEvent()] });
  harness.failNextStateSave();
  const response = await harness.send({ type: "kosaji.disconnect" });
  assert.equal(response.ok, false);
  assert.notEqual(response.code, "DISCONNECT_CLEANUP_PENDING");
  assert.equal((await harness.getState()).connected, true);
  assert.equal((await harness.getState()).disconnectPending, false);
});

test("a failed explicit reconnect cannot silently re-enable background synchronization", async () => {
  const options = { listedEvents: [futureEvent()] };
  const harness = await createHarness(options);
  assert.equal((await harness.send({ type: "kosaji.disconnect" })).ok, true);
  options.listFailureStatus = 403;
  assert.equal((await harness.send({ type: "kosaji.authorize" })).ok, false);
  options.listFailureStatus = 0;
  const calls = harness.listRequestCount;
  await harness.fireAlarm("kosaji.calendar.sync");
  assert.equal(harness.listRequestCount, calls);
  const state = await harness.getState();
  assert.equal(state.authorizationDisabled, true);
  assert.equal(state.events.length, 0);
  const restarted = await createHarness({ ...options, localState: state });
  assert.equal(restarted.listRequestCount, 0);
  assert.equal((await restarted.send({ type: "kosaji.authorize" })).connected, true);
  assert.equal((await restarted.getState()).events.length, 1);
});

test("a failure after fetching events during reconnect cannot restore private data or scheduled launches", async () => {
  for (const fail of ["failNextAlarmRead", "failNextAlarmCreation", "failNextStateSave"]) {
    const event = futureEvent({ summary: "Private meeting" });
    const options = { listedEvents: [event], eventById: { [event.id]: event } };
    const harness = await createHarness(options);
    const alarm = Object.keys((await harness.getState()).scheduled)[0];
    assert.equal((await harness.send({ type: "kosaji.disconnect" })).ok, true);
    harness[fail]();
    assert.equal((await harness.send({ type: "kosaji.authorize" })).ok, false);
    const state = await harness.getState();
    assert.equal(state.authorizationDisabled, true, fail);
    assert.equal(state.connected, false);
    assert.equal(state.lastSyncAt, null);
    assert.doesNotMatch(JSON.stringify(state), /Private meeting|zoom\.us/);
    assert.equal(harness.alarms.has(alarm), false);
    const calls = harness.listRequestCount;
    await harness.fireAlarm(alarm);
    await harness.fireAlarm("kosaji.calendar.sync");
    assert.equal(harness.listRequestCount, calls);
    assert.equal(harness.tabs.length, 0);
    const restarted = await createHarness({ ...options, localState: state });
    assert.equal(restarted.listRequestCount, 0);
    assert.equal((await restarted.send({ type: "kosaji.authorize" })).connected, true);
    assert.equal(restarted.alarms.has(alarm), true);
  }
});

test("alarm conflict detection uses the current Calendar group, including new meetings", async () => {
  for (const change of ["cancelled", "declined", "moved", "added"]) {
    const first = futureEvent({ id: "fresh-a" });
    const second = { ...first, id: "fresh-b" };
    const harness = await createHarness({ listedEvents: change === "added" ? [first] : [first, second], eventById: { [first.id]: first, [second.id]: second } });
    const chosen = Object.values((await harness.getState()).scheduled).find(record => record.eventId === first.id);
    const changed = change === "cancelled" ? { ...second, status: "cancelled" }
      : change === "declined" ? { ...second, attendees: [{ self: true, responseStatus: "declined" }] }
        : change === "moved" ? { ...second, start: { dateTime: new Date(chosen.startMs + 600_000).toISOString() } }
          : second;
    harness.setCalendarEvents([first, changed]);
    await harness.fireAlarm(chosen.alarmName);
    const state = await harness.getState();
    assert.equal(harness.tabs.length, change === "added" ? 0 : 1, change);
    assert.equal(state.pendingChoice ? state.pendingChoice.records.length : 0, change === "added" ? 2 : 0, change);
  }
});

test("an alarm recheck stops if the event became tentative or lost its attendee information", async () => {
  for (const change of [{ status: "tentative" }, { attendeesOmitted: true },
    { attendees: [{ self: "true", responseStatus: "declined" }] }]) {
    const event = futureEvent();
    const harness = await createHarness({ listedEvents: [event] });
    const [alarm] = Object.keys((await harness.getState()).scheduled);
    harness.setCalendarEvents([{ ...event, ...change }]);
    await harness.fireAlarm(alarm);
    assert.deepEqual(harness.getEventCalls, [event.id]);
    assert.equal(harness.tabs.length, 0);
    assert.equal((await harness.getState()).events[0].autoOpenEligible, false);
  }
});

test("a failed alarm check cannot silently choose another meeting with the same start", async () => {
  for (const failure of ["lookup", "group"]) {
    const first = futureEvent({ id: "first" });
    const second = { ...first, id: "second" };
    const later = { ...first, id: "later", start: { dateTime: new Date(Date.parse(first.start.dateTime) + 60_000).toISOString() } };
    const options = { listedEvents: [first, second, later], eventById: { first, second, later } };
    const harness = await createHarness(options);
    const [a, b, c] = Object.values((await harness.getState()).scheduled);
    if (failure === "lookup") options.getFailureStatus = 403;
    else options.listFailureStatus = 403;
    await harness.fireAlarm(a.alarmName);
    options.getFailureStatus = options.listFailureStatus = 0;
    await harness.fireAlarm(b.alarmName);
    assert.equal(harness.tabs.length, 0, failure);
    assert.equal(harness.alarms.has(b.alarmName), false);
    const state = await harness.getState();
    assert.deepEqual(Object.keys(state.scheduled), [c.alarmName]);
    assert.ok(state.skippedKeys.includes(a.key));
    assert.ok(state.skippedKeys.includes(b.key));
    assert.equal(harness.notifications.size, 1);
    const restart = await createHarness({ ...options, localState: state });
    assert.deepEqual(Object.keys((await restart.getState()).scheduled), [c.alarmName]);
    assert.equal((await restart.send({ type: "kosaji.openNow", eventId: b.eventId, startMs: b.startMs })).ok, true);
    assert.equal(restart.tabs.length, 1);
  }
});

test("an alarm cleanup error cannot hide lost authorization or leave another candidate armed", async () => {
  const first = futureEvent({ id: "first" });
  const second = { ...first, id: "second" };
  const options = { listedEvents: [first, second], eventById: { first, second } };
  const harness = await createHarness(options);
  const [a, b] = Object.values((await harness.getState()).scheduled);
  options.alarmClearFailure = a.alarmName;
  options.getFailureStatus = 401;
  await harness.fireAlarm(a.alarmName);
  const state = await harness.getState();
  assert.equal(state.connected, false);
  assert.equal(harness.badgeText, "?");
  assert.equal(harness.notifications.size, 1);
  assert.deepEqual(Object.keys(state.scheduled), []);
  assert.equal(harness.alarms.has(b.alarmName), false);
  assert.equal(state.diagnostics.at(-1).outcome, "cleanup_failed");
  options.getFailureStatus = 0;
  await harness.fireAlarm(a.alarmName);
  assert.equal(harness.tabs.length, 0);
});

test("a saved chooser is still announced if a superseded Chrome alarm cannot be removed", async () => {
  const first = futureEvent({ id: "first" });
  const second = { ...first, id: "second" };
  const options = { listedEvents: [first, second], eventById: { first, second } };
  const harness = await createHarness(options);
  const [a, b] = Object.values((await harness.getState()).scheduled);
  options.alarmClearFailure = a.alarmName;
  await harness.fireAlarm(a.alarmName);
  assert.equal(harness.notifications.size, 1);
  assert.equal(harness.alarms.has(b.alarmName), false);
  const choice = (await harness.getState()).pendingChoice;
  const join = await harness.send({ type: "kosaji.openChoice", key: a.key, choiceId: choice.id });
  assert.equal(join.ok, true);
  assert.equal(harness.notifications.size, 0);
  await harness.fireAlarm(a.alarmName);
  assert.equal(harness.tabs.length, 1);
  options.alarmClearFailure = null;
  await harness.fireAlarm("kosaji.calendar.sync");
  assert.equal(harness.alarms.has(a.alarmName), false);
});

test("a manual join remains committed when a sibling alarm cannot be cleared", async () => {
  const first = futureEvent({ id: "first" });
  const second = { ...first, id: "second" };
  const options = { listedEvents: [first, second], eventById: { first, second } };
  const harness = await createHarness(options);
  const [a, b] = Object.values((await harness.getState()).scheduled);
  options.alarmClearFailure = b.alarmName;
  const response = await harness.send({ type: "kosaji.openNow", eventId: a.eventId, startMs: a.startMs });
  assert.equal(response.ok, true);
  const state = await harness.getState();
  assert.deepEqual(Object.keys(state.scheduled), []);
  assert.ok(state.openedKeys.includes(a.key));
  assert.ok(state.skippedKeys.includes(b.key));
  await harness.fireAlarm(b.alarmName);
  assert.equal(harness.tabs.length, 1);
});

test("a failed conflict-group recheck never opens an automatic meeting", async () => {
  const event = futureEvent();
  const options = { listedEvents: [event], eventById: { [event.id]: event } };
  const harness = await createHarness(options);
  const alarm = Object.keys((await harness.getState()).scheduled)[0];
  options.listFailureStatus = 403;
  await harness.fireAlarm(alarm);
  assert.equal(harness.tabs.length, 0);
  assert.equal((await harness.getState()).diagnostics.at(-1).outcome, "recheck_failed");
});

async function assertInvalidPagePreservesSchedule(laterPage) {
  const first = futureEvent({ id: "first" });
  const second = { ...first, id: "second" };
  const options = { listedEvents: [first, second], eventById: { first, second } };
  const harness = await createHarness(options);
  const original = await harness.getState();
  options.listPage = url => url.searchParams.has("pageToken")
    ? laterPage(first) : { items: [first], nextPageToken: "more" };
  const refresh = await harness.send({ type: "kosaji.refresh" });
  assert.equal(refresh.code, "CALENDAR_INVALID_RESPONSE");
  const after = await harness.getState();
  assert.deepEqual(after.events, original.events);
  assert.deepEqual(after.scheduled, original.scheduled);
  assert.equal(after.lastSyncAt, original.lastSyncAt);
  const record = Object.values(original.scheduled).find(item => item.eventId === first.id);
  await harness.fireAlarm(record.alarmName);
  assert.equal(harness.tabs.length, 0);
  const failure = (await harness.getState()).diagnostics.at(-1);
  assert.equal(failure.outcome, "recheck_failed");
  assert.equal(failure.code, "CALENDAR_INVALID_RESPONSE");
}

test("an incomplete page cannot replace saved events or hide a simultaneous meeting at launch", () =>
  assertInvalidPagePreservesSchedule(() => ({ items: "invalid" })));

test("an event-level error cannot hide a simultaneous meeting at launch", () =>
  assertInvalidPagePreservesSchedule(() => ({ items: [{ id: "second", error: { code: 403 } }] })));

test("losing a timed event during normalization cannot publish a partial schedule or select its sibling", async () => {
  for (const patch of [
    { end: undefined },
    { status: "unrecognized" },
    { start: { dateTime: "2026-03-08T02:30:00" } },
    { start: { date: "2026-03-08" } },
    { end: { dateTime: "invalid" } },
    { end: { dateTime: "2020-01-01T00:00:00Z" } }
  ]) {
    await assertInvalidPagePreservesSchedule(first => ({ items: [{ ...first, id: "second", ...patch }] }));
  }
});

test("a cancelled stub or all-day event does not invalidate a complete meeting list", async () => {
  const first = futureEvent();
  const listedEvents = [
    first,
    { id: "cancelled", status: "cancelled" },
    { id: "holiday", start: { date: "2026-01-01" }, end: { date: "2026-01-02" } }
  ];
  const harness = await createHarness({ listedEvents, eventById: { [first.id]: first } });
  const state = await harness.getState();
  assert.equal(state.events.length, 1);
  await harness.fireAlarm(Object.keys(state.scheduled)[0]);
  assert.equal(harness.tabs.length, 1);
});

test("conflicting versions of one event preserve the schedule and block automatic launch", () =>
  assertInvalidPagePreservesSchedule(first => ({ items: [{ ...first, description: "https://zoom.us/j/987654321" }] })));

test("conflict-group network latency cannot extend the strict late deadline", async () => {
  const start = Date.now() + 60_000;
  const event = futureEvent({ start: { dateTime: new Date(start).toISOString() } });
  const options = { nowMs: start - 1_000, listedEvents: [event], eventById: { [event.id]: event }, syncSettings: { maximumLateMinutes: 0 } };
  const harness = await createHarness(options);
  const alarm = Object.keys((await harness.getState()).scheduled)[0];
  options.onListRequest = url => {
    assert.equal(Date.parse(url.searchParams.get("timeMin")), start);
    assert.equal(Date.parse(url.searchParams.get("timeMax")), start + 60_000);
    options.nowMs = start + 1;
  };
  await harness.fireAlarm(alarm);
  assert.equal(harness.tabs.length, 0);
  assert.equal((await harness.getState()).diagnostics.at(-1).outcome, "stale_after_recheck");
});

test("claim-storage latency cannot extend an automatic launch deadline", async () => {
  const start = Date.now() + 60_000;
  const event = futureEvent({ start: { dateTime: new Date(start).toISOString() } });
  const options = { nowMs: start - 1_000, listedEvents: [event], eventById: { [event.id]: event }, syncSettings: { maximumLateMinutes: 0 } };
  const harness = await createHarness(options);
  const alarm = Object.keys((await harness.getState()).scheduled)[0];
  options.onClaimSave = () => { options.nowMs = start + 1; };
  await harness.fireAlarm(alarm);
  assert.equal(harness.tabs.length, 0);
  assert.equal((await harness.getState()).diagnostics.at(-1).outcome, "stale_after_recheck");
  assert.equal(Object.keys((await harness.getState()).launchClaims).length, 0);
});

test("overdue popup and chooser requests cannot open tabs after queueing or saving a launch claim", async () => {
  for (const choose of [false, true]) {
    const first = futureEvent();
    const second = { ...first, id: "event-2" };
    const options = { nowMs: Date.now(), listedEvents: [first, second], eventById: { [first.id]: first, [second.id]: second } };
    const harness = await createHarness(options);
    const record = Object.values((await harness.getState()).scheduled).find(item => item.eventId === first.id);
    if (choose) await harness.fireAlarm(record.alarmName);
    const before = await harness.getState();
    const action = choose
      ? { type: "kosaji.openChoice", key: record.key, choiceId: String(record.startMs) }
      : { type: "kosaji.openNow", eventId: first.id, startMs: record.startMs };
    const checks = harness.getEventCalls.length;
    for (const launchDeadlineMs of [options.nowMs, null, String(options.nowMs + 60_000)]) {
      assert.equal((await harness.send({ ...action, launchDeadlineMs })).code, "LAUNCH_CANCELLED");
      assert.equal((await harness.send({ type: "kosaji.testZoom", launchDeadlineMs })).code, "LAUNCH_CANCELLED");
    }
    assert.equal(harness.getEventCalls.length, checks);
    const launchDeadlineMs = options.nowMs + 60_000;
    options.onClaimSave = () => { options.nowMs = launchDeadlineMs; };
    assert.equal((await harness.send({ ...action, launchDeadlineMs })).code, "LAUNCH_CANCELLED");
    assert.equal(harness.tabs.length, 0);
    const after = await harness.getState();
    for (const key of ["launchClaims", "openedKeys", "skippedKeys", "pendingChoices", "scheduled"]) {
      assert.deepEqual(after[key], before[key], key);
    }
    assert.equal((await harness.send({ ...action, launchDeadlineMs: options.nowMs + 60_000 })).ok, true);
    assert.equal(harness.tabs.length, 1);
  }
});

test("a manual meeting ending while its launch claim is saved leaves other choices and alarms intact", async () => {
  for (const choose of [false, true]) {
    const first = futureEvent();
    const second = { ...first, id: "event-2", end: { dateTime: new Date(Date.parse(first.end.dateTime) + 60_000).toISOString() } };
    const options = { listedEvents: [first, second], eventById: { [first.id]: first, [second.id]: second } };
    const harness = await createHarness(options);
    const record = Object.values((await harness.getState()).scheduled).find(item => item.eventId === first.id);
    if (choose) await harness.fireAlarm(record.alarmName);
    const before = await harness.getState();
    const alarms = [...harness.alarms];
    options.onClaimSave = () => { options.nowMs = Date.parse(first.end.dateTime); };
    const result = await harness.send(choose
      ? { type: "kosaji.openChoice", key: record.key, choiceId: String(record.startMs) }
      : { type: "kosaji.openNow", eventId: first.id, startMs: record.startMs });
    assert.equal(result.code, "MEETING_CHANGED");
    assert.equal(harness.tabs.length, 0);
    const after = await harness.getState();
    for (const key of ["launchClaims", "openedKeys", "skippedKeys", "pendingChoices", "scheduled"]) {
      assert.deepEqual(after[key], before[key], key);
    }
    assert.deepEqual([...harness.alarms], alarms);
  }
});

test("a selected meeting changed during the group read stays closed", async () => {
  const event = futureEvent();
  const options = { listedEvents: [event], eventById: { [event.id]: event } };
  const harness = await createHarness(options);
  const alarm = Object.keys((await harness.getState()).scheduled)[0];
  options.onListRequest = () => {
    harness.setCalendarEvents([{ ...event, conferenceData: undefined, description: "https://zoom.us/j/987654321" }]);
    options.onListRequest = null;
  };
  await harness.fireAlarm(alarm);
  assert.equal(harness.tabs.length, 0);
  assert.ok((await harness.getState()).skippedKeys.length);
});

test("an alarm queued before a shorter lead time cannot launch at the old time", async () => {
  for (const failRefresh of [false, true]) {
    const event = futureEvent();
    const options = { listedEvents: [event], eventById: { [event.id]: event }, nowMs: Date.now() };
    const harness = await createHarness(options);
    const [record] = Object.values((await harness.getState()).scheduled);
    options.nowMs = record.openAtMs;
    options.listFailureStatus = failRefresh ? 403 : 0;
    await harness.changeSyncedSettings({ leadTimeMinutes: 1 });
    options.listFailureStatus = 0;
    await harness.fireAlarm(record.alarmName, record.openAtMs);
    assert.equal(harness.tabs.length, 0);
    assert.deepEqual(harness.getEventCalls, []);
    const updatedTime = record.startMs - 60_000;
    assert.equal(harness.alarms.get(record.alarmName).when, updatedTime);
    const state = await harness.getState();
    assert.equal(state.scheduled[record.alarmName].openAtMs, updatedTime);
    assert.equal(state.skippedKeys.length, 0);
    options.nowMs = updatedTime;
    await harness.fireAlarm(record.alarmName);
    assert.deepEqual(harness.getEventCalls, [event.id]);
    assert.equal(harness.tabs.length, 1);
  }
});

test("damaged synced launch controls stop a pending alarm until the user re-enables launching", async () => {
  for (const patch of [{ meetingLaunchEnabled: "false" }, { pausedUntil: "invalid" }, { leadTimeMinutes: [] }]) {
    const event = futureEvent();
    const gate = deferred();
    const h = await createHarness({ listedEvents: [event], eventById: { [event.id]: event }, getEventGate: gate });
    const [name] = Object.keys((await h.getState()).scheduled);
    const launching = h.fireAlarm(name);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.getEventCalls.length, 1);
    const changed = h.changeSyncedSettings(patch);
    h.releaseGetEventGate();
    await Promise.all([launching, changed]);
    assert.equal(h.tabs.length, 0);
    assert.deepEqual(Object.keys((await h.getState()).scheduled), []);
    const displayed = await h.send({ type: "kosaji.getSettings" });
    assert.equal(displayed.settings.meetingLaunchEnabled, false);
    const restored = await h.send({
      type: "kosaji.updateSettings", settings: { meetingLaunchEnabled: true }, expectedSettings: displayed.settings
    });
    assert.equal(restored.ok, true);
    assert.deepEqual(Object.keys(restored.state.scheduled), [name]);
  }
});

test("invalid legacy timing rejects even an already persisted alarm", async () => {
  const event = futureEvent();
  const harness = await createHarness({ listedEvents: [event], eventById: { [event.id]: event }, syncSettings: { leadTimeMinutes: 0, maximumLateMinutes: 0 } });
  const state = await harness.getState();
  const record = Core.buildAlarmRecord(Core.normalizeEvent(event, Settings.DEFAULT_SETTINGS), Settings.DEFAULT_SETTINGS);
  state.scheduled[record.alarmName] = record;
  await harness.setState(state);
  await harness.fireAlarm(record.alarmName);
  assert.equal(harness.tabs.length, 0);
  assert.equal(harness.getEventCalls.length, 0);
});

test("refresh reconciles pending choices without extending their retention", async () => {
  const first = futureEvent({ id: "refresh-choice-a" });
  const second = { ...first, id: "refresh-choice-b" };
  const harness = await createHarness({ listedEvents: [first, second], eventById: { [first.id]: first, [second.id]: second } });
  await harness.fireAlarm(Object.keys((await harness.getState()).scheduled)[0]);
  const before = (await harness.getState()).pendingChoice;
  const changed = { ...first, description: "https://zoom.us/j/987654321", conferenceData: undefined };
  harness.setCalendarEvents([changed, { ...second, status: "cancelled" }]);
  assert.equal((await harness.send({ type: "kosaji.refresh" })).ok, true);
  const choice = (await harness.getState()).pendingChoice;
  assert.equal(choice.createdAt, before.createdAt);
  assert.equal(choice.records.length, 1);
  assert.equal(choice.records[0].meetingUrl, "https://zoom.us/j/987654321");
  assert.match([...harness.notifications.values()][0].message, /One meeting remains/u);
  assert.equal(Object.keys((await harness.getState()).scheduled).length, 0);
  const request = { type: "kosaji.openChoice", choiceId: choice.id, key: choice.records[0].key };
  const stale = await harness.send({ ...request, expectedMeetingUrl: before.records[0].meetingUrl });
  assert.equal(stale.code, "MEETING_CHANGED");
  assert.equal(harness.tabs.length, 0);
  assert.equal((await harness.getState()).pendingChoice.id, choice.id);
  assert.equal((await harness.send({ ...request, expectedMeetingUrl: choice.records[0].meetingUrl })).ok, true);
  assert.equal(harness.tabs[0].url, "https://zoom.us/j/987654321");
});

test("a refreshed calendar cannot redirect a Join click from an older popup", async () => {
  const event = futureEvent();
  const harness = await createHarness({ listedEvents: [event] });
  const before = (await harness.getState()).events[0];
  const request = { type: "kosaji.openNow", eventId: event.id, startMs: before.startMs };
  const changed = { ...event, description: "https://zoom.us/j/987654321", conferenceData: undefined };
  harness.setCalendarEvents([changed]);
  await harness.fireAlarm("kosaji.calendar.sync");
  const stale = await harness.send({ ...request, expectedMeetingUrl: before.meetingUrl });
  assert.equal(stale.code, "MEETING_CHANGED");
  assert.equal(harness.tabs.length, 0);
  assert.equal((await harness.send({ ...request, expectedMeetingUrl: changed.description })).ok, true);
  assert.equal(harness.tabs[0].url, changed.description);
});

test("manual joins require review when a meeting is renamed but keeps the same time and Zoom room", async () => {
  for (const choose of [false, true]) {
    const first = futureEvent({ summary: "Original" });
    const sibling = { ...first, id: "event-2", summary: "Sibling" };
    const harness = await createHarness({ listedEvents: [first, sibling], eventById: { [first.id]: first } });
    const record = Object.values((await harness.getState()).scheduled).find(item => item.eventId === first.id);
    if (choose) await harness.fireAlarm(record.alarmName);
    const action = choose
      ? { type: "kosaji.openChoice", choiceId: String(record.startMs), key: record.key }
      : { type: "kosaji.openNow", eventId: first.id, startMs: record.startMs };
    const displayed = { ...action, expectedTitle: first.summary, expectedMeetingUrl: record.meetingUrl };
    harness.setCalendarEvents([{ ...first, summary: "Replacement" }, sibling]);
    assert.equal((await harness.send(displayed)).code, "MEETING_CHANGED");
    const checks = harness.getEventCalls.length;
    await harness.fireAlarm("kosaji.calendar.sync");
    assert.equal((await harness.send(displayed)).code, "MEETING_CHANGED");
    assert.equal(harness.getEventCalls.length, checks);
    assert.equal(harness.tabs.length, 0);
    assert.deepEqual((await harness.getState()).skippedKeys, []);
    assert.equal((await harness.send({ ...displayed, expectedTitle: "Replacement" })).ok, true);
    assert.equal(harness.tabs.length, 1);
  }
});

test("the dashboard identifies skipped and opened occurrences without changing stored events", async () => {
  const nowMs = new Date(2026, 5, 15, 9).getTime();
  const at = (id, minutes) => futureEvent({
    id, start: { dateTime: new Date(nowMs + minutes * 60_000).toISOString() },
    end: { dateTime: new Date(nowMs + (minutes + 15) * 60_000).toISOString() }
  });
  const first = at("first", 30);
  const second = at("second", 60);
  const harness = await createHarness({ nowMs, listedEvents: [first, second], eventById: { first, second } });
  const read = () => harness.send({ type: "kosaji.getDashboard" });
  const act = (type, event) => harness.send({ type, eventId: event.id, startMs: Date.parse(event.start.dateTime) });
  assert.ok(!(await read()).deck.nextEvent.autoOpenSuppressed);
  const skipped = await act("kosaji.skipOnce", first);
  assert.equal(skipped.deck.nextEvent.autoOpenSuppressed, true);
  assert.equal(skipped.deck.events[0].autoOpenSuppressed, true);
  assert.ok(!skipped.deck.events[1].autoOpenSuppressed);
  assert.equal((await read()).deck.nextEvent.autoOpenSuppressed, true);
  const opened = await act("kosaji.openNow", second);
  assert.equal(opened.deck.events[1].autoOpenSuppressed, true);
  assert.ok((await harness.getState()).events.every(event => !Object.hasOwn(event, "autoOpenSuppressed")));
  assert.equal((await act("kosaji.openNow", first)).ok, true);
  assert.equal(harness.tabs.length, 2);
  harness.setCalendarEvents([at(first.id, 45), second]);
  await harness.fireAlarm("kosaji.calendar.sync");
  assert.ok(!(await read()).deck.nextEvent.autoOpenSuppressed);
});

test("Skip once leaves a renamed or relinked meeting scheduled until reviewed", async () => {
  const event = futureEvent();
  const harness = await createHarness({ listedEvents: [event] });
  const before = (await harness.getState()).events[0];
  const request = {
    type: "kosaji.skipOnce", eventId: event.id, startMs: before.startMs,
    expectedMeetingUrl: before.meetingUrl, expectedTitle: before.title
  };
  const relinked = { ...event, description: "https://zoom.us/j/987654321", conferenceData: undefined };
  for (const changed of [{ ...event, summary: "Replacement" }, relinked]) {
    harness.setCalendarEvents([changed]);
    await harness.fireAlarm("kosaji.calendar.sync");
    assert.equal((await harness.send(request)).code, "MEETING_CHANGED");
    assert.equal((await harness.getState()).skippedKeys.length, 0);
    assert.equal(harness.alarms.has(Core.alarmName(before)), true);
  }
  assert.equal((await harness.send({ ...request, expectedMeetingUrl: relinked.description })).ok, true);
  assert.equal(harness.alarms.has(Core.alarmName(before)), false);
});

test("an end time change requires review before a manual join or skip", async () => {
  const first = futureEvent({ id: "first" });
  const endMs = Date.parse(first.end.dateTime);
  const extended = { ...first, end: { dateTime: new Date(endMs + 60_000).toISOString() } };
  const harness = await createHarness({ listedEvents: [first], eventById: { first } });
  const action = { type: "kosaji.openNow", eventId: first.id, startMs: Date.parse(first.start.dateTime), expectedEndMs: endMs };
  harness.setCalendarEvents([extended]);
  assert.equal((await harness.send(action)).code, "MEETING_CHANGED");
  await harness.fireAlarm("kosaji.calendar.sync");
  assert.equal((await harness.send({ ...action, type: "kosaji.skipOnce" })).code, "MEETING_CHANGED");
  assert.deepEqual((await harness.getState()).skippedKeys, []);
  assert.equal(harness.tabs.length, 0);
  assert.equal((await harness.send({ ...action, expectedEndMs: endMs + 60_000 })).ok, true);
});

test("choosing a meeting cannot silently skip a different sibling after a sync", async () => {
  const first = futureEvent({ id: "first" });
  const second = { ...first, id: "second" };
  const harness = await createHarness({ listedEvents: [first, second], eventById: { first, second } });
  await harness.fireAlarm(Object.keys((await harness.getState()).scheduled)[0]);
  const before = (await harness.getState()).pendingChoice;
  const request = {
    type: "kosaji.openChoice", choiceId: before.id, expectedRecords: before.records,
    key: before.records.find(record => record.eventId === first.id).key
  };
  harness.setCalendarEvents([first, { ...second, summary: "Replacement" }]);
  await harness.fireAlarm("kosaji.calendar.sync");
  assert.equal((await harness.send(request)).code, "CHOICE_CHANGED");
  const state = await harness.getState();
  assert.deepEqual(state.skippedKeys, []);
  assert.equal(harness.tabs.length, 0);
  assert.equal((await harness.send({ ...request, expectedRecords: state.pendingChoice.records })).ok, true);
  assert.equal(harness.tabs.length, 1);
});

test("Skip all checks the displayed titles, links and end times even when every event key is unchanged", async () => {
  const first = futureEvent({ id: "first" });
  const second = { ...first, id: "second" };
  const harness = await createHarness({ listedEvents: [first, second], eventById: { first, second } });
  await harness.fireAlarm(Object.keys((await harness.getState()).scheduled)[0]);
  const before = (await harness.getState()).pendingChoice;
  const request = {
    type: "kosaji.skipPendingChoice", choiceId: before.id,
    expectedKeys: before.records.map(record => record.key), expectedRecords: before.records
  };
  const relinked = { ...second, description: "https://zoom.us/j/987654321", conferenceData: undefined };
  const extended = { ...second, end: { dateTime: new Date(Date.parse(second.end.dateTime) + 60_000).toISOString() } };
  for (const changed of [{ ...second, summary: "Replacement" }, relinked, extended]) {
    harness.setCalendarEvents([first, changed]);
    await harness.fireAlarm("kosaji.calendar.sync");
    assert.equal((await harness.send(request)).code, "CHOICE_CHANGED");
    assert.equal((await harness.getState()).skippedKeys.length, 0);
    assert.equal(harness.notifications.size, 1);
  }
  const current = (await harness.getState()).pendingChoice.records.reverse();
  for (const expectedRecords of [null, [], [current[0], current[0]], [...current, null]]) {
    assert.equal((await harness.send({ ...request, expectedRecords })).code, "CHOICE_CHANGED");
  }
  assert.equal((await harness.send({ ...request, expectedRecords: current })).ok, true);
  assert.equal((await harness.getState()).skippedKeys.length, 2);
  assert.equal((await harness.send(request)).code, "CHOICE_NOT_FOUND");
});

test("Skip all keeps every upcoming decision through the next refresh and restart", async () => {
  const first = futureEvent();
  const listedEvents = Array.from({ length: 251 }, (_, index) => ({ ...first, id: "meeting-" + index }));
  const options = { listedEvents, eventById: { "meeting-0": listedEvents[0] } };
  const harness = await createHarness(options);
  const [record] = Object.values((await harness.getState()).scheduled);
  await harness.fireAlarm(record.alarmName);
  const choice = (await harness.getState()).pendingChoice;
  assert.equal(choice.records.length, listedEvents.length);
  const result = await harness.send({
    type: "kosaji.skipPendingChoice", choiceId: choice.id, expectedKeys: choice.records.map(item => item.key)
  });
  assert.equal(result.ok, true);
  await harness.fireAlarm("kosaji.calendar.sync");
  const after = await harness.getState();
  assert.equal(Object.keys(after.scheduled).length, 0);
  assert.equal(after.skippedKeys.length, listedEvents.length);
  const restarted = await createHarness({ ...options, localState: after });
  await restarted.fireAlarm(record.alarmName);
  assert.equal(restarted.tabs.length, 0);
  assert.equal(restarted.getEventCalls.length, 0);
});

test("Skip all from a stale chooser cannot skip a newly added candidate", async () => {
  const first = futureEvent({ id: "first" });
  const second = { ...first, id: "second" };
  const harness = await createHarness({ listedEvents: [first, second], eventById: { first, second } });
  await harness.fireAlarm(Object.keys((await harness.getState()).scheduled)[0]);
  const before = (await harness.getState()).pendingChoice;
  harness.setCalendarEvents([first, { ...second, id: "replacement" }]);
  await harness.fireAlarm("kosaji.calendar.sync");
  const request = { type: "kosaji.skipPendingChoice", choiceId: before.id };
  const stale = await harness.send({ ...request, expectedKeys: before.records.map(record => record.key) });
  assert.equal(stale.code, "CHOICE_CHANGED");
  const state = await harness.getState();
  assert.equal(state.skippedKeys.length, 0);
  assert.equal(state.pendingChoice.records.length, 2);
  const expectedKeys = state.pendingChoice.records.map(record => record.key).reverse();
  assert.equal((await harness.send({ ...request, expectedKeys })).ok, true);
  assert.equal((await harness.getState()).pendingChoice, null);
});

test("a chooser claim-save failure restores its choices and sibling eligibility", async () => {
  const first = futureEvent({ id: "claim-fail-a" });
  const second = { ...first, id: "claim-fail-b" };
  const harness = await createHarness({ listedEvents: [first, second], eventById: { [first.id]: first, [second.id]: second }, failClaimSave: true });
  await harness.fireAlarm(Object.keys((await harness.getState()).scheduled)[0]);
  const before = await harness.getState();
  const response = await harness.send({ type: "kosaji.openChoice", key: before.pendingChoice.records[0].key });
  assert.equal(response.ok, false);
  const after = await harness.getState();
  assert.deepEqual(after.pendingChoices, before.pendingChoices);
  assert.deepEqual(after.skippedKeys, before.skippedKeys);
  assert.equal(harness.tabs.length, 0);
});

test("refresh removes pending choices when every meeting was cancelled or declined", async () => {
  const first = futureEvent({ id: "remove-choice-a" });
  const second = { ...first, id: "remove-choice-b" };
  const harness = await createHarness({ listedEvents: [first, second], eventById: { [first.id]: first, [second.id]: second } });
  await harness.fireAlarm(Object.keys((await harness.getState()).scheduled)[0]);
  harness.setCalendarEvents([{ ...first, status: "cancelled" }, { ...second, attendees: [{ self: true, responseStatus: "declined" }] }]);
  await harness.send({ type: "kosaji.refresh" });
  assert.equal((await harness.getState()).pendingChoice, null);
  assert.equal(harness.notifications.size, 0);
});

test("simultaneous settings edits preserve independent changes and reject stale conflicts before writing", async () => {
  const harness = await createHarness();
  const original = (await harness.send({ type: "kosaji.getSettings" })).settings;
  const save = settings => harness.send({ type: "kosaji.updateSettings", settings, expectedSettings: original });
  const [first, other, stale] = await Promise.all([
    save({ meetingLaunchEnabled: false, leadTimeMinutes: 4 }),
    save({ workingDayStart: "08:30" }),
    save({ leadTimeMinutes: 8, workingDayEnd: "19:00" })
  ]);
  assert.equal(first.ok, true);
  assert.equal(other.settings.meetingLaunchEnabled, false);
  assert.equal(other.settings.workingDayStart, "08:30");
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "SETTINGS_CHANGED");
  const current = (await harness.send({ type: "kosaji.getSettings" })).settings;
  assert.equal(current.leadTimeMinutes, 4);
  assert.equal(current.workingDayEnd, original.workingDayEnd);
  assert.equal((await save({ leadTimeMinutes: 4 })).ok, true, "a retry of a persisted value is safe");
});

test("Calendar offers a reload when independent edits conflict only after merging", async () => {
  for (const [remote, local, invalid, invalidCode] of [
    [{ workingDayStart: "14:00" }, { workingDayEnd: "12:00" }, { workingDayEnd: "08:00" }, "INVALID_WORKING_HOURS"],
    [{ maximumLateMinutes: 0 }, { leadTimeMinutes: 0 }, { leadTimeMinutes: 0, maximumLateMinutes: 0 }, "INVALID_LAUNCH_TIMING"]
  ]) {
    const harness = await createHarness();
    const original = (await harness.send({ type: "kosaji.getSettings" })).settings;
    const save = settings => harness.send({ type: "kosaji.updateSettings", settings, expectedSettings: original });
    assert.equal((await save(remote)).ok, true);
    const before = harness.listRequestCount;
    const result = await save(local);
    assert.equal(result.code, "SETTINGS_CHANGED");
    assert.equal((await save(invalid)).code, invalidCode);
    assert.equal(harness.listRequestCount, before);
    const { settings } = await harness.send({ type: "kosaji.getSettings" });
    assert.deepEqual({ ...settings }, { ...original, ...remote });
  }
});

test("invalid zero-zero launch settings are rejected before persistence but can be disabled", async () => {
  const harness = await createHarness();
  const response = await harness.send({ type: "kosaji.updateSettings", settings: { leadTimeMinutes: 0, maximumLateMinutes: 0 } });
  assert.equal(response.code, "INVALID_LAUNCH_TIMING");
  assert.equal((await harness.send({ type: "kosaji.getSettings" })).settings.leadTimeMinutes, 3);
  assert.equal((await harness.send({ type: "kosaji.updateSettings", settings: { meetingLaunchEnabled: false, leadTimeMinutes: 0, maximumLateMinutes: 0 } })).ok, true);
});

test("an unreadable saved account cannot trigger silent Google access on startup or periodic sync", async () => {
  for (const localState of [null, false, "connected", [], {}, { lastSyncAt: new Date().toISOString() }]) {
    let tokens = 0;
    const h = await createHarness({
      localState, listedEvents: [futureEvent()],
      getToken(_details, callback) { tokens++; callback("test-token"); }
    });
    await h.fireAlarm("kosaji.calendar.sync");
    const displayed = await h.send({ type: "kosaji.getDashboard" });
    assert.equal(displayed.connected, false);
    assert.equal(displayed.deck.events.length, 0);
    assert.equal(tokens, 0);
    assert.equal(h.listRequestCount, 0);
    assert.equal((await h.send({ type: "kosaji.authorize" })).connected, true);
    assert.equal(tokens, 1);
  }
});

test("conflicting account flags never expose the cached deck or resume sync before explicit sign-in", async () => {
  const nowMs = new Date(2026, 5, 15, 9).getTime();
  const event = futureEvent({
    start: { dateTime: new Date(nowMs + 600_000).toISOString() },
    end: { dateTime: new Date(nowMs + 1_800_000).toISOString() }
  });
  const harness = await createHarness({ nowMs, listedEvents: [event] });
  const state = await harness.getState();
  const deck = () => harness.send({ type: "kosaji.getDashboard", cachedOnly: true });
  assert.equal((await deck()).deck.events.length, 1);
  for (const patch of [{ connected: "false" }, { authorizationDisabled: true }, { disconnectPending: true },
    { authorizationDisabled: 0 }, { disconnectPending: null }]) {
    harness.replaceStoredState({ ...state, ...patch });
    const reads = harness.listRequestCount;
    const cached = await deck();
    assert.equal(cached.connected, false);
    assert.equal(cached.deck.events.length, 0);
    await harness.fireAlarm("kosaji.calendar.sync");
    assert.equal(harness.listRequestCount, reads);
    assert.equal((await harness.send({ type: "kosaji.authorize" })).connected, true);
    assert.equal((await harness.getState()).disconnectPending, false);
    assert.equal((await deck()).deck.events.length, 1);
  }
});

test("a passive dashboard read enforces retention without triggering another Calendar request", async () => {
  const nowMs = new Date(2026, 5, 15, 9).getTime();
  const event = futureEvent({
    start: { dateTime: new Date(nowMs + 600_000).toISOString() },
    end: { dateTime: new Date(nowMs + 1_800_000).toISOString() }
  });
  const harness = await createHarness({ nowMs, listedEvents: [event] });
  const reads = harness.listRequestCount;
  const state = await harness.getState();
  for (const age of [180_000, 86_400_000]) {
    state.lastSyncAt = state.lastSyncAttemptAt = new Date(nowMs - age).toISOString();
    await harness.setState(state);
    const value = await harness.send({ type: "kosaji.getDashboard", cachedOnly: true });
    assert.equal(value.deck.events.length, age === 180_000 ? 1 : 0);
    assert.equal(harness.listRequestCount, reads);
  }
  assert.equal((await harness.send({ type: "kosaji.getDashboard" })).deck.events.length, 1);
  assert.equal(harness.listRequestCount, reads + 1);
});

test("dashboard refresh failure returns connected cached data and a visible error consistently", async () => {
  const nowMs = new Date(2026, 5, 15, 23, 45).getTime();
  const listedEvents = [5, 30].map(minutes => futureEvent({
    id: "cached-" + minutes,
    start: { dateTime: new Date(nowMs + minutes * 60_000).toISOString() },
    end: { dateTime: new Date(nowMs + (minutes + 30) * 60_000).toISOString() }
  }));
  const options = { nowMs, listedEvents };
  const harness = await createHarness(options);
  const state = await harness.getState();
  state.lastSyncAt = state.lastSyncAttemptAt = new Date(nowMs - 300_000).toISOString();
  await harness.setState(state);
  options.listFailureStatus = 503;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await harness.send({ type: "kosaji.getDashboard" });
    assert.equal(response.ok, true);
    assert.equal(response.connected, true);
    assert.equal(response.deck.events.length, 1);
    assert.equal(response.deck.nextEvent.id, "cached-5");
    assert.ok(response.lastSyncError);
  }
});

test("dashboard and diagnostics retain the schedule and distinguish a Chrome timeout from a Calendar outage", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const nowMs = new Date(2030, 2, 1, 10).getTime();
  const event = futureEvent({
    start: { dateTime: new Date(nowMs + 600_000).toISOString() },
    end: { dateTime: new Date(nowMs + 1_800_000).toISOString() }
  });
  const options = { nowMs, listedEvents: [event] };
  const h = await createHarness(options);
  options.nowMs += 180_000;
  h.setCalendarEvents([]);
  const started = deferred();
  const { getAll } = h.chrome.alarms;
  h.chrome.alarms.getAll = () => {
    h.chrome.alarms.getAll = getAll;
    started.resolve();
  };
  const pending = h.send({ type: "kosaji.getDashboard" });
  await started.promise;
  t.mock.timers.tick(8_000);
  const response = await pending;
  assert.equal(response.ok, true);
  assert.equal(response.connected, true);
  assert.equal(response.deck.nextEvent.id, event.id);
  assert.match(response.lastSyncError, /Chrome did not respond/);
  const { report } = await h.send({ type: "kosaji.exportDiagnostics" });
  assert.equal(report.lastSyncError, response.lastSyncError);
  assert.equal(report.diagnostics.at(-1).code, "CHROME_RESPONSE_TIMEOUT");
  assert.doesNotMatch(JSON.stringify(report), /zoom\.us|background test/i);
});

test("an expired storage read releases the Calendar queue without opening a meeting on a late reply", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const area of ["local", "sync"]) {
    const event = futureEvent();
    const h = await createHarness({ listedEvents: [event], eventById: { [event.id]: event } });
    const before = await h.getState();
    const api = h.chrome.storage[area];
    const started = deferred(), { get } = api;
    let reply;
    api.get = (key, callback) => {
      api.get = get;
      reply = () => get(key, callback);
      started.resolve();
    };
    const launch = h.send({ type: "kosaji.openNow", eventId: event.id, startMs: Date.parse(event.start.dateTime) });
    await started.promise;
    const next = h.send({ type: "kosaji.getSettings" });
    t.mock.timers.tick(8_000);
    const result = await Promise.race([launch, new Promise(resolve => setImmediate(resolve))]);
    assert.equal(result?.code, "CHROME_RESPONSE_TIMEOUT", area);
    assert.equal((await next).ok, true);
    reply();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.tabs.length, 0);
    assert.equal(h.getEventCalls.length, 0);
    assert.deepEqual((await h.getState()).scheduled, before.scheduled);
  }
});

test("unreadable Chrome storage responses cannot replace Calendar state or settings with defaults", async () => {
  for (const area of ["sync", "local"]) {
    const h = await createHarness({ listedEvents: [futureEvent()], syncSettings: { leadTimeMinutes: 12 } });
    const before = await h.send({ type: "kosaji.getSettings" });
    const count = h.listRequestCount;
    const api = h.chrome.storage[area], { get } = api;
    for (const result of [undefined, null, [], 1, { unrelated: true }, "error", "throw"]) {
      api.get = (key, callback) => {
        if (result === "throw") throw new Error("private storage details");
        if (result === "error") h.chrome.runtime.lastError = { message: "private storage details" };
        callback(result === "error" ? {} : result);
        h.chrome.runtime.lastError = null;
      };
      const response = await h.send(area === "local" ? { type: "kosaji.refresh" }
        : { type: "kosaji.updateSettings", settings: { todayDeckEnabled: false } });
      assert.equal(response.code, "STORAGE_READ_FAILED");
      assert.doesNotMatch(response.message, /private/);
      api.get = get;
      const after = await h.send({ type: "kosaji.getSettings" });
      assert.deepEqual(after.state, before.state);
      assert.deepEqual(after.settings, before.settings);
      assert.equal(h.listRequestCount, count);
    }
    api.get = (_key, callback) => callback({});
    const missing = await h.send({ type: "kosaji.getSettings" });
    assert.equal(missing.ok, true, "a missing key is valid on first run");
  }
});

test("lost Chrome write replies verify the whole saved value before continuing without replay", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const area of ["sync", "local"]) {
    const event = futureEvent();
    const h = await createHarness({ listedEvents: [event], eventById: { [event.id]: event } });
    const api = h.chrome.storage[area], { set, get } = api;
    const started = deferred();
    let reply;
    api.set = (values, callback) => {
      api.set = set;
      set(values, () => { reply = callback; });
      // Chrome can return the stored dictionary in a different key order.
      api.get = (key, done) => get(key, values => done({
        [key]: Object.fromEntries(Object.entries(values[key]).reverse())
      }));
      started.resolve();
    };
    const save = h.send(area === "sync"
      ? { type: "kosaji.updateSettings", settings: { leadTimeMinutes: 8 } }
      : { type: "kosaji.openNow", eventId: event.id, startMs: Date.parse(event.start.dateTime) });
    await started.promise;
    assert.equal(h.tabs.length, 0);
    t.mock.timers.tick(8_000);
    const result = await Promise.race([save, new Promise(resolve => setImmediate(resolve))]);
    assert.equal(result?.ok, true, area);
    reply();
    const after = await h.send({ type: "kosaji.getSettings" });
    assert.equal(after.settings.leadTimeMinutes, area === "sync" ? 8 : 3);
    assert.equal(after.state.openedKeys.length, area === "sync" ? 0 : 1);
    assert.equal(h.tabs.length, after.state.openedKeys.length);
    assert.equal(h.listRequestCount, area === "sync" ? 2 : 1);
  }
});

test("a delayed Chrome write blocks competing changes without reviving the original action", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const area of ["sync", "local"]) {
    const event = futureEvent();
    const h = await createHarness({ listedEvents: [event], eventById: { [event.id]: event } });
    const api = h.chrome.storage[area], { set } = api;
    const started = deferred();
    let finish;
    api.set = (values, callback) => {
      api.set = set;
      finish = () => set(values, callback);
      started.resolve();
    };
    const save = h.send(area === "sync"
      ? { type: "kosaji.updateSettings", settings: { leadTimeMinutes: 8 } }
      : { type: "kosaji.openNow", eventId: event.id, startMs: Date.parse(event.start.dateTime) });
    await started.promise;
    const queued = h.send(area === "sync" ? { type: "kosaji.pauseToday" } : { type: "kosaji.disconnect" });
    t.mock.timers.tick(8_000);
    const result = await Promise.race([save, new Promise(resolve => setImmediate(resolve))]);
    assert.equal(result?.code, "STORAGE_WRITE_UNCONFIRMED", area);
    assert.equal((await queued).code, "STORAGE_WRITE_UNCONFIRMED");
    assert.equal(h.listRequestCount, 1);
    finish();
    const after = await h.send({ type: "kosaji.getSettings" });
    assert.equal(after.ok, true);
    assert.equal(after.settings.leadTimeMinutes, area === "sync" ? 8 : 3);
    assert.equal(after.settings.pausedUntil, null);
    assert.equal(after.state.connected, true);
    assert.equal(h.tabs.length, 0);
    assert.equal((await h.send({ type: "kosaji.disconnect" })).ok, true);
  }
});

test("a missing write and verification reply can recover on a later read without replaying Join", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const event = futureEvent();
  const h = await createHarness({ listedEvents: [event], eventById: { [event.id]: event } });
  const api = h.chrome.storage.local, { get, set } = api;
  const writing = deferred(), reading = deferred();
  api.set = values => {
    api.set = set;
    set(values, () => {});
    api.get = () => { api.get = get; reading.resolve(); };
    writing.resolve();
  };
  const launch = h.send({ type: "kosaji.openNow", eventId: event.id, startMs: Date.parse(event.start.dateTime) });
  await writing.promise;
  t.mock.timers.tick(8_000);
  await reading.promise;
  t.mock.timers.tick(8_000);
  const result = await Promise.race([launch, new Promise(resolve => setImmediate(resolve))]);
  assert.equal(result?.code, "STORAGE_WRITE_UNCONFIRMED");
  const stored = await h.send({ type: "kosaji.getSettings" });
  assert.equal(Object.keys(stored.state.launchClaims).length, 1);
  assert.equal((await h.send({ type: "kosaji.refresh" })).ok, true);
  assert.equal((await h.getState()).openedKeys.length, 1);
  assert.equal(h.tabs.length, 0);
});

test("Chrome write failures do not expose private details or apply a failed Calendar change", async () => {
  for (const area of ["local", "sync"]) {
    const h = await createHarness({ listedEvents: [futureEvent()] });
    const before = await h.send({ type: "kosaji.getSettings" });
    const api = h.chrome.storage[area], { set } = api;
    for (const mode of ["throw", "callback"]) {
      api.set = (_values, callback) => {
        if (mode === "throw") throw new Error("private storage details");
        h.chrome.runtime.lastError = { message: "private storage details" };
        callback();
        h.chrome.runtime.lastError = null;
      };
      const result = await h.send(area === "local" ? { type: "kosaji.disconnect" }
        : { type: "kosaji.updateSettings", settings: { todayDeckEnabled: false } });
      assert.equal(result.code, "STORAGE_WRITE_FAILED");
      assert.doesNotMatch(result.message, /private/);
      const after = await h.send({ type: "kosaji.getSettings" });
      assert.deepEqual(after.state, before.state);
      assert.deepEqual(after.settings, before.settings);
    }
    api.set = set;
    assert.equal((await h.send({ type: "kosaji.pauseToday" })).ok, true);
  }
});

test("a missing Chrome token callback releases queued Calendar controls without losing the connected cache", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const options = { listedEvents: [futureEvent()] };
  const harness = await createHarness(options);
  const before = await harness.getState();
  const started = deferred();
  let lateReply;
  options.getToken = (details, callback) => {
    assert.equal(details.interactive, false);
    lateReply = callback;
    started.resolve();
  };
  const refresh = harness.send({ type: "kosaji.refresh" });
  await started.promise;
  const settings = harness.send({ type: "kosaji.getSettings" });
  t.mock.timers.tick(12_000);
  const result = await refresh;
  assert.equal(result.code, "CALENDAR_REQUEST_TIMEOUT");
  assert.match(result.message, /try again/i);
  const { state } = await settings;
  assert.equal(state.connected, true);
  assert.equal(state.lastSyncError, result.message);
  assert.deepEqual(state.events, before.events);
  assert.deepEqual(state.scheduled, before.scheduled);
  lateReply("late");
  options.getToken = undefined;
  assert.equal((await harness.send({ type: "kosaji.refresh" })).ok, true);
  assert.equal(harness.listRequestCount, 2);
});

test("dashboard does not hide a failure to persist its sync error", async () => {
  const event = futureEvent();
  const options = { listedEvents: [event], eventById: { [event.id]: event } };
  const harness = await createHarness(options);
  const state = await harness.getState();
  state.lastSyncAt = state.lastSyncAttemptAt = new Date(Date.now() - 300_000).toISOString();
  await harness.setState(state);
  options.listFailureStatus = 403;
  harness.failNextStateSave();
  const response = await harness.send({ type: "kosaji.getDashboard" });
  assert.equal(response.ok, false);
  assert.equal(response.code, "STORAGE_WRITE_FAILED");
  assert.match(response.message, /Could not save Calendar data/u);
});

test("repeated authorization rejection switches the dashboard to reconnect and permits recovery", async () => {
  const options = { listedEvents: [futureEvent()] };
  const harness = await createHarness(options);
  const requests = harness.listRequestCount;
  options.listFailureStatus = 401;
  const response = await harness.send({ type: "kosaji.refresh" });
  assert.equal(response.ok, true);
  assert.equal(response.connected, false);
  assert.match(response.lastSyncError, /Reconnect/);
  assert.equal(harness.listRequestCount, requests + 2);
  await harness.fireAlarm("kosaji.calendar.sync");
  assert.match((await harness.getState()).lastSyncError, /Reconnect/);
  options.listFailureStatus = 0;
  const recovered = await harness.send({ type: "kosaji.authorize" });
  assert.equal(recovered.connected, true);
  assert.equal(recovered.lastSyncError, null);
});

test("a lost Calendar connection blocks an old alarm and popup until a full sync succeeds", async () => {
  const event = futureEvent({ summary: "Private cached title" });
  const options = { listedEvents: [event], eventById: { [event.id]: event } };
  const harness = await createHarness(options);
  const alarm = Object.keys((await harness.getState()).scheduled)[0];
  options.listFailureStatus = 401;
  const response = await harness.send({ type: "kosaji.refresh" });
  assert.equal(response.connected, false);
  assert.doesNotMatch(JSON.stringify(response.deck), /Private cached title|zoom\.us/);
  options.listFailureStatus = 0;
  const open = { type: "kosaji.openNow", eventId: event.id, startMs: Date.parse(event.start.dateTime) };
  assert.equal((await harness.send(open)).code, "AUTH_REQUIRED");
  await harness.fireAlarm(alarm);
  assert.deepEqual(harness.getEventCalls, []);
  assert.equal(harness.tabs.length, 0);
  assert.equal((await harness.send({ type: "kosaji.authorize" })).connected, true);
  assert.equal((await harness.send(open)).ok, true);
  assert.equal(harness.tabs.length, 1);
});

test("lost authorization hides cached choices and blocks stale notifications and chooser tabs", async () => {
  const first = futureEvent();
  const second = { ...first, id: "second" };
  const options = { listedEvents: [first, second], eventById: { [first.id]: first, [second.id]: second } };
  const harness = await createHarness(options);
  await harness.fireAlarm(Object.keys((await harness.getState()).scheduled)[0]);
  const choice = (await harness.getState()).pendingChoice;
  const notification = [...harness.notifications.keys()][0];
  options.listFailureStatus = 401;
  await harness.send({ type: "kosaji.refresh" });
  assert.equal(harness.notifications.has(notification), false);
  assert.equal((await harness.send({ type: "kosaji.getPendingChoice", choiceId: choice.id })).pendingChoice, null);
  await harness.clickNotification(notification);
  const open = { type: "kosaji.openChoice", key: choice.records[0].key };
  const skip = { type: "kosaji.skipOnce", eventId: first.id, startMs: choice.startMs };
  assert.equal((await harness.send(skip)).code, "AUTH_REQUIRED");
  assert.equal((await harness.send({ type: "kosaji.skipPendingChoice", choiceId: choice.id })).code, "AUTH_REQUIRED");
  assert.equal((await harness.getState()).skippedKeys.length, 0);
  for (const choiceId of [undefined, choice.id]) {
    assert.equal((await harness.send({ ...open, choiceId })).code, "AUTH_REQUIRED");
  }
  assert.equal(harness.tabs.length, 0);
  options.listFailureStatus = 0;
  await harness.send({ type: "kosaji.authorize" });
  assert.equal((await harness.send({ type: "kosaji.getPendingChoice" })).pendingChoice.id, choice.id);
  assert.equal(harness.notifications.get(notification).requireInteraction, true);
  await harness.clickNotification(notification);
  assert.equal(harness.tabs.length, 1);
  harness.notifications.delete(notification);
  await harness.fireAlarm("kosaji.calendar.sync");
  assert.equal(harness.notifications.has(notification), false, "an ordinary sync respects dismissal");
});

test("a failed manual recheck hides pending prompts until a successful sync verifies each group", async () => {
  const first = futureEvent();
  const second = { ...first, id: "second" };
  const options = { listedEvents: [first, second], eventById: { [first.id]: first, second } };
  const harness = await createHarness(options);
  await harness.fireAlarm(Object.keys((await harness.getState()).scheduled)[0]);
  const before = (await harness.getState()).pendingChoice;
  const [id] = harness.notifications.keys();
  options.getFailureStatus = 401;
  const response = await harness.send({ type: "kosaji.openChoice", choiceId: before.id, key: before.records[0].key });
  assert.equal(response.code, "AUTH_REQUIRED");
  assert.equal(harness.notifications.has(id), false);
  assert.equal(harness.tabs.length, 0);
  options.listFailureStatus = 403;
  await harness.fireAlarm("kosaji.calendar.sync");
  assert.equal(harness.notifications.has(id), false);
  options.listFailureStatus = 0;
  harness.setCalendarEvents([]);
  await harness.fireAlarm("kosaji.calendar.sync");
  assert.equal(harness.notifications.has(id), false);
  assert.equal((await harness.getState()).pendingChoice, null);
});

test("authorization loss during a manual, alarm or conflict recheck immediately requires reconnect", async () => {
  for (const path of ["manual", "alarm", "group"]) {
    const event = futureEvent();
    const options = { listedEvents: [event], eventById: { [event.id]: event } };
    const harness = await createHarness(options);
    if (path === "group") options.listFailureStatus = 401;
    else options.getFailureStatus = 401;
    const open = { type: "kosaji.openNow", eventId: event.id, startMs: Date.parse(event.start.dateTime) };
    if (path === "manual") assert.equal((await harness.send(open)).code, "AUTH_REQUIRED");
    else await harness.fireAlarm(Object.keys((await harness.getState()).scheduled)[0]);
    const dashboard = await harness.send({ type: "kosaji.getDashboard" });
    assert.equal(dashboard.connected, false, path);
    assert.match(dashboard.lastSyncError, /Reconnect/);
    assert.equal(harness.badgeText, "?");
    options.getFailureStatus = options.listFailureStatus = 0;
    assert.equal((await harness.send(open)).code, "AUTH_REQUIRED");
    assert.equal(harness.tabs.length, 0);
    assert.equal((await harness.send({ type: "kosaji.authorize" })).connected, true);
  }
});

test("disabled launches stay closed after schedule replacement fails", async () => {
  const event = futureEvent();
  const harness = await createHarness({ listedEvents: [event], eventById: { [event.id]: event } });
  const alarm = Object.keys((await harness.getState()).scheduled)[0];
  harness.failNextAlarmRead();
  const response = await harness.send({ type: "kosaji.updateSettings", settings: { meetingLaunchEnabled: false } });
  assert.equal(response.ok, false);
  assert.equal(response.savedSettings.meetingLaunchEnabled, false);
  await harness.fireAlarm(alarm);
  assert.equal(harness.tabs.length, 0);
  assert.equal(harness.getEventCalls.length, 0);
});

test("a Calendar refresh failure reports persisted settings and supports reverting them immediately", async () => {
  const options = {};
  const harness = await createHarness(options);
  const original = (await harness.send({ type: "kosaji.getSettings" })).settings;
  options.listFailureStatus = 403;
  const failed = await harness.send({ type: "kosaji.updateSettings", settings: { leadTimeMinutes: 8 }, expectedSettings: original });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "CALENDAR_ACCESS_DENIED");
  assert.deepEqual({ ...failed.savedSettings }, { ...original, leadTimeMinutes: 8 });
  options.listFailureStatus = 0;
  const reverted = await harness.send({ type: "kosaji.updateSettings", settings: { leadTimeMinutes: 3 }, expectedSettings: failed.savedSettings });
  assert.equal(reverted.ok, true);
  assert.equal(reverted.settings.leadTimeMinutes, 3);
  const conflict = await harness.send({ type: "kosaji.updateSettings", settings: { leadTimeMinutes: 1 }, expectedSettings: failed.savedSettings });
  assert.equal(conflict.code, "SETTINGS_CHANGED");
  assert.equal(conflict.savedSettings, undefined);
});

test("manual Join can reopen a meeting after the click debounce", async () => {
  const event = futureEvent();
  const options = { nowMs: Date.now(), listedEvents: [event], eventById: { [event.id]: event } };
  const harness = await createHarness(options);
  const request = { type: "kosaji.openNow", eventId: event.id, startMs: Date.parse(event.start.dateTime) };
  assert.equal((await harness.send(request)).ok, true);
  options.nowMs += 1_999;
  assert.equal((await harness.send(request)).ok, true);
  assert.equal(harness.tabs.length, 1);
  options.nowMs += 1;
  assert.equal((await harness.send(request)).ok, true);
  assert.equal(harness.tabs.length, 2);
  await harness.fireAlarm("kosaji.calendar.sync");
  assert.equal(Object.keys((await harness.getState()).scheduled).length, 0);
});

test("manual Join can immediately reopen a closed meeting tab", async () => {
  const event = futureEvent();
  const harness = await createHarness({ listedEvents: [event], eventById: { [event.id]: event } });
  const request = { type: "kosaji.openNow", eventId: event.id, startMs: Date.parse(event.start.dateTime) };
  assert.equal((await harness.send(request)).ok, true);
  await harness.closeTab(1);
  assert.equal(harness.tabs.length, 0);
  assert.equal((await harness.send(request)).ok, true);
  assert.equal(harness.tabs.length, 1);
});

test("turning launch off clears existing alarms even when Calendar listing fails", async () => {
  const event = futureEvent();
  const options = { listedEvents: [event], eventById: { [event.id]: event } };
  const harness = await createHarness(options);
  const names = Object.keys((await harness.getState()).scheduled);
  assert.ok(names.length > 0);
  options.listFailureStatus = 403;
  await harness.send({ type: "kosaji.updateSettings", settings: { meetingLaunchEnabled: false } });
  for (const name of names) {
    assert.equal(harness.alarms.has(name), false);
    await harness.fireAlarm(name);
  }
  assert.equal(harness.tabs.length, 0);
  assert.equal(Object.keys((await harness.getState()).scheduled).length, 0);
});

test("a repaired route to the same Zoom ID cannot pass the manual Join recheck", async () => {
  const listed = futureEvent();
  const changed = { ...listed, conferenceData: { entryPoints: [
    { entryPointType: "video", uri: "https://zoom.us/profile/../j/123456789" }
  ] } };
  const harness = await createHarness({ listedEvents: [listed], eventById: { [listed.id]: changed } });
  const response = await harness.send({
    type: "kosaji.openNow", eventId: listed.id, startMs: Date.parse(listed.start.dateTime)
  });
  assert.equal(response.ok, false);
  assert.equal(response.code, "MEETING_CHANGED");
  assert.equal(harness.tabs.length, 0);
});

test("manual Join re-checks Calendar and blocks a changed Zoom URL", async () => {
  const listed = futureEvent();
  const changed = {
    ...listed,
    conferenceData: {
      entryPoints: [{
        entryPointType: "video",
        uri: "https://zoom.us/j/987654321"
      }]
    }
  };
  const harness = await createHarness({
    listedEvents: [listed],
    eventById: { [listed.id]: changed }
  });
  const normalized = Core.normalizeEvent(listed, Settings.DEFAULT_SETTINGS);

  const response = await harness.send({
    type: "kosaji.openNow",
    eventId: normalized.id,
    startMs: normalized.startMs
  });

  assert.equal(response.ok, false);
  assert.equal(response.code, "MEETING_CHANGED");
  assert.equal(harness.tabs.length, 0);
  assert.deepEqual(harness.getEventCalls, [listed.id]);
});

test("a stale simultaneous-meeting choice stays pending and does not open", async () => {
  const listed = futureEvent();
  const changed = {
    ...listed,
    start: { dateTime: new Date(Date.now() + (45 * 60_000)).toISOString() },
    end: { dateTime: new Date(Date.now() + (75 * 60_000)).toISOString() }
  };
  const harness = await createHarness({
    listedEvents: [listed],
    eventById: { [listed.id]: changed }
  });
  const state = await harness.getState();
  const event = Core.normalizeEvent(listed, Settings.DEFAULT_SETTINGS);
  const record = Core.buildAlarmRecord(event, Settings.DEFAULT_SETTINGS, new Date());
  state.pendingChoice = {
    createdAt: new Date().toISOString(),
    startMs: record.startMs,
    records: [record]
  };
  await harness.setState(state);

  const response = await harness.send({
    type: "kosaji.openChoice",
    key: record.key
  });

  assert.equal(response.ok, false);
  assert.equal(response.code, "MEETING_CHANGED");
  assert.equal(harness.tabs.length, 0);
  assert.equal((await harness.getState()).pendingChoice.records[0].key, record.key);
});

test("Disconnect interrupts a pending page, prevents queued reads and ignores late events", async () => {
  const options = { listedEvents: [futureEvent()] };
  const harness = await createHarness(options);
  const gate = deferred();
  const started = deferred();
  let requestSignal;
  options.onListRequest = (_url, signal) => {
    requestSignal = signal;
    started.resolve();
    return gate.promise;
  };
  options.listPage = () => ({ items: [futureEvent()], nextPageToken: "old" });
  const refresh = harness.send({ type: "kosaji.refresh" });
  await started.promise;
  const queued = harness.send({ type: "kosaji.refresh" });
  const disconnect = harness.send({ type: "kosaji.disconnect" });
  const result = await Promise.race([disconnect, new Promise(resolve => setImmediate(resolve))]);
  gate.resolve();
  assert.equal(result?.ok, true);
  assert.equal(requestSignal.aborted, true);
  assert.equal((await refresh).code, "DISCONNECTING");
  assert.equal((await queued).code, "DISCONNECTING");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(harness.listRequestCount, 2);
  assert.deepEqual((await harness.getState()).events, []);
  options.onListRequest = options.listPage = null;
  assert.equal((await harness.send({ type: "kosaji.authorize" })).connected, true);
});

test("disconnecting during a scheduled sync leaves no failure diagnostic or late token request", async () => {
  const options = {};
  const harness = await createHarness(options);
  const started = deferred();
  let reply;
  options.getToken = (_details, callback) => { reply = callback; started.resolve(); };
  const sync = harness.fireAlarm("kosaji.calendar.sync");
  await started.promise;
  const disconnect = harness.send({ type: "kosaji.disconnect" });
  const result = await Promise.race([disconnect, new Promise(resolve => setImmediate(resolve))]);
  reply("late");
  assert.equal(result?.ok, true);
  await sync;
  await harness.waitForIdle();
  assert.equal(harness.listRequestCount, 1);
  assert.deepEqual((await harness.getState()).diagnostics, []);
});

test("Disconnect waits for an open consent prompt before clearing authorization and never uses its token", async () => {
  const options = {};
  const harness = await createHarness(options);
  const started = deferred();
  let reply;
  const steps = [];
  options.getToken = ({ interactive }, callback) => {
    assert.equal(interactive, true);
    reply = callback;
    started.resolve();
  };
  options.onClearTokens = () => steps.push("cleared");
  const consent = harness.send({ type: "kosaji.authorize" });
  await started.promise;
  const disconnect = harness.send({ type: "kosaji.disconnect" });
  await new Promise(resolve => setImmediate(resolve));
  steps.push("consent");
  reply("unused");
  assert.equal((await consent).code, "DISCONNECTING");
  assert.equal((await disconnect).ok, true);
  assert.deepEqual(steps, ["consent", "cleared"]);
  assert.equal(harness.listRequestCount, 1);
});

test("Disconnect stops automatic and manual launches still checking Calendar or saving a claim", async () => {
  for (const manual of [true, false]) {
    for (const phase of ["recheck", "claim"]) {
      const event = futureEvent();
      const options = { listedEvents: [event], eventById: { [event.id]: event } };
      if (phase === "recheck") options.getEventGate = deferred();
      const harness = await createHarness(options);
      const [record] = Object.values((await harness.getState()).scheduled);
      let disconnect;
      const stop = () => { disconnect = harness.send({ type: "kosaji.disconnect" }); };
      if (phase === "claim") options.onClaimSave = stop;
      const request = { type: "kosaji.openNow", eventId: event.id, startMs: record.startMs };
      const opening = manual ? harness.send(request) : harness.fireAlarm(record.alarmName);
      if (phase === "recheck") {
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(harness.getEventCalls, [event.id]);
        stop();
        harness.releaseGetEventGate();
      }
      const result = await opening;
      assert.equal((await disconnect).ok, true);
      assert.equal(harness.tabs.length, 0);
      if (manual) assert.equal(result.code, "LAUNCH_CANCELLED");
      const state = await harness.getState();
      assert.equal(state.authorizationDisabled, true);
      assert.deepEqual(state.launchClaims, {});
      assert.deepEqual(state.events, []);
      options.onClaimSave = undefined;
      assert.equal((await harness.send({ type: "kosaji.authorize" })).ok, true);
      assert.equal((await harness.send(request)).ok, true);
      assert.equal(harness.tabs.length, 1);
    }
  }
});

test("pause, disable, synced switches and Skip once can stop an automatic launch during its final save", async () => {
  for (const action of ["pause", "disable", "sync", "skip", "different"]) {
    const first = futureEvent();
    const second = { ...first, id: "event-2", start: { dateTime: new Date(Date.parse(first.start.dateTime) + 60_000).toISOString() } };
    const options = { listedEvents: [first, second], eventById: { [first.id]: first, [second.id]: second } };
    const harness = await createHarness(options);
    const [record, other] = Object.values((await harness.getState()).scheduled);
    let change;
    options.onClaimSave = () => {
      options.onClaimSave = undefined;
      const target = action === "different" ? other : record;
      if (action === "sync") change = harness.changeSyncedSettings({ meetingLaunchEnabled: false });
      else if (action === "pause") change = harness.send({ type: "kosaji.pauseToday" });
      else if (action === "disable") change = harness.send({ type: "kosaji.updateSettings", settings: { meetingLaunchEnabled: false } });
      else change = harness.send({
        type: "kosaji.skipOnce", eventId: target.eventId, startMs: target.startMs,
        expectedTitle: target.title, expectedMeetingUrl: target.meetingUrl
      });
    };
    await harness.fireAlarm(record.alarmName);
    assert.ok(change);
    const result = await change;
    if (action !== "sync") assert.equal(result.ok, true);
    assert.equal(harness.tabs.length, action === "different" ? 1 : 0, action);
    const state = await harness.getState();
    assert.deepEqual(Object.keys(state.launchClaims), []);
    assert.equal(state.openedKeys.includes(record.key), action === "different");
    assert.equal(state.skippedKeys.includes(record.key), action === "skip");
    if (action === "pause") {
      assert.equal((await harness.send({ type: "kosaji.resume" })).ok, true);
      assert.equal(harness.alarms.has(record.alarmName), true);
    }
  }
});

test("pending launch preferences apply before the final tab creation", async () => {
  for (const [settings, delta, shouldOpen] of [
    [{ leadTimeMinutes: 1 }, -180_000, false],
    [{ leadTimeMinutes: 1 }, -30_000, true],
    [{ maximumLateMinutes: 0 }, 1_000, false],
    [{ includeTentative: false }, -30_000, false],
    [{ meetingGuardEnabled: false }, -30_000, true]
  ]) {
    for (const synced of [true, false]) {
      const event = futureEvent({ status: "tentative" });
      const startMs = Date.parse(event.start.dateTime);
      const options = {
        nowMs: startMs + delta, listedEvents: [event], eventById: { [event.id]: event },
        syncSettings: { includeTentative: true }
      };
      const harness = await createHarness(options);
      const [record] = Object.values((await harness.getState()).scheduled);
      let change;
      options.onClaimSave = () => {
        options.onClaimSave = null;
        change = synced ? harness.changeSyncedSettings(settings) : harness.send({ type: "kosaji.updateSettings", settings });
      };
      await harness.fireAlarm(record.alarmName);
      assert.ok(change);
      const result = await change;
      if (!synced) assert.equal(result.ok, true);
      assert.equal(harness.tabs.length, Number(shouldOpen));
      const state = await harness.getState();
      assert.equal(Object.keys(state.launchClaims).length, 0);
      assert.equal(state.openedKeys.includes(record.key), shouldOpen);
      if (delta === -180_000) assert.equal(harness.alarms.get(record.alarmName).when, startMs - 60_000);
    }
  }
});

test("serialized message handling prevents two concurrent Join clicks opening twice", async () => {
  const listed = futureEvent();
  const gate = deferred();
  const harness = await createHarness({
    listedEvents: [listed],
    eventById: { [listed.id]: listed },
    getEventGate: gate
  });
  const event = Core.normalizeEvent(listed, Settings.DEFAULT_SETTINGS);

  const first = harness.send({
    type: "kosaji.openNow",
    eventId: event.id,
    startMs: event.startMs
  });
  const second = harness.send({
    type: "kosaji.openNow",
    eventId: event.id,
    startMs: event.startMs
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(harness.getEventCalls.length, 1);
  harness.releaseGetEventGate();
  const responses = await Promise.all([first, second]);

  assert.equal(responses.every((response) => response.ok), true);
  assert.equal(harness.tabs.length, 1);
  const state = await harness.getState();
  assert.equal(state.openedKeys.includes(Core.meetingKey(event)), true);
  assert.equal(state.skippedKeys.includes(Core.meetingKey(event)), false);
});

test("a durable launch claim is saved before the Zoom tab opens", async () => {
  const listed = futureEvent();
  const harness = await createHarness({
    listedEvents: [listed],
    eventById: { [listed.id]: listed }
  });
  const event = Core.normalizeEvent(listed, Settings.DEFAULT_SETTINGS);
  const response = await harness.send({
    type: "kosaji.openNow",
    eventId: event.id,
    startMs: event.startMs
  });

  assert.equal(response.ok, true);
  const key = Core.meetingKey(event);
  const claimSaveIndex = harness.callLog.findIndex(
    (entry) => entry.type === "state_save" && entry.launchClaims.includes(key)
  );
  const tabCreateIndex = harness.callLog.findIndex(
    (entry) => entry.type === "tab_create" && entry.url === event.meetingUrl
  );
  assert.notEqual(claimSaveIndex, -1);
  assert.notEqual(tabCreateIndex, -1);
  assert.equal(claimSaveIndex < tabCreateIndex, true);
  const state = await harness.getState();
  assert.equal(Object.keys(state.launchClaims).length, 0);
  assert.equal(state.openedKeys.includes(key), true);
});

test("a queued Join after a failed completion save cannot discard automatic launch suppression", async () => {
  const event = futureEvent();
  const options = { listedEvents: [event], eventById: { [event.id]: event } };
  const h = await createHarness({ ...options, failSaveAfterTabCreate: true });
  const [record] = Object.values((await h.getState()).scheduled);
  const join = { type: "kosaji.openNow", eventId: event.id, startMs: record.startMs };
  const [first, second] = await Promise.all([h.send(join), h.send(join)]);
  assert.equal(first.ok, false);
  assert.equal(second.ok, true);
  assert.equal(second.launchConfirmed, false);
  assert.equal(h.tabs.length, 1);
  const saved = await h.getState();
  assert.ok(saved.openedKeys.includes(record.key));
  assert.deepEqual(Object.keys(saved.launchClaims), []);
  const restarted = await createHarness({ ...options, localState: saved });
  await restarted.fireAlarm(record.alarmName);
  assert.equal(restarted.tabs.length, 0);
});

test("missing meeting tab acknowledgements retain claims and never repeat a launch after restart", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const source of ["popup", "chooser", "alarm"]) {
    for (const reply of [undefined, { id: -1 }, { id: "private" }, "timeout"]) {
      const event = futureEvent(), second = { ...event, id: "second" };
      const options = {
        listedEvents: source === "chooser" ? [event, second] : [event],
        eventById: { [event.id]: event, second }
      };
      const h = await createHarness(options);
      const [record, sibling] = Object.values((await h.getState()).scheduled);
      if (sibling) await h.fireAlarm(record.alarmName);
      const started = deferred(), late = deferred();
      const { create } = h.chrome.tabs;
      h.chrome.tabs.create = async details => {
        await create(details);
        started.resolve();
        return reply === "timeout" ? late.promise : reply;
      };
      const result = source === "alarm" ? h.fireAlarm(record.alarmName)
        : source === "chooser" ? h.send({ type: "kosaji.openChoice", key: record.key, choiceId: String(record.startMs) })
        : h.send({ type: "kosaji.openNow", eventId: event.id, startMs: record.startMs });
      await started.promise;
      const settings = h.send({ type: "kosaji.getSettings" });
      if (reply === "timeout") t.mock.timers.tick(8_000);
      const response = await Promise.race([settings, new Promise(resolve => setImmediate(resolve))]);
      assert.equal(response?.ok, true);
      const outcome = await result;
      if (source !== "alarm") {
        assert.equal(outcome.code, sibling ? "CHOICE_UNCONFIRMED" : "JOIN_UNCONFIRMED");
        assert.match(outcome.message, /check your tabs/i);
        assert.doesNotMatch(outcome.message, /private|zoom\.us/i);
      }
      assert.ok(response.state.launchClaims[record.key]);
      assert.equal(response.state.pendingChoice, null);
      assert.equal(h.notifications.size, 0);
      if (sibling) assert.ok(response.state.skippedKeys.includes(sibling.key));
      late.resolve({ id: 7 });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(h.tabs.length, 1);
      if (source === "alarm") {
        const { report } = await h.send({ type: "kosaji.exportDiagnostics" });
        assert.equal(report.diagnostics.at(-1).code, "JOIN_UNCONFIRMED");
      }
      const restarted = await createHarness({ ...options, localState: await h.getState() });
      await restarted.fireAlarm(record.alarmName);
      assert.equal(restarted.tabs.length, 0);
      assert.equal(Object.keys((await restarted.getState()).scheduled).length, 0);
    }
  }
});

test("a failed tab creation rolls back its durable launch claim", async () => {
  const listed = futureEvent();
  const harness = await createHarness({
    listedEvents: [listed],
    eventById: { [listed.id]: listed },
    tabCreateFailures: 1
  });
  const event = Core.normalizeEvent(listed, Settings.DEFAULT_SETTINGS);
  const response = await harness.send({
    type: "kosaji.openNow",
    eventId: event.id,
    startMs: event.startMs
  });

  assert.equal(response.ok, false);
  assert.equal(response.code, "TAB_OPEN_FAILED");
  assert.doesNotMatch(response.message, /Tab creation failed|zoom\.us/);
  assert.equal(harness.tabs.length, 0);
  const state = await harness.getState();
  assert.equal(Object.keys(state.launchClaims).length, 0);
  assert.equal(state.openedKeys.includes(Core.meetingKey(event)), false);
});

test("skipping a meeting removes it from the chooser and preserves the alarm if saving fails", async () => {
  const first = futureEvent({ id: "skip-first" });
  const second = futureEvent({ id: "skip-second", start: first.start, end: first.end });
  const harness = await createHarness({ listedEvents: [first, second], eventById: { [first.id]: first, [second.id]: second } });
  const event = Core.normalizeEvent(first);
  const name = Core.alarmName(event);
  const skip = raw => harness.send({ type: "kosaji.skipOnce", eventId: raw.id, startMs: event.startMs });
  harness.failNextStateSave();
  assert.equal((await skip(first)).ok, false);
  assert.equal(harness.alarms.has(name), true);
  await harness.fireAlarm(name);
  const choice = (await harness.getState()).pendingChoice;
  assert.equal((await skip(first)).ok, true);
  const stale = await harness.send({ type: "kosaji.openChoice", choiceId: choice.id, key: Core.meetingKey(event) });
  assert.equal(stale.code, "CHOICE_NOT_FOUND");
  assert.equal((await harness.getState()).pendingChoice.records[0].eventId, second.id);
  assert.equal((await skip(second)).ok, true);
  assert.equal((await harness.getState()).pendingChoice, null);
  assert.equal(harness.notifications.size, 0);
  assert.equal(harness.tabs.length, 0);
});

test("a failed chooser launch restores the choice and does not skip its siblings", async () => {
  const first = futureEvent({ id: "choice-a", summary: "Choice A" });
  const second = futureEvent({
    id: "choice-b",
    summary: "Choice B",
    start: first.start,
    end: first.end
  });
  const harness = await createHarness({
    listedEvents: [first, second],
    eventById: { [first.id]: first, [second.id]: second },
    tabCreateFailures: 1
  });
  const alarm = [...harness.alarms.keys()].find((name) => name.startsWith("kosaji.meeting."));
  await harness.fireAlarm(alarm);
  const before = await harness.getState();
  const chosen = before.pendingChoice.records[0];
  const sibling = before.pendingChoice.records[1];
  const notificationId = [...harness.notifications.keys()][0];

  const response = await harness.send({ type: "kosaji.openChoice", key: chosen.key });

  assert.equal(response.ok, false);
  assert.equal(harness.tabs.length, 0);
  const after = await harness.getState();
  assert.deepEqual(
    after.pendingChoice.records.map((record) => record.key),
    before.pendingChoice.records.map((record) => record.key)
  );
  assert.equal(after.skippedKeys.includes(sibling.key), false);
  assert.equal(after.openedKeys.includes(chosen.key), false);
  assert.equal(Object.keys(after.launchClaims).length, 0);
  assert.equal(harness.notifications.has(notificationId), true);
});

test("a chooser completion save failure retains its claim across restart", async () => {
  const first = futureEvent({ id: "choice-save-a" });
  const second = futureEvent({ id: "choice-save-b", start: first.start, end: first.end });
  const events = { listedEvents: [first, second], eventById: { [first.id]: first, [second.id]: second } };
  const harness = await createHarness({ ...events, failSaveAfterTabCreate: true });
  await harness.fireAlarm([...harness.alarms.keys()].find(name => name.startsWith("kosaji.meeting.")));
  const choice = (await harness.getState()).pendingChoice;
  const chosen = choice.records[0];
  const sibling = choice.records[1];

  const response = await harness.send({ type: "kosaji.openChoice", key: chosen.key });
  assert.equal(response.ok, false);
  assert.equal(response.code, "CHOICE_UNCONFIRMED");
  assert.match(response.message, /opened the meeting tab.*check your tabs/i);
  assert.equal(harness.tabs.length, 1);
  const persisted = await harness.getState();
  assert.equal(persisted.pendingChoice, null);
  assert.equal(persisted.skippedKeys.includes(sibling.key), true);
  assert.equal(Boolean(persisted.launchClaims[chosen.key]), true);

  const restarted = await createHarness({ ...events, localState: persisted });
  assert.equal((await restarted.getState()).openedKeys.includes(chosen.key), true);
  assert.equal([...restarted.alarms.keys()].some(name => name.startsWith("kosaji.meeting.")), false);
  assert.equal(restarted.tabs.length, 0);
});

test("a dashboard read failure after Join still tells the user that Chrome opened a tab", async () => {
  const event = futureEvent();
  const h = await createHarness({ listedEvents: [event], eventById: { [event.id]: event } });
  const { get } = h.chrome.storage.local;
  h.chrome.storage.local.get = (key, callback) => {
    if (!h.tabs.length) return get(key, callback);
    h.chrome.runtime.lastError = { message: "private read error" };
    callback();
    h.chrome.runtime.lastError = null;
  };
  const result = await h.send({ type: "kosaji.openNow", eventId: event.id, startMs: Date.parse(event.start.dateTime) });
  assert.equal(result.code, "JOIN_UNCONFIRMED");
  assert.match(result.message, /opened the meeting tab.*check your tabs/i);
  assert.doesNotMatch(result.message, /private/);
  assert.equal(h.tabs.length, 1);
});

test("failed refreshes preserve the last successful sync time and throttle dashboard retries", async () => {
  const cached = Core.normalizeEvent(futureEvent(), Settings.DEFAULT_SETTINGS);
  const successfulAt = new Date(Date.now() - (5 * 60_000)).toISOString();
  const harness = await createHarness({
    listFailureStatus: 403,
    localState: {
      connected: true,
      authorizationDisabled: false,
      lastSyncAt: successfulAt,
      lastSyncAttemptAt: successfulAt,
      lastSyncError: null,
      events: [cached],
      scheduled: {},
      openedKeys: [],
      skippedKeys: [],
      launchClaims: {},
      pendingChoice: null,
      diagnostics: []
    }
  });

  const afterFailure = await harness.getState();
  assert.equal(afterFailure.lastSyncAt, successfulAt);
  assert.notEqual(afterFailure.lastSyncAttemptAt, successfulAt);
  assert.equal(afterFailure.events.length, 1);
  assert.equal(harness.listRequestCount, 1);

  const dashboard = await harness.send({ type: "kosaji.getDashboard" });
  assert.equal(dashboard.ok, true);
  assert.equal(harness.listRequestCount, 1);
  assert.equal(dashboard.lastSyncAt, successfulAt);
  assert.match(dashboard.lastSyncError, /Could not refresh/u);
});

test("expired calendar cache and meeting choices are removed from local state", async () => {
  const cached = Core.normalizeEvent(futureEvent(), Settings.DEFAULT_SETTINGS);
  const record = Core.buildAlarmRecord(cached, Settings.DEFAULT_SETTINGS, new Date());
  const oldSync = new Date(Date.now() - (25 * 60 * 60_000)).toISOString();
  const harness = await createHarness({
    listFailureStatus: 403,
    localState: {
      connected: true,
      authorizationDisabled: false,
      lastSyncAt: oldSync,
      lastSyncAttemptAt: oldSync,
      lastSyncError: null,
      events: [cached],
      scheduled: { [record.alarmName]: record },
      openedKeys: [],
      skippedKeys: [],
      launchClaims: { [record.key]: Date.now() - (25 * 60 * 60_000) },
      pendingChoice: {
        createdAt: oldSync,
        startMs: record.startMs,
        records: [record]
      },
      diagnostics: []
    }
  });

  const state = await harness.getState();
  assert.deepEqual(state.events, []);
  assert.deepEqual(state.scheduled, {});
  assert.deepEqual(state.launchClaims, {});
  assert.equal(state.pendingChoice, null);
  assert.equal(state.lastSyncAt, oldSync);
});

test("a failed refresh crossing the 24-hour cutoff also removes the pending prompt", async () => {
  for (const [extraMs, cleanupFails] of [[0, false], [1, false], [1, true]]) {
    const first = futureEvent();
    const second = { ...first, id: "second" };
    const options = { nowMs: Date.now(), listedEvents: [first, second], eventById: { [first.id]: first } };
    const harness = await createHarness(options);
    await harness.fireAlarm(Object.keys((await harness.getState()).scheduled)[0]);
    const before = await harness.getState();
    before.lastSyncAt = new Date(options.nowMs - 24 * 60 * 60_000 + 1000).toISOString();
    await harness.setState(before);
    assert.equal(harness.notifications.size, 1);
    options.listFailureStatus = 403;
    options.onListRequest = () => { options.nowMs += 1000 + extraMs; };
    if (cleanupFails) harness.failNextAlarmRead();
    const response = await harness.send({ type: "kosaji.refresh" });
    if (cleanupFails) assert.equal(response.code, "CALENDAR_ALARM_FAILED");
    else assert.equal(response.code, "CALENDAR_ACCESS_DENIED");
    assert.equal(harness.notifications.size, 0);
    const after = await harness.getState();
    assert.deepEqual(after.events, []);
    assert.equal(after.pendingChoice, null);
  }
});

test("a meeting choice expires after two hours even while the event cache is current", async () => {
  const listed = futureEvent();
  const harness = await createHarness({
    listedEvents: [listed],
    eventById: { [listed.id]: listed }
  });
  const state = await harness.getState();
  const event = Core.normalizeEvent(listed, Settings.DEFAULT_SETTINGS);
  const record = Core.buildAlarmRecord(event, Settings.DEFAULT_SETTINGS, new Date());
  state.pendingChoice = {
    createdAt: new Date(Date.now() - (2 * 60 * 60_000) - 1).toISOString(),
    startMs: record.startMs,
    records: [record]
  };

  harness.notifications.set(`kosaji.conflict.${record.startMs}`, {});
  await harness.setState(state);
  assert.equal((await harness.getState()).pendingChoice, null);
  assert.equal(harness.notifications.size, 0);
});

test("expiring a choice clears its persistent notification only after storage commits", async () => {
  const now = Date.now();
  const first = futureEvent({ id: "choice-a" });
  const second = { ...first, id: "choice-b" };
  const options = { nowMs: now, listedEvents: [first, second], eventById: { [first.id]: first, [second.id]: second } };
  const harness = await createHarness(options);
  await harness.fireAlarm(Object.keys((await harness.getState()).scheduled)[0]);
  const choice = (await harness.getState()).pendingChoice;
  const notification = `kosaji.conflict.${choice.id}`;
  harness.notifications.set("kosaji.change.other", {});
  assert.equal(harness.notifications.has(notification), true);
  options.nowMs += 2 * 60 * 60_000;
  harness.failNextStateSave();
  await assert.rejects(harness.getState(), { code: "STORAGE_WRITE_FAILED" });
  assert.equal(harness.notifications.has(notification), true);
  const after = await harness.getState();
  assert.equal(after.pendingChoice, null);
  assert.equal(after.events.length, 2);
  assert.deepEqual([...harness.notifications.keys()], ["kosaji.change.other"]);
});

async function checkPromptExpiration(stage) {
  const now = Date.now();
  const first = futureEvent({ end: { dateTime: new Date(now + 4 * 60 * 60_000).toISOString() } });
  const second = { ...first, id: "second" };
  const options = { nowMs: now, listedEvents: [first, second], eventById: { [first.id]: first } };
  const harness = await createHarness(options);
  await harness.fireAlarm(Object.keys((await harness.getState()).scheduled)[0]);
  assert.equal(harness.notifications.size, 1);
  options.nowMs = now + 2 * 60 * 60_000 - 1000;
  options[stage] = () => { options.nowMs += 1000; };
  harness.setCalendarEvents([first]);
  assert.equal((await harness.send({ type: "kosaji.updateSettings", settings: {} })).ok, true);
  assert.equal(harness.notifications.size, 0);
  assert.equal((await harness.getState()).pendingChoice, null);
}

test("a chooser expiring during Calendar or claim storage never opens or suppresses a sibling", async () => {
  for (const stage of ["recheck", "claim"]) {
    const now = Date.now();
    const first = futureEvent({ end: { dateTime: new Date(now + 4 * 60 * 60_000).toISOString() } });
    const second = { ...first, id: "second" };
    const options = { nowMs: now, listedEvents: [first, second], eventById: { [first.id]: first } };
    const harness = await createHarness(options);
    await harness.fireAlarm(Object.keys((await harness.getState()).scheduled)[0]);
    const { pendingChoice } = await harness.send({ type: "kosaji.getPendingChoice" });
    const deadline = now + 2 * 60 * 60_000;
    options.nowMs = deadline - 1;
    if (stage === "recheck") options.getToken = (_details, callback) => {
      options.nowMs = deadline;
      callback("fixture");
    };
    if (stage === "claim") options.onClaimSave = () => { options.nowMs = deadline; };
    const result = await harness.send({ type: "kosaji.openChoice", choiceId: pendingChoice.id, key: pendingChoice.records[0].key });
    assert.equal(result.code, "CHOICE_NOT_FOUND", stage);
    assert.equal(harness.tabs.length, 0);
    assert.equal(harness.notifications.size, 0);
    const after = await harness.getState();
    assert.equal(after.pendingChoice, null);
    assert.equal(after.openedKeys.length + after.skippedKeys.length + Object.keys(after.launchClaims).length, 0);
    assert.equal(pendingChoice.expiresAtMs, deadline);
    assert.equal((await harness.send({ type: "kosaji.openNow", eventId: first.id, startMs: pendingChoice.startMs })).ok, true);
    assert.equal(harness.tabs.length, 1);
  }
});

test("an updated conflict group cannot resurrect a prompt that expired during sync", async () => {
  await checkPromptExpiration("onListRequest");
  await checkPromptExpiration("onStateSave");
});

test("Calendar exports only recognized diagnostic fields even with legacy local data", async () => {
  const nowMs = Date.now();
  const harness = await createHarness({ nowMs });
  const at = new Date(nowMs).toISOString();
  const privateText = "Private title with https://zoom.us/j/123456789 and person@example.test";
  const valid = { at, action: "meeting_launch", outcome: "manual_choice", start: at,
    eventHash: Core.stableHash("fixture"), timingDeltaSeconds: -57 };
  harness.replaceStoredState({
    connected: true, lastSyncAt: privateText, lastSyncError: privateText,
    diagnostics: [
      { ...valid, eventId: privateText, description: privateText, metadata: { title: privateText } },
      { at, action: "sync", outcome: "failed", code: "CALENDAR_REQUEST_TIMEOUT", message: privateText },
      { at, action: "alarm", outcome: "failed", start: privateText, eventHash: privateText,
        eventCount: -1, timingDeltaSeconds: [privateText], code: "PRIVATE_TITLE" },
      { at, action: privateText, outcome: "success" },
      { at, action: "sync", outcome: privateText },
      { at: [at], action: "sync", outcome: "success" },
      { at, action: "sync", outcome: "success", eventCount: 0 },
    ]
  });
  const response = await harness.send({ type: "kosaji.exportDiagnostics" });
  assert.equal(response.ok, true);
  const report = structuredClone(response.report);
  assert.doesNotMatch(JSON.stringify(report), /Private|PRIVATE_TITLE|zoom\.us|example\.test/);
  assert.equal(report.lastSyncAt, null);
  assert.match(report.lastSyncError, /Could not refresh/);
  assert.deepEqual(report.diagnostics, [
    valid, { at, action: "sync", outcome: "failed", code: "CALENDAR_REQUEST_TIMEOUT" },
    { at, action: "alarm", outcome: "failed" }, { at, action: "sync", outcome: "success", eventCount: 0 }
  ]);
});

test("a current Calendar diagnostics export retains useful counts and sanitized failure details", async () => {
  const event = futureEvent();
  const options = { listedEvents: [event] };
  const harness = await createHarness(options);
  const before = await harness.send({ type: "kosaji.exportDiagnostics" });
  assert.equal(before.report.diagnostics.at(-1).eventCount, 1);
  assert.equal(before.report.lastSyncError, null);
  assert.equal(before.report.lastSyncAt, (await harness.getState()).lastSyncAt);
  options.listFailureStatus = 401;
  await harness.send({ type: "kosaji.refresh" });
  const { report } = await harness.send({ type: "kosaji.exportDiagnostics" });
  assert.match(report.lastSyncError, /Reconnect/);
  assert.equal(report.diagnostics.at(-1).code, "AUTH_REQUIRED");
  assert.ok(!JSON.stringify(report).includes(event.summary));
  assert.doesNotMatch(JSON.stringify(report), /zoom\.us/);
});

test("diagnostic retention removes expired and implausibly future records", async () => {
  const now = Date.now();
  const harness = await createHarness({
    nowMs: now,
    localState: {
      connected: false,
      authorizationDisabled: true,
      lastSyncAt: new Date(now).toISOString(),
      lastSyncAttemptAt: null,
      lastSyncError: null,
      events: [],
      scheduled: {},
      openedKeys: [],
      skippedKeys: [],
      launchClaims: {},
      pendingChoice: null,
      diagnostics: [
        { at: new Date(now - (31 * 24 * 60 * 60_000)).toISOString(), outcome: "old" },
        { at: new Date(now - (30 * 24 * 60 * 60_000)).toISOString(), outcome: "cutoff" },
        { at: new Date(now).toISOString(), outcome: "current" },
        { at: new Date(now + (5 * 60_000)).toISOString(), outcome: "future" }
      ]
    }
  });

  const state = await harness.getState();
  assert.deepEqual(state.diagnostics.map((entry) => entry.outcome), ["current"]);
});

test("a failed launch-claim storage write prevents the Zoom tab from opening", async () => {
  const listed = futureEvent();
  const harness = await createHarness({
    listedEvents: [listed],
    eventById: { [listed.id]: listed },
    failClaimSave: true
  });
  const event = Core.normalizeEvent(listed, Settings.DEFAULT_SETTINGS);
  const response = await harness.send({
    type: "kosaji.openNow",
    eventId: event.id,
    startMs: event.startMs
  });

  assert.equal(response.ok, false);
  assert.equal(harness.tabs.length, 0);
  assert.equal(Object.keys((await harness.getState()).launchClaims).length, 0);
});

test("a launch claim recovered after interruption prevents a duplicate Zoom tab", async () => {
  const listed = futureEvent();
  const harness = await createHarness({
    listedEvents: [listed],
    eventById: { [listed.id]: listed }
  });
  const event = Core.normalizeEvent(listed, Settings.DEFAULT_SETTINGS);
  const state = await harness.getState();
  state.launchClaims[Core.meetingKey(event)] = Date.now();
  await harness.setState(state);

  const response = await harness.send({
    type: "kosaji.openNow",
    eventId: event.id,
    startMs: event.startMs
  });

  assert.equal(response.ok, true);
  assert.equal(response.launchConfirmed, false);
  assert.equal(harness.tabs.length, 0);
  const finalState = await harness.getState();
  assert.equal(Object.keys(finalState.launchClaims).length, 0);
  assert.equal(finalState.openedKeys.includes(Core.meetingKey(event)), true);
});

test("simultaneous alarms produce one chooser and open neither meeting", async () => {
  const first = futureEvent({ id: "meeting-a", summary: "Meeting A" });
  const second = futureEvent({
    id: "meeting-b",
    summary: "Meeting B",
    start: first.start,
    end: first.end
  });
  const harness = await createHarness({
    listedEvents: [first, second],
    eventById: {
      [first.id]: first,
      [second.id]: second
    }
  });
  const meetingAlarms = [...harness.alarms.keys()].filter(
    (name) => name.startsWith("kosaji.meeting.")
  );
  assert.equal(meetingAlarms.length, 2);

  const firstAlarm = harness.fireAlarm(meetingAlarms[0]);
  const secondAlarm = harness.fireAlarm(meetingAlarms[1]);
  await Promise.all([firstAlarm, secondAlarm]);

  const state = await harness.getState();
  assert.equal(state.pendingChoice.records.length, 2);
  assert.equal(Object.keys(state.scheduled).length, 0);
  assert.equal(harness.tabs.length, 0);
  assert.equal(harness.notifications.size, 1);
  assert.equal(harness.getEventCalls.length, 1);
});

test("unconfirmed Zoom tests and chooser tabs release Calendar controls without opening twice", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const action of ["test", "chooser"]) {
    const first = futureEvent(), second = { ...first, id: "second" };
    const h = await createHarness({ listedEvents: [first, second], eventById: { [first.id]: first } });
    await h.fireAlarm(Object.keys((await h.getState()).scheduled)[0]);
    const [id] = h.notifications.keys();
    const started = deferred(), late = deferred();
    const { create } = h.chrome.tabs;
    h.chrome.tabs.create = async details => {
      await create(details);
      started.resolve();
      return late.promise;
    };
    const pending = action === "test" ? h.send({ type: "kosaji.testZoom" }) : h.clickNotification(id, 2);
    await started.promise;
    const next = h.send({ type: "kosaji.getSettings" });
    t.mock.timers.tick(8_000);
    const result = await Promise.race([next, new Promise(resolve => setImmediate(resolve))]);
    assert.equal(result?.ok, true);
    if (action === "test") {
      const response = await pending;
      assert.equal(response.code, "ZOOM_TEST_UNCONFIRMED");
      assert.match(response.message, /check your tabs/i);
    }
    late.resolve({ id: 7 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.tabs.length, 1);
    assert.equal(result.state.pendingChoice.records.length, 2);
  }
});

test("rapid conflict-notification clicks open only one chooser tab", async () => {
  const first = futureEvent({ id: "meeting-a", summary: "Meeting A" });
  const second = futureEvent({
    id: "meeting-b",
    summary: "Meeting B",
    start: first.start,
    end: first.end
  });
  const harness = await createHarness({
    listedEvents: [first, second],
    eventById: { [first.id]: first, [second.id]: second }
  });
  const meetingAlarms = [...harness.alarms.keys()].filter(
    (name) => name.startsWith("kosaji.meeting.")
  );
  await Promise.all(meetingAlarms.map((name) => harness.fireAlarm(name)));
  const notificationId = [...harness.notifications.keys()][0];

  await harness.clickNotification(notificationId, 2);

  assert.equal(harness.tabs.length, 1);
  assert.equal(new URL(harness.tabs[0].url).searchParams.get("choice"), String((await harness.getState()).pendingChoice.startMs));
});

test("Pause today wakes at local midnight for early meetings without catching up on yesterday", async () => {
  const midnight = new Date(2030, 5, 4).getTime();
  const at = (id, offset) => futureEvent({ id, start: { dateTime: new Date(midnight + offset).toISOString() },
    end: { dateTime: new Date(midnight + 1_800_000).toISOString() } });
  const previous = at("previous", -60_000);
  const early = at("early", 60_000);
  const options = { nowMs: midnight - 5 * 60_000, listedEvents: [previous, early], eventById: { previous, early } };
  const harness = await createHarness(options);
  assert.equal((await harness.send({ type: "kosaji.pauseToday" })).ok, true);
  const wake = "kosaji.calendar.resume";
  assert.equal(harness.alarms.get(wake)?.when, midnight);
  assert.equal(harness.badgeText, "II");
  assert.deepEqual(Object.keys((await harness.getState()).scheduled), []);
  options.nowMs = midnight;
  await harness.fireAlarm(wake);
  assert.equal(harness.alarms.has(wake), false);
  assert.notEqual(harness.badgeText, "II");
  const records = Object.values((await harness.getState()).scheduled);
  assert.deepEqual(records.map(record => record.eventId), ["early"]);
  assert.equal(records[0].openAtMs, midnight + 500);
  options.nowMs = records[0].openAtMs;
  await harness.fireAlarm(records[0].alarmName);
  assert.equal(harness.tabs.length, 1);
  assert.deepEqual(harness.getEventCalls, ["early"]);
});

test("a sync crossing midnight uses the current pause, end time and launch window", async () => {
  const midnight = new Date(2030, 5, 4).getTime();
  const at = (id, start, end) => futureEvent({
    id, start: { dateTime: new Date(midnight + start).toISOString() },
    end: { dateTime: new Date(midnight + end).toISOString() }
  });
  const listedEvents = [
    at("previous", -1000, 60_000), at("ended", 0, 1000),
    at("late", 1000, 60_000), at("upcoming", 30_000, 60_000)
  ];
  for (const pausedUntil of [new Date(midnight).toISOString(), null]) {
    const options = {
      nowMs: midnight - 5000, listedEvents, syncSettings: { pausedUntil, maximumLateMinutes: 0 },
      onListRequest() { options.nowMs = midnight + 5000; }
    };
    const harness = await createHarness(options);
    const state = await harness.getState();
    const records = Object.values(state.scheduled);
    assert.deepEqual(records.map(record => record.eventId), ["upcoming"]);
    assert.equal(records[0].openAtMs, options.nowMs + 500);
    assert.equal(Date.parse(state.lastSyncAttemptAt), midnight - 5000);
    assert.equal(Date.parse(state.lastSyncAt), options.nowMs);
  }
});

test("a failed sync retains the midnight wake but stale alarms cannot launch yesterday's meeting", async () => {
  const midnight = new Date(2030, 5, 4).getTime();
  const event = futureEvent({ start: { dateTime: new Date(midnight - 60_000).toISOString() },
    end: { dateTime: new Date(midnight + 60_000).toISOString() } });
  const options = { nowMs: midnight - 5 * 60_000, listedEvents: [event], eventById: { [event.id]: event } };
  const harness = await createHarness(options);
  const [record] = Object.values((await harness.getState()).scheduled);
  const wake = "kosaji.calendar.resume";
  options.listFailureStatus = 403;
  await harness.changeSyncedSettings({ pausedUntil: new Date(midnight).toISOString() });
  assert.equal(harness.alarms.get(wake)?.when, midnight);
  options.nowMs = midnight;
  await harness.fireAlarm(record.alarmName);
  assert.equal(harness.tabs.length, 0);
  assert.equal(harness.getEventCalls.length, 0);
  assert.equal((await harness.send({ type: "kosaji.disconnect" })).ok, true);
  await harness.changeSyncedSettings({ pausedUntil: Settings.pauseUntilTomorrow(new Date(midnight)) });
  assert.equal((await harness.send({ type: "kosaji.authorize" })).ok, false);
  assert.equal(harness.alarms.has(wake), false);
});

test("Calendar restores the pause wake on restart and clears it on resume, disable and disconnect", async () => {
  const nowMs = new Date(2030, 2, 1, 12).getTime();
  const pausedUntil = Settings.pauseUntilTomorrow(new Date(nowMs));
  const wake = "kosaji.calendar.resume";
  for (const request of [{ type: "kosaji.resume" }, { type: "kosaji.disconnect" },
    { type: "kosaji.updateSettings", settings: { meetingLaunchEnabled: false } }]) {
    const harness = await createHarness({ nowMs, syncSettings: { pausedUntil } });
    assert.equal(harness.alarms.get(wake)?.when, Date.parse(pausedUntil));
    await harness.changeSyncedSettings({ pausedUntil: new Date(nowMs + 60_000).toISOString() });
    assert.equal(harness.alarms.get(wake)?.when, nowMs + 60_000);
    assert.equal((await harness.send(request)).ok, true);
    assert.equal(harness.alarms.has(wake), false);
  }
});

test("disabling Meeting Launch hides its pause badge without discarding the pause", async () => {
  const pausedUntil = new Date(Date.now() + 60 * 60_000).toISOString();
  const harness = await createHarness({ syncSettings: { pausedUntil } });
  await harness.send({ type: "kosaji.refresh" });
  assert.equal(harness.badgeText, "II");
  for (const meetingLaunchEnabled of [false, true]) {
    const reply = await harness.send({ type: "kosaji.updateSettings", settings: { meetingLaunchEnabled } });
    assert.equal(reply.settings.pausedUntil, pausedUntil);
    assert.equal(harness.badgeText, meetingLaunchEnabled ? "II" : "");
  }
});

test("pause, resume, disconnect, and explicit reconnect preserve user intent", async () => {
  const listed = futureEvent();
  const harness = await createHarness({
    listedEvents: [listed],
    eventById: { [listed.id]: listed }
  });

  const paused = await harness.send({ type: "kosaji.pauseToday" });
  assert.equal(paused.ok, true);
  assert.equal(paused.paused, true);
  assert.equal(
    [...harness.alarms.keys()].some((name) => name.startsWith("kosaji.meeting.")),
    false
  );

  const resumed = await harness.send({ type: "kosaji.resume" });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.paused, false);
  assert.equal(
    [...harness.alarms.keys()].some((name) => name.startsWith("kosaji.meeting.")),
    true
  );

  const disconnected = await harness.send({ type: "kosaji.disconnect" });
  assert.equal(disconnected.ok, true);
  assert.equal(disconnected.connected, false);
  assert.equal((await harness.getState()).authorizationDisabled, true);

  const refreshed = await harness.send({ type: "kosaji.refresh" });
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.connected, false);

  const reconnected = await harness.send({ type: "kosaji.authorize" });
  assert.equal(reconnected.ok, true);
  assert.equal(reconnected.connected, true);
  assert.equal((await harness.getState()).authorizationDisabled, false);
});

test("a damaged cached alarm cannot replace the sync timer, skip another meeting or run a recheck", async () => {
  const event = futureEvent();
  const next = futureEvent({ id: "next" });
  const harness = await createHarness({ listedEvents: [event, next], eventById: { [event.id]: event } });
  const state = await harness.getState();
  const [record, valid] = Object.values(state.scheduled);
  const timer = harness.alarms.get("kosaji.calendar.sync");
  harness.replaceStoredState({ ...state, scheduled: [record] });
  assert.deepEqual(Object.keys((await harness.getState()).scheduled), []);
  for (const damage of [
    { alarmName: "kosaji.calendar.sync" }, { eventId: next.id }, { startMs: record.startMs + 1 },
    { key: valid.key }, { openAtMs: String(record.openAtMs) }, { eventId: [event.id] }
  ]) {
    harness.replaceStoredState({ ...state, scheduled: {
      ...state.scheduled, [record.alarmName]: { ...record, ...damage }
    } });
    await harness.fireAlarm(record.alarmName);
    assert.deepEqual(harness.getEventCalls, []);
    assert.equal(harness.tabs.length, 0);
    assert.deepEqual(Object.keys((await harness.getState()).scheduled), [valid.alarmName]);
  }
  harness.replaceStoredState({ ...state, scheduled: {
    [valid.alarmName]: valid, "kosaji.calendar.sync": record, "kosaji.meeting.invalid": null
  } });
  harness.setCalendarEvents([]);
  harness.failNextAlarmRead();
  assert.equal((await harness.send({ type: "kosaji.refresh" })).ok, false);
  assert.equal(harness.alarms.get("kosaji.calendar.sync"), timer);
  assert.equal(harness.alarms.has(valid.alarmName), true);
  assert.equal(harness.alarms.has(record.alarmName), false);
});

test("lost alarm callbacks release the Calendar queue and restore the last confirmed schedule", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const method of ["getAll", "clear", "create"]) {
    const first = futureEvent();
    const harness = await createHarness({ listedEvents: [first] });
    const previous = await harness.getState();
    const [oldName] = Object.keys(previous.scheduled);
    const alarms = harness.chrome.alarms;
    const original = alarms[method];
    const started = deferred(), late = deferred();
    alarms[method] = (...args) => {
      if (method === "clear" && args[0] !== oldName) return original(...args);
      alarms[method] = original;
      started.resolve();
      if (method === "create") {
        original(...args);
        return late.promise;
      }
      const reply = args.pop();
      original(...args, value => late.promise.then(() => reply(value)));
    };
    harness.setCalendarEvents([{ ...first, id: "new-meeting" }]);
    const refresh = harness.send({ type: "kosaji.refresh" });
    await started.promise;
    const settings = harness.send({ type: "kosaji.getSettings" });
    t.mock.timers.tick(8_000);
    const result = await Promise.race([refresh, new Promise(resolve => setImmediate(resolve))]);
    assert.equal(result?.code, "CHROME_RESPONSE_TIMEOUT", method);
    assert.deepEqual((await settings).state.scheduled, previous.scheduled);
    assert.deepEqual([...harness.alarms.keys()], ["kosaji.calendar.sync", oldName]);
    assert.equal((await harness.send({ type: "kosaji.refresh" })).ok, true);
    late.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(harness.alarms.has(oldName), false);
    assert.equal(harness.alarms.size, 2);
  }
});

test("suspension cannot turn an overdue alarm listing into a new schedule", async () => {
  const options = { nowMs: Date.now(), listedEvents: [futureEvent()] };
  const harness = await createHarness(options);
  const before = await harness.getState();
  harness.setCalendarEvents([]);
  const { getAll } = harness.chrome.alarms;
  harness.chrome.alarms.getAll = callback => {
    harness.chrome.alarms.getAll = getAll;
    queueMicrotask(() => {
      options.nowMs += 8_000;
      getAll(callback);
    });
  };
  const result = await harness.send({ type: "kosaji.refresh" });
  assert.equal(result.code, "CHROME_RESPONSE_TIMEOUT");
  const after = await harness.getState();
  assert.equal(after.lastSyncError, result.message);
  assert.deepEqual(after.scheduled, before.scheduled);
  assert.ok(harness.alarms.has(Object.keys(before.scheduled)[0]));
});

test("a failed schedule replacement restores the last successful events, sync time and alarms", async () => {
  for (const fail of ["failNextAlarmRead", "failNextAlarmCreation", "failNextStateSave"]) {
    const first = futureEvent({ id: "current" });
    const options = { listedEvents: [first], nowMs: Date.now() };
    const harness = await createHarness(options);
    const previous = await harness.getState();
    const [oldName] = Object.keys(previous.scheduled);
    const oldAlarm = harness.alarms.get(oldName);
    const replacement = { ...first, id: "replacement" };
    harness.setCalendarEvents([replacement]);
    options.nowMs += 1000;
    harness[fail]();
    assert.equal((await harness.send({ type: "kosaji.refresh" })).ok, false, fail);
    const failed = await harness.getState();
    assert.deepEqual(failed.events, previous.events, fail);
    assert.deepEqual(failed.scheduled, previous.scheduled, fail);
    assert.equal(failed.lastSyncAt, previous.lastSyncAt, fail);
    assert.equal(Date.parse(failed.lastSyncAttemptAt), options.nowMs);
    assert.ok(failed.lastSyncError);
    assert.equal(failed.diagnostics.at(-1).outcome, "failed");
    assert.deepEqual(failed.diagnostics.slice(0, -1), previous.diagnostics);
    assert.deepEqual(harness.alarms.get(oldName), oldAlarm);
    assert.equal(harness.alarms.size, 2);
    assert.equal((await harness.send({ type: "kosaji.refresh" })).ok, true);
    const recovered = await harness.getState();
    assert.equal(recovered.events[0].id, replacement.id);
    assert.equal(recovered.lastSyncError, null);
    assert.equal(harness.alarms.has(oldName), false);
    assert.ok(harness.alarms.has(Object.keys(recovered.scheduled)[0]));
  }
});

test("dashboard preserves its last schedule and a safe warning when Chrome rejects alarm changes", async () => {
  for (const method of ["getAll", "clear", "create"]) {
    const event = futureEvent();
    const h = await createHarness({ listedEvents: [event] });
    const before = await h.getState();
    before.lastSyncAt = before.lastSyncAttemptAt = new Date(Date.now() - 300_000).toISOString();
    await h.setState(before);
    h.setCalendarEvents([{ ...event, id: "other" }]);
    const alarms = h.chrome.alarms, original = alarms[method];
    alarms[method] = (...args) => {
      alarms[method] = original;
      if (method === "create") return Promise.reject(new Error("private meeting details"));
      if (method === "getAll") throw new Error("private meeting details");
      h.chrome.runtime.lastError = { message: "private meeting details" };
      args.at(-1)();
      h.chrome.runtime.lastError = null;
    };
    const result = await h.send({ type: "kosaji.getDashboard" });
    assert.equal(result.ok, true, method);
    assert.equal(result.connected, true);
    assert.match(result.lastSyncError, /alarm/i);
    assert.doesNotMatch(result.lastSyncError, /private/);
    const { report } = await h.send({ type: "kosaji.exportDiagnostics" });
    assert.equal(report.lastSyncError, result.lastSyncError);
    assert.equal(report.diagnostics.at(-1).code, "CALENDAR_ALARM_FAILED");
    assert.deepEqual((await h.getState()).scheduled, before.scheduled);
    assert.equal((await h.send({ type: "kosaji.refresh" })).lastSyncError, null);
  }
});

test("a second alarm failure is recorded and a later sync can repair the schedule", async () => {
  const first = futureEvent();
  const harness = await createHarness({ listedEvents: [first] });
  const previous = await harness.getState();
  harness.setCalendarEvents([{ ...first, id: "replacement" }]);
  harness.failNextAlarmCreation();
  harness.failNextAlarmCreation();
  assert.equal((await harness.send({ type: "kosaji.refresh" })).ok, false);
  const failed = await harness.getState();
  assert.deepEqual(failed.events, previous.events);
  assert.equal(failed.diagnostics.at(-1).outcome, "restore_failed");
  assert.equal(failed.diagnostics.at(-2).outcome, "failed");
  assert.deepEqual([...harness.alarms.keys()], ["kosaji.calendar.sync"]);
  await harness.fireAlarm("kosaji.calendar.sync");
  const current = await harness.getState();
  assert.equal(current.events[0].id, "replacement");
  assert.ok(harness.alarms.has(Object.keys(current.scheduled)[0]));
});

test("rolling back a schedule after a pause never re-arms the previous meeting", async () => {
  const harness = await createHarness({ listedEvents: [futureEvent()] });
  const [name] = Object.keys((await harness.getState()).scheduled);
  harness.failNextStateSave();
  assert.equal((await harness.send({ type: "kosaji.pauseToday" })).ok, false);
  assert.equal(harness.alarms.has(name), false);
  assert.ok(harness.alarms.has("kosaji.calendar.resume"));
  assert.deepEqual(Object.keys((await harness.getState()).scheduled), []);
  await harness.fireAlarm(name);
  assert.deepEqual(harness.getEventCalls, []);
});

test("a sync leaves an unchanged Chrome alarm in place and repairs a missing one", async () => {
  const first = futureEvent();
  const harness = await createHarness({ listedEvents: [first] });
  const [name] = Object.keys((await harness.getState()).scheduled);
  const original = harness.alarms.get(name);
  harness.setCalendarEvents([{ ...first, summary: "Updated title" }]);
  assert.equal((await harness.send({ type: "kosaji.refresh" })).ok, true);
  assert.equal(harness.alarms.get(name), original);
  assert.equal((await harness.getState()).scheduled[name].title, "Updated title");
  harness.alarms.delete(name);
  assert.equal((await harness.send({ type: "kosaji.refresh" })).ok, true);
  assert.deepEqual(harness.alarms.get(name), original);
  const result = await harness.send({ type: "kosaji.updateSettings", settings: { leadTimeMinutes: 1 } });
  assert.equal(result.ok, true);
  assert.equal(harness.alarms.get(name).scheduledTime, original.scheduledTime + 120_000);
  harness.setCalendarEvents([]);
  assert.equal((await harness.send({ type: "kosaji.refresh" })).ok, true);
  assert.deepEqual([...harness.alarms.keys()], ["kosaji.calendar.sync"]);
});

test("startup and refresh repair the periodic sync timer without moving a healthy one", async () => {
  const harness = await createHarness();
  const name = "kosaji.calendar.sync";
  const original = harness.alarms.get(name);
  assert.equal(original.periodInMinutes, 10);
  await harness.startup();
  assert.equal(harness.alarms.get(name), original);
  harness.alarms.set(name, { name, scheduledTime: Date.now() + 5000 });
  await harness.startup();
  assert.deepEqual(harness.alarms.get(name), original);
  harness.alarms.set(name, { ...original, periodInMinutes: 60 });
  assert.equal((await harness.send({ type: "kosaji.refresh" })).ok, true);
  assert.deepEqual(harness.alarms.get(name), original);
  harness.alarms.delete(name);
  assert.equal((await harness.send({ type: "kosaji.refresh" })).ok, true);
  assert.deepEqual(harness.alarms.get(name), original);
});

test("refresh replaces a recurring meeting alarm even when its next time matches", async () => {
  const harness = await createHarness({ listedEvents: [futureEvent()] });
  const [name] = Object.keys((await harness.getState()).scheduled);
  const original = harness.alarms.get(name);
  harness.alarms.set(name, { ...original, periodInMinutes: 1 });
  assert.equal((await harness.send({ type: "kosaji.refresh" })).ok, true);
  assert.deepEqual(harness.alarms.get(name), original);
});

test("Chrome alarm API failures are surfaced instead of silently ignored", async () => {
  const harness = await createHarness();
  const expected = { code: "CALENDAR_ALARM_FAILED", message: /Could not update meeting alarms/u };
  await assert.rejects(harness.probeAlarmRead(), expected);
  await assert.rejects(harness.probeAlarmCreation(), expected);
});

test("an automatic launch stays skipped when the Zoom URL changed at re-check", async () => {
  const listed = futureEvent();
  const changed = {
    ...listed,
    conferenceData: {
      entryPoints: [{
        entryPointType: "video",
        uri: "https://zoom.us/j/987654321"
      }]
    }
  };
  const harness = await createHarness({
    listedEvents: [listed],
    eventById: { [listed.id]: changed }
  });
  const meetingAlarm = [...harness.alarms.keys()].find(
    (name) => name.startsWith("kosaji.meeting.")
  );

  await harness.fireAlarm(meetingAlarm);

  const event = Core.normalizeEvent(listed, Settings.DEFAULT_SETTINGS);
  const state = await harness.getState();
  assert.equal(harness.tabs.length, 0);
  assert.equal(state.skippedKeys.includes(Core.meetingKey(event)), true);
  assert.equal(Object.keys(state.scheduled).length, 0);
  assert.equal(harness.notifications.size, 1);
});

test("an automatic launch rejects a meeting shortened to end before re-check", async () => {
  const listed = futureEvent({
    start: { dateTime: new Date(Date.now() - 60_000).toISOString() }
  });
  const changed = { ...listed, end: { dateTime: new Date(Date.now() - 1_000).toISOString() } };
  const harness = await createHarness({
    listedEvents: [listed], eventById: { [listed.id]: changed }
  });
  const alarm = [...harness.alarms.keys()].find(name => name.startsWith("kosaji.meeting."));
  assert.ok(alarm);
  await harness.fireAlarm(alarm);
  assert.equal(harness.tabs.length, 0);
  const key = Core.meetingKey(Core.normalizeEvent(listed, Settings.DEFAULT_SETTINGS));
  assert.equal((await harness.getState()).skippedKeys.includes(key), true);
});

test("an automatic launch stays skipped when Calendar re-check fails", async () => {
  const listed = futureEvent();
  const harness = await createHarness({
    listedEvents: [listed],
    eventById: {}
  });
  const meetingAlarm = [...harness.alarms.keys()].find(
    (name) => name.startsWith("kosaji.meeting.")
  );

  await harness.fireAlarm(meetingAlarm);

  const event = Core.normalizeEvent(listed, Settings.DEFAULT_SETTINGS);
  const state = await harness.getState();
  assert.equal(harness.tabs.length, 0);
  assert.equal(state.skippedKeys.includes(Core.meetingKey(event)), true);
  assert.equal(Object.keys(state.scheduled).length, 0);
  assert.equal(harness.notifications.size, 1);
});

test("an automatic launch that becomes too late during re-check stays closed", async () => {
  const start = new Date(Date.now() + 60_000);
  const listed = futureEvent({
    start: { dateTime: start.toISOString() },
    end: { dateTime: new Date(start.getTime() + 30 * 60_000).toISOString() }
  });
  const gate = deferred();
  const options = {
    nowMs: start.getTime() - 1_000,
    listedEvents: [listed],
    eventById: { [listed.id]: listed },
    getEventGate: gate,
    syncSettings: { maximumLateMinutes: 0 }
  };
  const harness = await createHarness(options);
  const meetingAlarm = [...harness.alarms.keys()].find(
    (name) => name.startsWith("kosaji.meeting.")
  );

  const firing = harness.fireAlarm(meetingAlarm);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(harness.getEventCalls, [listed.id]);
  options.nowMs = start.getTime() + 1;
  harness.releaseGetEventGate();
  await firing;

  assert.equal(harness.tabs.length, 0);
  const event = Core.normalizeEvent(listed, Settings.DEFAULT_SETTINGS);
  const state = await harness.getState();
  assert.equal(state.skippedKeys.includes(Core.meetingKey(event)), true);
  assert.equal(state.diagnostics.at(-1).outcome, "stale_after_recheck");
});

async function twoChoiceGroups() {
  const base = futureEvent({ id: "a" });
  const later = futureEvent({ id: "c", start: { dateTime: new Date(new Date(base.start.dateTime).getTime() + 60000).toISOString() } });
  const events = [base, { ...base, id: "b" }, later, { ...later, id: "d" }];
  const h = await createHarness({ listedEvents: events, eventById: Object.fromEntries(events.map(event => [event.id, event])) });
  const records = Object.values((await h.getState()).scheduled);
  return { h, events, first: records.find(record => record.eventId === "a"), second: records.find(record => record.eventId === "c") };
}

test("unknown chooser IDs and notification buttons cannot act on pending groups", async () => {
  const { h, first } = await twoChoiceGroups();
  await h.fireAlarm(first.alarmName);
  for (const choiceId of ["constructor", "toString", "__proto__", "", [String(first.startMs)]]) {
    const result = await h.send({ type: "kosaji.getPendingChoice", choiceId });
    assert.equal(result.pendingChoice, null);
    assert.equal((await h.send({ type: "kosaji.skipPendingChoice", choiceId })).code, "CHOICE_NOT_FOUND");
  }
  for (const index of [-1, 2, "1"]) {
    await h.clickNotificationButton(`kosaji.conflict.${first.startMs}`, index);
  }
  const state = await h.getState();
  assert.equal(state.pendingChoice.id, String(first.startMs));
  assert.equal(state.skippedKeys.length, 0);
  assert.equal(h.tabs.length, 0);
});

test("pending groups survive restart and old notification buttons target only their group", async () => {
  const { h, events, first, second } = await twoChoiceGroups();
  await h.fireAlarm(first.alarmName);
  await h.fireAlarm(second.alarmName);
  const saved = await h.getState();
  assert.equal(Object.keys(saved.pendingChoices).length, 2);
  const restarted = await createHarness({ localState: saved, listedEvents: events, eventById: Object.fromEntries(events.map(event => [event.id, event])) });
  assert.equal(Object.keys((await restarted.getState()).pendingChoices).length, 2);
  assert.equal(Object.keys((await restarted.getState()).scheduled).length, 0);
  await restarted.clickNotificationButton(`kosaji.conflict.${first.startMs}`, 1);
  const state = await restarted.getState();
  assert.equal(Object.keys(state.pendingChoices).length, 1);
  assert.equal(state.pendingChoice.id, String(second.startMs));
  assert.ok(state.skippedKeys.includes(first.key));
  assert.ok(!state.skippedKeys.includes(second.key));
  await restarted.clickNotificationButton(`kosaji.conflict.${first.startMs}`, 1);
  await restarted.clickNotification(`kosaji.conflict.${first.startMs}`);
  assert.equal(restarted.tabs.length, 0);
  assert.equal(Object.keys((await restarted.getState()).pendingChoices).length, 1);
  const stale = await restarted.send({ type: "kosaji.openChoice", key: second.key, choiceId: String(first.startMs) });
  assert.equal(stale.code, "CHOICE_NOT_FOUND");
  assert.equal((await restarted.send({ type: "kosaji.skipPendingChoice" })).code, "CHOICE_NOT_FOUND");
});

test("retention clears only expired meeting prompts and clears all when the cache expires", async () => {
  const { h, first, second } = await twoChoiceGroups();
  await h.fireAlarm(first.alarmName);
  await h.fireAlarm(second.alarmName);
  const state = await h.getState();
  state.pendingChoices[String(first.startMs)].createdAt = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
  await h.setState(state);
  assert.deepEqual([...h.notifications.keys()], [`kosaji.conflict.${second.startMs}`]);
  const remaining = await h.getState();
  remaining.lastSyncAt = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
  await h.setState(remaining);
  assert.equal(h.notifications.size, 0);
});

test("choice save failure preserves earlier choices and new group alarms", async () => {
  const { h, first, second } = await twoChoiceGroups();
  await h.fireAlarm(first.alarmName);
  h.failNextStateSave();
  await h.fireAlarm(second.alarmName);
  await h.waitForIdle();
  const state = await h.getState();
  assert.equal(Object.keys(state.pendingChoices).length, 1);
  assert.equal(state.pendingChoice.id, String(first.startMs));
  assert.ok(h.alarms.has(second.alarmName));
  await h.fireAlarm(second.alarmName);
  assert.equal(Object.keys((await h.getState()).pendingChoices).length, 2);
});
