"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), vm = require("node:vm"), crypto = require("node:crypto").webcrypto;
const { runSource } = require("../../../packages/shared/vm-source.cjs"), api = require("../src/calendar-registration/shared.js"), reply = require("../src/reply-draft/shared.js");
const { installUiLocale } = require("./helpers/ui-locale.cjs");
const config = { enabled: false, account: "owner@example.test", calendarId: "owner@example.test", timezone: "Asia/Tokyo", intervalMinutes: 10 };
const panelHiddenKey = "kosajiCalendarPanelHidden";
const state = () => ({ protocol: 1, revision: 0, settings: { ...config }, ai: { provider: "codex", model: "", effort: "" }, running: false, lastAttempt: null, lastSuccess: null, error: null, requests: [], migration: null });
class Field {
  constructor(tag = "input") { Object.assign(this, { tag, id: "", value: "", checked: false, disabled: false, textContent: "", children: [], listeners: {}, open: false }); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  fire(type, extra = {}) { for (const fn of this.listeners[type] || []) fn({ isTrusted: true, preventDefault() {}, ...extra }); }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  setAttribute(k, value) { this[k] = value; }
  getAttribute(k) { return this[k] ?? null; }
  getClientRects() { return this.hidden ? [] : [{}]; }
  closest() { return this.excluded ? this : null; }
  setPointerCapture(id) { this.capturedPointer = id; }
}
function ui(options = {}) {
  const fields = new Map(), fieldsList = ["status", "form", "requests", ...Object.keys(api.DEFAULTS), "save", "reload", "conflict", "connect", "connect-calendar", "check", "disconnect", "run", "preview", "refresh", "clientId", "clientSecret", "show-panel", "panel-visibility-status"];
  for (const id of options.gmail ? [] : fieldsList) { const f = new Field(); f.id = `calendar-${id}`; fields.set(f.id, f); }
  let account = { status: "found", email: config.account }, pending, timer, granted = true, mutation, panelResized, positionLoaded;
  const viewport = new Field("window"), savedPositions = [], savedVisibility = [];
  let changed, visibilityLoaded;
  const changeVisibility = (value, area = "local") => changed({ [panelHiddenKey]: { newValue: value } }, area);
  let headings = [];
  const setThread = id => { const heading = new Field("h2"); heading.setAttribute("data-legacy-thread-id", id); headings = id ? [heading] : []; mutation?.([{ type: "attributes", target: heading }]); };
  setThread("a1");
  const calls = [], doc = { body: new Field("body"), documentElement: { clientWidth: 800, clientHeight: 600 }, visibilityState: "visible", getElementById(id) {
    const found = fields.get(id); if (found) return found;
    const visit = node => { if (node.id === id) return node; for (const child of node.children || []) { const result = visit(child); if (result) return result; } };
    return visit(doc.body);
  }, createElement(tag) {
    const field = new Field(tag);
    if (tag === "details") {
      field.style = { removeProperty(name) { delete this[name]; } };
      field.getBoundingClientRect = () => {
        const coordinates = /^translate\((-?\d+(?:\.\d+)?)px, (-?\d+(?:\.\d+)?)px\)$/.exec(field.style.transform);
        return { left: coordinates ? Number(coordinates[1]) : 580, top: coordinates ? Number(coordinates[2]) : 520, width: 200, height: field.open ? 240 : 60 };
      };
    }
    return field;
  }, querySelectorAll: () => headings };
  doc.body.append(...(options.pageElements || []));
  const chrome = { storage: { onChanged: { addListener(fn) { changed = fn; } }, local: {
    get(key, cb) {
      if (key === panelHiddenKey) {
        visibilityLoaded = value => cb({ [key]: value });
        if (!options.deferVisibility) visibilityLoaded(options.panelHidden);
        return;
      }
      positionLoaded = position => cb({ [key]: position });
      if (!options.deferPosition) positionLoaded(options.position);
    },
    set(values, cb) {
      if (Object.hasOwn(values, panelHiddenKey)) {
        if (!options.failVisibilitySave) {
          savedVisibility.push(values[panelHiddenKey]);
          changeVisibility(values[panelHiddenKey]);
        } else {
          chrome.runtime.lastError = { message: "Storage write failed" };
        }
        cb();
        delete chrome.runtime.lastError;
        return;
      }
      savedPositions.push(structuredClone(values)); cb();
    }
  } }, runtime: { sendMessage(message, cb) { calls.push(message); if (message.channel === "kosaji-calendar-settings") { cb({ ok: true }); return; } if (options.hold && message.request.action !== "status") { pending = cb; return; } cb(options.result || { ok: true, calendar: state() }); } }, permissions: { request(_v, cb) { cb(granted); }, contains(_v, cb) { cb(granted); } } };
  const context = vm.createContext({ document: doc, location: { protocol: options.gmail ? "https:" : "chrome-extension:" }, window: viewport, MutationObserver: class { constructor(fn) { mutation = fn; } observe() {} }, ResizeObserver: class { constructor(fn) { panelResized = fn; } observe() {} }, KosajiCalendar: api, chrome, crypto, KosajiGmailAccountContext: { detectCurrentGmailAccount: () => account }, setInterval(fn) { timer = fn; } });
  Object.assign(context, { setTimeout() {}, clearTimeout() {}, ...options.clock });
  installUiLocale(context, options.locale);
  runSource("src/calendar-registration/ui.js", context);
  return { get: id => doc.getElementById(`calendar-${id}`), calls, doc, context, timer: () => timer(), setAccount: value => { account = value; }, setThread, headings: () => headings, deny: () => { granted = false; }, complete: result => pending(result), chrome, viewport, savedPositions, resizePanel: () => panelResized(), loadPosition: position => positionLoaded(position), savedVisibility, changeVisibility, loadVisibility: value => visibilityLoaded(value) };
}
test("closing the Gmail panel saves its visibility, closes an expanded panel and stops status polling", () => {
  const f = ui({ gmail: true }), panel = f.doc.getElementById("kosaji-calendar-panel");
  const close = f.get("hide-panel");
  let stopped = false;
  close.fire("pointerdown", { stopPropagation() { stopped = true; } });
  assert.equal(stopped, true, "pressing the button does not start a header drag");
  panel.open = true;
  assert.equal(panel.hidden, false);
  close.fire("click", { isTrusted: false });
  assert.equal(panel.hidden, false);
  close.fire("click");
  assert.deepEqual(f.savedVisibility, [true]);
  assert.equal(panel.hidden, true);
  assert.equal(panel.open, false);
  f.timer();
  assert.deepEqual(f.calls, []);

  const reload = ui({ gmail: true, panelHidden: true });
  assert.equal(reload.doc.getElementById("kosaji-calendar-panel").hidden, true);
  reload.changeVisibility(false);
  assert.equal(reload.doc.getElementById("kosaji-calendar-panel").hidden, false);

  const failed = ui({ gmail: true, failVisibilitySave: true });
  failed.get("hide-panel").fire("click");
  assert.equal(failed.doc.getElementById("kosaji-calendar-panel").hidden, false);
  assert.match(failed.get("hide-panel").title, /保存できませんでした/);
});
test("the visibility checkbox follows local changes and recovers after a failed save", () => {
  const fixture = { deferVisibility: true, failVisibilitySave: true };
  const f = ui(fixture), show = f.get("show-panel");
  assert.equal(show.disabled, true);
  f.changeVisibility(true, "sync");
  assert.equal(show.disabled, true);
  f.changeVisibility(true);
  f.loadVisibility(false);
  assert.equal(show.checked, false, "an older read must not undo a visibility change");
  assert.equal(show.disabled, false);
  const before = f.calls.length;
  show.checked = true;
  show.fire("change");
  assert.equal(show.checked, false);
  assert.equal(show.disabled, false);
  assert.match(f.get("panel-visibility-status").textContent, /保存できませんでした/);
  fixture.failVisibilitySave = false;
  show.checked = true;
  show.fire("change");
  assert.deepEqual(f.savedVisibility, [false]);
  assert.equal(show.checked, true);
  assert.equal(f.get("panel-visibility-status").textContent, "");
  assert.equal(f.calls.length, before, "the visibility checkbox does not call the Mac helper");
});
test("Gmail panel distinguishes a click from a drag and keeps the released position over a late storage read", () => {
  const f = ui({ gmail: true, deferPosition: true }), panel = f.doc.getElementById("kosaji-calendar-panel");
  const summary = panel.children[0];
  const pointer = { pointerId: 1, isPrimary: true, button: 0, clientX: 600, clientY: 540 };
  summary.fire("pointerdown", { ...pointer, isTrusted: false });
  assert.equal(summary.capturedPointer, undefined);
  summary.fire("pointerdown", pointer);
  summary.fire("pointermove", { ...pointer, clientX: 602 });
  summary.fire("pointerup", { ...pointer, clientX: 602 });
  assert.equal(panel.style.transform, undefined);
  assert.deepEqual(f.savedPositions, []);

  summary.fire("pointerdown", pointer);
  assert.equal(summary.capturedPointer, pointer.pointerId);
  summary.fire("pointermove", { ...pointer, pointerId: 2, clientX: 400 });
  assert.equal(panel.style.transform, undefined);
  summary.fire("pointermove", { ...pointer, clientX: 500, clientY: 440 });
  assert.equal(panel.style.transform, "translate(480px, 420px)");
  summary.fire("pointerup", { ...pointer, clientX: 460, clientY: 410 });
  assert.deepEqual(f.savedPositions, [{ kosajiCalendarPanelPosition: { x: 440, y: 390 } }]);
  f.loadPosition({ x: 20, y: 30 });
  assert.equal(panel.style.transform, "translate(440px, 390px)");
  let suppressed = 0;
  const click = { ...pointer, preventDefault() { suppressed++; } };
  summary.fire("click", { ...click, pointerId: 2 });
  summary.fire("click", click);
  summary.fire("click", click);
  assert.equal(suppressed, 1);
});
test("Gmail panel restores its preferred position after resizing or a cancelled drag", () => {
  const f = ui({ gmail: true, position: { x: 480, y: 500 } }), panel = f.doc.getElementById("kosaji-calendar-panel");
  const summary = panel.children[0];
  const pointer = { pointerId: 1, isPrimary: true, button: 0, clientX: 500, clientY: 520 };
  assert.equal(panel.style.transform, "translate(480px, 500px)");
  panel.open = true;
  f.resizePanel();
  assert.equal(panel.style.transform, "translate(480px, 360px)");
  f.doc.documentElement.clientWidth = 450;
  f.viewport.fire("resize");
  assert.equal(panel.style.transform, "translate(250px, 360px)");
  f.doc.documentElement.clientWidth = 800;
  panel.open = false;
  f.viewport.fire("resize");
  assert.equal(panel.style.transform, "translate(480px, 500px)");
  for (const reason of ["pointercancel", "lostpointercapture"]) {
    summary.fire("pointerdown", pointer);
    summary.fire("pointermove", { ...pointer, clientX: 350 });
    assert.equal(panel.style.transform, "translate(330px, 500px)");
    summary.fire(reason, pointer);
    assert.equal(panel.style.transform, "translate(480px, 500px)");
  }
  assert.deepEqual(f.savedPositions, []);
});
test("settings preserve edits during save and status refresh; credentials are transient and errors are safe", () => {
  const options = { hold: true }, f = ui(options);
  assert.equal(f.get("account").value, config.account); f.get("account").value = "edited@example.test"; f.get("form").fire("input"); f.get("form").fire("submit");
  assert.equal(f.calls.at(-1).request.settings.account, "edited@example.test"); f.get("account").value = "newer@example.test"; f.get("form").fire("input");
  f.complete({ ok: true, calendar: { ...state(), revision: 1 } }); assert.equal(f.get("account").value, "newer@example.test"); f.timer(); assert.equal(f.get("account").value, "newer@example.test");
  f.get("clientSecret").value = "secret"; f.get("connect").fire("click"); f.complete({ ok: false, error: "PRIVATE_RAW_ERROR" }); assert.equal(f.get("clientSecret").value, ""); assert.doesNotMatch(f.get("status").textContent, /PRIVATE/);
  f.get("clientSecret").value = "old-secret"; f.get("connect-calendar").fire("click"); assert.equal(f.get("connect-calendar").disabled, true); assert.equal(f.get("clientSecret").value, "");
  f.get("clientSecret").value = "new-secret"; f.complete({ ok: true, calendar: state() }); assert.equal(f.get("connect-calendar").disabled, false); assert.equal(f.get("clientSecret").value, "new-secret");
  f.deny(); f.get("check").fire("click"); assert.match(f.get("status").textContent, /Mac/);
  f.get("intervalMinutes").value = "1"; f.get("form").fire("submit"); assert.match(f.get("status").textContent, /設定値/);
  const count = f.calls.length; f.get("run").fire("click", { isTrusted: false }); assert.equal(f.calls.length, count);
  runSource("src/calendar-registration/ui.js", f.context); assert.equal(f.calls.length, count);
});
test("new Calendar settings are noticed while editing and only an explicit reload replaces the form", () => {
  const options = { locale: "en" }, f = ui(options);
  const form = f.get("form"), reload = f.get("reload"), save = f.get("save");
  assert.equal(reload.hidden, true);
  f.get("intervalMinutes").value = "16";
  f.get("clientSecret").value = "next-connection";
  form.fire("input");
  options.result = { ok: true, calendar: { ...state(), revision: 3, settings: { ...config, intervalMinutes: 45 } } };
  f.timer();
  assert.equal(f.get("intervalMinutes").value, "16");
  assert.equal(save.disabled, true);
  assert.equal(reload.hidden, false);
  assert.match(f.get("conflict").textContent, /copy/i);
  const count = f.calls.length;
  reload.fire("click", { isTrusted: false });
  form.fire("submit");
  assert.equal(f.calls.length, count);
  f.get("refresh").fire("click");
  assert.equal(save.disabled, true);
  assert.equal(f.get("intervalMinutes").value, "16");
  reload.fire("click");
  assert.equal(f.calls.at(-1).request.action, "status");
  assert.equal(f.get("intervalMinutes").value, 45);
  assert.equal(f.get("clientSecret").value, "next-connection");
  assert.equal(reload.hidden, true);
  assert.equal(f.get("conflict").textContent, "");
  assert.equal(save.disabled, false);
  form.fire("submit");
  assert.equal(f.calls.at(-1).request.revision, 3);
});

test("a rejected Calendar save preserves new edits across a failed, outdated or interrupted reload", () => {
  const options = {}, f = ui(options);
  const form = f.get("form"), reload = f.get("reload");
  f.get("account").value = "changed@example.test";
  form.fire("input");
  options.result = { ok: false, error: "settings_conflict" };
  form.fire("submit");
  assert.equal(f.get("save").disabled, true);
  assert.equal(reload.hidden, false);
  options.result = { ok: true, calendar: state() };
  reload.fire("click");
  assert.equal(f.get("account").value, "changed@example.test");
  assert.equal(reload.hidden, false);
  options.result = { ok: false, error: "helper_unavailable" };
  reload.fire("click");
  assert.match(f.get("status").textContent, /Mac/);
  assert.equal(reload.disabled, false);
  assert.equal(f.get("account").value, "changed@example.test");
  assert.equal(f.get("save").disabled, true);
  const callbacks = [];
  f.chrome.runtime.sendMessage = (_request, callback) => callbacks.push(callback);
  reload.fire("click");
  assert.equal(reload.disabled, true);
  f.timer();
  callbacks.pop()({ ok: true, calendar: { ...state(), revision: 4 } });
  callbacks.shift()({ ok: true, calendar: { ...state(), revision: 2 } });
  assert.equal(f.get("account").value, "changed@example.test");
  assert.equal(reload.hidden, false);
  reload.fire("click");
  f.get("account").value = "new@example.test";
  form.fire("input");
  callbacks.shift()({ ok: true, calendar: { ...state(), revision: 4 } });
  assert.equal(f.get("account").value, "new@example.test");
  assert.equal(reload.hidden, false);
  reload.fire("click");
  callbacks.shift()({ ok: true, calendar: { ...state(), revision: 4 } });
  assert.equal(f.get("account").value, config.account);
  assert.equal(reload.hidden, true);
});

test("permission prompts serialize Calendar actions without losing secrets typed for the next connection", () => {
  const f = ui({ hold: true });
  const permissions = [];
  f.chrome.permissions.request = (_value, callback) => permissions.push(callback);
  const commands = ["connect", "connect-calendar", "check", "disconnect", "save", "run", "preview"];
  const set = disabled => {
    for (const id of commands) assert.equal(f.get(id).disabled, disabled, id);
    assert.equal(f.get("refresh").disabled, false);
  };
  const count = f.calls.length;
  f.get("clientSecret").value = "first";
  f.get("connect").fire("click");
  set(true);
  assert.equal(f.get("clientSecret").value, "");
  f.get("clientSecret").value = "second";
  f.get("run").fire("click");
  f.get("form").fire("submit");
  assert.equal(permissions.length, 1);
  permissions.shift()(true);
  assert.equal(f.calls.length, count + 1);
  assert.equal(f.calls.at(-1).request.clientSecret, "first");
  assert.equal(f.get("clientSecret").value, "second");
  f.timer();
  set(true);
  f.complete({ ok: true, calendar: state() });
  set(false);
  f.get("connect-calendar").fire("click");
  permissions.shift()(false);
  set(false);
  assert.equal(f.get("clientSecret").value, "");
  assert.match(f.get("status").textContent, /Mac/);
});

test("Calendar dispatch failures restore controls and late permission checks cannot replace a newer operation", () => {
  const f = ui();
  let complete;
  f.chrome.permissions.contains = (_value, callback) => { complete = callback; };
  f.timer();
  f.get("check").fire("click");
  const count = f.calls.length;
  const message = f.get("status").textContent;
  complete(true);
  assert.equal(f.calls.length, count);
  assert.equal(f.get("status").textContent, message);
  assert.equal(f.get("refresh").disabled, false);
  const reject = () => { throw new Error("private browser details"); };
  f.chrome.runtime.sendMessage = reject;
  f.get("run").fire("click");
  assert.equal(f.get("run").disabled, false);
  assert.match(f.get("status").textContent, /Mac/);
  f.chrome.permissions.request = reject;
  f.get("preview").fire("click");
  assert.equal(f.get("preview").disabled, false);
  assert.doesNotMatch(f.get("status").textContent, /private/);
});

test("Gmail controls use trusted clicks, current account, safe reason links, and refuse changed accounts", () => {
  const options = { gmail: true, hold: true }, f = ui(options);
  const panel = f.doc.getElementById("kosaji-calendar-panel"); assert.ok(panel); panel.open = true;
  // The Gmail fixture uses freshly created controls, rather than options fields.
  f.get("run").fire("click"); assert.equal(f.calls.at(-1).request.expectedAccount, config.account);
  f.setAccount({ status: "found", email: "other@example.test" }); f.complete({ ok: true, calendar: state() }); assert.match(f.get("status").textContent, /一致しません/);
  f.setAccount({ status: "unknown", email: "" }); const count = f.calls.length; f.get("run").fire("click"); assert.equal(f.calls.length, count);
  f.setAccount({ status: "found", email: config.account }); options.hold = false;
  options.result = { ok: true, calendar: { ...state(), running: true, lastAttempt: 1, lastSuccess: 1, error: "label_pending", migration: { verified: 48, registered: 48, complete: true }, requests: [{ threadId: "a1", state: "label_pending", count: 2, reason: "label_pending", updatedAt: 1 }] } };
  f.get("refresh").fire("click"); assert.match(f.get("status").textContent, /処理中/); assert.match(f.get("requests").children[0].children[0].href, /authuser=owner%40example.test/);
  f.timer(); f.get("settings")?.fire("click");
  options.result.calendar.requests[0].reason = "access_denied"; f.get("refresh").fire("click"); assert.match(f.get("requests").children[0].textContent, /ラベルの切替未完了.*権限/);
});
test("losing the open thread during a read restores refresh and a settings failure offers feedback", () => {
  const f = ui({ gmail: true });
  const panel = f.doc.getElementById("kosaji-calendar-panel");
  let complete;
  f.chrome.runtime.sendMessage = (_message, callback) => { complete = callback; };
  panel.open = true;
  panel.fire("toggle");
  assert.equal(f.get("refresh").disabled, true);
  f.setThread(null);
  complete({ ok: true, calendar: state() });
  assert.equal(f.get("refresh").disabled, false);
  assert.match(f.get("status").textContent, /メールを開いて/);
  f.get("settings").fire("click");
  complete({ ok: false });
  assert.match(f.get("status").textContent, /設定を開けません/);
  f.chrome.runtime.sendMessage = () => { throw new Error("private details"); };
  f.get("settings").fire("click");
  assert.match(f.get("status").textContent, /設定を開けません/);
});

test("opening the Gmail panel fetches status immediately without requesting a new registration", () => {
  const f = ui({ gmail: true }), panel = f.doc.getElementById("kosaji-calendar-panel");
  assert.equal(f.calls.length, 0); panel.open = true; panel.fire("toggle");
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].request.action, "status"); assert.equal(f.calls[0].request.expectedAccount, config.account);
  assert.equal(f.calls[0].request.threadId, "a1");
  assert.match(f.get("status").textContent, /待機中/);
  panel.open = false; panel.fire("toggle"); assert.equal(f.calls.length, 1);
});
test("Gmail shows only the open thread, clears switched mail, and ignores late responses for the previous thread", () => {
  const entry = threadId => ({ threadId, state: "done", count: 0, reason: null, updatedAt: 1 });
  const options = { gmail: true, result: { ok: true, calendar: { ...state(), requests: [entry("a1"), entry("b2")] } } }, f = ui(options), panel = f.doc.getElementById("kosaji-calendar-panel");
  panel.open = true; panel.fire("toggle");
  assert.equal(f.get("requests").children.length, 1); assert.match(f.get("requests").children[0].children[0].href, /#all\/a1$/);
  options.hold = true; f.get("run").fire("click");
  f.setThread("b2"); assert.equal(f.calls.at(-1).request.threadId, "b2"); assert.match(f.get("requests").children[0].children[0].href, /#all\/b2$/);
  f.complete({ ok: true, calendar: { ...state(), requests: [entry("a1")] } }); assert.match(f.get("requests").children[0].children[0].href, /#all\/b2$/);
  f.setThread("c3"); assert.match(f.get("requests").children[0].textContent, /このメールの予定登録記録はまだありません/);
  const count = f.calls.length; f.setThread(null); f.get("refresh").fire("click"); assert.equal(f.calls.length, count); assert.equal(f.get("requests").children.length, 0); assert.match(f.get("status").textContent, /メールを開いて/);
  f.setThread("a1"); f.headings()[0].excluded = true; const beforeExcluded = f.calls.length; f.get("refresh").fire("click"); assert.equal(f.calls.length, beforeExcluded); assert.equal(f.get("requests").children.length, 0);
  f.headings()[0].excluded = false; const foreign = new Field("h2"); foreign.setAttribute("data-legacy-thread-id", "b2"); f.headings().push(foreign);
  f.get("refresh").fire("click"); assert.equal(f.calls.length, beforeExcluded); assert.equal(f.get("requests").children.length, 0);
});
test("the Calendar panel binds its own buttons and results even when page IDs overlap", () => {
  const pageElements = ["run", "preview", "refresh", "settings", "requests", "status"].map(id => {
    const node = new Field();
    node.id = "calendar-" + id;
    return node;
  });
  const f = ui({ gmail: true, pageElements });
  const panel = f.doc.getElementById("kosaji-calendar-panel");
  const local = id => panel.children.find(node => node.id === "calendar-" + id);
  panel.open = true;
  for (const element of pageElements) element.fire("click");
  assert.equal(f.calls.length, 0);
  local("run").fire("click");
  assert.equal(f.calls[0].request.action, "run");
  assert.match(local("status").textContent, /owner@example/);
  assert.equal(local("requests").children.length, 1);
  assert.equal(f.get("requests").children.length, 0);
  assert.equal(f.get("status").textContent, "");
});

test("a Gmail account switch clears Calendar details immediately even when the thread ID is unchanged", () => {
  const record = { threadId: "a1", state: "done", count: 1, updatedAt: 1 };
  const value = { ok: true, calendar: { ...state(), requests: [record] } };
  const f = ui({ gmail: true, result: value });
  const panel = f.doc.getElementById("kosaji-calendar-panel");
  panel.open = true;
  panel.fire("toggle");
  assert.equal(f.get("requests").children.length, 1);
  const callbacks = [];
  f.chrome.runtime.sendMessage = (message, callback) => callbacks.push({ request: message.request, callback });
  f.get("refresh").fire("click");
  f.setAccount({ status: "found", email: "other@example.test" });
  f.setThread("a1");
  assert.equal(f.get("requests").children.length, 0);
  assert.doesNotMatch(f.get("status").textContent, /owner@example/);
  assert.equal(callbacks[1].request.expectedAccount, "other@example.test");
  callbacks[1].callback(value);
  assert.match(f.get("status").textContent, /一致しません/);
  f.setAccount({ status: "found", email: config.account });
  f.setThread("a1");
  callbacks[0].callback(value);
  assert.equal(f.get("requests").children.length, 0, "an old reply stays ignored after switching back");
  callbacks[2].callback(value);
  assert.equal(f.get("requests").children.length, 1);
  f.setThread("a1");
  assert.equal(callbacks.length, 3);
});

test("collapsing the Gmail panel drops details and ignores late results until reopened", () => {
  const value = { ok: true, calendar: state() };
  const f = ui({ gmail: true, hold: true });
  const panel = f.doc.getElementById("kosaji-calendar-panel");
  panel.open = true;
  panel.fire("toggle");
  f.get("preview").fire("click");
  panel.open = false;
  panel.fire("toggle");
  assert.equal(f.get("requests").children.length, 0);
  f.complete(value);
  assert.equal(f.get("requests").children.length, 0);
  assert.doesNotMatch(f.get("status").textContent, /owner@example/);
  assert.equal(f.get("preview").disabled, false);
  f.setThread("b2");
  assert.equal(f.calls.length, 2);
  panel.open = true;
  panel.fire("toggle");
  assert.equal(f.calls.at(-1).request.threadId, "b2");
});

test("hidden conversation headings cannot direct a Calendar operation or obscure the visible mail", () => {
  const f = ui({ gmail: true });
  const hidden = f.headings()[0];
  hidden.checkVisibility = options => !(options.checkVisibilityCSS && options.checkOpacity);
  for (const action of ["run", "preview", "refresh"]) f.get(action).fire("click");
  assert.equal(f.calls.length, 0);
  assert.match(f.get("status").textContent, /メールを開いて/);
  const visible = new Field("h2");
  visible.setAttribute("data-legacy-thread-id", "b2");
  f.headings().push(visible);
  f.get("run").fire("click");
  assert.equal(f.calls.at(-1).request.threadId, "b2");
  hidden.checkVisibility = () => true;
  f.get("preview").fire("click");
  assert.equal(f.calls.length, 1, "ambiguous visible headings block the preview");
});
test("manual skip and request-label failures remain visible even before a receipt exists", () => {
  const options = { gmail: true }, f = ui(options);
  for (const reason of ["not_requested", "already_registered", "authorization_revoked", "unavailable"]) {
    options.result = { ok: true, calendar: api.response({ ...state(), run: { preview: false, error: null, results: [{ threadId: "a1", reason, count: 0 }, { threadId: "b2", reason: "ambiguous", count: 0 }] } }) };
    f.get("run").fire("click");
    const rows = f.get("requests").children; assert.equal(rows.length, 1); assert.match(rows[0].textContent, new RegExp(api.reason(reason).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.doesNotMatch(rows[0].textContent, /まだありません/);
    if (["not_requested", "already_registered"].includes(reason)) assert.doesNotMatch(rows[0].textContent, /0予定/);
  }
});
test("reopening a loading panel ignores old status replies and keeps the newest button request pending", () => {
  for (const oldArrivesLast of [false, true]) {
    const f = ui({ gmail: true }), pending = [], panel = f.doc.getElementById("kosaji-calendar-panel");
    f.chrome.runtime.sendMessage = (_request, callback) => pending.push(callback);
    panel.open = true; panel.fire("toggle"); panel.open = false; panel.fire("toggle"); panel.open = true; panel.fire("toggle");
    const old = { ok: true, calendar: state() }, newest = { ok: true, calendar: { ...state(), requests: [{ threadId: "a1", state: "done", count: 1, reason: null, updatedAt: 2 }] } };
    if (oldArrivesLast) { pending[1](newest); pending[0](old); }
    else { pending[0](old); assert.equal(f.get("refresh").disabled, true); pending[1](newest); }
    assert.match(f.get("requests").children[0].textContent, /登録・ラベル確認済み/); assert.equal(f.get("refresh").disabled, false);
  }
});
test("stalled Calendar permission checks expire before dispatch and cannot resume an old operation", () => {
  let now = 0;
  const timers = new Map(), permissions = [];
  const f = ui({ locale: "en", clock: {
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  } });
  f.chrome.permissions.request = f.chrome.permissions.contains = (_detail, callback) => permissions.push(callback);
  const before = f.calls.length;
  f.timer();
  assert.deepEqual([...timers.values()], [15000]);
  now += 15000;
  permissions.shift()(true);
  assert.equal(f.get("refresh").disabled, false);
  assert.match(f.get("status").textContent, /timed out/);
  f.get("clientSecret").value = "transient";
  f.get("connect").fire("click");
  assert.deepEqual([...timers.values()], [600000]);
  timers.keys().next().value();
  assert.equal(f.get("connect").disabled, false);
  f.get("check").fire("click");
  permissions.shift()(true);
  assert.equal(f.calls.length, before);
  assert.equal(f.get("check").disabled, true);
  permissions.shift()("false");
  assert.equal(f.calls.length, before);
  assert.equal(f.get("check").disabled, false);
  assert.equal(timers.size, 0);
});

test("Calendar UI releases lost helper replies without retrying or accepting late results", () => {
  let now = 0;
  const timers = new Map(), replies = [];
  const f = ui({ gmail: true, locale: "en", clock: {
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  } });
  f.chrome.runtime.sendMessage = (_message, callback) => replies.push(callback);
  f.get("refresh").fire("click");
  assert.deepEqual([...timers.values()], [65000]);
  timers.keys().next().value();
  assert.equal(f.get("refresh").disabled, false);
  f.get("run").fire("click");
  assert.deepEqual([...timers.values()], [680000]);
  now += 680000;
  replies[1]({ ok: true, calendar: state() });
  assert.match(f.get("status").textContent, /timed out/);
  assert.equal(f.get("run").disabled, false);
  f.get("preview").fire("click");
  replies[0]({ ok: true, calendar: state() });
  replies[1]({ ok: false, error: "busy" });
  assert.equal(f.get("run").disabled, true);
  assert.doesNotMatch(f.get("status").textContent, /owner@example/);
  assert.equal(replies.length, 3);
  replies[2]({ ok: true, calendar: state() });
  assert.equal(f.get("run").disabled, false);
  assert.equal(timers.size, 0);
});

test("a slow Calendar status read can complete across polling ticks without being superseded", () => {
  for (const gmail of [false, true]) {
    const f = ui({ gmail }), callbacks = [];
    if (gmail) f.doc.getElementById("kosaji-calendar-panel").open = true;
    f.chrome.runtime.sendMessage = (_message, callback) => callbacks.push(callback);
    f.timer();
    f.timer();
    f.timer();
    assert.equal(callbacks.length, 1);
    assert.equal(f.get("refresh").disabled, true);
    callbacks.shift()({ ok: true, calendar: { ...state(), running: true } });
    assert.match(f.get("status").textContent, /処理中/);
    assert.equal(f.get("refresh").disabled, false);
    f.timer();
    assert.equal(callbacks.length, 1);
  }
});

test("finishing a Calendar operation releases stale progress reads for a new status check", () => {
  const f = ui(), callbacks = [];
  f.chrome.runtime.sendMessage = (_message, callback) => callbacks.push(callback);
  f.timer();
  f.get("run").fire("click");
  assert.equal(f.get("refresh").disabled, false);
  f.timer();
  assert.equal(f.get("refresh").disabled, true);
  callbacks[1]({ ok: true, calendar: state() });
  assert.equal(f.get("refresh").disabled, false);
  f.timer();
  callbacks[2]({ ok: false, error: "timeout" });
  callbacks[0]({ ok: false, error: "timeout" });
  assert.equal(f.get("refresh").disabled, true);
  callbacks[3]({ ok: true, calendar: state() });
  assert.equal(f.get("refresh").disabled, false);
  assert.match(f.get("status").textContent, /待機中/);
});

test("manual run completion wins over status requests started before and during the operation", () => {
  for (const progressArrivesFirst of [false, true]) {
    const f = ui({ gmail: true }), pending = [], panel = f.doc.getElementById("kosaji-calendar-panel"); panel.open = true;
    f.chrome.runtime.sendMessage = (message, callback) => pending.push({ action: message.request.action, callback });
    f.get("refresh").fire("click"); f.get("run").fire("click"); f.timer();
    assert.deepEqual(pending.map(item => item.action), ["status", "run", "status"]);
    const progress = { ok: true, calendar: { ...state(), running: true } }, done = { ok: true, calendar: { ...state(), requests: [{ threadId: "a1", state: "done", count: 1, reason: null, updatedAt: 2 }] } };
    if (progressArrivesFirst) pending[2].callback(progress);
    pending[1].callback(done); pending[0].callback(progress);
    if (!progressArrivesFirst) pending[2].callback(progress);
    assert.match(f.get("requests").children[0].textContent, /登録・ラベル確認済み/); assert.match(f.get("status").textContent, /待機中/);
  }
});
function background(clock = {}) {
  let listener, receive, disconnected, posted, permission = true, result = { ok: true, calendar: state() };
  const replies = [], opened = [], id = "a".repeat(32), chrome = { runtime: { id, onMessage: { addListener(fn) { listener = fn; } }, getURL: p => `chrome-extension://${id}/${p}`, connectNative() { return { onMessage: { addListener(fn) { receive = fn; } }, onDisconnect: { addListener(fn) { disconnected = fn; } }, disconnect() {}, postMessage(req) { posted = req; if (result) receive({ id: req.id, ...result }); } }; } }, tabs: { create(value, cb) { opened.push(value); cb({ id: 1 }); } }, permissions: { contains(_v, cb) { cb(permission); } }, storage: { local: { get(_k, cb) { cb({ [reply.KEY]: reply.settings({ provider: "claude", models: { claude: "sonnet" }, efforts: { claude: "low" }, instructions: "PRIVATE_PREFS" }) }); } } } };
  runSource("src/calendar-registration/background.js", vm.createContext({ chrome, KosajiCalendar: api, KosajiReplyDraft: reply, URL, setTimeout, clearTimeout, ...clock }));
  const call = (action, fields = {}, sender = { id, url: `chrome-extension://${id}/src/options.html`, frameId: 0 }) => listener({ channel: "kosaji-calendar", request: { version: 1, type: "calendar", id: "req", action, ...fields } }, sender, value => replies.push(value));
  return { call, listener, replies, opened, id, chrome, posted: () => posted, result: value => { result = value; }, deny: () => { permission = false; }, disconnect: () => disconnected() };
}
test("Calendar bridge setup failures settle once without starting the native helper", () => {
  const save = { settings: config, revision: 0, ai: { provider: "codex", model: "", effort: "" } };
  const reject = () => { throw new Error("private Chrome detail"); };
  for (const fail of ["permission", "denied", "read", "missing", "invalid", "settings", "lastError"]) {
    const f = background();
    if (fail === "permission") f.chrome.permissions.contains = reject;
    else if (fail === "denied") f.chrome.permissions.contains = (_key, done) => done("true");
    else if (fail === "read") f.chrome.storage.local.get = reject;
    else f.chrome.storage.local.get = (_key, done) => {
      if (fail === "lastError") f.chrome.runtime.lastError = { message: "private Chrome detail" };
      done(fail === "missing" ? undefined : fail === "invalid" ? [] :
        fail === "settings" ? { get [reply.KEY]() { return reject(); } } : {});
    };
    f.call("save", save);
    assert.equal(f.replies.length, 1, fail);
    assert.equal(f.replies[0].error, ["permission", "denied"].includes(fail) ? "helper_unavailable" : "storage_failed", fail);
    assert.equal(f.posted(), undefined);
    assert.doesNotMatch(JSON.stringify(f.replies), /private Chrome/);
  }
});
test("late Calendar permission, storage and native callbacks cannot restart a timed out operation", () => {
  for (const stage of ["permission", "storage", "native"]) {
    let resume, now = 0;
    const timers = new Map();
    const f = background({
      setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
      clearTimeout(fn) { timers.delete(fn); },
      Date: { now: () => now }
    });
    if (stage === "permission") f.chrome.permissions.contains = (_v, cb) => { resume = () => cb(true); };
    if (stage === "storage") f.chrome.storage.local.get = (_v, cb) => { resume = () => cb({}); };
    if (stage === "native") f.result(null);
    if (stage === "storage") f.call("save", { settings: config, revision: 0, ai: { provider: "codex", model: "", effort: "" } });
    else f.call("run");
    assert.equal(timers.size, 1, stage);
    const [[expire, ms]] = timers;
    assert.equal(ms, stage === "native" ? 660000 : 15000);
    now = ms + 1;
    if (stage === "storage") resume();
    else expire();
    assert.equal(f.replies[0].error, "timeout");
    if (stage === "native") f.disconnect();
    else { resume(); assert.equal(f.posted(), undefined); }
    assert.equal(f.replies.length, 1);
    assert.equal(timers.size, 0);
  }
});
test("Calendar commands and completion flags reject coercible values", () => {
  for (const action of [["status"], ["save"], "toString", "__proto__", {}, undefined]) {
    assert.throws(() => api.validate({ version: 1, type: "calendar", id: "req", action }), /invalid_request/);
  }
  for (const value of ["false", 1, null, []]) {
    const run = { results: [{ threadId: "a1" }] };
    assert.throws(() => api.response({ ...state(), run: { ...run, preview: value } }), /invalid_request/);
    assert.throws(() => api.response({ ...state(), run: { results: [{ threadId: "a1", done: value }] } }), /invalid_request/);
  }
  const run = api.response({ ...state(), run: { results: [{ threadId: "a1" }] } }).run;
  assert.equal(run.preview, false);
  assert.equal(run.results[0].done, false);
});
test("ambiguous native Calendar replies cannot confirm a save or expose unknown errors", () => {
  const f = background();
  for (const result of [
    { ok: "false", calendar: state() }, { ok: 1, calendar: state() }, { calendar: state() },
    { ok: true, error: "timeout", calendar: state() }, { ok: false, error: ["timeout"] },
    { ok: false, error: "access_denied", calendar: state() }, { ok: true, calendar: null }
  ]) {
    f.result(result);
    f.call("save", { settings: config, revision: 0, ai: { provider: "codex", model: "", effort: "" } });
    assert.deepEqual({ ...f.replies.at(-1) }, { ok: false, error: "helper_update_required" });
  }
  f.result({ ok: false, error: "settings_conflict" });
  f.call("status");
  assert.deepEqual({ ...f.replies.at(-1) }, { ok: false, error: "settings_conflict" });
});
test("the Calendar bridge keeps unrelated receipts and accounts out of Gmail replies", () => {
  const f = background(), gmail = { id: f.id, url: "https://mail.google.com/mail/u/0/", frameId: 0 };
  const request = { expectedAccount: config.account.toUpperCase(), threadId: "a1" };
  const record = threadId => ({ threadId, state: "done", updatedAt: 1, count: 1 });
  const requests = [record("a1"), record("private-thread")];
  const value = { ...state(), requests, run: { preview: true, results: requests, totalResults: 12 } };
  f.result({ ok: true, calendar: value });
  f.call("preview", request, gmail);
  const result = f.replies.at(-1).calendar;
  assert.deepEqual(result.requests.map(row => row.threadId), ["a1"]);
  assert.deepEqual(result.run.results.map(row => row.threadId), ["a1"]);
  assert.equal(result.run.totalResults, 1);
  f.call("preview");
  assert.equal(f.replies.at(-1).calendar.requests.length, 2);
  assert.equal(f.replies.at(-1).calendar.run.totalResults, 12);
  f.call("status", { ...request, expectedAccount: "another@example.test" }, gmail);
  assert.equal(f.replies.at(-1).error, "account_mismatch");
  assert.equal(f.replies.at(-1).calendar, undefined);
});

test("extension Calendar bridge scopes settings and Gmail actions, isolates AI preferences and rejects unsafe responses", () => {
  const f = background(), options = { id: f.id, url: `chrome-extension://${f.id}/src/options.html`, frameId: 0 }, gmail = { id: f.id, url: "https://mail.google.com/mail/u/0/", frameId: 0 };
  f.call("status"); assert.equal(f.replies.at(-1).ok, true);
  f.call("save", { settings: config, revision: 0, ai: { provider: "codex", model: "", effort: "" } }); assert.equal(f.posted().ai.provider, "claude"); assert.doesNotMatch(JSON.stringify(f.posted()), /PRIVATE_PREFS/);
  f.call("run", { expectedAccount: config.account, threadId: "a1" }, gmail); assert.equal(f.replies.at(-1).ok, true);
  f.call("status", { expectedAccount: config.account }, gmail); assert.equal(f.replies.at(-1).error, "invalid_request");
  f.call("disconnect", {}, gmail); assert.equal(f.replies.at(-1).error, "invalid_request");
  f.call("run", {}, gmail); assert.equal(f.replies.at(-1).error, "invalid_request");
  f.call("status", {}, { ...options, id: "foreign" }); assert.equal(f.replies.at(-1).error, "invalid_request");
  f.listener({ channel: "kosaji-calendar-settings" }, gmail, value => f.replies.push(value)); assert.match(f.opened[0].url, /#calendar-registration$/);
  assert.equal(f.listener({ channel: "unrelated" }, gmail, () => {}), false);
  f.result({ ok: true, calendar: { ...state(), settings: { ...config, timezone: "bad" } } }); f.call("status"); assert.equal(f.replies.at(-1).error, "helper_update_required");
  f.result({ ok: false, error: "PRIVATE_API_BODY" }); f.call("status"); assert.equal(f.replies.at(-1).error, "helper_update_required");
  f.result(null); f.call("status"); f.disconnect(); assert.equal(f.replies.at(-1).error, "helper_unavailable");
  f.deny(); f.call("status"); assert.equal(f.replies.at(-1).error, "helper_unavailable");
});
test("all settings actions render previews without migration controls while keeping invalid helper data out of the page", () => {
  const value = { ...state(), migration: { complete: true, registered: 48, verified: 34, skipped: 17 }, run: { preview: true, error: null, results: [{ threadId: "thread1", count: 2 }, { threadId: "bad/path", count: 1 }, { threadId: "past", reason: "past_only", count: 0 }] } };
  const options = { result: { ok: true, calendar: value } }, f = ui(options);
  f.get("clientId").value = "client.apps.googleusercontent.com";
  for (const id of ["check", "connect-calendar", "disconnect", "preview", "refresh"]) f.get(id).fire("click");
  assert.equal(f.calls.find(x => x.request.role === "calendar").request.action, "connect"); assert.equal(f.get("requests").children.length, 2);
  options.result = { ok: true, calendar: { protocol: 0 } }; f.get("refresh").fire("click"); assert.match(f.get("status").textContent, /更新/);
});
test("Calendar response boundary validates and minimizes progress, previews, timestamps and migration metadata", () => {
  const value = { ...state(), lastAttempt: 1, lastSuccess: 2, migration: { complete: true, registered: 48, verified: 34, skipped: 17 }, requests: [{ threadId: "t1", state: "done", reason: null, count: 2, updatedAt: 1 }], run: { preview: true, error: null, results: [{ threadId: "t2", count: 1, reason: "ambiguous" }] }, privateBody: "never forward" };
  const result = api.response(value); assert.equal(result.privateBody, undefined); assert.equal(result.run.results[0].reason, "ambiguous"); assert.equal(result.migration.verified, 34);
  for (const invalid of [{ ...value, running: "yes" }, { ...value, lastAttempt: -1 }, { ...value, error: "raw private error" }, { ...value, requests: [{ threadId: "x/evil", state: "done", count: 1 }] }, { ...value, migration: { complete: true, registered: -1 } }, { ...value, run: { results: [{ threadId: "t2", count: 21 }] } }]) assert.throws(() => api.response(invalid), /invalid_request/);
  assert.deepEqual(api.response({ ...state(), settings: api.DEFAULTS }).settings, api.DEFAULTS);
  for (const run of [{ ...value.run, totalResults: 0 }, { ...value.run, totalResults: 10001 }, { ...value.run, totalResults: 1.5 }, { results: "untrusted" }, { results: Array(5001).fill(value.run.results[0]) }]) assert.throws(() => api.response({ ...value, run }), /invalid_request/);
});
test("helper results require actual thread IDs, known reason strings and renderable timestamps", () => {
  for (const threadId of [undefined, null, 123, ["a1"], false]) {
    const item = { threadId, state: "done", count: 1, updatedAt: 1 };
    assert.throws(() => api.response({ ...state(), requests: [item] }), /invalid_request/);
    assert.throws(() => api.response({ ...state(), run: { results: [item] } }), /invalid_request/);
  }
  assert.throws(() => api.response({ ...state(), error: ["label_pending"] }), /invalid_request/);
  assert.throws(() => api.response({ ...state(), lastAttempt: 1e99 }), /invalid_request/);
});

test("bounded preview replies display their total instead of implying that only the returned requests exist", () => {
  const f = ui({ result: { ok: true, calendar: { ...state(), run: { preview: true, totalResults: 5000, results: [{ threadId: "t1", count: 1 }] } } } });
  assert.match(f.get("status").textContent, /全5000件.*先頭1件/);
});
test("completed events display titles, local times, exclusive all-day ends, locations and Calendar links", () => {
  const event = { title: "Meeting", start: "2026-11-05T02:00:00Z", end: "2026-11-05T03:00:00Z", allDay: false, timezone: "Asia/Tokyo", location: "Room A", url: "https://www.google.com/calendar/event?eid=verified" };
  const value = { ...state(), requests: [{ threadId: "a1", state: "done", count: 3, updatedAt: 1, events: [event,
    { ...event, title: "Deadline", start: "2026-11-06", end: "2026-11-07", allDay: true },
    { ...event, title: "Conference", start: "2026-11-06", end: "2026-11-09", allDay: true }] }] };
  const options = { gmail: true, result: { ok: true, calendar: api.response(value) } }, f = ui(options); f.get("refresh").fire("click");
  const rows = f.get("requests").children[0].children[1].children;
  assert.equal(rows[0].children[0].textContent, "Meeting"); assert.match(rows[0].children[1].textContent, /11:00.*12:00.*Asia\/Tokyo/);
  assert.equal(rows[0].children[2].textContent, "場所：Room A"); assert.equal(rows[0].children[3].href, event.url);
  assert.equal(rows[0].children[3].textContent, "カレンダーで開く"); assert.equal(rows[0].children[3].rel, "noopener noreferrer");
  assert.equal(rows[1].children[1].textContent, "2026/11/6（終日）"); assert.equal(rows[2].children[1].textContent, "2026/11/6 ～ 2026/11/8（終日）");
  const item = options.result.calendar.requests[0]; item.events = []; item.eventsError = "unavailable"; f.get("refresh").fire("click");
  assert.match(f.get("requests").children[0].textContent, /登録・ラベル確認済み/);
  assert.match(f.get("requests").children[0].children[1].textContent, /詳細を取得できません.*接続できません/);
  item.eventsError = null; item.eventsOmitted = 3; f.get("refresh").fire("click"); assert.match(f.get("requests").children[0].children[1].textContent, /ほか3予定/);
});
test("the Gmail panel localizes controls, timestamp and reasons in French", () => {
  const event = { title: "Meeting", start: "2026-11-06", end: "2026-11-07", allDay: true, timezone: "Asia/Tokyo", location: "", url: "https://calendar.google.com/calendar/event?eid=verified" };
  const value = { ...state(), lastAttempt: Date.parse("2026-11-05T02:00:00Z"), error: "helper_update_required", requests: [
    { threadId: "a1", state: "done", count: 1, updatedAt: 1, events: [event] }
  ] };
  const f = ui({ gmail: true, locale: "fr", result: { ok: true, calendar: api.response(value) } });
  assert.equal(f.doc.getElementById("kosaji-calendar-panel").lang, "fr");
  assert.equal(f.get("hide-panel").getAttribute("aria-label"), "Masquer le panneau d’enregistrement d’événements");
  f.get("refresh").fire("click");
  assert.match(f.get("status").textContent, /05\/11\/2026/);
  assert.match(f.get("status").textContent, /Mac.*Kosaji/);
  const events = f.get("requests").children[0].children[1].children;
  assert.equal(events[0].children[0].textContent, "Meeting");
  assert.match(events[0].children[1].textContent, /06\/11\/2026.*journée/);
});
test("event response fields reject unsafe links and malformed ranges while minimizing private API data", () => {
  const event = { title: "<img src=x>", start: "2026-11-05", end: "2026-11-06", allDay: true, timezone: "Asia/Tokyo", location: "", url: "https://calendar.google.com/calendar/event?eid=verified", description: "PRIVATE_DESCRIPTION", attendees: ["PRIVATE_ATTENDEE"] };
  const value = { ...state(), requests: [{ threadId: "t1", state: "done", count: 1, updatedAt: 1, events: [event] }] };
  const result = api.response(value); assert.doesNotMatch(JSON.stringify(result), /PRIVATE/); assert.equal(result.requests[0].events[0].title, event.title);
  for (const override of [{ url: "javascript:alert(1)" }, { url: "https://www.google.com.evil.test/calendar/event" }, { url: "https://www.google.com/url?q=https://evil.test" }, { url: "https://user@www.google.com/calendar/event" }, { url: "https://calendar.google.com:8443/calendar/event" }, { end: event.start }, { start: "2026-11-31" }, { timezone: "invalid" }]) {
    assert.throws(() => api.response({ ...value, requests: [{ ...value.requests[0], events: [{ ...event, ...override }] }] }), /invalid_request/);
  }
  for (const override of [{ state: "prepared" }, { eventsError: "unavailable" }, { eventsOmitted: 1 }, { events: [event, event] }]) assert.throws(() => api.response({ ...value, requests: [{ ...value.requests[0], ...override }] }), /invalid_request/);
});
