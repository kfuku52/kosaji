const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");

function loadContent({
  response = { ok: true },
  enabled = true,
  readSetting,
  newContextAvailable = true
} = {}) {
  const listeners = {};
  const messages = [];
  const navigations = [];
  const openedContexts = [];
  const timers = new Map(), notices = new Set();
  const context = {
    URL,
    setTimeout(callback, delay) { timers.set(callback, delay); return callback; },
    clearTimeout(callback) { timers.delete(callback); },
    document: {
      body: { append(node) { notices.add(node); } },
      createElement: () => ({
        setAttribute(key, value) { this[key] = value; },
        remove() { notices.delete(this); }
      }),
      addEventListener(type, listener, capture) {
        assert.equal(capture, true);
        listeners[type] = listener;
      }
    },
    location: {
      href: "https://github.com/org/repo/issues/1",
      assign(url) {
        navigations.push(url);
      }
    },
    open(url, target) {
      const opened = {
        closed: false,
        document: {},
        location: { href: url || "about:blank" },
        opener: context,
        close() {
          this.closed = true;
        }
      };
      openedContexts.push({ opened, target, url });
      return newContextAvailable ? opened : null;
    },
    chrome: null
  };
  context.chrome = {
    runtime: {
      lastError: null,
      sendMessage(value, callback) {
        messages.push(value);
        callback(response);
      }
    },
    storage: {
      onChanged: {
        addListener(listener) {
          listeners.storageChanged = listener;
        }
      },
      local: {
        get(key, callback) {
          if (readSetting) readSetting(() => callback({ [key]: enabled }), callback, context.chrome);
          else callback({ [key]: enabled });
        }
      }
    }
  };

  vm.createContext(context);
  runSource("src/settings.js", context);
  runSource("src/attachment-core.js", context);
  runSource("src/attachment-content.js", context);
  return { context, listeners, messages, navigations, openedContexts, timers, notices };
}

function clickEvent(anchor, overrides = {}) {
  return {
    altKey: false,
    button: 0,
    ctrlKey: false,
    defaultPrevented: false,
    isTrusted: true,
    metaKey: false,
    prevented: false,
    shiftKey: false,
    stopped: false,
    composedPath() {
      return [{ closest: () => anchor }];
    },
    preventDefault() {
      this.prevented = true;
    },
    stopImmediatePropagation() {
      this.stopped = true;
    },
    ...overrides
  };
}

test("plain attachment clicks request a download with the visible Unicode filename", () => {
  const runtime = loadContent();
  runtime.context.Date = { now: () => 1000 };
  const anchor = {
    href: "https://github.com/user-attachments/files/31362785/2026_.txt",
    textContent: "2026_福島.txt"
  };
  const event = clickEvent(anchor);

  runtime.listeners.click(event);

  assert.equal(event.prevented, true);
  assert.equal(event.stopped, true);
  assert.equal(runtime.messages[0].filename, "2026_福島.txt");
  assert.equal(runtime.messages[0].downloadDeadlineMs, 11000);
  assert.equal(runtime.navigations.length, 0);
});

test("modified primary and middle clicks preserve filenames while synthetic clicks are ignored", () => {
  const runtime = loadContent();
  const anchor = {
    href: "https://github.com/user-attachments/files/1/report.txt",
    textContent: "日本語report.txt"
  };

  const modifiedClick = clickEvent(anchor, { metaKey: true });
  runtime.listeners.click(modifiedClick);
  const middleClick = clickEvent(anchor, { button: 1 });
  runtime.listeners.auxclick(middleClick);
  const syntheticClick = clickEvent(anchor, { isTrusted: false });
  runtime.listeners.click(syntheticClick);

  assert.equal(modifiedClick.prevented, true);
  assert.equal(middleClick.prevented, true);
  assert.equal(syntheticClick.prevented, false);
  assert.equal(runtime.messages.length, 2);
  assert.equal(runtime.openedContexts.length, 2);
  assert.equal(runtime.openedContexts[0].opened.opener, null);
  assert.equal(runtime.openedContexts[0].opened.closed, true);
  assert.equal(runtime.openedContexts[1].opened.closed, true);
});

test("right-click remembers a filename for Chrome's Save Link As flow", () => {
  const runtime = loadContent();
  const event = clickEvent({
    href: "https://github.com/user-attachments/files/1/2026_.txt",
    textContent: "2026_福島.txt"
  }, { button: 2 });

  runtime.listeners.contextmenu(event);

  assert.equal(event.prevented, false);
  assert.equal(runtime.messages.length, 1);
  assert.equal(runtime.messages[0].type, "kosaji-remember-github-attachment-filename");
});

test("right-clicking a plain label retires a prior suggestion without sending its text", () => {
  const runtime = loadContent();
  const href = "https://github.com/user-attachments/files/1/report.txt";
  const menu = (url, textContent, isTrusted = true) => {
    const event = clickEvent({ href: url, textContent }, { isTrusted, button: 2 });
    runtime.listeners.contextmenu(event);
    assert.equal(event.prevented, false);
  };
  menu(href, "予算report.txt");
  menu(href, "report.txt");
  menu(href, "Private conversation");
  menu(href, "ignored", false);
  menu("https://github.com/org/repo", "ignored");
  assert.equal(runtime.messages.length, 3);
  assert.equal(runtime.messages[0].filename, "予算report.txt");
  for (const request of runtime.messages.slice(1)) {
    assert.deepEqual({ ...request }, { type: "kosaji-clear-github-attachment-filename", url: href });
  }
});

test("disabled filename preservation leaves every attachment gesture untouched", () => {
  const runtime = loadContent({ enabled: false });
  const anchor = {
    href: "https://github.com/user-attachments/files/1/report.txt",
    textContent: "報告書report.txt"
  };
  const click = clickEvent(anchor);

  runtime.listeners.click(click);
  runtime.listeners.contextmenu(clickEvent(anchor, { button: 2 }));

  assert.equal(click.prevented, false);
  assert.equal(runtime.messages.length, 0);
});

test("a failed extension download resumes GitHub's normal navigation", () => {
  const runtime = loadContent({ response: { ok: false } });
  const url = "https://github.com/user-attachments/files/1/report.txt";
  const event = clickEvent({ href: url, textContent: "報告書report.txt" });

  runtime.listeners.click(event);

  assert.deepEqual(runtime.navigations, [url]);
});

test("unconfirmed attachment downloads never trigger a second navigation or expose the filename", () => {
  const href = "https://github.com/user-attachments/files/1/report.txt";
  for (const problem of ["missing", "malformed", "runtime", "unconfirmed", "timeout", "suspended"]) {
    const runtime = loadContent();
    let finish, now = 1000;
    runtime.context.Date = { now: () => now };
    runtime.context.chrome.runtime.sendMessage = (_, callback) => { finish = callback; };
    runtime.listeners.click(clickEvent({ href, textContent: "報告書report.txt" }));
    if (problem === "runtime") runtime.context.chrome.runtime.lastError = { message: "Private path" };
    if (problem === "timeout") {
      const [[expire, delay]] = runtime.timers;
      assert.equal(delay, 15000);
      expire();
    } else {
      if (problem === "suspended") now += 15000;
      finish({ malformed: { ok: 1 }, unconfirmed: { ok: false, unconfirmed: true },
        suspended: { ok: false }, runtime: { ok: false } }[problem]);
    }
    finish({ ok: false });
    assert.deepEqual(runtime.navigations, [], problem);
    assert.equal(runtime.notices.size, 1);
    const [notice] = runtime.notices;
    assert.equal(notice.role, "alert");
    assert.match(notice.textContent, /Check.*downloads/);
    assert.doesNotMatch(notice.textContent, /Private|report|報告書/);
    for (const callback of [...runtime.timers.keys()]) callback();
    assert.equal(runtime.notices.size, 0);
  }
});

test("a lost attachment reply releases only untouched blank tabs and respects a conversation switch", () => {
  for (const reused of [false, true]) {
    const runtime = loadContent();
    runtime.context.chrome.i18n = { getMessage(key) {
      assert.equal(key, "attachment_download_unconfirmed");
      return "ダウンロードを確認してください";
    } };
    let finish;
    runtime.context.chrome.runtime.sendMessage = (_, callback) => { finish = callback; };
    const anchor = { href: "https://github.com/user-attachments/files/1/report.txt", textContent: "報告書report.txt" };
    runtime.listeners.auxclick(clickEvent(anchor, { button: 1 }));
    const tab = runtime.openedContexts[0].opened;
    if (reused) tab.location.href = runtime.context.location.href = "https://github.com/org/repo/issues/3";
    const before = tab.location.href;
    finish(undefined);
    assert.equal(tab.closed, !reused);
    assert.equal(tab.location.href, before);
    assert.equal(runtime.notices.size, Number(!reused));
    if (!reused) assert.match([...runtime.notices][0].textContent, /ダウンロード/);
  }
});

test("an earlier notice cannot remove a later warning and an unsent request can fall back", () => {
  const runtime = loadContent();
  const anchor = { href: "https://github.com/user-attachments/files/1/report.txt", textContent: "報告書report.txt" };
  runtime.context.chrome.i18n = { getMessage() { throw new Error("Reloaded"); } };
  runtime.context.chrome.runtime.sendMessage = (_, callback) => callback(null);
  runtime.listeners.click(clickEvent(anchor));
  const [remove] = runtime.timers.keys();
  runtime.listeners.click(clickEvent(anchor));
  remove();
  assert.equal(runtime.notices.size, 1);
  assert.match([...runtime.notices][0].textContent, /Check.*downloads/);
  runtime.context.chrome.runtime.sendMessage = () => { throw new Error("Reloaded"); };
  runtime.listeners.click(clickEvent(anchor));
  assert.deepEqual(runtime.navigations, [anchor.href]);
  assert.ok([...runtime.timers.values()].every(delay => delay === 12000));
});

test("a failed modified or middle download preserves the new-context intent", () => {
  const runtime = loadContent({ response: { ok: false } });
  const url = "https://github.com/user-attachments/files/1/report.txt";
  const anchor = { href: url, textContent: "報告書report.txt" };

  runtime.listeners.click(clickEvent(anchor, { metaKey: true }));
  runtime.listeners.auxclick(clickEvent(anchor, { button: 1 }));

  assert.equal(runtime.openedContexts.length, 2);
  assert.equal(runtime.openedContexts[0].url, "");
  assert.equal(runtime.openedContexts[0].target, "_blank");
  assert.equal(runtime.openedContexts[0].opened.opener, null);
  assert.equal(runtime.openedContexts[0].opened.location.href, url);
  assert.equal(runtime.openedContexts[0].opened.closed, false);
  assert.equal(runtime.openedContexts[1].opened.location.href, url);
  assert.deepEqual(runtime.navigations, []);
});

test("a blocked new context falls back to navigation in the current tab", () => {
  const runtime = loadContent({
    newContextAvailable: false,
    response: { ok: false }
  });
  const url = "https://github.com/user-attachments/files/1/report.txt";

  runtime.listeners.click(clickEvent({
    href: url,
    textContent: "報告書report.txt"
  }, { metaKey: true }));

  assert.equal(runtime.openedContexts.length, 1);
  assert.deepEqual(runtime.navigations, [url]);
});

test("a delayed download cannot close or overwrite a tab the user has taken over", () => {
  const url = "https://github.com/user-attachments/files/1/report.txt";
  const anchor = { href: url, textContent: "報告書report.txt", target: "_blank" };
  for (const ok of [false, true]) {
    for (const change of ["navigated", "reloaded", "foreign", "closed"]) {
      const runtime = loadContent();
      let finish;
      runtime.context.chrome.runtime.sendMessage = (_, callback) => { finish = callback; };
      runtime.listeners.click(clickEvent(anchor));
      const tab = runtime.openedContexts[0].opened;
      if (change === "navigated") tab.location.href = "https://github.com/org/other";
      if (change === "reloaded") tab.document = {};
      if (change === "foreign") Object.defineProperty(tab, "document", { get() { throw new Error("cross-origin"); } });
      if (change === "closed") tab.closed = true;
      const before = tab.location.href;
      finish({ ok });
      assert.equal(tab.closed, change === "closed", change);
      assert.equal(tab.location.href, before, change);
      assert.deepEqual(runtime.navigations, []);
    }
  }
});

test("late download failures leave the current GitHub conversation alone after navigation", () => {
  const runtime = loadContent();
  let finish;
  runtime.context.chrome.runtime.sendMessage = (_, callback) => { finish = callback; };
  const href = "https://github.com/user-attachments/files/1/report.txt";
  runtime.listeners.click(clickEvent({ href, textContent: "報告書report.txt" }));
  runtime.context.location.href = "https://github.com/org/repo/issues/2";
  finish({ ok: false });
  assert.deepEqual(runtime.navigations, []);
});

test("attachment settings recover once from a failed or stale read without replaying a click", () => {
  const anchor = { href: "https://github.com/user-attachments/files/1/report.txt", textContent: "報告書report.txt" };
  for (const failure of ["throw", "runtime", "missing", "suspended", "timeout"]) {
    let attempts = 0, late;
    const runtime = loadContent({ readSetting(read, reply, chrome) {
      if (++attempts === 2) return read();
      late = reply;
      if (failure === "throw") throw new Error("Unavailable");
      if (failure === "missing") reply(null);
      if (failure === "runtime") {
        chrome.runtime.lastError = { message: "Unavailable" };
        read();
        chrome.runtime.lastError = null;
      }
    } });
    if (failure === "timeout") [...runtime.timers.keys()][0]();
    if (failure === "suspended") {
      runtime.context.Date = { now: () => Date.now() + 10000 };
      late({ kosajiGithubAttachmentFilenamePreservationEnabled: true });
    }
    const click = clickEvent(anchor);
    runtime.listeners.click(click);
    assert.equal(click.prevented, false);
    const [[retry, delay]] = runtime.timers;
    assert.equal(delay, 1000);
    runtime.timers.delete(retry);
    retry();
    assert.equal(attempts, 2);
    assert.equal(runtime.messages.length, 0);
    late({});
    runtime.listeners.click(clickEvent(anchor));
    assert.equal(runtime.messages.length, 1, failure);
    assert.equal(runtime.timers.size, 0);
  }
});

test("attachment read retries stop after a second miss or a local opt-out", () => {
  for (const disabled of [true, false]) {
    let reads = 0;
    const runtime = loadContent({ readSetting(_read, reply) { reads++; reply(undefined); } });
    const [retry] = runtime.timers.keys();
    if (disabled) runtime.listeners.storageChanged({ kosajiGithubAttachmentFilenamePreservationEnabled: { newValue: false } }, "local");
    else runtime.timers.delete(retry);
    retry();
    assert.equal(reads, disabled ? 1 : 2);
    assert.equal(runtime.timers.size, 0);
  }
});

test("local storage changes enable and disable filename preservation immediately", () => {
  let finishRead;
  const runtime = loadContent({ enabled: false, readSetting: callback => { finishRead = callback; } });
  const anchor = {
    href: "https://github.com/user-attachments/files/1/report.txt",
    textContent: "報告書report.txt"
  };

  runtime.listeners.storageChanged({
    kosajiGithubAttachmentFilenamePreservationEnabled: { newValue: true }
  }, "local");
  finishRead();
  runtime.listeners.click(clickEvent(anchor));
  runtime.listeners.storageChanged({
    kosajiGithubAttachmentFilenamePreservationEnabled: { newValue: false }
  }, "local");
  runtime.listeners.click(clickEvent(anchor));

  assert.equal(runtime.messages.length, 1);
});
