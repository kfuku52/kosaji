import test from "node:test";
import assert from "node:assert/strict";
import { runSource } from "../../../packages/shared/vm-source.cjs";

const documentId = "example-document-id";
const field = "https://www.zotero.org/google-docs/?AAAAAA";
const start = () => ({ type: "kosaji.referenceJump", documentId, tabId: "t.0",
  needle: "Fig.\u00a01", occurrence: 1, deadlineAt: Date.now() + 5000 });
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(options = {}) {
  const location = { pathname: "/document/d/" + documentId + "/edit", search: "?tab=t.0" };
  let listen, shown = !options.closed, state = 1, clicked, follow;
  const events = {}, queries = [], notifications = [], badges = [], timers = new Map(), steps = [];
  const controls = [0, 1, 2, 3].map(i => ({
    click() {
      assert.ok(i < 2, "Never click a non-navigation button");
      steps.push(i);
      state = (state - 1 + (i ? 1 : 3)) % 4 + 1;
    },
  }));
  const input = { isConnected: true, checkVisibility: () => shown, value: "",
    dispatchEvent(event) { assert.equal(event.type, "input"); queries.push(this.value); } };
  const bar = {
    querySelector: () => input, querySelectorAll: () => options.changed ? controls.slice(0, 2) : controls,
    get textContent() {
      return (options.label ?? "") + (options.empty ? "0 of 0" : options.ja ? "4 件中 " + state : state + " of 4");
    },
  };
  const frame = { contentDocument: { activeElement: { dispatchEvent(e) {
    assert.equal(e.key, "f");
    if (!options.ignore) shown = true;
  } } } };
  const doc = {
    body: { append(el) { badges.push(el); } },
    createElement() { return { style: {}, addEventListener(_type, fn) { clicked = fn; },
      remove() { this.removed = true; }, contains: () => false }; },
    querySelector(selector) {
      if (selector.startsWith("iframe")) return frame;
      if (selector === ".kosaji-find" && options.spaces) return bar;
      if (selector.startsWith("#docs-slidingdialog")) return shown ? bar : null;
      return null;
    },
    addEventListener(type, fn) { events[type] = fn; },
  };
  const chrome = { runtime: {
    onMessage: { addListener(fn) { listen = fn; } },
    async sendMessage(msg) { notifications.push(msg); if (options.disconnect) throw new Error(); },
  }, i18n: { getMessage: k => k } };
  runSource("packages/extension/src/reference-navigation.js", {
    document: doc, location, URLSearchParams, Event, chrome, innerWidth: 900, innerHeight: 700,
    window: { getSelection: () => options.selection },
    navigator: { platform: "Mac" },
    KeyboardEvent: class { constructor(_t, fields) { Object.assign(this, fields); } },
    MutationObserver: class { constructor(fn) { follow = fn; } disconnect() {} observe() {} },
    setTimeout(fn, ms) {
      if (ms > 500 || (options.manual && ms > 0)) timers.set(fn, ms); else queueMicrotask(fn);
      return fn;
    },
    clearTimeout(fn) { timers.delete(fn); },
  }, { newContext: true });
  return { location, steps, queries, badges, notifications,
    waiting: () => [...timers.values()],
    count(value) { state = value; follow([{ target: { textContent: bar.textContent } }]); },
    send(message) { return new Promise(resolve => listen(message, {}, resolve)); },
    focus() { shown = true; events.focusin({ isTrusted: true, target: input }); },
    fire(ms) { for (const [cb, value] of timers) if (value === ms) cb(); },
    pointer(target, isTrusted = true) { events.pointerdown({ target, isTrusted }); },
    mutate: records => follow(records), click: (isTrusted = true) => clicked({ isTrusted }) };
}

test("reference jumps open Find, preserve raw NBSP and choose the shorter direction without touching replace", async () => {
  const f = fixture({ closed: true });
  assert.equal((await f.send({ type: "kosaji.referenceTab" })).documentId, documentId);
  const read = { type: "kosaji.readSelection", documentId };
  assert.equal((await f.send(read)).text, "");
  assert.equal((await fixture({ selection: "Selected text" }).send(read)).text, "Selected text");
  assert.equal((await fixture({ selection: "A".repeat(12001) }).send(read)).text, "");
  assert.equal((await f.send({ ...start(), occurrence: 4 })).found, true);
  assert.deepEqual(f.steps, [0]);
  assert.deepEqual(f.queries, ["Fig.\u00a01"]);
  const spaces = fixture({ spaces: true });
  assert.equal((await spaces.send({ ...start(), occurrence: 1, spaceOccurrence: 2 })).found, true);
  assert.deepEqual(spaces.steps, [1]);
  const ja = fixture({ ja: true });
  assert.equal((await ja.send({ ...start(), occurrence: 3 })).found, true);
  assert.deepEqual(ja.steps, [1, 1]);
  assert.equal((await fixture({ changed: true }).send({ ...start(), occurrence: 2 })).found, false);
  assert.equal((await fixture({ empty: true }).send(start())).found, false);
});

test("an observed count completes Find early, unrelated mutations cannot reuse an old count", async () => {
  const options = { manual: true };
  const f = fixture(options);
  const result = f.send({ ...start(), occurrence: 2 });
  await tick();
  options.label = "Searching… ";
  f.mutate([{ target: { textContent: "unrelated label" } }]);
  options.empty = true;
  f.mutate([{ target: { textContent: "0 of 0" } }]);
  options.empty = false;
  await tick();
  assert.deepEqual(f.waiting(), [200]);
  assert.deepEqual(f.steps, []);
  f.count(1); // Same numbers, but the counter was rendered for the new query.
  await tick();
  assert.deepEqual(f.steps, [1]);
  assert.deepEqual(f.waiting(), [60]);
  f.count(2);
  assert.equal((await result).found, true);
  assert.deepEqual(f.waiting(), []);

  const late = f.send(start());
  await tick();
  f.location.search = "?tab=t.1";
  f.count(1);
  assert.equal((await late).found, false);
  assert.deepEqual(f.waiting(), []);
});

test("a rejected editor shortcut defers only a current request until the next trusted quick Find", async () => {
  const f = fixture({ closed: true, ignore: true });
  assert.equal((await f.send(start())).found, false);
  assert.equal(f.queries.length, 0);
  f.focus();
  await tick();
  assert.equal(f.queries.length, 1);
  const g = fixture({ closed: true, ignore: true });
  await g.send(start());
  g.fire(12000);
  g.focus();
  await tick();
  assert.equal(g.queries.length, 0);
  for (const change of [{ documentId: "other-document" }, { tabId: "t.1" }, { needle: "" }, { deadlineAt: 0 }]) {
    assert.equal((await g.send({ ...start(), ...change })).found, false);
  }
  assert.deepEqual(g.queries, []);
});

test("clicked Zotero links and asynchronous link previews send only the verified field and document IDs", async () => {
  const f = fixture({ disconnect: true });
  const anchor = { nodeType: 1, isConnected: true, checkVisibility: () => true, matches: () => true,
    getAttribute: () => field, getBoundingClientRect: () => ({ left: 100, bottom: 80 }), closest: () => anchor };
  f.pointer(anchor, false);
  assert.equal(f.badges.length, 0);
  f.pointer(anchor);
  assert.equal(f.badges.length, 1);
  f.click();
  assert.equal(f.badges[0].removed, true);
  assert.deepEqual(f.notifications.map(n => n.open), [false, true]);
  assert.equal(f.notifications[0].fieldId, "AAAAAA");
  assert.equal(f.notifications[0].documentId, documentId);
  const canvas = { closest: selector => selector.includes("kix") ? canvas : null };
  f.pointer(canvas);
  f.mutate([{ type: "childList", addedNodes: [{ nodeType: 3 }, { nodeType: 1, matches: () => false, querySelector: () => anchor }] }]);
  assert.equal(f.badges.length, 2);
  f.fire(6000);
  assert.ok(f.badges[1].removed);
  f.pointer(canvas);
  f.mutate([{ type: "attributes", target: anchor }]);
  f.click(false);
  assert.deepEqual(f.notifications.map(n => n.open), [false, true, false, false]);
  const google = "https://www.google.com/url?q=" + encodeURIComponent(field);
  for (const href of [google + "&q=wrong", google.replace("google.com", "example.org"), google + "&url=wrong", google]) {
    const wrapped = { ...anchor, getAttribute: () => href, closest: () => wrapped };
    f.pointer(wrapped);
  }
  assert.equal(f.notifications.length, 5);
  assert.equal(f.notifications.at(-1).fieldId, "AAAAAA");
  await tick();
});
