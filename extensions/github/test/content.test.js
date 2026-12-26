const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");

test("content loader repeats a reused Load more control and ignores the hidden-item label", () => {
  let now = 1000;
  let nextTimerId = 1;
  let loadClicks = 0;
  let labelClicks = 0;
  let activeButtons = [];
  const timers = [];
  const attributes = new Map();

  const hiddenLabel = {
    disabled: false,
    click() {
      labelClicks += 1;
    },
    getAttribute() {
      return null;
    },
    matches() {
      return false;
    }
  };
  const loadButton = {
    disabled: false,
    click() {
      loadClicks += 1;
      if (loadClicks >= 2) {
        activeButtons = [hiddenLabel];
      }
    },
    getAttribute() {
      return null;
    },
    matches(selector) {
      return selector.includes("ajax-pagination-btn:not(.color-fg-muted)");
    }
  };
  activeButtons = [hiddenLabel, loadButton];

  const context = {
    Date: { now: () => now },
    MutationObserver: class {
      observe() {}
    },
    addEventListener() {},
    chrome: {
      runtime: { lastError: null },
      storage: {
        onChanged: { addListener() {} },
        sync: {
          get(_key, callback) {
            callback({
              kosajiGithubSettings: {
                timelineLoaderEnabled: true,
                loadDelayMs: 250,
                autoExpandItemLimit: 200,
                manualBatchSize: 50
              }
            });
          }
        }
      }
    },
    clearTimeout(timerId) {
      const timer = timers.find((entry) => entry.id === timerId);
      if (timer) {
        timer.cancelled = true;
      }
    },
    document: {
      documentElement: {
        setAttribute(name, value) {
          attributes.set(name, value);
        }
      },
      querySelectorAll(selector) {
        return activeButtons.filter((button) => button.matches(selector));
      }
    },
    location: {
      href: "https://github.com/owner/repo/issues/1",
      pathname: "/owner/repo/issues/1"
    },
    setTimeout(callback, delay) {
      const timer = { callback, cancelled: false, delay, id: nextTimerId };
      nextTimerId += 1;
      timers.push(timer);
      return timer.id;
    }
  };

  vm.createContext(context);
  runSource("src/settings.js", context);
  runSource("src/timeline-core.js", context);
  runSource("src/content.js", context);

  for (let index = 0; index < 8 && timers.length; index += 1) {
    const timer = timers.shift();
    if (!timer.cancelled) {
      now += timer.delay;
      timer.callback();
    }
  }

  assert.equal(loadClicks, 2);
  assert.equal(labelClicks, 0);
  assert.equal(attributes.get("data-kosaji-timeline-loader"), "complete");
  assert.equal(attributes.get("data-kosaji-timeline-load-count"), "2");
});

test("GitHub DOM updates preempt the stalled-load retry timer", () => {
  let now = 1000;
  let nextTimerId = 1;
  let observerCallback = null;
  let observedTarget = null;
  const clickTimes = [];
  const timers = [];

  const loadButton = {
    disabled: false,
    isConnected: true,
    click() {
      clickTimes.push(now);
    },
    getAttribute() {
      return null;
    },
    matches(selector) {
      return selector.includes("ajax-pagination-btn:not(.color-fg-muted)");
    }
  };

  const context = {
    Date: { now: () => now },
    MutationObserver: class {
      constructor(callback) {
        observerCallback = callback;
      }

      observe(target) {
        observedTarget = target;
      }
    },
    addEventListener() {},
    chrome: {
      runtime: { lastError: null },
      storage: {
        onChanged: { addListener() {} },
        sync: {
          get(_key, callback) {
            callback({
              kosajiGithubSettings: {
                timelineLoaderEnabled: true,
                loadDelayMs: 2000,
                autoExpandItemLimit: 200,
                manualBatchSize: 50
              }
            });
          }
        }
      }
    },
    clearTimeout(timerId) {
      const timer = timers.find((entry) => entry.id === timerId);
      if (timer) {
        timer.cancelled = true;
      }
    },
    document: {
      documentElement: { setAttribute() {} },
      querySelectorAll(selector) {
        return loadButton.matches(selector) ? [loadButton] : [];
      }
    },
    location: {
      href: "https://github.com/owner/repo/issues/9",
      pathname: "/owner/repo/issues/9"
    },
    setTimeout(callback, delay) {
      const timer = { callback, cancelled: false, delay, id: nextTimerId };
      nextTimerId += 1;
      timers.push(timer);
      return timer.id;
    }
  };

  function runNextTimer() {
    while (timers.length) {
      const timer = timers.shift();
      if (!timer.cancelled) {
        now += timer.delay;
        timer.callback();
        return;
      }
    }
  }

  vm.createContext(context);
  runSource("src/settings.js", context);
  runSource("src/timeline-core.js", context);
  runSource("src/content.js", context);

  assert.equal(observedTarget, context.document);
  runNextTimer();
  assert.deepEqual(clickTimes, [1000]);

  loadButton.disabled = true;
  observerCallback([{ target: loadButton }]);
  runNextTimer();

  loadButton.disabled = false;
  observerCallback([{ target: loadButton }]);
  runNextTimer();

  assert.deepEqual(clickTimes, [1000, 1000]);
});

test("an idle scan queries load buttons once and ignores unrelated mutations", () => {
  let observerCallback;
  let loadButtonQueries = 0;
  let nextTimerId = 1;
  const timers = [];
  const context = {
    MutationObserver: class {
      constructor(callback) {
        observerCallback = callback;
      }
      observe() {}
    },
    addEventListener() {},
    chrome: {
      runtime: { lastError: null },
      storage: {
        onChanged: { addListener() {} },
        sync: {
          get(_key, callback) {
            callback({
              kosajiGithubSettings: {
                timelineLoaderEnabled: false,
                autoScrollToLatestEnabled: false
              }
            });
          }
        }
      }
    },
    clearTimeout() {},
    document: {
      documentElement: { setAttribute() {} },
      querySelectorAll(selector) {
        if (selector.includes("issue-timeline-load-more")) loadButtonQueries += 1;
        return [];
      }
    },
    location: {
      hash: "",
      href: "https://github.com/owner/repo/issues/12",
      pathname: "/owner/repo/issues/12"
    },
    setTimeout(callback, delay) {
      timers.push({ callback, delay, id: nextTimerId });
      nextTimerId += 1;
      return nextTimerId - 1;
    }
  };

  vm.createContext(context);
  runSource("src/settings.js", context);
  runSource("src/timeline-core.js", context);
  runSource("src/content.js", context);

  timers.shift().callback();
  assert.equal(loadButtonQueries, 1);
  const timerCount = timers.length;
  let subtreeQueries = 0;
  const unrelated = {
    nodeType: 1,
    matches() { return false; },
    querySelector() { subtreeQueries += 1; return null; }
  };
  let childQueries = 0;
  const child = {
    parentNode: unrelated,
    matches() { return false; },
    querySelector() { childQueries += 1; return null; }
  };
  const record = { target: unrelated, addedNodes: [child], removedNodes: [] };
  observerCallback([record, record]);
  assert.equal(subtreeQueries, 1);
  assert.equal(childQueries, 0);
  assert.equal(timers.length, timerCount);
  assert.equal(loadButtonQueries, 1);
  child.parentNode = null;
  observerCallback([record, { ...record, removedNodes: [{ matches: () => true }] }]);
  assert.equal(subtreeQueries, 2);
  assert.ok(childQueries > 0);
  assert.equal(timers.length, timerCount + 1);
  timers.shift().callback();
  // A large GitHub render can add the pagination control after many unrelated changes.
  const pagination = { matches() { return true; } };
  observerCallback([...Array(200).fill(record), { target: pagination }]);
  assert.equal(timers.length, 1);
  timers.shift().callback();
  observerCallback([{ target: unrelated, removedNodes: [...Array(200).fill(child), pagination] }]);
  assert.equal(timers.length, 1);
});

test("content loader pauses after the configured number of timeline items", () => {
  let now = 1000;
  let nextTimerId = 1;
  let loadClicks = 0;
  let remainingItems = 150;
  const events = [];
  const timers = [];
  const attributes = new Map();

  const remainingLabel = {
    get textContent() {
      return `${remainingItems} remaining items`;
    }
  };
  const loadButton = {
    disabled: false,
    click() {
      events.push("expand");
      loadClicks += 1;
      remainingItems = Math.max(0, remainingItems - 50);
    },
    getAttribute(name) {
      if (name === "data-testid") {
        return "issue-timeline-load-more-load-top";
      }
      return null;
    },
    matches(selector) {
      return selector.includes('data-testid^="issue-timeline-load-more-"');
    }
  };
  const latestComment = {
    scrollIntoView(options) {
      events.push(`scroll:${options.behavior}`);
    }
  };

  const context = {
    Date: { now: () => now },
    MutationObserver: class {
      observe() {}
    },
    addEventListener() {},
    chrome: {
      runtime: { lastError: null },
      storage: {
        onChanged: { addListener() {} },
        sync: {
          get(_key, callback) {
            callback({
              kosajiGithubSettings: {
                timelineLoaderEnabled: true,
                autoScrollToLatestEnabled: true,
                loadDelayMs: 250,
                autoExpandItemLimit: 100,
                manualBatchSize: 50
              }
            });
          }
        }
      }
    },
    clearTimeout(timerId) {
      const timer = timers.find((entry) => entry.id === timerId);
      if (timer) {
        timer.cancelled = true;
      }
    },
    document: {
      documentElement: {
        setAttribute(name, value) {
          attributes.set(name, value);
        }
      },
      querySelectorAll(selector) {
        if (selector === '[id^="issuecomment-"]') {
          return [latestComment];
        }
        if (selector.includes('[role="heading"]')) {
          return [remainingLabel];
        }
        return [loadButton];
      }
    },
    location: {
      href: "https://github.com/owner/repo/issues/1000",
      pathname: "/owner/repo/issues/1000"
    },
    setTimeout(callback, delay) {
      const timer = { callback, cancelled: false, delay, id: nextTimerId };
      nextTimerId += 1;
      timers.push(timer);
      return timer.id;
    }
  };

  vm.createContext(context);
  runSource("src/settings.js", context);
  runSource("src/timeline-core.js", context);
  runSource("src/content.js", context);

  for (let index = 0; index < 8 && timers.length; index += 1) {
    const timer = timers.shift();
    if (!timer.cancelled) {
      now += timer.delay;
      timer.callback();
    }
  }

  assert.equal(loadClicks, 2);
  assert.deepEqual(events, ["expand", "expand", "scroll:instant"]);
  assert.equal(remainingItems, 50);
  assert.equal(attributes.get("data-kosaji-timeline-loader"), "limit-reached");
  assert.equal(attributes.get("data-kosaji-timeline-item-count"), "100");
});

function timelineFixture({ count = 100, settings = {}, onLoad, conflict } = {}) {
  let now = 1000;
  let storageChanged;
  let nextTimerId = 1;
  let loadClicks = 0;
  let remainingItems = count;
  let insertedPanel = null;
  let observerCallback = null;
  let activeLoadButton = null;
  const attributes = new Map();
  const createdElements = [];
  const statusHistory = [];
  const timers = [];
  const navigation = {};

  function queueTimer(callback, delay) {
    const timer = {
      callback,
      cancelled: false,
      id: nextTimerId,
      runAt: now + delay
    };
    nextTimerId += 1;
    timers.push(timer);
    return timer.id;
  }

  function createElement(tagName) {
    const element = {
      children: [],
      className: "",
      disabled: false,
      isConnected: true,
      listeners: {},
      tagName: String(tagName).toUpperCase(),
      textContent: "",
      focus() { context.document.activeElement = this; },
      reportValidity() {
        const n = Number(this.value);
        this.invalid = this.value === "" ? this.required
          : n < Number(this.min) || n > Number(this.max) || n % Number(this.step) !== 0;
        return !this.invalid;
      },
      addEventListener(name, callback) {
        this.listeners[name] = callback;
      },
      appendChild(child) {
        this.children.push(child);
        child.parentElement = this;
        return child;
      },
      contains(child) {
        return child === this || this.children.some(item => item.contains(child));
      },
      remove() {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter(child => child !== this);
        }
        this.isConnected = false;
      },
      setAttribute(name, value) {
        this[name] = String(value);
      }
    };
    createdElements.push(element);
    return element;
  }

  const remainingLabel = {
    get textContent() {
      return `${remainingItems} remaining items`;
    }
  };
  const loadButtonParent = {
    insertAdjacentElement(_position, element) {
      insertedPanel = element;
    }
  };

  function createLoadButton() {
    return {
      disabled: false,
      isConnected: true,
      parentElement: loadButtonParent,
      click() {
        loadClicks += 1;
        if (onLoad) return onLoad(this);
        remainingItems = Math.max(0, remainingItems - 50);
        this.isConnected = false;
        activeLoadButton = null;
        queueTimer(() => observerCallback([{ target: loadButtonParent, removedNodes: [this] }]), 0);
        if (remainingItems > 0) {
          queueTimer(() => {
            activeLoadButton = createLoadButton();
            observerCallback([{ target: loadButtonParent, addedNodes: [activeLoadButton] }]);
          }, 100);
        }
      },
      getAttribute(name) {
        return name === "data-testid" ? "issue-timeline-load-more-load-top" : null;
      },
      matches(selector) {
        return selector.includes('button[data-testid^="issue-timeline-load-more-"]');
      }
    };
  }

  activeLoadButton = createLoadButton();

  const context = {
    Date: { now: () => now },
    MutationObserver: class {
      constructor(callback) {
        observerCallback = callback;
      }

      observe() {}
    },
    addEventListener(name, fn) { navigation[name] = fn; },
    chrome: {
      runtime: { lastError: null },
      storage: {
        onChanged: { addListener(listener) { storageChanged = listener; } },
        sync: {
          get(_key, callback) {
            callback({ kosajiGithubSettings: settings });
          }
        }
      }
    },
    clearTimeout(timerId) {
      const timer = timers.find((entry) => entry.id === timerId);
      if (timer) {
        timer.cancelled = true;
      }
    },
    document: {
      createElement,
      documentElement: {
        setAttribute(name, value) {
          attributes.set(name, value);
          if (name === "data-kosaji-timeline-loader") {
            statusHistory.push(value);
          }
        }
      },
      getElementById(id) {
        if (conflict?.id === id) return conflict;
        return insertedPanel && insertedPanel.isConnected && insertedPanel.id === id
          ? insertedPanel
          : null;
      },
      querySelector() {
        return null;
      },
      querySelectorAll(selector) {
        if (!selector.includes("issue-timeline-load-more")) return [];
        const showCount = remainingItems > 0 || (remainingItems === 0 && activeLoadButton);
        return [showCount && remainingLabel, activeLoadButton].filter(Boolean);
      }
    },
    location: {
      hash: "",
      href: "https://github.com/owner/repo/issues/11",
      pathname: "/owner/repo/issues/11"
    },
    setTimeout(callback, delay) {
      return queueTimer(callback, delay);
    }
  };

  function runNextTimer() {
    const activeTimers = timers.filter((timer) => !timer.cancelled);
    if (!activeTimers.length) {
      return false;
    }
    activeTimers.sort((left, right) => left.runAt - right.runAt || left.id - right.id);
    const timer = activeTimers[0];
    timers.splice(timers.indexOf(timer), 1);
    now = Math.max(now, timer.runAt);
    timer.callback();
    return true;
  }

  vm.createContext(context);
  runSource("src/settings.js", context);
  runSource("src/timeline-core.js", context);
  runSource("src/content.js", context);

  assert.equal(runNextTimer(), true);
  return {
    attributes, statusHistory, runNextTimer, navigation, location: context.location,
    sleep(ms) { now += ms; },
    updateSettings(values) {
      Object.assign(settings, values);
      storageChanged({ kosajiGithubSettings: { newValue: settings } }, "sync");
    },
    interruptSettings(mode) {
      const sync = context.chrome.storage.sync;
      const get = sync.get;
      let finish;
      sync.get = (_key, callback) => {
        if (mode === "throw") throw new Error("storage failed");
        if (mode === "empty") return callback(null);
        if (mode === "array") return callback([]);
        if (mode === "error") {
          context.chrome.runtime.lastError = { message: "storage failed" };
          callback();
          context.chrome.runtime.lastError = null;
        } else {
          finish = values => callback({ kosajiGithubSettings: values });
        }
      };
      this.updateSettings({});
      sync.get = get;
      return finish;
    },
    editBatch(value) {
      this.batch.value = value;
      this.batch.listeners.input?.({ isTrusted: true });
    },
    get loadClicks() { return loadClicks; },
    get remainingItems() { return remainingItems; },
    set remainingItems(value) { remainingItems = value; },
    notify(target = activeLoadButton) { observerCallback([{ target }]); },
    get elapsed() { return now - 1000; },
    get loadButton() { return activeLoadButton; },
    get panel() { return insertedPanel; },
    get focus() { return context.document.activeElement; },
    get batch() { return createdElements.findLast(element => element.tagName === "INPUT"); },
    get top() { return createdElements.findLast(element => element.textContent === "Expand from top"); },
    get stop() { return createdElements.findLast(element => element.textContent === "Stop expanding"); },
    get all() { return createdElements.findLast(element => element.textContent === "Expand all remaining"); },
    get status() { return createdElements.findLast(element => element.role === "status")?.textContent; },
    drain(limit = 16) {
      for (let i = 0; i < limit; i += 1) if (!runNextTimer()) return;
      assert.fail("Timeline did not stop within the expected number of callbacks");
    }
  };
}

test("disabled automatic loading keeps manual controls working across Load more replacements", () => {
  const ui = timelineFixture();
  const { attributes, statusHistory, all: expandAllButton } = ui;
  assert.equal(ui.loadClicks, 0);
  assert.ok(ui.panel);
  assert.equal(attributes.get("data-kosaji-timeline-loader"), "disabled");

  assert.ok(expandAllButton);
  assert.equal(expandAllButton.disabled, false);
  expandAllButton.listeners.click({ isTrusted: true });
  ui.drain();
  assert.equal(ui.loadClicks, 2);
  assert.equal(ui.remainingItems, 0);
  assert.equal(statusHistory.includes("waiting"), true);
  assert.equal(expandAllButton.disabled, true);
  assert.equal(attributes.get("data-kosaji-timeline-loader"), "disabled");
});

test("manual timeline expansion accepts only user activation on the current panel", () => {
  const ui = timelineFixture();
  ui.all.listeners.click({ isTrusted: false });
  ui.drain();
  assert.equal(ui.loadClicks, 0);
  const old = ui.all;
  ui.panel.remove();
  old.listeners.click({ isTrusted: true });
  ui.drain();
  assert.equal(ui.loadClicks, 0);
  ui.location.href = "https://github.com/owner/repo/issues/12";
  ui.location.pathname = "/owner/repo/issues/12";
  ui.navigation["turbo:load"]();
  ui.drain();
  assert.notEqual(ui.all, old);
  old.listeners.click({ isTrusted: true });
  ui.drain();
  assert.equal(ui.loadClicks, 0);
  ui.all.listeners.click({ isTrusted: true });
  ui.drain();
  assert.equal(ui.loadClicks, 2);
});

test("only a valid manual count starts a directional batch and Expand all ignores the count", () => {
  const ui = timelineFixture({ count: 250 });
  for (const value of ["", "0", "-1", "1.5", "5001"]) {
    ui.batch.value = value;
    ui.top.listeners.click({ isTrusted: true });
    ui.drain();
    assert.equal(ui.loadClicks, 0, value);
    assert.equal(ui.batch.invalid, true);
    assert.equal(ui.batch.disabled, false);
    assert.equal(ui.batch.value, value);
  }
  ui.batch.max = "9000";
  ui.top.listeners.click({ isTrusted: true });
  ui.drain();
  assert.equal(ui.loadClicks, 0, "page edits to the input limits cannot raise the batch cap");
  ui.batch.max = "5000";
  ui.batch.value = "51";
  ui.top.listeners.click({ isTrusted: true });
  ui.drain();
  assert.equal(ui.loadClicks, 2);
  assert.equal(ui.batch.invalid, false);
  assert.equal(ui.batch.disabled, false);
  ui.batch.value = "";
  ui.all.listeners.click({ isTrusted: true });
  ui.drain(32);
  assert.equal(ui.remainingItems, 0);
});

test("conversation-specific batch edits survive sync and panel replacement but not navigation", () => {
  const ui = timelineFixture({ count: 350 });
  ui.updateSettings({ manualBatchSize: 25 });
  ui.drain();
  assert.equal(ui.batch.value, "25");
  ui.editBatch("");
  ui.updateSettings({ loadDelayMs: 500 });
  ui.drain();
  assert.equal(ui.batch.value, "", "allow an unfinished edit");
  ui.editBatch("105");
  ui.updateSettings({ manualBatchSize: 75 });
  ui.drain();
  assert.equal(ui.batch.value, "105");
  const previous = ui.batch;
  ui.panel.remove();
  ui.notify();
  ui.drain();
  assert.notEqual(ui.batch, previous);
  assert.equal(ui.batch.value, "105");
  ui.top.listeners.click({ isTrusted: true });
  ui.drain(32);
  assert.equal(ui.loadClicks, 3);
  ui.location.href += "#issuecomment-888";
  ui.navigation.hashchange();
  ui.drain();
  assert.equal(ui.batch.value, "105");
  ui.location.pathname = "/owner/repo/issues/99";
  ui.location.href = "https://github.com" + ui.location.pathname;
  ui.navigation.popstate();
  ui.drain();
  assert.equal(ui.batch.value, "75");
});

test("a matching page ID belongs to GitHub and must not be removed or reused", () => {
  const conflict = { id: "kosaji-timeline-controls", remove() { this.removed = true; } };
  const ui = timelineFixture({ conflict });
  assert.equal(conflict.removed, undefined);
  assert.notEqual(ui.panel.id, conflict.id);
  assert.equal(ui.panel.className, "kosaji-timeline-controls");
  ui.all.listeners.click({ isTrusted: true });
  ui.drain();
  assert.equal(ui.remainingItems, 0);
});

test("partial timeline controls are replaced before any stale button can use a detached count", () => {
  for (const damaged of ["batch", "top", "all", "panel"]) {
    const ui = timelineFixture();
    const old = ui.panel, expand = ui.top;
    ui.editBatch("23");
    const target = ui[damaged].parentElement || {};
    ui[damaged].remove();
    ui.notify(target);
    expand.listeners.click({ isTrusted: true });
    ui.drain();
    assert.equal(ui.loadClicks, 0, damaged);
    assert.notEqual(old, ui.panel, damaged);
    assert.equal(old.isConnected, false);
    assert.equal(ui.batch.value, "23");
    ui.top.listeners.click({ isTrusted: true });
    ui.drain();
    assert.equal(ui.loadClicks, 1);
  }
});

test("Stop expanding cancels further loads across delayed replacements, sync and comment links", () => {
  const ui = timelineFixture({ count: 450 });
  assert.equal(ui.stop.hidden, true);
  ui.all.listeners.click({ isTrusted: true });
  assert.equal(ui.stop.hidden, false);
  assert.equal(ui.stop.disabled, false);
  ui.stop.listeners.click({ isTrusted: false });
  ui.runNextTimer();
  assert.equal(ui.loadClicks, 1);
  const old = ui.stop;
  ui.stop.listeners.click({ isTrusted: true });
  ui.drain();
  assert.equal(ui.loadClicks, 1);
  assert.equal(ui.stop.hidden, true);
  assert.equal(ui.all.disabled, false);
  assert.match(ui.status, /Expansion stopped/);
  ui.updateSettings({ loadDelayMs: 1000 });
  ui.location.href += "#discussion";
  ui.navigation.hashchange();
  ui.panel.remove();
  ui.notify();
  ui.drain();
  assert.equal(ui.loadClicks, 1);
  assert.match(ui.status, /Expansion stopped/);
  ui.editBatch("75");
  ui.top.listeners.click({ isTrusted: true });
  old.listeners.click({ isTrusted: true });
  ui.drain(32);
  assert.equal(ui.loadClicks, 3);
  assert.match(ui.status, /requested batch/);
  assert.equal(ui.stop.hidden, true);
});

test("manual timeline actions keep keyboard focus usable without taking it away from another control", () => {
  for (const action of ["stop", "finish", "leave"]) {
    const ui = timelineFixture({ count: 150 });
    ui.all.focus();
    ui.all.listeners.click({ isTrusted: true });
    assert.equal(ui.focus, ui.stop);
    if (action === "stop") ui.stop.listeners.click({ isTrusted: true });
    if (action === "leave") ui.panel.focus();
    ui.drain(24);
    assert.equal(ui.stop.hidden, true);
    if (action === "leave") assert.equal(ui.focus, ui.panel);
    else {
      assert.equal(ui.focus.role, "status");
      assert.equal(ui.focus.tabIndex, -1);
      assert.equal(ui.focus.textContent, ui.status);
    }
  }
});

test("a stop before the first manual load prevents a queued click even after the automatic limit rises", () => {
  const ui = timelineFixture({ count: 300, settings: { timelineLoaderEnabled: true, autoExpandItemLimit: 50 } });
  ui.drain();
  assert.equal(ui.loadClicks, 1);
  ui.top.listeners.click({ isTrusted: true });
  ui.stop.listeners.click({ isTrusted: true });
  ui.updateSettings({ autoExpandItemLimit: 500 });
  ui.drain();
  assert.equal(ui.loadClicks, 1);
  assert.equal(ui.top.disabled, false);
  ui.location.href = "https://github.com/owner/repo/issues/12";
  ui.location.pathname = "/owner/repo/issues/12";
  ui.navigation.popstate();
  ui.drain(48);
  assert.equal(ui.remainingItems, 0);
});

test("a synced automatic loader toggle cannot restart a manually stopped conversation", () => {
  const ui = timelineFixture({ count: 400 });
  ui.all.listeners.click({ isTrusted: true });
  ui.runNextTimer();
  ui.stop.listeners.click({ isTrusted: true });
  ui.updateSettings({ timelineLoaderEnabled: true, autoExpandItemLimit: 300 });
  ui.drain(40);
  assert.equal(ui.loadClicks, 1);
  assert.match(ui.status, /Expansion stopped/);
  ui.top.listeners.click({ isTrusted: true });
  ui.drain(40);
  assert.equal(ui.loadClicks, 2);
  assert.match(ui.status, /requested batch/);
});

test("unrelated updates after a manual batch cannot spend a newly synced automatic allowance", () => {
  const ui = timelineFixture({ count: 400 });
  ui.top.listeners.click({ isTrusted: true });
  ui.updateSettings({ timelineLoaderEnabled: true, autoExpandItemLimit: 300 });
  ui.drain(32);
  assert.equal(ui.loadClicks, 1);
  assert.match(ui.status, /requested batch/);
  ui.notify();
  ui.drain(40);
  ui.updateSettings({ manualBatchSize: 60 });
  ui.drain(40);
  assert.equal(ui.loadClicks, 1);
  assert.match(ui.status, /requested batch/);
  ui.updateSettings({ autoExpandItemLimit: 150 });
  ui.drain(40);
  assert.equal(ui.loadClicks, 3);
});

test("pending or failed Timeline Loader settings cannot keep automatic expansion running", () => {
  for (const mode of ["error", "throw", "timeout", "empty", "array"]) {
    const ui = timelineFixture({ count: 450, settings: { timelineLoaderEnabled: true, autoExpandItemLimit: 200 } });
    assert.equal(ui.loadClicks, 1);
    const lateRead = ui.interruptSettings(mode);
    ui.drain(40);
    assert.equal(ui.loadClicks, 1, mode);
    assert.match(ui.status, /settings.*unavailable/i);
    if (lateRead) {
      assert.equal(ui.elapsed, 5000);
      lateRead({ timelineLoaderEnabled: true, autoExpandItemLimit: 1000 });
      ui.drain();
      assert.equal(ui.loadClicks, 1, "a delayed read cannot resume an expired request");
    }
    assert.equal(ui.top.disabled, false);
    ui.top.listeners.click({ isTrusted: true });
    ui.drain(32);
    assert.equal(ui.loadClicks, 2, mode);
    const superseded = ui.interruptSettings("delay");
    ui.updateSettings({ timelineLoaderEnabled: false });
    superseded({ timelineLoaderEnabled: true, autoExpandItemLimit: 1000 });
    ui.drain(32);
    assert.equal(ui.loadClicks, 2);
    ui.updateSettings({ timelineLoaderEnabled: true });
    ui.drain(32);
    assert.equal(ui.loadClicks, 4, mode);
  }
});

test("an expired settings callback delivered ahead of its timer after sleep cannot restart automatic loading", () => {
  const ui = timelineFixture({ count: 350 });
  const finish = ui.interruptSettings("delay");
  ui.sleep(5000);
  finish({ timelineLoaderEnabled: true, autoExpandItemLimit: 1000 });
  ui.drain(40);
  assert.equal(ui.loadClicks, 0);
  assert.match(ui.status, /settings.*unavailable/i);
  ui.updateSettings({ timelineLoaderEnabled: true, autoExpandItemLimit: 50 });
  ui.drain(40);
  assert.equal(ui.loadClicks, 1);
});

test("latest settings can stop pending timeline loads before another click", () => {
  const ui = timelineFixture({ count: 350, settings: { timelineLoaderEnabled: true } });
  const finish = ui.interruptSettings("delay");
  while (!ui.loadButton) assert.equal(ui.runNextTimer(), true);
  ui.runNextTimer();
  assert.equal(ui.loadClicks, 1);
  finish({ timelineLoaderEnabled: false });
  ui.drain();
  assert.equal(ui.loadClicks, 1);
  assert.equal(ui.attributes.get("data-kosaji-timeline-loader"), "disabled");
});

test("the emergency timeline limit leaves no enabled expansion actions", () => {
  const ui = timelineFixture({ count: 10100 });
  ui.all.listeners.click({ isTrusted: true });
  ui.drain(1000);
  assert.equal(ui.loadClicks, 200);
  assert.equal(ui.remainingItems, 100);
  assert.match(ui.status, /safety limit/);
  assert.equal(ui.all.disabled, true);
});

test("following a comment link preserves the expansion limit until the conversation changes", () => {
  const ui = timelineFixture({ count: 300, settings: { timelineLoaderEnabled: true, autoExpandItemLimit: 100 } });
  ui.drain();
  assert.equal(ui.loadClicks, 2);
  const panel = ui.panel;
  ui.location.hash = "#issuecomment-123";
  ui.location.href += ui.location.hash;
  ui.navigation.popstate();
  ui.drain(32);
  assert.equal(ui.loadClicks, 2);
  assert.equal(ui.panel, panel);
  assert.equal(ui.attributes.get("data-kosaji-timeline-item-count"), "100");
  ui.location.hash = "";
  ui.location.href = "https://github.com/owner/repo/issues/11";
  ui.navigation.hashchange();
  ui.drain();
  assert.equal(ui.loadClicks, 2);
  ui.location.href = "https://github.com/owner/repo/issues/12";
  ui.location.pathname = "/owner/repo/issues/12";
  ui.navigation["turbo:load"]();
  ui.drain();
  assert.equal(ui.loadClicks, 4);
  assert.equal(ui.attributes.get("data-kosaji-timeline-load-count"), "2");
});

test("a late first count preserves the allowance already spent on uncounted loads", () => {
  const ui = timelineFixture({
    count: null,
    settings: { timelineLoaderEnabled: true, autoExpandItemLimit: 50 },
    onLoad() {}
  });
  ui.remainingItems = 225;
  ui.drain(40);
  assert.equal(ui.loadClicks, 1);
  assert.equal(ui.attributes.get("data-kosaji-timeline-item-count"), "50");
  assert.equal(ui.attributes.get("data-kosaji-timeline-loader"), "limit-reached");
  ui.updateSettings({ autoExpandItemLimit: 100 });
  ui.runNextTimer();
  ui.remainingItems = 175;
  ui.drain(32);
  assert.equal(ui.loadClicks, 2);
  assert.equal(ui.attributes.get("data-kosaji-timeline-item-count"), "100");
});

test("a remaining label rendered before its button does not consume the automatic allowance", () => {
  const ui = timelineFixture({ count: 400, onLoad() {} });
  ui.loadButton.isConnected = false;
  ui.updateSettings({ timelineLoaderEnabled: true });
  ui.runNextTimer();
  assert.equal(ui.attributes.get("data-kosaji-timeline-item-count"), "0");
  assert.equal(ui.attributes.get("data-kosaji-timeline-loader"), "waiting");
  ui.loadButton.isConnected = true;
  ui.notify();
  ui.runNextTimer();
  assert.equal(ui.loadClicks, 1);
  ui.remainingItems = 300;
  ui.drain();
  assert.equal(ui.attributes.get("data-kosaji-timeline-loader"), "limit-reached");
  assert.equal(ui.attributes.get("data-kosaji-timeline-item-count"), "100");
});

test("an unrequested removal of all pagination controls cannot spend the entire allowance", () => {
  const ui = timelineFixture({ count: 400, onLoad() {} });
  ui.loadButton.isConnected = false;
  ui.remainingItems = null;
  ui.updateSettings({ timelineLoaderEnabled: true });
  ui.drain();
  assert.equal(ui.attributes.get("data-kosaji-timeline-item-count"), "0");
  ui.loadButton.isConnected = true;
  ui.remainingItems = 400;
  ui.notify();
  ui.runNextTimer();
  assert.equal(ui.loadClicks, 1);
});

test("a missing or increasing count cannot refund a completed automatic batch", () => {
  const ui = timelineFixture({
    count: 400,
    settings: { timelineLoaderEnabled: true, autoExpandItemLimit: 100 },
    onLoad() {}
  });
  ui.remainingItems = 295;
  ui.drain(32);
  assert.equal(ui.loadClicks, 1);
  for (const count of [null, 350, 410]) {
    ui.remainingItems = count;
    ui.notify();
    ui.drain(32);
    assert.equal(ui.loadClicks, 1);
    assert.equal(ui.attributes.get("data-kosaji-timeline-item-count"), "105");
  }
});

test("a hash change keeps an in-flight manual expansion and its pending replacement", () => {
  const ui = timelineFixture();
  ui.all.listeners.click({ isTrusted: true });
  ui.runNextTimer();
  assert.equal(ui.loadClicks, 1);
  ui.location.hash = "#discussion";
  ui.location.href += ui.location.hash;
  ui.navigation.popstate();
  ui.drain();
  assert.equal(ui.loadClicks, 2);
  assert.equal(ui.remainingItems, 0);
  assert.match(ui.status, /All remaining items are visible/);
});

test("a thrown GitHub click releases the manual panel and preserves a working retry", () => {
  const ui = timelineFixture();
  const click = ui.loadButton.click;
  ui.loadButton.click = () => { throw new Error("private details"); };
  ui.all.listeners.click({ isTrusted: true });
  ui.drain();
  assert.equal(ui.all.disabled, false);
  assert.match(ui.status, /try again/i);
  assert.doesNotMatch(ui.status, /private/);
  ui.loadButton.click = click;
  ui.all.listeners.click({ isTrusted: true });
  ui.drain();
  assert.equal(ui.loadClicks, 2);
  assert.equal(ui.remainingItems, 0);
});

test("an initial zero with a live button waits for the first count before requesting items", () => {
  for (const automatic of [true, false]) {
    const ui = timelineFixture({ count: 0, settings: { timelineLoaderEnabled: automatic }, onLoad() {} });
    if (!automatic) {
      ui.top.listeners.click({ isTrusted: true });
      ui.runNextTimer();
    }
    assert.equal(ui.loadClicks, 0);
    ui.remainingItems = 200;
    ui.notify();
    ui.runNextTimer();
    assert.equal(ui.loadClicks, 1);
    ui.remainingItems = 190;
    ui.drain(32);
    assert.equal(ui.loadClicks, 2);
    assert.match(ui.status, /paused/);
  }
});

test("a delayed previous response cannot complete a new manual batch before its first click", () => {
  const ui = timelineFixture({ count: 250, onLoad() {} });
  ui.top.listeners.click({ isTrusted: true });
  ui.remainingItems = 200;
  ui.runNextTimer();
  assert.equal(ui.loadClicks, 1);
  ui.remainingItems = 150;
  ui.drain();
  assert.equal(ui.loadClicks, 1);
  assert.match(ui.status, /requested batch/);
});

test("an unchanged remaining count pauses automatic loading without repeated clicks", () => {
  const ui = timelineFixture({ settings: { timelineLoaderEnabled: true }, onLoad() {} });
  ui.drain(32);
  assert.equal(ui.loadClicks, 1);
  assert.equal(ui.elapsed, 5000);
  assert.equal(ui.all.disabled, false);
  assert.match(ui.status, /try again/i);
  ui.notify();
  ui.drain();
  assert.equal(ui.loadClicks, 1);
  ui.all.listeners.click({ isTrusted: true });
  ui.drain(32);
  assert.equal(ui.loadClicks, 2);
});

test("a missing or zero count while Load more remains cannot confirm a requested batch", () => {
  for (const temporary of [null, 0]) {
    const ui = timelineFixture({ count: 180, onLoad() {} });
    ui.editBatch("50");
    ui.top.listeners.click({ isTrusted: true });
    ui.runNextTimer();
    ui.remainingItems = temporary;
    ui.runNextTimer();
    assert.equal(ui.loadClicks, 1);
    assert.equal(ui.stop.hidden, false);
    ui.remainingItems = 130;
    ui.notify();
    ui.drain();
    assert.equal(ui.loadClicks, 1);
    assert.match(ui.status, /requested batch/);
  }
});

test("losing the remaining count with a live button pauses instead of repeating automatic requests", () => {
  for (const temporary of [null, 0]) {
    const ui = timelineFixture({ count: 180, settings: { timelineLoaderEnabled: true }, onLoad() {} });
    ui.remainingItems = temporary;
    ui.drain(32);
    assert.equal(ui.loadClicks, 1);
    assert.equal(ui.elapsed, 5000);
    assert.match(ui.status, /paused/i);
    ui.remainingItems = 130;
    ui.notify();
    ui.drain();
    assert.equal(ui.loadClicks, 1);
    assert.equal(ui.all.disabled, false);
  }
});

test("a GitHub layout swap after a stalled request cannot silently retry automatic loading", () => {
  const ui = timelineFixture({ count: 400, settings: { timelineLoaderEnabled: true }, onLoad() {} });
  ui.drain(32);
  assert.match(ui.status, /paused/i);
  ui.loadButton.isConnected = false;
  ui.remainingItems = null;
  ui.navigation.resize();
  ui.drain();
  ui.loadButton.isConnected = true;
  ui.remainingItems = 400;
  ui.navigation.resize();
  ui.drain(32);
  assert.equal(ui.loadClicks, 1);
  assert.match(ui.status, /paused/i);
  assert.equal(ui.all.disabled, false);
  ui.all.listeners.click({ isTrusted: true });
  ui.runNextTimer();
  assert.equal(ui.loadClicks, 2);
});

test("manual expansion waits for a slow update instead of clicking a second time", () => {
  const ui = timelineFixture({ onLoad() {} });
  ui.all.listeners.click({ isTrusted: true });
  ui.runNextTimer();
  ui.runNextTimer();
  assert.equal(ui.loadClicks, 1);
  assert.equal(ui.all.disabled, true);
  ui.remainingItems = 50;
  ui.notify();
  ui.runNextTimer();
  assert.equal(ui.loadClicks, 2);
  ui.drain(32);
  assert.equal(ui.all.disabled, false);
});

test("stuck disabled controls stop polling and become usable after GitHub enables them", () => {
  const ui = timelineFixture();
  ui.all.listeners.click({ isTrusted: true });
  ui.loadButton.disabled = true;
  ui.drain(32);
  assert.equal(ui.loadClicks, 0);
  assert.equal(ui.all.disabled, true);
  assert.match(ui.status, /try again/i);
  ui.loadButton.disabled = false;
  ui.notify();
  ui.drain();
  assert.equal(ui.all.disabled, false);
  ui.all.listeners.click({ isTrusted: true });
  ui.drain();
  assert.equal(ui.loadClicks, 2);
});

test("a missing replacement with a positive count does not announce that everything is visible", () => {
  const ui = timelineFixture({ onLoad(button) { button.isConnected = false; } });
  ui.all.listeners.click({ isTrusted: true });
  ui.drain(32);
  assert.equal(ui.elapsed, 5000);
  assert.equal(ui.remainingItems, 100);
  assert.match(ui.status, /paused/);
  assert.equal(ui.all.disabled, true);
  ui.loadButton.isConnected = true;
  ui.notify();
  ui.drain();
  assert.equal(ui.all.disabled, false);
  assert.equal(ui.loadClicks, 1);
});

function runAutoScrollScenario(hash = "", { timelineLoaderEnabled = false, afterFirstScan } = {}) {
  let nextTimerId = 1;
  let elapsedMs = 0;
  let loadClicks = 0;
  let remainingItems = timelineLoaderEnabled ? 50 : 0;
  const anchorScrollCalls = [];
  const attributes = new Map();
  const scrollCalls = [];
  const scrollTimes = [];
  const listeners = {};
  const timers = [];
  const firstComment = { scrollIntoView() {} };
  const latestComment = {
    scrollIntoView(options) {
      scrollCalls.push(options);
      scrollTimes.push(elapsedMs);
    }
  };
  const anchorTarget = {
    scrollIntoView(options) {
      anchorScrollCalls.push(options);
    }
  };
  const remainingLabel = {
    get textContent() {
      return `${remainingItems} remaining items`;
    }
  };
  const loadButton = {
    disabled: false,
    click() {
      loadClicks += 1;
      remainingItems = 0;
    },
    getAttribute(name) {
      return name === "data-testid" ? "issue-timeline-load-more-load-top" : null;
    },
    matches(selector) {
      return selector.includes('data-testid^="issue-timeline-load-more-"');
    }
  };

  const context = {
    Date: { now: () => elapsedMs },
    MutationObserver: class {
      observe() {}
    },
    addEventListener(name, callback) { listeners[name] = callback; },
    chrome: {
      runtime: { lastError: null },
      storage: {
        onChanged: { addListener() {} },
        sync: {
          get(_key, callback) {
            callback({
              kosajiGithubSettings: {
                timelineLoaderEnabled,
                autoScrollToLatestEnabled: true,
                loadDelayMs: 250,
                autoExpandItemLimit: 100,
                manualBatchSize: 50
              }
            });
          }
        }
      }
    },
    clearTimeout() {},
    document: {
      documentElement: {
        setAttribute(name, value) {
          attributes.set(name, value);
        }
      },
      getElementById(id) {
        return hash === `#${id}` ? anchorTarget : null;
      },
      querySelectorAll(selector) {
        if (selector === '[id^="issuecomment-"]') {
          return [firstComment, latestComment];
        }
        if (selector.includes('[role="heading"]')) {
          return remainingItems > 0 ? [remainingLabel] : [];
        }
        if (remainingItems > 0 && loadButton.matches(selector)) {
          return [loadButton];
        }
        return [];
      }
    },
    location: {
      hash,
      href: `https://github.com/owner/repo/issues/2${hash}`,
      pathname: "/owner/repo/issues/2"
    },
    setTimeout(callback, delay) {
      const timer = { callback, delay, id: nextTimerId };
      nextTimerId += 1;
      timers.push(timer);
      return timer.id;
    }
  };

  vm.createContext(context);
  runSource("src/settings.js", context);
  runSource("src/timeline-core.js", context);
  runSource("src/content.js", context);

  for (let index = 0; index < 8 && timers.length; index += 1) {
    const timer = timers.shift();
    elapsedMs += timer.delay;
    timer.callback();
    if (index === 0) afterFirstScan?.(listeners, context.location);
  }

  return { anchorScrollCalls, attributes, loadClicks, scrollCalls, scrollTimes };
}

test("auto-scroll moves to the latest comment once even when Timeline Loader is disabled", () => {
  const result = runAutoScrollScenario();

  assert.equal(result.scrollCalls.length, 1);
  assert.equal(result.scrollCalls[0].behavior, "instant");
  assert.equal(result.scrollCalls[0].block, "center");
  assert.equal(result.scrollTimes[0], 0);
  assert.equal(result.attributes.get("data-kosaji-scroll-to-latest"), "complete");
});

test("issue comment permalinks skip latest-comment scrolling and keep the linked comment visible", () => {
  const result = runAutoScrollScenario("#issuecomment-100", { timelineLoaderEnabled: true });

  assert.equal(result.scrollCalls.length, 0);
  assert.equal(result.loadClicks, 1);
  assert.equal(result.anchorScrollCalls.length, 3);
  result.anchorScrollCalls.forEach((options) => {
    assert.equal(options.behavior, "instant");
    assert.equal(options.block, "center");
  });
  assert.equal(result.attributes.get("data-kosaji-scroll-to-latest"), "skipped-anchor");
});

test("scrolling while a timeline loads lets the reader keep their position", () => {
  for (const [name, control] of [["wheel", { deltaY: 10 }], ["touchmove", {}], ["keydown", { key: "PageDown" }]]) {
    for (const hash of ["", "#issuecomment-100"]) {
      const result = runAutoScrollScenario(hash, {
        timelineLoaderEnabled: true,
        afterFirstScan(listeners) { listeners[name]?.({ type: name, ...control, isTrusted: true }); }
      });
      assert.equal(result.loadClicks, 1);
      assert.equal(result.scrollCalls.length, 0, name);
      assert.equal(result.anchorScrollCalls.length, hash ? 1 : 0, name);
      assert.equal(result.attributes.get("data-kosaji-scroll-to-latest"), "interrupted");
    }
  }
});

test("scripted wheel events, zoom and editing keys leave pending timeline scrolling intact", () => {
  const result = runAutoScrollScenario("", {
    timelineLoaderEnabled: true,
    afterFirstScan(listeners) {
      listeners.wheel?.({ type: "wheel", isTrusted: false, deltaY: 10 });
      listeners.wheel?.({ type: "wheel", isTrusted: true, deltaY: 10, ctrlKey: true });
      listeners.keydown?.({ type: "keydown", isTrusted: true, key: "PageUp", target: { closest: () => ({}) } });
      listeners.keydown?.({ type: "keydown", isTrusted: true, key: "Enter" });
    }
  });
  assert.equal(result.scrollCalls.length, 1);
});

test("a newly followed comment link still aligns after the reader manually scrolled", () => {
  const result = runAutoScrollScenario("#issuecomment-100", {
    timelineLoaderEnabled: true,
    afterFirstScan(listeners, location) {
      listeners.wheel?.({ type: "wheel", isTrusted: true, deltaY: 20 });
      location.href = location.href.replace("issues/2", "issues/3");
      location.pathname = "/owner/repo/issues/3";
      listeners["turbo:load"]();
    }
  });
  assert.equal(result.anchorScrollCalls.length, 2);
  assert.equal(result.attributes.get("data-kosaji-scroll-to-latest"), "skipped-anchor");
});
