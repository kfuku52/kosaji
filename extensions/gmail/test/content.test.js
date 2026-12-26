const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");

class FakeClassList {
  constructor() {
    this.tokens = new Set();
  }

  add(token) {
    this.tokens.add(token);
  }

  remove(token) {
    this.tokens.delete(token);
  }

  contains(token) {
    return this.tokens.has(token);
  }
}

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.attributes = {};
    this.children = [];
    this.parentElement = null;
    this.parentNode = null;
    this.textContent = "";
    this.classList = new FakeClassList();
    this.listeners = {};
    this.isConnected = true;
  }

  set id(value) {
    this.attributes.id = value;
  }

  get id() {
    return this.attributes.id || "";
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  getAttribute(name) {
    return this.attributes[name] || null;
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  addEventListener(type, callback) {
    this.listeners[type] = callback;
  }

  appendChild(child) {
    child.parentElement = this;
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  prependChild(child) {
    child.parentElement = this;
    child.parentNode = this;
    child.isConnected = true;
    this.children.unshift(child);
    return child;
  }

  removeChild(child) {
    const index = this.children.indexOf(child);

    if (index >= 0) {
      this.children.splice(index, 1);
      child.parentElement = null;
      child.parentNode = null;
      child.isConnected = false;
    }

    return child;
  }

  remove() {
    if (this.parentNode && typeof this.parentNode.removeChild === "function") {
      this.parentNode.removeChild(this);
    }
  }

  contains(node) {
    if (node === this) {
      return true;
    }

    const stack = [...this.children];

    while (stack.length) {
      const child = stack.shift();

      if (child === node) {
        return true;
      }

      stack.push(...child.children);
    }

    return false;
  }

  closest(selector) {
    let node = this;

    while (node) {
      if (node.matches(selector)) {
        return node;
      }

      node = node.parentElement;
    }

    return null;
  }

  matches(selector) {
    return selector
      .split(",")
      .map((part) => part.trim())
      .some((part) => this.matchesOne(part));
  }

  matchesOne(selector) {
    if (selector === "button") {
      return this.tagName === "BUTTON";
    }

    if (selector === "tr.zA") {
      return this.tagName === "TR" && this.classList.contains("zA");
    }

    if (selector === "tr[role=\"row\"][data-legacy-thread-id]") {
      return this.tagName === "TR" && this.attributes.role === "row" && Boolean(this.attributes["data-legacy-thread-id"]);
    }

    if (selector === "tr[role=\"row\"][data-legacy-message-id]") {
      return this.tagName === "TR" && this.attributes.role === "row" && Boolean(this.attributes["data-legacy-message-id"]);
    }

    if (selector === "div[role=\"row\"][data-legacy-thread-id]") {
      return this.tagName === "DIV" && this.attributes.role === "row" && Boolean(this.attributes["data-legacy-thread-id"]);
    }

    if (selector === "div[role=\"row\"][data-legacy-message-id]") {
      return this.tagName === "DIV" && this.attributes.role === "row" && Boolean(this.attributes["data-legacy-message-id"]);
    }

    const exactAttribute = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/);

    if (exactAttribute) {
      return this.getAttribute(exactAttribute[1]) === exactAttribute[2];
    }

    const presentAttribute = selector.match(/^\[([^=\]]+)\]$/);

    if (presentAttribute) {
      return Boolean(this.getAttribute(presentAttribute[1]));
    }

    return false;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    const matches = [];
    const stack = [...this.children];

    while (stack.length) {
      const node = stack.shift();

      if (node.matches(selector)) {
        matches.push(node);
      }

      stack.push(...node.children);
    }

    return matches;
  }
}

function createDocument() {
  const documentElement = new FakeElement("html");
  const body = new FakeElement("body");

  documentElement.appendChild(body);

  return {
    body,
    documentElement,
    readyState: "complete",
    listeners: {},
    createElement(tagName) {
      return new FakeElement(tagName);
    },
    addEventListener(type, callback, options) {
      this.listeners[type] = { callback, options };
    },
    getElementById(id) {
      const stack = [documentElement];

      while (stack.length) {
        const node = stack.shift();

        if (node.id === id) {
          return node;
        }

        stack.push(...node.children);
      }

      return null;
    },
    querySelector(selector) {
      if (selector === "[data-kosaji-inbox-guard-toast=\"true\"]" && documentElement.getAttribute("data-kosaji-inbox-guard-toast") === "true") {
        return documentElement;
      }

      return documentElement.querySelector(selector);
    },
    querySelectorAll(selector) {
      return documentElement.querySelectorAll(selector);
    }
  };
}

function runContentScript(document, options = {}) {
  let capturedConfig = null;
  const confirmMessages = [];
  const observers = [];
  const handledEvents = [];
  const rowChanges = [];
  const optionUpdates = [];
  const storageGets = [];
  const storageChangeListeners = [];
  const runtimeMessageListeners = [];
  const timers = [];
  let nextTimerId = 1;
  const context = {
    document,
    window: {
      confirm(message) {
        confirmMessages.push(message);
        return options.confirmResult !== undefined ? options.confirmResult : true;
      }
    },
    setTimeout(callback, delay) {
      const timer = {
        id: nextTimerId,
        callback,
        delay,
        cleared: false
      };

      nextTimerId += 1;
      timers.push(timer);
      return timer.id;
    },
    clearTimeout(id) {
      const timer = timers.find((candidate) => candidate.id === id);

      if (timer) {
        timer.cleared = true;
      }
    },
    MutationObserver: class FakeMutationObserver {
      constructor(callback) {
        this.callback = callback;
        observers.push(this);
      }

      observe(target, observerOptions) {
        this.target = target;
        this.options = observerOptions;
      }
    },
    KosajiInboxGuard: {
      STORAGE_KEY: "kosajiInboxGuardOptions",
      getRowSignature: options.getRowSignature,
      migrateStoredOptions(value) {
        return typeof options.migrateStoredOptions === "function"
          ? options.migrateStoredOptions(value)
          : value;
      },
      mergeOptions(value) {
        return typeof options.mergeOptions === "function"
          ? options.mergeOptions(value)
          : value;
      },
      getActionContext() {
        if (options.throwOnGetActionContext) {
          throw new Error("action context failed");
        }

        return options.actionType ? { actionType: options.actionType } : null;
      },
      createGuardController(config) {
        capturedConfig = config;

        if (options.throwOnCreateController) {
          throw new Error("controller create failed");
        }

        const controller = {
          handleEvent(event) {
            handledEvents.push(event);

            if (options.throwOnHandleEvent) {
              throw new Error("controller failed");
            }
          },
          noteRowsInserted(nodes) {
            if (options.throwOnNoteRowsInserted) {
              throw new Error("noteRowsInserted failed");
            }

            rowChanges.push({ method: "inserted", nodes });
          },
          setOptions(nextOptions) {
            if (options.throwOnSetOptions) {
              throw new Error("setOptions failed");
            }

            optionUpdates.push(nextOptions);
          }
        };

        if (!options.omitNoteRowsChanged) {
          controller.noteRowsChanged = (nodes) => {
            if (options.throwOnNoteRowsChanged) {
              throw new Error("noteRowsChanged failed");
            }

            rowChanges.push({ method: "changed", nodes });
          };
        }

        if (!options.omitNoteRowsRemoved) {
          controller.noteRowsRemoved = (nodes) => {
            if (options.throwOnNoteRowsRemoved) {
              throw new Error("noteRowsRemoved failed");
            }

            rowChanges.push({ method: "removed", nodes });
          };
        }

        return controller;
      }
    },
    KosajiSenderRulesStorage: options.senderStorage
  };

  if (options.withChrome) {
    const runtime = {
      lastError: options.storageLastError || null
    };

    if (options.withRuntimeMessages) {
      runtime.onMessage = {
        addListener(callback) {
          runtimeMessageListeners.push(callback);
        }
      };
    }

    context.chrome = {
      runtime
    };

    const syncStorage = {};
    const onChanged = {};

    syncStorage.get = function get(key, callback) {
      if (options.storageGetThrows) {
        throw new Error("storage get failed");
      }

      storageGets.push({ key, callback });
    };

    onChanged.addListener = function addListener(callback) {
      if (options.storageWatchThrows) {
        throw new Error("storage watch failed");
      }

      storageChangeListeners.push(callback);
    };

    context.chrome.storage = {
      sync: syncStorage,
      onChanged
    };
  }

  if (options.alreadyInstalled) {
    context.__KosajiInboxGuardContentInstalled = true;
  }

  context.globalThis = context;
  vm.createContext(context);
  let scriptError = null;

  try {
    runSource("src/content.js", context);
  } catch (error) {
    if (!options.captureScriptError) {
      throw error;
    }

    scriptError = error;
  }

  return {
    context,
    scriptError,
    capturedConfig,
    confirmMessages,
    observers,
    handledEvents,
    rowChanges,
    optionUpdates,
    storageGets,
    storageChangeListeners,
    runtimeMessageListeners,
    timers
  };
}

function createCancelableEvent(type = "click") {
  return {
    type,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopImmediatePropagation() {
      this.propagationStopped = true;
    }
  };
}

function createMessageRow(id) {
  const row = new FakeElement("tr");
  row.classList.add("zA");
  row.setAttribute("role", "row");
  row.setAttribute("data-legacy-thread-id", id);
  row.textContent = `sender-${id}@example.com subject ${id}`;
  return row;
}

test("content toast does not reuse a page element with a matching legacy id", () => {
  const document = createDocument();
  const pageElement = new FakeElement("div");
  pageElement.id = "kosaji-inbox-guard-toast";
  pageElement.textContent = "Gmail-owned element";
  document.body.appendChild(pageElement);

  const runtime = runContentScript(document);
  runtime.capturedConfig.onBlocked({ reason: "confirmation-declined" });

  const toast = document.querySelector("[data-kosaji-inbox-guard-toast=\"true\"]");

  assert.notEqual(toast, pageElement);
  assert.equal(pageElement.textContent, "Gmail-owned element");
  assert.equal(toast.getAttribute("role"), "status");
  assert.equal(toast.getAttribute("aria-live"), "polite");
  assert.equal(toast.textContent, "Kosaji: delete was cancelled.");
  assert.equal(toast.classList.contains("is-visible"), true);
});

test("content script does not mark installed when controller creation fails", () => {
  const document = createDocument();
  const runtime = runContentScript(document, {
    throwOnCreateController: true,
    captureScriptError: true
  });

  assert.match(runtime.scriptError.message, /controller create failed/);
  assert.equal(runtime.context.__KosajiInboxGuardContentInstalled, undefined);
  assert.deepEqual(document.listeners, {});
});

test("content script avoids duplicate setup when already installed", () => {
  const document = createDocument();
  const runtime = runContentScript(document, {
    alreadyInstalled: true
  });

  assert.equal(runtime.context.__KosajiInboxGuardContentInstalled, true);
  assert.deepEqual(document.listeners, {});
  assert.equal(runtime.observers.length, 0);
  assert.equal(runtime.storageGets.length, 0);
});

test("content shows a temporary startup activity indicator and diagnostic status marker", () => {
  const document = createDocument();

  runContentScript(document);

  const indicator = document.querySelector("[data-kosaji-inbox-guard-activity-indicator=\"true\"]");

  assert.equal(document.documentElement.getAttribute("data-kosaji-inbox-guard-status"), "active");
  assert.equal(indicator.textContent, "Inbox guard on");
  assert.equal(indicator.getAttribute("data-state"), "active");
  assert.equal(indicator.getAttribute("role"), "status");
  assert.equal(
    indicator.parentElement.getAttribute("data-kosaji-notification-stack"),
    "true"
  );
});

test("content responds to diagnostics requests with status attributes only", () => {
  const document = createDocument();
  const runtime = runContentScript(document, {
    withChrome: true,
    withRuntimeMessages: true
  });
  const responses = [];

  document.documentElement.setAttribute("data-kosaji-reply-view", "active");
  document.documentElement.setAttribute("data-kosaji-copy-rules", "limited");
  document.documentElement.setAttribute("data-kosaji-gmail-account-detection", "found");

  assert.equal(runtime.runtimeMessageListeners.length, 1);
  assert.equal(
    runtime.runtimeMessageListeners[0](
      { type: "kosaji:get-diagnostics", privateValue: "person@example.com" },
      {},
      (response) => responses.push(response)
    ),
    false
  );
  assert.deepEqual(JSON.parse(JSON.stringify(responses)), [{
    source: "kosaji:gmail-diagnostics",
    inboxGuard: "active",
    replyView: "active",
    replySubject: "unknown",
    copyRules: "limited",
    gmailAccountDetection: "found"
  }]);
  assert.equal(JSON.stringify(responses).includes("person@example.com"), false);
  assert.equal(runtime.runtimeMessageListeners[0]({ type: "unrelated" }, {}, () => {}), undefined);
});

test("content activity indicator reflects disabled stored settings", () => {
  const document = createDocument();
  const runtime = runContentScript(document, { withChrome: true });

  runtime.storageGets[0].callback({
    kosajiInboxGuardOptions: {
      enabled: false
    }
  });

  const indicator = document.querySelector("[data-kosaji-inbox-guard-activity-indicator=\"true\"]");

  assert.equal(document.documentElement.getAttribute("data-kosaji-inbox-guard-status"), "disabled");
  assert.equal(indicator.textContent, "Inbox guard off");
  assert.equal(indicator.getAttribute("data-state"), "disabled");
});

test("content toast keeps the newest notice visible when notices repeat quickly", () => {
  const document = createDocument();
  const runtime = runContentScript(document);

  runtime.capturedConfig.onBlocked({ reason: "confirmation-declined" });
  runtime.capturedConfig.onBlocked({ reason: "stale-pointer-intent" });

  const toast = document.querySelector("[data-kosaji-inbox-guard-toast=\"true\"]");

  assert.equal(runtime.timers.length, 2);
  assert.equal(runtime.timers[0].cleared, true);
  assert.equal(runtime.timers[1].cleared, false);
  assert.equal(toast.textContent, "Kosaji: the delete click was too old, so it was cancelled.");
  assert.equal(toast.classList.contains("is-visible"), true);

  if (!runtime.timers[0].cleared) {
    runtime.timers[0].callback();
  }

  assert.equal(toast.classList.contains("is-visible"), true);

  runtime.timers[1].callback();
  assert.equal(toast.classList.contains("is-visible"), false);
});

test("content toast preserves a visible specific reason during blocked follow-up events", () => {
  const document = createDocument();
  const runtime = runContentScript(document);

  runtime.capturedConfig.onBlocked({ reason: "recent-row-list-change" });

  const toast = document.querySelector("[data-kosaji-inbox-guard-toast=\"true\"]");

  runtime.capturedConfig.onBlocked({ reason: "follow-up-after-block" });

  assert.equal(runtime.timers.length, 1);
  assert.equal(
    toast.textContent,
    "Kosaji: inbox updated just now, so delete was cancelled."
  );
  assert.equal(toast.classList.contains("is-visible"), true);
});

test("content toast shows a blocked follow-up notice when no notice is visible", () => {
  const document = createDocument();
  const runtime = runContentScript(document);

  runtime.capturedConfig.onBlocked({ reason: "follow-up-after-block" });

  const toast = document.querySelector("[data-kosaji-inbox-guard-toast=\"true\"]");

  assert.equal(runtime.timers.length, 1);
  assert.equal(toast.textContent, "Kosaji: waiting a moment after a blocked delete.");
});

test("content event handler fails closed when the core controller throws", () => {
  const document = createDocument();
  const runtime = runContentScript(document, { throwOnHandleEvent: true });
  const event = createCancelableEvent("click");

  document.listeners.click.callback(event);

  const toast = document.querySelector("[data-kosaji-inbox-guard-toast=\"true\"]");

  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
  assert.equal(toast.textContent, "Kosaji: an internal guard error occurred, so delete was cancelled.");
  assert.equal(toast.classList.contains("is-visible"), true);
});

test("content forwards pointer movement to the core controller", () => {
  const document = createDocument();
  const runtime = runContentScript(document);
  const event = Object.assign(createCancelableEvent("pointermove"), {
    pointerType: "mouse",
    clientX: 120,
    clientY: 80
  });

  document.listeners.pointermove.callback(event);

  assert.equal(runtime.handledEvents.at(-1), event);
  assert.equal(event.defaultPrevented, false);
  assert.equal(event.propagationStopped, false);
});

test("content contains pointer movement tracking failures without interrupting Gmail", () => {
  const document = createDocument();
  const runtime = runContentScript(document, { throwOnHandleEvent: true });
  const event = createCancelableEvent("pointermove");

  assert.doesNotThrow(() => {
    document.listeners.pointermove.callback(event);
  });

  assert.equal(runtime.handledEvents.at(-1), event);
  assert.equal(event.defaultPrevented, false);
  assert.equal(event.propagationStopped, false);
  assert.equal(document.querySelector("[data-kosaji-inbox-guard-toast=\"true\"]"), null);
});

test("content event handler reports archive when the core fails on an archive action", () => {
  const document = createDocument();
  const runtime = runContentScript(document, {
    actionType: "archive",
    throwOnHandleEvent: true
  });
  const event = createCancelableEvent("click");

  document.listeners.click.callback(event);

  assert.equal(event.defaultPrevented, true);
  assert.equal(
    document.querySelector("[data-kosaji-inbox-guard-toast=\"true\"]").textContent,
    "Kosaji: an internal guard error occurred, so archive was cancelled."
  );
  assert.equal(runtime.timers.length, 1);
});

test("content script loads saved options and watches sync storage changes", () => {
  const document = createDocument();
  const runtime = runContentScript(document, { withChrome: true });

  assert.equal(runtime.storageGets.length, 1);
  assert.equal(runtime.storageGets[0].key, "kosajiInboxGuardOptions");
  assert.equal(runtime.storageChangeListeners.length, 1);

  runtime.storageGets[0].callback({
    kosajiInboxGuardOptions: {
      enabled: false,
      confirmListDeletes: true
    }
  });

  assert.deepEqual(runtime.optionUpdates, [
    {
      enabled: false,
      confirmListDeletes: true
    }
  ]);

  runtime.storageChangeListeners[0]({
    kosajiInboxGuardOptions: {
      newValue: {
        enabled: true,
        confirmUnreadDeletes: true
      }
    }
  }, "local");
  assert.equal(runtime.optionUpdates.length, 1);

  runtime.storageChangeListeners[0]({
    unrelatedKey: {
      newValue: {
        enabled: true
      }
    }
  }, "sync");
  assert.equal(runtime.optionUpdates.length, 1);

  runtime.storageChangeListeners[0]({
    kosajiInboxGuardOptions: {
      oldValue: {
        enabled: false
      }
    }
  }, "sync");
  assert.equal(runtime.optionUpdates.length, 1);

  runtime.storageChangeListeners[0]({
    kosajiInboxGuardOptions: {
      newValue: {
        enabled: true,
        confirmUnreadDeletes: true
      }
    }
  }, "sync");

  assert.deepEqual(runtime.optionUpdates.at(-1), {
    enabled: true,
    confirmUnreadDeletes: true
  });
});

test("content script preserves newer guard settings when storage reads finish late", () => {
  const senderStorage = require("../src/sender-rules-storage.js");
  for (const storageApi of [undefined, senderStorage]) {
    const runtime = runContentScript(createDocument(), { withChrome: true, senderStorage: storageApi });
    const initialRead = runtime.storageGets.shift();
    const latest = { enabled: true, senderRulesEnabled: true, protectedSenders: ["protected@example.com"] };
    runtime.storageChangeListeners[0]({ kosajiInboxGuardOptions: { newValue: latest } }, "sync");
    if (storageApi) runtime.storageGets.shift().callback({ kosajiInboxGuardOptions: latest });
    initialRead.callback({ kosajiInboxGuardOptions: { enabled: false } });

    assert.deepEqual(runtime.optionUpdates.at(-1), latest);
  }
});

test("content script applies migrated cooldowns to the active guard controller", () => {
  const document = createDocument();
  const runtime = runContentScript(document, {
    withChrome: true,
    migrateStoredOptions(value) {
      return Object.assign({}, value, {
        settingsVersion: 4,
        recentRemovalBlockMs: 0
      });
    },
    mergeOptions(value) {
      return Object.assign({ recentInsertionBlockMs: 600 }, value);
    }
  });

  runtime.storageGets[0].callback({
    kosajiInboxGuardOptions: {
      settingsVersion: 3,
      recentInsertionBlockMs: 600,
      recentRemovalBlockMs: 600
    }
  });

  assert.deepEqual(runtime.optionUpdates, [
    {
      settingsVersion: 4,
      recentInsertionBlockMs: 600,
      recentRemovalBlockMs: 0
    }
  ]);
});

test("content script keeps defaults when saved options cannot load", () => {
  const document = createDocument();
  const runtime = runContentScript(document, {
    withChrome: true,
    storageLastError: { message: "storage unavailable" }
  });

  runtime.storageGets[0].callback({});

  assert.deepEqual(runtime.optionUpdates, []);
});

test("content script keeps defaults when storage APIs throw", () => {
  const document = createDocument();
  const runtime = runContentScript(document, {
    withChrome: true,
    storageGetThrows: true,
    storageWatchThrows: true
  });

  assert.equal(runtime.storageGets.length, 0);
  assert.equal(runtime.storageChangeListeners.length, 0);
  assert.deepEqual(runtime.optionUpdates, []);
  assert.equal(runtime.observers.length, 1);
  assert.equal(runtime.observers[0].target, document.body);
});

test("content script keeps current options when applying stored options throws", () => {
  const document = createDocument();
  const runtime = runContentScript(document, {
    withChrome: true,
    throwOnSetOptions: true
  });

  assert.doesNotThrow(() => {
    runtime.storageGets[0].callback({
      kosajiInboxGuardOptions: {
        enabled: false
      }
    });
  });

  assert.doesNotThrow(() => {
    runtime.storageChangeListeners[0]({
      kosajiInboxGuardOptions: {
        newValue: {
          enabled: true,
          confirmListDeletes: true
        }
      }
    }, "sync");
  });

  assert.deepEqual(runtime.optionUpdates, []);
  assert.equal(runtime.observers.length, 1);
  assert.equal(typeof document.listeners.click.callback, "function");
});

test("content observer reports added and removed row nodes separately", () => {
  const document = createDocument();
  const runtime = runContentScript(document);
  const added = new FakeElement("tr");
  const removed = new FakeElement("tr");

  assert.equal(runtime.observers.length, 1);
  assert.equal(runtime.observers[0].target, document.body);

  runtime.observers[0].callback([
    {
      addedNodes: [added],
      removedNodes: [removed]
    }
  ]);

  assert.equal(runtime.rowChanges.length, 2);
  assert.equal(runtime.rowChanges[0].method, "inserted");
  assert.equal(runtime.rowChanges[0].nodes.length, 1);
  assert.equal(runtime.rowChanges[0].nodes[0], added);
  assert.equal(runtime.rowChanges[1].method, "removed");
  assert.equal(runtime.rowChanges[1].nodes.length, 1);
  assert.equal(runtime.rowChanges[1].nodes[0], removed);
});

test("content observer does not rescan the inbox for unrelated mutations", () => {
  const document = createDocument();
  let documentQueries = 0;
  const querySelectorAll = document.querySelectorAll.bind(document);
  document.querySelectorAll = (selector) => {
    documentQueries += 1;
    return querySelectorAll(selector);
  };
  const runtime = runContentScript(document);
  const queriesAfterStartup = documentQueries;

  runtime.observers[0].callback([{
    addedNodes: [new FakeElement("div")],
    removedNodes: []
  }]);

  assert.equal(documentQueries, queriesAfterStartup);
});

test("content observer ignores Gmail bottom-row replenishment after a row removal", () => {
  const document = createDocument();
  const firstRow = createMessageRow("old-1");
  const secondRow = createMessageRow("old-2");
  const removedRow = createMessageRow("old-3");
  document.body.appendChild(firstRow);
  document.body.appendChild(secondRow);
  document.body.appendChild(removedRow);

  const runtime = runContentScript(document);
  const replenishmentRow = createMessageRow("older-page-row");
  document.body.removeChild(removedRow);
  document.body.appendChild(replenishmentRow);

  runtime.observers[0].callback([
    {
      addedNodes: [replenishmentRow],
      removedNodes: [removedRow]
    }
  ]);

  assert.equal(runtime.rowChanges.length, 1);
  assert.equal(runtime.rowChanges[0].method, "removed");
  assert.equal(runtime.rowChanges[0].nodes[0], removedRow);
});

test("content observer still reports a row inserted ahead of the inbox baseline", () => {
  const document = createDocument();
  const firstRow = createMessageRow("old-1");
  const secondRow = createMessageRow("old-2");
  document.body.appendChild(firstRow);
  document.body.appendChild(secondRow);

  const runtime = runContentScript(document);
  const newRow = createMessageRow("new-1");
  document.body.prependChild(newRow);

  runtime.observers[0].callback([
    {
      addedNodes: [newRow],
      removedNodes: []
    }
  ]);

  assert.equal(runtime.rowChanges.length, 1);
  assert.equal(runtime.rowChanges[0].method, "inserted");
  assert.equal(runtime.rowChanges[0].nodes[0], newRow);
});

test("content observer watches Gmail row identity attributes", () => {
  const document = createDocument();
  const runtime = runContentScript(document);
  const identityNode = new FakeElement("div");
  identityNode.setAttribute("data-legacy-thread-id", "thread-updated");

  assert.equal(runtime.observers[0].options.attributes, true);
  assert.deepEqual(
    Array.from(runtime.observers[0].options.attributeFilter),
    ["data-legacy-thread-id", "data-legacy-message-id", "data-thread-id", "data-message-id"]
  );

  runtime.observers[0].callback([
    {
      type: "attributes",
      target: identityNode,
      attributeName: "data-legacy-thread-id",
      addedNodes: [],
      removedNodes: []
    }
  ]);

  assert.equal(runtime.rowChanges.length, 1);
  assert.equal(runtime.rowChanges[0].nodes.length, 1);
  assert.equal(runtime.rowChanges[0].nodes[0], identityNode);
});

const heldAttribute = "data-kosaji-inbox-guard-held-new-row";
const barSelector = '[data-kosaji-inbox-guard-new-row-bar="true"]';
const countSelector = '[data-kosaji-inbox-guard-new-row-count="true"]';
const loadSelector = '[data-kosaji-inbox-guard-load-new-rows="true"]';

function createInboxWithHold() {
  const document = createDocument();
  const list = document.body.appendChild(new FakeElement("tbody"));
  list.appendChild(createMessageRow("existing"));
  const runtime = runContentScript(document, {
    withChrome: true,
    getRowSignature: row => row.getAttribute("data-legacy-thread-id")
  });
  runtime.storageGets[0].callback({
    kosajiInboxGuardOptions: { enabled: true, holdNewRowsUntilLoaded: true }
  });
  const observe = mutation => runtime.observers[0].callback([mutation]);
  const insert = id => {
    const row = list.prependChild(createMessageRow(id));
    observe({ addedNodes: [row] });
    return row;
  };
  return { document, list, runtime, insert, observe };
}

test("removing held rows while Gmail replenishes the bottom keeps the Load count accurate", () => {
  const { document, list, insert, observe } = createInboxWithHold();
  const rows = [insert("first"), insert("second")];
  assert.equal(document.querySelector(countSelector).textContent, "2 new messages hidden");
  const replace = row => observe({
    removedNodes: [list.removeChild(row)],
    addedNodes: [list.appendChild(createMessageRow("bottom-" + row.getAttribute("data-legacy-thread-id")))]
  });
  replace(rows[0]);
  assert.equal(rows[0].getAttribute(heldAttribute), null);
  assert.equal(document.querySelector(countSelector).textContent, "1 new message hidden");
  replace(rows[1]);
  assert.equal(document.querySelector(barSelector), null);
});

test("a top insertion beyond the mutation scan limit still gets guarded and held", () => {
  for (const largeList of [false, true]) {
    const { list, runtime } = createInboxWithHold();
    const incoming = list.prependChild(createMessageRow("late"));
    const padding = Array(1000).fill({});
    runtime.observers[0].callback(largeList
      ? [{ addedNodes: [...padding, incoming] }]
      : [...padding, { addedNodes: [incoming] }]);
    assert.equal(incoming.getAttribute(heldAttribute), "true");
    assert.equal(runtime.rowChanges[0].method, "inserted");
    assert.equal(runtime.rowChanges[0].nodes.includes(incoming), true);
  }
});

test("a held row belongs to the original Gmail message and list only", () => {
  const { document, list, insert, observe } = createInboxWithHold();
  const first = insert("first");
  const second = insert("second");
  const change = { type: "attributes", target: first, attributeName: "data-legacy-thread-id" };
  observe(change);
  assert.equal(first.getAttribute(heldAttribute), "true");
  first.setAttribute("data-legacy-thread-id", "recycled");
  observe(change);
  assert.equal(first.getAttribute(heldAttribute), null);
  assert.equal(second.getAttribute(heldAttribute), "true");
  assert.equal(document.querySelector(countSelector).textContent, "1 new message hidden");
  const other = document.body.appendChild(new FakeElement("tbody"));
  other.appendChild(list.removeChild(second));
  observe({ addedNodes: [second], removedNodes: [second] });
  assert.equal(second.getAttribute(heldAttribute), null);
  assert.equal(document.querySelector(barSelector), null);
});

test("stale and copied hold attributes cannot hide messages outside the Load queue", () => {
  const previous = createDocument();
  const restored = previous.body.appendChild(createMessageRow("restored"));
  restored.setAttribute(heldAttribute, "true");
  runContentScript(previous);
  assert.equal(restored.getAttribute(heldAttribute), null);

  const { document, list, insert, observe } = createInboxWithHold();
  const held = insert("first");
  const clone = list.appendChild(createMessageRow("bottom"));
  clone.setAttribute(heldAttribute, "true");
  observe({ addedNodes: [clone] });
  assert.equal(clone.getAttribute(heldAttribute), null);
  assert.equal(held.getAttribute(heldAttribute), "true");
  const replacement = createMessageRow("first");
  replacement.setAttribute(heldAttribute, "true");
  list.removeChild(held);
  list.prependChild(replacement);
  observe({ addedNodes: [replacement], removedNodes: [held] });
  assert.equal(held.getAttribute(heldAttribute), null);
  assert.equal(replacement.getAttribute(heldAttribute), "true");
  assert.equal(document.querySelector(countSelector).textContent, "1 new message hidden");
  document.querySelector(loadSelector).listeners.click();
  assert.equal(replacement.getAttribute(heldAttribute), null);
});

test("the Gmail hold queue only uses its own Load button and leaves page markup untouched", () => {
  const { document, insert } = createInboxWithHold();
  const foreign = document.body.appendChild(new FakeElement("div"));
  foreign.setAttribute("data-kosaji-inbox-guard-new-row-bar", "true");
  const label = foreign.appendChild(new FakeElement("span"));
  label.setAttribute("data-kosaji-inbox-guard-new-row-count", "true");
  label.textContent = "Unrelated";
  const first = insert("first");
  const button = document.querySelector(loadSelector);
  assert.ok(button);
  assert.equal(label.textContent, "Unrelated");
  button.listeners.click();
  assert.equal(first.getAttribute(heldAttribute), null);
  assert.equal(foreign.isConnected, true);
  const second = insert("second");
  button.listeners.click();
  assert.equal(second.getAttribute(heldAttribute), "true");
  document.querySelector(loadSelector).listeners.click();
  assert.equal(second.getAttribute(heldAttribute), null);
});

test("held mail becomes visible if Gmail removes the Load controls", () => {
  for (const selector of [barSelector, loadSelector, countSelector]) {
    const { document, insert, observe, runtime } = createInboxWithHold();
    const first = insert("first");
    const bar = document.querySelector(barSelector);
    assert.equal(runtime.observers[0].target.contains(bar), true);
    const control = document.querySelector(selector);
    control.remove();
    observe({ removedNodes: [control] });
    assert.equal(first.getAttribute(heldAttribute), null);
    assert.equal(document.querySelector(barSelector), null);
    assert.equal(insert("second").getAttribute(heldAttribute), "true");
    assert.ok(document.querySelector(loadSelector));
  }
});

test("Load renews the row shift guard only for messages that become visible", () => {
  const { document, list, insert, runtime } = createInboxWithHold();
  const first = insert("first");
  const detached = insert("second");
  const hidden = insert("third");
  hidden.getClientRects = () => [];
  list.removeChild(detached);
  runtime.rowChanges.length = 0;
  document.querySelector(loadSelector).listeners.click();
  assert.equal(runtime.rowChanges.length, 1);
  assert.equal(runtime.rowChanges[0].method, "inserted");
  assert.deepEqual(Array.from(runtime.rowChanges[0].nodes), [first]);
  assert.equal(detached.getAttribute(heldAttribute), null);
  assert.equal(hidden.getAttribute(heldAttribute), null);
});

test("content holds newly inserted top inbox rows until load is clicked", () => {
  const document = createDocument();
  const firstRow = createMessageRow("old-1");
  const secondRow = createMessageRow("old-2");
  document.body.appendChild(firstRow);
  document.body.appendChild(secondRow);

  const runtime = runContentScript(document, { withChrome: true });

  runtime.storageGets[0].callback({
    kosajiInboxGuardOptions: {
      enabled: true,
      holdNewRowsUntilLoaded: true
    }
  });

  const newRow = createMessageRow("new-1");
  document.body.prependChild(newRow);
  runtime.observers[0].callback([
    {
      addedNodes: [newRow],
      removedNodes: []
    }
  ]);

  const bar = document.querySelector("[data-kosaji-inbox-guard-new-row-bar=\"true\"]");
  const loadButton = bar.querySelector("[data-kosaji-inbox-guard-load-new-rows=\"true\"]");

  assert.equal(newRow.getAttribute("data-kosaji-inbox-guard-held-new-row"), "true");
  assert.equal(bar.querySelector("[data-kosaji-inbox-guard-new-row-count=\"true\"]").textContent, "1 new message hidden");
  assert.equal(runtime.rowChanges.length, 1);

  loadButton.listeners.click({
    preventDefault() {}
  });

  assert.equal(newRow.getAttribute("data-kosaji-inbox-guard-held-new-row"), null);
  assert.equal(document.querySelector("[data-kosaji-inbox-guard-new-row-bar=\"true\"]"), null);
});

test("content holds a top insertion when Gmail also removes a bottom row", () => {
  const document = createDocument();
  const firstRow = createMessageRow("old-1");
  const secondRow = createMessageRow("old-2");
  const lastRow = createMessageRow("old-3");
  document.body.appendChild(firstRow);
  document.body.appendChild(secondRow);
  document.body.appendChild(lastRow);

  const runtime = runContentScript(document, { withChrome: true });

  runtime.storageGets[0].callback({
    kosajiInboxGuardOptions: {
      enabled: true,
      holdNewRowsUntilLoaded: true
    }
  });

  const newRow = createMessageRow("new-1");
  document.body.prependChild(newRow);
  document.body.removeChild(lastRow);
  runtime.observers[0].callback([
    {
      addedNodes: [newRow],
      removedNodes: [lastRow]
    }
  ]);

  const bar = document.querySelector("[data-kosaji-inbox-guard-new-row-bar=\"true\"]");

  assert.equal(newRow.getAttribute("data-kosaji-inbox-guard-held-new-row"), "true");
  assert.equal(bar.querySelector("[data-kosaji-inbox-guard-new-row-count=\"true\"]").textContent, "1 new message hidden");
});

test("content evaluates top insertions within their Gmail list container", () => {
  const document = createDocument();
  const earlierHiddenList = new FakeElement("tbody");
  const visibleList = new FakeElement("tbody");
  const hiddenRow = createMessageRow("hidden-old");
  const firstVisibleRow = createMessageRow("visible-old-1");
  const secondVisibleRow = createMessageRow("visible-old-2");

  hiddenRow.getClientRects = () => [];
  earlierHiddenList.getClientRects = () => [];
  firstVisibleRow.getClientRects = () => [{}];
  secondVisibleRow.getClientRects = () => [{}];
  visibleList.getClientRects = () => [{}];
  earlierHiddenList.appendChild(hiddenRow);
  visibleList.appendChild(firstVisibleRow);
  visibleList.appendChild(secondVisibleRow);
  document.body.appendChild(earlierHiddenList);
  document.body.appendChild(visibleList);

  const runtime = runContentScript(document, { withChrome: true });

  runtime.storageGets[0].callback({
    kosajiInboxGuardOptions: {
      enabled: true,
      holdNewRowsUntilLoaded: true
    }
  });

  const newVisibleRow = createMessageRow("visible-new");
  newVisibleRow.getClientRects = () => [{}];
  visibleList.prependChild(newVisibleRow);
  runtime.observers[0].callback([
    {
      addedNodes: [newVisibleRow],
      removedNodes: []
    }
  ]);

  assert.equal(newVisibleRow.getAttribute("data-kosaji-inbox-guard-held-new-row"), "true");
});

test("content does not hold rows inserted into a hidden Gmail category", () => {
  const document = createDocument();
  const hiddenList = new FakeElement("tbody");
  const hiddenOldRow = createMessageRow("hidden-old");
  hiddenOldRow.getClientRects = () => [];
  hiddenList.getClientRects = () => [];
  hiddenList.appendChild(hiddenOldRow);
  document.body.appendChild(hiddenList);

  const runtime = runContentScript(document, { withChrome: true });

  runtime.storageGets[0].callback({
    kosajiInboxGuardOptions: {
      enabled: true,
      holdNewRowsUntilLoaded: true
    }
  });

  const hiddenNewRow = createMessageRow("hidden-new");
  hiddenNewRow.getClientRects = () => [];
  hiddenList.prependChild(hiddenNewRow);
  runtime.observers[0].callback([
    {
      addedNodes: [hiddenNewRow],
      removedNodes: []
    }
  ]);

  assert.equal(hiddenNewRow.getAttribute("data-kosaji-inbox-guard-held-new-row"), null);
  assert.equal(document.querySelector("[data-kosaji-inbox-guard-new-row-bar=\"true\"]"), null);
});

test("the first visible Gmail row is the insertion boundary and hidden additions stay out of Load", () => {
  const document = createDocument();
  const hidden = document.body.appendChild(createMessageRow("hidden"));
  hidden.getClientRects = () => [];
  const visible = document.body.appendChild(createMessageRow("visible"));
  visible.getClientRects = () => [{}];
  const runtime = runContentScript(document, { withChrome: true });
  runtime.storageGets[0].callback({ kosajiInboxGuardOptions: { enabled: true, holdNewRowsUntilLoaded: true } });
  const incoming = createMessageRow("incoming");
  incoming.getClientRects = () => [{}];
  const collapsed = createMessageRow("collapsed");
  collapsed.getClientRects = () => [];
  const quoted = createMessageRow("quoted");
  quoted.closest = selector => selector.includes("blockquote") ? document.body : null;
  const addedNodes = [incoming, collapsed, quoted];
  document.body.removeChild(visible);
  for (const row of [...addedNodes, visible]) document.body.appendChild(row);
  runtime.observers[0].callback([{ addedNodes }]);
  assert.deepEqual(addedNodes.map(row => row.getAttribute(heldAttribute)), ["true", null, null]);
  assert.equal(document.querySelector(countSelector).textContent, "1 new message hidden");
  assert.deepEqual(Array.from(runtime.rowChanges[0].nodes), [incoming]);
});

test("content does not hold rows appended after the current inbox baseline", () => {
  const document = createDocument();
  const firstRow = createMessageRow("old-1");
  const secondRow = createMessageRow("old-2");
  document.body.appendChild(firstRow);
  document.body.appendChild(secondRow);

  const runtime = runContentScript(document, { withChrome: true });

  runtime.storageGets[0].callback({
    kosajiInboxGuardOptions: {
      enabled: true,
      holdNewRowsUntilLoaded: true
    }
  });

  const appendedRow = createMessageRow("older-page-row");
  document.body.appendChild(appendedRow);
  runtime.observers[0].callback([
    {
      addedNodes: [appendedRow],
      removedNodes: []
    }
  ]);

  assert.equal(appendedRow.getAttribute("data-kosaji-inbox-guard-held-new-row"), null);
  assert.equal(document.querySelector("[data-kosaji-inbox-guard-new-row-bar=\"true\"]"), null);
});

test("content releases held rows when the new-row hold setting is disabled", () => {
  const document = createDocument();
  const firstRow = createMessageRow("old-1");
  const secondRow = createMessageRow("old-2");
  document.body.appendChild(firstRow);
  document.body.appendChild(secondRow);

  const runtime = runContentScript(document, { withChrome: true });

  runtime.storageGets[0].callback({
    kosajiInboxGuardOptions: {
      enabled: true,
      holdNewRowsUntilLoaded: true
    }
  });

  const newRow = createMessageRow("new-1");
  document.body.prependChild(newRow);
  runtime.observers[0].callback([
    {
      addedNodes: [newRow],
      removedNodes: []
    }
  ]);

  assert.equal(newRow.getAttribute("data-kosaji-inbox-guard-held-new-row"), "true");

  runtime.storageChangeListeners[0]({
    kosajiInboxGuardOptions: {
      newValue: {
        enabled: true,
        holdNewRowsUntilLoaded: false
      }
    }
  }, "sync");

  assert.equal(newRow.getAttribute("data-kosaji-inbox-guard-held-new-row"), null);
  assert.equal(document.querySelector("[data-kosaji-inbox-guard-new-row-bar=\"true\"]"), null);
});

test("content observer falls back to the generic row-change hook for removals", () => {
  const document = createDocument();
  const runtime = runContentScript(document, { omitNoteRowsRemoved: true });
  const removed = new FakeElement("tr");

  runtime.observers[0].callback([
    {
      addedNodes: [],
      removedNodes: [removed]
    }
  ]);

  assert.equal(runtime.rowChanges.length, 1);
  assert.equal(runtime.rowChanges[0].method, "changed");
  assert.equal(runtime.rowChanges[0].nodes.length, 1);
  assert.equal(runtime.rowChanges[0].nodes[0], removed);
});

test("content observer ignores row-insertion notification failures", () => {
  const document = createDocument();
  const runtime = runContentScript(document, { throwOnNoteRowsInserted: true });
  const added = new FakeElement("tr");

  assert.doesNotThrow(() => {
    runtime.observers[0].callback([
      {
        addedNodes: [added],
        removedNodes: []
      }
    ]);
  });

  assert.deepEqual(runtime.rowChanges, []);
  assert.equal(typeof document.listeners.click.callback, "function");
});

test("content observer falls back to the legacy row-insertion hook", () => {
  const document = createDocument();
  const runtime = runContentScript(document, {
    omitNoteRowsChanged: true,
    omitNoteRowsRemoved: true
  });
  const removed = new FakeElement("tr");

  runtime.observers[0].callback([
    {
      addedNodes: [],
      removedNodes: [removed]
    }
  ]);

  assert.equal(runtime.rowChanges.length, 1);
  assert.equal(runtime.rowChanges[0].method, "inserted");
  assert.equal(runtime.rowChanges[0].nodes[0], removed);
});

test("content script reports limited status after observer body retries are exhausted", () => {
  const document = createDocument();
  document.body = null;

  const runtime = runContentScript(document);

  for (let index = 0; index < 200; index += 1) {
    runtime.timers[index].callback();
  }

  assert.equal(runtime.timers.length, 200);
  assert.equal(runtime.observers.length, 0);
  assert.equal(document.documentElement.getAttribute("data-kosaji-inbox-guard-status"), "limited");
  assert.equal(
    document.querySelector("[data-kosaji-inbox-guard-activity-indicator=\"true\"]").textContent,
    "Inbox guard limited"
  );
});

test("content notice explains the new-mail pointer movement guard", () => {
  const document = createDocument();
  const runtime = runContentScript(document);

  runtime.capturedConfig.onBlocked({ reason: "pointer-not-moved-after-insertion" });

  assert.equal(
    document.querySelector("[data-kosaji-inbox-guard-toast=\"true\"]").textContent,
    "Kosaji: the pointer has not moved since new mail arrived, so delete was cancelled."
  );
});

test("content notice explains stale or unmatched delete clicks", () => {
  const document = createDocument();
  const runtime = runContentScript(document);

  runtime.capturedConfig.onBlocked({ reason: "missing-pointer-intent" });
  assert.equal(
    document.querySelector("[data-kosaji-inbox-guard-toast=\"true\"]").textContent,
    "Kosaji: delete was not matched to a fresh click, so it was cancelled."
  );

  runtime.capturedConfig.onBlocked({ reason: "stale-pointer-intent" });
  assert.equal(
    document.querySelector("[data-kosaji-inbox-guard-toast=\"true\"]").textContent,
    "Kosaji: the delete click was too old, so it was cancelled."
  );
});

test("content notice explains confirmation failures", () => {
  const document = createDocument();
  const runtime = runContentScript(document);

  runtime.capturedConfig.onBlocked({ reason: "confirmation-error" });

  assert.equal(
    document.querySelector("[data-kosaji-inbox-guard-toast=\"true\"]").textContent,
    "Kosaji: confirmation could not be completed, so delete was cancelled."
  );
});

test("content notice uses archive-specific wording", () => {
  const document = createDocument();
  const runtime = runContentScript(document);

  runtime.capturedConfig.onBlocked({
    actionType: "archive",
    reason: "recent-row-list-change"
  });

  assert.equal(
    document.querySelector("[data-kosaji-inbox-guard-toast=\"true\"]").textContent,
    "Kosaji: inbox updated just now, so archive was cancelled."
  );

  runtime.capturedConfig.onBlocked({
    actionType: "archive",
    reason: "second-click-required"
  });

  assert.equal(
    document.querySelector("[data-kosaji-inbox-guard-toast=\"true\"]").textContent,
    "Kosaji: click archive again to confirm this row."
  );
});

test("content confirm message uses readable labels for one or many reasons", () => {
  const document = createDocument();
  const runtime = runContentScript(document);
  assert.equal(runtime.capturedConfig.confirmDelete({
    reasons: ["list-delete"],
    metadata: { sender: "person@example.com", subject: "Quarterly review" },
    rowText: "Sender Subject"
  }), true);

  assert.match(runtime.confirmMessages.at(-1), /Reason:\n- Deleting from the message list without opening the email/);
  assert.match(runtime.confirmMessages.at(-1), /Sender: person@example\.com\nSubject: Quarterly review/);
  assert.doesNotMatch(runtime.confirmMessages.at(-1), /list-delete/);

  assert.equal(runtime.capturedConfig.confirmDelete({
    reasons: ["unread", "rapid-delete"],
    metadata: {},
    rowText: ""
  }), true);

  assert.match(runtime.confirmMessages.at(-1), /Reasons:\n- The email appears to be unread\n- Several emails were deleted in a short time/);
  assert.doesNotMatch(runtime.confirmMessages.at(-1), /rapid-delete/);

  assert.equal(runtime.capturedConfig.confirmDelete({
    actionType: "archive",
    reasons: ["list-delete", "rapid-delete"],
    metadata: {},
    rowText: "Archive target"
  }), true);

  assert.match(runtime.confirmMessages.at(-1), /Confirm archive for this Gmail row\?/);
  assert.match(
    runtime.confirmMessages.at(-1),
    /Archiving from the message list without opening the email/
  );
  assert.match(runtime.confirmMessages.at(-1), /Several protected row actions happened in a short time/);

  assert.equal(runtime.capturedConfig.confirmDelete({
    reasons: ["attachment"],
    metadata: { subject: "  Budget\n\n  draft   " },
    rowText: "  Sender\nBudget draft  "
  }), true);

  assert.match(runtime.confirmMessages.at(-1), /- The email appears to have an attachment\n\nSubject: Budget draft\n\nRow: Sender Budget draft/);

  assert.equal(runtime.capturedConfig.confirmDelete({
    reasons: ["protected-sender"],
    metadata: { subject: "S".repeat(181) },
    rowText: ""
  }), true);

  assert.match(runtime.confirmMessages.at(-1), new RegExp(`Subject: ${"S".repeat(177)}\\.\\.\\.`));

  const emojiSubject = `${"A".repeat(176)}\u{1f642}tail`;

  assert.equal(runtime.capturedConfig.confirmDelete({
    reasons: ["list-delete"],
    metadata: { subject: emojiSubject },
    rowText: ""
  }), true);

  assert.match(runtime.confirmMessages.at(-1), new RegExp(`Subject: ${"A".repeat(176)}\u{1f642}\\.\\.\\.`));
  assert.doesNotMatch(runtime.confirmMessages.at(-1), /\ud83d\.\.\./);
  assert.doesNotMatch(runtime.confirmMessages.at(-1), /tail/);

});

test("content confirm message bounds long display values while preserving tail text", () => {
  const document = createDocument();
  const runtime = runContentScript(document);
  const hiddenPrefix = " ".repeat(5000);

  assert.equal(runtime.capturedConfig.confirmDelete({
    reasons: [`${hiddenPrefix}custom tail risk`],
    metadata: {
      sender: `${hiddenPrefix}tail-sender@example.com`,
      subject: `${hiddenPrefix}Visible tail subject`
    },
    rowText: `${hiddenPrefix}Visible tail row`
  }), true);

  const message = runtime.confirmMessages.at(-1);

  assert.match(message, /- custom tail risk/);
  assert.match(message, /Sender: tail-sender@example\.com/);
  assert.match(message, /Subject: Visible tail subject/);
  assert.match(message, /Row: Visible tail row/);
});

test("content confirm message deduplicates repeated formatted reasons", () => {
  const document = createDocument();
  const runtime = runContentScript(document);

  assert.equal(runtime.capturedConfig.confirmDelete({
    reasons: ["unread", "unread", " custom\nrisk ", "custom risk"],
    metadata: {},
    rowText: ""
  }), true);

  const message = runtime.confirmMessages.at(-1);

  assert.equal(Array.from(message.matchAll(/- The email appears to be unread/g)).length, 1);
  assert.equal(Array.from(message.matchAll(/- custom risk/g)).length, 1);
});
