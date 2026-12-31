import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const catalogs = Object.fromEntries(["en", "ja"].map(locale => [
  locale, JSON.parse(readFileSync(new URL(`../packages/extension/_locales/${locale}/messages.json`, import.meta.url))),
]));

function translated(key) {
  for (const catalog of Object.values(catalogs)) assert.ok(catalog[key]?.message, key);
  return catalogs.ja[key].message;
}

function template(file) {
  return readFileSync(new URL(`../packages/extension/src/${file}.html`, import.meta.url), "utf8");
}

function elementIds(source) {
  return Array.from(source.matchAll(/\sid="([^"]+)"/g), match => match[1]);
}

for (const file of ["popup", "options"]) {
  test(`${file} controls have unique IDs and labels in both supported languages`, () => {
    const source = template(file);
    const ids = elementIds(source);
    assert.equal(new Set(ids).size, ids.length);
    for (const [, key] of source.matchAll(/\sdata-i18n(?:-title)?="([^"]+)"/g)) translated(key);
    for (const [button] of source.matchAll(/<button\b[^>]*>/g)) {
      assert.match(button, /\sdata-i18n="[^"]+"/);
      assert.match(button, /\stype="button"/);
    }
    for (const [, labels] of source.matchAll(/\saria-labelledby="([^"]+)"/g)) {
      for (const id of labels.split(/\s+/)) assert.ok(ids.includes(id), id);
    }
  });
}

async function ui(file, options = {}) {
  const selectors = new Set(elementIds(template(file)).map(id => "#" + id));
  const elements = new Map();
  const callbacks = [];
  const copied = [];
  let closed = false;
  const page = new EventTarget();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, { dataset: {}, textContent: "", listeners: {},
      focus() { document.activeElement = this; page.dispatchEvent(new Event("focusin")); },
      get disabled() { return Boolean(this.busy); },
      set disabled(value) {
        this.busy = value;
        if (value && document.activeElement === this) document.activeElement = document.body;
      },
      addEventListener(type, fn) { this.listeners[type] = fn; }, replaceChildren(...children) { this.children = children; } });
    return elements.get(id);
  };
  globalThis.document = { documentElement: {}, body: {}, hasFocus: () => !options.background,
    addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page),
    querySelector(selector) {
      assert.ok(selectors.has(selector), `${file}.html is missing ${selector}`);
      return element(selector);
    },
    createElement: () => ({ textContent: "" }),
    querySelectorAll: (selector) => selector.includes("title")
      ? [{ dataset: { i18nTitle: "settings_title" } }] : [{ dataset: { i18n: "brand_tagline" } }, { dataset: { i18n: "missing" } }] };
  globalThis.chrome = { i18n: { getMessage: (key) => key === "missing" ? "" : translated(key), getUILanguage: () => "ja-JP" },
    windows: { async getCurrent() { return { id: 8 }; } },
    sidePanel: { async open() { throw new Error("panel unavailable"); } },
    runtime: { lastError: options.lastError, sendMessage(message, callback) {
      callbacks.push({ message, callback });
    }, async openOptionsPage() { element("options").opened = true; } } };
  globalThis.window = Object.assign(new EventTarget(), { close() { closed = true; } });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { async writeText(value) {
    if (options.clipboardFails) throw new Error("clipboard unavailable");
    await options.clipboardReady;
    copied.push(value);
  } } } });
  await import(`../packages/extension/src/${file}.js`);
  return { element, callbacks, copied, closed: () => closed,
    latestStatus: () => callbacks.findLast(entry => entry.message.type === "kosaji.popupStatus").callback };
}

test("popup reports each readiness state and keeps action failures visible", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const h = await ui("popup");
  await h.element("#panel").listeners.click();
  assert.equal(h.element("#settings-feedback").textContent, translated("panel_failed"));
  const initial = h.latestStatus();
  const openOptionsPage = chrome.runtime.openOptionsPage;
  h.element("#settings").focus();
  chrome.runtime.openOptionsPage = () => undefined;
  await h.element("#settings").listeners.click();
  assert.equal(h.closed(), false);
  assert.equal(h.element("#settings").disabled, false);
  chrome.runtime.openOptionsPage = async () => { throw new Error("Cannot open tab"); };
  await h.element("#settings").listeners.click();
  assert.equal(h.closed(), false);
  assert.equal(h.element("#settings").disabled, false);
  assert.equal(h.element("#settings-feedback").textContent, translated("settings_open_failed"));
  assert.equal(document.activeElement, h.element("#settings"));
  chrome.runtime.openOptionsPage = openOptionsPage;
  const refresh = h.element("#refresh");
  assert.equal(refresh.disabled, true);
  t.mock.timers.tick(25_000);
  assert.equal(refresh.disabled, false);
  assert.equal(h.element("#status").textContent, translated("status_unavailable"));
  refresh.focus();
  refresh.listeners.click();
  initial({ connected: false });
  assert.equal(refresh.disabled, true);
  const slowCheck = h.latestStatus();
  assert.equal(h.element("#status").textContent, translated("status_checking"));
  assert.equal(h.element("#settings-feedback").textContent, translated("settings_open_failed"));
  h.element("#authorize").listeners.click();
  t.mock.timers.tick(30_000);
  assert.equal(h.element("#authorize").disabled, true, "consent is independent of read timeouts");
  h.callbacks.at(-1).callback({ ok: true });
  slowCheck({ connected: true });
  assert.equal(h.element("#authorization").textContent, translated("document_authorized"));
  h.latestStatus()(null);
  assert.equal(document.activeElement, refresh);
  assert.equal(h.element("#authorization").textContent, "");
  const ready = { connected: true, bridgeVersionCompatible: true, googleAuthorized: true,
    activeDocument: true, documentAuthorized: true, pickerConfigured: true };
  for (const response of [
    [], {}, "ready", { ...ready, errorCode: "" }, { ...ready, accessCheckError: false },
    { ...ready, googleAuthorized: false }, { ...ready, activeDocument: false },
    { ...ready, connected: false }, { ...ready, accessCheckError: "DOCUMENT_CHECK_FAILED" },
    ...Object.keys(ready).map(key => ({ ...ready, [key]: "false" })),
  ]) {
    refresh.listeners.click();
    h.latestStatus()(response);
    assert.equal(h.element("#status").textContent, translated("status_unavailable"), JSON.stringify(response));
    assert.equal(h.element("#status-dot").dataset.state, "error");
    assert.equal(refresh.disabled, false);
  }
  for (const [response, expected] of [
    [null, "status_unavailable"], [{ connected: false, errorCode: "STATUS_FAILED" }, "status_unavailable"],
    [{ connected: false }, "status_bridge_missing"],
    [{ connected: true }, "status_version_mismatch"],
    [{ connected: true, bridgeVersionCompatible: true }, "status_document_missing"],
    [{ connected: true, bridgeVersionCompatible: true, activeDocument: true }, "status_document_unauthorized"],
    [{ connected: true, bridgeVersionCompatible: true, activeDocument: true, accessCheckError: "GOOGLE_AUTH_REQUIRED" }, "google_auth_required"],
    [{ connected: true, bridgeVersionCompatible: true, activeDocument: true, accessCheckError: "DOCS_API_NOT_ENABLED" }, "docs_api_disabled"],
    [{ connected: true, bridgeVersionCompatible: true, activeDocument: true, accessCheckError: "DOCUMENT_CHECK_FAILED" }, "document_check_failed"],
    [{ connected: true, bridgeVersionCompatible: true, activeDocument: true, documentAuthorized: true }, "status_ready"],
  ]) {
    assert.equal(refresh.disabled, false);
    refresh.listeners.click();
    assert.equal(refresh.disabled, true);
    assert.equal(h.element("#status-dot").dataset.state, "checking");
    assert.equal(h.element("#status").textContent, translated("status_checking"));
    assert.equal(h.callbacks.at(-1).message.type, "kosaji.popupStatus");
    h.latestStatus()(response);
    assert.equal(h.element("#status").textContent, translated(expected));
  }
  assert.equal(refresh.disabled, false);
  assert.equal(h.element("#authorization").textContent, "");
  refresh.listeners.click();
  const staleGrant = h.latestStatus();
  h.element("#authorize").focus();
  h.element("#authorize").listeners.click();
  h.callbacks.at(-1).callback({ ok: false, code: "DOCUMENT_ACCESS_DENIED" });
  assert.equal(document.activeElement, h.element("#authorize"));
  staleGrant({ connected: true, bridgeVersionCompatible: true, activeDocument: true, documentAuthorized: true });
  assert.equal(h.element("#status").textContent, translated("status_unavailable"));
  assert.equal(h.element("#authorization").textContent, translated("document_access_denied"));
  assert.equal(refresh.disabled, false);
  h.element("#create").listeners.click();
  h.callbacks.at(-1).callback(null);
  const opening = Promise.withResolvers();
  chrome.runtime.openOptionsPage = () => opening.promise;
  const attempt = h.element("#settings").listeners.click();
  assert.equal(h.element("#settings-feedback").textContent, "");
  t.mock.timers.tick(10_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.element("#settings").disabled, false);
  assert.equal(h.element("#settings-feedback").textContent, translated("settings_open_failed"));
  assert.equal(h.element("#authorization").textContent, translated("document_create_unconfirmed"));
  opening.resolve();
  await attempt;
  assert.equal(h.closed(), false);
  const suspended = Promise.withResolvers();
  chrome.runtime.openOptionsPage = () => suspended.promise;
  const afterSleep = h.element("#settings").listeners.click();
  t.mock.timers.setTime(Date.now() + 10_001);
  suspended.resolve();
  await afterSleep;
  assert.equal(h.closed(), false);
  assert.equal(h.element("#settings").disabled, false);
  assert.equal(h.element("#settings-feedback").textContent, translated("settings_open_failed"));
  chrome.runtime.openOptionsPage = openOptionsPage;
  const actions = ["#create", "#authorize", "#choose"];
  refresh.listeners.click();
  const superseded = h.latestStatus();
  for (const id of actions) {
    h.element(id).listeners.click();
    const pendingAction = h.callbacks.at(-1);
    for (const action of actions) assert.equal(h.element(action).disabled, true);
    for (const action of actions) h.element(action).listeners.click();
    assert.equal(h.callbacks.at(-1), pendingAction, "a pending action cannot start another operation");
    pendingAction.callback({ ok: false });
    for (const action of actions) assert.equal(h.element(action).disabled, false);
    assert.equal(h.element("#authorization").textContent, translated("operation_failed"));
    const before = h.latestStatus();
    h.element(id).listeners.click();
    const retry = h.callbacks.at(-1);
    pendingAction.callback({ ok: true });
    assert.equal(h.callbacks.at(-1), retry, "a stale completion cannot start another setup check");
    assert.equal(h.element(id).disabled, true);
    assert.equal(h.closed(), false);
    retry.callback({ ok: true });
    if (id !== "#choose") {
      assert.notEqual(h.latestStatus(), before);
      superseded({ connected: false });
      assert.equal(refresh.disabled, true);
      assert.equal(h.element("#authorization").textContent, translated(id === "#create" ? "document_created" : "document_authorized"));
    }
  }
  assert.equal(h.closed(), true);
  let panelWindow;
  chrome.sidePanel.open = async ({ windowId }) => { panelWindow = windowId; };
  await h.element("#panel").listeners.click();
  assert.equal(panelWindow, 8);
  await h.element("#settings").listeners.click();
  assert.equal(h.element("options").opened, true);
  assert.equal(h.element("#settings-feedback").textContent, "");
  h.latestStatus()({ connected: true, bridgeVersionCompatible: true, activeDocument: true, documentAuthorized: true });
  initial({ connected: false });
  assert.equal(h.element("#status-dot").dataset.state, "ready");
  h.element("#choose").listeners.click();
  h.callbacks.at(-1).callback({ ok: false, code: "PICKER_NOT_CONFIGURED" });
  assert.equal(h.element("#authorization").textContent, translated("picker_not_configured"));
  assert.equal(h.element("#status-dot").dataset.state, "ready");
  h.element("#authorize").listeners.click();
  h.callbacks.at(-1).callback({ ok: false, message: "Synthetic failure" });
  assert.equal(h.element("#authorization").textContent, "Synthetic failure");
  for (const [code, key] of [
    ["PICKER_CANCELLED", "picker_cancelled"], ["PICKER_FAILED", "picker_failed"],
    ["PICKER_TABS_FAILED", "picker_tabs_failed"],
    ["PICKER_NO_RESPONSE", "picker_failed"], ["INVALID_PICKER_RESPONSE", "picker_failed"],
    ["INVALID_PICKER_ORIGIN", "picker_failed"], ["PICKER_STATE_MISMATCH", "picker_failed"],
    ["INVALID_DOCUMENT_ID", "picker_failed"], ["GOOGLE_AUTH_FAILED", "document_check_failed"],
    ["DOCS_API_TIMEOUT", "document_check_failed"], ["DOCS_API_ERROR", "document_check_failed"],
    ["DOCS_API_UNAVAILABLE", "document_check_failed"], ["DOCS_RESPONSE_TOO_LARGE", "document_check_failed"],
    ["REQUEST_EXPIRED", "document_check_failed"],
    ["PICKER_OPEN_FAILED", "picker_failed"], ["DOCUMENT_MISMATCH", "document_changed"],
    ["NO_ACTIVE_DOCUMENT", "status_document_missing"], ["DOCUMENT_ACCESS_DENIED", "document_access_denied"],
    ["GOOGLE_AUTH_REQUIRED", "google_auth_required"], ["DOCS_API_NOT_ENABLED", "docs_api_disabled"],
  ]) {
    h.element("#choose").listeners.click();
    h.callbacks.at(-1).callback({ ok: false, code, message: "Provider error" });
    assert.equal(h.element("#authorization").textContent, translated(key));
  }
  h.element("#authorize").listeners.click();
  chrome.runtime.lastError = { message: "Closed port" };
  h.callbacks.at(-1).callback({ ok: true });
  chrome.runtime.lastError = null;
  assert.equal(h.element("#authorization").textContent, translated("operation_failed"));
  assert.equal(h.element("#authorize").disabled, false);
  h.element("#authorize").listeners.click();
  chrome.runtime.sendMessage = () => { throw new Error("Service worker unavailable"); };
  h.callbacks.at(-1).callback({ ok: true });
  assert.equal(h.element("#status").textContent, translated("status_unavailable"));
  h.element("#authorize").listeners.click();
  assert.equal(h.element("#authorize").disabled, false);
  assert.equal(h.element("#authorization").textContent, translated("operation_failed"));
});

test("options displays companion compatibility and reports clipboard and command failures", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const options = { clipboardFails: false };
  const h = await ui("options", options);
  const initial = h.latestStatus();
  initial(null);
  assert.equal(h.element("#setup-progress").textContent, translated("status_unavailable"));
  const refresh = h.element("#refresh");
  assert.equal(refresh.disabled, false);
  for (const bad of [{ productVersion: ["private"] }, { pickerConfigured: "false" },
    { googleAuthorized: 1 }, { accessCheckError: {} }, { googleAuthorized: true, accessCheckError: "GOOGLE_AUTH_REQUIRED" },
    { documentAuthorized: true, activeDocument: false }]) {
    refresh.listeners.click();
    h.latestStatus()({ connected: true, activeDocument: true, ...bad });
    assert.equal(h.element("#setup-status").children.length, 0);
    assert.equal(h.element("#setup-progress").textContent, translated("status_unavailable"));
  }
  refresh.listeners.click();
  assert.equal(refresh.disabled, true);
  assert.equal(h.element("#setup-progress").textContent, translated("status_checking"));
  h.latestStatus()({ activeDocument: true, googleAuthorized: true, accessCheckError: "DOCUMENT_CHECK_FAILED" });
  assert.equal(h.element("#setup-status").children[7].textContent, translated("document_check_failed"));
  h.element("#diagnostics").focus();
  h.element("#diagnostics").listeners.click();
  const delayed = h.callbacks.at(-1);
  t.mock.timers.tick(25_000);
  assert.equal(h.element("#diagnostics").disabled, false);
  assert.equal(document.activeElement, h.element("#diagnostics"));
  assert.equal(h.element("#diagnostics-status").textContent, translated("diagnostics_unavailable"));
  await delayed.callback({ ok: true, report: "Stale diagnostics" });
  assert.equal(h.element("#diagnostics-output").hidden, true);
  assert.deepEqual(h.copied, []);
  h.element("#diagnostics").listeners.click();
  t.mock.timers.setTime(Date.now() + 26_000);
  await h.callbacks.at(-1).callback({ ok: true, report: "Late after sleep" });
  assert.equal(h.element("#diagnostics").disabled, false);
  assert.equal(h.element("#diagnostics-output").hidden, true);
  assert.deepEqual(h.copied, []);
  for (const moved of ["tab", "action"]) {
    const diagnostics = h.element("#diagnostics");
    diagnostics.focus();
    diagnostics.listeners.click();
    const report = h.callbacks.at(-1);
    if (moved === "tab") window.dispatchEvent(new Event("blur"));
    else {
      refresh.focus();
      refresh.listeners.click();
    }
    await report.callback({ ok: true, report: "Review only" });
    assert.equal(h.element("#diagnostics-status").textContent, translated("diagnostics_ready"));
    assert.deepEqual(h.copied, []);
    assert.equal(document.activeElement, document.body);
    if (moved === "action") {
      h.latestStatus()(null);
      assert.equal(document.activeElement, refresh);
    }
  }
  for (const clipboardFails of [false, true]) {
    options.clipboardFails = clipboardFails;
    assert.equal(refresh.disabled, false);
    refresh.listeners.click();
    assert.equal(h.element("#setup-status").children.length, 0);
    h.latestStatus()({ connected: true, bridgeVersionCompatible: !clipboardFails, productVersion: "test",
      googleAuthorized: true, activeDocument: true, documentAuthorized: !clipboardFails, pickerConfigured: !clipboardFails });
    assert.equal(h.element("#setup-status").children.length, 10);
    assert.equal(h.element("#setup-progress").textContent, "");
    assert.equal(h.element("#setup-status").children[3].textContent,
      translated(clipboardFails ? "setup_mismatch" : "setup_connected"));
    assert.equal(h.element("#setup-status").children[8].textContent, "Google Picker ページの URL");
    assert.equal(h.element("#setup-status").children[9].textContent,
      translated(clipboardFails ? "setup_unconfigured" : "setup_configured"));
    let release;
    options.clipboardReady = new Promise(resolve => { release = resolve; });
    h.element("#diagnostics").listeners.click();
    const copy = h.callbacks.at(-1).callback({ ok: true, report: "Kosaji synthetic diagnostics" });
    assert.equal(h.element("#diagnostics").disabled, true);
    release();
    await copy;
    assert.equal(h.element("#diagnostics").disabled, false);
    assert.equal(h.element("#diagnostics-output").value, "Kosaji synthetic diagnostics");
    assert.equal(h.element("#diagnostics-output").hidden, false);
    assert.equal(h.element("#select-report").hidden, false);
    assert.equal(h.element("#diagnostics-status").textContent, translated(clipboardFails ? "diagnostics_failed" : "diagnostics_copied"));
    h.element("#diagnostics").listeners.click(); await h.callbacks.at(-1).callback({ ok: false });
    assert.equal(h.element("#diagnostics-status").textContent, translated("diagnostics_unavailable"));
    assert.equal(h.element("#diagnostics-output").value, "");
    assert.equal(h.element("#diagnostics-output").hidden, true);
    assert.equal(h.element("#select-report").hidden, true);
    assert.equal(h.element("#diagnostics").disabled, false);
    for (const id of ["#choose", "#create"]) {
      h.element(id).listeners.click();
      assert.equal(h.element("#choose").disabled, true);
      assert.equal(h.element("#create").disabled, true);
      h.callbacks.at(-1).callback({ ok: false, message: "Synthetic failure" });
      assert.equal(h.element("#setup-action-status").textContent, "Synthetic failure");
      assert.equal(h.element("#diagnostics-status").textContent, translated("diagnostics_unavailable"));
      h.element(id).listeners.click(); h.callbacks.at(-1).callback({ ok: true });
      assert.equal(h.element(id).disabled, false);
      const confirmation = translated(id === "#choose" ? "documents_verified" : "document_created");
      assert.equal(h.element("#setup-action-status").textContent, confirmation);
      h.latestStatus()({ errorCode: "STATUS_FAILED" });
      assert.equal(h.element("#setup-action-status").textContent, confirmation);
      assert.equal(h.element("#setup-progress").textContent, translated("status_unavailable"));
    }
  }
  refresh.listeners.click();
  h.latestStatus()({ productVersion: "test", connected: false, activeDocument: false });
  initial({ errorCode: "STATUS_FAILED" });
  assert.equal(h.element("#setup-status").children[3].textContent, translated("setup_disconnected"));
  assert.equal(h.element("#setup-status").children[5].textContent, translated("setup_not_granted"));
  assert.equal(h.element("#setup-status").children[7].textContent, translated("setup_not_open"));
  h.element("#choose").listeners.click();
  h.callbacks.at(-1).callback({ ok: false, code: "GOOGLE_AUTH_REQUIRED" });
  assert.equal(h.element("#setup-status").children.length, 0);
  assert.equal(h.element("#setup-progress").textContent, translated("status_unavailable"));
  assert.equal(h.element("#setup-action-status").textContent, translated("google_auth_required"));
  refresh.listeners.click();
  h.latestStatus()({ errorCode: "STATUS_FAILED" });
  assert.equal(h.element("#setup-status").children.length, 0);
  assert.equal(h.element("#setup-progress").textContent, translated("status_unavailable"));
  for (const [response, key] of [
    [null, "document_create_unconfirmed"],
    [{}, "document_create_unconfirmed"],
    [{ ok: "true" }, "document_create_unconfirmed"],
    [{ ok: false, code: "DOCUMENT_CREATE_UNCONFIRMED" }, "document_create_unconfirmed"],
    [{ ok: false, code: "DOCUMENT_OPEN_FAILED" }, "document_open_failed"],
    [{ ok: false, code: "GOOGLE_AUTH_REQUIRED" }, "google_auth_required"],
  ]) {
    h.element("#create").listeners.click();
    h.callbacks.at(-1).callback(response);
    assert.equal(h.element("#setup-action-status").textContent, translated(key));
    assert.equal(h.element("#create").disabled, false);
  }
  assert.deepEqual(h.copied, ["Kosaji synthetic diagnostics"]);
  const output = h.element("#diagnostics-output");
  const selectReport = h.element("#select-report");
  options.clipboardFails = false;
  for (const ok of ["false", 1, [], null, undefined]) {
    h.element("#diagnostics").listeners.click();
    await h.callbacks.at(-1).callback({ ok, report: "Unconfirmed report" });
    assert.equal(h.element("#diagnostics-status").textContent, translated("diagnostics_unavailable"));
    assert.equal(output.hidden, true);
    assert.deepEqual(h.copied, ["Kosaji synthetic diagnostics"]);
  }
  for (const change of ["other tab", "other control"]) {
    h.element("#diagnostics").focus();
    h.element("#diagnostics").listeners.click();
    options.background = change === "other tab";
    if (!options.background) refresh.focus();
    await h.callbacks.at(-1).callback({ ok: true, report: change });
    if (!options.background) assert.equal(document.activeElement, refresh);
    assert.equal(h.element("#diagnostics-status").textContent, translated("diagnostics_ready"));
    assert.equal(output.value, change);
    assert.equal(output.hidden, false);
    assert.equal(selectReport.hidden, false);
    assert.deepEqual(h.copied, ["Kosaji synthetic diagnostics"]);
    options.background = false;
  }
  const afterWake = Promise.withResolvers();
  const writeText = navigator.clipboard.writeText;
  navigator.clipboard.writeText = () => undefined;
  h.element("#diagnostics").listeners.click();
  await h.callbacks.at(-1).callback({ ok: true, report: "No confirmation" });
  assert.equal(h.element("#diagnostics-status").textContent, translated("diagnostics_unconfirmed"));
  assert.equal(output.value, "No confirmation");
  navigator.clipboard.writeText = writeText;
  options.clipboardReady = afterWake.promise;
  h.element("#diagnostics").listeners.click();
  const delayedCopy = h.callbacks.at(-1).callback({ ok: true, report: "Delayed report" });
  t.mock.timers.setTime(Date.now() + 10_001);
  afterWake.resolve();
  await delayedCopy;
  assert.equal(h.element("#diagnostics-status").textContent, translated("diagnostics_unconfirmed"));
  assert.equal(output.value, "Delayed report");
  assert.equal(selectReport.hidden, false);
  const pending = Promise.withResolvers();
  options.clipboardReady = pending.promise;
  h.element("#diagnostics").listeners.click();
  const copy = h.callbacks.at(-1).callback({ ok: true, report: "Current report" });
  t.mock.timers.tick(10_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.element("#diagnostics").disabled, false);
  assert.equal(h.element("#diagnostics-status").textContent, translated("diagnostics_unconfirmed"));
  assert.equal(output.value, "Current report");
  assert.equal(selectReport.hidden, false);
  output.focus = () => { document.activeElement = output; };
  output.select = () => { output.selected = output.value; };
  selectReport.listeners.click();
  assert.ok(document.activeElement === output);
  assert.equal(output.selected, "Current report");
  pending.reject(new Error("late denial"));
  await copy;
  assert.equal(h.element("#diagnostics-status").textContent, translated("diagnostics_selected"));
  for (const report of [" ", ["wrong shape"], null]) {
    h.element("#diagnostics").listeners.click();
    await h.callbacks.at(-1).callback({ ok: true, report });
    assert.equal(h.element("#diagnostics-status").textContent, translated("diagnostics_unavailable"));
    assert.equal(output.value, "");
    assert.equal(output.hidden, true);
    assert.equal(selectReport.hidden, true);
  }
  chrome.runtime.sendMessage = () => { throw new Error("Service worker unavailable"); };
  h.element("#diagnostics").listeners.click();
  assert.equal(h.element("#diagnostics-status").textContent, translated("diagnostics_unavailable"));
  assert.equal(h.element("#diagnostics").disabled, false);
});
