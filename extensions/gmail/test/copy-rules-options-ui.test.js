"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { runSource } = require("../../../packages/shared/vm-source.cjs");

// Event-driven UI tests: storage callbacks run on later turns, not inline.
class Element {
  constructor(tag = "input") {
    Object.assign(this, { tag, children: [], listeners: {}, dataset: {}, attrs: {}, style: {}, value: "", checked: false, disabled: false, textContent: "" });
    const classes = new Set();
    this.classList = { add: (...names) => names.forEach((n) => classes.add(n)), remove: (...names) => names.forEach((n) => classes.delete(n)), toggle: (n, on) => on ? classes.add(n) : classes.delete(n), contains: (n) => classes.has(n) };
  }
  addEventListener(name, fn) { (this.listeners[name] ??= []).push(fn); }
  async fire(name, event = {}) { for (const fn of this.listeners[name] ?? []) await fn(event); }
  click() { return this.fire("click"); }
  focus() { this.focused = true; }
  setAttribute(name, value) { this.attrs[name] = value; }
  removeAttribute(name) { delete this.attrs[name]; }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; }
  remove() { this.removed = true; }
  querySelectorAll(selector) {
    return this.children.flatMap((child) => {
      const match = selector === "[data-rule-id]" ? Boolean(child.dataset.ruleId)
        : selector === "input, select, button" ? ["input", "select", "button"].includes(child.tag)
          : selector === `[data-field="${child.dataset.field}"]` || selector === `[data-action="${child.dataset.action}"]`;
      return [...(match ? [child] : []), ...child.querySelectorAll(selector)];
    });
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}
function ruleRow() {
  const row = new Element("section");
  for (const name of ["mode", "account-email", "recipient-type", "recipient", "enabled", "error", "account-error"]) {
    const field = new Element(name.endsWith("error") ? "span" : ["mode", "recipient-type"].includes(name) ? "select" : "input");
    field.dataset.field = name;
    row.appendChild(field);
  }
  const remove = new Element("button"); remove.dataset.action = "remove"; row.appendChild(remove);
  return row;
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
async function setup(initial, options = {}) {
  const key = "copyRulesForGmailSettings";
  let stored = initial;
  let storageListener;
  let writeFailure = false;
  const writes = [], timers = new Map(), pendingWrites = [];
  let timerId = 0;
  const controls = Object.fromEntries(["enabled", "guard-before-send", "show-status", "list", "empty-state", "rule-limit", "rule-template", "status", "add-rule", "save", "export", "import", "import-file", "reset", "dirty-indicator"].map((name) => [name, new Element()]));
  controls["rule-template"].content = { firstElementChild: { cloneNode: ruleRow } };
  const document = new Element("document");
  document.getElementById = (id) => controls[id.replace("copy-rules-", "")];
  document.createElement = (tag) => new Element(tag);
  document.body = new Element("body");
  const window = new Element("window");
  window.setTimeout = (fn, delay) => { const id = ++timerId; timers.set(id, { fn, delay }); return id; };
  window.clearTimeout = (id) => timers.delete(id);
  const runtime = {};
  const chrome = { runtime, storage: {
    onChanged: { addListener(fn) { storageListener = fn; } },
    sync: {
      get(defaults, callback) {
        const snapshot = { ...defaults, ...(stored ? { [key]: stored } : {}) };
        queueMicrotask(() => {
          if (options.changeDuringLoad) {
            stored = options.changeDuringLoad;
            storageListener?.({ [key]: { newValue: stored } }, "sync");
          }
          if (options.loadFailure) runtime.lastError = { message: "offline" };
          callback(snapshot);
          delete runtime.lastError;
        });
      },
      set(value, callback) {
        const finish = () => {
          if (writeFailure) runtime.lastError = { message: "quota exceeded" };
          else { stored = structuredClone(value[key]); writes.push(stored); storageListener?.({ [key]: { newValue: stored } }, "sync"); }
          callback(); delete runtime.lastError;
        };
        if (options.holdWrites) pendingWrites.push(finish); else queueMicrotask(finish);
      },
    },
  } };
  class Reader extends Element {
    readAsText(file) {
      queueMicrotask(() => {
        options.duringRead?.();
        this.result = file.text;
        void this.fire(options.readEvent || "load");
      });
    }
  }
  const context = vm.createContext({ document, window, chrome, TextEncoder, FileReader: Reader, Blob,
    URL: { createObjectURL: () => "blob:synthetic", revokeObjectURL() {} },
    crypto: require("node:crypto").webcrypto,
  });
  runSource("src/copy-rules/settings.js", context);
  runSource("src/copy-rules/editor-model.js", context);
  runSource("src/copy-rules/options.js", context);
  await document.fire("DOMContentLoaded");
  return {
    controls, writes, window, pendingWrites,
    row: () => controls.list.children[0],
    stored: () => stored,
    failWrites: (value) => { writeFailure = value; },
    external(value, area = "sync") { stored = value; storageListener({ [key]: { newValue: value } }, area); },
    async timer(delay) { for (const [id, timer] of [...timers]) if (timer.delay === delay) { timers.delete(id); await timer.fn(); } await flush(); },
    async import(value) { await controls.import.click(); controls["import-file"].files = [{ text: value, size: value.length }]; await controls["import-file"].fire("change"); },
  };
}
const settings = (recipient = "copy@example.test") => ({ enabled: true, guardBeforeSend: true, showStatus: true, rules: [{ id: "rule-1", enabled: true, mode: "bcc", recipient }] });
const field = (row, name) => row.querySelector(`[data-field="${name}"]`);

test("Copy Rules retains settings changed while the editor is loading", async () => {
  const latest = { ...settings("latest@example.test"), enabled: false };
  const h = await setup(settings(), { changeDuringLoad: latest });
  assert.equal(h.controls.enabled.checked, false);
  assert.equal(field(h.row(), "recipient").value, "latest@example.test");
  assert.equal(h.controls.save.disabled, true);
  assert.equal(h.writes.length, 0);
});

test("Copy Rules renders, validates the right field, saves and removes rules through UI events", async () => {
  const h = await setup(settings());
  assert.equal(field(h.row(), "recipient").value, "copy@example.test");
  assert.equal(h.controls.save.disabled, true);
  let row = h.row();
  field(row, "account-email").value = "invalid";
  await field(row, "account-email").fire("input");
  await h.controls.save.click();
  assert.equal(h.writes.length, 0);
  assert.equal(field(row, "account-email").attrs["aria-invalid"], "true");
  assert.equal(field(row, "recipient").attrs["aria-invalid"], undefined);
  field(row, "account-email").value = "Owner <owner@example.test>";
  await field(row, "account-email").fire("input");
  await field(row, "account-email").fire("blur");
  field(row, "recipient").value = "Copy <other@example.test>";
  await field(row, "recipient").fire("input"); await field(row, "recipient").fire("blur");
  field(row, "mode").value = "cc"; await field(row, "mode").fire("change");
  field(row, "enabled").checked = false; await field(row, "enabled").fire("change");
  await h.controls.save.click();
  assert.equal(h.stored().rules[0].recipient, "other@example.test");
  assert.equal(h.stored().rules[0].accountEmail, "owner@example.test");
  assert.equal(h.stored().rules[0].enabled, false);
  row = h.row();
  field(row, "recipient-type").value = "self"; await field(row, "recipient-type").fire("change");
  assert.equal(field(row, "recipient").disabled, true);
  await h.controls.save.click(); assert.equal(h.stored().rules[0].recipientType, "self");
  await h.row().querySelector('[data-action="remove"]').click();
  await h.controls.save.click(); assert.equal(h.stored().rules.length, 0);
  assert.equal(h.controls["empty-state"].classList.contains("is-visible"), true);
  await h.controls["add-rule"].click();
  assert.equal(field(h.row(), "recipient").focused, true);
});

test("autosave preserves edits made while asynchronous storage is pending", async () => {
  const h = await setup(settings(), { holdWrites: true });
  const input = field(h.row(), "recipient");
  input.value = "first@example.test"; await input.fire("input");
  await h.timer(2500);
  assert.equal(h.pendingWrites.length, 1);
  assert.equal(input.disabled, false);
  input.value = "second@example.test"; await input.fire("input");
  h.pendingWrites.shift()(); await flush();
  assert.equal(h.stored().rules[0].recipient, "first@example.test");
  assert.equal(input.value, "second@example.test");
  await h.timer(0);
  h.pendingWrites.shift()(); await flush();
  assert.equal(h.stored().rules[0].recipient, "second@example.test");
  assert.equal(h.controls.save.disabled, true);
});

test("external changes require fresh confirmation and block stale import selections", async () => {
  const h = await setup(settings());
  const input = field(h.row(), "recipient"); input.value = "local@example.test"; await input.fire("input");
  h.external(settings("remote@example.test"));
  await h.timer(2500); assert.equal(h.writes.length, 0);
  await h.controls.save.click(); assert.equal(h.writes.length, 0);
  h.external(settings("newer@example.test"));
  await h.controls.save.click(); assert.equal(h.writes.length, 0);
  await h.controls.save.click(); assert.equal(h.stored().rules[0].recipient, "local@example.test");
  await h.controls.import.click();
  h.external(settings("changed-during-picker@example.test"));
  h.controls["import-file"].files = [{ text: JSON.stringify(settings("import@example.test")), size: 200 }];
  await h.controls["import-file"].fire("change");
  assert.match(h.controls.status.textContent, /changed before the file was selected/);
  assert.equal(h.stored().rules[0].recipient, "changed-during-picker@example.test");
  const event = { preventDefault() { this.prevented = true; } };
  await h.window.fire("beforeunload", event); assert.equal(event.prevented, undefined);
  field(h.row(), "recipient").value = "unsaved@example.test"; await field(h.row(), "recipient").fire("input");
  await h.window.fire("beforeunload", event); assert.equal(event.prevented, true);
  h.external(settings("third@example.test"));
  await h.controls.import.click(); assert.equal(h.controls.import.textContent, "Confirm Import");
  await h.import(JSON.stringify(settings("import@example.test")));
  assert.equal(h.stored().rules[0].recipient, "import@example.test");
});

test("import/export/reset and failed storage leave visible, recoverable UI state", async () => {
  const h = await setup(settings(), { loadFailure: true });
  assert.match(h.controls.status.textContent, /Could not load/);
  await h.import("{"); assert.match(h.controls.status.textContent, /valid JSON/);
  await h.import(JSON.stringify(settings("invalid"))); assert.match(h.controls.status.textContent, /invalid/);
  await h.controls.import.click(); h.controls["import-file"].files = [{ size: 65537 }];
  await h.controls["import-file"].fire("change"); assert.match(h.controls.status.textContent, /too large/);
  await h.import(JSON.stringify(settings()));
  await h.controls.export.click(); assert.match(h.controls.status.textContent, /Exported/);
  for (const name of ["enabled", "guard-before-send", "show-status"]) {
    h.controls[name].checked = !h.controls[name].checked; await h.controls[name].fire("change");
  }
  h.failWrites(true); await h.controls.save.click();
  assert.match(h.controls.status.textContent, /quota exceeded/); assert.equal(h.controls.save.disabled, false);
  await h.timer(2500); assert.match(h.controls.status.textContent, /quota exceeded/);
  await h.controls.reset.click(); assert.equal(h.controls.reset.textContent, "Confirm Reset");
  await h.timer(6000); assert.equal(h.controls.reset.textContent, "Reset");
  await h.controls.reset.click(); await h.controls.reset.click(); assert.match(h.controls.status.textContent, /Could not reset/);
  h.failWrites(false); await h.controls.reset.click(); await h.controls.reset.click();
  assert.equal(h.stored().rules.length, 0); assert.equal(h.controls.save.disabled, true);
  await h.timer(3000); assert.equal(h.controls.status.textContent, "");
});

test("import respects edits synced while the file is being read", async () => {
  for (const dirty of [false, true]) {
    const synced = settings("synced@example.test");
    const h = await setup(settings(), { duringRead: () => h.external(synced) });
    if (dirty) {
      const recipient = field(h.row(), "recipient");
      recipient.value = "draft@example.test";
      await recipient.fire("input");
    }
    await h.import(JSON.stringify(settings("imported@example.test")));
    assert.equal(h.writes.length, 0);
    assert.deepEqual(h.stored(), synced);
    assert.equal(field(h.row(), "recipient").value, dirty ? "draft@example.test" : "synced@example.test");
    assert.match(h.controls.status.textContent, /changed while reading the file/i);
    assert.equal(h.controls.import.disabled, false);
  }
  const h = await setup(settings(), { duringRead: () => h.external(settings()) });
  await h.import(JSON.stringify(settings("imported@example.test")));
  assert.equal(h.stored().rules[0].recipient, "imported@example.test");
});

test("invalid Copy Rules file structures cannot erase rules or broaden account scope", async () => {
  const h = await setup(settings());
  for (const file of [
    { rules: null }, { rules: {} }, { rules: "a@example.test" },
    { rules: [null] }, { rules: [true] }, { rules: [[]] }, { rules: ["a@example.test"] },
    { rules: [{ recipient: ["other@example.test"] }] },
    { rules: [{ recipient: "other@example.test", accountEmail: null }] },
    { rules: [{ recipient: "other@example.test", enabled: "invalid" }] },
    { guardBeforeSend: null }, { enabled: {} }, { showStatus: [] },
    { unrelated: true }
  ]) {
    await h.import(JSON.stringify(file));
    assert.match(h.controls.status.textContent, /Import failed/, JSON.stringify(file));
    assert.equal(h.writes.length, 0);
    assert.equal(field(h.row(), "recipient").value, "copy@example.test");
    assert.equal(h.controls.import.disabled, false);
  }
  await h.import(JSON.stringify({ enabled: "false", rules: [{ enabled: 1, recipientType: "self" }] }));
  assert.equal(h.stored().enabled, false);
  assert.equal(h.stored().rules[0].recipientType, "self");
  await h.import("{}");
  assert.equal(h.stored().rules.length, 0);
});

test("a failed or cancelled file read never replaces existing copy rules", async () => {
  for (const [readEvent, message] of [["error", /Could not read file/], ["abort", /cancelled/]]) {
    const h = await setup(settings(), { readEvent });
    await h.import(JSON.stringify(settings("different@example.test")));
    assert.match(h.controls.status.textContent, message);
    assert.equal(field(h.row(), "recipient").value, "copy@example.test");
    assert.equal(h.writes.length, 0);
    assert.equal(h.controls.import.disabled, false);
  }
});
