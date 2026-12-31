import test from "node:test";
import assert from "node:assert/strict";
import { referenceService, jumpToReference } from "../packages/extension/src/reference-service.js";
import { documentFixture, exampleLines, exampleUri } from "./fixtures/reference-documents.js";
import { BRIDGE_CAPABILITIES, BRIDGE_PROTOCOL_VERSION, PRODUCT_VERSION } from "../packages/core/src/version.js";

const doc = documentFixture(exampleLines), documentId = doc.documentId;
const uri = "chrome-extension://abcdefghijk/";
const sender = { id: "abcdefghijk", url: uri + "sidepanel.html" };
const tab = { id: 11, windowId: 8, active: true };
const page = { id: sender.id, tab, frameId: 0, url: "https://docs.google.com/document/d/" + documentId + "/edit" };
const context = { documentId, chromeTabId: tab.id };
const ready = { type: "kosaji.bridgeReady", productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION,
  capabilities: BRIDGE_CAPABILITIES };
const location = { documentId, tabId: "t.0", windowId: 8, occurrence: 1, needle: "Fig. 1" };
const opts = () => ({ deadlineAt: Date.now() + 5000 });
function chromeFixture(t) {
  const opens = [], updates = [], notifications = [];
  const original = globalThis.chrome;
  globalThis.chrome = {
    runtime: {
      id: sender.id, getURL: path => uri + path,
      getManifest: () => ({ side_panel: { default_path: "sidepanel.html" } }),
      async sendMessage(msg) { notifications.push(msg); },
    },
    sidePanel: { async open(options) { opens.push(options); } },
    tabs: {
      async create(options) { opens.push(options); return { id: 45 }; },
      async update(id) { updates.push(id); return { id }; },
      async query() { return [tab]; },
      async sendMessage(id, msg) {
        if (id === 55) throw new Error();
        if (msg.type === "kosaji.referenceJump") return { found: true };
        if (msg.type === "kosaji.documentContext") return { ok: true, documentId };
        return { documentId, tabId: "t.0" };
      },
    },
  };
  t.after(() => { globalThis.chrome = original; });
  return { opens, updates, notifications };
}

test("only the extension panel can read a document, see local metadata or prepare a confirmed operation", async t => {
  const { opens, notifications } = chromeFixture(t);
  let peer = ready, answer = true;
  const service = referenceService({
    context: async () => context, read: async () => doc, list: async () => ({ documents: [] }), pick: async () => [documentId],
    peer: () => peer,
    send({ request: { method, id } }) {
      if (answer === undefined) return;
      service.receive({ id: "unknown" });
      service.receive(answer ? { id, ok: true, result: { method } } : { id, ok: false, error: { code: "ZOTERO_UNAVAILABLE" } });
    },
  });
  const call = (action, params = {}) => service.handle({ action, params }, sender);
  await assert.rejects(service.handle({ action: "document", params: { documentId } }, page), { code: "PANEL_REQUIRED" });
  await assert.rejects(service.handle({ action: "current" }, { ...sender, id: "other" }), { code: "PANEL_REQUIRED" });
  await assert.rejects(call("unrelated"), { code: "UNKNOWN_METHOD" });
  await assert.rejects(call("current"), { code: "INVALID_REQUEST" });
  assert.deepEqual(await call("current", { windowId: 8 }), { documentId, companion: true });
  await assert.rejects(service.handle({ action: "aiStart" }, page), { code: "PANEL_REQUIRED" });
  assert.equal((await call("aiProviders")).method, "aiProviders");
  const selectionArgs = { documentIds: [documentId], windowId: 8 };
  await assert.rejects(call("aiSelection", { ...selectionArgs, documentIds: ["another-document"] }), { code: "DOCUMENT_MISMATCH" });
  await assert.rejects(call("aiSelection", selectionArgs), { code: "AI_SELECTION" });
  const sendMessage = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = async (id, msg) => {
    assert.equal(id, tab.id);
    assert.deepEqual(msg, { type: "kosaji.readSelection", documentId });
    return { text: "Selected text" };
  };
  assert.deepEqual(await call("aiSelection", selectionArgs), { documentId, text: "Selected text" });
  chrome.tabs.sendMessage = sendMessage;
  assert.equal((await call("document", { documentId })).index.fields.length, 2);
  assert.deepEqual(await call("documents"), { documents: [] });
  assert.deepEqual(await call("pick"), { documentIds: [documentId] });
  await assert.rejects(service.handle({ action: "pick" }, page), { code: "PANEL_REQUIRED" });
  const msg = { fieldId: "AAAAAA", documentId, open: true };
  await service.select(msg, { ...page, frameId: 1 });
  await service.select(msg, { ...page, url: "https://example.org" });
  await service.select({ ...msg, fieldId: "/" }, page);
  assert.equal(opens.length, 0);
  await service.select(msg, page);
  assert.deepEqual(opens, [{ windowId: 8 }]);
  assert.deepEqual(notifications, [{ type: "kosaji.referenceSelected", windowId: 8 }]);
  assert.deepEqual(await call("selection", { windowId: 3 }), {});
  assert.deepEqual(await call("selection", { windowId: 8 }), { documentId, fieldId: msg.fieldId });
  assert.deepEqual(await call("selection", { windowId: 8 }), {});
  assert.deepEqual(await call("jump", location), { found: true });
  assert.deepEqual(await call("reading", { itemUri: exampleUri }), { method: "reading" });
  const plan = await call("prepare", { mode: "cite", documentId, revisionId: doc.revisionId, itemUri: exampleUri });
  assert.deepEqual(await call("confirm", { documentId, ticket: plan.ticket }), { method: "apply" });
  assert.deepEqual(await call("refresh", { documentId }), { method: "refresh" });
  await assert.rejects(call("refresh", { documentId: "other-document" }), { code: "DOCUMENT_MISMATCH" });
  answer = false;
  await assert.rejects(call("library", { query: "foo" }), { code: "ZOTERO_UNAVAILABLE" });
  await assert.rejects(call("prepare", { mode: "cite", documentId, revisionId: doc.revisionId,
    itemUri: exampleUri.replace("ABCD", "CDEF") }), { code: "ZOTERO_UNAVAILABLE" });
  answer = undefined;
  const waiting = call("reading");
  await Promise.resolve();
  service.disconnect();
  await assert.rejects(waiting, { code: "BRIDGE_UNAVAILABLE" });
  peer = undefined;
  await assert.rejects(call("aiStart"), { code: "AI_UPDATE_REQUIRED" });
  await assert.rejects(call("prepare", { mode: "rewrite" }), { code: "AI_UPDATE_REQUIRED" });
  await assert.rejects(call("reading"), { code: "BRIDGE_UPDATE_REQUIRED" });
  assert.equal((await call("document", { documentId })).companion, false);
  assert.equal((await call("document", { documentId })).aiCompanion, false);
});

test("jump opens the correct document tab without navigating over an editor or sending the excerpt to unrelated tabs", async t => {
  const { opens, updates } = chromeFixture(t);
  chrome.tabs.query = async () => [{ id: 55, active: true }, { id: 1 }, { id: 2, discarded: true }];
  assert.deepEqual(await jumpToReference(location, opts()), { found: true });
  assert.deepEqual(updates, [1]);
  let retries = 0;
  chrome.tabs.query = async () => [];
  chrome.tabs.sendMessage = async (id, msg) => {
    assert.equal(id, 45);
    if (msg.type === "kosaji.referenceTab") return retries++ ? { documentId, tabId: "t.1" } : {};
    assert.equal(msg.needle, location.needle);
    return { found: false };
  };
  assert.deepEqual(await jumpToReference({ ...location, tabId: "t.1" }, opts()), { found: false });
  assert.equal(opens[0].url, page.url + "?tab=t.1");
  assert.equal(opens[0].windowId, 8);
  await assert.rejects(jumpToReference({ ...location, needle: "foo\nbar" }, opts()), { code: "INVALID_REQUEST" });
});

test("real worker routes trusted panel and MCP reads, limits output and handles a refused native write", async t => {
  chromeFixture(t);
  let listen, receive;
  const replies = [], native = [], requests = [];
  const event = { addListener() {} };
  Object.assign(chrome.runtime, {
    onInstalled: event, onStartup: event, onMessage: { addListener(fn) { listen = fn; } },
    connectNative: () => ({ onDisconnect: event, onMessage: { addListener(fn) { receive = fn; } },
      postMessage(msg) {
        if (msg.type === "kosaji.panelRequest") {
          native.push(msg.request);
          void receive({ type: "kosaji.panelResult", response: { id: msg.request.id, ok: true, result: { items: [] } } });
        } else replies.push(msg);
      } }),
  });
  chrome.identity = { getAuthToken: async () => ({ token: "fixture" }) };
  const old = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    if (url.startsWith("https://www.googleapis.com/drive/")) {
      return Response.json({ files: [{ id: documentId, name: "Main", capabilities: { canEdit: true } }] });
    }
    return Response.json(doc);
  };
  t.after(() => { globalThis.fetch = old; });
  await import("../packages/extension/src/background.js");
  await receive(ready);
  const ui = (action, params, from = sender) => new Promise(done => listen({ type: "kosaji.referencePanel", action, params }, from, done));
  const request = async (method, params) => {
    await receive({ method: "extension." + method, params, id: "call", ...opts() });
    return replies.at(-1);
  };
  assert.equal((await ui("document", { documentId }, page)).code, "PANEL_REQUIRED");
  const queries = [];
  chrome.tabs.query = async params => { queries.push(params); return [tab]; };
  assert.equal((await ui("current", { windowId: 4 })).code, "DOCUMENT_MISMATCH");
  assert.deepEqual((await ui("current", { windowId: 8 })).result, { documentId, companion: true });
  assert.deepEqual(queries, [{ active: true, windowId: 4 }, { active: true, windowId: 8 }]);
  assert.equal((await ui("document", { documentId })).result.index.title, doc.title);
  assert.ok(decodeURIComponent(requests[0].url).includes("fields=title,"));
  assert.match(decodeURIComponent(requests[0].url), /namedRanges/);
  assert.deepEqual((await ui("documents", {})).result.documents, [{ documentId, title: "Main", canEdit: true }]);
  assert.equal(queries.length, 2, "listing a sidebar page should not probe every Chrome tab");
  const response = await request("findReferences", { documentIds: [documentId], query: "Fig. 2" });
  assert.equal(response.result.total, 2);
  assert.doesNotMatch(decodeURIComponent(requests.at(-1).url), /namedRanges/);
  assert.doesNotMatch(JSON.stringify(response), /manuscript|abstract|title|fieldCode/i);
  assert.equal((await request("applyReference", { ticket: "unknown" })).error.code, "STALE_PREVIEW");
  assert.ok(requests.every(r => r.init.method !== "POST"));
  assert.deepEqual((await ui("library", { query: "example" })).result.items, []);
  assert.equal(native[0].method, "library");
  const notify = await new Promise(done => listen({ type: "kosaji.citationClicked", documentId, fieldId: "AAAAAA" }, page, done));
  assert.ok(notify.ok);
  assert.equal((await ui("selection", { windowId: 8 })).result.fieldId, "AAAAAA");
});
