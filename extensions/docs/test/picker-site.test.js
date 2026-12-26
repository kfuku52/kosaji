import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { runInNewContext } from "node:vm";

const root = resolve(".");
const index = readFileSync(resolve(root, "picker-site/index.html"), "utf8");
const runtime = readFileSync(resolve(root, "picker-site/picker.js"), "utf8");
const configuration = readFileSync(
  resolve(root, "picker-site/config.template.js"),
  "utf8",
);
const firebase = JSON.parse(
  readFileSync(resolve(root, "firebase.json"), "utf8"),
);

test("hosted Picker isolates the token from requests and Kosaji infrastructure", () => {
  assert.match(index, /name="referrer" content="strict-origin"/);
  assert.match(index, /default-src 'none'/);
  assert.doesNotMatch(index, /src="https:\/\/apis\.google\.com\/js\/api\.js"/);
  assert.match(runtime, /script\.src = "https:\/\/apis\.google\.com\/js\/api\.js"/);
  assert.doesNotMatch(index, /<script(?![^>]+src=)/);
  assert.match(runtime, /location\.hash\.slice\(1\)/);
  assert.match(runtime, /history\.replaceState/);
  assert.ok(
    runtime.indexOf("history.replaceState")
      < runtime.indexOf('script.src = "https://apis.google.com/js/api.js"'),
  );
  assert.doesNotMatch(runtime, /\bfetch\s*\(/);
  assert.doesNotMatch(runtime, /localStorage|sessionStorage|indexedDB|document\.cookie/);
  const pickerHeaders = Object.fromEntries(
    firebase.hosting.headers
      .find((entry) => entry.source === "/picker/**")
      .headers
      .map(({ key, value }) => [key.toLowerCase(), value]),
  );
  assert.equal(pickerHeaders["cache-control"], "no-store");
  assert.equal(pickerHeaders["referrer-policy"], "strict-origin");
  assert.equal(pickerHeaders["x-frame-options"], "DENY");
  assert.match(pickerHeaders["content-security-policy"], /frame-ancestors 'none'/);
  assert.match(index, /style-src 'self' 'unsafe-inline'/);
  assert.match(pickerHeaders["content-security-policy"], /style-src 'self' 'unsafe-inline'/);
  assert.match(pickerHeaders["content-security-policy"], /script-src 'self' https:\/\/apis\.google\.com;/);
  assert.doesNotMatch(pickerHeaders["content-security-policy"], /script-src[^;]*'unsafe-inline'/);
  assert.ok(firebase.hosting.predeploy.includes("node scripts/verify-hosted-picker-deploy.js"));
});

test("hosted Picker permits only the configured callback", () => {
  assert.ok(configuration.includes('"https://__EXTENSION_ID__.chromiumapp.org/picker"'));
  assert.equal(configuration.match(/chromiumapp/g).length, 1);
  assert.match(runtime, /callbackUrls\?\.includes\(callback\.toString\(\)\)/);
  assert.match(runtime, /parameters\.getAll\(key\)\.length !== 1/);
});

test("hosted Picker clears credentials and returns only a validated Docs ID", () => {
  const execution = executePicker({
    callbackData: {
      action: "picked",
      docs: [{
        id: "1Abcdefghijklmnop",
        mimeType: "application/vnd.google-apps.document",
      }],
    },
  });
  assert.deepEqual(execution.historyValues, ["/picker/"]);
  assert.equal(execution.builder.oauthToken, "test-oauth-token-value");
  assert.equal(execution.builder.origin, "https://picker.example.invalid");
  assert.equal(execution.builder.mimeTypes, "application/vnd.google-apps.document");
  assert.equal(execution.visible, true);
  assert.equal(
    execution.replacedUrl,
    "https://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.chromiumapp.org/picker"
      + "?state=abcdefghijklmnopqrstuvwxyzABCDEFG&document_id=1Abcdefghijklmnop",
  );
  assert.equal(execution.status, "Opening the selected Google Doc…");
});

test("hosted Picker rejects duplicate request data and non-Docs results", () => {
  const duplicate = executePicker({
    hash: validHash() + "&state=abcdefghijklmnopqrstuvwxyzABCDEFG",
  });
  assert.deepEqual(duplicate.historyValues, ["/picker/"]);
  assert.equal(duplicate.loadCount, 0);
  assert.equal(
    duplicate.status,
    "This Picker request is invalid. Close this window and try again.",
  );

  const wrongMime = executePicker({
    callbackData: {
      action: "picked",
      docs: [{ id: "1Abcdefghijklmnop", mimeType: "application/pdf" }],
    },
  });
  assert.equal(
    wrongMime.replacedUrl,
    "https://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.chromiumapp.org/picker"
      + "?state=abcdefghijklmnopqrstuvwxyzABCDEFG&error=invalid_selection",
  );

  const cancelled = executePicker({
    callbackData: { action: "cancel" },
  });
  assert.equal(
    cancelled.replacedUrl,
    "https://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.chromiumapp.org/picker"
      + "?state=abcdefghijklmnopqrstuvwxyzABCDEFG&error=cancelled",
  );
});

test("Picker multi-selection returns every validated identity and preserves old single-selection requests", () => {
  const docs = ["1Abcdefghijklmnop", "2OtherDocumentId"].map(id => ({ id, mimeType: "application/vnd.google-apps.document" }));
  const multi = executePicker({ hash: validHash() + "&multiselect=1", callbackData: { action: "picked", docs } });
  assert.equal(multi.builder.feature, "multiselectEnabled");
  assert.equal(multi.builder.maxItems, 32);
  assert.deepEqual(new URL(multi.replacedUrl).searchParams.getAll("document_id"), docs.map(d => d.id));
  assert.equal(multi.status, "Opening the selected Google Docs…");
  assert.equal(executePicker().builder.feature, undefined);
  assert.match(executePicker({ callbackData: { action: "picked", docs } }).replacedUrl, /error=invalid_selection$/);
  for (const invalid of [[], [docs[0], docs[0]], [docs[0], { ...docs[1], id: "../invalid" }],
    [docs[0], { ...docs[1], mimeType: "application/pdf" }], Array.from({ length: 33 }, (_, i) => ({ ...docs[0], id: `DocumentIdentity${i}` }))]) {
    const result = executePicker({ hash: validHash() + "&multiselect=1", callbackData: { action: "picked", docs: invalid } });
    const callback = new URL(result.replacedUrl);
    assert.equal(callback.searchParams.get("error"), "invalid_selection");
    assert.equal(callback.searchParams.has("document_id"), false);
  }
  for (const extra of ["&multiselect=0", "&multiselect=1&multiselect=1"]) {
    assert.equal(executePicker({ hash: validHash() + extra }).loadCount, 0);
  }
});

test("Picker rejects missing entries and checks the size before inspecting any selection", () => {
  const valid = { id: "1Abcdefghijklmnop", mimeType: "application/vnd.google-apps.document" };
  const hash = validHash() + "&multiselect=1";
  const full = Array.from({ length: 32 }, (_, i) => ({ ...valid, id: `FixtureDocument${i}` }));
  const accepted = executePicker({ hash, callbackData: { action: "picked", docs: full } });
  assert.deepEqual(new URL(accepted.replacedUrl).searchParams.getAll("document_id"), full.map(doc => doc.id));
  const oversized = Array(33).fill(valid);
  Object.defineProperty(oversized, 0, { get() { assert.fail("oversized selection was read"); } });
  for (const docs of [oversized, Array(1), [valid, , full[0]], [valid, null], [{ ...valid, mimeType: null }]]) {
    const picker = executePicker({ hash });
    picker.select({ action: "picked", docs });
    const result = new URL(picker.replacedUrl);
    assert.equal(result.searchParams.get("error"), "invalid_selection");
    assert.equal(result.searchParams.has("document_id"), false);
  }
});

test("hosted Picker offers recovery without timing out a user who is still choosing", () => {
  const slow = executePicker();
  assert.equal(slow.recoveryHidden, true);
  assert.deepEqual(slow.timerDelays, [15_000, 30_000]);
  slow.advanceTimers();
  assert.equal(slow.recoveryHidden, false);
  assert.equal(slow.replacedUrl, undefined);
  slow.select({
    action: "picked",
    docs: [{ id: "1Abcdefghijklmnop", mimeType: "application/vnd.google-apps.document" }],
  });
  assert.match(slow.replacedUrl, /document_id=1Abcdefghijklmnop$/);
  assert.equal(slow.recoveryHidden, true);
  slow.useRecovery();
  assert.match(slow.replacedUrl, /document_id=1Abcdefghijklmnop$/);

  const stuck = executePicker();
  stuck.advanceTimers();
  stuck.useRecovery();
  assert.equal(
    stuck.replacedUrl,
    "https://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.chromiumapp.org/picker"
      + "?state=abcdefghijklmnopqrstuvwxyzABCDEFG&error=unavailable",
  );

  const late = executePicker({ deferApiLoad: true });
  late.advanceTimers();
  assert.match(late.replacedUrl, /error=unavailable$/);
  late.completeApiLoad();
  assert.equal(late.visible, false);
  assert.equal(late.loadCount, 0);
  assert.equal(late.builder.oauthToken, undefined);
});

test("Picker instructions match the requested selection limit and language throughout the flow", () => {
  const single = executePicker();
  assert.match(single.instructions, /one Google Doc/);
  const multi = executePicker({ hash: validHash() + "&multiselect=1" });
  assert.match(multi.instructions, /32 Google Docs/);
  assert.doesNotMatch(multi.instructions, /one Google Doc/);
  assert.match(multi.status, /previously selected/);

  const hash = validHash().replace("en-US", "ja-JP") + "&multiselect=1";
  const picker = executePicker({ hash, deferApiLoad: true });
  assert.equal(picker.lang, "ja");
  assert.match(picker.title, /文書/);
  assert.match(picker.instructions, /32 件/);
  assert.match(picker.privacy, /トークン/);
  assert.match(picker.status, /読み込/);
  picker.completeApiLoad();
  assert.equal(picker.builder.locale, "ja");
  assert.match(picker.status, /以前/);
  picker.advanceTimers();
  assert.match(picker.recoveryLabel, /やり直/);
  picker.useRecovery();
  assert.match(picker.status, /選択できません/);
  assert.match(picker.replacedUrl, /error=unavailable$/);
  assert.match(executePicker({ hash, callbackData: { action: "cancel" } }).status, /選択されません/);
  assert.match(executePicker({ hash: hash + "&multiselect=0" }).status, /無効/);

  const fallback = executePicker({ hash: validHash().replace("en-US", "fr-FR") });
  assert.equal(fallback.builder.locale, "fr");
  assert.equal(fallback.lang, "en");
  assert.equal(fallback.instructions, single.instructions);
});

test("hosted Picker production builds fail closed without a valid API key", () => {
  const missing = spawnSync(process.execPath, ["scripts/build-picker-site.js"], {
    cwd: root,
    env: {
      ...process.env,
      KOSAJI_DOCS_REQUIRE_HOSTED_PICKER_CONFIG: "1",
      KOSAJI_DOCS_HOSTED_PICKER_API_KEY: "",
    },
    encoding: "utf8",
  });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /production configuration is required/i);

  const malformed = spawnSync(process.execPath, ["scripts/build-picker-site.js"], {
    cwd: root,
    env: {
      ...process.env,
      KOSAJI_DOCS_HOSTED_PICKER_API_KEY: "not-a-key",
    },
    encoding: "utf8",
  });
  assert.notEqual(malformed.status, 0);
  assert.match(malformed.stderr, /KOSAJI_DOCS_HOSTED_PICKER_API_KEY is invalid/);
});

test("hosted Picker deployment rejects placeholders, stale source, and unexpected files", () => {
  const temporary = mkdtempSync(join(tmpdir(), "kosaji-docs-picker-"));
  const site = join(temporary, "site");
  try {
    const placeholder = spawnSync(process.execPath, ["scripts/build-picker-site.js"], {
      cwd: root,
      env: {
        ...process.env,
        KOSAJI_DOCS_PICKER_OUTPUT_DIR: site,
      },
      encoding: "utf8",
    });
    assert.equal(placeholder.status, 0, placeholder.stderr);
    const rejected = verifyDeployment(site);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /does not contain production API configuration/);

    const built = spawnSync(process.execPath, ["scripts/build-picker-site.js"], {
      cwd: root,
      env: {
        ...process.env,
        KOSAJI_DOCS_PICKER_OUTPUT_DIR: site,
        KOSAJI_DOCS_EXTENSION_ID: "b".repeat(32),
        KOSAJI_DOCS_PROJECT_NUMBER: "123456789012",
        KOSAJI_DOCS_HOSTED_PICKER_API_KEY: `AIza${"A".repeat(35)}`,
        KOSAJI_DOCS_REQUIRE_HOSTED_PICKER_CONFIG: "1",
      },
      encoding: "utf8",
    });
    assert.equal(built.status, 0, built.stderr);
    const config = readFileSync(join(site, "picker/config.js"), "utf8");
    assert.ok(config.includes("https://" + "b".repeat(32) + ".chromiumapp.org/picker"));
    assert.ok(config.includes('appId: "123456789012"'));
    const verified = verifyDeployment(site);
    assert.equal(verified.status, 0, verified.stderr);

    writeFileSync(join(site, "picker", "unexpected.txt"), "unexpected");
    const unexpected = verifyDeployment(site);
    assert.notEqual(unexpected.status, 0);
    assert.match(unexpected.stderr, /contains unexpected files/);

    rmSync(join(site, "picker", "unexpected.txt"));
    writeFileSync(join(site, "picker", "picker.js"), `${runtime}\n// stale`);
    const stale = verifyDeployment(site);
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /deployment is stale/);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

function verifyDeployment(directory) {
  return spawnSync(process.execPath, ["scripts/verify-hosted-picker-deploy.js"], {
    cwd: root,
    env: {
      ...process.env,
      KOSAJI_DOCS_PICKER_DEPLOY_DIR: directory,
    },
    encoding: "utf8",
  });
}

function validHash() {
  return "#access_token=test-oauth-token-value"
    + "&redirect_uri=https%3A%2F%2Fbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.chromiumapp.org%2Fpicker"
    + "&state=abcdefghijklmnopqrstuvwxyzABCDEFG"
    + "&hl=en-US";
}

function executePicker({ hash = validHash(), callbackData, deferApiLoad = false } = {}) {
  const status = { textContent: "" };
  const instructions = {}, privacy = {};
  const recovery = { hidden: true, listeners: {}, addEventListener(type, listener) {
    this.listeners[type] = listener;
  } };
  const historyValues = [];
  const builder = {};
  const timers = new Map();
  let nextTimerId = 0;
  let replacedUrl;
  let visible = false;
  let loadCount = 0;
  let callback;
  let apiScript;
  const events = [];
  class DocsView {
    setMimeTypes(value) {
      builder.viewMimeTypes = value;
      return this;
    }

    setMode(value) {
      builder.viewMode = value;
      return this;
    }
  }
  class PickerBuilder {
    enableFeature(value) { builder.feature = value; return this; }
    setMaxItems(value) { builder.maxItems = value; return this; }
    addView(value) {
      builder.view = value;
      return this;
    }

    setOAuthToken(value) {
      builder.oauthToken = value;
      return this;
    }

    setDeveloperKey(value) {
      builder.developerKey = value;
      return this;
    }

    setAppId(value) {
      builder.appId = value;
      return this;
    }

    setOrigin(value) {
      builder.origin = value;
      return this;
    }

    setLocale(value) {
      builder.locale = value;
      return this;
    }

    setSelectableMimeTypes(value) {
      builder.mimeTypes = value;
      return this;
    }

    setCallback(value) {
      callback = value;
      return this;
    }

    setSize(width, height) {
      builder.size = { width, height };
      return this;
    }

    build() {
      return {
        setVisible(value) {
          visible = value;
          if (callbackData) callback(callbackData);
        },
      };
    }
  }
  const context = {
    URL,
    URLSearchParams,
    clearTimeout(id) {
      if (timers.has(id)) timers.get(id).cleared = true;
    },
    document: {
      documentElement: {},
      createElement(tag) {
        assert.equal(tag, "script");
        const listeners = {};
        return {
          addEventListener(type, listener) {
            listeners[type] = listener;
          },
          get listeners() {
            return listeners;
          },
        };
      },
      head: {
        append(script) {
          events.push(`script:${script.src}`);
          apiScript = script;
          if (!deferApiLoad) script.listeners.load();
        },
      },
      querySelector(selector) {
        const elements = { "#status": status, "#picker-recovery": recovery, "#instructions": instructions, ".privacy-note": privacy };
        assert.ok(elements[selector], selector);
        return elements[selector];
      },
    },
    kosajiPickerConfig: {
      developerKey: "AIza" + "A".repeat(35),
      appId: "123456789012",
      callbackUrls: [
        "https://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.chromiumapp.org/picker",
      ],
    },
    gapi: {
      load(name, options) {
        loadCount += 1;
        assert.equal(name, "picker");
        options.callback();
      },
    },
    google: {
      picker: {
        Action: { CANCEL: "cancel", ERROR: "error", PICKED: "picked" },
        DocsView,
        DocsViewMode: { LIST: "list" },
        Document: { MIME_TYPE: "mimeType" },
        Feature: { MULTISELECT_ENABLED: "multiselectEnabled" },
        PickerBuilder,
      },
    },
    history: {
      replaceState(_state, _title, value) {
        events.push(`history:${value}`);
        historyValues.push(value);
      },
    },
    innerHeight: 720,
    innerWidth: 1200,
    location: {
      hash,
      origin: "https://picker.example.invalid",
      pathname: "/picker/",
      replace(value) {
        replacedUrl = value;
      },
      search: "",
    },
    setTimeout(listener, delay) {
      const id = ++nextTimerId;
      timers.set(id, { listener, delay, cleared: false });
      return id;
    },
  };
  runInNewContext(runtime, context);
  return {
    builder,
    events,
    historyValues,
    get loadCount() { return loadCount; },
    lang: context.document.documentElement.lang,
    title: context.document.title,
    instructions: instructions.textContent,
    privacy: privacy.textContent,
    recoveryLabel: recovery.textContent,
    get replacedUrl() {
      return replacedUrl;
    },
    get status() {
      return status.textContent;
    },
    get visible() {
      return visible;
    },
    get recoveryHidden() {
      return recovery.hidden;
    },
    get timerDelays() {
      return [...timers.values()].map(({ delay }) => delay);
    },
    advanceTimers() {
      for (const timer of timers.values()) {
        if (!timer.cleared) timer.listener();
      }
    },
    select(data) {
      callback(data);
    },
    useRecovery() {
      recovery.listeners.click();
    },
    completeApiLoad() {
      apiScript.listeners.load();
    },
  };
}
