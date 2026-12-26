import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runSource } from "../../../packages/shared/vm-source.cjs";
import { webcrypto } from "node:crypto";

const source = readFileSync(resolve("packages/extension/src/content-script.js"), "utf8");

function harness(pathname = `/document/d/1Abcdefghijklmnop/edit`, options = {}) {
  let listener;
  let timerId = 0;
  const timers = new Map();
  let now = 0;
  const commands = [];
  const editorDocument = new EventTarget();
  const cursorNode = {};
  const originalRange = {
    startContainer: cursorNode, endContainer: cursorNode,
    startOffset: 3, endOffset: options.selectedText ? 8 : 3,
    cloneRange() { return { ...this }; },
  };
  let ranges = [originalRange];
  const selection = {
    get rangeCount() { return ranges.length; },
    getRangeAt(index) { return ranges[index]; },
    removeAllRanges() { ranges = []; },
    addRange(range) { ranges.push(range); },
  };
  const editorTarget = Object.assign(new EventTarget(), {
    isContentEditable: true,
    isConnected: true,
    textContent: "",
    contains(node) { return node === cursorNode; },
    focus() {
      editorDocument.activeElement = this;
      if (options.focusMovesSelection) ranges = [{ ...originalRange, startOffset: 0, endOffset: 0 }];
    },
  });
  editorDocument.body = { isContentEditable: false, focus() { assert.fail("noneditable BODY must not be focused"); } };
  editorDocument.activeElement = options.bodyActive ? editorDocument.body : editorTarget;
  editorDocument.querySelectorAll = (selector) => {
    assert.equal(selector, '[contenteditable="true"][role="textbox"]');
    return options.candidates ?? [editorTarget];
  };
  editorDocument.getSelection = () => selection;
  editorDocument.execCommand = (command, _showUi, value) => {
    commands.push({ command, value });
    return true;
  };
  const frame = { contentDocument: editorDocument };
  const context = {
    chrome: {
      runtime: {
        onMessage: {
          addListener(value) {
            listener = value;
          },
        },
      },
    },
    crypto: webcrypto,
    Date: { now: () => now },
    location: { pathname },
    setTimeout(callback, milliseconds) {
      const id = ++timerId;
      timers.set(id, { callback, at: now + milliseconds, milliseconds });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    document: {
      activeElement: frame,
      querySelector() {
        return frame;
      },
    },
  };
  runSource("packages/extension/src/content-script.js", context, { newContext: true });
  const send = (message) => {
    let response;
    listener({ documentId: "1Abcdefghijklmnop", deadlineAt: now + 150_000, ...message }, {}, (value) => { response = value; });
    return response;
  };
  return {
    commands,
    editorDocument,
    editorTarget,
    selection,
    context,
    timers,
    sendAsync(message) {
      const responses = [];
      let keepAlive;
      const response = new Promise(resolve => {
        keepAlive = listener({ documentId: "1Abcdefghijklmnop", deadlineAt: now + 150_000, ...message }, {}, value => {
          responses.push(value);
          resolve(value);
        });
      });
      return { response, responses, keepAlive };
    },
    advance(milliseconds) {
      now += milliseconds;
      for (const [id, timer] of Array.from(timers)) {
        if (timers.has(id) && timer.at <= now) {
          timers.delete(id);
          timer.callback();
        }
      }
    },
    expire() {
      now += 15_000;
      const [id, timer] = Array.from(timers).find(([, timer]) => timer.milliseconds > 2_000) ?? [];
      timers.delete(id);
      timer?.callback();
    },
    send,
  };
}

function editContextHarness(options = {}) {
  const h = harness(undefined, options);
  const observers = [];
  const pastes = [];
  class DataTransfer {
    constructor() { this.values = new Map(); }
    setData(type, value) { this.values.set(type, value); }
    getData(type) { return this.values.get(type) ?? ""; }
  }
  class ClipboardEvent extends Event {
    constructor(type, init) {
      super(type, init);
      this.clipboardData = init.clipboardData;
    }
  }
  class MutationObserver {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(target, config) {
      assert.equal(target, h.editorTarget);
      assert.equal(config.childList, true);
      assert.equal(config.characterData, true);
      assert.equal(config.subtree, true);
      this.target = target;
    }
    disconnect() { this.target = null; }
  }
  h.editorDocument.defaultView = { DataTransfer, ClipboardEvent, MutationObserver };
  h.editorTarget.editContext = options.editContext ?? { text: "x", selectionStart: 1, selectionEnd: 1 };
  h.editorTarget.addEventListener("paste", event => {
    pastes.push(event);
    options.onPaste?.(event, h);
  });
  h.editorDocument.getSelection = () => assert.fail("EditContext must not use or restore the DOM selection");
  return Object.assign(h, {
    pastes,
    observers,
    project(text) {
      h.editorTarget.textContent = text;
      for (const observer of observers) if (observer.target) observer.callback([]);
    },
  });
}

test("EditContext paste waits for the owned token in the textbox projection, without touching DOM ranges", async () => {
  const h = editContextHarness({ bodyActive: true, onPaste(_event, fixture) {
    fixture.editorTarget.editContext = null;
  } });
  assert.equal(h.send({ type: "kosaji.canInsertField" }).canInsert, true);
  const capture = h.sendAsync({ type: "kosaji.captureAnchor" });
  assert.equal(capture.keepAlive, true);
  assert.equal(capture.responses.length, 0);
  assert.equal(h.pastes.length, 1);
  const paste = h.pastes[0];
  const anchor = paste.clipboardData.getData("text/plain");
  assert.match(anchor, /^⟦FD-[A-Za-z0-9]{20}⟧$/);
  assert.equal(paste.clipboardData.getData("text/html"), "");
  assert.equal(paste.bubbles, true);
  assert.equal(paste.cancelable, true);
  assert.equal(paste.defaultPrevented, false);
  assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "ANCHOR_PENDING");
  assert.equal(h.send({ type: "kosaji.anchorWriteStarted", anchor }).ok, false);
  h.editorDocument.body.textContent = anchor; // An accessibility announcement is not the document.
  h.project("");
  assert.equal(capture.responses.length, 0);
  h.advance(250);
  h.project("Synthetic projection " + anchor);
  assert.equal((await capture.response).ok, true);
  assert.equal(capture.responses.length, 1);
  assert.equal(h.observers.every(observer => !observer.target), true);
  assert.equal(h.timers.size, 1); // Only the pending-anchor expiry remains.
  assert.equal(h.send({ type: "kosaji.anchorWriteStarted", anchor }).ok, true);
  assert.equal(h.send({ type: "kosaji.commitAnchor", anchor }).ok, true);
  assert.equal(h.timers.size, 0);
  assert.equal(h.commands.length, 0);
});

test("EditContext accepts an immediate unique echo but never falls back to native Undo", async () => {
  const h = editContextHarness({ onPaste(event, fixture) {
    fixture.editorTarget.textContent = event.clipboardData.getData("text/plain");
  } });
  const capture = h.sendAsync({ type: "kosaji.captureAnchor" });
  const { anchor, ok } = await capture.response;
  assert.equal(ok, true);
  assert.equal(capture.keepAlive, true);
  assert.equal(h.send({ type: "kosaji.rollbackAnchor", anchor }).removed, false);
  assert.equal(h.commands.length, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "ANCHOR_EXPIRED");
  assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "ANCHOR_EXPIRED");
  assert.equal(h.send({ type: "kosaji.commitAnchor", anchor }).ok, true);
  assert.equal(h.sendAsync({ type: "kosaji.captureAnchor" }).keepAlive, true);
  assert.equal(h.pastes.length, 2);
});

test("EditContext rejects invalid or noncollapsed offsets before focusing or pasting", () => {
  for (const editContext of [
    { text: "abc", selectionStart: 1, selectionEnd: 2 },
    { text: "abc", selectionStart: 2, selectionEnd: 1 },
    { text: "abc", selectionStart: -1, selectionEnd: -1 },
    { text: "abc", selectionStart: 4, selectionEnd: 4 },
    { text: "abc", selectionStart: 1.5, selectionEnd: 1.5 },
    { text: "abc", selectionStart: 1, selectionEnd: NaN },
    { text: 5, selectionStart: 0, selectionEnd: 0 },
  ]) {
    const h = editContextHarness({ editContext });
    let focused = false;
    h.editorTarget.focus = () => { focused = true; };
    assert.equal(h.send({ type: "kosaji.canInsertField" }).canInsert, false);
    assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "CURSOR_UNAVAILABLE");
    assert.equal(focused, false);
    assert.equal(h.pastes.length, 0);
    assert.equal(h.commands.length, 0);
    assert.equal(h.timers.size, 0);
  }
});

test("EditContext refuses a focus-induced text, cursor, or context change without restoring a DOM range", () => {
  for (const change of [
    target => { target.editContext.selectionStart = target.editContext.selectionEnd = 0; },
    target => { target.editContext.text = "other synthetic text"; },
    target => { target.editContext = { ...target.editContext }; },
    target => { target.editContext = null; },
  ]) {
    const h = editContextHarness();
    h.editorTarget.focus = () => change(h.editorTarget);
    assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "CURSOR_UNAVAILABLE");
    assert.equal(h.pastes.length, 0);
    assert.equal(h.commands.length, 0);
    assert.equal(h.observers.length, 0);
    assert.equal(h.timers.size, 0);
  }
});

test("EditContext rejects unavailable clipboard/observer support rather than trying legacy insertion", () => {
  for (const feature of ["DataTransfer", "ClipboardEvent", "MutationObserver", "dispatchEvent"]) {
    const h = editContextHarness();
    const owner = feature === "dispatchEvent" ? h.editorTarget : h.editorDocument.defaultView;
    owner[feature] = undefined;
    assert.equal(h.send({ type: "kosaji.canInsertField" }).canInsert, false);
    assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "CURSOR_UNAVAILABLE");
    assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "CURSOR_UNAVAILABLE");
    assert.equal(h.pastes.length, 0);
    assert.equal(h.commands.length, 0);
    assert.equal(h.timers.size, 0);
  }
  const h = editContextHarness();
  h.editorDocument.defaultView.ClipboardEvent = class extends Event {
    constructor(type, init) { super(type, init); this.clipboardData = { getData: () => "" }; }
  };
  assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "CURSOR_UNAVAILABLE");
  assert.equal(h.pastes.length, 0);
  assert.equal(h.timers.size, 0);
});

test("EditContext refuses a preexisting generated token before dispatching paste", () => {
  const h = editContextHarness();
  h.context.crypto = { getRandomValues: bytes => bytes.fill(0) };
  h.editorTarget.textContent = "⟦FD-" + "2".repeat(20) + "⟧";
  assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "CURSOR_UNAVAILABLE");
  assert.equal(h.pastes.length, 0);
  assert.equal(h.observers.length, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.commands.length, 0);
});

test("EditContext unknown acknowledgement retains a fence for late paste and is never retried or undone", async () => {
  const h = editContextHarness();
  const capture = h.sendAsync({ type: "kosaji.captureAnchor" });
  const anchor = h.pastes[0].clipboardData.getData("text/plain");
  h.advance(2_000);
  assert.equal((await capture.response).code, "CURSOR_UNAVAILABLE");
  assert.equal(h.observers.every(observer => !observer.target), true);
  assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "ANCHOR_PENDING");
  h.project(anchor); // A late acknowledgement cannot turn failure into success.
  h.expire();
  assert.equal(h.send({ type: "kosaji.canInsertField" }).canInsert, false);
  assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "ANCHOR_EXPIRED");
  assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "ANCHOR_EXPIRED");
  assert.equal(h.send({ type: "kosaji.rollbackAnchor", anchor }).removed, false);
  assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "ANCHOR_EXPIRED");
  assert.equal(capture.responses.length, 1);
  assert.equal(h.timers.size, 0);
  assert.equal(h.pastes.length, 1);
  assert.equal(h.commands.length, 0);
  h.send({ type: "kosaji.commitAnchor", anchor }); // Revision-guarded API cleanup owns reconciliation.
  assert.equal(h.send({ type: "kosaji.canInsertField" }).canInsert, true);
  assert.equal(h.sendAsync({ type: "kosaji.captureAnchor" }).keepAlive, true);
  assert.equal(h.pastes.length, 2);
});

test("EditContext cannot acknowledge an overdue projection before its timeout callback runs", async () => {
  for (const delay of [2_000, 2_001, -1, 150_000]) {
    const h = editContextHarness();
    const capture = h.sendAsync({ type: "kosaji.captureAnchor" });
    const anchor = h.pastes[0].clipboardData.getData("text/plain");
    // Mutation observers can run first when a long paste handler releases the event loop.
    h.context.Date.now = () => delay;
    h.project(anchor);
    assert.equal((await capture.response).code, delay >= 150_000 ? "REQUEST_EXPIRED" : "CURSOR_UNAVAILABLE");
    h.context.Date.now = () => 0;
    assert.equal(h.send({ type: "kosaji.anchorWriteStarted", anchor }).ok, false);
    assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "ANCHOR_PENDING");
    h.advance(150_000);
    assert.equal(h.timers.size, 0);
    assert.equal(h.commands.length, 0);
    assert.equal(capture.responses.length, 1);
  }
});

test("EditContext refuses duplicate projected anchors and retains recovery state", async () => {
  const h = editContextHarness();
  const capture = h.sendAsync({ type: "kosaji.captureAnchor" });
  const anchor = h.pastes[0].clipboardData.getData("text/plain");
  h.project(anchor + " " + anchor);
  assert.equal((await capture.response).ok, false);
  assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "ANCHOR_PENDING");
  h.send({ type: "kosaji.rollbackAnchor", anchor });
  assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "ANCHOR_EXPIRED");
  assert.equal(h.observers.every(observer => !observer.target), true);
  assert.equal(h.timers.size, 0);
  assert.equal(h.commands.length, 0);
});

test("EditContext deadline bounds acknowledgement and is checked again after focus", async () => {
  const h = editContextHarness();
  const capture = h.sendAsync({ type: "kosaji.captureAnchor", deadlineAt: 500 });
  h.advance(500);
  assert.equal((await capture.response).code, "REQUEST_EXPIRED");
  assert.equal(h.observers.every(observer => !observer.target), true);
  assert.equal(h.commands.length, 0);
  const focusExpired = editContextHarness();
  focusExpired.editorTarget.focus = () => focusExpired.advance(1);
  assert.equal(focusExpired.send({ type: "kosaji.captureAnchor", deadlineAt: 1 }).code, "REQUEST_EXPIRED");
  assert.equal(focusExpired.pastes.length, 0);
  assert.equal(focusExpired.timers.size, 0);
});

test("EditContext clear, rollback, and expiry settle an in-flight capture exactly once", async () => {
  for (const action of ["commitAnchor", "rollbackAnchor", "expiry"]) {
    const h = editContextHarness();
    const capture = h.sendAsync({ type: "kosaji.captureAnchor" });
    const anchor = h.pastes[0].clipboardData.getData("text/plain");
    if (action === "expiry") h.expire();
    else h.send({ type: "kosaji." + action, anchor });
    assert.equal((await capture.response).code, "ANCHOR_EXPIRED", action);
    assert.equal(h.observers.every(observer => !observer.target), true);
    assert.equal(h.timers.size, 0);
    h.project(anchor);
    h.advance(150_000);
    assert.equal(capture.responses.length, 1);
    assert.equal(h.commands.length, 0);
  }
});

test("EditContext acknowledges neither a detached target nor a changed document/frame", async () => {
  for (const change of [
    h => { h.editorTarget.isConnected = false; },
    h => { h.context.location.pathname = "/document/d/1OtherDocumentXX/edit"; },
    h => { h.context.document.querySelector = () => ({ contentDocument: {} }); },
    h => { h.context.document.querySelector = () => null; },
  ]) {
    const h = editContextHarness();
    const capture = h.sendAsync({ type: "kosaji.captureAnchor" });
    const anchor = h.pastes[0].clipboardData.getData("text/plain");
    change(h);
    h.project(anchor);
    assert.equal((await capture.response).code, "CURSOR_UNAVAILABLE");
    assert.equal(h.observers.every(observer => !observer.target), true);
    assert.equal(h.timers.size, 1);
    assert.equal(h.commands.length, 0);
  }
});

test("EditContext expiry never native-undoes a confirmed anchor, even with no user edit or API attempt", async () => {
  const h = editContextHarness();
  const capture = h.sendAsync({ type: "kosaji.captureAnchor" });
  const anchor = h.pastes[0].clipboardData.getData("text/plain");
  h.project(anchor);
  assert.equal((await capture.response).ok, true);
  h.expire();
  assert.equal(h.commands.length, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "ANCHOR_EXPIRED");
});

function uiHarness(fieldLink, { rejectModal = false } = {}) {
  let listener;
  const observers = new Set();
  class MutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
    }
    observe(target) {
      this.targets.add(target);
      observers.add(this);
    }
    disconnect() {
      observers.delete(this);
    }
  }
  const location = { pathname: "/document/d/1Abcdefghijklmnop/edit" };
  let now = Date.now();
  let timeout;
  let selectedNode;
  let scrolled = false;
  class FakeElement extends EventTarget {
    constructor(tagName) {
      super();
      this.tagName = tagName.toUpperCase();
      this.children = [];
      this.dataset = {};
      this.open = false;
      this.parentNode = undefined;
      this.textContent = "";
    }

    append(...children) {
      for (const child of children) {
        child.parentNode = this;
        this.children.push(child);
      }
    }

    close() {
      this.open = false;
    }

    focus() {
      this.focused = true;
    }

    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
      this.parentNode = undefined;
    }

    scrollIntoView() {
      scrolled = true;
    }

    setAttribute(name, value) {
      this[name] = value;
    }

    getAttribute(name) { return this[name] ?? null; }
    hasAttribute(name) { return Object.hasOwn(this, name); }

    showModal() {
      if (rejectModal) throw new Error("Modal unavailable");
      this.open = true;
    }
  }
  const body = new FakeElement("body");
  const link = fieldLink ? new FakeElement("a") : undefined;
  if (link) link.href = fieldLink;
  const range = {
    selectNodeContents(node) {
      selectedNode = node;
    },
  };
  const selection = {
    addRange(value) {
      assert.equal(value, range);
      this.rangeCount = 1;
    },
    getRangeAt() { return range; },
    removeAllRanges() { this.rangeCount = 0; },
  };
  const editorDocument = {
    activeElement: {},
    body: {},
    querySelectorAll() {
      return [];
    },
  };
  const frame = { contentDocument: editorDocument };
  const document = {
    activeElement: frame,
    body,
    createElement(tagName) {
      return new FakeElement(tagName);
    },
    createRange() {
      return range;
    },
    getSelection() {
      return selection;
    },
    querySelector() {
      return frame;
    },
    querySelectorAll(selector) {
      assert.equal(selector, "a[href]");
      return link ? [link] : [];
    },
  };
  runSource("packages/extension/src/content-script.js", {
    location,
    MutationObserver,
    Date: { now: () => now },
    chrome: {
      i18n: {
        getMessage(key) {
          return {
            dialog_cancel: "Cancel",
            dialog_no: "No",
            dialog_ok: "OK",
            dialog_yes: "Yes",
          }[key];
        },
      },
      runtime: {
        onMessage: {
          addListener(value) {
            listener = value;
          },
        },
      },
    },
    clearTimeout() { timeout = undefined; },
    crypto: webcrypto,
    document,
    setTimeout(callback) {
      timeout = callback;
      return 1;
    },
  }, { newContext: true });
  const send = (message) => {
    let response;
    listener({ documentId: "1Abcdefghijklmnop", deadlineAt: now + 150_000, ...message }, {}, (value) => { response = value; });
    return response;
  };
  const sendAsync = (message) => {
    let resolveResponse;
    const response = new Promise((resolve) => {
      resolveResponse = resolve;
    });
    listener({ documentId: "1Abcdefghijklmnop", deadlineAt: now + 150_000, ...message }, {}, resolveResponse);
    return { dialog: body.children.at(-1), response };
  };
  return {
    body,
    observers,
    mutate(target) {
      for (const observer of observers) {
        if (observer.targets.has(target)) observer.callback([{ target }]);
      }
    },
    link, document, selection, editorDocument,
    location,
    expire() { now += 150_000; timeout?.(); },
    trusted(target, type = "click") {
      target.dispatchEvent(Object.defineProperty(new Event(type, { cancelable: true }), "isTrusted", { value: true }));
    },
    get scrolled() {
      return scrolled;
    },
    get selectedNode() {
      return selectedNode;
    },
    send,
    sendAsync,
  };
}

test("inserts and safely undoes an untouched short-lived cursor anchor", () => {
  const { commands, send } = harness();
  const captured = send({ type: "kosaji.captureAnchor" });
  assert.equal(captured.ok, true);
  assert.match(captured.anchor, /^⟦FD-[A-Za-z0-9]{20}⟧$/);
  assert.equal(commands[0].command, "insertText");
  const rolledBack = send({ type: "kosaji.rollbackAnchor", anchor: captured.anchor });
  assert.equal(rolledBack.ok, true);
  assert.equal(rolledBack.removed, true);
  assert.equal(commands[1].command, "undo");
});

test("legacy insertion reports missing editor commands before moving focus", () => {
  const h = harness(undefined, { bodyActive: true });
  h.editorDocument.execCommand = undefined;
  assert.equal(h.send({ type: "kosaji.canInsertField" }).canInsert, false);
  assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "CURSOR_UNAVAILABLE");
  assert.equal(h.editorDocument.activeElement, h.editorDocument.body);
  assert.equal(h.timers.size, 0);
});

test("focuses the real Docs textbox when BODY is active and preserves the exact cursor or selection", () => {
  for (const selectedText of [false, true]) {
    const { commands, editorDocument, editorTarget, selection, send } = harness(undefined, {
      bodyActive: true, focusMovesSelection: true, selectedText,
    });
    assert.equal(send({ type: "kosaji.canInsertField" }).canInsert, true);
    const before = selection.getRangeAt(0);
    const captured = send({ type: "kosaji.captureAnchor" });
    assert.equal(captured.ok, true);
    assert.equal(editorDocument.activeElement, editorTarget);
    assert.equal(selection.rangeCount, 1);
    const after = selection.getRangeAt(0);
    for (const key of ["startContainer", "endContainer", "startOffset", "endOffset"]) {
      assert.equal(after[key], before[key]);
    }
    assert.equal(commands.length, 1);
    assert.equal(commands[0].command, "insertText");
  }
});

test("refuses missing or ambiguous editable textboxes instead of guessing an insertion target", () => {
  const editable = { isContentEditable: true, isConnected: true };
  for (const candidates of [[], [{ ...editable, isContentEditable: false }], [{ ...editable, isConnected: false }], [editable, { ...editable }]]) {
    const { commands, send } = harness(undefined, { bodyActive: true, candidates });
    assert.equal(send({ type: "kosaji.canInsertField" }).canInsert, false);
    const captured = send({ type: "kosaji.captureAnchor" });
    assert.equal(captured.ok, false);
    assert.equal(captured.code, "CURSOR_UNAVAILABLE");
    assert.equal(commands.length, 0);
  }
});

test("a focused control or a detached textbox cannot redirect insertion to the editor", () => {
  for (const create of [harness, editContextHarness]) {
    for (const detached of [false, true]) {
      const h = create();
      if (detached) h.editorTarget.isConnected = false;
      else h.editorDocument.activeElement = { tagName: "INPUT" };
      h.editorTarget.focus = () => assert.fail("must preserve focus");
      assert.equal(h.send({ type: "kosaji.canInsertField" }).canInsert, false);
      assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "CURSOR_UNAVAILABLE");
      assert.equal(h.commands.length, 0);
    }
  }
});

test("refuses absent or out-of-editor selections without moving the cursor or inserting text", () => {
  for (const outside of [false, true]) {
    const { commands, editorTarget, selection, send } = harness(undefined, { bodyActive: true });
    editorTarget.focus = () => assert.fail("invalid selections must not change focus");
    if (outside) selection.getRangeAt(0).endContainer = {};
    else selection.removeAllRanges();
    assert.equal(send({ type: "kosaji.canInsertField" }).canInsert, false);
    const captured = send({ type: "kosaji.captureAnchor" });
    assert.equal(captured.ok, false);
    assert.equal(captured.code, "CURSOR_UNAVAILABLE");
    assert.equal(commands.length, 0);
  }
});

test("focus cannot redirect a cursor insertion to a different document or editing surface", () => {
  for (const create of [harness, editContextHarness]) {
    for (const change of [
      h => { h.editorTarget.isConnected = false; },
      h => { h.context.location.pathname = "/document/d/1OtherDocumentXX/edit"; },
      h => { h.context.document.querySelector = () => ({ contentDocument: {} }); },
      h => { h.editorDocument.activeElement = { isContentEditable: true }; },
      h => { h.editorTarget.isContentEditable = false; },
    ]) {
      const h = create();
      h.editorTarget.focus = () => change(h);
      assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "CURSOR_UNAVAILABLE");
      assert.equal(h.commands.length, 0);
      assert.equal(h.pastes?.length ?? 0, 0);
      assert.equal(h.timers.size, 0);
    }
  }
});

test("legacy cursor capture rechecks the selection boundaries, editing mode and deadline after focus", () => {
  for (const change of [
    h => { h.editorTarget.contains = () => false; },
    h => { h.editorTarget.editContext = {}; },
    h => { h.selection.addRange = () => {}; },
    h => {
      const add = h.selection.addRange;
      h.selection.addRange = range => add({ ...range, startOffset: 0 });
    },
    h => { h.advance(10); },
  ]) {
    const h = harness();
    h.editorTarget.focus = () => change(h);
    const response = h.send({ type: "kosaji.captureAnchor", deadlineAt: 10 });
    assert.equal(response.code, h.context.Date.now() ? "REQUEST_EXPIRED" : "CURSOR_UNAVAILABLE");
    assert.equal(h.commands.length, 0);
    assert.equal(h.timers.size, 0);
  }
});

test("a rejected anchor command does not create pending state or undo a later edit", () => {
  const { commands, editorDocument, send } = harness();
  const original = editorDocument.execCommand;
  editorDocument.execCommand = () => false;
  assert.equal(send({ type: "kosaji.captureAnchor" }).code, "CURSOR_UNAVAILABLE");
  assert.equal(send({ type: "kosaji.rollbackAnchor", anchor: "⟦FD-Ab3xY9Cd7kLm9Pq2Rs4Tu⟧" }).removed, false);
  assert.equal(commands.length, 0);
  editorDocument.execCommand = original;
  assert.equal(send({ type: "kosaji.captureAnchor" }).ok, true);
  assert.equal(commands.length, 1);
});

test("cancellation dismisses the alert only in its bound document", async () => {
  const h = uiHarness();
  const { response } = h.sendAsync({ type: "kosaji.displayAlert", dialogText: "Synthetic prompt", icon: 0, buttons: 1 });
  assert.equal(h.send({ type: "kosaji.cancelAlert", documentId: "1OtherDocumentXX" }).code, "DOCUMENT_MISMATCH");
  assert.equal(h.send({ type: "kosaji.cancelAlert" }).ok, true);
  assert.equal((await response).choice, 0);
  assert.equal(h.body.children.length, 0);
});

test("reports a strictly validated document ID from the declared content-script page", () => {
  const valid = harness().send({ type: "kosaji.documentContext" });
  assert.equal(valid.ok, true);
  assert.equal(valid.documentId, "1Abcdefghijklmnop");

  const invalid = harness("/spreadsheets/d/1Abcdefghijklmnop/edit")
    .send({ type: "kosaji.documentContext" });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.documentId, undefined);
});

test("never undoes a later user edit while rolling back an anchor", () => {
  const { commands, editorDocument, send } = harness();
  const captured = send({ type: "kosaji.captureAnchor" });
  editorDocument.dispatchEvent(new Event("beforeinput"));
  const rolledBack = send({ type: "kosaji.rollbackAnchor", anchor: captured.anchor });
  assert.equal(rolledBack.ok, false);
  assert.equal(rolledBack.removed, false);
  assert.equal(commands.some((entry) => entry.command === "undo"), false);
});

test("delayed expiry cannot undo after the rollback window or a backwards clock jump", () => {
  for (const delay of [90_001, 3_600_000, -20_000]) {
    const h = harness();
    const { anchor } = h.send({ type: "kosaji.captureAnchor" });
    h.advance(delay);
    if (delay < 0) h.expire();
    assert.deepEqual(h.commands.map(entry => entry.command), ["insertText"]);
    assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "ANCHOR_EXPIRED");
    assert.equal(h.send({ type: "kosaji.rollbackAnchor", anchor }).removed, false);
    assert.equal(h.timers.size, 0);
  }
});

test("neither rollback nor expiry can undo a later input or an edit in another surface", () => {
  for (const change of [
    h => h.editorDocument.dispatchEvent(new Event("input")),
    h => { h.context.document.activeElement = {}; },
    h => { h.editorTarget.isConnected = false; },
    h => { h.editorDocument.activeElement = { isContentEditable: true }; },
    h => { h.editorTarget.editContext = {}; },
    h => { h.context.document.querySelector = () => ({ contentDocument: {} }); },
    h => { h.context.document.querySelector = () => null; },
    h => { h.context.location.pathname = "/document/d/1OtherDocumentXX/edit"; },
  ]) {
    for (const expire of [true, false]) {
      const h = harness();
      const { anchor } = h.send({ type: "kosaji.captureAnchor" });
      change(h);
      if (expire) h.expire();
      else {
        const documentId = h.context.location.pathname.split("/")[3];
        assert.equal(h.send({ type: "kosaji.rollbackAnchor", documentId, anchor }).ok, false);
      }
      assert.deepEqual(h.commands.map(entry => entry.command), ["insertText"]);
    }
  }
});

test("a rejected or throwing editor Undo warns once without a second attempt", () => {
  for (const throws of [true, false]) {
    for (const expire of [true, false]) {
      const h = harness();
      const { anchor } = h.send({ type: "kosaji.captureAnchor" });
      let attempts = 0;
      h.editorDocument.execCommand = () => {
        attempts++;
        if (throws) throw new Error("unavailable");
        return false;
      };
      if (expire) h.expire();
      else assert.equal(h.send({ type: "kosaji.rollbackAnchor", anchor }).removed, false);
      assert.equal(h.timers.size, 0);
      assert.equal(h.send({ type: "kosaji.captureAnchor" }).code, "ANCHOR_EXPIRED");
      h.advance(150_000);
      assert.equal(attempts, 1);
    }
  }
});

test("a missing rollback token neither throws nor clears a pending editor operation", () => {
  const h = harness();
  assert.equal(h.send({ type: "kosaji.rollbackAnchor" }).removed, false);
  const { anchor } = h.send({ type: "kosaji.captureAnchor" });
  assert.equal(h.send({ type: "kosaji.rollbackAnchor" }).removed, false);
  assert.equal(h.send({ type: "kosaji.rollbackAnchor", anchor }).removed, true);
});

test("a document replacement cannot acknowledge or commit the previous document's cursor token", () => {
  const h = harness();
  const { anchor } = h.send({ type: "kosaji.captureAnchor" });
  h.context.location.pathname = "/document/d/1OtherDocumentXX/edit";
  const other = { documentId: "1OtherDocumentXX", anchor };
  assert.equal(h.send({ type: "kosaji.anchorWriteStarted", ...other }).ok, false);
  assert.equal(h.send({ type: "kosaji.commitAnchor", ...other }).ok, false);
  h.context.location.pathname = "/document/d/1Abcdefghijklmnop/edit";
  assert.equal(h.send({ type: "kosaji.rollbackAnchor", anchor }).removed, true);
});

test("clears local anchor state after an API commit", () => {
  const { commands, send } = harness();
  const captured = send({ type: "kosaji.captureAnchor" });
  assert.equal(send({ type: "kosaji.commitAnchor", anchor: captured.anchor }).ok, true);
  const rolledBack = send({ type: "kosaji.rollbackAnchor", anchor: captured.anchor });
  assert.equal(rolledBack.ok, false);
  assert.equal(rolledBack.removed, false);
  assert.equal(commands.some((entry) => entry.command === "undo"), false);
});

test("rejects a second capture while an anchor is pending", () => {
  const { commands, send } = harness();
  const first = send({ type: "kosaji.captureAnchor" });
  assert.equal(send({ type: "kosaji.canInsertField" }).canInsert, false);
  const second = send({ type: "kosaji.captureAnchor" });
  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.equal(second.code, "ANCHOR_PENDING");
  assert.equal(commands.filter((entry) => entry.command === "insertText").length, 1);
  assert.equal(send({ type: "kosaji.commitAnchor", anchor: first.anchor }).ok, true);
  assert.equal(send({ type: "kosaji.canInsertField" }).canInsert, true);
});

test("automatically removes an untouched abandoned anchor", () => {
  const { commands, expire, send } = harness();
  assert.equal(send({ type: "kosaji.captureAnchor" }).ok, true);
  expire();
  assert.equal(commands.at(-1).command, "undo");
  assert.equal(send({ type: "kosaji.captureAnchor" }).ok, true);
  assert.equal(commands.filter((entry) => entry.command === "insertText").length, 2);
});

test("a delayed expiry callback cannot extend the authorization window for API writes", () => {
  for (const [deadlineAt, expiresAt] of [[500, 20_500], [150_000, 90_000]]) {
    for (const now of [-1, expiresAt - 1, expiresAt, expiresAt + 1]) {
      const h = harness();
      const { anchor } = h.send({ type: "kosaji.captureAnchor", deadlineAt });
      // Deliver the message before the timer even when the timer is overdue.
      h.context.Date.now = () => now;
      const started = h.send({ type: "kosaji.anchorWriteStarted", anchor, deadlineAt: now + 1_000 });
      assert.equal(started.ok, now >= 0 && now < expiresAt);
      assert.equal(h.send({ type: "kosaji.commitAnchor", anchor }).ok, true);
      assert.equal(h.timers.size, 0);
      assert.deepEqual(h.commands.map(entry => entry.command), ["insertText"]);
    }
  }
});

test("neither explicit rollback nor expiry undoes an anchor after an API write attempt", () => {
  for (const expireFirst of [false, true]) {
    const { commands, expire, send } = harness();
    const { anchor } = send({ type: "kosaji.captureAnchor" });
    assert.equal(send({ type: "kosaji.anchorWriteStarted", anchor }).ok, true);
    if (expireFirst) expire();
    assert.equal(send({ type: "kosaji.rollbackAnchor", anchor }).ok, false);
    assert.equal(commands.some((entry) => entry.command === "undo"), false);
  }
});

test("rejects a command after same-tab navigation and refuses expired captures", () => {
  const { commands, send } = harness();
  assert.equal(send({ type: "kosaji.captureAnchor", documentId: "1OtherDocumentXX" }).code, "DOCUMENT_MISMATCH");
  assert.equal(send({ type: "kosaji.captureAnchor", documentId: undefined }).code, "DOCUMENT_MISMATCH");
  assert.equal(send({ type: "kosaji.captureAnchor", deadlineAt: 0 }).code, "REQUEST_EXPIRED");
  assert.equal(commands.length, 0);
});

test("expires a dirty anchor without undoing user edits and allows a bounded retry", () => {
  const { commands, editorDocument, expire, send } = harness();
  assert.equal(send({ type: "kosaji.captureAnchor" }).ok, true);
  editorDocument.dispatchEvent(new Event("beforeinput"));
  expire();
  assert.equal(commands.some((entry) => entry.command === "undo"), false);
  const warning = send({ type: "kosaji.captureAnchor" });
  assert.equal(warning.ok, false);
  assert.equal(warning.code, "ANCHOR_EXPIRED");
  assert.equal(send({ type: "kosaji.captureAnchor" }).ok, true);
  assert.equal(commands.filter((entry) => entry.command === "insertText").length, 2);
});

test("returns every documented Zotero alert button value", async () => {
  const ui = uiHarness();
  for (const [buttons, expectedValues] of [
    [0, [1]],
    [1, [0, 1]],
    [2, [0, 1]],
    [3, [0, 1, 2]],
  ]) {
    for (const expected of expectedValues) {
      const pending = ui.sendAsync({
        type: "kosaji.displayAlert",
        dialogText: "Choose",
        icon: 1,
        buttons,
      });
      const actions = pending.dialog.children[2];
      const button = actions.children.find((entry) => Number(entry.dataset.choice) === expected);
      assert.ok(button);
      ui.trusted(button);
      const response = await pending.response;
      assert.equal(response.ok, true);
      assert.equal(response.choice, expected);
      assert.equal(ui.body.children.length, 0);
    }
  }
});

test("settles a superseded alert with its cancel value", async () => {
  const ui = uiHarness();
  const first = ui.sendAsync({
    type: "kosaji.displayAlert",
    dialogText: "First",
    icon: 0,
    buttons: 1,
  });
  const second = ui.sendAsync({
    type: "kosaji.displayAlert",
    dialogText: "Second",
    icon: 2,
    buttons: 0,
  });
  const firstResponse = await first.response;
  assert.equal(firstResponse.ok, true);
  assert.equal(firstResponse.choice, 0);
  const okay = second.dialog.children[2].children[0];
  ui.trusted(okay);
  const secondResponse = await second.response;
  assert.equal(secondResponse.ok, true);
  assert.equal(secondResponse.choice, 1);
});

test("maps Escape to No for a Yes/No alert", async () => {
  const ui = uiHarness();
  const pending = ui.sendAsync({
    type: "kosaji.displayAlert",
    dialogText: "Continue?",
    icon: 2,
    buttons: 2,
  });
  ui.trusted(pending.dialog, "cancel");
  const response = await pending.response;
  assert.equal(response.ok, true);
  assert.equal(response.choice, 0);
});

test("only a user gesture on the current unmodified Zotero dialog can confirm a choice", async () => {
  const ui = uiHarness();
  const pending = ui.sendAsync({ type: "kosaji.displayAlert", dialogText: "Confirm?", icon: 0, buttons: 2 });
  const yes = pending.dialog.children[2].children[1];
  yes.dispatchEvent(new Event("click"));
  pending.dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
  assert.equal(pending.dialog.open, true);
  ui.trusted(yes);
  assert.equal((await pending.response).choice, 1);
  for (const change of [
    dialog => { dialog.children[0].textContent = "Other app"; },
    dialog => { dialog.setAttribute("aria-label", "Other app"); },
    dialog => { dialog.children[2].children[1].setAttribute("aria-label", "No"); },
    dialog => { dialog.children[1].setAttribute("aria-labelledby", "elsewhere"); },
    dialog => { dialog.children[1].textContent = "Changed"; },
    dialog => { dialog.children[1].checkVisibility = () => false; },
    dialog => { dialog.children[2].children[0].textContent = "Yes"; },
    dialog => { dialog.children[2].children[0].disabled = true; },
    dialog => { dialog.children[2].children.reverse(); },
    dialog => { dialog.children[2].children[1].closest = () => dialog; },
    dialog => { dialog.append({}); },
    dialog => { dialog.children[2].children[1].textContent = "No"; },
    dialog => dialog.remove(),
    () => { ui.location.pathname = "/document/d/1OtherDocumentXX/edit"; },
  ]) {
    const next = ui.sendAsync({ type: "kosaji.displayAlert", dialogText: "Confirm?", icon: 0, buttons: 2 });
    change(next.dialog);
    ui.trusted(next.dialog.children[2].children[1]);
    const result = await next.response;
    assert.equal(result.ok, false);
    assert.equal(result.choice, undefined);
    assert.equal(ui.body.children.length, 0);
  }
});

test("an alert removed or broken by a page update releases Zotero without waiting for the deadline", async () => {
  const ui = uiHarness();
  const open = () => ui.sendAsync({ type: "kosaji.displayAlert", dialogText: "Check", icon: 0, buttons: 2 });
  for (const removed of [true, false]) {
    const pending = open();
    assert.equal(ui.observers.size, 1);
    ui.mutate(ui.body);
    assert.equal(pending.dialog.open, true);
    if (removed) pending.dialog.remove();
    else pending.dialog.children[2].remove();
    ui.mutate(removed ? ui.body : pending.dialog);
    assert.equal(ui.observers.size, 0);
    assert.equal((await pending.response).code, "ALERT_UNAVAILABLE");
    assert.equal(ui.body.children.length, 0);
  }
  const next = open();
  ui.trusted(next.dialog.children[2].children[1]);
  assert.equal((await next.response).choice, 1);
  assert.equal(ui.observers.size, 0);
});

test("an unavailable or dismissed one-button dialog does not acknowledge Zotero", async () => {
  for (const action of ["rejected", "closed", "cancelled", "escape"]) {
    const ui = uiHarness(undefined, { rejectModal: action === "rejected" });
    const pending = ui.sendAsync({ type: "kosaji.displayAlert", dialogText: "Check", icon: 0, buttons: 0 });
    if (action === "closed") {
      pending.dialog.close();
      pending.dialog.dispatchEvent(new Event("close"));
    }
    if (action === "cancelled") ui.send({ type: "kosaji.cancelAlert" });
    if (action === "escape") ui.trusted(pending.dialog, "cancel");
    assert.equal((await pending.response).code, "ALERT_UNAVAILABLE");
    assert.equal(ui.body.children.length, 0);
  }
});

test("an expired one-button dialog never fabricates an acknowledgement", async () => {
  const ui = uiHarness();
  const pending = ui.sendAsync({ type: "kosaji.displayAlert", dialogText: "Check", icon: 0, buttons: 0 });
  ui.expire();
  const result = await pending.response;
  assert.equal(result.ok, false);
  assert.equal(result.code, "REQUEST_EXPIRED");
  assert.equal(ui.body.children.length, 0);
});

test("late editor commands cannot move a selection or disable safe cleanup", () => {
  const linkUrl = "https://www.zotero.org/google-docs/?Ab3xY9";
  for (const deadlineAt of [0, undefined, "later"]) {
    const ui = uiHarness(linkUrl);
    assert.equal(ui.send({ type: "kosaji.selectField", linkUrl, deadlineAt }).code, "REQUEST_EXPIRED");
    assert.equal(ui.link.focused, undefined);
    assert.equal(ui.selectedNode, undefined);
    assert.equal(ui.scrolled, false);
    const h = harness();
    assert.equal(h.send({ type: "kosaji.canInsertField", deadlineAt }).code, "REQUEST_EXPIRED");
    const { anchor } = h.send({ type: "kosaji.captureAnchor" });
    assert.equal(h.send({ type: "kosaji.anchorWriteStarted", anchor, deadlineAt }).code, "REQUEST_EXPIRED");
    assert.equal(h.send({ type: "kosaji.rollbackAnchor", anchor, deadlineAt }).removed, true);
  }
});

test("field selection that expires during focus leaves the old range intact", () => {
  const linkUrl = "https://www.zotero.org/google-docs/?Ab3xY9";
  const ui = uiHarness(linkUrl);
  ui.link.focus = ui.expire;
  ui.selection.removeAllRanges = () => assert.fail("expired selection must not remove the user's range");
  assert.equal(ui.send({ type: "kosaji.selectField", linkUrl }).code, "REQUEST_EXPIRED");
  assert.equal(ui.selectedNode, undefined);
  assert.equal(ui.scrolled, false);
});

test("selects an exact field link when the editing DOM exposes it", () => {
  const linkUrl = "https://www.zotero.org/google-docs/?Ab3xY9";
  const ui = uiHarness(linkUrl);
  const response = ui.send({ type: "kosaji.selectField", linkUrl });
  assert.equal(response.ok, true);
  assert.equal(response.selected, true);
  assert.equal(ui.selectedNode?.href, linkUrl);
  assert.equal(ui.selectedNode?.focused, true);
  assert.equal(ui.scrolled, true);
});

test("selecting a Zotero field requires a unique visible link and a confirmed selection", () => {
  const linkUrl = "https://www.zotero.org/google-docs/?Ab3xY9";
  for (const change of [
    ui => { ui.link.checkVisibility = () => false; },
    ui => { ui.link.closest = () => ({}); },
    ui => { ui.link.focus = () => { ui.editorDocument.querySelectorAll = () => [{ href: linkUrl }]; }; },
    ui => { ui.editorDocument.querySelectorAll = () => [{ href: linkUrl }]; },
    ui => { ui.document.getSelection = () => null; },
    ui => { ui.link.focus = () => { ui.link.href = "https://www.zotero.org/google-docs/?Other1"; }; },
    ui => { ui.link.focus = () => { ui.location.pathname = "/document/d/1OtherDocumentXX/edit"; }; },
    ui => { ui.selection.addRange = () => {}; },
    ui => { ui.selection.addRange = () => { throw new Error("detached"); }; },
    ui => { ui.selection.getRangeAt = () => ({}); },
    ui => { ui.selection.isCollapsed = true; },
  ]) {
    const ui = uiHarness(linkUrl);
    change(ui);
    const response = ui.send({ type: "kosaji.selectField", linkUrl });
    assert.equal(response.selected, false);
    assert.equal(response.code, "FIELD_SELECTION_UNAVAILABLE");
    assert.equal(ui.scrolled, false);
  }
});
