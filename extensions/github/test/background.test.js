const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");

const attachmentSettingKey = "kosajiGithubAttachmentFilenamePreservationEnabled";
const suggestionStorageKey = "kosajiGithubPendingFilenameSuggestions";

function loadBackground({
  featureEnabled = true,
  permissionGranted = true,
  sessionState = {},
  downloadId = 42
} = {}) {
  const listeners = {};
  const downloads = [];
  const storageWrites = { local: [], session: [] };
  const localState = {
    [attachmentSettingKey]: featureEnabled
  };
  let permissionState = permissionGranted;
  const timers = new Set();
  const context = {
    URL,
    setTimeout(callback, delay) {
      assert.ok(delay > 0 && delay <= 10000);
      timers.add(callback);
      return callback;
    },
    clearTimeout(callback) { timers.delete(callback); },
    chrome: {
      downloads: {
        download(options, callback) {
          downloads.push(options);
          callback(downloadId);
        },
        onDeterminingFilename: {
          addListener(value) {
            listeners.determiningFilename = value;
          },
          removeListener(value) {
            if (listeners.determiningFilename === value) {
              listeners.determiningFilename = null;
            }
          }
        }
      },
      permissions: {
        contains(details, callback) {
          assert.deepEqual(Array.from(details.permissions), ["downloads"]);
          callback(permissionState);
        },
        onAdded: {
          addListener(value) {
            listeners.permissionAdded = value;
          }
        },
        onRemoved: {
          addListener(value) {
            listeners.permissionRemoved = value;
          }
        }
      },
      runtime: {
        id: "kosaji-extension-id",
        lastError: null,
        onMessage: {
          addListener(value) {
            listeners.message = value;
          }
        }
      },
      storage: {
        local: {
          get(key, callback) {
            callback({ [key]: localState[key] });
          },
          set(value, callback) {
            storageWrites.local.push(value);
            Object.assign(localState, value);
            callback();
          }
        },
        onChanged: {
          addListener(value) {
            listeners.storageChanged = value;
          }
        },
        session: {
          get(key, callback) {
            callback({ [key]: sessionState[key] });
          },
          set(value, callback) {
            storageWrites.session.push(value);
            Object.assign(sessionState, value);
            callback();
          }
        }
      }
    },
    importScripts() {}
  };

  vm.createContext(context);
  runSource("src/settings.js", context);
  runSource("src/attachment-core.js", context);
  runSource("src/comment-ai/shared.js", context);
  runSource("src/background.js", context);
  return {
    context,
    timers,
    expire() {
      for (const callback of [...timers]) {
        if (timers.delete(callback)) callback();
      }
    },
    downloads,
    listeners,
    localState,
    sessionState,
    storageWrites,
    setPermission(value) {
      permissionState = value;
    }
  };
}

function githubSender() {
  return {
    id: "kosaji-extension-id",
    frameId: 0,
    tab: { id: 7 },
    url: "https://github.com/owner/repo/issues/1"
  };
}

function attachmentMessage(type = "kosaji-download-github-attachment", filename = "2026_福島.txt") {
  return {
    filename,
    type,
    url: "https://github.com/user-attachments/files/31362785/2026_.txt"
  };
}

function send(runtime, message = attachmentMessage(), sender = githubSender()) {
  let response = null;
  const keepAlive = runtime.listeners.message(message, sender, (value) => {
    response = value;
  });
  return { keepAlive, response };
}

function determine(runtime, url = attachmentMessage().url) {
  let suggestion = "not-called";
  const keepAlive = runtime.listeners.determiningFilename({ url }, (value) => {
    suggestion = value;
  });
  return { keepAlive, suggestion };
}

test("background starts a cookie-aware Chrome download with the Unicode filename", () => {
  const runtime = loadBackground();
  const result = send(runtime);

  assert.equal(result.keepAlive, true);
  assert.equal(result.response.ok, true);
  assert.equal(runtime.downloads.length, 1);
  assert.equal(runtime.downloads[0].filename, "2026_福島.txt");
  assert.equal(runtime.downloads[0].conflictAction, "uniquify");

  const determined = determine(runtime);
  assert.equal(determined.keepAlive, true);
  assert.equal(determined.suggestion, undefined);
});

test("reversed stale storage callbacks cannot revive downloads after a settings change", async () => {
  const runtime = loadBackground();
  const callbacks = [];
  runtime.context.chrome.storage.local.get = (key, callback) => callbacks.push(() => callback({ [key]: true }));
  const request = () => new Promise((resolve) => runtime.listeners.message(attachmentMessage(), githubSender(), resolve));
  const first = request(), second = request();
  assert.equal(callbacks.length, 2);
  runtime.listeners.storageChanged({ [attachmentSettingKey]: { newValue: false } }, "local");
  await new Promise((resolve) => setImmediate(resolve));
  callbacks[1](); callbacks[0]();
  assert.equal((await first).ok, false);
  assert.equal((await second).ok, false);
  assert.equal(runtime.downloads.length, 0);
});

test("delayed session reads and writes preserve concurrent filename suggestions", async () => {
  const runtime = loadBackground();
  const urls = [attachmentMessage().url, attachmentMessage().url.replace("31362785", "31362786")];
  runtime.context.chrome.storage.session.get = (key, callback) => setImmediate(() => callback({ [key]: runtime.sessionState[key] }));
  runtime.context.chrome.storage.session.set = (value, callback) => setImmediate(() => { Object.assign(runtime.sessionState, value); callback(); });
  const request = (filename, url) => new Promise((resolve) => runtime.listeners.message(
    { ...attachmentMessage("kosaji-remember-github-attachment-filename", filename), url }, githubSender(), resolve,
  ));
  const results = await Promise.all([request("2026_甲.txt", urls[0]), request("2026_乙.txt", urls[1])]);
  assert.ok(results.every((result) => result.ok));
  const pending = urls.flatMap((url) => Array.from(runtime.sessionState[suggestionStorageKey][url]));
  assert.deepEqual(Array.from(pending, (entry) => entry.filename), ["2026_甲.txt", "2026_乙.txt"]);
  const take = (url) => new Promise((resolve) => runtime.listeners.determiningFilename({ url }, resolve));
  assert.equal((await take(urls[0])).filename, "2026_甲.txt");
  assert.equal((await take(urls[1])).filename, "2026_乙.txt");
  assert.equal(await take(urls[0]), undefined);
});

test("a failed session read cannot replace other pending attachment names with an empty list", () => {
  for (const result of [null, undefined, [], "unavailable"]) {
    const runtime = loadBackground();
    const { session } = runtime.context.chrome.storage;
    const original = session.get;
    const message = attachmentMessage("kosaji-remember-github-attachment-filename");
    const other = { ...message, url: message.url.replace("31362785", "9") };
    assert.equal(send(runtime, other).response.ok, true);
    assert.equal(send(runtime, message).response.ok, true);
    session.get = (_, callback) => {
      session.get = original;
      callback(result);
    };
    assert.equal(send(runtime, { ...message, filename: "2026_新.txt" }).response.ok, false);
    assert.equal(determine(runtime).suggestion, undefined);
    assert.equal(determine(runtime, other.url).suggestion.filename, other.filename);
  }
});

test("background rejects non-GitHub senders and non-attachment URLs", () => {
  const runtime = loadBackground();
  const untrusted = send(runtime, attachmentMessage(), {
    ...githubSender(),
    url: "https://example.com/"
  });
  const invalidUrl = send(runtime, {
    filename: "report.txt",
    type: "kosaji-download-github-attachment",
    url: "https://example.com/report.txt"
  });

  assert.equal(untrusted.keepAlive, false);
  assert.equal(untrusted.response.ok, false);
  assert.equal(invalidUrl.keepAlive, false);
  assert.equal(invalidUrl.response.ok, false);
  assert.equal(runtime.downloads.length, 0);
});

test("only the top-level GitHub document can request downloads, hints or settings", () => {
  const runtime = loadBackground();
  const sender = githubSender();
  const opened = [];
  runtime.context.chrome.runtime.getURL = name => name;
  runtime.context.chrome.tabs = { create(options, callback) { opened.push(options); callback({ id: 8 }); } };
  for (const invalid of [
    { frameId: 1 }, { frameId: undefined }, { tab: undefined }, { tab: { id: -1 } },
    { url: undefined, tab: { id: 7, url: sender.url } }, { url: "about:blank" }
  ]) {
    for (const message of [attachmentMessage(), attachmentMessage("kosaji-remember-github-attachment-filename"),
      { type: "kosaji-open-quick-reply-settings" }, { type: "kosaji-open-comment-ai-settings" }]) {
      const result = send(runtime, message, { ...sender, ...invalid });
      assert.equal(result.keepAlive, false);
      assert.equal(result.response.ok, false);
    }
  }
  assert.deepEqual(opened, []);
  assert.deepEqual(runtime.downloads, []);
  assert.deepEqual(Object.keys(runtime.sessionState[suggestionStorageKey]), []);
});

test("only a trusted sender can open the fixed Quick Replies settings URL", () => {
  const runtime = loadBackground({ permissionGranted: false });
  const opened = [];
  runtime.context.chrome.runtime.getURL = (path) => `chrome-extension://kosaji-extension-id/${path}`;
  runtime.context.chrome.tabs = {
    create({ url }, callback) {
      opened.push(url);
      callback({ id: 7 });
    }
  };
  const message = { type: "kosaji-open-quick-reply-settings", url: "https://example.com/" };

  assert.equal(send(runtime, message, { ...githubSender(), url: message.url }).response.ok, false);
  assert.equal(send(runtime, message, { ...githubSender(), id: "other-extension" }).response.ok, false);
  assert.deepEqual(opened, []);

  const result = send(runtime, message);
  assert.equal(result.keepAlive, true);
  assert.equal(result.response.ok, true);
  assert.deepEqual(opened, ["chrome-extension://kosaji-extension-id/src/options.html#quick-replies"]);
});

test("settings requests report a failed tab creation even if the browser throws", () => {
  const runtime = loadBackground();
  runtime.context.chrome.runtime.getURL = file => "chrome-extension://kosaji-extension-id/" + file;
  const sender = { ...githubSender(), url: "https://github.com/owner/repo/issues/4" };
  for (const type of ["kosaji-open-quick-reply-settings", "kosaji-open-comment-ai-settings"]) {
    runtime.context.chrome.tabs = { create() { throw new Error("Unavailable"); } };
    const result = send(runtime, { type }, sender);
    assert.equal(result.keepAlive, false);
    assert.equal(result.response.ok, false);
    runtime.context.chrome.tabs.create = (_, respond) => respond(undefined);
    assert.equal(send(runtime, { type }, sender).response.ok, false);
  }
});

test("Comment AI settings open from top-level Issue and creation pages", () => {
  const runtime = loadBackground();
  const opened = [];
  runtime.context.chrome.tabs = { create(options, callback) { opened.push(options.url); callback({ id: 1 }); } };
  runtime.context.chrome.runtime.getURL = (file) => "chrome-extension://kosaji-extension-id/" + file;
  const sender = { ...githubSender(), url: "https://github.com/owner/repo/issues/4" };
  const message = { type: "kosaji-open-comment-ai-settings" };
  assert.equal(runtime.listeners.message(message, sender, () => {}), true);
  for (const url of ["https://github.com/owner/repo/issues/new?template=bug.yml", "https://github.com/owner/repo/issues"]) {
    assert.equal(runtime.listeners.message(message, { ...sender, url }, () => {}), true);
  }
  assert.equal(runtime.listeners.message(message, { ...sender, frameId: 1 }, () => {}), false);
  assert.equal(runtime.listeners.message(message, { ...sender, url: "/owner/repo/issues/4" }, () => {}), false);
  assert.equal(runtime.listeners.message(message, { ...sender, url: "https://github.com/owner/repo/pull/4" }, () => {}), false);
  assert.deepEqual(opened, Array(3).fill("chrome-extension://kosaji-extension-id/src/options.html#comment-ai"));
});

test("background refuses downloads and disables stale local state without permission", () => {
  const runtime = loadBackground({ permissionGranted: false });
  const result = send(runtime);

  assert.equal(result.keepAlive, true);
  assert.equal(result.response.ok, false);
  assert.equal(result.response.permissionRequired, true);
  assert.equal(runtime.downloads.length, 0);
  assert.equal(runtime.listeners.determiningFilename, null);
  assert.equal(runtime.localState[attachmentSettingKey], false);
});

test("an inconclusive download permission check never erases the saved choice", () => {
  for (const permissionGranted of [null, "false", 0, "true"]) {
    const runtime = loadBackground({ permissionGranted });
    assert.equal(runtime.localState[attachmentSettingKey], true);
    assert.equal(runtime.listeners.determiningFilename, null);
    assert.equal(send(runtime).response.permissionRequired, true);
    assert.equal(runtime.downloads.length, 0);
    runtime.setPermission(true);
    assert.equal(send(runtime).response.ok, true);
  }
});

test("permission service errors suspend pending filename work without recording a revocation", async () => {
  for (const throws of [true, false]) {
    const runtime = loadBackground();
    send(runtime, attachmentMessage("kosaji-remember-github-attachment-filename"));
    const { permissions, runtime: chromeRuntime } = runtime.context.chrome;
    // A later storage callback has its own lastError, independent of permissions.
    const session = runtime.context.chrome.storage.session;
    const read = session.get;
    session.get = (...args) => queueMicrotask(() => read(...args));
    const contains = permissions.contains;
    permissions.contains = (_details, callback) => {
      if (throws) throw new Error("service unavailable");
      chromeRuntime.lastError = { message: "unavailable" };
      callback(false);
      chromeRuntime.lastError = null;
    };
    const change = { [attachmentSettingKey]: { newValue: true } };
    runtime.listeners.storageChanged(change, "local");
    await Promise.resolve();
    session.get = read;
    assert.equal(runtime.storageWrites.local.length, 0);
    assert.equal(runtime.listeners.determiningFilename, null);
    assert.deepEqual(Object.keys(runtime.sessionState[suggestionStorageKey]), []);
    permissions.contains = contains;
    runtime.listeners.storageChanged(change, "local");
    assert.equal(typeof runtime.listeners.determiningFilename, "function");
    runtime.setPermission(false);
    runtime.listeners.storageChanged(change, "local");
    assert.equal(runtime.localState[attachmentSettingKey], false);
    assert.equal(runtime.listeners.determiningFilename, null);
  }
});

test("a failed menu or filename permission check cannot leave the previous name armed", () => {
  for (const check of ["permission", "setting"]) {
    for (const action of ["menu", "save"]) {
      const runtime = loadBackground();
      const type = "kosaji-remember-github-attachment-filename";
      const other = { ...attachmentMessage(type), url: attachmentMessage().url.replace("31362785", "42") };
      assert.equal(send(runtime, attachmentMessage(type, "2026_古い.txt")).response.ok, true);
      assert.equal(send(runtime, other).response.ok, true);
      const { permissions, storage } = runtime.context.chrome;
      const target = check === "permission" ? permissions : storage.local;
      const method = check === "permission" ? "contains" : "get";
      const original = target[method];
      target[method] = (_, callback) => callback(undefined);
      if (action === "menu") assert.equal(send(runtime, attachmentMessage(type)).response.ok, false);
      else assert.equal(determine(runtime).suggestion, undefined);
      target[method] = original;
      assert.equal(determine(runtime).suggestion, undefined, check + "/" + action);
      assert.equal(determine(runtime, other.url).suggestion.filename, other.filename);
      assert.equal(runtime.storageWrites.local.length, 0);
    }
  }
});

test("right-click suggestions override Save Link As filenames once", () => {
  const runtime = loadBackground();
  const result = send(runtime, attachmentMessage(
    "kosaji-remember-github-attachment-filename"
  ));

  assert.equal(result.response.ok, true);
  const first = determine(runtime);
  assert.equal(first.suggestion.filename, "2026_福島.txt");
  const second = determine(runtime);
  assert.equal(second.suggestion, undefined);
});

test("Save Link As cannot overtake a pending context menu or apply an older label", () => {
  const runtime = loadBackground();
  const checks = [];
  runtime.context.chrome.permissions.contains = (_, callback) => checks.push(callback);
  const replies = [], suggestions = [];
  const remember = filename => runtime.listeners.message(
    attachmentMessage("kosaji-remember-github-attachment-filename", filename), githubSender(),
    response => replies.push(response.ok));
  const take = () => runtime.listeners.determiningFilename({ url: attachmentMessage().url },
    value => suggestions.push(value?.filename));
  remember("2026_甲.txt");
  remember("2026_乙.txt");
  take();
  while (checks.length) checks.pop()(true);
  take();
  while (checks.length) checks.pop()(true);
  assert.deepEqual(replies, [true, true]);
  assert.deepEqual(suggestions, ["2026_乙.txt", undefined]);
});

test("a menu without a replacement name retires only that URL in gesture order", () => {
  const runtime = loadBackground();
  const message = attachmentMessage("kosaji-remember-github-attachment-filename");
  const other = { ...message, url: message.url.replace("31362785", "13") };
  const clear = { type: "kosaji-clear-github-attachment-filename", url: message.url };
  assert.equal(send(runtime, message).response.ok, true);
  assert.equal(send(runtime, other).response.ok, true);
  assert.equal(send(runtime, clear, { ...githubSender(), frameId: 1 }).response.ok, false);
  for (const url of [new URL(message.url).pathname, "https://example.invalid/report", "https://github.com/org/repo"]) {
    assert.equal(send(runtime, { ...clear, url }).response.ok, false);
  }
  assert.ok(runtime.sessionState[suggestionStorageKey][message.url]);
  const checks = [], results = [];
  const { permissions } = runtime.context.chrome;
  const contains = permissions.contains;
  permissions.contains = (_, callback) => checks.push(callback);
  runtime.listeners.message(clear, githubSender(), response => results.push(response.ok));
  runtime.listeners.determiningFilename({ url: message.url }, value => results.push(value?.filename));
  runtime.listeners.message(message, githubSender(), response => results.push(response.ok));
  while (checks.length) checks.shift()(true);
  permissions.contains = contains;
  assert.deepEqual(results, [true, undefined, true]);
  assert.equal(determine(runtime).suggestion.filename, message.filename);
  assert.equal(determine(runtime, other.url).suggestion.filename, other.filename);
  assert.equal(runtime.downloads.length, 0);
});

test("a new context menu cannot rename a download that was already starting", () => {
  const runtime = loadBackground();
  const checks = [];
  runtime.context.chrome.permissions.contains = (_, callback) => checks.push(callback);
  const names = [];
  runtime.listeners.determiningFilename({ url: attachmentMessage().url }, value => names.push(value?.filename));
  send(runtime, attachmentMessage("kosaji-remember-github-attachment-filename"));
  while (checks.length) checks.pop()(true);
  assert.deepEqual(names, [undefined]);
  runtime.context.chrome.permissions.contains = (_, callback) => callback(true);
  assert.equal(determine(runtime).suggestion.filename, "2026_福島.txt");
});

test("revocation during the session read cannot reinstall a listener or persist a menu hint", () => {
  const runtime = loadBackground();
  const reads = [], replies = [];
  runtime.context.chrome.storage.session.get = (key, callback) => reads.push(() => callback({ [key]: runtime.sessionState[key] }));
  runtime.listeners.message(attachmentMessage("kosaji-remember-github-attachment-filename"), githubSender(),
    response => replies.push(response.ok));
  runtime.listeners.permissionRemoved({ permissions: ["downloads"] });
  while (reads.length) reads.shift()();
  assert.deepEqual(replies, [false]);
  assert.equal(runtime.listeners.determiningFilename, null);
  assert.ok(runtime.storageWrites.session.every(write => !Object.keys(write[suggestionStorageKey]).length));
});

test("a persisted right-click suggestion survives a service worker restart", () => {
  const sessionState = {};
  const firstWorker = loadBackground({ sessionState });
  const remembered = send(firstWorker, attachmentMessage(
    "kosaji-remember-github-attachment-filename"
  ));
  assert.equal(remembered.response.ok, true);
  assert.equal(
    sessionState[suggestionStorageKey][attachmentMessage().url][0].filename,
    "2026_福島.txt"
  );

  const restartedWorker = loadBackground({ sessionState });
  const determined = determine(restartedWorker);
  assert.equal(determined.suggestion.filename, "2026_福島.txt");
  assert.equal(Object.keys(sessionState[suggestionStorageKey]).length, 0);
});

test("shortened filename evidence survives a worker restart without accepting tampering", () => {
  const sessionState = {};
  const runtime = loadBackground({ sessionState });
  const originalFilename = `資料_${"a".repeat(235)}.txt`;
  const url = `https://github.com/user-attachments/files/1/_${"a".repeat(235)}.txt`;
  const request = runtime.context.KosajiGithubAttachments.filenameSuggestionForLink({
    href: url, textContent: originalFilename
  });
  assert.equal(send(runtime, request).response.ok, true);
  const restarted = loadBackground({ sessionState });
  const result = determine(restarted, url);
  assert.equal(result.suggestion.filename, request.filename);
  assert.ok(Buffer.byteLength(result.suggestion.filename) <= 240);

  send(runtime, request);
  sessionState[suggestionStorageKey][url][0].originalFilename = "unrelated日本語.txt";
  const tampered = loadBackground({ sessionState });
  assert.equal(determine(tampered, url).suggestion, undefined);
});

test("a service worker wake deletes expired filename suggestions", () => {
  const message = attachmentMessage(
    "kosaji-remember-github-attachment-filename"
  );
  const sessionState = {
    [suggestionStorageKey]: {
      [message.url]: [{
        expiresAt: Date.now() - 1,
        filename: message.filename,
        id: "expired-suggestion",
        kind: "context"
      }]
    }
  };

  loadBackground({ sessionState });

  assert.equal(Object.keys(sessionState[suggestionStorageKey]).length, 0);
});

test("a menu hint expires one minute after the gesture even during permission and storage work", () => {
  const message = attachmentMessage("kosaji-remember-github-attachment-filename");
  for (const stage of ["authorization", "remember", "consume"]) {
    const runtime = loadBackground();
    let now = 1000;
    runtime.context.Date = { now: () => now };
    let done;
    const replies = [];
    if (stage === "authorization") {
      runtime.context.chrome.permissions.contains = (_, callback) => { done = () => callback(true); };
    }
    const delayWrite = () => {
      const session = runtime.context.chrome.storage.session;
      const set = session.set;
      session.set = (value, callback) => {
        session.set = set;
        done = () => set(value, callback);
      };
    };
    if (stage === "remember") delayWrite();
    runtime.listeners.message(message, githubSender(), result => replies.push(result.ok));
    const names = [];
    if (stage === "consume") {
      now += 59999;
      delayWrite();
      runtime.listeners.determiningFilename({ url: message.url }, result => names.push(result?.filename));
    }
    now = 61000;
    done();
    assert.deepEqual(replies, [stage === "consume"], stage);
    assert.deepEqual(names, stage === "consume" ? [undefined] : [], stage);
    assert.deepEqual(Object.keys(runtime.sessionState[suggestionStorageKey]), [], stage);
  }
});

test("only one unambiguous, short-lived menu hint can survive per canonical URL", () => {
  const { url, filename } = attachmentMessage();
  const hint = { filename, id: "one", kind: "context", expiresAt: Date.now() + 30000 };
  for (const entry of [
    { [url]: [hint, { ...hint, id: "two", filename: "2026_別名.txt" }] },
    { [url]: [{ ...hint, expiresAt: Date.now() + 600000 }] },
    { [url]: [{ ...hint, id: "" }] },
    { [new URL(url).pathname]: [hint] }
  ]) {
    const sessionState = { [suggestionStorageKey]: entry };
    const runtime = loadBackground({ sessionState });
    assert.deepEqual(Object.keys(sessionState[suggestionStorageKey]), []);
    assert.equal(determine(runtime).suggestion, undefined);
  }
});

test("reversed direct filename events retain each download's name and menu hints", () => {
  const runtime = loadBackground();
  send(runtime, attachmentMessage("kosaji-remember-github-attachment-filename", "2026_メニュー.txt"));
  send(runtime, attachmentMessage("kosaji-download-github-attachment", "2026_日本.txt"));
  send(runtime, attachmentMessage("kosaji-download-github-attachment", "2026_資料.txt"));
  for (const index of [1, 0]) {
    const download = runtime.downloads[index];
    let result = "not-called";
    const keepAlive = runtime.listeners.determiningFilename({
      id: 42 + index, url: download.url, filename: download.filename,
      byExtensionId: runtime.context.chrome.runtime.id,
    }, value => { result = value; });
    assert.equal(keepAlive, false);
    assert.equal(result, undefined, "Chrome retains the exact download() filename");
  }
  assert.deepEqual(runtime.downloads.map(value => value.filename), ["2026_日本.txt", "2026_資料.txt"]);
  assert.equal(determine(runtime).suggestion.filename, "2026_メニュー.txt");
  assert.equal(determine(runtime).suggestion, undefined);
});

test("old uncorrelated direct suggestions are dropped on worker restart", () => {
  const message = attachmentMessage();
  const runtime = loadBackground({ sessionState: { [suggestionStorageKey]: {
    [message.url]: [{ id: "old-direct", kind: "direct", filename: message.filename, expiresAt: Date.now() + 60000 }]
  } } });
  assert.equal(determine(runtime).suggestion, undefined);
});

test("a missing direct download ID reports uncertainty without storing a URL hint", () => {
  for (const downloadId of [null, -1, "42", 1.5]) {
    const runtime = loadBackground({ downloadId });
    const result = send(runtime);
    assert.equal(result.response.ok, false);
    assert.equal(result.response.unconfirmed, true);
    assert.equal(Object.keys(runtime.sessionState[suggestionStorageKey]).length, 0);
  }
});

test("direct downloads cannot start after a suspended worker misses the gesture or check deadline", () => {
  for (const [deadline, elapsed] of [[undefined, 5000], [2000, 1000], [999999, 5000], [2001, 1000]]) {
    const runtime = loadBackground();
    let now = 1000, resume;
    runtime.context.Date = { now: () => now };
    runtime.context.chrome.storage.local.get = (key, callback) => { resume = () => callback({ [key]: true }); };
    const replies = [];
    const message = { ...attachmentMessage(), downloadDeadlineMs: deadline };
    runtime.listeners.message(message, githubSender(), response => replies.push(response.ok));
    now += elapsed;
    resume();
    resume();
    runtime.expire();
    const valid = deadline === 2001;
    assert.deepEqual(replies, [valid]);
    assert.equal(runtime.downloads.length, Number(valid));
    assert.equal(runtime.timers.size, 0);
  }
  for (const deadline of [null, "2000", 1000, -1, NaN]) {
    const runtime = loadBackground();
    runtime.context.Date = { now: () => 1000 };
    const response = send(runtime, { ...attachmentMessage(), downloadDeadlineMs: deadline });
    assert.equal(response.response.ok, false);
    assert.equal(runtime.downloads.length, 0);
  }
});

test("a stalled permission or preference check falls back once without starting a late download", () => {
  for (const stage of ["permission", "preference"]) {
    const runtime = loadBackground();
    const chrome = runtime.context.chrome;
    const replies = [];
    let resume;
    if (stage === "permission") chrome.permissions.contains = (_, callback) => { resume = () => callback(true); };
    else chrome.storage.local.get = (key, callback) => { resume = () => callback({ [key]: true }); };
    runtime.listeners.message(attachmentMessage(), githubSender(), response => replies.push(response.ok));
    runtime.expire();
    assert.deepEqual(replies, [false]);
    resume();
    assert.deepEqual(replies, [false]);
    assert.equal(runtime.downloads.length, 0);
    assert.equal(runtime.timers.size, 0);
  }
  const runtime = loadBackground();
  const replies = [];
  let finish;
  runtime.context.chrome.downloads.download = (_, callback) => { finish = callback; };
  runtime.listeners.message(attachmentMessage(), githubSender(), response => replies.push(response.ok));
  runtime.expire();
  assert.deepEqual(replies, [], "a download already handed to Chrome must not trigger a second navigation");
  finish(1);
  assert.deepEqual(replies, [true]);
});

test("filename checks enforce elapsed time even when the browser resumes callbacks before timers", () => {
  for (const action of ["remember", "save"]) {
    for (const stage of ["permission", "read", "write"]) {
      const runtime = loadBackground();
      let now = 1000;
      runtime.context.Date = { now: () => now };
      const message = attachmentMessage("kosaji-remember-github-attachment-filename");
      assert.equal(send(runtime, message).response.ok, true);
      const { permissions, storage } = runtime.context.chrome;
      const service = stage === "permission" ? permissions : storage.session;
      const method = stage === "permission" ? "contains" : stage === "read" ? "get" : "set";
      const original = service[method];
      let resume;
      service[method] = (arg, callback) => {
        service[method] = original;
        original(arg, response => { resume = () => callback(response); });
      };
      const results = [];
      if (action === "remember") runtime.listeners.message(message, githubSender(), response => results.push(response.ok));
      else runtime.listeners.determiningFilename({ url: message.url }, value => results.push(Boolean(value)));
      now += 5000;
      resume();
      runtime.expire();
      assert.deepEqual(results, [false], action + "/" + stage);
      assert.equal(determine(runtime).suggestion, undefined);
      assert.equal(runtime.timers.size, 0);
    }
  }
});

test("a queued filename check starts with the time left from the original event", () => {
  const runtime = loadBackground();
  let now = 1000, finish;
  runtime.context.Date = { now: () => now };
  const { session } = runtime.context.chrome.storage;
  const original = session.get;
  session.get = (key, callback) => {
    session.get = original;
    finish = () => original(key, callback);
  };
  const replies = [];
  const message = attachmentMessage("kosaji-remember-github-attachment-filename");
  runtime.listeners.message(message, githubSender(), response => replies.push(response.ok));
  runtime.listeners.message(message, githubSender(), response => replies.push(response.ok));
  now += 5001;
  finish();
  assert.deepEqual(replies, [false, false]);
  assert.equal(determine(runtime).suggestion, undefined);
  assert.equal(runtime.timers.size, 0);
});

test("stalled filename checks release Chrome and the queue, then ignore late callbacks", () => {
  for (const stage of ["permission", "read", "write"]) {
    const runtime = loadBackground();
    const message = attachmentMessage("kosaji-remember-github-attachment-filename");
    send(runtime, message);
    const { permissions, storage } = runtime.context.chrome;
    const owner = stage === "permission" ? permissions : storage.session;
    const method = stage === "permission" ? "contains" : stage === "read" ? "get" : "set";
    const original = owner[method];
    let resume;
    owner[method] = (input, callback) => {
      owner[method] = original;
      original(input, result => { resume = () => callback(result); });
    };
    const results = [];
    runtime.listeners.determiningFilename({ url: message.url }, value => results.push(value?.filename));
    runtime.expire();
    assert.deepEqual(results, [undefined], stage);
    assert.equal(determine(runtime).suggestion, undefined, "the timed-out download cannot rename a later one");
    assert.equal(send(runtime, { ...message, filename: "2026_新.txt" }).response.ok, true);
    resume();
    assert.deepEqual(results, [undefined]);
    assert.equal(determine(runtime).suggestion.filename, "2026_新.txt");
    assert.equal(runtime.timers.size, 0);
  }
});

test("revoking download permission clears local enablement and pending filenames", () => {
  const runtime = loadBackground();
  send(runtime, attachmentMessage("kosaji-remember-github-attachment-filename"));

  runtime.listeners.permissionRemoved({ permissions: ["downloads"] });

  assert.equal(runtime.listeners.determiningFilename, null);
  assert.equal(runtime.localState[attachmentSettingKey], false);
  assert.equal(Object.keys(runtime.sessionState[suggestionStorageKey]).length, 0);
});

test("a queued Save Link As falls back on time even if an earlier menu check stalls", () => {
  const runtime = loadBackground();
  const message = attachmentMessage("kosaji-remember-github-attachment-filename");
  const replies = [];
  send(runtime, message);
  const { session } = runtime.context.chrome.storage;
  const read = session.get;
  const delayed = [];
  session.get = (key, callback) => delayed.push(() => read(key, callback));
  runtime.listeners.message(message, githubSender(), result => replies.push(result.ok));
  runtime.listeners.determiningFilename({ url: message.url }, result => replies.push(result?.filename));
  runtime.expire();
  assert.deepEqual(replies, [false, undefined]);
  session.get = read;
  for (const resume of delayed) resume();
  assert.deepEqual(replies, [false, undefined]);
  assert.equal(determine(runtime).suggestion, undefined);
  assert.equal(runtime.timers.size, 0);
});

test("granting download permission completes local enablement", () => {
  const runtime = loadBackground({ featureEnabled: false, permissionGranted: false });
  runtime.setPermission(true);

  runtime.listeners.permissionAdded({ permissions: ["downloads"] });

  assert.equal(runtime.localState[attachmentSettingKey], true);
  assert.equal(typeof runtime.listeners.determiningFilename, "function");
});

test("a later permission revocation wins over an earlier grant", () => {
  const runtime = loadBackground({ featureEnabled: false, permissionGranted: false });
  runtime.setPermission(true);
  runtime.listeners.permissionAdded({ permissions: ["downloads"] });
  runtime.setPermission(false);
  runtime.listeners.permissionRemoved({ permissions: ["downloads"] });

  assert.equal(runtime.localState[attachmentSettingKey], false);
  assert.equal(runtime.listeners.determiningFilename, null);
});

test("delayed enablement checks never override a later revocation or grant", () => {
  for (const staleGrant of [true, false]) {
    const runtime = loadBackground();
    const permissions = runtime.context.chrome.permissions;
    let finish;
    permissions.contains = (_, callback) => { finish = callback; };
    runtime.listeners.storageChanged({ [attachmentSettingKey]: { newValue: true } }, "local");
    runtime.listeners.permissionRemoved({ permissions: ["downloads"] });
    if (!staleGrant) runtime.listeners.permissionAdded({ permissions: ["downloads"] });
    const writes = runtime.storageWrites.local.length;
    finish(staleGrant);
    assert.equal(runtime.storageWrites.local.length, writes);
    assert.equal(runtime.localState[attachmentSettingKey], !staleGrant);
    assert.equal(Boolean(runtime.listeners.determiningFilename), !staleGrant);
  }
});

test("a failed cleanup cannot restore pre-disable hints when download access returns", () => {
  for (const stage of ["read", "write", "timeout"]) {
    const runtime = loadBackground();
    const { session } = runtime.context.chrome.storage;
    const message = attachmentMessage("kosaji-remember-github-attachment-filename");
    assert.equal(send(runtime, message).response.ok, true);
    const method = stage === "write" ? "set" : "get";
    const original = session[method];
    session[method] = () => { if (stage !== "timeout") throw new Error("unavailable"); };
    runtime.listeners.storageChanged({ [attachmentSettingKey]: { newValue: false } }, "local");
    runtime.expire();
    assert.equal(runtime.listeners.determiningFilename, null);
    assert.ok(runtime.sessionState[suggestionStorageKey][message.url]);
    // A second failure while re-enabling must also leave cleanup pending.
    runtime.listeners.storageChanged({ [attachmentSettingKey]: { newValue: true } }, "local");
    runtime.expire();
    session[method] = original;
    assert.equal(determine(runtime).suggestion, undefined, stage);
    assert.equal(send(runtime, message).response.ok, true);
    assert.equal(determine(runtime).suggestion.filename, message.filename);
    assert.equal(runtime.timers.size, 0);
  }
});

test("turning the local feature off removes the global filename listener and queue", () => {
  const runtime = loadBackground();
  send(runtime, attachmentMessage("kosaji-remember-github-attachment-filename"));

  runtime.listeners.storageChanged({
    [attachmentSettingKey]: { newValue: false, oldValue: true }
  }, "local");

  assert.equal(runtime.listeners.determiningFilename, null);
  assert.equal(Object.keys(runtime.sessionState[suggestionStorageKey]).length, 0);
});

test("an in-flight filename event fails closed after the feature is disabled", () => {
  const runtime = loadBackground();
  send(runtime, attachmentMessage("kosaji-remember-github-attachment-filename"));
  const inFlightListener = runtime.listeners.determiningFilename;
  runtime.localState[attachmentSettingKey] = false;
  let suggestion = "not-called";

  const keepAlive = inFlightListener({ url: attachmentMessage().url }, (value) => {
    suggestion = value;
  });

  assert.equal(keepAlive, true);
  assert.equal(suggestion, undefined);
  assert.equal(
    runtime.sessionState[suggestionStorageKey][attachmentMessage().url].length,
    1
  );
});

test("unrelated downloads are ignored synchronously", () => {
  const runtime = loadBackground();
  let suggestion = "not-called";

  const keepAlive = runtime.listeners.determiningFilename({
    url: "https://example.com/report.txt"
  }, (value) => {
    suggestion = value;
  });

  assert.equal(keepAlive, false);
  assert.equal(suggestion, undefined);
  assert.equal(Object.keys(runtime.sessionState[suggestionStorageKey]).length, 0);
});

test("a relative download URL never consumes a GitHub context-menu hint", () => {
  const runtime = loadBackground();
  const message = attachmentMessage("kosaji-remember-github-attachment-filename");
  send(runtime, message);
  const invalid = determine(runtime, new URL(message.url).pathname);
  assert.equal(invalid.keepAlive, false);
  assert.equal(invalid.suggestion, undefined);
  assert.equal(determine(runtime).suggestion.filename, message.filename);
});

test("direct Chrome download failures are reported without consuming context hints", () => {
  const runtime = loadBackground();
  send(runtime, attachmentMessage("kosaji-remember-github-attachment-filename", "2026_メニュー.txt"));
  runtime.context.chrome.downloads.download = () => { throw new Error("downloads API unavailable"); };
  assert.equal(send(runtime).response.ok, false);
  runtime.context.chrome.downloads.download = (_options, callback) => {
    runtime.context.chrome.runtime.lastError = { message: "Download interrupted" };
    callback(42);
    runtime.context.chrome.runtime.lastError = null;
  };
  assert.equal(send(runtime).response.ok, false);
  assert.equal(determine(runtime).suggestion.filename, "2026_メニュー.txt");
});
