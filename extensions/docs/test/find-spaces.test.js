import test from "node:test";
import assert from "node:assert/strict";
import { runSource } from "../../../packages/shared/vm-source.cjs";

function harness({ initialRegex = false, locale = "en" } = {}) {
  const handlers = {};
  const timers = new Map();
  let observe;
  let shown = false;
  const calls = [];
  const work = { scans: 0, visibilityChecks: 0, searches: 0, scheduled: 0 };
  const labels = locale === "ja" ? ["前へ", "次へ", "その他", "閉じる"] : ["Previous", "Next", "More", "Close"];
  function element() {
    return {
      isConnected: true, value: "", children: [], handlers: {}, attributes: {},
      checkVisibility: () => true,
      setAttribute(name, value) { this.attributes[name] = value; },
      getAttribute(name) { return this.attributes[name]; },
      append(...items) { this.children.push(...items); },
      addEventListener(name, callback) { this.handlers[name] = callback; },
      focus() { document.activeElement = this; },
      select() { this.selected = true; },
      setSelectionRange(...range) { this.range = range; },
      remove() { this.isConnected = false; },
      matches: () => true,
    };
  }
  const document = {
    createElement: element,
    addEventListener(name, fn) { handlers[name] = fn; },
  };
  const surface = {
    ...element(), checkVisibility() { work.visibilityChecks++; return shown; },
    classList: { add() {}, remove() {} }, style: { setProperty() {}, removeProperty() {} },
  };
  const counter = { textContent: "1 of 4" };
  const regex = { ...element(), checked: initialRegex, click() { this.checked = !this.checked; } };
  const close = { click() { shown = false; observe([{ target: surface, type: "attributes" }]); } };
  const actions = ["Replace", "Replace all", ...labels.slice(0, 2)].map(textContent =>
    ({ textContent, disabled: false, click() { calls.push(textContent); } }));
  const buttons = {
    querySelectorAll() { work.scans++; return actions; },
    contains: node => node === buttons || actions.includes(node),
  };
  const dialog = {
    ...element(), closest: () => surface,
    contains(node) { return actions.includes(node) || this.children.includes(node) && node.isConnected; },
    querySelector(selector) {
      if (selector.endsWith("FindInputCounter")) return counter;
      if (selector.includes("regular_expressions")) return regex;
      if (selector.endsWith("CloseButtonContainer button")) return close;
      if (selector.endsWith("ButtonsContainer")) return buttons;
      assert.fail(selector);
    },
  };
  const find = {
    ...element(), parentElement: { parentElement: { contains: child => child === counter, querySelectorAll: () => [find] } },
    closest: selector => selector.endsWith("FindandreplacedialogContainer") ? dialog : null,
    dispatchEvent(event) { assert.equal(event.type, "input"); work.searches++; },
  };
  const controls = labels.map(label => ({ getAttribute: () => label }));
  const quick = {
    querySelector: () => ({ closest: () => controls[2] }),
    querySelectorAll: () => controls, getBoundingClientRect: () => ({ top: 100 }),
  };
  const input = {
    ...element(), selectionStart: 3, selectionEnd: 5, selectionDirection: "backward",
    closest: selector => selector.startsWith("#docs-slidingdialog-content") ? quick : null,
  };
  function emit(target, type = "input", options = {}) {
    handlers[type]({ target, type, isTrusted: true, ...options });
    for (const [callback, ms] of timers) if (ms === 0) { timers.delete(callback); callback(); }
  }
  controls[2].click = () => {
    shown = true;
    find.value = input.value;
    find.focus();
    emit(find, "focusin");
  };
  runSource("packages/extension/src/find-spaces.js", {
    document, Event, chrome: { i18n: { getMessage: () => "Find" } },
    setTimeout(fn, ms) { work.scheduled++; timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    queueMicrotask(fn) { fn(); },
    MutationObserver: class {
      constructor(fn) { observe = fn; }
      observe() {}
      disconnect() { observe = null; }
    },
  }, { newContext: true });
  function open(text) {
    input.focus();
    input.value = text;
    emit(input);
    return dialog.children.at(-1);
  }
  return { open, emit, input, find, document, regex, actions, calls, controls, timers, dialog, surface, counter,
    sync: (...records) => observe(records), shown: () => shown, work, buttons };
}

function key(bar, key, init = {}) {
  let prevented = false;
  bar.handlers.keydown({ key, target: bar.children[0], preventDefault() { prevented = true; }, stopPropagation() {}, ...init });
  return prevented;
}

test("quick Find treats each ordinary space or NBSP as one of either and escapes everything else", () => {
  for (const gap of [" ", "\u00a0"]) {
    const h = harness();
    const text = ["Supplementary", "Fig.", "1"].join(gap);
    const bar = h.open(text);
    const [query, count, previous, next] = bar.children;
    assert.equal(query.value, text);
    assert.deepEqual(query.range, [3, 5, "backward"]);
    assert.equal(h.document.activeElement, query);
    assert.equal(h.regex.checked, true);
    const expression = new RegExp("^" + h.find.value + "$");
    for (const a of [" ", "\u00a0"]) for (const b of [" ", "\u00a0"]) {
      assert.ok(expression.test("Supplementary" + a + "Fig." + b + "1"));
    }
    for (const mismatch of ["Supplementary FigX 1", "Supplementary\tFig. 1", "Supplementary  Fig. 1", "Supplementary\u202fFig. 1"]) {
      assert.ok(!expression.test(mismatch));
    }
    query.value = "日本語 (a+b)*?^$|[]{}\\.  2";
    query.handlers.input({ isComposing: true });
    assert.equal(expression.source, new RegExp("^" + h.find.value + "$").source);
    query.handlers.compositionend();
    assert.ok(new RegExp(h.find.value).test(query.value.replace("  ", "\u00a0 ")));
    query.value = "";
    query.handlers.input({});
    assert.equal(h.find.value, "");
    h.counter.textContent = "0 of 0";
    h.actions[3].disabled = true;
    h.sync();
    assert.equal(count.textContent, "0 of 0");
    assert.equal(next.disabled, true);
    next.handlers.click();
    assert.deepEqual(h.calls, []);
    h.actions[3].disabled = false;
    previous.handlers.click();
    next.handlers.click();
    assert.deepEqual(h.calls, ["Previous", "Next"]);
    assert.equal(key(bar, "Escape"), true);
    assert.equal(h.regex.checked, false);
    assert.equal(bar.isConnected, false);
  }
});

test("localized navigation, IME, reselect, and More restore the user's regex preference", () => {
  for (const initialRegex of [true, false]) {
    const h = harness({ initialRegex, locale: "ja" });
    const bar = h.open("Fig. 3");
    assert.equal(key(bar, "Enter", { isComposing: true }), false);
    assert.equal(key(bar, "Enter"), true);
    assert.equal(key(bar, "Enter", { shiftKey: true }), true);
    assert.deepEqual(h.calls, ["次へ", "前へ"]);
    assert.equal(key(bar, "f", { metaKey: true }), true);
    assert.ok(bar.children[0].selected);
    bar.children[4].handlers.click();
    assert.equal(h.regex.checked, initialRegex);
    assert.equal(h.find.value, initialRegex ? "Fig\\. 3" : "Fig. 3");
    assert.equal(h.document.activeElement, h.find);
    assert.equal(h.find.selected, true);
    assert.equal(bar.isConnected, false);
  }
});

test("ignores unrelated fields, synthetic events, incomplete composition and manual Find and replace", () => {
  const h = harness();
  h.open("普通");
  assert.equal(h.work.scheduled, 0);
  h.input.value = "A B";
  h.emit(h.input, "input", { isTrusted: false });
  h.emit(h.input, "input", { isComposing: true });
  h.find.focus();
  h.emit(h.find, "focusin");
  h.emit(h.input);
  assert.equal(h.shown(), false);
  h.input.focus();
  h.emit(h.input, "compositionend");
  assert.equal(h.regex.checked, true);
  h.dialog.children[0].children[5].handlers.click();
  assert.equal(h.regex.checked, false);
});

test("an IME commit and equivalent spaces trigger only one search without resetting the match", () => {
  const h = harness();
  const bar = h.open("Fig. 1");
  const query = bar.children[0];
  query.value = "図 2";
  query.handlers.compositionend();
  key(bar, "Enter");
  const searches = h.work.searches;
  query.handlers.input({});
  query.value = "図\u00a02";
  query.handlers.input({});
  assert.equal(h.work.searches, searches);
  query.value += "a";
  query.handlers.input({});
  assert.equal(h.work.searches, searches + 1);
  assert.equal(h.find.value, "図[ \\xA0]2a");
});

test("match counts reuse validated controls until a redraw and clicks always recheck them", () => {
  const h = harness();
  const [query, count, previous, next] = h.open("A B").children;
  const initial = { ...h.work };
  h.emit(query);
  h.counter.textContent = "2 of 4";
  h.actions[2].disabled = true;
  h.sync({ target: h.counter, type: "childList" }, { target: h.actions[2], type: "attributes" });
  assert.equal(count.textContent, "2 of 4");
  assert.equal(previous.disabled, true);
  assert.deepEqual(h.work, initial);
  h.actions[2] = { ...h.actions[2], disabled: false };
  h.sync({ target: h.buttons, type: "childList" });
  assert.equal(previous.disabled, false);
  assert.equal(h.work.scans, initial.scans + 1);
  h.actions.unshift(h.actions[3]);
  h.sync({ target: h.buttons, type: "childList" });
  assert.equal(next.disabled, true);
  next.handlers.click();
  assert.deepEqual(h.calls, []);
});

test("stale or ambiguous controls cannot trigger navigation or replacement", () => {
  const h = harness();
  h.controls[2].disabled = true;
  assert.equal(h.open("A B"), undefined);
  h.controls[2].disabled = false;
  h.actions.push(h.actions[2]);
  assert.equal(h.open("A B"), undefined);
  assert.equal(h.regex.checked, false);
  h.actions.pop();
  const bar = h.open("A B");
  h.actions[3].textContent = "Replace all";
  key(bar, "Enter");
  assert.deepEqual(h.calls, []);
  assert.equal(h.regex.checked, false);
  h.actions[3].textContent = "Next";
  const second = h.open("C D");
  h.surface.isConnected = false;
  h.sync();
  assert.equal(second.isConnected, false);
  assert.equal(h.regex.checked, false);
});

test("the automatic handoff expires before a later manual search", () => {
  const h = harness();
  h.controls[2].click = () => {};
  h.open("A B");
  const [expire] = h.timers.keys();
  expire();
  h.find.value = "A B";
  h.find.focus();
  h.emit(h.find, "focusin");
  assert.equal(h.regex.checked, false);
  assert.equal(h.dialog.children.length, 0);
});
