const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.parentElement = null;
    this.listeners = {};
    this.attributes = new Map();
    this.dataset = {};
    this.className = "";
    this.id = "";
    this.isConnected = true;
    this.textContent = "";
  }
  appendChild(child) {
    child.parentElement = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  before(child) { this.parentElement.insertBefore(child, this); }
  removeEventListener(type) { delete this.listeners[type]; }
  insertBefore(child, reference) {
    const index = this.children.indexOf(reference);
    child.parentElement = this;
    child.isConnected = true;
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
    return child;
  }
  insertAdjacentElement(position, child) {
    if (position !== "beforebegin" || !this.parentElement) return null;
    return this.parentElement.insertBefore(child, this);
  }
  remove() {
    if (this.parentElement) {
      const index = this.parentElement.children.indexOf(this);
      if (index >= 0) this.parentElement.children.splice(index, 1);
    }
    this.parentElement = null;
    this.isConnected = false;
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === "id") this.id = String(value);
  }
  getAttribute(name) {
    if (name === "id") return this.id || null;
    if (name === "name") return this.name || null;
    if (name === "class") return this.className || null;
    return this.attributes.get(name) || null;
  }
  addEventListener(type, callback) {
    this.listeners[type] = callback;
  }
  contains(candidate) {
    if (candidate === this) return true;
    return this.children.some((child) => child.contains(candidate));
  }
  closest(selector) {
    if (selector === "form") return this.form || null;
    return null;
  }
  matches(selector) {
    return this.tagName === "TEXTAREA" && selector.includes("textarea");
  }
  querySelector(selector) {
    if (this.matches(selector)) return this;
    for (const child of this.children) {
      const match = child.querySelector(selector);
      if (match) return match;
    }
    return null;
  }
}

class FakeTextarea extends FakeElement {
  constructor(documentObject) {
    super("textarea");
    this.ownerDocument = documentObject;
    this.id = "new_comment_field";
    this.name = "comment[body]";
    this._value = "draft";
    this.selectionStart = 5;
    this.selectionEnd = 5;
    this.form = {
      id: "new_comment",
      className: "js-new-comment-form",
      action: "https://github.com/owner/repo/issues/1/comments",
      getAttribute(name) {
        return this[name] || null;
      }
    };
    this.dispatchedEvents = [];
    this.focusCalls = 0;
  }
  get value() { return this._value; }
  set value(value) { this._value = value; }
  focus() { this.focusCalls += 1; }
  getClientRects() { return this.rendered === false ? [] : [{}]; }
  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  dispatchEvent(event) {
    this.dispatchedEvents.push(event);
    return true;
  }
}

function createRuntime(storageValues = {}, language = "en", loadToolbar = true) {
  const messages = require(`../_locales/${language.startsWith("ja") ? "ja" : "en"}/messages.json`);
  const timers = [];
  const navigationListeners = {};
  const storageListeners = [];
  const mutationObservers = [];
  let nextTimerId = 1;

  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      Object.assign(this, init);
    }
  }

  const documentObject = {
    nodeType: 9,
    defaultView: {
      Event: FakeEvent,
      InputEvent: FakeEvent,
      HTMLTextAreaElement: FakeTextarea
    },
    createElement(tagName) {
      return new FakeElement(tagName);
    },
    querySelectorAll(selector) {
      return selector.includes("textarea") && composer.isConnected ? [composer] : [];
    },
    getElementById(id) {
      function find(element) {
        if (element.id === id) return element;
        for (const child of element.children) {
          const match = find(child);
          if (match) return match;
        }
        return null;
      }
      return find(documentRoot);
    }
  };
  const documentRoot = new FakeElement("main");
  const composer = new FakeTextarea(documentObject);
  documentRoot.appendChild(composer);

  const location = {
    href: "https://github.com/owner/repo/issues/1",
    pathname: "/owner/repo/issues/1"
  };
  const context = {
    console,
    URL,
    document: documentObject,
    location,
    chrome: {
      i18n: {
        getMessage(name) { return messages[name]?.message || ""; },
        getUILanguage() { return language; }
      },
      runtime: { lastError: null },
      storage: {
        sync: {
          get(_keys, callback) {
            callback(storageValues);
          }
        },
        onChanged: {
          addListener(callback) {
            storageListeners.push(callback);
          }
        }
      }
    },
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback;
        mutationObservers.push(this);
      }
      observe(target, options) { this.target = target; this.options = options; }
    },
    setTimeout(callback, delay) {
      const timer = { id: nextTimerId++, callback, delay, cleared: false };
      timers.push(timer);
      return timer.id;
    },
    clearTimeout(id) {
      const timer = timers.find((candidate) => candidate.id === id);
      if (timer) timer.cleared = true;
    },
    addEventListener(type, callback) {
      navigationListeners[type] = callback;
    },
    Event: FakeEvent
  };

  vm.createContext(context);
  runSource("src/settings.js", context);
  runSource("src/quick-replies-core.js", context);
  if (loadToolbar) runSource("src/quick-replies.js", context);

  function runTimers(maxDelay = Infinity) {
    let ran;
    do {
      ran = false;
      for (const timer of timers) {
        if (!timer.cleared && !timer.ran && timer.delay <= maxDelay) {
          timer.ran = true;
          timer.callback();
          ran = true;
        }
      }
    } while (ran);
  }

  return {
    composer,
    context,
    documentObject,
    documentRoot,
    location,
    mutationObservers,
    navigationListeners,
    runTimers,
    storageListeners,
    storageValues
  };
}

test("the content runtime mounts localized default buttons and inserts without submitting", () => {
  const runtime = createRuntime({}, "ja-JP");
  runtime.runTimers();
  const toolbar = runtime.documentObject.getElementById("kosaji-quick-replies");

  assert.ok(toolbar);
  assert.equal(toolbar.children.length, 7);
  assert.equal(toolbar.children.at(-2).getAttribute("role"), "status");
  assert.equal(toolbar.children[1].textContent, "確認します");
  assert.equal(runtime.composer.value, "draft");

  toolbar.children[1].listeners.click({ isTrusted: true });
  assert.equal(runtime.composer.value, "draftご報告ありがとうございます。内容を確認します。");
  assert.equal(runtime.composer.dispatchedEvents.length, 1);
  assert.equal(runtime.composer.dispatchedEvents[0].type, "input");
  assert.equal(runtime.composer.focusCalls, 1);
});

test("a quick reply exceeding the field limit leaves the draft intact and explains how to retry", () => {
  const runtime = createRuntime({}, "ja-JP");
  runtime.runTimers();
  const toolbar = runtime.documentObject.getElementById("kosaji-quick-replies");
  const insert = () => toolbar.children[1].listeners.click({ isTrusted: true });
  runtime.composer.maxLength = 5;
  insert();
  assert.equal(runtime.composer.value, "draft");
  assert.equal(runtime.composer.dispatchedEvents.length, 0);
  const feedback = toolbar.children.find(child => child.getAttribute("role") === "status");
  assert.match(feedback.textContent, /上限/);
  runtime.composer.listeners.input();
  assert.equal(feedback.textContent, "");
  insert();
  assert.match(feedback.textContent, /上限/);
  runtime.composer.maxLength = -1;
  insert();
  assert.equal(feedback.textContent, "");
  assert.equal(runtime.composer.dispatchedEvents.length, 1);
});

test("only user activation on the current conversation may insert a stored reply", () => {
  const runtime = createRuntime();
  runtime.runTimers();
  const button = runtime.documentObject.getElementById("kosaji-quick-replies").children[1];
  button.listeners.click({ isTrusted: false });
  runtime.location.pathname = "/owner/repo/issues/2";
  runtime.location.href = "https://github.com/owner/repo/issues/2";
  button.listeners.click({ isTrusted: true });
  assert.equal(runtime.composer.focusCalls, 0);
  assert.equal(runtime.composer.value, "draft");
  assert.equal(runtime.composer.dispatchedEvents.length, 0);
});

test("an outgoing form stays inactive until its action catches up with Turbo navigation", () => {
  const runtime = createRuntime();
  const find = () => runtime.documentObject.getElementById("kosaji-quick-replies");
  runtime.runTimers();
  assert.ok(find());
  runtime.location.pathname = "/owner/repo/issues/2";
  runtime.location.href = "https://github.com/owner/repo/issues/2";
  runtime.navigationListeners["turbo:load"]();
  runtime.runTimers();
  assert.equal(find(), null);
  const form = runtime.composer.form;
  form.action = "/owner/repo/issues/2/comments";
  form.querySelector = () => runtime.composer;
  runtime.mutationObservers[0].callback([{ target: form, attributeName: "action" }]);
  runtime.runTimers();
  assert.ok(find());
  runtime.composer.focus = () => { form.action = "/owner/repo/issues/3/comments"; };
  find().children[1].listeners.click({ isTrusted: true });
  assert.equal(runtime.composer.value, "draft");
});

test("focus handlers cannot redirect a quick reply to a stale or read-only draft", () => {
  const runtime = createRuntime();
  runtime.runTimers();
  const button = runtime.documentObject.getElementById("kosaji-quick-replies").children[1];
  runtime.composer.focus = () => { runtime.composer.readOnly = true; };
  button.listeners.click({ isTrusted: true });
  assert.equal(runtime.composer.value, "draft");
  assert.equal(runtime.composer.dispatchedEvents.length, 0);
});

test("Quick Replies leave IME text untouched through focus and toolbar replacement", () => {
  const runtime = createRuntime();
  runtime.runTimers();
  const find = () => runtime.documentObject.getElementById("kosaji-quick-replies");
  const composing = type => runtime.navigationListeners[type]({ type, target: runtime.composer });
  const click = () => find().children[1].listeners.click({ isTrusted: true });
  const focus = runtime.composer.focus;
  runtime.composer.focus = () => composing("compositionstart");
  click();
  assert.equal(runtime.composer.value, "draft");
  assert.equal(find().children[1].disabled, true);
  assert.ok(!find().children.at(-1).disabled);
  runtime.composer.focus = focus;
  const previous = find();
  previous.remove();
  runtime.mutationObservers[0].callback([{ target: runtime.documentRoot, addedNodes: [], removedNodes: [previous] }]);
  runtime.runTimers();
  assert.equal(find().children[1].disabled, true);
  click();
  assert.equal(runtime.composer.focusCalls, 0);
  composing("compositionend");
  assert.equal(find().children[1].disabled, false);
  click();
  assert.equal(runtime.composer.dispatchedEvents.length, 1);
});

test("the localized settings button opens settings on user activation and leaves the draft alone", () => {
  const runtime = createRuntime({}, "ja-JP");
  const messages = [];
  runtime.context.chrome.runtime.sendMessage = (message, callback) => {
    messages.push(message.type);
    callback({ ok: true });
  };
  runtime.runTimers();
  const button = runtime.documentObject.getElementById("kosaji-quick-replies").children.at(-1);
  assert.equal(button.textContent, "定型コメントの設定");
  assert.equal(button.type, "button");

  button.listeners.click({ isTrusted: false });
  assert.deepEqual(messages, []);
  button.listeners.click({ isTrusted: true });
  assert.deepEqual(messages, ["kosaji-open-quick-reply-settings"]);
  assert.equal(runtime.composer.value, "draft");
  assert.equal(runtime.composer.dispatchedEvents.length, 0);
});

test("settings requests recover from lost responses and late failures cannot replace draft warnings", () => {
  const runtime = createRuntime({}, "ja");
  const pending = [];
  runtime.context.chrome.runtime.sendMessage = (_, callback) => pending.push(callback);
  runtime.runTimers();
  const toolbar = runtime.documentObject.getElementById("kosaji-quick-replies");
  const settings = toolbar.children.at(-1);
  const feedback = toolbar.children.at(-2);
  const click = () => settings.listeners.click({ isTrusted: true });
  click();
  click();
  assert.equal(pending.length, 1);
  assert.equal(settings.disabled, true);
  runtime.mutationObservers.at(-1).callback([{ target: settings }]);
  runtime.runTimers();
  assert.equal(settings.disabled, false);
  assert.equal(feedback.textContent, "設定を開けませんでした。");
  click();
  pending[0]({ ok: false });
  assert.equal(settings.disabled, true);
  assert.equal(feedback.textContent, "");
  runtime.context.chrome.runtime.lastError = { message: "Unavailable" };
  pending[1]({ ok: true });
  runtime.context.chrome.runtime.lastError = null;
  assert.equal(feedback.textContent, "設定を開けませんでした。");
  click();
  runtime.composer.maxLength = 5;
  toolbar.children[1].listeners.click({ isTrusted: true });
  pending[2]({ ok: false });
  assert.match(feedback.textContent, /上限/);
  assert.equal(settings.disabled, false);
  runtime.context.chrome.runtime.sendMessage = () => { throw new Error("Extension context invalidated"); };
  click();
  assert.equal(feedback.textContent, "設定を開けませんでした。");
  assert.equal(runtime.composer.value, "draft");
});

test("the toolbar waits for a complete list and keeps its last valid version during partial sync", () => {
  const index = "kosajiGithubQuickReplyIndex";
  const runtime = createRuntime({ [index]: ["one"] });
  runtime.runTimers();
  const toolbar = () => runtime.documentObject.getElementById("kosaji-quick-replies");
  assert.equal(toolbar(), null);
  const change = (key, value) => {
    runtime.storageValues[key] = value;
    runtime.storageListeners[0]({ [key]: { newValue: value } }, "sync");
    runtime.runTimers();
  };
  change("kosajiGithubQuickReply:one", { label: "One", body: "First" });
  const original = toolbar();
  assert.equal(original.children[1].textContent, "One");
  change(index, ["two"]);
  assert.equal(toolbar(), original);
  change("kosajiGithubQuickReply:two", { label: "Two", body: "Second" });
  assert.equal(toolbar().children[1].textContent, "Two");
  change(index, []);
  assert.equal(toolbar(), null);
});

test("missing or malformed Sync results cannot replace an empty or customized toolbar with defaults", () => {
  const index = "kosajiGithubQuickReplyIndex";
  for (const values of [{ [index]: [] }, { [index]: ["one"], "kosajiGithubQuickReply:one": { label: "One", body: "First" } }]) {
    const runtime = createRuntime(values);
    runtime.runTimers();
    const toolbar = () => runtime.documentObject.getElementById("kosaji-quick-replies");
    const original = toolbar();
    for (const result of [undefined, null, false, 1, "bad", []]) {
      runtime.context.chrome.storage.sync.get = (_, done) => done(result);
      runtime.storageListeners[0]({ [index]: { newValue: values[index] } }, "sync");
      runtime.runTimers();
      assert.equal(toolbar() === original, true, String(result));
    }
  }
});

test("an empty Sync index immediately retires visible and focused reply buttons even if a refresh is lost", () => {
  for (const disabled of [[], { version: 2, replies: [] }]) {
    const runtime = createRuntime();
    runtime.runTimers();
    const index = runtime.context.KosajiGithubSettings.QUICK_REPLIES_INDEX_KEY;
    const toolbar = () => runtime.documentObject.getElementById("kosaji-quick-replies");
    const original = toolbar();
    const reads = [];
    runtime.context.chrome.storage.sync.get = (_, done) => reads.push(done);
    runtime.storageListeners[0]({ [index]: { newValue: ["one"] } }, "sync");
    assert.equal(toolbar() === original, true);
    const button = original.children[1];
    runtime.composer.focus = () => runtime.storageListeners[0]({ [index]: { newValue: disabled } }, "sync");
    button.listeners.click({ isTrusted: true });
    assert.equal(runtime.composer.value, "draft");
    assert.equal(toolbar() === null, true);
    reads[0]({});
    runtime.runTimers();
    button.listeners.click({ isTrusted: true });
    assert.equal(runtime.composer.value, "draft");
    assert.equal(toolbar() === null, true);
  }
});

test("Quick Replies retries a failed Sync read once and ignores late callbacks after recovery", () => {
  for (const reason of ["throw", "error", "missing", "invalid", "sleep"]) {
    const ui = createRuntime({}, "en", false);
    let calls = 0, now = 0, late;
    ui.context.Date = { now: () => now };
    ui.context.chrome.storage.sync.get = (_, done) => {
      if (++calls > 1) return done({ kosajiGithubQuickReplyIndex: ["one"], "kosajiGithubQuickReply:one": { label: "Recovered", body: "Text" } });
      late = done;
      if (reason === "throw") throw new Error("unavailable");
      if (reason === "error") {
        ui.context.chrome.runtime.lastError = { message: "unavailable" };
        done({});
        ui.context.chrome.runtime.lastError = null;
      }
      if (reason === "invalid") done(null);
      if (reason === "sleep") { now = 6000; done({}); }
    };
    runSource("src/quick-replies.js", ui.context);
    ui.runTimers(0);
    const toolbar = () => ui.documentObject.getElementById("kosaji-quick-replies");
    assert.equal(toolbar() === null, true, reason);
    ui.runTimers();
    assert.equal(calls, 2, reason);
    assert.equal(toolbar().children[1].textContent, "Recovered");
    late({});
    ui.runTimers();
    assert.equal(toolbar().children[1].textContent, "Recovered");
  }
});

test("a disabled toolbar cancels scheduled recovery and persistent failures stop after one retry", () => {
  for (const disable of ["pending", "backoff", null]) {
    const ui = createRuntime({}, "en", false);
    let calls = 0;
    ui.context.chrome.storage.sync.get = (_, done) => {
      calls++;
      if (disable === "backoff") done(null);
      else if (calls > 2) done({ kosajiGithubQuickReplyIndex: [] });
    };
    runSource("src/quick-replies.js", ui.context);
    ui.runTimers(0);
    if (disable) ui.storageListeners[0]({ kosajiGithubQuickReplyIndex: { newValue: [] } }, "sync");
    ui.runTimers();
    assert.equal(calls, disable ? 1 : 2);
    assert.equal(ui.documentObject.getElementById("kosaji-quick-replies"), null);
  }
});

test("a stale storage read cannot restore replies after disabling the toolbar", () => {
  const runtime = createRuntime({}, "en", false);
  const reads = [];
  runtime.context.chrome.storage.sync.get = (_keys, callback) => reads.push(callback);
  runSource("src/quick-replies.js", runtime.context);
  const index = runtime.context.KosajiGithubSettings.QUICK_REPLIES_INDEX_KEY;
  runtime.runTimers(0);
  assert.equal(runtime.documentObject.getElementById("kosaji-quick-replies"), null);
  runtime.storageListeners[0]({ [index]: { newValue: [] } }, "sync");
  assert.equal(reads.length, 1);
  runtime.storageListeners[0]({ "kosajiGithubQuickReply:old": { oldValue: null } }, "sync");
  reads[1]({ [index]: [] });
  reads[0]({});
  runtime.runTimers();
  assert.equal(runtime.documentObject.getElementById("kosaji-quick-replies"), null);
});

test("an explicitly empty quick reply index keeps the GitHub toolbar hidden", () => {
  const runtime = createRuntime({
    kosajiGithubQuickReplyIndex: []
  });
  runtime.runTimers();

  assert.equal(runtime.documentObject.getElementById("kosaji-quick-replies"), null);
});

test("storage changes replace the toolbar and preserve configured order", () => {
  const runtime = createRuntime({
    kosajiGithubQuickReplyIndex: ["one"],
    "kosajiGithubQuickReply:one": { label: "One", body: "First" }
  });
  runtime.runTimers();
  assert.equal(runtime.documentObject.getElementById("kosaji-quick-replies").children[1].textContent, "One");

  runtime.storageValues.kosajiGithubQuickReplyIndex = ["two", "one"];
  runtime.storageValues["kosajiGithubQuickReply:two"] = { label: "Two", body: "Second" };
  runtime.storageListeners[0]({
    kosajiGithubQuickReplyIndex: { newValue: ["two", "one"] }
  }, "sync");
  runtime.runTimers();

  const toolbar = runtime.documentObject.getElementById("kosaji-quick-replies");
  assert.equal(toolbar.children[1].textContent, "Two");
  assert.equal(toolbar.children[2].textContent, "One");
});

test("stale reply cleanup keeps the toolbar mounted while body edits refresh it", () => {
  const indexKey = "kosajiGithubQuickReplyIndex";
  const activeKey = "kosajiGithubQuickReply:one:current";
  const staleKey = "kosajiGithubQuickReply:one:previous";
  const runtime = createRuntime({
    [indexKey]: { version: 2, replies: [{ id: "one", token: "current" }] },
    [activeKey]: { label: "One", body: "Current" },
    [staleKey]: null
  });
  const getToolbar = () => runtime.documentObject.getElementById("kosaji-quick-replies");
  runtime.runTimers();
  const toolbar = getToolbar();

  delete runtime.storageValues[staleKey];
  runtime.storageListeners[0]({ [staleKey]: { oldValue: null } }, "sync");
  runtime.runTimers();
  assert.equal(getToolbar(), toolbar);

  const editedReply = { label: "One", body: "Edited" };
  runtime.storageValues[activeKey] = editedReply;
  runtime.storageListeners[0]({ [activeKey]: { newValue: editedReply } }, "sync");
  runtime.runTimers();
  assert.notEqual(getToolbar(), toolbar);
  toolbar.children[1].listeners.click({ isTrusted: true });
  assert.equal(runtime.composer.value, "draft");
  getToolbar().children[1].listeners.click({ isTrusted: true });
  assert.equal(runtime.composer.value, "draftEdited");
});

test("in-page navigation removes quick replies outside conversations", () => {
  const runtime = createRuntime();
  runtime.runTimers();
  assert.ok(runtime.documentObject.getElementById("kosaji-quick-replies"));

  runtime.location.href = "https://github.com/settings/profile";
  runtime.location.pathname = "/settings/profile";
  runtime.navigationListeners["turbo:load"]();
  runtime.runTimers();

  assert.equal(runtime.documentObject.getElementById("kosaji-quick-replies"), null);
});

test("attribute changes can add or remove the last composer marker without replacing the field", () => {
  const runtime = createRuntime();
  const { composer, documentObject, documentRoot, runTimers } = runtime;
  const observer = runtime.mutationObservers[0];
  for (const name of ["action", "id", "name", "data-testid", "class"]) assert.ok(observer.options.attributeFilter.includes(name), name);
  const find = () => documentObject.getElementById("kosaji-quick-replies");
  runTimers();
  const original = find();
  let eligible = false;
  composer.matches = selector => selector === "textarea" || (eligible && selector.includes("textarea"));
  documentObject.querySelectorAll = () => eligible ? [composer] : [];
  observer.callback([{ target: composer, attributeName: "id" }]);
  runTimers();
  assert.equal(find(), null);
  eligible = true;
  observer.callback([{ target: documentRoot, attributeName: "id" }]);
  runTimers();
  assert.ok(find());
  original.children[1].listeners.click({ isTrusted: true });
  assert.equal(composer.value, "draft");
  eligible = false;
  observer.callback([{ target: documentRoot, addedNodes: [] }, { target: documentRoot, attributeName: "action" }]);
  runTimers();
  assert.equal(find(), null);
});

test("Preview mode hides the toolbar and Write mode restores it", () => {
  const runtime = createRuntime();
  runtime.runTimers();
  assert.ok(runtime.documentObject.getElementById("kosaji-quick-replies"));

  runtime.composer.rendered = false;
  runtime.mutationObservers[0].callback([{
    target: runtime.documentRoot,
    addedNodes: [],
    removedNodes: []
  }]);
  runtime.runTimers();
  assert.equal(runtime.documentObject.getElementById("kosaji-quick-replies"), null);

  runtime.composer.rendered = true;
  runtime.mutationObservers[0].callback([{
    target: runtime.documentRoot,
    addedNodes: [],
    removedNodes: []
  }]);
  runtime.runTimers();
  assert.ok(runtime.documentObject.getElementById("kosaji-quick-replies"));
});

test("GitHub removing the injected toolbar causes an idempotent remount", () => {
  const runtime = createRuntime();
  runtime.runTimers();
  const firstToolbar = runtime.documentObject.getElementById("kosaji-quick-replies");
  assert.ok(firstToolbar);

  firstToolbar.remove();
  runtime.mutationObservers[0].callback([{
    target: runtime.documentRoot,
    addedNodes: [],
    removedNodes: [firstToolbar]
  }]);
  runtime.runTimers();

  const nextToolbar = runtime.documentObject.getElementById("kosaji-quick-replies");
  assert.ok(nextToolbar);
  assert.notEqual(nextToolbar, firstToolbar);
});

test("moved or partially replaced quick reply controls are inert until a complete toolbar returns", () => {
  for (const change of ["toolbar", "reply", "settings", "replacement", "during focus"]) {
    const runtime = createRuntime();
    const messages = [];
    runtime.context.chrome.runtime.sendMessage = message => messages.push(message.type);
    runtime.runTimers();
    const find = () => runtime.documentObject.getElementById("kosaji-quick-replies");
    const original = find(), reply = original.children[1], settings = original.children.at(-1);
    const other = new FakeElement("aside");
    runtime.documentRoot.appendChild(other);
    function displace() {
      const target = change === "toolbar" ? original : change === "settings" ? settings : reply;
      target.remove();
      other.appendChild(target);
      if (change === "replacement") original.insertBefore(new FakeElement("button"), original.children[1]);
    }
    if (change === "during focus") runtime.composer.focus = displace;
    else displace();
    reply.listeners.click({ isTrusted: true });
    settings.listeners.click({ isTrusted: true });
    assert.equal(runtime.composer.value, "draft", change);
    assert.deepEqual(messages, []);
    runtime.mutationObservers[0].callback([{ target: original, addedNodes: [], removedNodes: [reply] }]);
    runtime.runTimers();
    assert.equal(other.children.length, 0, change);
    assert.ok(find() && find() !== original, change);
    assert.equal(find().parentElement === runtime.documentRoot, true);
    runtime.composer.focus = () => {};
    settings.listeners.click({ isTrusted: true });
    assert.deepEqual(messages, []);
    find().children[1].listeners.click({ isTrusted: true });
    assert.notEqual(runtime.composer.value, "draft");
  }
});

test("a relabeled reply or settings button cannot trigger the original action before repair", () => {
  for (const damage of [
    button => { button.textContent = "Other"; },
    button => { button.type = "submit"; },
    button => { button.title = "Other"; },
    button => { button.disabled = true; },
    button => button.setAttribute("aria-label", "Other"),
    button => button.setAttribute("aria-labelledby", "other"),
    button => button.appendChild(new FakeElement("span")),
    (_, settings) => { settings.textContent = "Other"; },
    (_, settings) => settings.setAttribute("aria-label", "Other")
  ]) {
    const runtime = createRuntime();
    const messages = [];
    runtime.context.chrome.runtime.sendMessage = message => messages.push(message.type);
    runtime.runTimers();
    const find = () => runtime.documentObject.getElementById("kosaji-quick-replies");
    const original = find(), reply = original.children[1], settings = original.children.at(-1);
    const expected = reply.textContent;
    assert.equal(original.getAttribute("translate"), "no");
    damage(reply, settings);
    let prevented = 0;
    const event = { isTrusted: true, preventDefault() { prevented++; } };
    reply.listeners.click(event);
    settings.listeners.click(event);
    assert.equal(runtime.composer.value, "draft");
    assert.deepEqual(messages, []);
    assert.equal(prevented, 2);
    runtime.mutationObservers.at(-1).callback([{ target: reply }]);
    runtime.runTimers();
    assert.notEqual(find(), original);
    assert.equal(find().children[1].textContent, expected);
    assert.equal(find().children.at(-1).textContent, "Reply settings");
  }
});

test("a quick reply ID collision never removes an element belonging to the page", () => {
  const runtime = createRuntime();
  const existing = new FakeElement("div");
  existing.id = "kosaji-quick-replies";
  runtime.documentRoot.appendChild(existing);
  runtime.runTimers();
  assert.equal(existing.isConnected, true);
  assert.equal(runtime.documentRoot.children.filter(node => node.id === existing.id).length, 1);
  existing.remove();
  runtime.mutationObservers[0].callback([{ target: runtime.documentRoot, addedNodes: [], removedNodes: [existing] }]);
  runtime.runTimers();
  assert.ok(runtime.documentObject.getElementById(existing.id)?.children[1]);
});

test("a repeated mutation target is searched once per batch without skipping removed composers", () => {
  const runtime = createRuntime();
  runtime.runTimers();
  const target = new FakeElement("div");
  let queries = 0;
  target.querySelector = () => { queries += 1; return null; };
  const attached = new FakeElement("span");
  attached.parentNode = target;
  let childQueries = 0;
  attached.querySelector = () => { childQueries += 1; return null; };
  const record = { target, addedNodes: [attached], removedNodes: [] };
  const observer = runtime.mutationObservers[0];
  observer.callback([record, { target: new FakeElement("span"), addedNodes: [], removedNodes: [] }, record]);
  assert.equal(queries, 1);
  assert.equal(childQueries, 0);

  runtime.composer.rendered = false;
  attached.parentNode = null;
  observer.callback([record, { ...record, removedNodes: [runtime.composer] }]);
  runtime.runTimers();
  assert.equal(queries, 2);
  assert.ok(childQueries > 0);
  assert.equal(runtime.documentObject.getElementById("kosaji-quick-replies"), null);
});

test("mutation scans inspect only the first 200 records and added or removed nodes", () => {
  for (const collection of ["records", "addedNodes", "removedNodes"]) {
    for (const composerIndex of [199, 200]) {
      const runtime = createRuntime();
      runtime.runTimers();
      runtime.composer.rendered = false;
      const unrelated = new FakeElement("span");
      const record = () => ({ target: unrelated, addedNodes: [], removedNodes: [] });
      let mutations;
      if (collection === "records") {
        mutations = Array.from({ length: 201 }, record);
        mutations[composerIndex].target = runtime.composer;
      } else {
        const mutation = record();
        mutation[collection] = Array.from({ length: 201 }, (_, index) => (
          index === composerIndex ? runtime.composer : unrelated
        ));
        mutations = [mutation];
      }
      runtime.mutationObservers[0].callback(mutations);
      runtime.runTimers();
      const toolbar = runtime.documentObject.getElementById("kosaji-quick-replies");
      assert.equal(Boolean(toolbar), composerIndex === 200, `${collection} at index ${composerIndex}`);
    }
  }
});

test("toolbar mutations are ignored even when its added node follows the 200-node limit", () => {
  for (const insideToolbar of [false, true]) {
    const runtime = createRuntime();
    runtime.runTimers();
    const toolbar = runtime.documentObject.getElementById("kosaji-quick-replies");
    runtime.composer.rendered = false;
    const unrelated = new FakeElement("span");
    runtime.mutationObservers[0].callback([{
      target: insideToolbar ? toolbar.children[0] : unrelated,
      addedNodes: insideToolbar ? [runtime.composer] : [
        runtime.composer, ...Array(199).fill(unrelated), toolbar
      ],
      removedNodes: []
    }]);
    runtime.runTimers();
    assert.equal(runtime.documentObject.getElementById("kosaji-quick-replies"), toolbar);
  }
});

test("iterable mutation collections and custom array iterators retain composer detection", () => {
  const wrap = (values) => ({ *[Symbol.iterator]() { yield* values; } });
  for (const customArray of [false, true]) {
    const runtime = createRuntime();
    runtime.runTimers();
    runtime.composer.rendered = false;
    const unrelated = new FakeElement("span");
    const mutation = { target: unrelated, addedNodes: wrap([runtime.composer]), removedNodes: [] };
    const mutations = customArray ? [] : wrap([mutation]);
    if (customArray) mutations[Symbol.iterator] = function* () { yield mutation; };
    runtime.mutationObservers[0].callback(mutations);
    runtime.runTimers();
    assert.equal(runtime.documentObject.getElementById("kosaji-quick-replies"), null);
  }
});

test("composer replacement mounts new buttons that edit only the replacement draft", () => {
  const runtime = createRuntime({
    kosajiGithubQuickReplyIndex: ["one"],
    "kosajiGithubQuickReply:one": { label: "One", body: "First" }
  });
  runtime.runTimers();
  const firstToolbar = runtime.documentObject.getElementById("kosaji-quick-replies");
  runtime.composer.remove();
  const nextComposer = new FakeTextarea(runtime.documentObject);
  runtime.documentRoot.appendChild(nextComposer);
  runtime.documentObject.querySelectorAll = () => [nextComposer];
  runtime.mutationObservers[0].callback([{
    target: runtime.documentRoot,
    addedNodes: [nextComposer],
    removedNodes: [runtime.composer]
  }]);
  runtime.runTimers();
  const toolbar = runtime.documentObject.getElementById("kosaji-quick-replies");
  assert.ok(toolbar);
  assert.notEqual(toolbar, firstToolbar);
  firstToolbar.children[1].listeners.click({ isTrusted: true });
  assert.equal(nextComposer.value, "draft");
  toolbar.children[1].listeners.click({ isTrusted: true });
  assert.equal(nextComposer.value, "draftFirst");
  assert.equal(runtime.composer.value, "draft");
  assert.equal(nextComposer.dispatchedEvents.length, 1);
  assert.equal(runtime.composer.dispatchedEvents.length, 0);
});

function createCommentAiRuntime({ provider = "codex", getProvider } = {}) {
  const runtime = createRuntime({ kosajiGithubQuickReplyIndex: [] }, "en", false);
  const { context, composer, documentObject, storageListeners } = runtime;
  const messages = [];
  const requests = [];
  const copies = [];
  let missingTitle = false;
  let missingTimeline = false;
  let hiddenComments = 0;
  let historyText = "";
  let historyCount = 1;
  let historyReads = 0;
  let hiddenBody = false;
  context.chrome.runtime.sendMessage = message => messages.push(message.type);
  documentObject.createElement = name => Object.assign(new FakeElement(name), { value: "" });
  context.chrome.storage.local = { get: getProvider || (async () => ({ kosajiGithubCommentAiProvider: provider })) };
  context.chrome.runtime.connect = () => {
    const active = {};
    requests.push(active);
    return {
      onDisconnect: { addListener(callback) { active.lost = callback; } },
      onMessage: { addListener(callback) { active.respond = callback; } },
      postMessage(value) { active.value = value; },
      disconnect() { active.cancelled = true; }
    };
  };
  context.navigator = { clipboard: { writeText: async value => { copies.push(value); } } };
  const displayed = { closest: () => null, contains: () => false, getClientRects: () => [{}] };
  const body = { ...displayed, innerText: "Issue background", getClientRects: () => hiddenBody ? [] : [{}] };
  const item = {
    ...displayed,
    querySelector(selector) {
      if (selector.startsWith('[data-testid="comment-header')) return { ...displayed, innerText: "Robin" };
      return {
        ...displayed,
        get innerText() { historyReads++; return historyText || "Can this export JSON?"; },
        checkVisibility: () => true
      };
    }
  };
  const hiddenComment = { ...displayed, querySelector: () => ({
    ...displayed,
    checkVisibility: () => false,
    get innerText() { assert.fail("Hidden comment text was read"); }
  }) };
  const list = { ...displayed, querySelectorAll: () => [...Array(hiddenComments).fill(hiddenComment), ...Array(historyCount).fill(item)] };
  const select = documentObject.querySelectorAll;
  documentObject.querySelectorAll = selector => {
    if (selector.startsWith('[data-testid="issue-title')) return missingTitle ? [] : [{ ...displayed, innerText: "Export" }];
    if (selector.startsWith('[data-testid="issue-body-viewer')) return [{ ...displayed, querySelector: () => body }];
    if (selector.startsWith('[data-testid="issue-timeline-container')) return missingTimeline ? [] : [list];
    return select(selector);
  };
  Object.assign(context, { TextEncoder, getComputedStyle: () => ({ visibility: "visible" }) });
  runSource("src/comment-ai/shared.js", context);
  runSource("src/comment-ai/client.js", context);
  runSource("src/comment-ai/content.js", context);
  runSource("src/quick-replies.js", context);
  runtime.runTimers(0);
  // Exercise mounting even with no configured Quick Replies.
  const mount = context.KosajiGithubCommentAi.mount;
  const root = () => documentObject.getElementById("kosaji-comment-ai");
  const find = (element, label) => element.textContent === label ? element :
    element.children.map(child => find(child, label)).find(Boolean);
  const click = (label, isTrusted = true) => {
    const element = find(root(), label);
    assert.ok(element, `Expected action: ${label}`);
    return element.listeners.click({ isTrusted });
  };
  return {
    ...runtime, root, click, requests, copies, mount, messages, find,
    setHistory({ missing = false, noTimeline = false, hidden = 0, text = "", count = 1, bodyHidden = false } = {}) {
      missingTitle = missing;
      missingTimeline = noTimeline;
      hiddenComments = hidden;
      historyText = text;
      historyCount = count;
      historyReads = 0;
      hiddenBody = bodyHidden;
    },
    historyReads: () => historyReads,
    status: () => root().children.find(child => child.getAttribute("role") === "status").textContent,
    compose(value, type = "input") {
      composer.value = value;
      composer.listeners[type]({ type });
    },
    selectProvider(value) {
      storageListeners.forEach(listener => listener({ kosajiGithubCommentAiProvider: { newValue: value } }, "local"));
    },
    flush: () => new Promise(setImmediate)
  };
}

test("Comment AI offers a local settings retry after a failed, invalid or stalled read without changing the draft", async () => {
  for (const failure of ["rejected", "invalid", "missing reply", "invalid provider"]) {
    let reads = 0, complete;
    const ui = createCommentAiRuntime({ getProvider() {
      reads++;
      if (reads > 1) return new Promise(resolve => { complete = resolve; });
      if (failure === "missing reply") return new Promise(() => {});
      if (failure === "rejected") throw new Error("private");
      if (failure === "invalid provider") return { kosajiGithubCommentAiProvider: ["codex"] };
      return null;
    } });
    if (failure === "missing reply") ui.runTimers();
    await ui.flush();
    assert.match(ui.status(), /Could not read Comment AI settings/, failure);
    const retry = ui.find(ui.root(), "Retry loading settings");
    const polish = ui.find(ui.root(), "Polish comment");
    assert.equal(retry.hidden, false);
    assert.equal(polish.hidden, true);
    ui.click("Polish comment");
    ui.click("Retry loading settings", false);
    assert.equal(reads, 1);
    ui.click("Retry loading settings");
    ui.click("Retry loading settings");
    assert.equal(reads, 2);
    assert.equal(retry.disabled, true);
    ui.compose("editing during retry");
    complete({ kosajiGithubCommentAiProvider: "claude" });
    await ui.flush();
    assert.equal(ui.status(), "");
    assert.equal(retry.hidden, true);
    assert.equal(polish.hidden, false);
    assert.equal(ui.composer.value, "editing during retry");
    assert.equal(ui.requests.length, 0);
    ui.click("Polish comment");
    assert.equal(ui.requests[0].value.provider, "claude");
  }
});

test("keyboard retries keep focus at Comment AI unless the user moves to the editor", async () => {
  for (const outcome of ["failed", "disconnected", "polish", "draft", "editing", "hidden"]) {
    let complete, reads = 0;
    const ui = createCommentAiRuntime({ getProvider() {
      if (++reads === 1) return null;
      return new Promise(resolve => { complete = resolve; });
    } });
    await ui.flush();
    const doc = ui.documentObject;
    if (outcome === "draft") ui.compose("");
    const retry = ui.find(ui.root(), "Retry loading settings");
    const status = ui.root().children.find(child => child.getAttribute("role") === "status");
    const action = label => ui.find(ui.root(), label);
    for (const node of [retry, status, action("Polish comment"), action("Draft reply"), action("Comment AI settings")]) {
      node.focus = () => { doc.activeElement = node; };
    }
    retry.focus();
    ui.click("Retry loading settings");
    assert.equal(doc.activeElement === status, true);
    assert.match(ui.status(), /Loading Comment AI settings/);
    if (outcome === "editing") doc.activeElement = ui.composer;
    if (outcome === "hidden") doc.hasFocus = () => false;
    complete(outcome === "failed" ? null : outcome === "disconnected" ? {} : { kosajiGithubCommentAiProvider: "codex" });
    await ui.flush();
    const expected = { failed: retry, disconnected: action("Comment AI settings"), polish: action("Polish comment"),
      draft: action("Draft reply"), editing: ui.composer, hidden: status };
    assert.equal(doc.activeElement === expected[outcome], true, outcome);
    if (outcome === "disconnected") assert.match(ui.status(), /disconnected/);
    assert.equal(ui.requests.length, 0);
  }
});

test("a newer provider change or disconnection wins over a late settings read", async () => {
  for (const next of ["copilot", undefined]) {
    let complete;
    const ui = createCommentAiRuntime({ getProvider: () => new Promise(resolve => { complete = resolve; }) });
    ui.selectProvider(next);
    complete({ kosajiGithubCommentAiProvider: "codex" });
    await ui.flush();
    assert.equal(ui.find(ui.root(), "Retry loading settings").hidden, true);
    ui.click("Polish comment");
    assert.equal(ui.requests[0]?.value.provider, next);
  }
});

test("a delayed Comment AI retry cannot erase newer provider settings, requests or feedback", async () => {
  for (const reason of ["removed", "connected", "silent"]) {
    let reads = 0, complete;
    const ui = createCommentAiRuntime({ getProvider() {
      if (++reads === 1) return Promise.reject(new Error("unavailable"));
      return new Promise(resolve => { complete = resolve; });
    } });
    await ui.flush();
    ui.context.chrome.runtime.sendMessage = (_, done) => done({ ok: false });
    ui.click("Comment AI settings");
    ui.click("Retry loading settings");
    if (reason === "silent") ui.runTimers();
    else ui.selectProvider(reason === "removed" ? undefined : "copilot");
    await ui.flush();
    ui.click("Polish comment");
    complete({ kosajiGithubCommentAiProvider: "codex" });
    await ui.flush();
    assert.equal(ui.find(ui.root(), "Retry loading settings").hidden, reason !== "silent");
    assert.equal(ui.find(ui.root(), "Retry loading settings").disabled, false);
    assert.ok(ui.find(ui.root(), "Could not open settings."));
    if (reason === "connected") {
      assert.equal(ui.requests[0].value.provider, "copilot");
      assert.equal(ui.requests[0].cancelled, undefined);
    } else {
      assert.equal(ui.requests.length, 0);
      assert.equal(ui.find(ui.root(), "Polish comment").hidden, true);
    }
  }
});

test("Comment AI settings failures stay separate from the generation status and support retry", async () => {
  const runtime = createCommentAiRuntime();
  await runtime.flush();
  const pending = [];
  runtime.context.chrome.runtime.sendMessage = (_, done) => pending.push(done);
  runtime.click("Comment AI settings");
  runtime.click("Comment AI settings");
  assert.equal(pending.length, 1);
  runtime.compose("");
  runtime.setHistory({ missing: true });
  runtime.click("Draft reply");
  pending[0]({ ok: false });
  assert.match(runtime.status(), /could not be read/);
  assert.ok(runtime.find(runtime.root(), "Could not open settings."));
  runtime.click("Comment AI settings");
  pending[1]({ ok: true });
  assert.equal(runtime.find(runtime.root(), "Could not open settings."), undefined);
  assert.match(runtime.status(), /could not be read/);
});

test("Comment AI drafts from visible Issue content and retains request size limits", async () => {
  const runtime = createCommentAiRuntime();
  await runtime.flush();
  runtime.compose("");
  const guidance = runtime.documentObject.getElementById("kosaji-comment-ai-guidance");
  let prevented = 0;
  let stopped = 0;
  for (const [key, isComposing] of [["Enter", false], ["Enter", true], ["a", false]]) {
    guidance.listeners.keydown({ key, isComposing, preventDefault() { prevented++; }, stopPropagation() { stopped++; } });
  }
  assert.equal(prevented, 1);
  assert.equal(stopped, 3);
  runtime.click("Comment AI settings", false);
  assert.deepEqual(runtime.messages, []);
  runtime.click("Comment AI settings");
  assert.deepEqual(runtime.messages, ["kosaji-open-comment-ai-settings"]);
  runtime.setHistory({ missing: true });
  runtime.click("Draft reply");
  assert.match(runtime.status(), /could not be read/);
  runtime.setHistory({ count: 100, text: "x".repeat(20000) });
  runtime.click("Draft reply");
  assert.match(runtime.status(), /Write a short reply.*Polish comment/);
  // The renderer stops walking the DOM after the admission limit.
  assert.equal(runtime.historyReads(), 10);
  runtime.setHistory({ count: 101 });
  runtime.click("Draft reply");
  assert.match(runtime.status(), /Write a short reply.*Polish comment/);
  runtime.compose("x".repeat(20001));
  runtime.click("Polish comment");
  assert.match(runtime.status(), /Shorten it in the editor/);
  assert.equal(runtime.requests.length, 0);
  runtime.compose("");
  runtime.setHistory({ hidden: 101 });
  runtime.click("Draft reply");
  const draft = runtime.requests[0];
  assert.equal(draft.value.issue.title, "Export");
  assert.equal(draft.value.issue.body, "Issue background");
  assert.equal(draft.value.issue.comments[0].body, "Can this export JSON?");
  draft.respond({ ok: true, body: "I can confirm ［要確認：形式］." });
  await runtime.flush();
  assert.equal(runtime.composer.value, "I can confirm ［要確認：形式］.");
  assert.equal(runtime.composer.dispatchedEvents[0].type, "input");
  assert.match(runtime.status(), /Draft inserted/);

  runtime.compose("");
  runtime.setHistory({ bodyHidden: true, noTimeline: true });
  runtime.click("Draft reply");
  const titleOnly = runtime.requests[1].value.issue;
  assert.equal(titleOnly.title, "Export");
  assert.equal(titleOnly.body, "");
  assert.equal(titleOnly.comments.length, 0);
  runtime.click("Cancel");
});

test("Comment AI refuses mixed Issue contexts during overlapping page transitions", async () => {
  const runtime = createCommentAiRuntime();
  await runtime.flush();
  runtime.compose("");
  const select = runtime.documentObject.querySelectorAll;
  for (const part of ["issue-title", "issue-body-viewer", "issue-timeline-container"]) {
    runtime.documentObject.querySelectorAll = selector => {
      const fields = select(selector);
      return selector.includes(part) ? [...fields, { ...fields[0] }] : fields;
    };
    runtime.click("Draft reply");
    assert.equal(runtime.requests.length, 0, part);
    assert.match(runtime.status(), /could not be read/);
    assert.equal(runtime.historyReads(), 0);
  }
});

test("Comment AI leaves a draft for copying if visible Issue content changes before insertion", async () => {
  for (const change of ["new comment", "hidden body", "missing title", "focus"]) {
    const runtime = createCommentAiRuntime();
    const { click, composer, requests, root, find, setHistory, flush } = runtime;
    await flush();
    runtime.compose("");
    click("Draft reply");
    if (change === "new comment") setHistory({ count: 2 });
    if (change === "hidden body") setHistory({ bodyHidden: true });
    if (change === "missing title") setHistory({ missing: true });
    if (change === "focus") composer.focus = () => setHistory({ text: "Edited comment" });
    requests[0].respond({ ok: true, body: "Earlier reply" });
    await flush();
    assert.equal(composer.value, "", change);
    assert.equal(composer.dispatchedEvents.length, 0);
    if (change !== "focus") assert.equal(composer.focusCalls, 0);
    assert.match(runtime.status(), /Issue changed/);
    assert.ok(find(root(), "Apply").hidden);
    click("Apply");
    click("Copy");
    await flush();
    assert.deepEqual(runtime.copies, ["Earlier reply"]);
    assert.equal(requests.length, 1);
    assert.equal(composer.value, "");
  }
});

test("Comment AI previews a reply without taking focus from another field or tab", async () => {
  for (const elsewhere of ["field", "tab"]) {
    const runtime = createCommentAiRuntime();
    const { composer, documentObject, click, requests, root, find, flush } = runtime;
    await flush();
    runtime.compose("");
    click("Draft reply");
    if (elsewhere === "field") documentObject.activeElement = new FakeElement("input");
    documentObject.hasFocus = () => elsewhere !== "tab";
    requests[0].respond({ ok: true, body: "Draft reply text" });
    await flush();
    assert.equal(composer.focusCalls, 0);
    assert.equal(composer.value, "");
    assert.equal(find(root(), "Apply").hidden, false);
    documentObject.hasFocus = () => true;
    documentObject.activeElement = composer;
    click("Apply");
    assert.equal(composer.value, "Draft reply text");
  }
});

test("Comment AI checks cancellation again when the editor receives focus", async () => {
  for (const action of ["cancel", "disconnect", "switch"]) {
    const runtime = createCommentAiRuntime();
    await runtime.flush();
    runtime.compose("");
    runtime.click("Draft reply");
    runtime.composer.focus = () => {
      if (action === "cancel") runtime.click("Cancel");
      else runtime.selectProvider(action === "disconnect" ? "" : "claude");
    };
    runtime.requests[0].respond({ ok: true, body: "Cancelled reply" });
    await runtime.flush();
    assert.equal(runtime.composer.value, "", action);
    assert.equal(runtime.find(runtime.root(), "Cancelled reply"), undefined);
    if (action === "cancel") assert.match(runtime.status(), /cancelled/);
    else assert.equal(runtime.status(), "");
  }
});

test("title availability follows attribute-only changes to an existing Issue input", async () => {
  const runtime = createCommentAiRuntime();
  await runtime.flush();
  const { composer, documentObject, location, root, find, runTimers } = runtime;
  location.pathname = "/owner/repo/issues/new";
  location.href = "https://github.com" + location.pathname;
  const title = Object.assign(new FakeElement("input"), { type: "text", value: "", form: composer.form });
  title.matches = selector => selector === "textarea,input";
  composer.form.querySelectorAll = () => title.placeholder ? [title] : [];
  runtime.navigationListeners.popstate();
  runTimers();
  const observer = runtime.mutationObservers[0];
  for (const name of ["type", "aria-label", "placeholder"]) assert.ok(observer.options.attributeFilter.includes(name), name);
  const guidance = () => documentObject.getElementById("kosaji-comment-ai-guidance");
  guidance().value = "Preserve";
  for (const [attributeName, value, expected] of [
    ["placeholder", "Title", true], ["type", "hidden", false], ["type", "text", true], ["placeholder", "", false]
  ]) {
    title[attributeName] = value;
    observer.callback([{ target: title, attributeName }]);
    runTimers();
    assert.equal(Boolean(find(root(), "Suggest title")), expected);
    assert.equal(guidance().value, "Preserve");
  }
});

test("title suggestions protect both fields during editing, composition and form replacement", async () => {
  const runtime = createCommentAiRuntime();
  await runtime.flush();
  const { root, find, click, composer, requests, flush, documentObject, location } = runtime;
  assert.equal(find(root(), "Suggest title"), undefined);
  const title = Object.assign(new FakeTextarea(documentObject), {
    tagName: "INPUT", type: "text", id: "issue-title", value: "", maxLength: 100, form: composer.form
  });
  documentObject.defaultView.HTMLInputElement = FakeTextarea;
  let fields = [title];
  composer.form.querySelectorAll = () => fields;
  location.pathname = "/owner/repo/issues/new";
  location.href = "https://github.com" + location.pathname;
  const scan = () => runtime.context.KosajiGithubCommentAi.scan(null);
  scan();
  const edit = (value, type = "input") => {
    title.value = value;
    title.listeners[type]({ type, currentTarget: title });
  };
  const suggest = () => click("Suggest title");
  runtime.compose("  ");
  assert.ok(find(root(), "Suggest title").disabled);
  suggest();
  runtime.compose("x".repeat(20001));
  suggest();
  assert.match(runtime.status(), /Issue body is too long to suggest a title/);
  assert.equal(requests.length, 0);
  runtime.compose("Exporting a PDF crashes");
  edit("", "compositionstart");
  suggest();
  assert.equal(requests.length, 0);
  edit("", "compositionend");
  suggest();
  assert.equal(requests[0].value.type, "title");
  assert.equal(requests[0].value.body, "Exporting a PDF crashes");
  assert.equal(requests[0].value.title, undefined);
  assert.equal(find(root(), "Polish issue body").disabled, true);
  requests[0].respond({ ok: true, body: "Fix PDF export crash" });
  await flush();
  assert.equal(title.value, "Fix PDF export crash");
  assert.equal(title.dispatchedEvents.length, 1);
  assert.equal(composer.value, "Exporting a PDF crashes");

  suggest();
  requests[1].respond({ ok: true, body: "New title" });
  await flush();
  assert.ok(find(root(), "Suggested title"));
  edit("My own title");
  assert.ok(find(root(), "Apply").disabled);
  click("Apply");
  assert.equal(title.value, "My own title");
  click("Close");

  edit("");
  suggest();
  runtime.compose("New body");
  requests[2].respond({ ok: true, body: "Stale title" });
  await flush();
  assert.equal(title.value, "");
  assert.ok(find(root(), "Apply").hidden);
  click("Copy");
  await flush();
  assert.deepEqual(runtime.copies, ["Stale title"]);
  suggest();
  edit("Typing");
  edit("");
  requests[3].respond({ ok: true, body: "Stale title" });
  await flush();
  assert.equal(title.value, "");

  suggest();
  requests[4].respond({ ok: true, body: "x".repeat(101) });
  await flush();
  assert.match(runtime.status(), /too long/);
  suggest();
  requests[5].respond({ ok: false, error: "helper_update_required" });
  await flush();
  assert.match(runtime.status(), /suggest a title/);
  assert.ok(find(root(), "Previous title suggestion"));
  assert.ok(find(root(), "Apply").hidden);
  suggest();
  fields = [title, title];
  scan();
  assert.equal(requests[6].cancelled, true);
  assert.equal(find(root(), "Suggest title"), undefined);
  fields = [title];
  title.readOnly = true;
  scan();
  assert.equal(find(root(), "Suggest title"), undefined);
});

test("changing the Issue title field preserves body polishing and the focused guidance", async () => {
  const runtime = createCommentAiRuntime();
  const { composer, documentObject, location, click, root, requests, flush, find } = runtime;
  await flush();
  const title = Object.assign(new FakeTextarea(documentObject), { tagName: "INPUT", type: "text", value: "Original", form: composer.form });
  let fields = [title];
  composer.form.querySelectorAll = () => fields;
  location.pathname = "/owner/repo/issues/new";
  location.href = "https://github.com" + location.pathname;
  const scan = () => runtime.context.KosajiGithubCommentAi.scan(null);
  scan();
  const originalAction = find(root(), "Suggest title");
  const guide = documentObject.getElementById("kosaji-comment-ai-guidance");
  guide.value = "Keep examples";
  click("Polish issue body");
  fields = [];
  scan();
  assert.ok(!requests[0].cancelled);
  assert.equal(find(root(), "Suggest title"), undefined);
  requests[0].respond({ ok: true, body: "Reviewed body" });
  await flush();
  const apply = find(root(), "Apply");
  assert.ok(apply);
  documentObject.activeElement = guide;
  fields = [title];
  scan();
  assert.equal(documentObject.getElementById("kosaji-comment-ai-guidance"), guide);
  assert.equal(find(root(), "Apply"), apply);
  assert.equal(guide.value, "Keep examples");
  originalAction.listeners.click({ isTrusted: true });
  assert.equal(requests.length, 1);
  click("Suggest title");
  fields = [];
  scan();
  assert.equal(requests[1].cancelled, true);
  assert.ok(find(root(), "Reviewed body"));
  requests[1].respond({ ok: true, body: "Discarded" });
  await flush();
  documentObject.activeElement = null;
  composer.focus = () => { documentObject.activeElement = composer; };
  click("Apply");
  assert.equal(composer.value, "Reviewed body");
  assert.equal(title.value, "Original");
});

test("a title preview cannot be restored for a different title field after a failed polish", async () => {
  const runtime = createCommentAiRuntime();
  const { composer, documentObject, location, click, root, requests, flush, find } = runtime;
  await flush();
  let title;
  location.pathname = "/owner/repo/issues/new";
  location.href = "https://github.com" + location.pathname;
  composer.form.querySelectorAll = () => [title];
  const replace = () => {
    title = Object.assign(new FakeTextarea(documentObject), { tagName: "INPUT", type: "text", value: "Existing", form: composer.form });
    runtime.context.KosajiGithubCommentAi.scan(null);
  };
  replace();
  for (const retry of [false, true]) {
    click("Suggest title");
    requests.at(-1).respond({ ok: true, body: "Previous suggestion" });
    await flush();
    assert.ok(find(root(), "Previous suggestion"));
    if (retry) click("Polish issue body");
    replace();
    if (retry) {
      assert.ok(!requests.at(-1).cancelled);
      requests.at(-1).respond({ ok: false, error: "timeout" });
      await flush();
    }
    assert.equal(find(root(), "Previous suggestion"), undefined);
    assert.equal(find(root(), "Apply"), undefined);
    assert.equal(title.value, "Existing");
  }
});

test("Issue creation follows the focused field and invalidates a result when the template changes", async () => {
  const runtime = createCommentAiRuntime();
  await runtime.flush();
  const { composer: first, documentObject, documentRoot, location, navigationListeners } = runtime;
  const second = new FakeTextarea(documentObject);
  second.hidden = true;
  documentRoot.appendChild(second);
  documentObject.querySelectorAll = () => [first, second];
  location.pathname = "/owner/repo/issues/new";
  location.href = `https://github.com${location.pathname}?template=bug.yml`;
  navigationListeners.popstate();
  runtime.runTimers();
  assert.equal(runtime.find(runtime.root(), "Draft reply"), undefined);
  assert.equal(runtime.root().parentElement.children.indexOf(runtime.root()) + 1, documentRoot.children.indexOf(first));
  first.value = "First body";
  runtime.click("Polish issue body");
  assert.equal(runtime.requests[0].value.body, "First body");

  second.hidden = false;
  documentObject.activeElement = second;
  navigationListeners.focusin({ target: second });
  runtime.runTimers();
  assert.equal(runtime.requests[0].cancelled, true);
  second.value = "Second body";
  runtime.click("Polish issue body");
  assert.equal(runtime.requests[1].value.body, "Second body");

  // An in-page template switch can reuse a textarea until GitHub remounts it.
  location.href = `https://github.com${location.pathname}?template=another.yml`;
  runtime.requests[1].respond({ ok: true, body: "Stale result" });
  await runtime.flush();
  assert.equal(second.value, "Second body");
  assert.equal(runtime.find(runtime.root(), "Apply"), undefined);
  navigationListeners.popstate();
  runtime.runTimers();
  assert.equal(runtime.find(runtime.root(), "Polish issue body").disabled, false);

  location.pathname = "/owner/repo/issues";
  location.href = `https://github.com${location.pathname}`;
  const observer = runtime.mutationObservers[0];
  observer.callback([{ target: documentRoot, addedNodes: [second] }]);
  runtime.runTimers();
  assert.ok(runtime.find(runtime.root(), "Polish issue body"));
  second.hidden = true;
  first.hidden = true;
  observer.callback([{ target: second }]);
  runtime.runTimers();
  assert.equal(runtime.root(), null);
});

test("Comment AI keeps oversized drafts and polish proposals available to copy without applying", async () => {
  const runtime = createCommentAiRuntime();
  await runtime.flush();
  const { composer, click, requests, flush, root, find } = runtime;
  composer.maxLength = 4;
  runtime.compose("");
  click("Draft reply");
  requests[0].respond({ ok: true, body: "Long reply" });
  await flush();
  assert.equal(composer.value, "");
  assert.match(runtime.status(), /too long/);
  assert.ok(find(root(), "Apply").hidden);
  click("Copy");
  await flush();
  assert.deepEqual(runtime.copies, ["Long reply"]);
  click("Close");

  runtime.compose("old");
  click("Polish comment");
  requests[1].respond({ ok: true, body: "abcd" });
  await flush();
  assert.equal(find(root(), "Apply").hidden, false);
  composer.focus = () => { composer.maxLength = 3; };
  click("Apply");
  assert.equal(composer.value, "old");
  assert.match(runtime.status(), /too long/);
  assert.equal(composer.dispatchedEvents.length, 0);
  assert.ok(find(root(), "Apply").hidden);
});

test("the same preview follows changing field limits without resubmitting or reviving stale edits", async () => {
  const runtime = createCommentAiRuntime();
  await runtime.flush();
  const { composer, click, requests, root, find, runTimers, mutationObservers } = runtime;
  const observer = mutationObservers[0];
  const limit = max => {
    composer.maxLength = max;
    observer.callback([{ target: composer, attributeName: "maxlength" }]);
    runTimers(0);
  };
  click("Polish comment");
  requests[0].respond({ ok: true, body: "Example" });
  await runtime.flush();
  const apply = find(root(), "Apply");
  assert.equal(apply.hidden, false);
  limit(6);
  assert.equal(apply.hidden, true);
  assert.match(runtime.status(), /too long/);
  limit(7);
  assert.equal(apply.hidden, false);
  assert.equal(find(root(), "Apply"), apply);
  runtime.compose("Edited");
  limit(-1);
  assert.equal(apply.hidden, true);
  assert.equal(composer.value, "Edited");
  assert.equal(requests.length, 1);
  assert.ok(observer.options.attributeFilter.includes("maxlength"));
});

test("Comment AI waits for guidance composition and recovers committed guidance after a redraw", async () => {
  const runtime = createCommentAiRuntime();
  const { root, find, click, requests, documentObject, runTimers, mutationObservers } = runtime;
  await runtime.flush();
  const guide = () => documentObject.getElementById("kosaji-comment-ai-guidance");
  guide().value = "敬語";
  guide().listeners.compositionstart({ type: "compositionstart" });
  guide().value = "敬語でおねが";
  assert.equal(find(root(), "Polish comment").disabled, true);
  click("Polish comment");
  assert.equal(requests.length, 0);
  root().children[0].remove();
  mutationObservers[0].callback([{ target: root() }]);
  runTimers();
  assert.equal(guide().value, "敬語");
  guide().listeners.compositionstart({ type: "compositionstart" });
  guide().value = "敬語でお願いします";
  guide().listeners.compositionend({ type: "compositionend" });
  assert.equal(find(root(), "Polish comment").disabled, false);
  click("Polish comment");
  assert.equal(requests[0].value.instructions, "敬語でお願いします");
});

test("Issue fields that start composition before the toolbar mounts stay protected", async () => {
  const runtime = createCommentAiRuntime();
  const { documentObject, composer, location, navigationListeners, root, find, click, requests } = runtime;
  await runtime.flush();
  const title = Object.assign(new FakeTextarea(documentObject), { tagName: "INPUT", type: "text", id: "issue-title", form: composer.form });
  composer.form.querySelectorAll = () => [title];
  location.pathname = "/owner/repo/issues/new";
  location.href = "https://github.com" + location.pathname;
  navigationListeners.popstate();
  for (const target of [composer, title]) navigationListeners.compositionstart({ type: "compositionstart", target });
  runtime.runTimers();
  assert.equal(find(root(), "Polish issue body").disabled, true);
  runtime.compose("確定", "compositionend");
  assert.equal(find(root(), "Polish issue body").disabled, false);
  assert.equal(find(root(), "Suggest title").disabled, true);
  click("Suggest title");
  assert.equal(requests.length, 0);
  title.listeners.compositionend({ type: "compositionend", currentTarget: title });
  click("Suggest title");
  assert.equal(requests[0].value.body, "確定");
});

test("a form-free Issue body never pairs with a title in a neighboring form, even during focus", async () => {
  const runtime = createCommentAiRuntime();
  await runtime.flush();
  const { documentObject, composer, location, root, find, requests, click } = runtime;
  const title = Object.assign(new FakeTextarea(documentObject), { tagName: "INPUT", type: "text", value: "" });
  const pane = { querySelectorAll: () => [title] };
  composer.form = null;
  composer.closest = selector => selector.includes("issue-create-pane-container") ? pane : null;
  location.pathname = "/owner/repo/issues/new";
  location.href = "https://github.com" + location.pathname;
  const scan = () => runtime.context.KosajiGithubCommentAi.scan(null);
  scan();
  assert.equal(find(root(), "Suggest title"), undefined);
  title.form = null;
  scan();
  title.focus = () => { title.form = {}; };
  click("Suggest title");
  requests[0].respond({ ok: true, body: "Proposed" });
  await runtime.flush();
  assert.equal(title.value, "");
  assert.equal(title.dispatchedEvents.length, 0);
  scan();
  assert.equal(find(root(), "Suggest title"), undefined);
  assert.ok(find(root(), "Polish issue body"));
});

test("Comment AI repairs controls on the same editor without losing guidance or composition state", async () => {
  const runtime = createCommentAiRuntime();
  const { documentObject, documentRoot, root, click, find, requests } = runtime;
  await runtime.flush();
  const guidance = () => documentObject.getElementById("kosaji-comment-ai-guidance");
  const mutate = target => {
    runtime.mutationObservers[0].callback([{ target }]);
    runtime.runTimers();
  };
  guidance().value = "Keep the example";
  const controls = root().children[0];
  const polish = find(root(), "Polish comment");
  polish.remove();
  documentRoot.appendChild(polish);
  polish.listeners.click({ isTrusted: true });
  assert.equal(requests.length, 0);
  runtime.compose("入力", "compositionstart");
  mutate(controls);
  assert.equal(guidance().value, "Keep the example");
  assert.equal(polish.isConnected, false);
  assert.equal(find(root(), "Polish comment").disabled, true);
  runtime.compose("確定", "compositionend");
  click("Polish comment");
  assert.equal(requests[0].value.instructions, "Keep the example");
  const previous = root();
  previous.remove();
  mutate(previous);
  assert.equal(requests[0].cancelled, true);
  assert.equal(guidance().value, "Keep the example");
  assert.equal(find(root(), "Polish comment").disabled, false);
  runtime.location.pathname = "/owner/repo/issues/456";
  runtime.location.href = "https://github.com/owner/repo/issues/456";
  mutate(root());
  assert.equal(root(), null);
  runtime.composer.form.action = "/owner/repo/issues/456/comments";
  mutate(runtime.composer);
  assert.equal(guidance().value, "");
});

test("Comment AI ignores superseded previews and checks the displayed proposal again after focus", async () => {
  const runtime = createCommentAiRuntime();
  const { composer, click, requests, flush, root, find } = runtime;
  await flush();
  runtime.compose("Original");
  async function generate(body) {
    click("Polish comment");
    requests.at(-1).respond({ ok: true, body });
    await flush();
  }
  await generate("First");
  const oldActions = ["Apply", "Copy", "Close"].map(label => find(root(), label));
  await generate("Second");
  for (const action of oldActions) action.listeners.click({ isTrusted: true });
  assert.equal(composer.value, "Original");
  assert.deepEqual(runtime.copies, []);
  const displayed = find(root(), "Second");
  assert.ok(displayed);
  const original = root().children.at(-1).children[1];
  original.textContent = "Replaced original";
  click("Apply");
  assert.equal(composer.value, "Original");
  original.textContent = "Original";
  composer.focus = () => { displayed.textContent = "Different text"; };
  click("Apply");
  click("Copy");
  assert.equal(composer.value, "Original");
  assert.deepEqual(runtime.copies, []);
  click("Close");
  assert.equal(find(root(), "Apply"), undefined);
  await generate("Third");
  composer.focus = () => click("Polish comment");
  click("Apply");
  assert.equal(composer.value, "Original");
  assert.match(runtime.status(), /Generating/);
  requests.at(-1).respond({ ok: true, body: "Fourth" });
  await flush();
  assert.ok(find(root(), "Fourth"));
});

test("Comment AI rebuilds broken previews on the same editor and retires displaced controls", async () => {
  for (const missing of ["panel", "Copy", "Original", "Proposed"]) {
    const runtime = createCommentAiRuntime();
    const { click, root, requests, flush, find, composer, documentRoot } = runtime;
    await flush();
    runtime.compose("Original");
    click("Polish comment");
    requests[0].respond({ ok: true, body: "Proposed" });
    await flush();
    const oldApply = find(root(), "Apply");
    const panel = oldApply.parentElement.parentElement;
    const moved = missing === "panel" ? panel : find(root(), missing);
    moved.remove();
    documentRoot.append(moved);
    oldApply.listeners.click({ isTrusted: true });
    assert.equal(composer.value, "Original");
    if (missing === "panel") {
      runtime.compose("Edited");
      runtime.compose("Original");
    }
    runtime.mutationObservers[0].callback([{ target: panel }]);
    runtime.runTimers();
    assert.equal(moved.isConnected, false);
    assert.equal(requests.length, 1);
    assert.ok(find(root(), "Proposed"));
    assert.ok(find(root(), "Copy"));
    assert.ok(find(root(), "Apply") !== oldApply);
    oldApply.listeners.click({ isTrusted: true });
    assert.equal(composer.value, "Original");
    click("Apply");
    assert.equal(composer.value, missing === "panel" ? "Original" : "Proposed");
  }
});

test("Comment AI restores the previous proposal after a failed or cancelled retry and rechecks it", async () => {
  for (const action of ["cancel", "fail", "edit", "switch"]) {
    const runtime = createCommentAiRuntime();
    const { click, requests, root, find, flush, composer } = runtime;
    await flush();
    runtime.compose("Original");
    click("Polish comment");
    requests[0].respond({ ok: true, body: "Earlier proposal" });
    await flush();
    const oldApply = find(root(), "Apply");
    click("Polish comment");
    assert.equal(find(root(), "Earlier proposal"), undefined);
    if (action === "edit") runtime.compose("Keep my changes");
    if (action === "cancel") click("Cancel");
    else if (action === "switch") runtime.selectProvider("claude");
    else requests[1].respond({ ok: false, error: "cli_failed" });
    await flush();
    oldApply.listeners.click({ isTrusted: true });
    assert.equal(composer.value, action === "edit" ? "Keep my changes" : "Original");
    if (action === "switch") {
      assert.equal(find(root(), "Earlier proposal"), undefined);
      continue;
    }
    assert.match(runtime.status(), action === "cancel" ? /cancelled/ : /AI CLI failed/);
    const notice = runtime.status();
    find(root(), "Copy").remove();
    runtime.mutationObservers[0].callback([{ target: root() }]);
    runtime.runTimers();
    assert.equal(runtime.status(), notice);
    assert.ok(find(root(), "Previous proposal"));
    assert.ok(find(root(), "Earlier proposal"));
    if (action === "edit") {
      assert.match(runtime.status(), /draft changed/);
      assert.ok(find(root(), "Apply").hidden);
      click("Copy");
      await flush();
      assert.deepEqual(runtime.copies, ["Earlier proposal"]);
    } else {
      click("Apply");
      assert.equal(composer.value, "Earlier proposal");
    }
  }
});

test("Comment AI selects just the proposal on clipboard denial without disturbing later selections or focus", async () => {
  for (const action of ["denied", "focus", "selection", "background", "unavailable"]) {
    const runtime = createCommentAiRuntime();
    const { click, requests, flush, root, find, documentObject } = runtime;
    await flush();
    click("Polish comment");
    requests[0].respond({ ok: true, body: "Proposed" });
    await flush();
    let selected;
    const selection = {
      isCollapsed: true,
      selectAllChildren(node) {
        if (action === "unavailable") throw new Error("no selection");
        selected = node;
      },
      toString: () => selected.textContent
    };
    documentObject.getSelection = () => selection;
    documentObject.hasFocus = () => action !== "background";
    runtime.context.navigator.clipboard.writeText = async () => { throw new Error("denied"); };
    click("Copy");
    if (action === "focus") documentObject.activeElement = runtime.composer;
    if (action === "selection") selection.isCollapsed = false;
    await flush();
    if (action === "denied") {
      assert.equal(selected, find(root(), "Proposed"));
      assert.match(runtime.status(), /selected.*Command\+C/);
    } else {
      assert.equal(selected, undefined);
      assert.match(runtime.status(), /Copy failed/);
    }
    assert.equal(find(root(), "Copy").disabled, false);
  }
});

test("an unconfirmed clipboard write releases Copy and ignores its eventual completion", async () => {
  const runtime = createCommentAiRuntime();
  await runtime.flush();
  runtime.click("Polish comment");
  runtime.requests[0].respond({ ok: true, body: "Proposal" });
  await runtime.flush();
  const pending = Promise.withResolvers();
  const clipboard = runtime.context.navigator.clipboard;
  const write = clipboard.writeText;
  clipboard.writeText = () => pending.promise;
  runtime.click("Copy");
  runtime.runTimers();
  await runtime.flush();
  assert.match(runtime.status(), /could not confirm/);
  clipboard.writeText = write;
  runtime.click("Copy");
  await runtime.flush();
  pending.reject(new Error("late failure"));
  await runtime.flush();
  assert.deepEqual(runtime.copies, ["Proposal"]);
  assert.match(runtime.status(), /Proposal copied/);
});

test("closing a Comment AI preview returns keyboard focus to a usable action", async () => {
  const runtime = createCommentAiRuntime();
  const { click, requests, flush, root, find, documentObject } = runtime;
  await flush();
  let focused;
  const polish = find(root(), "Polish comment");
  const guide = documentObject.getElementById("kosaji-comment-ai-guidance");
  polish.focus = () => { focused = polish; };
  guide.focus = () => { focused = guide; };
  for (const edited of [false, true]) {
    click("Polish comment");
    requests.at(-1).respond({ ok: true, body: "Proposed" });
    await flush();
    if (edited) runtime.compose("");
    const panel = find(root(), "Close").parentElement.parentElement;
    const escape = { key: "Escape", isTrusted: true, preventDefault() {}, stopPropagation() {} };
    panel.listeners.keydown({ ...escape, isComposing: true });
    panel.listeners.keydown({ ...escape, key: "Enter" });
    panel.listeners.keydown({ ...escape, isTrusted: false });
    assert.ok(find(root(), "Proposed"));
    if (edited) click("Close");
    else panel.listeners.keydown(escape);
    assert.equal(find(root(), "Proposed"), undefined);
    assert.ok(focused === (edited ? guide : polish));
    assert.equal(runtime.composer.dispatchedEvents.length, 0);
  }
});

test("Comment AI keeps late clipboard results from overwriting later actions", async () => {
  for (const action of ["close", "apply", "edit", "regenerate"]) {
    const runtime = createCommentAiRuntime();
    await runtime.flush();
    runtime.compose("Original");
    runtime.click("Polish comment");
    runtime.requests[0].respond({ ok: true, body: "Proposed" });
    await runtime.flush();
    const pending = Promise.withResolvers();
    let writes = 0;
    runtime.context.navigator.clipboard.writeText = () => { writes++; return pending.promise; };
    runtime.click("Copy");
    runtime.click("Copy");
    assert.equal(writes, 1);
    if (action === "close") runtime.click("Close");
    if (action === "apply") runtime.click("Apply");
    if (action === "edit") runtime.compose("Edited");
    if (action === "regenerate") runtime.click("Polish comment");
    const status = runtime.status();
    if (action === "apply" || action === "regenerate") pending.reject(new Error("denied"));
    else pending.resolve();
    await runtime.flush();
    assert.equal(runtime.status(), status, action);
    if (action === "edit") assert.equal(runtime.find(runtime.root(), "Copy").disabled, false);
  }
});

test("Comment AI previews the polish, protects edits and composition, and cancels on detach", async () => {
  const runtime = createCommentAiRuntime();
  await runtime.flush();
  const original = "Please take a look at `export`.";
  const proposal = "Please review `export`.";
  runtime.compose(original);
  runtime.click("Polish comment");
  assert.equal(runtime.requests[0].value.body, original);
  assert.equal(runtime.requests[0].value.issue, undefined);
  runtime.requests[0].respond({ ok: true, body: proposal });
  await runtime.flush();
  assert.equal(runtime.composer.value, original);
  assert.match(runtime.status(), /Review the proposed text/);
  runtime.click("Apply");
  assert.equal(runtime.composer.value, proposal);

  runtime.compose(original);
  runtime.click("Polish comment");
  runtime.compose(original, "compositionstart");
  runtime.requests[1].respond({ ok: true, body: proposal });
  await runtime.flush();
  runtime.compose("User text", "compositionend");
  assert.match(runtime.status(), /draft changed/);
  runtime.click("Apply");
  assert.equal(runtime.composer.value, "User text");
  runtime.click("Copy");
  await runtime.flush();
  assert.deepEqual(runtime.copies, [proposal]);
  assert.match(runtime.status(), /Proposal copied/);
  runtime.context.navigator.clipboard.writeText = async () => { throw new Error("clipboard unavailable"); };
  runtime.click("Copy");
  await runtime.flush();
  assert.match(runtime.status(), /Copy failed/);
  runtime.click("Close");

  runtime.click("Polish comment");
  runtime.click("Cancel");
  assert.equal(runtime.requests[2].cancelled, true);
  assert.match(runtime.status(), /Request cancelled/);
  runtime.click("Polish comment");
  runtime.requests[3].lost();
  await runtime.flush();
  assert.match(runtime.status(), /Reload this tab.*Connect CLI/);
  runtime.click("Polish comment");
  runtime.selectProvider("claude");
  assert.equal(runtime.requests[4].cancelled, true);
  runtime.click("Polish comment");
  assert.equal(runtime.requests[5].value.provider, "claude");
  runtime.location.pathname = "/owner/repo/issues/2";
  runtime.mount(null);
  assert.equal(runtime.requests[5].cancelled, true);
  assert.equal(runtime.root(), null);
});
