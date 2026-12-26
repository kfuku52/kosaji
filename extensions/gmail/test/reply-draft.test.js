"use strict";
const { installUiLocale } = require("./helpers/ui-locale.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const vm = require("node:vm");
const { runSource } = require("../../../packages/shared/vm-source.cjs");
const api = require("../src/reply-draft/shared.js");
const attachmentApi = require("../src/reply-draft/attachments.js");
const { createDocument } = require("./helpers/reply-dom.js");
const Element = createDocument().body.constructor;
const flush = () => new Promise(resolve => setImmediate(resolve));
class Field {
  constructor(tag = "input") { Object.assign(this, { tag, value: "", checked: false, disabled: false, textContent: "", listeners: {}, children: [], dataset: {} }); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  fire(type, event = {}) { for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, ...event }); }
  replaceChildren(...children) { this.children = children; }
  append(...children) { this.children.push(...children); }
  scrollIntoView() { this.scrolled = true; }
}
async function optionsUI(initial = api.settings(), options = {}) {
  const ids = ["settings", "status", "save", "enabled", "provider", "instructions", "extension-id", "check", "connection", "models-check", "models-status", "models-list", "models-docs", "copilot-selected", "helper-update", "helper-command", "gmail-check", "gmail-status", "gmail-setup", "gmail-docs", ...["codex", "claude", "copilot"].flatMap(p => [`${p}-model`, `${p}-effort`, `${p}-note`])];
  ids.push("zoom-client", "zoom-connect", "zoom-check", "zoom-disconnect", "zoom-status", "zoom-docs");
  const fields = Object.fromEntries(ids.map(id => [id, new Field()]));
  fields.settings.elements = ids.filter(id => !["settings", "status", "extension-id", "check", "connection"].includes(id)).map(id => fields[id]);
  let local = initial ? { [api.KEY]: structuredClone(initial) } : {}, storageChanged, permission = true, failWrite = false, pendingModels;
  const calls = [], writes = [], queries = [], opened = [];
  const chrome = { runtime: { id: "a".repeat(32), sendMessage(...args) {
    if (options.throwMessage) throw new Error("PRIVATE message failure");
    if (typeof args[0] !== "string") {
      if (args[0].channel === "kosaji-reply-draft-settings") {
        const [message, cb] = args;
        queueMicrotask(() => {
          if (failWrite) { cb({ ok: false, error: "settings_unavailable" }); return; }
          if (JSON.stringify(api.settings(local[api.KEY])) !== JSON.stringify(message.expected)) { cb({ ok: false, error: "settings_conflict" }); return; }
          local[api.KEY] = structuredClone(message.next); writes.push({ [api.KEY]: structuredClone(message.next) });
          storageChanged?.({ [api.KEY]: { newValue: message.next } }, "local"); cb({ ok: true });
        });
        return;
      }
      if (args[0].request?.type === "models") {
        queries.push(args[0].request);
        if (options.holdModels) pendingModels = args[1]; else args[1](options.modelsResult);
        return;
      }
      if (args[0].request?.type === "gmail_status") { queries.push(args[0].request); args[1](options.gmailResult); return; }
      if (args[0].request?.type?.startsWith("zoom_")) { queries.push(args[0].request); args[1](options.zoomResult); return; }
      if (options.holdStatus) { options.holdStatus(args[1]); return; }
      if (options.messageError) chrome.runtime.lastError = { message: "fixture internal path must not be displayed" };
      args[1](Object.hasOwn(options, "statusResult") ? options.statusResult : { ok: true, providers: { codex: true, claude: true, copilot: true } });
      delete chrome.runtime.lastError; return;
    }
    calls.push(args);
  } }, tabs: { create(value) { opened.push(value.url); } }, permissions: { request(_value, callback) {
    if (options.throwPermission) throw new Error("PRIVATE permission failure");
    callback(permission);
  } }, storage: { local: {
    get(_key, callback) {
      if (options.throwRead) throw new Error("PRIVATE read failure");
      if (options.emptyRead) { callback(undefined); return; }
      const snapshot = structuredClone(local);
      if (options.holdInitialRead) options.holdInitialRead(() => callback(snapshot));
      else queueMicrotask(() => callback(snapshot));
    },
    set(values, callback) { queueMicrotask(() => { if (failWrite) chrome.runtime.lastError = { message: "quota" }; else { Object.assign(local, values); writes.push(structuredClone(values)); storageChanged?.({ [api.KEY]: { newValue: values[api.KEY] } }, "local"); } callback(); delete chrome.runtime.lastError; }); }
  }, onChanged: { addListener(fn) { storageChanged = fn; } } } };
  const document = { querySelector(selector) { return fields[selector.replace("#reply-draft-", "")]; }, createElement(tag) { return new Field(tag); } };
  const context = vm.createContext({ chrome, document, KosajiReplyDraft: api, crypto: require("node:crypto").webcrypto });
  installUiLocale(context, options.locale);
  runSource("src/reply-draft/options.js", context);
  await flush();
  return { fields, calls, writes, queries, opened, resolveModels: value => pendingModels(value), local: () => local, replaceStored: value => { local[api.KEY] = value; }, fail: () => { failWrite = true; }, deny: () => { permission = false; }, change: value => storageChanged({ [api.KEY]: { newValue: value } }, "local") };
}
test("a delayed Reply Draft settings read preserves newer controls and form edits", async () => {
  let releaseOptions, releaseContent;
  const latest = api.settings({ enabled: false, instructions: "Changed in another tab" });
  const options = await optionsUI(api.settings(), { holdInitialRead(fn) { releaseOptions = fn; } });
  options.change(latest);
  assert.equal(options.fields.instructions.value, latest.instructions);
  options.fields.instructions.value = "An edit in progress";
  options.fields.settings.fire("input");
  releaseOptions();
  assert.equal(options.fields.instructions.value, "An edit in progress");
  assert.equal(options.fields.enabled.checked, false);
  assert.equal(options.fields.save.disabled, false);

  const page = await contentUI({ local: { get(_key, callback) { releaseContent = callback; } } });
  page.change(latest);
  releaseContent({ [api.KEY]: api.settings({ enabled: true }) });
  page.scan();
  assert.equal(page.body.parentElement.querySelector(".kosaji-draft-tools"), null);
  page.change(api.settings({ enabled: true }));
  assert.ok(page.body.parentElement.querySelector(".kosaji-draft-tools"));
});

test("localized default reply instructions preserve the stored default and user edits", async () => {
  const ui = await optionsUI(api.settings(), { locale: "en" });
  assert.match(ui.fields.instructions.value, /^Write a concise, polite reply/);
  ui.fields.enabled.checked = false;
  ui.fields.settings.fire("submit");
  await flush();
  assert.equal(ui.local()[api.KEY].instructions, api.DEFAULTS.instructions);
  ui.fields.instructions.value = "Reply in French";
  ui.fields.settings.fire("submit");
  await flush();
  assert.equal(ui.local()[api.KEY].instructions, "Reply in French");
});
test("Zoom connection settings validate public IDs, preserve unsaved replies, show the host and handle disconnect/errors", async () => {
  const options = { zoomResult: { ok: true, zoom: { connected: true, email: "host@example.test" } } }, ui = await optionsUI(api.settings(), options);
  ui.fields.instructions.value = "Unsaved reply";
  ui.fields["zoom-connect"].fire("click"); assert.match(ui.fields["zoom-status"].textContent, /Public Client ID/); assert.equal(ui.queries.length, 0);
  ui.fields["zoom-client"].value = "public-client-fixture"; ui.fields["zoom-connect"].fire("click");
  assert.equal(ui.queries[0].type, "zoom_connect"); assert.equal(ui.queries[0].clientId, "public-client-fixture"); assert.match(ui.fields["zoom-status"].textContent, /host@example.test/); assert.equal(ui.fields.instructions.value, "Unsaved reply");
  ui.fields["zoom-check"].fire("click"); assert.equal(ui.queries.at(-1).type, "zoom_status");
  options.zoomResult = { ok: true, zoom: { connected: false } }; ui.fields["zoom-check"].fire("click"); assert.match(ui.fields["zoom-status"].textContent, /未接続/);
  ui.fields["zoom-disconnect"].fire("click"); assert.equal(ui.queries.at(-1).type, "zoom_disconnect"); assert.match(ui.fields["zoom-status"].textContent, /削除しました/);
  for (const error of ["zoom_auth_required", "zoom_access_denied", "zoom_storage_failed", "zoom_busy", "timeout", "PRIVATE/raw/error"]) { options.zoomResult = { ok: false, error }; ui.fields["zoom-check"].fire("click"); assert.doesNotMatch(ui.fields["zoom-status"].textContent, /PRIVATE/); assert.equal(ui.fields["zoom-connect"].disabled, false); }
  ui.deny(); ui.fields["zoom-connect"].fire("click"); assert.match(ui.fields["zoom-status"].textContent, /権限/);
  ui.fields["zoom-docs"].fire("click"); assert.deepEqual(ui.opened, ["https://marketplace.zoom.us/develop/create"]); assert.equal(ui.writes.length, 0);
});
test("Copilot catalog annotates usable and unusable models with official plans while preserving unsaved inputs", async () => {
  const initial = api.settings({ models: { copilot: "gpt-6.1-sol" }, efforts: { copilot: "low" } });
  const ui = await optionsUI(initial, { holdModels: true });
  assert.match(ui.fields["copilot-selected"].textContent, /未確認/);
  ui.fields.instructions.value = "Unsaved instructions"; ui.fields.settings.fire("input");
  ui.fields["models-check"].fire("click");
  assert.equal(ui.fields["models-check"].disabled, true);
  assert.deepEqual(Object.keys(ui.queries[0]).sort(), ["id", "provider", "type", "version"]);
  ui.fields["copilot-effort"].value = "high";
  ui.resolveModels({ ok: true, models: [{ id: "gpt-6-luna", label: "GPT-6 Luna", available: true }, { id: "extra-model", label: "Extra model", available: true }, { id: "claude-opus-5.5", label: "Opus", available: false }, { id: "policy-default", label: "Inherited policy", available: null }] });
  assert.equal(ui.fields["copilot-model"].value, "gpt-6.1-sol"); assert.equal(ui.fields["copilot-effort"].value, "high");
  assert.equal(ui.fields.instructions.value, "Unsaved instructions"); assert.equal(ui.writes.length, 0);
  assert.match(ui.fields["copilot-selected"].textContent, /利用不可/);
  assert.match(ui.fields["copilot-model"].children.find(item => item.value === "gpt-6-luna").textContent, /利用可$/);
  assert.match(ui.fields["copilot-model"].children.find(item => item.value === "gpt-6.1-sol").textContent, /利用不可$/);
  const row = ui.fields["models-list"].children.find(item => item.children[0].textContent === "GPT-6.1 Sol");
  assert.equal(row.children[2].textContent, "Pro+ / Max / Business / Enterprise");
  ui.fields["models-docs"].fire("click");
  assert.deepEqual(ui.opened, ["https://docs.github.com/en/copilot/reference/ai-models/supported-models#supported-ai-models-per-copilot-plan"]);
  assert.equal(ui.fields["copilot-model"].children.some(item => item.value === "extra-model"), true);
  assert.match(ui.fields["copilot-model"].children.find(item => item.value === "policy-default").textContent, /未確認$/);
  ui.fields["copilot-model"].value = "gpt-6-luna"; ui.fields["copilot-model"].fire("change"); assert.match(ui.fields["copilot-selected"].textContent, /利用可$/);
  ui.fields["models-check"].fire("click"); ui.resolveModels({ ok: false, error: "not_authenticated" });
  assert.match(ui.fields["models-status"].textContent, /未確認.*ログイン/); assert.match(ui.fields["copilot-selected"].textContent, /未確認/);
  assert.equal(ui.fields["copilot-model"].value, "gpt-6-luna");
});
test("Copilot catalog failures never imply unavailability, expose diagnostics, or drop a saved legacy model", async () => {
  for (const result of [null, { ok: true, models: [] }, { ok: true, models: [{ id: "--bad", label: "Bad", available: true }] }, { ok: false, error: "PRIVATE/path/token" }]) {
    const ui = await optionsUI(api.settings({ models: { copilot: "legacy-model" }, efforts: { copilot: "max" } }), { modelsResult: result });
    ui.fields["models-check"].fire("click");
    assert.match(ui.fields["models-status"].textContent, /未確認/); assert.doesNotMatch(ui.fields["models-status"].textContent, /PRIVATE/);
    assert.match(ui.fields["copilot-selected"].textContent, /未確認/); assert.equal(ui.fields["copilot-model"].value, "legacy-model"); assert.equal(ui.fields["copilot-effort"].value, "max");
  }
  const denied = await optionsUI(); denied.deny(); denied.fields["models-check"].fire("click");
  assert.equal(denied.queries.length, 0); assert.match(denied.fields["models-status"].textContent, /未確認.*権限/);
});
test("model errors link to this extension's helper update steps and stale background requests ask for reload", async () => {
  const ui = await optionsUI(api.settings(), { holdModels: true });
  ui.fields.instructions.value = "Unsaved reply settings"; ui.fields.settings.fire("input");
  ui.fields["models-check"].fire("click"); ui.resolveModels({ ok: false, error: "invalid_output" });
  assert.match(ui.fields["models-status"].textContent, /モデル一覧.*更新.*再読み込み/);
  const [link] = ui.fields["models-status"].children;
  assert.equal(link.tag, "a"); assert.equal(link.href, "#reply-draft-helper-update"); assert.match(link.textContent, /更新手順/);
  link.fire("click"); assert.equal(ui.fields["helper-update"].open, true); assert.equal(ui.fields["helper-update"].scrolled, true);
  assert.equal(ui.fields["helper-command"].textContent, `npm run reply-draft:install-host -- ${"a".repeat(32)}`);
  assert.equal(ui.fields.instructions.value, "Unsaved reply settings"); assert.equal(ui.writes.length, 0);
  ui.fields["models-check"].fire("click"); assert.equal(ui.fields["models-status"].children.length, 0);
  ui.resolveModels({ ok: true, models: [{ id: "auto", label: "Auto", available: true }] }); assert.equal(ui.fields["models-status"].children.length, 0);
  ui.fields["models-check"].fire("click"); ui.resolveModels({ ok: false, error: "invalid_request" });
  assert.match(ui.fields["models-status"].textContent, /Kosajiを再読み込み.*invalid_request/); assert.doesNotMatch(ui.fields["models-status"].textContent, /invalid_output/);
});
test("Gmail attachment settings display the authenticated account or a local login-setup link without storing credentials", async () => {
  const ready = await optionsUI(api.settings(), { gmailResult: { ok: true, gmail: { email: "owner@example.test" } } });
  ready.fields["gmail-check"].fire("click"); assert.match(ready.fields["gmail-status"].textContent, /接続済み.*owner@example.test/);
  assert.equal(ready.writes.length, 0); assert.equal(ready.queries[0].type, "gmail_status");
  const pending = await optionsUI(api.settings(), { gmailResult: { ok: false, error: "gmail_auth_required" } });
  pending.fields["gmail-check"].fire("click"); assert.match(pending.fields["gmail-status"].textContent, /読み取り接続/);
  pending.fields["gmail-status"].children[0].fire("click"); assert.equal(pending.fields["gmail-setup"].open, true);
  const denied = await optionsUI(); denied.deny(); denied.fields["gmail-check"].fire("click"); assert.equal(denied.queries.length, 0);
});
test("integrated settings start locally without contacting another extension and preserve edits on save failures", async () => {
  const ui = await optionsUI(null);
  assert.deepEqual(ui.calls, []); assert.equal(ui.writes.length, 0);
  assert.equal(ui.fields.provider.value, api.settings().provider);
  ui.fields.provider.value = "claude"; ui.fields["claude-model"].value = "sonnet";
  ui.fields.settings.fire("submit"); await flush();
  assert.deepEqual(Object.keys(ui.writes[0]), [api.KEY]);
  assert.equal(ui.local()[api.KEY].provider, "claude");
  assert.equal(ui.fields["claude-model"].value, "sonnet");
  assert.match(ui.fields.status.textContent, /保存しました/);
  const failed = await optionsUI(); failed.fail();
  failed.fields.instructions.value = "User edit"; failed.fields.settings.fire("input");
  failed.fields.settings.fire("submit"); await flush();
  assert.equal(failed.writes.length, 0); assert.match(failed.fields.status.textContent, /保存できません/);
  assert.equal(failed.fields.instructions.value, "User edit"); assert.equal(failed.fields.save.disabled, false);
});
test("integrated settings keep saved models and handle permission and concurrent changes", async () => {
  const value = api.settings({ models: { codex: "custom-model", claude: "sonnet" }, efforts: { codex: "high", claude: "max" } });
  const ui = await optionsUI(value);
  assert.equal(ui.fields["codex-model"].value, "custom-model");
  assert.equal(ui.fields["codex-effort"].value, "high");
  ui.fields["claude-model"].value = "claude-haiku-4-5"; ui.fields["claude-model"].fire("change");
  assert.equal(ui.fields["claude-effort"].value, "");
  ui.fields.settings.fire("submit"); await flush();
  assert.equal(ui.local()[api.KEY].models.codex, "custom-model");
  assert.equal(ui.local()[api.KEY].efforts.codex, "high");
  ui.deny(); ui.fields.check.fire("click"); assert.match(ui.fields.connection.textContent, /許可されていません/);
  ui.fields.instructions.value = "Unsaved"; ui.fields.settings.fire("input"); ui.change(api.settings());
  assert.equal(ui.fields.instructions.value, "Unsaved"); assert.equal(ui.fields.save.disabled, true);
});
test("Reply Draft requires a readable baseline and keeps edits retryable after a failed save", async () => {
  for (const options of [{ throwRead: true }, { emptyRead: true }, {}]) {
    const ui = await optionsUI({ models: { codex: { toString: null } } }, options);
    assert.equal(ui.fields.save.disabled, true);
    assert.match(ui.fields.status.textContent, /読み込めません/);
    ui.fields.settings.fire("submit");
    assert.equal(ui.writes.length, 0);
    ui.change(api.settings());
    assert.equal(ui.fields.save.disabled, false);
  }
  const options = { throwMessage: true };
  const { fields, writes } = await optionsUI(api.settings(), options);
  fields.instructions.value = "Retry this edit";
  fields.settings.fire("input");
  fields.settings.fire("submit");
  assert.equal(writes.length, 0);
  assert.match(fields.status.textContent, /保存できません/);
  assert.equal(fields.instructions.disabled, false);
  assert.equal(fields.save.disabled, false);
  options.throwMessage = false;
  fields.settings.fire("submit");
  await flush();
  assert.equal(writes[0][api.KEY].instructions, "Retry this edit");
});
test("reply helper checks recover from thrown permission and messaging errors without exposing details", async () => {
  for (const stage of ["throwPermission", "throwMessage"]) {
    const options = { [stage]: true };
    const { fields } = await optionsUI(api.settings(), options);
    fields.instructions.value = "Keep this edit";
    fields.settings.fire("input");
    for (const [button, output] of [["check", "connection"], ["models-check", "models-status"], ["zoom-check", "zoom-status"], ["gmail-check", "gmail-status"]]) {
      fields[button].fire("click");
      assert.equal(fields[button].disabled, false);
      assert.ok(fields[output].textContent);
      assert.doesNotMatch(fields[output].textContent, /PRIVATE/);
    }
    assert.equal(fields["zoom-client"].disabled, false);
    assert.equal(fields["zoom-disconnect"].disabled, false);
    options[stage] = false;
    fields.check.fire("click");
    assert.match(fields.connection.textContent, /Codex/);
    assert.equal(fields.instructions.value, "Keep this edit");
  }
});
test("Mac helper status allows a single request and never reports malformed provider data as installed", async () => {
  const pending = [];
  const { fields } = await optionsUI(api.settings(), { holdStatus: callback => pending.push(callback) });
  fields.check.fire("click");
  fields.check.fire("click");
  assert.equal(fields.check.disabled, true);
  assert.equal(pending.length, 1);
  pending.shift()({ ok: true, providers: { codex: "false" } });
  assert.equal(fields.check.disabled, false);
  assert.doesNotMatch(fields.connection.textContent, /Codex/);
  fields.check.fire("click");
  pending.shift()({ ok: false, error: "PRIVATE failure" });
  assert.doesNotMatch(fields.connection.textContent, /PRIVATE/);
  fields.check.fire("click");
  pending.shift()({ ok: true, providers: { codex: false, claude: "false" } });
  assert.doesNotMatch(fields.connection.textContent, /Codex/);
  fields.check.fire("click");
  pending.shift()({ ok: true, providers: { codex: true } });
  assert.match(fields.connection.textContent, /Codex.*未確認/);
  fields.check.fire("click");
  pending.shift()({ ok: true, providers: { codex: true, claude: false, copilot: false } });
  assert.match(fields.connection.textContent, /Codex/);
});
test("localized helper results distinguish missing and unchecked providers from detected ones", async () => {
  for (const [locale, labels] of [
    ["ko", ["감지됨", "설치되지 않음", "미확인"]],
    ["es", ["Detectado", "No instalado", "Sin comprobar"]]
  ]) {
    const { fields } = await optionsUI(api.settings(), { locale, statusResult: { ok: true, providers: { codex: true, claude: false } } });
    fields.check.fire("click");
    const expected = Object.values(api.PROVIDERS).map((name, i) => `${name}: ${labels[i]}`).join(" ／ ");
    assert.ok(fields.connection.textContent.startsWith(expected + " ("), fields.connection.textContent);
  }
});
test("connection settings distinguish granted permission without a native API from missing registration", async () => {
  const pending = await optionsUI(api.settings(), { statusResult: { ok: false, error: "native_api_unavailable" } });
  pending.fields.check.fire("click"); assert.match(pending.fields.connection.textContent, /権限は許可.*再読み込み.*native_api_unavailable/);
  const missing = await optionsUI(api.settings(), { statusResult: { ok: false, error: "host_not_found" } });
  missing.fields.check.fire("click"); assert.match(missing.fields.connection.textContent, /登録が見つかりません.*host_not_found/);
  const unavailable = await optionsUI(api.settings(), { messageError: true });
  unavailable.fields.check.fire("click"); assert.match(unavailable.fields.connection.textContent, /設定を開き直.*background_unavailable/); assert.doesNotMatch(unavailable.fields.connection.textContent, /fixture internal path/);
  const empty = await optionsUI(api.settings(), { statusResult: null });
  empty.fields.check.fire("click"); assert.match(empty.fields.connection.textContent, /接続エラー.*unknown/);
});
test("a delayed settings-change event cannot let save overwrite another page", async () => {
  const ui = await optionsUI();
  ui.fields.instructions.value = "Unsaved reply preferences"; ui.fields.settings.fire("input");
  ui.replaceStored(api.settings({ instructions: "Saved in another page" }));
  ui.fields.settings.fire("submit"); await flush();
  assert.equal(ui.writes.length, 0); assert.equal(ui.fields.instructions.value, "Unsaved reply preferences"); assert.equal(ui.fields.save.disabled, true);
  assert.match(ui.fields.status.textContent, /入力内容は保持/);
});
test("integrated background enforces settings origin, optional permission and provider settings before CLI forwarding", async () => {
  let listener, removed, callback, disconnect, posted, permission = false, permissionError = false, configuration = {};
  const chrome = { runtime: { id: "a".repeat(32), getURL: p => `chrome-extension://${"a".repeat(32)}/${p}`, onMessage: { addListener(fn) { listener = fn; } }, connectNative() { return { onMessage: { addListener(fn) { callback = fn; } }, onDisconnect: { addListener(fn) { disconnect = fn; } }, postMessage(r) { posted = r; }, disconnect() {} }; } }, permissions: { contains(_value, cb) { if (permissionError) chrome.runtime.lastError = { message: "permission query failed" }; cb(permission); delete chrome.runtime.lastError; } }, storage: { local: { get(_key, cb) { cb(configuration); } } }, tabs: { onRemoved: { addListener(fn) { removed = fn; } } } };
  runSource("src/reply-draft/background.js", vm.createContext({ chrome, KosajiReplyDraft: api, importScripts() {}, URL, setTimeout, clearTimeout }));
  const sender = { id: chrome.runtime.id, url: chrome.runtime.getURL("src/options.html#reply-draft") };
  const status = { channel: "kosaji-reply-draft", request: { version: 1, type: "status", id: "status" } }; let response;
  listener(status, sender, r => { response = r; }); assert.equal(response.error, "native_permission_missing");
  listener(status, { ...sender, url: "https://mail.google.com/mail/u/0/" }, r => { response = r; }); assert.equal(response.error, "invalid_request");
  permission = true; listener(status, sender, r => { response = r; }); assert.equal(posted.id, "status"); callback({ id: "status", ok: true, providers: { codex: true } }); assert.equal(response.ok, true);
  const connect = chrome.runtime.connectNative; delete chrome.runtime.connectNative;
  listener(status, sender, r => { response = r; }); assert.equal(response.error, "native_api_unavailable");
  chrome.runtime.connectNative = connect;
  permissionError = true;
  listener(status, sender, r => { response = r; }); assert.equal(response.error, "permission_check_failed");
  permissionError = false;
  const request = { version: 1, type: "draft", id: "draft", provider: "codex", model: "", effort: "", instructions: api.DEFAULTS.instructions, subject: "Hello", messages: [{ sender: "fixture@example.test", body: "Hello" }] };
  const gmail = { ...sender, url: "https://mail.google.com/mail/u/0/", frameId: 0, tab: { id: 9 } };
  listener({ channel: status.channel, request }, gmail, r => { response = r; }); removed(9); assert.equal(response.error, "cancelled");
  const guidance = "今回は辞退し、お礼を伝えてください。";
  listener({ channel: status.channel, request: { ...request, id: "guidance", replyInstructions: guidance } }, gmail, r => { response = r; });
  assert.ok(posted.instructions.startsWith(api.DEFAULTS.instructions)); assert.ok(posted.instructions.endsWith(guidance));
  assert.equal(Object.hasOwn(posted, "replyInstructions"), false);
  callback({ id: "guidance", ok: true, body: "Guided reply" }); assert.equal(response.body, "Guided reply");
  const polish = { version: 1, type: "polish", id: "polish", provider: "codex", model: "", instructions: api.DEFAULTS.instructions,
    replyInstructions: "添付してZoom会議を作成し、宛先を追加", draftBody: "Already written" };
  for (const job of [request, polish]) {
    const sendBody = body => {
      response = undefined;
      listener({ channel: status.channel, request: job }, gmail, r => { response = r; });
      callback({ id: job.id, ok: true, body, ...(job === polish ? { polishProtocol: 1 } : {}) });
      return response;
    };
    for (const body of [null, "x".repeat(40001), "\t\u200b\u2060", "before\0after", "text\u001b[0m", "\ud800!", "!\udfff"]) {
      assert.equal(sendBody(body).error, "invalid_output", job.type);
    }
    const reply = "確認しました 👩‍💻\r\n\tThank you.";
    assert.equal(sendBody(reply).body, reply);
  }
  for (const [native, expected] of [
    [{ id: "invalid", ok: false, error: "invalid_request" }, "helper_update_required"],
    [{ id: "polish", ok: true, body: "Old response" }, "helper_update_required"],
    [{ id: "polish", ok: true, body: "\x00", polishProtocol: 1 }, "invalid_output"],
    [{ id: "polish", ok: true, body: "Revised body", polishProtocol: 1 }, undefined]
  ]) {
    listener({ channel: status.channel, request: polish }, gmail, r => { response = r; });
    assert.deepEqual(Object.keys(posted).sort(), ["draftBody", "id", "instructions", "model", "provider", "type", "version"]);
    callback(native);
    assert.equal(response.error, expected);
    if (!expected) assert.equal(response.body, "Revised body");
  }
  const recipientRequest = { ...request, id: "recipient", replyInstructions: "田中さんを宛先に追加して", signaturePresent: false, signatureProtocol: 1 };
  listener({ channel: status.channel, request: recipientRequest }, gmail, r => { response = r; });
  callback({ id: "recipient", ok: true, body: "Legacy reply" }); assert.equal(response.error, "helper_update_required");
  listener({ channel: status.channel, request: recipientRequest }, gmail, r => { response = r; });
  callback({ id: "recipient", ok: true, body: "Draft", signatureProtocol: 1, recipientPlan: { recipients: [{ mode: "to", target: "fixture@example.test" }], unresolved: false } });
  assert.equal(response.error, "invalid_output", "a source sender alone cannot authorize a recipient addition");
  listener({ channel: status.channel, request: { ...request, instructions: "Unsaved preferences", replyInstructions: guidance } }, gmail, r => { response = r; });
  assert.equal(response.error, "settings_changed");
  listener({ channel: status.channel, request: { ...request, replyInstructions: "x".repeat(4000) } }, gmail, r => { response = r; });
  assert.equal(response.error, "instructions_too_large");
  listener({ channel: status.channel, request: { ...request, id: "next" } }, gmail, r => { response = r; }); callback({ id: "next", ok: true, body: "Draft reply" }); assert.equal(response.body, "Draft reply");
  listener({ channel: status.channel, request: { ...request, id: "disconnected" } }, gmail, r => { response = r; }); disconnect(); assert.equal(response.error, "cli_failed");
  listener(status, sender, r => { response = r; }); chrome.runtime.lastError = { message: "Specified native messaging host not found." }; disconnect(); delete chrome.runtime.lastError; assert.equal(response.error, "host_not_found");
  for (const [message, code] of [["Native host has exited.", "host_exited"], ["Error when communicating with the native messaging host.", "host_io_error"]]) {
    listener(status, sender, r => { response = r; }); chrome.runtime.lastError = { message }; disconnect(); delete chrome.runtime.lastError;
    assert.equal(response.error, code);
  }
  configuration = { [api.KEY]: api.settings({ provider: "copilot", models: { copilot: "unavailable-model" } }) };
  listener({ channel: status.channel, request: { ...request, id: "unavailable", provider: "copilot", model: "unavailable-model" } }, gmail, r => { response = r; });
  callback({ id: "unavailable", ok: false, error: "model_unavailable" }); assert.equal(response.error, "model_unavailable");
  const catalog = { channel: status.channel, request: { version: 1, type: "models", id: "models", provider: "copilot" } };
  listener(catalog, gmail, r => { response = r; }); assert.equal(response.error, "invalid_request");
  listener(catalog, sender, r => { response = r; });
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), catalog.request);
  callback({ id: "models", ok: true, models: [{ id: "auto", label: "Auto", available: true, login: "PRIVATE" }], token: "PRIVATE" });
  assert.deepEqual(JSON.parse(JSON.stringify(response)), { ok: true, models: [{ id: "auto", label: "Auto", available: true }] });
  listener(catalog, sender, r => { response = r; }); callback({ id: "models", ok: true, models: [] }); assert.equal(response.error, "invalid_output");
  listener(catalog, sender, r => { response = r; }); callback({ id: "models", ok: false, error: "not_authenticated" }); assert.equal(response.error, "not_authenticated");
  listener(catalog, { ...sender, tab: { id: 22 } }, r => { response = r; }); removed(22); assert.equal(response.error, "cancelled");
});
test("failed, late and cancelled draft checks free their slot without starting the helper", () => {
  let listener, removed, read, permit, reply, connections = 0;
  const timers = new Set(), results = [], id = "a".repeat(32);
  const chrome = {
    runtime: { id, onMessage: { addListener(fn) { listener = fn; } }, connectNative() {
      connections++;
      return { onMessage: { addListener(fn) { reply = fn; } }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} };
    } },
    storage: { local: { get(_key, cb) { read = cb; } } },
    permissions: { contains(_query, cb) { permit = cb; } },
    tabs: { onRemoved: { addListener(fn) { removed = fn; } } }
  };
  runSource("src/reply-draft/background.js", vm.createContext({
    chrome, KosajiReplyDraft: api, importScripts() {}, URL,
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); }
  }));
  const sender = { id, url: "https://mail.google.com/mail/u/0/", frameId: 0, tab: { id: 8 } };
  const request = { version: 1, type: "draft", id: "retry", provider: "codex", model: "", instructions: api.DEFAULTS.instructions,
    subject: "Hello", messages: [{ sender: "fixture@example.test", body: "Hello" }] };
  const start = () => listener({ channel: "kosaji-reply-draft", request }, sender, result => results.push(result.error || result.body));
  const fail = () => { throw new Error("PRIVATE"); };
  const get = chrome.storage.local.get, contains = chrome.permissions.contains;
  chrome.storage.local.get = fail;
  start();
  chrome.storage.local.get = get;
  start(); read(null);
  start(); read({ [api.KEY]: { provider: { toString: null } } });
  chrome.permissions.contains = fail;
  start(); read({});
  chrome.permissions.contains = contains;
  start(); read({}); permit("false");
  start(); [...timers][0](); read({});
  start(); read({}); [...timers][0](); permit(true);
  start(); read({}); removed(8); permit(true);
  assert.deepEqual(results, ["settings_unavailable", "settings_unavailable", "settings_unavailable",
    "permission_check_failed", "permission_check_failed", "timeout", "timeout", "cancelled"]);
  assert.equal(timers.size, 0);
  assert.equal(connections, 0);
  start(); read({}); permit(true);
  assert.equal(timers.size, 1);
  reply({ id: request.id, ok: "false", body: "Unexpected" });
  assert.equal(results.at(-1), "invalid_output");
  start(); read({}); permit(true); reply({ id: request.id, ok: true, body: "Retried" });
  assert.equal(results.at(-1), "Retried");
  assert.equal(timers.size, 0);
});
test("Gmail settings navigation opens only the fixed private options page and rejects foreign or URL-bearing messages", () => {
  let listener, complete, response;
  const opened = [], id = "a".repeat(32);
  const chrome = { runtime: { id, getURL: value => `chrome-extension://${id}/${value}`, onMessage: { addListener(fn) { listener = fn; } } }, tabs: {
    create(options, callback) { opened.push(options); complete = callback; }, onRemoved: { addListener() {} }
  } };
  runSource("src/reply-draft/background.js", vm.createContext({ chrome, KosajiReplyDraft: api, importScripts() {}, URL, setTimeout, clearTimeout }));
  const message = { channel: "kosaji-reply-draft-open-settings" }, sender = { id, url: "https://mail.google.com/mail/u/0/#inbox/thread", frameId: 0, tab: { id: 9 } };
  for (const invalid of [{ ...sender, id: "b".repeat(32) }, { ...sender, url: "https://example.test/mail/" }, { ...sender, frameId: 1 }, { ...sender, url: chrome.runtime.getURL("src/options.html") }]) {
    assert.equal(listener(message, invalid, value => { response = value; }), false);
    assert.equal(response.error, "invalid_request");
  }
  listener({ ...message, url: "https://example.test/" }, sender, value => { response = value; });
  assert.equal(response.error, "invalid_request"); assert.equal(opened.length, 0);
  response = undefined;
  assert.equal(listener(message, sender, value => { response = value; }), true);
  assert.equal(response, undefined);
  assert.equal(opened[0].url, chrome.runtime.getURL("src/options.html#reply-draft"));
  complete({ id: 10 }); assert.equal(response.ok, true);
  listener(message, sender, value => { response = value; });
  chrome.runtime.lastError = { message: "private fixture detail" }; complete(); delete chrome.runtime.lastError;
  assert.equal(response.error, "settings_unavailable"); assert.doesNotMatch(JSON.stringify(response), /private fixture/);
  chrome.tabs.create = () => { throw new Error("private fixture detail"); };
  assert.equal(listener(message, sender, value => { response = value; }), false);
  assert.equal(response.error, "settings_unavailable");
});
test("prototype preference endpoint is restricted to allowlisted settings pages and disables only the exact transferred snapshot", async () => {
  let external, stored = api.settings({ provider: "claude", instructions: "Existing" }); const target = "b".repeat(32), key = api.KEY;
  const chrome = { runtime: { onMessage: { addListener() {} }, onMessageExternal: { addListener(fn) { external = fn; } }, getManifest() { return { externally_connectable: { ids: [target] } }; } }, storage: { local: { get(_k, cb) { cb({ [key]: stored }); }, set(value, cb) { stored = value[key]; cb(); } } }, tabs: { onRemoved: { addListener() {} } } };
  runSource("prototype/ai-reply/extension/background.js", vm.createContext({ chrome, KosajiReplyDraft: api, importScripts() {}, URL, setTimeout, clearTimeout }));
  const message = { channel: "kosaji-reply-draft-migration", action: "read" }, sender = { id: target, url: `chrome-extension://${target}/src/options.html#reply-draft` }; let reply;
  assert.equal(external(message, { ...sender, url: "https://mail.google.com/mail/u/0/" }, () => {}), false);
  assert.equal(external(message, { ...sender, id: "c".repeat(32) }, () => {}), false);
  external(message, sender, r => { reply = r; }); const snapshot = JSON.stringify(reply.settings);
  external({ ...message, action: "complete", snapshot: "stale" }, sender, r => { reply = r; }); assert.equal(reply.ok, false); assert.equal(stored.enabled, true);
  external({ ...message, action: "complete", snapshot }, sender, r => { reply = r; }); assert.equal(reply.ok, true); assert.equal(stored.enabled, false); assert.equal(stored.instructions, "Existing");
  stored = undefined; external(message, sender, r => { reply = r; }); assert.equal(reply.settings.enabled, true);
  external({ ...message, action: "complete", snapshot: JSON.stringify(reply.settings) }, sender, r => { reply = r; }); assert.equal(reply.ok, true); assert.equal(stored.enabled, false);
});
class DraftElement extends Element {
  get nodeType() { return 1; }
  get nextElementSibling() {
    const siblings = this.parentElement.children;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get className() { return this.getAttribute("class") || ""; }
  set className(value) { this.setAttribute("class", value); }
  get innerText() { return this.textContent || this.children.map(child => child.innerText).join(""); }
  get innerHTML() { return this.innerText + this.children.map(child => child.tagName).join(""); }
  getClientRects() { return this.getBoundingClientRect().width ? [{}] : []; }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
  after(node) { node.parentElement = this.parentElement; this.parentElement.children.splice(this.parentElement.children.indexOf(this) + 1, 0, node); }
  insertBefore(node, before) { node.parentElement = this; const index = this.children.indexOf(before); this.children.splice(index < 0 ? 0 : index, 0, node); }
  get childNodes() {
    const text = this.textContent;
    return text ? [{ nodeType: 3, data: text, textContent: text }, ...this.children] : this.children;
  }
}
async function contentUI({ footerReply = false, newerMessage = false, restoredDraft = false, cachedHeading = false, account = '', messageId, settingsFailure = '', draftFailure = '', clipboard, locale, local = { get(_key, callback) { return callback ? callback({}) : Promise.resolve({}); } } } = {}) {
  const doc = createDocument(), queue = [], windowEvents = {}, records = []; let changed, reply, mutation, cancelFailure = false, now = 0;
  doc.body.closest = doc.documentElement.closest = DraftElement.prototype.closest;
  doc.createElement = (tag, attributes) => new DraftElement(doc, tag, attributes);
  doc.createRange = () => ({ selectNodeContents() {}, collapse() {} });
  const NodeFilter = { SHOW_ELEMENT: 1, SHOW_TEXT: 4, SHOW_CDATA_SECTION: 8, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };
  doc.createTreeWalker = (root, _whatToShow, filter) => {
    function* traverse(element) {
      for (const node of element.childNodes) {
        const decision = filter.acceptNode(node);
        if (decision === NodeFilter.FILTER_ACCEPT) yield node;
        if (decision !== NodeFilter.FILTER_REJECT && node.nodeType === 1) yield* traverse(node);
      }
    }
    const nodes = traverse(root);
    return { nextNode: () => nodes.next().value ?? null };
  };
  doc.execCommand = (_action, _show, text) => { doc.activeElement.textContent += text; return true; };
  const message = doc.createElement("div", { class: "adn" }), body = doc.createElement("div", { class: "a3s" }), sender = doc.createElement("span", { class: "gD", email: "source@example.test" });
  body.textContent = "A real question";
  if (messageId) message.setAttribute("data-message-id", messageId);
  const editor = doc.createElement("div", { contenteditable: "true", g_editable: "true", role: "textbox" });
  message.append(sender, body, editor); doc.body.append(message);
  let footer;
  if (footerReply) {
    editor.remove(); message.remove(); const thread = doc.createElement("div"), heading = doc.createElement("h2", { class: "hP" }), area = doc.createElement("div", { class: "amn" }), item = doc.createElement("div", { class: "h7", role: "listitem" });
    heading.textContent = "Current thread";
    if (cachedHeading) {
      const old = doc.createElement("h2", { class: "hP" }); old.textContent = "Cached old thread"; old.getClientRects = () => []; doc.body.append(old);
      const forged = doc.createElement("h2", { class: "hP" }); forged.textContent = "Untrusted body heading"; body.append(forged);
    }
    footer = doc.createElement("span", { role: "link" }); footer.textContent = "返信"; area.append(footer);
    item.append(message); thread.append(heading, item);
    if (newerMessage) thread.append(doc.createElement("div", { class: "adn" }));
    thread.append(area); doc.body.append(thread);
    footer.addEventListener("click", () => item.append(editor));
    if (restoredDraft) item.append(editor);
    const spoof = doc.createElement("span", { role: "link", "aria-label": "Reply" }); body.append(spoof);
  }
  const location = { href: "https://mail.google.com/mail/u/0/#inbox/thread" };
  const chrome = { runtime: { id: "a".repeat(32), sendMessage(record, callback) {
    if (record.cancel && cancelFailure) throw new Error("Extension context invalidated.");
    records.push(record);
    if (record.channel === "kosaji-reply-draft-open-settings") {
      if (settingsFailure === "context") throw new Error("Extension context invalidated.");
      if (settingsFailure === "runtime") chrome.runtime.lastError = { message: "private fixture detail" };
      callback({ ok: !settingsFailure }); delete chrome.runtime.lastError; return;
    }
    if (!record.cancel && draftFailure) {
      if (draftFailure === "context") throw new Error("Extension context invalidated.");
      if (draftFailure !== "empty") chrome.runtime.lastError = { message: draftFailure === "missing" ? "Could not establish connection. Receiving end does not exist." : "The message port closed before a response was received." };
      callback(); delete chrome.runtime.lastError; return;
    }
    if (!record.cancel) reply = callback;
  } }, storage: { local, onChanged: { addListener(fn) { changed = fn; } } } };
  const context = vm.createContext({ TextEncoder, NodeFilter, document: doc, chrome, navigator: { clipboard }, KosajiReplyDraft: api, KosajiGmailAccountContext: { detectCurrentGmailAccount: () => ({ status: account ? 'found' : 'unknown', email: account }) }, location, window: { addEventListener(type, fn) { windowEvents[type] = fn; }, getSelection() { return { removeAllRanges() {}, addRange() {} }; } }, crypto: require("node:crypto").webcrypto, getComputedStyle: () => ({ visibility: "visible" }), Date: { now: () => now }, setTimeout: (fn, ms) => { queue.push(() => { now += ms; fn(); }); return queue.length; }, InputEvent: class { constructor(type, options) { Object.assign(this, options, { type }); } }, MutationObserver: class {
    constructor(fn) { this.callback = fn; }
    observe(target) { if (target === doc.body) mutation = this.callback; }
    disconnect() {}
  } });
  installUiLocale(context, locale);
  runSource("src/gmail-compose-body.js", context);
  context.KosajiReplyAttachments = attachmentApi;
  runSource("src/reply-draft/attachment-upload.js", context);
  runSource("src/reply-draft/content.js", context);
  const scan = () => { while (queue.length) queue.shift()(); };
  scan(); await flush();
  const controls = body.parentElement.querySelector(".kosaji-draft-tools");
  const settle = async () => { for (let i = 0; i < 20; i++) { scan(); await flush(); } };
  return { doc, body, editor, footer, controls, records, location, scan, settle, reply: value => reply(value), invalidate: () => { delete chrome.runtime.id; }, failCancel: () => { cancelFailure = true; }, setAccount: value => { account = value; }, mutate: records => mutation(records), change: value => { changed({ [api.KEY]: { newValue: value } }, "local"); scan(); } };
}

test("a shared restore keeps guidance with its message and does not overwrite newer typing", async () => {
  const started = Promise.withResolvers(), restore = Promise.withResolvers();
  const writes = {};
  const ui = await contentUI({ account: "owner@example.test", local: {
    get(keys, callback) {
      if (callback) return callback({});
      started.resolve(keys);
      return restore.promise;
    },
    async set(values) { Object.assign(writes, values); }
  } });
  const messages = ["first", "second"].map(id => {
    const message = ui.doc.createElement("div", { class: "adn", "data-message-id": id });
    const body = ui.doc.createElement("div", { class: "a3s" });
    body.textContent = `Message ${id}`;
    message.append(body);
    ui.doc.body.append(message);
    return message;
  });
  ui.mutate([{ type: "childList", target: ui.doc.body, addedNodes: messages, removedNodes: [] }]);
  ui.scan();
  const [firstKey, secondKey] = await started.promise;
  assert.ok(firstKey && secondKey && firstKey !== secondKey);
  const [first, second] = messages.map(message => message.querySelector(".kosaji-draft-guidance textarea"));
  first.value = "Newly typed guidance";
  first.dispatchEvent({ type: "input", isTrusted: true });
  restore.resolve({ [firstKey]: "Older saved guidance", [secondKey]: "Guidance for the second message" });
  await ui.settle();
  assert.equal(first.value, "Newly typed guidance");
  assert.equal(second.value, "Guidance for the second message");
  assert.deepEqual(writes, { [firstKey]: "Newly typed guidance" });
});

test("an invalidated Gmail context stops before opening a reply and retains per-message guidance", async () => {
  const ui = await contentUI({ footerReply: true }), button = ui.controls.querySelector("button"), guidance = ui.controls.querySelector("textarea");
  guidance.value = "Keep this unsaved direction while reloading";
  ui.invalidate();
  button.dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} }); await ui.settle();
  assert.equal(ui.footer.clickCount, 0); assert.equal(ui.editor.isConnected, false);
  assert.equal(ui.records.length, 0); assert.equal(button.disabled, true);
  ui.mutate([{ type: "childList", target: ui.doc.body, addedNodes: [ui.body], removedNodes: [] }]); await ui.settle();
  assert.equal(button.disabled, true);
  assert.equal(guidance.value, "Keep this unsaved direction while reloading");
  const status = ui.controls.querySelector('[role="status"]').textContent;
  assert.match(status, /ブラウザでこのGmailタブを再読み込み（⌘R）/);
  assert.doesNotMatch(status, /補助プログラム|インストール/);
});

test("reply transport failures distinguish a stale Gmail context and background failure from a native host failure", async () => {
  for (const failure of ["context", "missing", "closed", "empty", "host_unavailable", "host_exited", "host_io_error"]) {
    const native = failure.startsWith("host_");
    const ui = await contentUI({ draftFailure: native ? "" : failure }), button = ui.controls.querySelector("button");
    const instructions = ui.controls.querySelector("textarea"); instructions.value = "Keep my unsaved reply direction";
    button.dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} }); await ui.settle();
    if (native) { ui.reply({ ok: false, error: failure }); await ui.settle(); }
    const status = ui.controls.querySelector('[role="status"]').textContent;
    if (failure === "context") assert.match(status, /Kosajiが更新.*このGmailタブを再読み込み/);
    else if (native) assert.match(status, failure === "host_unavailable" ? /Macの補助プログラムに接続できません/ : new RegExp(failure));
    else assert.match(status, /Kosajiの返信処理との通信が切れました.*再読み込み/);
    if (!native) assert.doesNotMatch(status, /補助プログラム|インストール|Receiving end|message port|invalidated/);
    assert.equal(instructions.value, "Keep my unsaved reply direction");
    assert.equal(ui.editor.textContent, ""); assert.equal(button.disabled, false);
    assert.equal(ui.records.length, 1, "a failed draft is never retried automatically");
  }
});

test("account changes cancel ordinary and Zoom drafts before a late result can enter another account", async () => {
  for (const instructions of ["丁寧に返信", "Zoom会議を作成して返信"]) {
    const ui = await contentUI({ account: "owner@example.test" });
    ui.change(api.settings({ instructions }));
    const account = ui.doc.createElement("a", { href: "https://accounts.google.com", "data-email": "owner@example.test", "data-ogsr-up": "" }); ui.doc.body.append(account);
    const button = ui.controls.querySelector("button");
    button.dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} }); await ui.settle();
    // Zoom also hashes its context through WebCrypto's asynchronous worker.
    for (let attempt = 0; !ui.records.length && attempt < 20; attempt++) { await new Promise(resolve => setTimeout(resolve, 5)); await ui.settle(); }
    assert.equal(ui.records.length, 1, ui.controls.querySelector('[role="status"]').textContent);
    ui.setAccount("other@example.test"); account.setAttribute("data-email", "other@example.test");
    ui.mutate([{ type: "attributes", target: account, attributeName: "data-email" }]); await ui.settle();
    assert.equal(ui.records.at(-1).cancel, true, instructions); assert.equal(button.disabled, false);
    ui.reply({ ok: true, body: "Must not cross accounts", zoomProtocol: 1 }); await ui.settle(); assert.equal(ui.editor.textContent, "");
  }
});

test("cancellation releases the draft controls even when an extension reload closes the messaging context", async () => {
  const ui = await contentUI(), button = ui.controls.querySelector("button");
  button.dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} }); await ui.settle();
  ui.failCancel();
  const stop = ui.controls.querySelector(".kosaji-draft-stop");
  assert.equal(stop.hidden, false);
  assert.doesNotThrow(() => stop.dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} }));
  assert.equal(button.disabled, false); assert.equal(button.textContent, "返信をドラフト");
  ui.reply({ ok: true, body: "Stale result after reload" }); await flush(); assert.equal(ui.editor.textContent, "");
});

test("Gmail removing the injected controls restores the same guidance field without losing its contents", async () => {
  const ui = await contentUI(), field = ui.controls.querySelector("textarea");
  field.value = "Keep this per-reply direction"; ui.controls.remove();
  ui.mutate([{ type: "childList", target: ui.body.parentElement, addedNodes: [], removedNodes: [ui.controls] }]); await ui.settle();
  assert.equal(ui.controls.isConnected, true); assert.equal(ui.controls.querySelector("textarea"), field);
  assert.equal(field.value, "Keep this per-reply direction");
});

test("misplaced Reply Draft controls cannot start requests and return to their own message with guidance intact", async () => {
  const ui = await contentUI(), button = ui.controls.querySelector("button");
  const field = ui.controls.querySelector("textarea"), parent = ui.body.parentElement;
  field.value = "Personal guidance";
  const other = ui.doc.createElement("div", { class: "adn" });
  ui.doc.body.append(other);
  other.append(ui.controls);
  clickDraft(button);
  await ui.settle();
  assert.equal(ui.records.length, 0);
  assert.equal(ui.controls.parentElement === parent, true);
  assert.equal(other.contains(ui.controls), false);
  other.remove();
  ui.body.setAttribute("hidden", "");
  ui.mutate([{ type: "attributes", target: ui.body, attributeName: "hidden" }]);
  await ui.settle();
  assert.equal(ui.controls.isConnected, false);
  clickDraft(button);
  await ui.settle();
  assert.equal(ui.records.length, 0);
  ui.body.removeAttribute("hidden");
  ui.mutate([{ type: "attributes", target: ui.body, attributeName: "hidden" }]);
  await ui.settle();
  assert.equal(ui.controls.isConnected, true);
  assert.equal(ui.controls.querySelector("textarea") === field, true);
  clickDraft(button);
  await ui.settle();
  assert.equal(ui.records.length, 1);
  assert.equal(ui.records[0].request.replyInstructions, "Personal guidance");
});

test("badge, draft editor and Kosaji status updates skip discovery while relevant mail changes still cancel drafting", async () => {
  const ui = await contentUI(), button = ui.controls.querySelector("button");
  button.dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} }); await ui.settle();
  const query = ui.doc.querySelectorAll.bind(ui.doc); let scans = 0;
  ui.doc.querySelectorAll = selector => { if (selector === ".a3s") scans++; return query(selector); };
  const badge = ui.doc.createElement("span"); ui.doc.body.append(badge);
  for (const target of [badge, ui.editor, ui.controls.querySelector('[role="status"]')]) {
    ui.mutate([{ type: "characterData", target: { nodeType: 3, parentElement: target } }]); await ui.settle();
    ui.mutate([{ type: "childList", target, addedNodes: [{ nodeType: 3 }], removedNodes: [] }]); await ui.settle();
    ui.mutate([{ type: "attributes", target, attributeName: "class" }]); await ui.settle();
  }
  assert.equal(scans, 0); assert.equal(ui.records.length, 1);
  ui.body.textContent = "Changed source agreement";
  ui.mutate([{ type: "characterData", target: { nodeType: 3, parentElement: ui.body } }]); await ui.settle();
  assert.equal(ui.records.at(-1).cancel, true); assert.equal(button.disabled, false);
  ui.reply({ ok: true, body: "Must not insert" }); await flush(); assert.equal(ui.editor.textContent, "");
});

test("structural changes still discover new messages after unrelated text updates are filtered", async () => {
  const ui = await contentUI(), message = ui.doc.createElement("div", { class: "adn" }), body = ui.doc.createElement("div", { class: "a3s" });
  body.textContent = "New received message"; message.append(body); ui.doc.body.append(message);
  ui.mutate([{ type: "childList", target: ui.doc.body, addedNodes: [message], removedNodes: [] }]); await ui.settle();
  assert.equal(message.querySelector(".kosaji-draft-tools")?.querySelector("button").textContent, "返信をドラフト");
  assert.equal(ui.doc.querySelectorAll(".kosaji-draft-tools").length, 2);
});

test("visibility changes in a message wrapper discover an expanded body and sender changes cancel pending generation", async () => {
  const ui = await contentUI(), wrapper = ui.doc.createElement("div", { hidden: "" }), message = ui.doc.createElement("div", { class: "adn" }), body = ui.doc.createElement("div", { class: "a3s" });
  body.textContent = "Previously collapsed mail"; message.append(body); wrapper.append(message); ui.doc.body.append(wrapper);
  ui.mutate([{ type: "childList", target: ui.doc.body, addedNodes: [wrapper], removedNodes: [] }]); await ui.settle();
  assert.equal(message.querySelector(".kosaji-draft-tools"), null);
  wrapper.removeAttribute("hidden"); ui.mutate([{ type: "attributes", target: wrapper, attributeName: "hidden" }]); await ui.settle();
  assert.equal(message.querySelector(".kosaji-draft-tools").querySelector("button").textContent, "返信をドラフト");
  wrapper.remove(); ui.mutate([{ type: "childList", target: ui.doc.body, addedNodes: [], removedNodes: [wrapper] }]); await ui.settle();
  const button = ui.controls.querySelector("button");
  button.dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} }); await ui.settle();
  const sender = ui.body.parentElement.querySelector(".gD[email]"); sender.setAttribute("email", "changed@example.test");
  ui.mutate([{ type: "attributes", target: sender, attributeName: "email" }]); await ui.settle();
  assert.equal(ui.records.at(-1).cancel, true); assert.equal(button.disabled, false);
  ui.reply({ ok: true, body: "Stale sender reply" }); await flush(); assert.equal(ui.editor.textContent, "");
});
test("Gmail settings control uses background navigation on trusted clicks and reports failures safely", async () => {
  const ui = await contentUI(), settings = ui.controls.querySelector(".kosaji-draft-settings");
  assert.equal(settings.tagName, "BUTTON"); assert.equal(settings.type, "button");
  const click = (trusted = true) => settings.dispatchEvent({ type: "click", isTrusted: trusted, preventDefault() {}, stopPropagation() {} });
  click(false); assert.equal(ui.records.length, 0);
  click(); assert.equal(ui.records.length, 1); assert.equal(ui.records[0].channel, "kosaji-reply-draft-open-settings");
  assert.deepEqual(Object.keys(ui.records[0]), ["channel"]); assert.equal(ui.editor.textContent, "");
  assert.equal(ui.controls.querySelector('[role="status"]').textContent, "");
  for (const settingsFailure of ["runtime", "response", "context"]) {
    const failed = await contentUI({ settingsFailure });
    failed.controls.querySelector(".kosaji-draft-settings").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
    const text = failed.controls.querySelector('[role="status"]').textContent;
    assert.match(text, /設定を開けません.*再読み込み/); assert.doesNotMatch(text, /private fixture|invalidated/);
  }
});
test("integrated Gmail controls protect replies against synthetic clicks, edits and changed editors", async () => {
  const ui = await contentUI(), button = ui.controls.querySelector("button");
  button.dispatchEvent({ type: "click", isTrusted: false, preventDefault() {}, stopPropagation() {} }); await flush(); assert.equal(ui.records.length, 0);
  const click = () => button.dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  click(); await ui.settle(); assert.equal(ui.records[0].request.messages[0].body, "A real question");
  ui.reply({ ok: true, body: "Draft reply" }); await flush(); assert.match(ui.editor.textContent, /Draft reply/);
  click(); await ui.settle(); assert.match(ui.controls.querySelector('[role="status"]').textContent, /入力内容があります/);
  ui.editor.textContent = ""; click(); await ui.settle(); ui.editor.textContent = "User edit"; ui.doc.dispatchEvent({ type: "input", target: ui.editor });
  ui.reply({ ok: true, body: "Must not replace" }); await flush(); assert.equal(ui.editor.textContent, "User edit"); assert.equal(ui.records.at(-1).cancel, true);
  ui.editor.textContent = ""; click(); await ui.settle(); ui.editor.remove(); ui.reply({ ok: true, body: "Copy this reply" }); await flush();
  assert.equal(ui.controls.querySelector('[aria-label="生成した返信文"]').value, "Copy this reply");
  ui.change({ enabled: false }); assert.equal(ui.controls.isConnected, false);
});
function clickDraft(button, isTrusted = true) {
  button.dispatchEvent({ type: "click", isTrusted, preventDefault() {}, stopPropagation() {} });
}
async function attachmentChoices(secondName = "other.pdf") {
  const ui = await contentUI({ account: "owner@example.test", locale: "en" });
  const button = ui.controls.querySelector("button");
  ui.controls.querySelector("textarea").value = "別のメールの募集要項を探して添付してください。";
  clickDraft(button);
  await ui.settle();
  const item = { key: "mail:1", filename: "requested.pdf", size: 120, mimeType: "application/pdf" };
  ui.reply({ ok: true, attachmentProtocol: 1, candidates: [item, { ...item, key: "mail:2", filename: secondName, size: 121, mimeType: "application/octet-stream" }] });
  await ui.settle();
  const group = ui.controls.querySelector("fieldset");
  const check = group.querySelector("input");
  return { ...ui, item, button, group, check };
}
test("same-name choices explain how to retry with just the intended attachment", async () => {
  const ui = await attachmentChoices("requested.pdf");
  assert.match(ui.controls.querySelector('[role="status"]').textContent, /one file per name/);
  const captions = ui.group.querySelectorAll("span");
  assert.match(captions[0].textContent, /120 B.*application\/pdf/);
  assert.match(captions[1].textContent, /121 B.*application\/octet-stream/);
  const second = ui.group.querySelectorAll("input")[1];
  second.checked = true;
  clickDraft(second);
  clickDraft(ui.button);
  await ui.settle();
  assert.deepEqual([...ui.records[1].request.attachmentSelection], ["mail:2"]);
});
test("only the user's choices in the original visible attachment list may request files", async () => {
  for (const change of ["script", "key", "caption", "hidden", "moved", "removed", "extra", "sender", "source"]) {
    const ui = await attachmentChoices();
    ui.check.checked = true;
    clickDraft(ui.check, change !== "script");
    if (change === "key") ui.check.value = "mail:2";
    if (change === "caption") ui.check.parentElement.querySelector("span").textContent = "unrelated.txt";
    if (change === "hidden") ui.check.parentElement.setAttribute("hidden", "");
    if (change === "moved") ui.doc.body.append(ui.group);
    if (change === "removed") ui.check.parentElement.remove();
    if (change === "extra") ui.group.append(ui.doc.createElement("input"));
    if (change === "sender") ui.body.parentElement.querySelector(".gD").setAttribute("email", "new@example.test");
    if (change === "source") ui.body.textContent = "A different question";
    clickDraft(ui.button);
    await ui.settle();
    assert.equal(ui.records.length, 1, change);
    assert.match(ui.controls.querySelector('[role="status"]').textContent, /choices or contents changed/);
    assert.equal(ui.group.isConnected, false);
  }
});
test("a selected attachment stays bound to the original candidate when the reply editor opens", async () => {
  const ui = await attachmentChoices();
  ui.check.checked = true;
  clickDraft(ui.check);
  clickDraft(ui.button);
  await ui.settle();
  ui.reply({ ok: true, attachmentProtocol: 1, body: "No automatic upload", attachments: [ui.item],
    recipientPlan: { unresolved: true } });
  await ui.settle();
  assert.equal(ui.group.isConnected, true);
  assert.equal(ui.editor.textContent, "");
  assert.match(ui.controls.querySelector('[role="status"]').textContent, /recipient/i);
});
test("changed selection or helper metadata stops the reply before any selected file is uploaded", async () => {
  for (const change of ["unchecked", "caption", "filename", "size", "mimeType", "key", "missing"]) {
    const ui = await attachmentChoices();
    ui.check.checked = true;
    clickDraft(ui.check);
    clickDraft(ui.button);
    await ui.settle();
    assert.deepEqual([...ui.records[1].request.attachmentSelection], [ui.item.key]);
    if (change === "unchecked") ui.check.checked = false;
    if (change === "caption") ui.check.parentElement.querySelector("span").textContent = "unrelated.txt";
    const returned = { ...ui.item, [change]: change === "size" ? 1 : "changed" };
    ui.reply({ ok: true, attachmentProtocol: 1, body: "Not inserted", attachments: change === "missing" ? [] : [returned] });
    await ui.settle();
    assert.equal(ui.editor.textContent, "");
    assert.match(ui.controls.querySelector('[role="status"]').textContent, /choices or contents changed/, change);
  }
});
async function replyPreview({ text = "Generated text", defer = true, recipientPlan, ...options } = {}) {
  const ui = await contentUI({ locale: "en", ...options });
  const generate = ui.controls.querySelector("button");
  for (let i = 0; i < 200 && generate.disabled; i++) await new Promise(resolve => setTimeout(resolve, 5));
  clickDraft(generate);
  await ui.settle();
  assert.equal(ui.records.length, 1);
  if (defer) {
    ui.doc.hidden = true;
    ui.doc.dispatchEvent({ type: "visibilitychange" });
    ui.doc.hidden = false;
  }
  ui.reply({ ok: true, body: text, recipientPlan });
  await ui.settle();
  const preview = ui.controls.querySelector(".kosaji-draft-preview");
  const area = preview.querySelector("textarea");
  assert.equal(area.readOnly, true);
  assert.equal(area.value, text);
  assert.equal(ui.editor.textContent, "");
  return { ...ui, generate, preview, area, copy: preview.querySelector(".kosaji-draft-copy"),
    insert: preview.querySelector(".kosaji-draft-insert"), feedback: preview.querySelector('[role="status"]'),
    status: ui.controls.querySelector('[role="status"]') };
}

test("generated reply status joins sentences and localizes actions in each UI language", async () => {
  for (const locale of ["en", "de", "es", "fr", "it", "ja", "ko", "nl", "pt_BR", "ru", "zh_CN", "zh_TW"]) {
    const catalog = require(`../_locales/${locale}/messages.json`);
    const ui = await replyPreview({ locale });
    const gap = ["ja", "zh_CN", "zh_TW"].includes(locale) ? "" : " ";
    assert.equal(ui.status.textContent, catalog.reply_draft_the_reply_is_ready.message + gap + catalog.reply_draft_you_can_review_and_copy_the.message, locale);
    assert.equal(ui.copy.textContent, catalog.reply_draft_copy.message);
    assert.equal(ui.insert.textContent, catalog.reply_draft_insert_into_reply.message);
    if (locale !== "en") {
      assert.notEqual(ui.copy.textContent, "Copy");
      assert.notEqual(ui.insert.textContent, "Insert into reply");
    }
  }
});

test("trusted preview actions use the exact saved body, preserve recipient warnings and cannot repeat an insertion", async () => {
  const writes = [], text = "  A <reply>\n\n［要確認：場所］ & details  ";
  const clipboard = { async writeText(value) { writes.push(value); } };
  const ui = await replyPreview({ text, clipboard, defer: false, recipientPlan: { unresolved: true, recipients: [] } });
  const warning = "Could not identify the recipients. Add their email addresses to the reply instructions and retry.";
  assert.equal(ui.status.textContent, warning + " You can review and copy the generated text.");
  clickDraft(ui.copy, false); clickDraft(ui.insert, false);
  assert.deepEqual(writes, []); assert.equal(ui.editor.textContent, "");
  ui.area.value = "Changed from the page";
  clickDraft(ui.copy); await flush();
  assert.deepEqual(writes, [text]); assert.equal(ui.feedback.textContent, "Reply copied.");
  clipboard.writeText = async () => { throw new Error("denied"); };
  let selected = false;
  ui.area.select = () => { selected = true; ui.area.selectionStart = 0; ui.area.selectionEnd = ui.area.value.length; };
  clickDraft(ui.copy); await flush();
  assert.equal(ui.doc.activeElement, ui.area);
  assert.equal(selected, true); assert.equal(ui.area.value, text);
  assert.match(ui.feedback.textContent, /⌘C or Ctrl\+C/);
  assert.ok(ui.status.textContent.startsWith(warning));
  const inputs = [];
  ui.editor.addEventListener("input", event => inputs.push(event.data));
  ui.area.value = "Changed from the page again";
  clickDraft(ui.insert); await ui.settle();
  assert.match(ui.editor.textContent, /&lt;reply&gt;.*color:#c5221f.*&amp; details/);
  assert.equal(ui.preview.isConnected, false);
  assert.ok(ui.status.textContent.startsWith(warning + " Draft inserted. Fill in the 1 red marks"));
  ui.editor.textContent = "";
  clickDraft(ui.copy); clickDraft(ui.insert); await ui.settle();
  assert.deepEqual(inputs, [text]);
  assert.equal(ui.records.length, 1);
});

test("preview actions recheck the account, message, thread and source synchronously and after clipboard denial", async () => {
  const writes = [], denied = Promise.withResolvers();
  const ui = await replyPreview({ footerReply: true, account: "owner@example.test", messageId: "source",
    clipboard: { writeText(value) { writes.push(value); return denied.promise; } } });
  const message = ui.body.closest(".adn"), sender = message.querySelector(".gD"), heading = ui.doc.querySelector("h2");
  const url = ui.location.href;
  for (const [change, restore] of [
    [() => ui.setAccount("other@example.test"), () => ui.setAccount("owner@example.test")],
    [() => message.setAttribute("data-message-id", "wrong"), () => message.setAttribute("data-message-id", "source")],
    [() => ui.location.href += "-other", () => ui.location.href = url],
    [() => heading.textContent = "Other thread", () => heading.textContent = "Current thread"],
    [() => sender.setAttribute("email", "other@example.test"), () => sender.setAttribute("email", "source@example.test")],
    [() => ui.body.textContent = "Changed question", () => ui.body.textContent = "A real question"]
  ]) {
    change(); clickDraft(ui.copy); clickDraft(ui.insert); restore();
  }
  assert.deepEqual(writes, []); assert.equal(ui.editor.textContent, "");
  clickDraft(ui.copy);
  assert.deepEqual(writes, ["Generated text"]);
  ui.location.href += "-elsewhere";
  denied.reject(new Error("blocked")); await flush();
  assert.notEqual(ui.doc.activeElement, ui.area);
  ui.mutate([{ type: "attributes", target: message }]); await ui.settle();
  assert.equal(ui.preview.isConnected, false);
  assert.match(ui.status.textContent, /was hidden/);
  ui.location.href = url;
  ui.mutate([{ type: "attributes", target: message }]); await ui.settle();
  assert.equal(ui.controls.querySelectorAll(".kosaji-draft-preview").length, 1);
  clickDraft(ui.insert);
  assert.equal(ui.editor.textContent, "", "stale action stays inert after redraw");
  clickDraft(ui.controls.querySelector(".kosaji-draft-insert")); await ui.settle();
  assert.equal(ui.editor.textContent, "Generated text\n\n");
  assert.equal(ui.controls.querySelector(".kosaji-draft-preview"), null);
});

test("a partial redraw restores one complete preview and discarded actions stay inert", async () => {
  const writes = [];
  const ui = await replyPreview({ clipboard: { async writeText(text) { writes.push(text); } } });
  ui.area.remove();
  clickDraft(ui.copy); clickDraft(ui.insert);
  ui.mutate([{ type: "childList", target: ui.preview, addedNodes: [], removedNodes: [ui.area] }]);
  await ui.settle();
  assert.equal(ui.preview.isConnected, false);
  assert.equal(ui.controls.querySelectorAll(".kosaji-draft-preview").length, 1);
  assert.equal(ui.controls.querySelector(".kosaji-draft-preview textarea").value, "Generated text");
  clickDraft(ui.copy); clickDraft(ui.insert);
  assert.deepEqual(writes, []); assert.equal(ui.editor.textContent, "");
  ui.body.textContent = "Changed source";
  ui.mutate([{ type: "characterData", target: ui.body }]); await ui.settle();
  assert.equal(ui.controls.querySelector(".kosaji-draft-preview"), null);
});

test("preview scans narrow editor discovery but recheck every Gmail body marker at insertion", async () => {
  const ui = await replyPreview();
  const selector = require("../src/gmail-compose-body.js");
  const query = ui.doc.querySelectorAll.bind(ui.doc);
  let fullQueries = 0;
  ui.doc.querySelectorAll = value => {
    if (value === selector) fullQueries++;
    return query(value);
  };
  const auxiliary = ui.doc.createElement("div", { contenteditable: "true", role: "textbox" });
  auxiliary.textContent = "Keep this field";
  ui.doc.body.append(auxiliary);
  ui.body.append(ui.doc.createElement("div", { contenteditable: "true", g_editable: "true" }));
  ui.mutate([{ type: "childList", target: ui.doc.body, addedNodes: [auxiliary], removedNodes: [] }]);
  await ui.settle();

  // Gmail may mark a second compose between the last scan and the click.
  for (const [name, value] of [["g_editable", "true"], ["class", "editable"], ["aria-label", "Message Body"]]) {
    auxiliary.setAttribute(name, value);
    clickDraft(ui.insert);
    assert.match(ui.feedback.textContent, /another draft/i);
    assert.equal(ui.editor.textContent, "");
    auxiliary.removeAttribute(name);
  }
  clickDraft(ui.insert);
  await ui.settle();
  assert.equal(ui.editor.textContent, "Generated text\n\n");
  assert.equal(auxiliary.textContent, "Keep this field");
  assert.equal(fullQueries, 0, "the compound editor selector should run only on editable candidates");
});

test("manual insertion rejects ambiguous, unrelated, composing and edited replies and survives a failed insert", async () => {
  const ui = await replyPreview();
  const other = ui.doc.createElement("div", { g_editable: "true", contenteditable: "true" });
  ui.doc.body.append(other);
  clickDraft(ui.insert); assert.match(ui.feedback.textContent, /Another draft/);
  ui.editor.remove(); clickDraft(ui.insert);
  assert.equal(other.textContent, "");
  other.remove(); ui.doc.body.append(ui.editor);
  clickDraft(ui.insert); assert.equal(ui.editor.textContent, "");
  ui.body.parentElement.append(ui.editor);
  ui.editor.dispatchEvent({ type: "compositionstart", bubbles: true });
  clickDraft(ui.insert); assert.equal(ui.editor.textContent, "");
  ui.editor.dispatchEvent({ type: "compositionend", bubbles: true });
  ui.editor.textContent = "User text";
  clickDraft(ui.insert); assert.equal(ui.editor.textContent, "User text");
  assert.match(ui.feedback.textContent, /already contains text/);
  ui.editor.textContent = "";
  const focus = ui.editor.focus.bind(ui.editor);
  ui.editor.focus = () => { focus(); ui.editor.textContent = "Edited on focus"; };
  clickDraft(ui.insert); assert.equal(ui.editor.textContent, "Edited on focus");
  ui.editor.focus = focus; ui.editor.textContent = "";
  ui.doc.execCommand = () => { throw new Error("failed"); };
  clickDraft(ui.insert); await ui.settle();
  assert.equal(ui.area.isConnected, true); assert.equal(ui.insert.disabled, false);
  assert.equal(ui.editor.children.length, 0);
  assert.match(ui.feedback.textContent, /Could not insert/);
  assert.equal(ui.records.length, 1);
});

test("opening a missing reply waits for one bound editor and rechecks the source and edits before inserting", async () => {
  for (const change of ["none", "different editor", "authored", "source", "account", "hidden"]) {
    const ui = await replyPreview({ footerReply: true, account: "owner@example.test", messageId: "original" });
    ui.editor.remove();
    clickDraft(ui.insert); clickDraft(ui.insert); clickDraft(ui.generate);
    assert.equal(ui.footer.clickCount, 2);
    assert.equal(ui.insert.disabled, true);
    ui.scan(); await flush();
    if (change === "different editor") ui.doc.body.append(ui.editor);
    if (change === "authored") ui.editor.textContent = "Keep mine";
    if (change === "source") ui.body.textContent = "New message";
    if (change === "account") ui.setAccount("other@example.test");
    if (change === "hidden") { ui.doc.hidden = true; ui.doc.dispatchEvent({ type: "visibilitychange" }); }
    for (let i = 0; i < 3; i++) await ui.settle();
    assert.equal(ui.records.length, 1);
    assert.equal(ui.editor.textContent, change === "none" ? "Generated text\n\n" : change === "authored" ? "Keep mine" : "", change);
    assert.equal(ui.preview.isConnected, ["different editor", "authored", "hidden"].includes(change), change);
  }
});

test("automatic insertion failure preserves a usable preview and removes only the empty insertion paragraph", async () => {
  const ui = await contentUI({ locale: "en" });
  const signature = ui.doc.createElement("div", { class: "gmail_signature" });
  signature.textContent = "Signature";
  ui.editor.append(signature);
  const command = ui.doc.execCommand;
  ui.doc.execCommand = () => true; // Gmail accepted the command but nothing was inserted.
  clickDraft(ui.controls.querySelector("button")); await ui.settle();
  ui.reply({ ok: true, body: "Try again" }); await ui.settle();
  assert.deepEqual(ui.editor.children, [signature]);
  assert.equal(ui.controls.querySelector('[role="status"]').textContent, "Could not insert the reply. You can review and copy the generated text.");
  ui.doc.execCommand = command;
  clickDraft(ui.controls.querySelector(".kosaji-draft-insert")); await ui.settle();
  assert.equal(ui.editor.textContent, "Try again\n\n");
  assert.equal(signature.isConnected, true);
  assert.equal(ui.controls.querySelector(".kosaji-draft-preview"), null);
});

test("previous messages and editor changes are checked again when a pending reply adjustment finishes", async () => {
  const ui = await contentUI({ footerReply: true, locale: "en" });
  const item = ui.body.closest(".h7");
  const earlier = ui.doc.createElement("div", { class: "adn", "data-message-id": "earlier" });
  const text = ui.doc.createElement("div", { class: "a3s" });
  text.textContent = "Earlier mail"; earlier.append(text);
  item.parentElement.insertBefore(earlier, item);
  clickDraft(ui.controls.querySelector("button")); await ui.settle();
  ui.doc.dispatchEvent({ type: "keydown", isTrusted: true });
  ui.reply({ ok: true, body: "Based on two messages" }); await ui.settle();
  const insert = ui.controls.querySelector(".kosaji-draft-insert");
  ui.doc.documentElement.setAttribute("data-kosaji-copy-rules-pending", "true");
  clickDraft(insert); await flush();
  text.textContent = "Edited";
  ui.doc.documentElement.removeAttribute("data-kosaji-copy-rules-pending");
  await ui.settle();
  assert.equal(ui.editor.textContent, "");
  clickDraft(insert); await ui.settle();
  assert.equal(ui.editor.textContent, "");
  earlier.setAttribute("data-message-id", "another");
  text.remove(); clickDraft(insert); await ui.settle();
  assert.equal(ui.editor.textContent, "");
  earlier.setAttribute("data-message-id", "earlier");
  clickDraft(insert); await ui.settle();
  assert.equal(ui.editor.textContent, "Based on two messages\n\n");
});

test("failed retries preserve the previous result, the recipient warning and the latest failure notice", async () => {
  const ui = await replyPreview({ account: "owner@example.test", messageId: "retry", recipientPlan: { unresolved: false, recipients: [{ mode: "cc", target: "person@example.test" }] } });
  const warning = "The reply is ready. Review the suggested recipients in Gmail’s address fields.";
  assert.equal(ui.status.textContent, warning + " You can review and copy the generated text.");
  clickDraft(ui.generate); await ui.settle();
  clickDraft(ui.insert); assert.equal(ui.editor.textContent, "");
  ui.reply({ ok: false, error: "timeout" }); await ui.settle();
  assert.ok(ui.status.textContent.startsWith(warning + " "));
  clickDraft(ui.generate); await ui.settle();
  ui.doc.dispatchEvent({ type: "keydown", isTrusted: true, target: ui.doc.body });
  ui.reply({ ok: false, error: "cli_failed" }); await ui.settle();
  assert.match(ui.status.textContent, /The CLI could not generate.*Terminal\. You can review/);
  assert.equal(ui.controls.querySelector(".kosaji-draft-preview textarea").value, "Generated text");
  clickDraft(ui.controls.querySelector(".kosaji-draft-insert")); await ui.settle();
  assert.match(ui.status.textContent, /The CLI could not generate.*Terminal\. Draft inserted\./);
  assert.ok(ui.status.textContent.startsWith(warning + " "));
  assert.equal(ui.editor.textContent, "Generated text\n\n");
});

async function polishPreview({ original = "Please review", revised = "Please take a look", clipboard } = {}) {
  const ui = await contentUI({ account: "owner@example.test", messageId: "polish-source", locale: "en", clipboard });
  ui.editor.textContent = original;
  ui.doc.dispatchEvent({ type: "input", target: ui.editor });
  const button = ui.controls.querySelector(".kosaji-polish");
  for (let i = 0; i < 200 && button.disabled; i++) {
    await ui.settle();
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(button.disabled, false);
  clickDraft(button);
  await ui.settle();
  assert.equal(ui.records[0].request.draftBody, original);
  ui.reply({ ok: true, body: revised, polishProtocol: 1 });
  await ui.settle();
  ui.doc.createRange = () => ({ setStart() {}, setEnd() {} });
  const preview = ui.controls.querySelector(".kosaji-polish-preview");
  const [apply, copy, dismiss] = preview.querySelectorAll("button");
  const proposal = preview.querySelectorAll("textarea")[1];
  return { ...ui, preview, apply, copy, dismiss, proposal, original, revised };
}

test("denied clipboard writes select only the saved preview text and verify the selection", async () => {
  for (const polish of [false, true]) {
    const clipboard = { async writeText() { throw new Error("denied"); } };
    const ui = await (polish ? polishPreview({ clipboard }) : replyPreview({ clipboard }));
    const area = polish ? ui.proposal : ui.area;
    const text = polish ? ui.revised : "Generated text";
    const status = ui.preview.querySelector('[role="status"]');
    area.value = "Replaced on the page";
    area.select = () => { area.selectionStart = 0; area.selectionEnd = area.value.length; };
    clickDraft(ui.copy); await flush();
    assert.equal(area.value, text);
    assert.match(status.textContent, /Ctrl\+C/);
    area.select = () => { area.selectionStart = 1; };
    clickDraft(ui.copy); await flush();
    assert.match(status.textContent, /Could not copy/);
    area.focus = () => ui.editor.focus();
    area.select = () => { throw new Error("must not select after focus moved"); };
    clickDraft(ui.copy); await flush();
    assert.equal(ui.doc.activeElement, ui.editor);
    assert.match(status.textContent, /Could not copy/);
  }
});

test("a delayed copy denial cannot interrupt editing or replace newer copy feedback", async () => {
  for (const polish of [false, true]) {
    for (const edit of [false, true]) {
      const older = Promise.withResolvers();
      const clipboard = { writeText: () => older.promise };
      const ui = await (polish ? polishPreview({ clipboard }) : replyPreview({ clipboard }));
      const area = polish ? ui.proposal : ui.area;
      const status = ui.preview.querySelector('[role="status"]');
      area.select = () => {};
      ui.copy.focus();
      clickDraft(ui.copy);
      if (edit) ui.editor.focus();
      else {
        clipboard.writeText = async () => {};
        clickDraft(ui.copy); await flush();
      }
      older.reject(new Error("denied")); await flush();
      assert.equal(ui.doc.activeElement === (edit ? ui.editor : ui.copy), true);
      assert.match(status.textContent, edit ? /Could not copy/ : /copied\./);
    }
  }
});

test("Polish requires review for changed signs, currency, percentages and time of day", async () => {
  for (const [original, revised, changed] of [
    ["Balance: −100", "Balance: 100", true],
    ["Balance: $150", "Balance: €150", true],
    ["Tax: 10%", "Tax: 10", true],
    ["Meet at 9:30 am", "Meet at 9:30 PM", true],
    ["午前9時", "午後9時", true],
    ["合計は500円", "合計は500ドル", true],
    ["Meet at 9 AM", "Please meet at 9 a.m.", false],
    ["合計：￥１２３", "合計は¥123です。", false],
    ["Discount: −10 ％", "Discount: -10%", false]
  ]) {
    const ui = await polishPreview({ original, revised });
    assert.equal(ui.apply.disabled, changed, revised);
    if (changed) {
      clickDraft(ui.apply);
      assert.equal(ui.editor.textContent, original);
      assert.match(ui.preview.querySelector("p").textContent, /Numbers/);
    }
  }
});

test("a partial Polish redraw restores one complete suggestion and retires replaced actions", async () => {
  for (const missing of ["proposal", "apply", "preview"]) {
    const copies = [];
    const ui = await polishPreview({ clipboard: { async writeText(text) { copies.push(text); } } });
    const node = ui[missing], parent = node.parentElement;
    assert.equal(ui.apply.disabled, false);
    node.remove();
    clickDraft(ui.copy); clickDraft(ui.apply); clickDraft(ui.dismiss);
    assert.deepEqual(copies, []);
    assert.equal(ui.editor.textContent, ui.original);
    ui.mutate([{ type: "childList", target: parent, addedNodes: [], removedNodes: [node] }]);
    await ui.settle();
    const [panel] = ui.controls.querySelectorAll(".kosaji-polish-preview");
    assert.ok(panel && panel !== ui.preview);
    assert.equal(ui.preview.isConnected, false);
    assert.deepEqual(panel.querySelectorAll("textarea").map(field => field.value), [ui.original, ui.revised]);
    clickDraft(ui.copy); clickDraft(ui.apply); clickDraft(ui.dismiss);
    assert.equal(panel.isConnected, true);
    assert.deepEqual(copies, []);
    clickDraft(panel.querySelectorAll("button")[1]);
    assert.deepEqual(copies, [ui.revised]);
    assert.equal(ui.records.length, 1);
  }
});

test("Polish cannot apply if focusing Gmail moves the preview out of its message", async () => {
  const ui = await polishPreview();
  const focus = ui.editor.focus;
  ui.editor.focus = () => { focus.call(ui.editor); ui.doc.body.append(ui.preview); };
  clickDraft(ui.apply);
  assert.equal(ui.editor.textContent, ui.original);
  assert.equal(ui.controls.querySelectorAll(".kosaji-polish-preview").length, 1);
});

test("polishing previews the original text, allows copying after edits and requires a trusted apply action", async () => {
  const writes = [];
  const clipboard = { async writeText(text) { writes.push(text); } };
  const ui = await contentUI({ account: "owner@example.test", clipboard });
  const message = ui.body.closest(".adn");
  message.setAttribute("data-message-id", "polish-message");
  Object.defineProperty(ui.editor, "childNodes", { get: () => [{
    nodeType: 3, data: ui.editor.textContent, textContent: ui.editor.textContent
  }] });
  ui.editor.textContent = "元の文章 ［要確認］";
  ui.mutate([{ type: "attributes", target: message, attributeName: "data-message-id" }]); await ui.settle();
  const controls = message.querySelector(".kosaji-draft-tools");
  const dispatch = (button, isTrusted = true) => button.dispatchEvent({ type: "click", isTrusted, preventDefault() {}, stopPropagation() {} });
  const polish = controls.querySelector(".kosaji-polish");
  const preview = () => controls.querySelector(".kosaji-polish-preview");
  const apply = () => preview().querySelector("button");
  // Computing the message identity is asynchronous. Wait for the actual
  // native request before simulating a reply, even on a loaded runner.
  const requestPolish = async () => {
    const before = ui.records.length;
    dispatch(polish);
    for (let i = 0; i < 200 && ui.records.length === before; i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(ui.records.length, before + 1);
    assert.equal(ui.records[before].request.type, "polish");
  };
  dispatch(polish, false); await ui.settle(); assert.equal(ui.records.length, 0);
  await requestPolish();
  assert.equal(ui.records[0].request.draftBody, "元の文章 ［要確認］");
  assert.equal(ui.records[0].request.type, "polish");
  const revised = "推敲済みの文章\n［要確認］";
  ui.reply({ ok: true, body: revised, polishProtocol: 1 }); await ui.settle();
  assert.equal(ui.editor.textContent, "元の文章 ［要確認］");
  const proposal = preview().querySelectorAll("textarea")[1];
  const [, copy, dismiss] = preview().querySelectorAll("button");
  const copyStatus = preview().querySelector('[role="status"]');
  assert.equal(proposal.value, revised);
  assert.equal(apply().disabled, false);
  dispatch(apply(), false); assert.equal(ui.editor.textContent, "元の文章 ［要確認］");
  ui.editor.textContent = "新しい追記";
  ui.doc.dispatchEvent({ type: "input", target: ui.editor });
  assert.equal(apply().disabled, true);
  dispatch(apply()); assert.equal(ui.editor.textContent, "新しい追記");
  dispatch(copy, false); assert.deepEqual(writes, []);
  ui.setAccount("other@example.test");
  dispatch(copy); assert.deepEqual(writes, []);
  ui.setAccount("owner@example.test");
  dispatch(copy); await flush();
  assert.deepEqual(writes, [revised]);
  assert.equal(copyStatus.textContent, "推敲案をコピーしました。");
  assert.equal(ui.editor.textContent, "新しい追記");
  assert.equal(apply().disabled, true);

  let selected = false;
  proposal.select = () => { selected = true; proposal.selectionStart = 0; proposal.selectionEnd = proposal.value.length; };
  clipboard.writeText = async () => { throw new Error("Clipboard blocked"); };
  dispatch(copy); await flush();
  assert.equal(ui.doc.activeElement, proposal);
  assert.equal(selected, true);
  assert.match(copyStatus.textContent, /⌘C \/ Ctrl\+C/);

  dispatch(dismiss);
  assert.equal(preview(), null);
  selected = false;
  dispatch(copy); await flush();
  assert.equal(selected, false);
  await requestPolish();
  ui.reply({ ok: true, body: "確認済み", polishProtocol: 1 }); await ui.settle();
  ui.doc.createRange = () => ({ setStart() {}, setEnd() {} });
  ui.doc.execCommand = (command, _ui, text) => {
    assert.equal(command, "insertHTML"); ui.editor.textContent = text; return true;
  };
  const focus = ui.editor.focus;
  ui.editor.focus = () => controls.querySelector("textarea").focus();
  dispatch(apply());
  assert.equal(ui.editor.textContent, "新しい追記");
  assert.ok(preview());
  ui.editor.focus = focus;
  dispatch(apply());
  assert.equal(ui.editor.textContent, "確認済み");
  assert.equal(preview(), null);
});
test("focus changes before insertion keep the reply in its original context", async () => {
  for (const redirect of ["field", "thread"]) {
    const ui = await contentUI(), field = ui.controls.querySelector("textarea");
    ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await ui.settle();
    const focus = ui.editor.focus.bind(ui.editor);
    ui.editor.focus = () => {
      focus();
      if (redirect === "field") field.focus();
      else ui.body.textContent = "A different message";
    };
    ui.reply({ ok: true, body: "Original reply" }); await ui.settle();
    assert.equal(ui.editor.textContent, "");
    assert.equal(field.textContent, "");
    const result = ui.controls.querySelector('[aria-label="生成した返信文"]');
    if (redirect === "field") assert.equal(result.value, "Original reply");
    else assert.equal(result, null);
  }
});
test("an unavailable Copilot model shows model-setting guidance and leaves the empty reply intact", async () => {
  const ui = await contentUI();
  ui.change(api.settings({ provider: "copilot", models: { copilot: "unavailable-model" } }));
  ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} }); await ui.settle();
  assert.equal(ui.records[0].request.model, "unavailable-model");
  ui.reply({ ok: false, error: "model_unavailable" }); await flush();
  const status = ui.controls.querySelector('[role="status"]').textContent;
  assert.match(status, /モデル.*利用できません.*CLIの標準.*Auto/); assert.doesNotMatch(status, /ログイン/);
  assert.equal(ui.editor.textContent, ""); assert.equal(ui.controls.querySelector("button").disabled, false);
});

test("per-message guidance survives retries and copied results, cancels stale generation, and rejects excessive combined instructions", async () => {
  const ui = await contentUI(), field = ui.controls.querySelector("textarea"), button = ui.controls.querySelector("button");
  assert.equal(field.parentElement.tagName, "LABEL");
  const click = () => button.dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  field.value = "今回はお断りする。\nお礼を添えて短く。";
  click(); await ui.settle();
  assert.equal(field.isConnected, true); assert.equal(ui.records[0].request.replyInstructions, field.value);
  assert.equal(ui.records[0].request.instructions, api.DEFAULTS.instructions);
  ui.reply({ ok: false, error: "cli_failed" }); await flush();
  click(); await ui.settle(); assert.equal(ui.records[1].request.replyInstructions, field.value);
  field.value = "来週の候補日を尋ねる。"; field.dispatchEvent({ type: "input", bubbles: true });
  assert.equal(ui.records.at(-1).cancel, true); assert.match(ui.controls.querySelector('[role="status"]').textContent, /方針が変更/);
  ui.reply({ ok: true, body: "Stale reply" }); await flush(); assert.equal(ui.editor.textContent, "");
  click(); await ui.settle(); assert.equal(ui.records.at(-1).request.replyInstructions, field.value);
  ui.editor.remove(); ui.reply({ ok: true, body: "Reply to copy" }); await flush();
  assert.equal(ui.controls.querySelector('[aria-label="生成した返信文"]').value, "Reply to copy"); assert.equal(field.value, "来週の候補日を尋ねる。");
  ui.body.parentElement.append(ui.editor);
  field.value = ""; click(); await ui.settle();
  assert.equal(ui.controls.querySelector('[aria-label="生成した返信文"]').value, "Reply to copy");
  assert.equal(field.isConnected, true); assert.equal(ui.records.at(-1).request.replyInstructions, "");
  ui.reply({ ok: false, error: "cli_failed" }); await flush();
  assert.equal(ui.controls.querySelector('[aria-label="生成した返信文"]').value, "Reply to copy");
  const count = ui.records.length;
  field.value = "x".repeat(4000); click(); await ui.settle();
  assert.equal(ui.records.length, count); assert.match(ui.controls.querySelector('[role="status"]').textContent, /方針が長すぎ/);
  assert.equal(field.value.length, 4000); assert.equal(button.disabled, false);
  assert.equal(ui.controls.querySelector('[aria-label="生成した返信文"]').value, "Reply to copy");
  field.value = "短く返信"; click(); await ui.settle();
  ui.reply({ ok: true, body: "New guided reply" }); await flush();
  assert.match(ui.editor.textContent, /New guided reply/); assert.equal(ui.controls.querySelector('[aria-label="生成した返信文"]'), null);
});

test("oversized guidance stops before opening Gmail's native reply or expanding earlier messages", async () => {
  const ui = await contentUI({ footerReply: true });
  const missing = ui.doc.createElement("div", { class: "adn" });
  ui.body.parentElement.parentElement.insertBefore(missing, ui.body.parentElement);
  ui.controls.querySelector("textarea").value = "x".repeat(4000);
  ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await ui.settle();
  assert.equal(ui.records.length, 0); assert.equal(ui.footer.clickCount, 0);
  assert.match(ui.controls.querySelector('[role="status"]').textContent, /方針が長すぎ/);
});

test("new drafts prefer message Reply all controls and preserve their Cc recipients", async () => {
  for (const label of ["Reply all", "Reply to all", "全員に返信", "全員へ返信"]) {
    const ui = await contentUI({ footerReply: true }), message = ui.body.parentElement;
    const single = ui.doc.createElement("button", { "aria-label": "Reply" });
    const all = ui.doc.createElement("button", { "aria-label": label });
    const cc = ui.doc.createElement("input", { name: "cc" }); cc.value = "first@example.test, second@example.test";
    single.addEventListener("click", () => message.append(ui.editor));
    all.addEventListener("click", () => message.append(cc, ui.editor)); message.append(single, all);
    ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await ui.settle();
    assert.equal(all.clickCount, 1, label); assert.equal(single.clickCount, 0); assert.equal(ui.footer.clickCount, 0);
    assert.equal(ui.records.length, 1);
    ui.reply({ ok: true, body: "Reply to everyone" }); await flush();
    assert.match(ui.editor.textContent, /Reply to everyone/);
    assert.equal(cc.isConnected, true); assert.equal(cc.value, "first@example.test, second@example.test");
  }
});
test("thread footer Reply all takes priority over a message header Reply", async () => {
  const ui = await contentUI({ footerReply: true }), message = ui.body.parentElement;
  const single = ui.doc.createElement("button", { "aria-label": "Reply to sender" }); message.append(single);
  single.addEventListener("click", () => message.append(ui.editor));
  const all = ui.doc.createElement("span", { role: "link", "data-tooltip": "全員に返信" }); all.textContent = "全員に返信";
  ui.footer.parentElement.append(all); all.addEventListener("click", () => message.append(ui.editor));
  ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await ui.settle();
  assert.equal(all.clickCount, 1); assert.equal(single.clickCount, 0); assert.equal(ui.footer.clickCount, 0); assert.equal(ui.records.length, 1);
});
test("only Reply all is enough to open a draft, while unsafe controls cannot replace Reply", async () => {
  const ui = await contentUI({ footerReply: true }); ui.footer.textContent = "Reply all";
  ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await ui.settle(); assert.equal(ui.footer.clickCount, 1); assert.equal(ui.records.length, 1);
  const safe = await contentUI({ footerReply: true }), message = safe.body.parentElement;
  const bodySpoof = safe.doc.createElement("button", { "aria-label": "Reply all" }); safe.body.append(bodySpoof);
  const hidden = safe.doc.createElement("button", { "aria-label": "Reply all", hidden: "" });
  const disabled = safe.doc.createElement("button", { "aria-label": "Reply all", "aria-disabled": "true" });
  const nested = safe.doc.createElement("div", { "data-message-id": "other" }), nestedAll = safe.doc.createElement("button", { "aria-label": "Reply all" });
  nested.append(nestedAll); message.append(hidden, disabled, nested);
  safe.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await safe.settle(); assert.equal(safe.footer.clickCount, 1); assert.equal(safe.records.length, 1);
  for (const control of [bodySpoof, hidden, disabled, nestedAll]) assert.equal(control.clickCount, 0);
});
test("the French draft action opens Gmail’s French Reply all control without clicking message content", async () => {
  const ui = await contentUI({ footerReply: true, locale: "fr" });
  ui.footer.textContent = "Répondre à tous";
  const spoof = ui.doc.createElement("button", { "aria-label": "Répondre à tous" });
  ui.body.append(spoof);
  const draft = ui.controls.querySelector("button");
  assert.equal(ui.controls.lang, "fr");
  assert.equal(draft.textContent, "Rédiger une réponse");
  draft.dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await ui.settle();
  assert.equal(ui.footer.clickCount, 1);
  assert.equal(spoof.clickCount, 0);
  assert.equal(ui.records.length, 1);
});
test("ambiguous footer Reply all controls stop instead of dropping back to Reply", async () => {
  const ui = await contentUI({ footerReply: true }), all = [];
  for (let i = 0; i < 2; i++) {
    const control = ui.doc.createElement("span", { role: "link" }); control.textContent = "Reply all";
    ui.footer.parentElement.append(control); all.push(control);
  }
  ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await ui.settle();
  assert.equal(ui.footer.clickCount, 0); assert.equal(ui.records.length, 0);
  assert.equal(all.every(control => control.clickCount === 0), true);
  assert.match(ui.controls.querySelector('[role="status"]').textContent, /返信ボタンを特定できません/);
});
test("an earlier message uses its own Reply all instead of the newer message's footer", async () => {
  const ui = await contentUI({ footerReply: true, newerMessage: true }), message = ui.body.parentElement;
  ui.footer.textContent = "Reply all";
  const all = ui.doc.createElement("button", { "aria-label": "Reply all" });
  message.append(all); all.addEventListener("click", () => message.append(ui.editor));
  ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await ui.settle();
  assert.equal(all.clickCount, 1); assert.equal(ui.footer.clickCount, 0); assert.equal(ui.records.length, 1);
});
test("thread footer Reply links open only the latest message and skip a newer collapsed message", async () => {
  const latest = await contentUI({ footerReply: true });
  latest.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await latest.settle();
  assert.equal(latest.footer.clickCount, 1); assert.equal(latest.records.length, 1);
  latest.reply({ ok: false, error: "native_permission_missing" }); await flush();
  latest.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} }); await latest.settle();
  assert.equal(latest.footer.clickCount, 1); assert.equal(latest.records.length, 2);
  latest.reply({ ok: true, body: "Footer reply" }); await flush(); assert.match(latest.editor.textContent, /Footer reply/);
  const older = await contentUI({ footerReply: true, newerMessage: true });
  older.footer.textContent = "Reply all";
  older.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} }); await flush();
  assert.equal(older.footer.clickCount, 0); assert.equal(older.records.length, 0); assert.match(older.controls.querySelector('[role="status"]').textContent, /返信ボタンを特定できません/);
});
test("a footer cannot reply past newer history with a different message marker", async () => {
  for (const attrs of [{ class: "adx" }, { "data-message-id": "later" }]) {
    const ui = await contentUI({ footerReply: true });
    ui.body.closest(".h7").after(ui.doc.createElement("div", attrs));
    clickDraft(ui.controls.querySelector("button")); await ui.settle();
    assert.equal(ui.footer.clickCount, 0);
    assert.equal(ui.records.length, 0);
  }
});
test("restored Gmail inline drafts stay attached to their original message", async () => {
  const restored = await contentUI({ footerReply: true, restoredDraft: true });
  restored.footer.textContent = "Reply all";
  const cc = restored.doc.createElement("input", { name: "cc" }); cc.value = "chosen@example.test"; restored.editor.parentElement.append(cc);
  const click = () => restored.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  click(); await restored.settle(); assert.equal(restored.records.length, 1); assert.equal(restored.footer.clickCount, 0);
  restored.reply({ ok: true, body: "Restored draft reply" }); await flush(); assert.match(restored.editor.textContent, /Restored draft reply/);
  assert.equal(cc.value, "chosen@example.test"); assert.equal(restored.footer.clickCount, 0);
  click(); await restored.settle(); assert.equal(restored.records.length, 1); assert.match(restored.controls.querySelector('[role="status"]').textContent, /入力内容があります/);
});
test("an auxiliary textbox cannot be treated as the reply, before or after opening the draft", async () => {
  const ui = await contentUI({ footerReply: true });
  const auxiliary = ui.doc.createElement("div", { contenteditable: "true", role: "textbox" });
  ui.body.closest(".h7").append(auxiliary);
  const button = ui.controls.querySelector("button");
  button.dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await ui.settle();
  assert.equal(ui.footer.clickCount, 1);
  assert.equal(ui.records.length, 1);
  auxiliary.textContent = "Keep the auxiliary field";
  auxiliary.dispatchEvent({ type: "input", bubbles: true });
  ui.reply({ ok: true, body: "Only the Gmail reply" });
  await flush();
  assert.match(ui.editor.textContent, /Only the Gmail reply/);
  assert.equal(auxiliary.textContent, "Keep the auxiliary field");
});
test("a second native compose still prevents writing to an ambiguous draft", async () => {
  const ui = await contentUI();
  const otherDraft = ui.doc.createElement("div", { contenteditable: "true", class: "editable", role: "textbox" });
  ui.doc.body.append(otherDraft);
  ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await ui.settle();
  assert.equal(ui.records.length, 0);
  assert.match(ui.controls.querySelector('[role="status"]').textContent, /他の下書き/);
});

async function inlineReply() {
  const ui = await contentUI({ footerReply: true, locale: "en" });
  const form = ui.doc.createElement("form", { class: "M9" });
  ui.editor.removeAttribute("g_editable");
  ui.editor.setAttribute("aria-label", "Corps du message");
  ui.editor.setAttribute("aria-multiline", "true");
  ui.footer.textContent = "Reply all";
  ui.footer.addEventListener("click", () => {
    ui.body.closest(".h7").append(form);
    form.append(ui.editor);
    ui.editor.focus();
  });
  return { ...ui, form, draft: ui.controls.querySelector("button"), status: ui.controls.querySelector('[role="status"]') };
}

test("a localized multiline compose body works on open, retry and manual insertion", async () => {
  const ui = await inlineReply();
  clickDraft(ui.draft);
  await ui.settle(); await ui.settle(); await ui.settle();
  assert.equal(ui.records.length, 1, ui.status.textContent);
  ui.reply({ ok: false, error: "cli_failed" }); await ui.settle();
  clickDraft(ui.draft); await ui.settle();
  assert.equal(ui.footer.clickCount, 1);
  assert.equal(ui.records.length, 2);
  ui.doc.dispatchEvent({ type: "keydown", isTrusted: true });
  ui.reply({ ok: true, body: "Review first" }); await ui.settle();
  assert.equal(ui.editor.textContent, "");
  clickDraft(ui.controls.querySelector(".kosaji-draft-insert")); await ui.settle();
  assert.equal(ui.editor.textContent, "Review first\n\n");
});

test("recipient textboxes do not compete with the body, but another compose does", async () => {
  const ui = await inlineReply();
  ui.editor.setAttribute("g_editable", "true");
  const cc = ui.doc.createElement("div", { name: "cc", class: "editable", contenteditable: "true", role: "textbox" });
  cc.textContent = "cc@example.test"; ui.form.append(cc);
  clickDraft(ui.draft);
  await ui.settle(); await ui.settle(); await ui.settle();
  assert.equal(ui.records.length, 1, ui.status.textContent);
  const other = ui.doc.createElement("div", { contenteditable: "true", role: "textbox", "aria-multiline": "true" });
  const compose = ui.doc.createElement("div", { class: "M9", role: "dialog" });
  compose.append(other); ui.doc.body.append(compose);
  ui.reply({ ok: true, body: "Ambiguous" }); await ui.settle();
  assert.equal(cc.textContent, "cc@example.test");
  assert.equal(ui.editor.textContent, "");
  assert.equal(other.textContent, "");
  assert.equal(ui.controls.querySelector(".kosaji-draft-preview textarea").value, "Ambiguous");
});

test("an auxiliary field, message content or a different compose cannot become the opened reply", async () => {
  for (const kind of ["auxiliary", "no compose", "received", "unrelated", "other message", "two bodies", "replacement"]) {
    const ui = await inlineReply();
    if (kind === "auxiliary") ui.editor.removeAttribute("aria-multiline");
    if (kind === "no compose") ui.form.removeAttribute("class");
    if (kind === "unrelated" || kind === "other message" || kind === "replacement") ui.editor.setAttribute("g_editable", "true");
    ui.footer.addEventListener("click", () => {
      if (kind === "received") ui.body.append(ui.form);
      if (kind === "unrelated") ui.doc.body.append(ui.form);
      if (kind === "other message") {
        const other = ui.doc.createElement("div", { class: "adn" });
        ui.body.closest(".h7").after(other); other.append(ui.form);
      }
      if (kind === "two bodies") ui.form.append(ui.doc.createElement("div", { contenteditable: "true", g_editable: "true" }));
    });
    clickDraft(ui.draft);
    if (kind === "replacement") {
      for (let i = 0; i < 4; i++) { ui.scan(); await flush(); }
      ui.editor.remove();
      ui.form.append(ui.doc.createElement("div", { contenteditable: "true", g_editable: "true" }));
    }
    for (let i = 0; i < 5; i++) await ui.settle();
    assert.equal(ui.records.length, 0, kind);
    assert.equal(ui.draft.disabled, false, kind);
    assert.equal(ui.footer.clickCount, 1, kind);
  }
});

test("the multiline body keeps edit and IME protection and cannot move to a different message", async () => {
  for (const change of ["input", "compositionstart", "moved", "lost marker"]) {
    const ui = await inlineReply();
    clickDraft(ui.draft); await ui.settle();
    assert.equal(ui.records.length, 1);
    if (change === "moved") ui.doc.body.append(ui.form);
    else if (change === "lost marker") ui.editor.removeAttribute("aria-multiline");
    else {
      ui.editor.dispatchEvent({ type: change, bubbles: true });
      assert.equal(ui.records.at(-1).cancel, true);
    }
    ui.reply({ ok: true, body: "Late reply" }); await ui.settle();
    assert.equal(ui.editor.textContent, "", change);
  }
});

test("reply preparation gives a late copy-rule adjustment time to settle and stays bounded", async () => {
  for (const stuck of [false, true]) {
    const ui = await contentUI({ footerReply: true, locale: "en" });
    const flag = "data-kosaji-copy-rules-pending";
    ui.doc.documentElement.setAttribute(flag, "true");
    clickDraft(ui.controls.querySelector("button"));
    for (let i = 0; i < 47; i++) { ui.scan(); await flush(); }
    if (!stuck) ui.doc.documentElement.removeAttribute(flag);
    for (let i = 0; i < 7; i++) { ui.scan(); await flush(); }
    assert.equal(ui.records.length, 0, "still settling");
    for (let i = 0; i < 4; i++) await ui.settle();
    assert.equal(ui.records.length, stuck ? 0 : 1, ui.controls.querySelector('[role="status"]').textContent);
    assert.equal(ui.footer.clickCount, 1);
    if (stuck) assert.equal(ui.controls.querySelector("button").disabled, false);
  }
});

test("automatic insertion rechecks editor ownership, edits, and pending work even on focus", async () => {
  for (const change of ["moved", "edited", "pending", "composing"]) {
    const ui = await contentUI({ footerReply: true });
    clickDraft(ui.controls.querySelector("button")); await ui.settle();
    assert.equal(ui.records.length, 1);
    const focus = ui.editor.focus.bind(ui.editor);
    ui.editor.focus = () => {
      focus();
      if (change === "moved") ui.doc.body.append(ui.editor);
      if (change === "edited") ui.editor.textContent = "Keep this";
      if (change === "pending") ui.doc.documentElement.setAttribute("data-kosaji-reply-subject-pending", "true");
      if (change === "composing") ui.editor.dispatchEvent({ type: "compositionstart", bubbles: true });
    };
    ui.reply({ ok: true, body: "Keep for review" }); await ui.settle();
    assert.equal(ui.editor.textContent, change === "edited" ? "Keep this" : "", change);
    assert.equal(ui.controls.querySelector(".kosaji-draft-preview textarea").value, "Keep for review");
  }
});

test("cached Gmail headings and untrusted body headings cannot change the selected subject", async () => {
  const ui = await contentUI({ footerReply: true, cachedHeading: true });
  ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await ui.settle();
  assert.equal(ui.records.length, 1); assert.equal(ui.records[0].request.subject, "Current thread"); assert.equal(ui.footer.clickCount, 1);
  ui.reply({ ok: true, body: "Correct subject reply" }); await flush(); assert.match(ui.editor.textContent, /Correct subject reply/);
});
test("Gmail editor preparation waits for pending adjustments and then unchanged body HTML", async () => {
  const ui = await contentUI();
  ui.doc.documentElement.setAttribute("data-kosaji-reply-subject-pending", "true");
  ui.doc.documentElement.setAttribute("data-kosaji-copy-rules-pending", "true");
  ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  for (let i = 0; i < 4; i++) { ui.scan(); await flush(); }
  assert.equal(ui.records.length, 0);
  ui.doc.documentElement.removeAttribute("data-kosaji-reply-subject-pending");
  for (let i = 0; i < 4; i++) { ui.scan(); await flush(); }
  assert.equal(ui.records.length, 0);
  ui.doc.documentElement.removeAttribute("data-kosaji-copy-rules-pending");
  for (let i = 0; i < 5; i++) { ui.scan(); await flush(); }
  assert.equal(ui.records.length, 0);
  ui.editor.append(ui.doc.createElement("div", { class: "gmail_quote" }));
  for (let i = 0; i < 5; i++) { ui.scan(); await flush(); }
  assert.equal(ui.records.length, 0);
  await ui.settle(); assert.equal(ui.records.length, 1);
  ui.reply({ ok: true, body: "Settled reply" }); await flush(); assert.match(ui.editor.textContent, /Settled reply/);
});
test("expanded Gmail history allows drafting but an edit during generation still protects the reply", async () => {
  const ui = await contentUI();
  const attribution = ui.doc.createElement("div", { class: "gmail_attr" });
  attribution.textContent = "2026年12月24日(木) 10:30 送信者 <source@example.test>:";
  const original = ui.doc.createElement("blockquote", { class: "gmail_quote" });
  original.textContent = "A real question";
  ui.editor.append(attribution, original);
  clickDraft(ui.controls.querySelector("button"));
  await ui.settle();
  assert.equal(ui.records.length, 1);
  ui.editor.textContent = "編集中";
  ui.editor.dispatchEvent({ type: "input", bubbles: true });
  ui.reply({ ok: true, body: "Must not insert" });
  await ui.settle();
  assert.equal(ui.records.at(-1).cancel, true);
  assert.equal(ui.editor.textContent, "編集中");
  assert.deepEqual(ui.editor.children, [attribution, original]);
});
test("a date and sender, a Gmail class or an indented block alone cannot establish quoted history", async () => {
  const line = "2026年12月24日(木) 10:30 送信者 <source@example.test>:";
  for (const [headerClass, text, quoteClass] of [
    ["", line, "gmail_quote"],
    ["gmail_attr", "My reply", "gmail_quote"],
    ["gmail_attr", line, ""],
    ["gmail_attr", line + "\n追記", "gmail_quote"],
    ["", "", ""]
  ]) {
    const ui = await contentUI();
    const header = ui.doc.createElement("div", { class: headerClass });
    header.textContent = text;
    const block = ui.doc.createElement("blockquote", { class: quoteClass });
    block.textContent = "Keep this text";
    ui.editor.append(header, block);
    clickDraft(ui.controls.querySelector("button"));
    await ui.settle();
    assert.equal(ui.records.length, 0);
    assert.match(ui.controls.querySelector('[role="status"]').textContent, /入力内容があります/);
    assert.equal(ui.editor.innerText, text + block.textContent);
  }
});
test("newly opened replies with persistent text stop once and never resume after the warning", async () => {
  const ui = await contentUI({ footerReply: true });
  ui.editor.textContent = "My existing reply";
  const button = ui.controls.querySelector("button");
  button.dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await ui.settle(); // Past the usual one-second stability check.
  assert.equal(button.disabled, true);
  assert.equal(ui.records.length, 0);
  await ui.settle(); await ui.settle(); // Past the five-second readiness deadline.
  assert.equal(button.disabled, false);
  assert.match(ui.controls.querySelector('[role="status"]').textContent, /入力内容があります/);
  assert.equal(ui.editor.textContent, "My existing reply");
  ui.editor.textContent = "";
  await ui.settle();
  assert.equal(ui.records.length, 0);
  assert.equal(ui.footer.clickCount, 1);
});
test("an edit or a different editor stops a pending quote check", async () => {
  for (const replace of [false, true]) {
    const ui = await contentUI({ footerReply: true });
    ui.editor.textContent = "Unmarked quote";
    ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await ui.settle();
    if (replace) {
      ui.editor.remove();
      ui.scan(); await flush();
      assert.equal(ui.controls.querySelector("button").disabled, true);
      ui.doc.body.append(ui.doc.createElement("div", { contenteditable: "true", g_editable: "true" }));
    } else {
      ui.editor.textContent = "My edit";
      ui.editor.dispatchEvent({ type: "input", bubbles: true });
      assert.equal(ui.controls.querySelector("button").disabled, false);
    }
    await ui.settle();
    assert.match(ui.controls.querySelector('[role="status"]').textContent, replace ? /他の下書き/ : /返信が編集/);
    assert.equal(ui.records.length, 0);
    assert.equal(ui.editor.textContent, replace ? "Unmarked quote" : "My edit");
  }
});
test("the subject and sender are rechecked at dispatch and insertion even without a DOM observer callback", async () => {
  const ui = await contentUI({ footerReply: true, restoredDraft: true });
  const click = () => ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  const heading = ui.doc.querySelector("h2.hP");
  click(); await flush();
  heading.textContent = "Updated thread subject";
  await ui.settle();
  assert.equal(ui.records.length, 0);
  assert.match(ui.controls.querySelector('[role="status"]').textContent, /生成を停止/);
  click(); await ui.settle();
  assert.equal(ui.records[0].request.subject, heading.textContent);
  const message = ui.body.closest(".adn");
  message.querySelector(".gD[email]").remove();
  message.append(ui.doc.createElement("span", { class: "gD", email: "different@example.test" }));
  ui.reply({ ok: true, body: "Stale sender reply" }); await flush();
  assert.equal(ui.editor.textContent, "");
  assert.match(ui.controls.querySelector('[role="status"]').textContent, /生成を停止/);
});
test("reply context excludes another visible thread and uses only the selected thread's earlier messages", async () => {
  const ui = await contentUI({ footerReply: true });
  const other = ui.doc.createElement("div"), heading = ui.doc.createElement("h2", { class: "hP" });
  heading.textContent = "Unrelated private thread";
  const foreignMessage = ui.doc.createElement("div", { class: "adn" }), foreignBody = ui.doc.createElement("div", { class: "a3s" });
  foreignBody.textContent = "PRIVATE unrelated message"; foreignMessage.append(foreignBody); other.append(heading, foreignMessage);
  ui.doc.body.append(other, ...ui.doc.body.children.slice());
  const thread = ui.body.closest(".adn").parentElement.parentElement;
  const earlier = ui.doc.createElement("div", { class: "adn" }), earlierBody = ui.doc.createElement("div", { class: "a3s" });
  earlierBody.textContent = "Earlier message in this thread"; earlier.append(earlierBody); thread.insertBefore(earlier, ui.body.closest(".adn").parentElement);
  ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await ui.settle();
  assert.deepEqual(Array.from(ui.records[0].request.messages, m => m.body), ["Earlier message in this thread", "A real question"]);
  ui.reply({ ok: true, body: "Scoped reply" }); await flush();
});
test("keyboard interaction cancels preparation but allows generation without stealing focus", async () => {
  const ui = await contentUI();
  const click = () => ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  click(); ui.doc.dispatchEvent({ type: "keydown", isTrusted: true, target: ui.doc.body }); await ui.settle();
  assert.equal(ui.records.length, 0);
  click(); await ui.settle();
  ui.doc.dispatchEvent({ type: "keydown", isTrusted: true, target: ui.doc.body });
  ui.reply({ ok: true, body: "Available to copy" }); await flush();
  assert.equal(ui.editor.textContent, ""); assert.equal(ui.records.length, 1);
  assert.equal(ui.controls.querySelector('[aria-label="生成した返信文"]').value, "Available to copy");
});
test("an ambiguous thread boundary stops drafting without borrowing a different conversation's history", async () => {
  const ui = await contentUI(), other = ui.doc.createElement("div"), heading = ui.doc.createElement("h2", { class: "hP" });
  heading.textContent = "Other conversation";
  const message = ui.doc.createElement("div", { class: "adn" }), body = ui.doc.createElement("div", { class: "a3s" });
  body.textContent = "PRIVATE other history"; message.append(body); other.append(heading, message);
  ui.doc.body.append(other, ...ui.doc.body.children.slice());
  ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} }); await ui.settle();
  assert.equal(ui.records.length, 0); assert.match(ui.controls.querySelector('[role="status"]').textContent, /すべて展開/); assert.equal(ui.editor.textContent, "");
});
test("a failed storage call or a closed settings page cannot block later Reply Draft saves", async () => {
  let listener, stored = api.settings(), failure, writes = 0;
  const chrome = { runtime: { id: "a".repeat(32), onMessage: { addListener(fn) { listener = fn; } } },
    tabs: { onRemoved: { addListener() {} } }, storage: { local: {
      get() {
        if (failure === "read") throw new Error("PRIVATE read");
        if (failure === "empty") return Promise.resolve(null);
        if (failure === "corrupt") return Promise.resolve({ [api.KEY]: { provider: { toString: false } } });
        return Promise.resolve({ [api.KEY]: stored });
      },
      set(values) {
        if (failure === "write") throw new Error("PRIVATE write");
        stored = values[api.KEY]; writes++;
        return Promise.resolve();
      }
    } } };
  runSource("src/reply-draft/background.js", vm.createContext({ chrome, KosajiReplyDraft: api, importScripts() {}, URL, setTimeout, clearTimeout }));
  const sender = { id: chrome.runtime.id, url: `chrome-extension://${chrome.runtime.id}/src/options.html` };
  const message = { channel: "kosaji-reply-draft-settings", expected: stored, next: api.settings({ instructions: "First" }) };
  const replies = [];
  for (failure of ["read", "empty", "corrupt", "write"]) {
    listener(message, sender, result => replies.push(result));
    await flush();
    assert.deepEqual(structuredClone(replies.shift()), { ok: false, error: "settings_unavailable" });
  }
  assert.equal(writes, 0);
  failure = null;
  listener(message, sender, () => { throw new Error("Page closed"); });
  listener(message, sender, result => replies.push(result));
  listener({ ...message, expected: message.next, next: api.settings({ instructions: "Second" }) }, sender, result => replies.push(result));
  await flush();
  assert.deepEqual(replies.map(result => result.error || result.ok), ["settings_conflict", true]);
  assert.equal(stored.instructions, "Second");
  assert.equal(writes, 2);
});
test("background serializes competing settings saves and rejects stale or foreign writes", async () => {
  let listener, pendingWrite, stored = api.settings(), failRead = false, failWrite = false;
  const chrome = { runtime: { id: "a".repeat(32), onMessage: { addListener(fn) { listener = fn; } } },
    storage: { local: {
      async get() { if (failRead) throw new Error("fixture private path"); return { [api.KEY]: stored }; },
      set(values) {
        return new Promise((resolve, reject) => {
          pendingWrite = () => {
            if (failWrite) { reject(new Error("fixture quota")); return; }
            stored = values[api.KEY];
            resolve();
          };
        });
      }
    } },
    tabs: { onRemoved: { addListener() {} } } };
  runSource("src/reply-draft/background.js", vm.createContext({ chrome, KosajiReplyDraft: api, importScripts() {}, URL, setTimeout, clearTimeout }));
  const sender = { id: chrome.runtime.id, url: `chrome-extension://${chrome.runtime.id}/src/options.html#reply-draft` };
  const before = stored, first = api.settings({ instructions: "First page" }), second = api.settings({ instructions: "Second page" }), replies = [];
  const message = next => ({ channel: "kosaji-reply-draft-settings", expected: before, next });
  listener(message(first), sender, r => replies.push(r)); listener(message(second), sender, r => replies.push(r));
  await flush(); assert.equal(typeof pendingWrite, "function"); pendingWrite(); await flush();
  assert.equal(stored.instructions, "First page"); assert.deepEqual(replies.map(r => r.ok ? "saved" : r.error), ["saved", "settings_conflict"]);
  listener(message(second), { ...sender, url: "https://mail.google.com/mail/u/0/", frameId: 0 }, r => replies.push(r));
  assert.equal(replies.at(-1).error, "invalid_request");
  listener({ ...message(second), next: {} }, sender, r => replies.push(r)); assert.equal(replies.at(-1).error, "invalid_settings");
  failRead = true; listener({ ...message(second), expected: stored }, sender, r => replies.push(r)); await flush(); assert.equal(replies.at(-1).error, "settings_unavailable");
  failRead = false; failWrite = true; listener({ ...message(second), expected: stored }, sender, r => replies.push(r)); await flush(); pendingWrite(); await flush();
  assert.equal(replies.at(-1).error, "settings_unavailable"); assert.equal(stored.instructions, "First page");
  failWrite = false; listener({ ...message(second), expected: stored }, sender, r => replies.push(r)); await flush(); pendingWrite(); await flush();
  assert.equal(replies.at(-1).ok, true); assert.equal(stored.instructions, "Second page");
});
test("collapsed earlier messages are loaded in order, include own closing evidence and stop when any historical body changes", async () => {
  const ui = await contentUI({ footerReply: true, restoredDraft: true, account: 'owner@example.test' });
  const item = ui.body.closest('.h7'), thread = item.parentElement, history = [];
  for (let i = 0; i < 8; i++) {
    const message = ui.doc.createElement('div', { class: 'adn ady' }), header = ui.doc.createElement('div', { class: 'aju' });
    const sender = ui.doc.createElement('span', { class: 'gD', email: i === 6 ? 'owner@example.test' : 'other@example.test' });
    const body = ui.doc.createElement('div', { class: 'a3s', hidden: '' });
    body.textContent = i === 6 ? 'We agreed on Tuesday.\nRegards,\nRobin\nPrevious quote' : `Historical fact ${i}`;
    if (i === 6) { const quote = ui.doc.createElement('blockquote', { class: 'gmail_quote' }); quote.textContent = 'Previous quote'; body.append(quote); }
    header.addEventListener('click', () => body.removeAttribute('hidden'));
    message.append(sender, header, body); thread.insertBefore(message, item); history.push({ body, header });
  }
  const newer = ui.doc.createElement('div', { class: 'adn' }), newerBody = ui.doc.createElement('div', { class: 'a3s' });
  newerBody.textContent = 'Later message must not leak into an earlier reply'; newer.append(newerBody); thread.append(newer);
  ui.controls.querySelector('button').dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} }); await ui.settle();
  assert.equal(ui.records.length, 1); const request = ui.records[0].request;
  assert.equal(request.messages.length, 9); assert.equal(request.messages[0].body, 'Historical fact 0'); assert.equal(request.messages.at(-1).body, 'A real question');
  assert.ok(history.every(item => item.header.clickCount === 1));
  assert.equal(request.messages[6].fromUser, true); assert.equal(request.messages[6].signatureClosing, 'We agreed on Tuesday.\nRegards,\nRobin');
  assert.equal(request.messages[0].fromUser, false); assert.equal(request.signaturePresent, false);
  history[0].body.textContent = 'Changed agreement';
  ui.reply({ ok: true, body: 'Must not insert against changed history' }); await flush();
  assert.equal(ui.editor.textContent, ''); assert.match(ui.controls.querySelector('[role="status"]').textContent, /停止/);
});
async function draftThread(earlier, selected, quote = "") {
  const ui = await contentUI({ footerReply: true, restoredDraft: true, newerMessage: true });
  const item = ui.body.closest(".h7");
  ui.body.textContent = selected;
  if (quote) {
    const block = ui.doc.createElement("blockquote", { class: "gmail_quote", hidden: "" });
    block.textContent = quote;
    ui.body.append(block);
  }
  const bodies = earlier.map(text => {
    const message = ui.doc.createElement("div", { class: text === null ? "adx" : "adn" });
    const body = ui.doc.createElement("div", { class: "a3s" });
    body.textContent = text;
    if (text !== null) message.append(body);
    item.parentElement.insertBefore(message, item);
    return body;
  });
  ui.controls.querySelector("button").dispatchEvent({ type: "click", isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await ui.settle();
  const status = () => ui.controls.querySelector('[role="status"]').textContent;
  assert.equal(ui.records.length, 1, status());
  const request = api.nativeRequest(ui.records[0].request);
  return { ui, status, bodies, messages: request.messages };
}
test("drafting uses the latest 100 messages through the selection and checks the retained history before insertion", async () => {
  const recent = Array.from({ length: 99 }, (_, i) => `Recent ${i}`);
  const { ui, status, messages, bodies } = await draftThread([null, "Old", ...recent], "Selected");
  assert.deepEqual(messages.map(m => m.body), [...recent, "Selected"]);
  assert.equal(messages[0].earlierMessagesOmitted, true);
  assert.match(status(), /省略.*100通/);
  bodies[2].textContent = "Changed after dispatch";
  ui.reply({ ok: true, body: "Stale" }); await flush();
  assert.equal(ui.editor.textContent, "");
  assert.match(status(), /停止/);
});
test("exactly 60,000 characters fit and older mail beyond that limit does not block insertion", async () => {
  const earlier = ["あ".repeat(20000), "い".repeat(20000)], selected = "う".repeat(20000);
  const exact = await draftThread(earlier, selected);
  assert.deepEqual(exact.messages.map(m => m.body), [...earlier, selected]);
  assert.doesNotMatch(exact.status(), /省略/);
  const { ui, messages, status } = await draftThread([null, "a", ...earlier], selected);
  assert.deepEqual(messages.map(m => m.body), [...earlier, selected]);
  assert.equal(messages[0].earlierMessagesOmitted, true);
  ui.reply({ ok: true, body: "Draft" }); await flush();
  assert.match(ui.editor.textContent, /Draft/);
  assert.match(status(), /省略.*返信欄/);
});
test("a deferred preview keeps the history offset and omission notice when inserted", async () => {
  const { ui, status } = await draftThread([null, "a".repeat(20000), "b".repeat(20000)], "c".repeat(20000));
  ui.doc.hidden = true;
  ui.reply({ ok: true, body: "Recent reply" }); await ui.settle();
  assert.match(status(), /省略.*コピー/);
  ui.doc.hidden = false;
  clickDraft(ui.controls.querySelector(".kosaji-draft-insert")); await ui.settle();
  assert.match(ui.editor.textContent, /Recent reply/);
  assert.match(status(), /省略.*返信欄/);
});
test("long visible bodies keep their opening without splitting an emoji or changing the original mail", async () => {
  const opening = "新".repeat(19999), original = opening + "😀最後";
  const { ui, messages, status } = await draftThread(["Earlier"], original);
  assert.equal(messages.at(-1).body, opening);
  assert.equal(messages.at(-1).bodyTruncated, true);
  assert.equal(ui.body.innerText, original);
  ui.doc.hidden = true;
  ui.reply({ ok: true, body: "Review me" }); await flush();
  assert.match(status(), /省略.*コピー/);
  assert.equal(ui.controls.querySelector('[aria-label="生成した返信文"]').value, "Review me");
});
test("oversized hidden quotes yield to visible mail and never leak through another request field", async () => {
  const { ui, messages, status } = await draftThread(["Earlier"], "Latest question", "Omitted quote".repeat(2000));
  assert.deepEqual(messages.map(m => m.body), ["Earlier", "Latest question"]);
  assert.equal(messages.at(-1).bodyTruncated, true);
  assert.doesNotMatch(JSON.stringify(ui.records), /Omitted quote/);
  assert.match(status(), /省略/);
  ui.body.querySelector("blockquote").textContent = "Changed";
  ui.reply({ ok: true, body: "Stale" }); await flush();
  assert.equal(ui.editor.textContent, "");
});
test("native byte limits account for Chrome escapes and keep the newest whole messages", async () => {
  const recent = "<".repeat(20000), selected = "A" + "\u2028".repeat(19998) + "B";
  const { messages } = await draftThread(["<".repeat(20000), recent], selected);
  assert.deepEqual(messages.map(m => m.body), [recent, selected]);
  assert.equal(messages[0].earlierMessagesOmitted, true);
});
test("missing or grouped history stops generation rather than silently using only the latest mail", async () => {
  for (const kind of ['adn', 'adx']) {
    const ui = await contentUI({ footerReply: true, restoredDraft: true }), item = ui.body.closest('.h7');
    item.parentElement.insertBefore(ui.doc.createElement('div', { class: kind }), item);
    ui.controls.querySelector('button').dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} }); await ui.settle();
    assert.equal(ui.records.length, 0); assert.equal(ui.editor.textContent, ''); assert.match(ui.controls.querySelector('[role="status"]').textContent, /すべて展開/);
  }
});
test("signature metadata comes only from an identified account and nonempty native signatures suppress duplication", async () => {
  const ui = await contentUI(); const sender = ui.body.closest('.adn').querySelector('.gD'); sender.textContent = 'Me';
  const signature = ui.doc.createElement('div', { 'data-smartmail': 'gmail_signature' }); signature.textContent = 'Robin'; ui.editor.append(signature);
  ui.controls.querySelector('button').dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} }); await ui.settle();
  assert.equal(ui.records[0].request.messages[0].fromUser, false); assert.equal(ui.records[0].request.messages[0].signatureClosing, undefined);
  assert.equal(ui.records[0].request.signaturePresent, true);
  ui.reply({ ok: false, error: 'cli_failed' }); await flush();
});
test("a signature inside an unmarked blockquote is not the reply signature", async () => {
  const ui = await contentUI();
  const block = ui.doc.createElement("blockquote");
  const signature = ui.doc.createElement("div", { class: "gmail_signature" });
  signature.textContent = "Sender signature";
  block.append(signature);
  ui.editor.append(block);
  clickDraft(ui.controls.querySelector("button"));
  await ui.settle();
  assert.equal(ui.records[0].request.signaturePresent, false);
  ui.reply({ ok: false, error: "cli_failed" }); await flush();
});
test("hidden quoted history is included without expanding an email control and its changes cancel insertion", async () => {
  const ui = await contentUI({ account: 'owner@example.test' });
  const quote = ui.doc.createElement('blockquote', { class: 'gmail_quote', hidden: '' });
  quote.textContent = 'On Friday owner@example.test wrote:\nThe entrance is north.\nRegards,\nRobin';
  const wrapper = ui.doc.createElement('div', { class: 'gmail_extra' }); wrapper.append(quote); ui.body.append(wrapper);
  const spoof = ui.doc.createElement('button', { 'aria-label': 'Expand all' }); quote.append(spoof);
  ui.controls.querySelector('button').dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} }); await ui.settle();
  const request = ui.records[0].request;
  assert.equal(request.userEmail, 'owner@example.test'); assert.equal(request.messages[0].fromUser, false);
  assert.match(request.messages[0].body, /Quoted history:[\s\S]*entrance is north/); assert.equal(spoof.clickCount, 0);
  quote.textContent = 'A changed prior agreement'; ui.reply({ ok: true, body: 'Must not insert' }); await flush();
  assert.equal(ui.editor.textContent, '');
});
