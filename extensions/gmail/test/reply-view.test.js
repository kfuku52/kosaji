const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "../src/reply-view.js"), "utf8");

class FakeElement {
  constructor({
    editor = null,
    composeRoot = null,
    composeEditor = null,
    parentElement = null,
    visible = true,
    connected = true,
    clickThrows = false,
    child = null
  } = {}) {
    this.editor = editor;
    this.composeRoot = composeRoot;
    this.composeEditor = composeEditor;
    this.parentElement = parentElement;
    this.visible = visible;
    this.isConnected = connected;
    this.clickThrows = clickThrows;
    this.child = child;
    this.clickCount = 0;
    this.clickAttemptCount = 0;
    this.attributes = {};
  }

  closest(selector) {
    if (selector.includes("contenteditable")) {
      return this.editor;
    }

    return selector.includes(".M9") ? this.composeRoot : null;
  }

  click() {
    this.clickAttemptCount += 1;

    if (this.clickThrows) {
      throw new Error("click failed");
    }

    this.clickCount += 1;
  }

  querySelector(selector) {
    if (selector === ".ajT,.uC") {
      return this.child;
    }

    return selector.includes("contenteditable") ? this.composeEditor : null;
  }

  getAttribute(name) {
    return this.attributes[name] || null;
  }

  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name);
  }

  getBoundingClientRect() {
    return this.visible
      ? { width: 24, height: 18 }
      : { width: 0, height: 0 };
  }
}

function loadApi() {
  const context = {
    KosajiReplyViewTestMode: true,
    WeakMap,
    getComputedStyle(element) {
      return element.visible
        ? { display: "block", visibility: "visible" }
        : { display: "none", visibility: "hidden" };
    }
  };

  vm.createContext(context);
  runSource("src/reply-view.js", context);
  return context.KosajiReplyViewTest;
}

function runRuntime({ observerThrows = false, clearTimeoutThrows = false, withSubjectController = true, includeDocumentToggle = true } = {}) {
  const attributes = {};
  const timers = [];
  const editor = new FakeElement();
  const toggle = new FakeElement({ editor });
  let storageCallback = null;
  let storageListener = null;
  let observerCallback = null;
  let observedAttributes = [];
  let nextTimerId = 1;
  const subjectEnablement = [];
  let subjectScans = 0;
  let documentQueries = 0;

  const documentElement = {
    setAttribute(name, value) {
      attributes[name] = value;
    }
  };
  const context = {
    WeakMap,
    Kosaji: require("../src/guard-core.js"),
    KosajiReplySubject: withSubjectController ? {
      createController({ onStatus }) {
        return {
          setEnabled(value) { subjectEnablement.push(value); onStatus(value ? "active" : "disabled"); },
          scan() { if (subjectEnablement.at(-1)) { subjectScans += 1; } },
          isBusy() { return false; }
        };
      }
    } : undefined,
    chrome: {
      runtime: { lastError: null },
      storage: {
        sync: {
          get(_defaults, callback) {
            storageCallback = callback;
          }
        },
        onChanged: {
          addListener(callback) {
            storageListener = callback;
          }
        }
      }
    },
    document: {
      documentElement,
      body: null,
      querySelectorAll(selector) {
        documentQueries += 1;
        return selector === ".ajR" && includeDocumentToggle ? [toggle] : [];
      }
    },
    getComputedStyle() {
      return { display: "block", visibility: "visible" };
    },
    MutationObserver: class FakeMutationObserver {
      constructor(callback) {
        if (observerThrows) {
          throw new Error("observer failed");
        }

        this.callback = callback;
        observerCallback = callback;
      }

      observe(_root, options) { observedAttributes = options.attributeFilter; }
    },
    setTimeout(callback, delay) {
      const timer = { id: nextTimerId, callback, delay, cleared: false };
      nextTimerId += 1;
      timers.push(timer);
      return timer.id;
    },
    clearTimeout(id) {
      if (clearTimeoutThrows) {
        throw new Error("clear failed");
      }

      const timer = timers.find((candidate) => candidate.id === id);
      if (timer) {
        timer.cleared = true;
      }
    }
  };

  vm.createContext(context);
  runSource("src/reply-view.js", context);

  return {
    attributes,
    timers,
    toggle,
    subjectEnablement,
    observedAttributes,
    get subjectScans() { return subjectScans; },
    failLoad() {
      context.chrome.runtime.lastError = { message: "storage unavailable" };
      storageCallback({});
      context.chrome.runtime.lastError = null;
    },
    get documentQueries() {
      return documentQueries;
    },
    completeLoad(value) {
      storageCallback({ kosajiInboxGuardOptions: value });
    },
    completeRawLoad(items) { storageCallback(items); },
    changeSettings(value) {
      storageListener({
        kosajiInboxGuardOptions: { newValue: value }
      }, "sync");
    },
    mutate(mutations) {
      observerCallback(mutations);
    }
  };
}

test("reply view clicks Gmail's inner trimmed-content control when present", () => {
  const api = loadApi();
  const editor = new FakeElement();
  const child = new FakeElement({ editor });
  const toggle = new FakeElement({ editor, child });

  assert.equal(api.expandTrimmedContent(toggle), true);
  assert.equal(toggle.clickCount, 0);
  assert.equal(child.clickCount, 1);
});

test("reply view bounds retries when a visible trimmed-content toggle remains", () => {
  const api = loadApi();
  const editor = new FakeElement();
  const toggle = new FakeElement({ editor });
  const root = {
    querySelectorAll(selector) {
      assert.equal(selector, ".ajR");
      return [toggle];
    }
  };

  assert.equal(api.scanForTrimmedContent(root), 1);
  assert.equal(toggle.clickCount, 1);
  assert.equal(api.scanForTrimmedContent(root), 1);
  assert.equal(api.scanForTrimmedContent(root), 1);
  assert.equal(api.scanForTrimmedContent(root), 0);
  assert.equal(toggle.clickCount, 3);
});

test("reply view finds a trimmed-content toggle beside the editor in a Gmail compose root", () => {
  const api = loadApi();
  const editor = new FakeElement();
  const composeRoot = new FakeElement({ composeEditor: editor });
  const child = new FakeElement();
  const toggle = new FakeElement({ composeRoot, child });

  assert.equal(api.findComposeEditor(toggle), editor);
  assert.equal(api.expandTrimmedContent(toggle), true);
  assert.equal(child.clickCount, 1);
});

test("reply view finds a nearby inline-reply editor without relying on Gmail root classes", () => {
  const api = loadApi();
  const editor = new FakeElement();
  const nearbyRoot = new FakeElement({ composeEditor: editor });
  const toggle = new FakeElement({ parentElement: nearbyRoot });

  assert.equal(api.findComposeEditor(toggle), editor);
  assert.equal(api.expandTrimmedContent(toggle), true);
  assert.equal(toggle.clickCount, 1);
});

test("reply view ignores trimmed content outside an editable draft", () => {
  const api = loadApi();
  const receivedMessageToggle = new FakeElement();

  assert.equal(api.expandTrimmedContent(receivedMessageToggle), false);
  assert.equal(receivedMessageToggle.clickCount, 0);
});

test("reply view does not search far enough to cross from a received message into another composer", () => {
  const api = loadApi();
  const editor = new FakeElement();
  const distantComposer = new FakeElement({ composeEditor: editor });
  const messageThread = new FakeElement({ parentElement: distantComposer });
  const messageCard = new FakeElement({ parentElement: messageThread });
  const messageBody = new FakeElement({ parentElement: messageCard });
  const receivedMessageToggle = new FakeElement({ parentElement: messageBody });

  assert.equal(api.findComposeEditor(receivedMessageToggle), null);
  assert.equal(api.expandTrimmedContent(receivedMessageToggle), false);
});

test("reply view ignores hidden or disconnected compose toggles", () => {
  const api = loadApi();
  const editor = new FakeElement();
  const hidden = new FakeElement({ editor, visible: false });
  const disconnected = new FakeElement({ editor, connected: false });

  assert.equal(api.expandTrimmedContent(hidden), false);
  assert.equal(api.expandTrimmedContent(disconnected), false);
  assert.equal(hidden.clickCount, 0);
  assert.equal(disconnected.clickCount, 0);
});

test("reply view stops retrying after Gmail marks a quote as expanded", () => {
  const api = loadApi();
  for (const inner of [false, true]) {
    const editor = new FakeElement();
    const child = new FakeElement();
    const toggle = new FakeElement({ editor, child });
    assert.equal(api.expandTrimmedContent(toggle), true);
    (inner ? child : toggle).attributes["aria-expanded"] = "true";
    assert.equal(api.expandTrimmedContent(toggle), false);
    assert.equal(child.clickCount, 1);
  }
});

test("reply view leaves inactive editors and disabled or hidden quote controls alone", () => {
  const api = loadApi();
  for (const variant of ["editor", "child", "disabled", "aria-disabled", "inert"]) {
    const editor = new FakeElement({ visible: variant !== "editor" });
    const child = new FakeElement({ visible: variant !== "child" });
    const toggle = new FakeElement({ editor, child });
    if (variant === "disabled") child.attributes.disabled = "";
    if (variant === "aria-disabled") toggle.attributes["aria-disabled"] = "true";
    if (variant === "inert") toggle.closest = selector => selector.includes("[inert]") ? toggle : editor;
    assert.equal(api.expandTrimmedContent(toggle), false, variant);
    assert.equal(child.clickCount, 0, variant);
    assert.equal(toggle.clickCount, 0, variant);
  }
});

test("reply view cannot claim toggles in a received message or a neighboring dialog", () => {
  const api = loadApi();
  const editor = new FakeElement({ composeRoot: new FakeElement() });
  const nearbyRoot = new FakeElement({ composeEditor: editor });
  const neighbor = new FakeElement({ parentElement: nearbyRoot });
  assert.equal(api.expandTrimmedContent(neighbor), false);
  const nested = new FakeElement({ composeRoot: nearbyRoot });
  const closest = editor.closest.bind(editor);
  editor.closest = selector => selector.includes("dialog") ? editor.composeRoot : closest(selector);
  assert.equal(api.expandTrimmedContent(nested), false);
  const received = new FakeElement({ editor });
  received.closest = selector => selector.includes(".a3s") ? received : selector.includes("contenteditable") ? editor : null;
  assert.equal(api.expandTrimmedContent(received), false);
});

test("reply view contains Gmail click failures and bounds retries for the same toggle", () => {
  const api = loadApi();
  const editor = new FakeElement();
  const toggle = new FakeElement({ editor, clickThrows: true });

  assert.doesNotThrow(() => api.expandTrimmedContent(toggle));
  assert.equal(api.expandTrimmedContent(toggle), false);
  assert.equal(api.expandTrimmedContent(toggle), false);
  assert.equal(api.expandTrimmedContent(toggle), false);
  assert.equal(toggle.clickCount, 0);
  assert.equal(toggle.clickAttemptCount, 3);
});

test("reply view bounds each trimmed-content scan", () => {
  const api = loadApi();
  const editor = new FakeElement();
  const toggles = Array.from({ length: 80 }, () => new FakeElement({ editor }));
  const root = {
    querySelectorAll() {
      return toggles;
    }
  };

  assert.equal(api.scanForTrimmedContent(root), 50);
  assert.equal(toggles.reduce((sum, toggle) => sum + toggle.clickCount, 0), 50);
});

test("reply view does not run a pending scan after the setting is disabled", () => {
  const runtime = runRuntime({ clearTimeoutThrows: true });

  runtime.completeLoad({ autoExpandQuotedText: true });
  const pendingTimer = runtime.timers[0];
  runtime.changeSettings({ autoExpandQuotedText: false, autoEditReplySubject: false });

  assert.equal(runtime.attributes["data-kosaji-reply-view"], "disabled");
  assert.doesNotThrow(() => pendingTimer.callback());
  assert.equal(runtime.toggle.clickCount, 0);
});

test("reply view preserves a newer opt-out when the initial settings read finishes late", () => {
  const runtime = runRuntime();
  runtime.changeSettings({ autoExpandQuotedText: false, autoEditReplySubject: false });
  runtime.completeLoad({ autoExpandQuotedText: true, autoEditReplySubject: true });
  runtime.timers.filter((timer) => !timer.cleared).forEach((timer) => timer.callback());

  assert.equal(runtime.attributes["data-kosaji-reply-view"], "disabled");
  assert.equal(runtime.subjectEnablement.at(-1), false);
  assert.equal(runtime.toggle.clickCount, 0);
  assert.equal(runtime.subjectScans, 0);
});

test("reply view keeps limited status when observer startup fails", () => {
  const runtime = runRuntime({ observerThrows: true });

  assert.equal(runtime.attributes["data-kosaji-reply-view"], "limited");
  runtime.completeLoad({ autoExpandQuotedText: true });
  assert.equal(runtime.attributes["data-kosaji-reply-view"], "limited");
});

test("reply subject is enabled by default and independent of quote expansion", () => {
  const runtime = runRuntime();
  assert.equal(runtime.subjectScans, 0);
  runtime.completeLoad({ autoExpandQuotedText: false });
  runtime.timers[0].callback();
  assert.equal(runtime.subjectEnablement.at(-1), true);
  assert.equal(runtime.subjectScans, 1);
  assert.equal(runtime.toggle.clickCount, 0);
  assert.equal(runtime.attributes["data-kosaji-reply-view"], "active");
  assert.equal(runtime.attributes["data-kosaji-reply-subject"], "active");
});

test("reply subject opt-out does not disable quoted text expansion", () => {
  const runtime = runRuntime();
  runtime.completeLoad({ autoEditReplySubject: false });
  runtime.timers[0].callback();
  assert.equal(runtime.subjectEnablement.at(-1), false);
  assert.equal(runtime.subjectScans, 0);
  assert.equal(runtime.toggle.clickCount, 1);
  assert.equal(runtime.attributes["data-kosaji-reply-subject"], "disabled");
});

test("reply subject fails closed when saved settings cannot be read", () => {
  const runtime = runRuntime();
  runtime.failLoad();
  assert.equal(runtime.timers.length, 0);
  assert.equal(runtime.subjectEnablement.at(-1), false);
  assert.equal(runtime.subjectScans, 0);
  assert.equal(runtime.toggle.clickCount, 0);
  assert.equal(runtime.attributes["data-kosaji-reply-view"], "limited");
  assert.equal(runtime.attributes["data-kosaji-reply-subject"], "limited");
  runtime.changeSettings({ autoEditReplySubject: true, autoExpandQuotedText: true });
  runtime.timers[0].callback();
  assert.equal(runtime.toggle.clickCount, 1);
  assert.equal(runtime.subjectScans, 1);
  assert.equal(runtime.attributes["data-kosaji-reply-view"], "active");
});

test("reply actions honor legacy opt-outs and only run the action with readable settings", () => {
  for (const off of [" OFF ", "false", 0, "no"]) {
    const runtime = runRuntime();
    runtime.completeLoad({ autoEditReplySubject: off, autoExpandQuotedText: off });
    assert.equal(runtime.timers.length, 0);
    assert.equal(runtime.attributes["data-kosaji-reply-view"], "disabled");
  }
  for (const invalid of [null, "unknown", {}, 2]) {
    const runtime = runRuntime();
    runtime.completeLoad({ autoEditReplySubject: invalid, autoExpandQuotedText: "YES" });
    runtime.timers[0].callback();
    assert.equal(runtime.subjectScans, 0);
    assert.equal(runtime.toggle.clickCount, 1);
    assert.equal(runtime.attributes["data-kosaji-reply-subject"], "limited");
    runtime.changeSettings({ autoEditReplySubject: 1, autoExpandQuotedText: invalid });
    runtime.timers.at(-1).callback();
    assert.equal(runtime.subjectScans, 1);
    assert.equal(runtime.toggle.clickCount, 1);
    assert.equal(runtime.attributes["data-kosaji-reply-view"], "limited");
  }
});

test("reply actions suspend on an unreadable storage result and reset on key removal", () => {
  for (const result of [undefined, "bad", [], { get kosajiInboxGuardOptions() { throw new Error("unreadable"); } }]) {
    const runtime = runRuntime();
    runtime.completeRawLoad(result);
    assert.equal(runtime.timers.length, 0);
    assert.equal(runtime.attributes["data-kosaji-reply-view"], "limited");
    runtime.changeSettings(undefined);
    runtime.timers[0].callback();
    assert.equal(runtime.toggle.clickCount, 1);
    assert.equal(runtime.subjectScans, 1);
  }
});

test("reply subject fails closed for malformed or unreadable opt-out settings", () => {
  for (const value of ["invalid", [], { get autoEditReplySubject() { throw new Error("unreadable"); } }]) {
    const runtime = runRuntime();
    runtime.completeLoad(value);
    assert.equal(runtime.subjectEnablement.at(-1), false);
    assert.equal(runtime.attributes["data-kosaji-reply-subject"], "limited");
  }
});

test("reply subject reports limited when its controller could not load", () => {
  const runtime = runRuntime({ withSubjectController: false });
  runtime.completeLoad({});
  assert.equal(runtime.attributes["data-kosaji-reply-subject"], "limited");
});

test("reply view scans only mutation-local roots", () => {
  const runtime = runRuntime({ includeDocumentToggle: false });
  runtime.completeLoad({ autoExpandQuotedText: true, autoEditReplySubject: false });
  runtime.timers[0].callback();

  assert.equal(runtime.documentQueries, 1);
  assert.equal(runtime.timers.length, 1);

  runtime.mutate([{
    target: { matches() { return false; }, querySelector() { return null; } },
    addedNodes: []
  }]);
  assert.equal(runtime.timers.length, 1);
  assert.equal(runtime.documentQueries, 1);

  const localRoot = {
    matches() { return false; },
    querySelector(selector) {
      return selector === ".ajR" ? runtime.toggle : null;
    },
    querySelectorAll(selector) {
      return selector === ".ajR" ? [runtime.toggle] : [];
    }
  };
  runtime.mutate([{ target: localRoot, addedNodes: [localRoot] }]);
  assert.equal(runtime.timers.length, 2);
  runtime.timers[1].callback();
  assert.equal(runtime.toggle.clickCount, 1);
  assert.equal(runtime.documentQueries, 1);
});

test("reply view picks up quote controls enabled in place without reinserting the draft", () => {
  for (const name of ["hidden", "inert", "aria-hidden", "disabled", "aria-disabled"]) {
    const runtime = runRuntime();
    assert.ok(runtime.observedAttributes.includes(name), name);
    const child = new FakeElement({ visible: false });
    runtime.toggle.child = child;
    child.closest = selector => selector === ".ajR" ? runtime.toggle : null;
    runtime.toggle.matches = selector => selector === ".ajR";
    runtime.completeLoad({ autoEditReplySubject: false });
    runtime.timers[0].callback();
    assert.equal(child.clickCount, 0);
    child.visible = true;
    runtime.mutate([{ type: "attributes", target: child, attributeName: name }]);
    runtime.timers[1].callback();
    assert.equal(child.clickCount, 1);
    assert.equal(runtime.documentQueries, 1);
  }
});

test("reply view recovers from an oversized mutation batch with one bounded document scan", () => {
  const runtime = runRuntime();
  runtime.toggle.visible = false;
  runtime.completeLoad({ autoEditReplySubject: false });
  runtime.timers[0].callback();
  runtime.toggle.visible = true;
  runtime.mutate(Array.from({ length: 101 }, () => ({ addedNodes: [] })));
  runtime.mutate([{ addedNodes: new Array(301) }]);
  assert.equal(runtime.timers.length, 2);
  runtime.timers[1].callback();
  assert.equal(runtime.toggle.clickCount, 1);
  assert.equal(runtime.documentQueries, 2);
});
