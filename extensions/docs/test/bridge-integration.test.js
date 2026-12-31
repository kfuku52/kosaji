import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { connect } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBridge } from "../packages/bridge/src/daemon.js";
import { bridgeRequest } from "../packages/bridge/src/client.js";
import { LineChannel } from "../packages/bridge/src/line-channel.js";
import { ANCHOR_TEXT_CAPABILITY, BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY, DOCUMENT_ITEM_REUSE_CAPABILITY, DOCUMENT_DISCOVERY_CAPABILITY, DOCUMENT_METADATA_CAPABILITY, BRIDGE_CAPABILITIES, BRIDGE_PROTOCOL_VERSION, PRODUCT_VERSION } from "../packages/core/src/version.js";
import { stableHash, canonicalJson } from "../packages/bridge/src/audit.js";
import { IDEMPOTENCY_MAX_COMPLETED_ENTRIES, pendingIdempotency } from "../packages/bridge/src/idempotency.js";
import { runZoteroCitingCommand } from "../packages/core/src/zotero-citing-client.js";
import { fetchExactItem } from "../packages/core/src/zotero-local-api.js";

const capability = "synthetic-bridge-capability";
const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/";
const selections = [{ libraryUri: "http://zotero.org/users/123456", itemKey: "HVG8QRU8" }];
const documentId = "1Abcdefghijklmnop";
const document = { source: "activeGoogleDocsTab", idHash: stableHash(documentId) };
const reusedItems = [{ requested: selections[0], used: selections[0], reason: "noDoi" }];
const inserted = {
  document, anchor: { source: "currentCursor", shortLived: true }, renderedCitation: "1", activeFieldId: "Ab3xY9",
  compatibility: { officialConnectorChecksPassed: false, state: "pending" }, warnings: [], bibliographyUpdated: false, writeControl: null, reusedItems,
};
const preview = { itemCount: 1, activeField: true, fallback: "none", replacement: false, existingItemKeys: [], reusedItems };
const turn = () => new Promise((resolve) => setImmediate(resolve));

test("document discovery forwards opaque pagination over the authenticated socket without audit or mutation state", async (t) => {
  const audits = [];
  const b = await bridge(t, { appendAudit: value => audits.push(value) });
  const page = { documents: [{ documentId, title: "Fixture", canEdit: true, open: true, active: false }],
    incompleteSearch: false, nextPageToken: "opaque+/=&token" };
  b.receive((m, c) => c.send({ id: m.id, ok: true, result: page }));
  assert.deepEqual(await b.request("listDocuments", { pageToken: "previous+/=&token" }), page);
  assert.equal(b.messages[0].method, "extension.listDocuments");
  assert.deepEqual(b.messages[0].params, { pageToken: "previous+/=&token" });
  assert.deepEqual(audits, []);
  assert.equal(Object.keys(b.store).length, 0);
  for (const params of [{ pageToken: "" }, { pageToken: 7 }, { pageToken: "\ud800" }, { pageToken: "x".repeat(4097) }, { documentId }]) {
    await assert.rejects(b.request("listDocuments", params));
  }
  assert.equal(b.messages.length, 1);
  await assert.rejects(b.request("listDocuments", { pageToken: page.nextPageToken }), { code: "INVALID_EXTENSION_RESULT" });
  b.receive((m, c) => c.send({ id: m.id, ok: true, result: { ...page, documents: [{ ...page.documents[0], manuscript: "private" }] } }));
  await assert.rejects(b.request("listDocuments"), { code: "UNEXPECTED_PROPERTY" });
});

test("document discovery reports an extension update for older capabilities or a stale worker", async (t) => {
  const old = await bridge(t, {}, BRIDGE_CAPABILITIES.filter(c => c !== DOCUMENT_DISCOVERY_CAPABILITY));
  await assert.rejects(old.request("listDocuments"), { code: "EXTENSION_UPDATE_REQUIRED" });
  assert.equal(old.messages.length, 0);
  const stale = await bridge(t);
  stale.receive((m, c) => c.send({ id: m.id, ok: false, error: { code: "UNKNOWN_METHOD", message: "Old worker." } }));
  await assert.rejects(stale.request("listDocuments"), { code: "EXTENSION_UPDATE_REQUIRED" });
});

test("the bridge distinguishes missing parameters from an explicit null document request", async t => {
  const b = await bridge(t);
  for (const method of ["listCitations", "listDocuments", "inspectDocument", "auditDuplicateItems"]) {
    await assert.rejects(b.request(method, null), { code: "INVALID_REQUEST" });
  }
  assert.deepEqual(b.messages, []);
  assert.deepEqual((await b.request("listCitations")).citations, []);
});

test("document inspection is read-only, forwards exact or foreground targets, and shares its deadline with the capability probe", async (t) => {
  const audits = [], writes = [];
  const b = await bridge(t, { appendAudit: value => audits.push(value), writeIdempotency: value => writes.push(value) });
  const inspection = { documentData: { syntax: "xml", chunkCount: 2, rangeCount: 2,
    duplicateChunkCount: 0, conflictingChunkCount: 0 },
  fields: { citationCount: 2, bibliographyCount: 0, unmanagedCitationCount: 1, valid: true } };
  b.receive((m, c) => c.send({ id: m.id, ok: true, result: m.method === "extension.capabilities"
    ? { productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION, capabilities: BRIDGE_CAPABILITIES }
    : inspection }));
  assert.deepEqual(await b.request("inspectDocument", { documentId }), inspection);
  const [probe, first] = b.messages;
  assert.equal(probe.method, "extension.capabilities");
  assert.equal(first.method, "extension.inspectDocument");
  assert.deepEqual(first.params, { documentId });
  assert.equal(first.deadlineAt, probe.deadlineAt);
  assert.deepEqual(await b.request("inspectDocument"), inspection);
  assert.equal(b.messages.filter(m => m.method === "extension.capabilities").length, 1);
  assert.deepEqual(b.messages.at(-1).params, {});
  assert.deepEqual(audits, []);
  assert.deepEqual(writes, []);
  assert.equal(Object.keys(b.store).length, 0);
  for (const params of [{ documentId: "../bad" }, { documentId: 7 }, { documentId: "" },
    { manuscript: "private" }, { idempotencyKey: "inspect-without-write" }, { fieldId: "Ab3xY9" }]) {
    await assert.rejects(b.request("inspectDocument", params));
  }
  assert.equal(b.messages.length, 3);
  b.receive((m, c) => c.send({ id: m.id, ok: true, result: { ...inspection, documentId } }));
  await assert.rejects(b.request("inspectDocument"), { code: "UNEXPECTED_PROPERTY" });
});

test("document inspection refuses missing capabilities and stale workers before reading a document", async (t) => {
  const old = await bridge(t, {}, BRIDGE_CAPABILITIES.filter(c => c !== DOCUMENT_METADATA_CAPABILITY));
  await assert.rejects(old.request("inspectDocument"), { code: "EXTENSION_UPDATE_REQUIRED" });
  assert.equal(old.messages.length, 0);
  for (const worker of ["unknownProbe", "missingCapability", "unknownInspection"]) {
    const stale = await bridge(t, { extensionPeer: true });
    stale.receive((m, c) => {
      const unknown = worker === "unknownProbe" || (worker === "unknownInspection" && m.method === "extension.inspectDocument");
      c.send(unknown ? { id: m.id, ok: false, error: { code: "UNKNOWN_METHOD", message: "Old worker." } }
        : { id: m.id, ok: true, result: { productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION,
          capabilities: BRIDGE_CAPABILITIES.filter(cap => worker !== "missingCapability" || cap !== DOCUMENT_METADATA_CAPABILITY) } });
    });
    await assert.rejects(stale.request("inspectDocument"), { code: "EXTENSION_UPDATE_REQUIRED" });
    assert.equal(stale.messages.filter(m => m.method === "extension.inspectDocument").length, worker === "unknownInspection" ? 1 : 0);
    assert.equal(Object.keys(stale.store).length, 0);
  }
});

test("simultaneous refresh requests for different documents serialize independent Zotero sessions", async (t) => {
  const secondId = "2OtherDocumentId";
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const cited = [];
  let sessionDocument;
  const b = await bridge(t, { runZoteroCitingCommand: async (_command, id) => {
    assert.equal(sessionDocument, id);
    cited.push(id);
    if (id === documentId) { started.resolve(); await release.promise; }
    return { completed: true };
  } });
  b.receive((m, c) => {
    let result;
    if (m.method === "extension.beginIntegration") {
      assert.equal(sessionDocument, undefined);
      sessionDocument = m.params.documentId;
      result = { documentId: sessionDocument };
    } else if (m.method === "extension.listCitations") {
      assert.equal(m.params.documentId, sessionDocument);
      result = { document: { ...document, idHash: stableHash(sessionDocument) }, citations: [], bibliographies: [] };
    } else if (m.method === "extension.endIntegration") {
      sessionDocument = undefined;
      result = { ended: true };
    }
    c.send({ id: m.id, ok: true, result });
  });
  const first = b.request("refreshCitations", { documentId, idempotencyKey: "multidoc-first-refresh" });
  await started.promise;
  const second = b.request("refreshCitations", { documentId: secondId, idempotencyKey: "multidoc-second-refresh" });
  release.resolve();
  const results = await Promise.all([first, second]);
  assert.deepEqual(cited, [documentId, secondId]);
  assert.deepEqual(results.map(r => r.document.idHash), [stableHash(documentId), stableHash(secondId)]);
  assert.equal(Object.keys(b.store).length, 2);
  assert.equal(sessionDocument, undefined);
});

test("initial Zotero busy refusal permits a same-key retry, unlike an uncertain dispatch", async (t) => {
  let busy = true;
  const b = await bridge(t, { runZoteroCitingCommand: (command, id, adapter, options) => runZoteroCitingCommand(command, id, adapter,
    { ...options, fetch: async () => new Response(JSON.stringify({ command: "Document.complete", arguments: [documentId] }), { status: busy ? 503 : 200 }) }) });
  const params = { documentId, idempotencyKey: "zotero-busy-refusal-01" };
  await assert.rejects(b.request("refreshCitations", params), { code: "ZOTERO_BUSY" });
  assert.equal((await b.request("requestStatus", { idempotencyKey: params.idempotencyKey })).state, "notStarted");
  busy = false;
  assert.equal((await b.request("refreshCitations", params)).officialZoteroCompleted, true);
});

test("native Zotero transport ambiguity preserves a durable indeterminate intent without unsafe cleanup or retry", async (t) => {
  for (const stage of ["dispatch", "response"]) {
    let requests = 0;
    const b = await bridge(t, { runZoteroCitingCommand: (command, id, adapter, options) => runZoteroCitingCommand(command, id, adapter, {
      ...options, fetch: async url => {
        requests += 1;
        if (stage === "response" && url.endsWith("/execCommand")) {
          return responseForRecovery({ command: "Document.getFields", arguments: [id, "Http"] });
        }
        throw new Error("Synthetic lost native response");
      },
    }) });
    const params = { documentId, idempotencyKey: `zotero-recovery-${stage}-01` };
    await assert.rejects(b.request("refreshCitations", params), { code: "ZOTERO_UNAVAILABLE" });
    assert.equal((await b.request("requestStatus", { idempotencyKey: params.idempotencyKey })).state, "indeterminate");
    await assert.rejects(b.request("refreshCitations", params), { code: "IDEMPOTENCY_INDETERMINATE" });
    assert.equal(requests, stage === "dispatch" ? 1 : 2);
  }
});

function responseForRecovery(command) {
  return new Response(JSON.stringify(command), { status: 200, headers: { "content-type": "application/json" } });
}

test("the bridge never answers commands without its exact document prefix, even during cleanup", async t => {
  for (const [stage, next] of [
    ["first", { command: "Field.delete", arguments: ["OtherDocumentId", "Ab3xY9"] }],
    ["unprefixed", { command: "Document.displayAlert", arguments: ["Synthetic", 2, 1] }],
    ["truncated", { command: "Document.displayAlert", arguments: [documentId, 2, 1] }],
    ["after", { command: "Document.setDocumentData", arguments: [null, "{}"] }],
    ["complete", { command: "Document.complete", arguments: [] }],
    ["cleanup", { command: "Field.setCode", arguments: ["Ab3xY9", "synthetic"] }],
  ]) {
    const commands = [];
    if (stage === "after") commands.push({ command: "Document.getFields", arguments: [documentId, "Http"] });
    if (stage === "cleanup") commands.push({ command: "Document.unknown", arguments: [documentId] });
    commands.push(next, { command: "Document.complete", arguments: [documentId] });
    let posts = 0;
    const b = await bridge(t, { runZoteroCitingCommand: (command, id, adapter, options) => runZoteroCitingCommand(command, id, adapter,
      { ...options, fetch: async () => { posts++; return responseForRecovery(commands.shift()); } }) });
    const params = { documentId, idempotencyKey: `zotero-wrong-prefix-${stage}` };
    const code = stage === "cleanup" ? "UNSUPPORTED_ZOTERO_COMMAND"
      : stage === "truncated" ? "INVALID_ZOTERO_PROTOCOL" : "DOCUMENT_MISMATCH";
    await assert.rejects(b.request("refreshCitations", params), { code });
    assert.equal(posts, ["after", "cleanup"].includes(stage) ? 2 : 1);
    assert.deepEqual(b.messages.filter(m => m.method === "extension.integrationCommand").map(m => m.params.command),
      stage === "after" ? ["Document.getFields"] : []);
    assert.equal((await b.request("requestStatus", { idempotencyKey: params.idempotencyKey })).state, "indeterminate");
    assert.equal(b.messages.at(-1).method, "extension.endIntegration");
  }
});

test("cancelled Zotero workflows persist truthful outcomes and never replay the mutation", async (t) => {
  const b = await bridge(t, { runZoteroCitingCommand: async () => ({ completed: false, outcome: "cancelled" }) });
  const params = { documentId, idempotencyKey: "zotero-cancelled-0001" };
  const first = await b.request("refreshCitations", params);
  assert.equal(first.officialZoteroCompleted, false);
  assert.equal(first.outcome, "cancelled");
  assert.equal((await b.request("refreshCitations", params)).idempotentReplay, true);
  assert.equal((await b.request("requestStatus", { idempotencyKey: params.idempotencyKey })).result.outcome, "cancelled");
  assert.equal(b.messages.filter(m => m.method === "extension.beginIntegration").length, 1);
});

test("exact-text bibliography forwards its marker once and hashes it for replay and conflict checks", async (t) => {
  let started = 0;
  const b = await bridge(t, { runZoteroCitingCommand: async (command, id, adapter) => {
    started += 1;
    assert.equal(command, "addEditBibliography");
    assert.equal(id, documentId);
    await adapter("Document.insertField", [id, "Http", 0]);
    return { completed: true };
  } });
  const params = { documentId, anchorText: "[Fixture bibliography]", idempotencyKey: "bibliography-marker-01" };
  const first = await b.request("insertBibliography", params);
  assert.equal(first.officialZoteroCompleted, true);
  assert.equal(b.messages.find(message => message.method === "extension.beginIntegration").params.anchorText, params.anchorText);
  const dispatched = b.messages.length;
  assert.equal((await b.request("insertBibliography", params)).idempotentReplay, true);
  assert.equal(b.messages.length, dispatched);
  await assert.rejects(b.request("insertBibliography", { ...params, anchorText: "[Other marker]" }), { code: "IDEMPOTENCY_CONFLICT" });
  await assert.rejects(b.request("insertBibliography", { documentId, idempotencyKey: params.idempotencyKey }), { code: "IDEMPOTENCY_CONFLICT" });
  assert.equal(started, 1);
  for (const invalid of [
    { anchorText: params.anchorText }, { ...params, fieldId: "Ab3xY9" }, { ...params, anchorText: "line\nbreak" },
  ]) await assert.rejects(b.request("insertBibliography", invalid));
  assert.equal(b.messages.length, dispatched);
});

test("exact-text bibliography rejects old or stale extension capabilities before creating an intent", async (t) => {
  const params = { documentId, anchorText: "[Fixture bibliography]", idempotencyKey: "bibliography-old-peer" };
  const old = await bridge(t, {}, BRIDGE_CAPABILITIES.filter(c => c !== BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY));
  await assert.rejects(old.request("insertBibliography", params), { code: "EXTENSION_UPDATE_REQUIRED" });
  assert.equal(old.messages.length, 0);
  assert.equal(Object.keys(old.store).length, 0);
  const stale = await bridge(t, { extensionPeer: true });
  stale.receive((message, channel) => channel.send({ id: message.id, ok: true,
    result: { productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION,
      capabilities: BRIDGE_CAPABILITIES.filter(c => c !== BIBLIOGRAPHY_ANCHOR_TEXT_CAPABILITY) } }));
  await assert.rejects(stale.request("insertBibliography", params), { code: "EXTENSION_UPDATE_REQUIRED" });
  assert.deepEqual(stale.messages.map(message => message.method), ["extension.capabilities"]);
  assert.equal(Object.keys(stale.store).length, 0);
});

test("bibliography preflight refusal starts no Zotero write while an uncertain field write stays indeterminate", async (t) => {
  let started = 0;
  const b = await bridge(t, { runZoteroCitingCommand: async (_command, id, adapter) => {
    started += 1;
    await adapter("Document.insertField", [id, "Http", 0]);
    return { completed: true };
  } });
  const params = { documentId, anchorText: "[Fixture bibliography]", idempotencyKey: "bibliography-refusal-1" };
  b.receive((message, channel) => channel.send({ id: message.id, ok: false,
    error: { code: "BIBLIOGRAPHY_EXISTS", message: "Existing bibliography." } }));
  await assert.rejects(b.request("insertBibliography", params), { code: "BIBLIOGRAPHY_EXISTS" });
  assert.equal(started, 0);
  assert.equal((await b.request("requestStatus", { idempotencyKey: params.idempotencyKey })).state, "notStarted");
  b.receive((message, channel) => channel.send(message.method === "extension.integrationCommand"
    ? { id: message.id, ok: false, error: { code: "DOCS_API_UNAVAILABLE", message: "Unknown field write outcome." } }
    : { id: message.id, ok: true, result: message.method === "extension.beginIntegration" ? { documentId } : { ended: true } }));
  await assert.rejects(b.request("insertBibliography", params), { code: "DOCS_API_UNAVAILABLE" });
  assert.equal((await b.request("requestStatus", { idempotencyKey: params.idempotencyKey })).state, "indeterminate");
  await assert.rejects(b.request("insertBibliography", params), { code: "IDEMPOTENCY_INDETERMINATE" });
  assert.equal(started, 1);
});

async function bridge(t, overrides = {}, extensionCapabilities = BRIDGE_CAPABILITIES) {
  const directory = mkdtempSync(join(tmpdir(), "fdd-"));
  const socketPath = join(directory, "bridge.sock");
  const store = {};
  const messages = [];
  let receiver = (message, channel) => {
    const result = message.method === "extension.preview" ? preview
      : message.method === "extension.insertCitation" ? inserted
      : message.method === "extension.beginIntegration" ? { documentId }
      : message.method === "extension.listCitations" ? { document, citations: [], bibliographies: [] }
      : { ended: true };
    if (message.id) channel.send({ id: message.id, ok: true, result });
  };
  const server = startBridge({
    paths: { socket: socketPath }, capability, config: { allowedOrigins: [origin] }, idempotency: store,
    writeIdempotency() {}, appendAudit() {}, zoteroStatus: async () => "ready",
    fetchExactItem: async () => ({ itemKey: selections[0].itemKey }),
    ...overrides,
  });
  await once(server.server, "listening");
  async function attachExtension(log) {
    const peer = new LineChannel(connect(socketPath));
    await once(peer.socket, "connect");
    const ready = once(peer, "message");
    peer.send({ type: "hello", role: "extension", token: capability, origin,
      productVersion: PRODUCT_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION, capabilities: extensionCapabilities });
    assert.equal((await ready)[0].type, "ready");
    peer.on("message", (message) => {
      log.push(message);
      if (message.method === "extension.capabilities" && !overrides.extensionPeer) {
        peer.send({ id: message.id, ok: true, result: { productVersion: PRODUCT_VERSION,
          protocolVersion: BRIDGE_PROTOCOL_VERSION, capabilities: extensionCapabilities } });
      } else receiver(message, peer);
    });
    return peer;
  }
  const extension = await attachExtension(messages);
  t.after(async () => {
    const closed = once(server.server, "close");
    server.shutdown();
    await closed;
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    extension, messages, store, attachExtension,
    receive(fn) { receiver = fn; },
    request(method, params = {}, options = {}) { return bridgeRequest(method, params, { socketPath, capability, timeoutMs: 2_000, ...options }); },
  };
}

test("reuse defaults normalize into idempotency hashes, with conflicts across opt-out and legacy keys", async (t) => {
  const b = await bridge(t);
  const params = { selections, idempotencyKey: "reuse-default-hash-01" };
  await b.request("insertCitation", params);
  assert.equal((await b.request("insertCitation", { ...params, reuseDocumentItems: true })).idempotentReplay, true);
  await assert.rejects(b.request("insertCitation", { ...params, reuseDocumentItems: false }), { code: "IDEMPOTENCY_CONFLICT" });
  const legacyKey = "reuse-legacy-hash-001";
  b.store[stableHash(legacyKey)] = { state: "completed", at: new Date().toISOString(),
    requestHash: stableHash(canonicalJson({ selections, citationNumber: 1 })), result: { activeFieldId: "Legacy" } };
  for (const reuse of [undefined, true, false]) await assert.rejects(b.request("insertCitation", { selections, idempotencyKey: legacyKey,
    ...(reuse === undefined ? {} : { reuseDocumentItems: reuse }) }), { code: "IDEMPOTENCY_CONFLICT" });
  assert.equal(b.messages.filter(m => m.method === "extension.insertCitation").length, 1);
});

test("document selections and duplicate audit never fetch Local API items or start a write", async (t) => {
  let fetches = 0;
  const b = await bridge(t, { fetchExactItem: async () => { fetches++; throw new Error("Must not fetch."); } });
  const selected = { ...selections[0], source: "document" };
  b.receive((m, c) => c.send({ id: m.id, ok: true, result: { ...preview,
    reusedItems: [{ ...reusedItems[0], reason: "documentSelection" }] } }));
  await b.request("previewCitation", { selections: [selected], documentId });
  const prepared = b.messages.find(m => m.method === "extension.preview").params.items[0];
  assert.equal(prepared.source, "document");
  assert.equal(Object.hasOwn(prepared, "itemData"), false);
  b.receive((m, c) => c.send({ id: m.id, ok: true, result: { document, duplicateGroups: [] } }));
  assert.deepEqual((await b.request("auditDuplicateItems", { documentId })).duplicateGroups, []);
  assert.equal(fetches, 0);
  assert.equal(Object.keys(b.store).length, 0);
});

test("the bridge reconciles each reuse decision with its selection, source, DOI and opt-out", async t => {
  const first = selections[0];
  const other = { ...first, libraryUri: "http://zotero.org/groups/42" };
  const third = { ...other, itemKey: "BBBB2222" };
  const b = await bridge(t, { fetchExactItem: async selection => ({
    itemKey: selection.itemKey, itemData: selection.library.type === "groups" ? { DOI: "doi:10.1234/fixture" } : {},
  }) });
  const exact = (identity, reason) => ({ requested: identity, used: identity, reason });
  const match = { requested: other, used: third, reason: "doiMatch" };
  const noDoi = exact(first, "noDoi");
  const cases = [
    [{ selections }, [exact(other, "noDoi")]],
    [{ selections }, [exact({ ...first, itemKey: third.itemKey }, "noDoi")]],
    [{ selections: [first, other] }, [match, noDoi]],
    [{ selections }, [{ ...match, requested: first }]],
    [{ selections: [other] }, [exact(other, "noDoi")]],
    [{ selections: [other], reuseDocumentItems: false }, [match]],
    [{ selections }, [exact(first, "reuseDisabled")]],
    [{ selections }, [exact(first, "documentSelection")]],
    [{ selections: [{ ...first, source: "document" }] }, [noDoi]],
  ];
  for (const [index, [args, decisions]] of cases.entries()) {
    b.receive((m, c) => c.send({ id: m.id, ok: true, result: {
      ...(m.method === "extension.preview" ? { ...preview, itemCount: decisions.length } : inserted),
      reusedItems: decisions,
    } }));
    await assert.rejects(b.request("previewCitation", args), { code: "INVALID_EXTENSION_RESULT" });
    const key = { idempotencyKey: "invalid-reuse-result-" + index };
    await assert.rejects(b.request("insertCitation", { ...args, ...key }), { code: "INVALID_EXTENSION_RESULT" });
    assert.deepEqual(await b.request("requestStatus", key), { state: "indeterminate" });
  }
  const accepted = [
    [{ selections: [first, other] }, [noDoi, match]],
    [{ selections: [other] }, [exact(other, "noDocumentMatch")]],
    [{ selections: [{ ...first, source: "document" }, other], reuseDocumentItems: false },
      [exact(first, "documentSelection"), exact(other, "reuseDisabled")]],
  ];
  for (const [index, [args, decisions]] of accepted.entries()) {
    b.receive((m, c) => c.send({ id: m.id, ok: true, result: { ...inserted, reusedItems: decisions } }));
    const key = { idempotencyKey: "verified-reuse-result-" + index };
    assert.deepEqual((await b.request("insertCitation", { ...args, ...key })).reusedItems, decisions);
    const replay = await b.request("insertCitation", { ...args, ...key });
    assert.equal(replay.idempotentReplay, true);
    assert.deepEqual(replay.reusedItems, decisions);
    assert.deepEqual((await b.request("requestStatus", key)).result.reusedItems, decisions);
  }
  assert.doesNotMatch(JSON.stringify(b.store), /10\.1234|fixture|http:/);
});

test("Cite keeps the submitted style spelling in existing receipts and normalizes it only for Docs", async t => {
  const fixture = await bridge(t);
  const idempotencyKey = "synthetic-style-receipt";
  const args = { selections, styleId: "https://www.zotero.org/styles/nature", documentId, superscript: false, documentTabId: "t.0" };
  await fixture.request("insertCitation", { ...args, idempotencyKey });
  const receipt = fixture.store[stableHash(idempotencyKey)];
  assert.equal(receipt.requestHash, stableHash(canonicalJson({ ...args, reuseDocumentItems: true, citationNumber: 1 })));
  assert.equal(fixture.messages.find(message => message.method === "extension.insertCitation").params.styleId,
    "http://www.zotero.org/styles/nature");
  assert.equal((await fixture.request("insertCitation", { ...args, idempotencyKey })).idempotentReplay, true);
});

test("older extensions reject default reuse, explicit opt-out, document selections and audit", async (t) => {
  const b = await bridge(t, {}, BRIDGE_CAPABILITIES.filter(c => c !== DOCUMENT_ITEM_REUSE_CAPABILITY));
  for (const [method, params] of [["previewCitation", { selections }], ["previewCitation", { selections, reuseDocumentItems: false }],
    ["insertCitation", { selections, idempotencyKey: "reuse-old-extension-01" }], ["auditDuplicateItems", {}]]) {
    await assert.rejects(b.request(method, params), { code: "EXTENSION_UPDATE_REQUIRED" });
  }
  assert.equal(b.messages.length, 0);
  assert.equal(Object.keys(b.store).length, 0);
});

test("a new native proxy cannot claim reuse support for an old running extension", async (t) => {
  let fetches = 0;
  const b = await bridge(t, { extensionPeer: "old", fetchExactItem: async () => { fetches++; return {}; } });
  b.receive((m, c) => c.send({ id: m.id, ok: false, error: { code: "UNKNOWN_METHOD", message: "Old extension." } }));
  await assert.rejects(b.request("insertCitation", { selections, idempotencyKey: "reuse-stale-worker-01" }), { code: "EXTENSION_UPDATE_REQUIRED" });
  assert.equal(fetches, 0);
  assert.equal(b.messages.filter(m => m.method === "extension.insertCitation").length, 0);
  assert.equal(Object.keys(b.store).length, 0);
});

test("failed preflight pruning preserves the last saved state and blocks dispatch until storage recovers", async (t) => {
  let fail = true;
  const b = await bridge(t, { writeIdempotency() { if (fail) throw new Error("unavailable"); } });
  const oldKey = stableHash("old-receipt");
  b.store[oldKey] = { requestHash: stableHash("old-request"), at: "2001-01-01T00:00:00.000Z", result: {} };
  const params = { selections, idempotencyKey: "receipt-prune-before-insert" };
  await assert.rejects(b.request("insertCitation", params), { code: "IDEMPOTENCY_WRITE_FAILED" });
  assert.deepEqual(Object.keys(b.store), [oldKey]);
  assert.equal(b.messages.length, 0);
  fail = false;
  assert.equal((await b.request("insertCitation", params)).idempotentReplay, false);
  assert.equal(b.store[oldKey], undefined);
});

test("each completion enforces the receipt limit in the same write without evicting pending keys", async (t) => {
  const key = { idempotencyKey: "completion-at-capacity" };
  const newKey = stableHash(key.idempotencyKey);
  const pendingKey = stableHash("unresolved request");
  const oldestKey = "0".repeat(64);
  const now = Date.now();
  for (const fail of [false, true]) {
    let saved;
    const b = await bridge(t, { writeIdempotency(value) {
      if (fail && value[newKey]?.state === "completed") throw new Error("cannot save");
      saved = value;
    } });
    b.store[pendingKey] = pendingIdempotency(stableHash("unconfirmed"));
    for (let i = 0; i < IDEMPOTENCY_MAX_COMPLETED_ENTRIES; i++) {
      b.store[i.toString(16).padStart(64, "0")] = {
        requestHash: stableHash("prior"), result: {}, at: new Date(now - 10000 + i).toISOString(),
      };
    }
    const operation = b.request("insertCitation", { selections, ...key });
    if (fail) await assert.rejects(operation, { code: "IDEMPOTENCY_INDETERMINATE" });
    else await operation;
    assert.equal(Object.values(saved).filter(entry => entry.state !== "pending").length, IDEMPOTENCY_MAX_COMPLETED_ENTRIES);
    assert.equal(Object.hasOwn(saved, oldestKey), fail);
    assert.equal(saved[pendingKey].state, "pending");
    assert.equal(saved[newKey].state, fail ? "pending" : "completed");
    assert.deepEqual(b.store, saved);
  }
});

test("a failed initial receipt prevents dispatch and allows retry with the same key", async (t) => {
  for (const method of ["insertCitation", "refreshCitations"]) {
    let fail = true, commands = 0;
    const b = await bridge(t, {
      writeIdempotency() { if (fail) throw new Error("private storage path"); },
      runZoteroCitingCommand: async () => { commands++; return { completed: true }; },
    });
    const key = { idempotencyKey: "initial-receipt-failure" };
    const params = method === "insertCitation" ? { ...key, selections } : { ...key, documentId };
    await assert.rejects(b.request(method, params), error =>
      error.code === "IDEMPOTENCY_WRITE_FAILED" && !error.message.includes("private"));
    assert.deepEqual(await b.request("requestStatus", key), { state: "notStarted" });
    assert.equal(b.messages.some(message => message.method === "extension.insertCitation"), false);
    if (method === "refreshCitations") assert.equal(b.messages.at(-1).method, "extension.endIntegration");
    assert.equal(commands, 0);
    fail = false;
    assert.equal((await b.request(method, params)).idempotentReplay, false);
    assert.equal((await b.request("requestStatus", key)).state, "completed");
  }
});

test("expiry during receipt storage clears only an undispatched intent and respects failed cleanup", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const method of ["insertCitation", "refreshCitations", "insertBibliography"]) {
    for (const failCleanup of [false, true]) {
      let delay = true, commands = 0;
      const key = { idempotencyKey: "expiry-during-receipt-write" };
      const hash = stableHash(key.idempotencyKey);
      const b = await bridge(t, {
        writeIdempotency(snapshot) {
          if (delay && snapshot[hash]?.state === "pending") {
            delay = false;
            t.mock.timers.tick(2001);
          }
          if (failCleanup && !snapshot[hash]) throw new Error("disk unavailable");
        },
        runZoteroCitingCommand: async () => { commands++; return { completed: true }; },
      });
      const params = method === "insertCitation" ? { ...key, selections } : { ...key, documentId };
      await assert.rejects(b.request(method, params), { code: "OPERATION_OUTCOME_UNKNOWN" });
      assert.equal(commands, 0);
      assert.equal(b.messages.some(m => m.method === "extension.insertCitation"), false);
      if (method !== "insertCitation") assert.equal(b.messages.at(-1).method, "extension.endIntegration");
      assert.equal((await b.request("requestStatus", key)).state, failCleanup ? "indeterminate" : "notStarted");
      if (failCleanup) await assert.rejects(b.request(method, params), { code: "IDEMPOTENCY_INDETERMINATE" });
      else assert.equal((await b.request(method, params)).idempotentReplay, false);
    }
  }
});

test("an unwritten completion stays indeterminate and cannot be replayed as a success", async (t) => {
  for (const method of ["insertCitation", "refreshCitations"]) {
    const snapshots = [];
    let commands = 0;
    const b = await bridge(t, {
      writeIdempotency(value) {
        if (snapshots.length) throw new Error("completion unavailable");
        snapshots.push(structuredClone(value));
      },
      runZoteroCitingCommand: async () => { commands++; return { completed: true }; },
    });
    const key = { idempotencyKey: "completion-receipt-failure" };
    const params = method === "insertCitation" ? { ...key, selections } : { ...key, documentId };
    await assert.rejects(b.request(method, params), { code: "IDEMPOTENCY_INDETERMINATE" });
    assert.deepEqual(b.store, snapshots[0]);
    assert.deepEqual(await b.request("requestStatus", key), { state: "indeterminate" });
    const count = b.messages.length;
    await assert.rejects(b.request(method, params), { code: "IDEMPOTENCY_INDETERMINATE" });
    assert.equal(b.messages.length, count);
    assert.equal(commands + b.messages.filter(m => m.method === "extension.insertCitation").length, 1);
  }
});

test("a failed pending-record removal after a confirmed Zotero refusal preserves the retry guard", async (t) => {
  const audit = [];
  const b = await bridge(t, {
    writeIdempotency(value) { if (!Object.keys(value).length) throw new Error("removal failed"); },
    appendAudit: entry => audit.push(entry),
    runZoteroCitingCommand: async () => {
      throw Object.assign(new Error("busy"), { code: "ZOTERO_BUSY", details: { zoteroTransactionStarted: false } });
    },
  });
  const key = { idempotencyKey: "busy-receipt-failure" };
  await assert.rejects(b.request("refreshCitations", { ...key, documentId }), { code: "IDEMPOTENCY_WRITE_FAILED" });
  assert.deepEqual(await b.request("requestStatus", key), { state: "indeterminate" });
  assert.equal(b.messages.at(-1).method, "extension.endIntegration");
  assert.equal(audit.at(-1).errorCode, "IDEMPOTENCY_WRITE_FAILED");
});

test("real socket transport commits a write once and returns its persisted outcome", async (t) => {
  const b = await bridge(t);
  const params = { selections, idempotencyKey: "transport-commit-0001" };
  const first = await b.request("insertCitation", params);
  assert.equal(first.activeFieldId, inserted.activeFieldId);
  const replay = await b.request("insertCitation", params);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(b.messages.filter((m) => m.method === "extension.insertCitation").length, 1);
  const outcome = await b.request("requestStatus", { idempotencyKey: params.idempotencyKey });
  assert.equal(outcome.state, "completed");
  assert.equal(outcome.result.activeFieldId, inserted.activeFieldId);
  assert.equal((await b.request("status")).extension, "connected");
  await assert.rejects(b.request("status", {}, { capability: "wrong-capability" }), { code: "UNAUTHENTICATED" });
});

test("status and replay never return unvalidated local receipt fields or redispatch a damaged completion", async t => {
  const b = await bridge(t, { runZoteroCitingCommand: async () => ({ completed: true }) });
  const insert = { idempotencyKey: "damaged-insertion-001" };
  const refresh = { idempotencyKey: "damaged-refresh-001" };
  await b.request("insertCitation", { ...insert, selections });
  await b.request("refreshCitations", refresh);
  const sent = b.messages.length;
  const insertion = b.store[stableHash(insert.idempotencyKey)];
  const integration = b.store[stableHash(refresh.idempotencyKey)];
  const saved = structuredClone(insertion.result);
  const counts = structuredClone(integration.result);
  const decision = saved.reuseDecisions[0];
  const invalid = error => error.code === "IDEMPOTENCY_STORE_CORRUPT" && !error.message.includes("private");
  for (const result of [
    { ...saved, note: "private" }, { ...saved, activeFieldId: ["ABCDEF"] },
    { ...saved, document: { ...document, title: "private" } },
    { ...saved, compatibility: { ...saved.compatibility, extra: "private" } },
    { ...saved, writeControl: { note: "private" } }, { ...saved, reuseDecisions: null },
    { ...saved, reuseDecisions: [{ ...decision, reason: "private" }] },
    { ...saved, reuseDecisions: [{ ...decision, requested: { ...decision.requested, libraryId: ["123456"] } }] },
    { ...saved, reuseDecisions: [{ ...decision, used: { ...decision.used, libraryType: "private" } }] },
  ]) {
    insertion.result = result;
    await assert.rejects(b.request("requestStatus", insert), invalid);
    await assert.rejects(b.request("insertCitation", { ...insert, selections }), invalid);
    assert.deepEqual(insertion.result, result);
    assert.deepEqual((await b.request("requestStatus", refresh)).result, counts);
  }
  insertion.result = counts;
  await assert.rejects(b.request("insertCitation", { ...insert, selections }), invalid);
  insertion.result = saved;
  for (const result of [
    { ...counts, note: "private" }, { ...counts, citationCount: -1 }, { ...counts, bibliographyCount: 65 },
    { ...counts, outcome: "cancelled" }, { ...counts, officialZoteroCompleted: false, outcome: "private" },
    { ...counts, document: { ...document, idHash: "private" } },
  ]) {
    integration.result = result;
    await assert.rejects(b.request("requestStatus", refresh), invalid);
    await assert.rejects(b.request("refreshCitations", refresh), invalid);
  }
  integration.result = saved;
  await assert.rejects(b.request("refreshCitations", refresh), invalid);
  integration.result = { ...counts, officialZoteroCompleted: false, outcome: "regenerationNotConfirmed" };
  assert.deepEqual((await b.request("requestStatus", refresh)).result, integration.result);
  insertion.result = { activeFieldId: "Legacy" };
  assert.deepEqual((await b.request("requestStatus", insert)).result, insertion.result);
  insertion.result = { ...saved };
  delete insertion.result.reuseDecisions;
  assert.deepEqual((await b.request("requestStatus", insert)).result, insertion.result);
  assert.equal(b.messages.length, sent);
});

test("replay checks saved identities against the original request without reopening Zotero or Docs", async t => {
  let reads = 0;
  const b = await bridge(t, {
    fetchExactItem: async selection => { reads++; return { itemKey: selection.itemKey }; },
    runZoteroCitingCommand: async () => ({ completed: true }),
  });
  const refresh = { idempotencyKey: "replay-document-check", documentId };
  const insert = { selections, documentId, replaceFieldId: inserted.activeFieldId, idempotencyKey: "replay-field-check" };
  await b.request("refreshCitations", refresh);
  b.receive((m, c) => c.send({ id: m.id, ok: true, result: { ...inserted,
    anchor: { source: "existingActiveField", shortLived: false } } }));
  await b.request("insertCitation", insert);
  const sent = b.messages.length;
  const wrong = { ...document, idHash: stableHash("other-document") };
  const integration = b.store[stableHash(refresh.idempotencyKey)];
  const insertion = b.store[stableHash(insert.idempotencyKey)];
  integration.result.document = wrong;
  await assert.rejects(b.request("refreshCitations", refresh), { code: "IDEMPOTENCY_STORE_CORRUPT" });
  const original = structuredClone(insertion.result);
  const decision = original.reuseDecisions[0];
  const other = { ...decision.requested, libraryType: "groups" };
  const changed = { requested: other, used: other, reason: "noDoi" };
  for (const patch of [
    { document: wrong }, { activeFieldId: "Other1" }, { reuseDecisions: [changed] },
    { reuseDecisions: [decision, changed] }, { reuseDecisions: [{ ...decision, reason: "reuseDisabled" }] },
    { reuseDecisions: [{ ...decision, reason: "documentSelection" }] },
  ]) {
    insertion.result = { ...original, ...patch };
    await assert.rejects(b.request("insertCitation", insert), { code: "IDEMPOTENCY_STORE_CORRUPT" });
  }
  insertion.result = original;
  assert.equal((await b.request("insertCitation", insert)).idempotentReplay, true);
  assert.equal(reads, 1);
  assert.equal(b.messages.length, sent);
});

test("returns only an aggregate count for citations without exact identities", async (t) => {
  const b = await bridge(t);
  b.receive((message, channel) => {
    if (message.method === "extension.listCitations") {
      channel.send({ id: message.id, ok: true, result: {
        document, citations: [], bibliographies: [], unmanagedCitationCount: 2,
      } });
    }
  });
  const result = await b.request("listCitations");
  assert.equal(result.unmanagedCitationCount, 2);
  assert.deepEqual(result.citations, []);
  assert.equal(Object.keys(result).includes("fieldCodes"), false);
});

test("forwards an explicit document ID for citation preview and list", async (t) => {
  const b = await bridge(t);
  assert.equal((await b.request("previewCitation", { selections, documentId })).replacement, false);
  assert.deepEqual((await b.request("listCitations", { documentId })).citations, []);
  assert.equal(b.messages.find((message) => message.method === "extension.preview").params.documentId, documentId);
  assert.equal(b.messages.find((message) => message.method === "extension.listCitations").params.documentId, documentId);
});

test("invalid citation targets and formatting never trigger a Zotero item lookup", async t => {
  let lookups = 0;
  const fixture = await bridge(t, { fetchExactItem: async () => { lookups++; return { itemKey: selections[0].itemKey }; } });
  const targets = [
    [{ documentId: "short" }, "INVALID_DOCUMENT_ID"],
    [{ documentId: null }, "INVALID_DOCUMENT_ID"],
    [{ replaceFieldId: "" }, "INVALID_FIELD_ID"],
  ];
  const formatting = [
    [{ documentTabId: "/" }, "INVALID_DOCUMENT_TAB_ID"],
    [{ styleId: "unknown" }, "INVALID_STYLE_ID"],
    [{ superscript: 1 }, "INVALID_REQUEST"],
    [{ citationNumber: null }, "INVALID_REQUEST"],
    [{ citationNumber: 0 }, "INVALID_REQUEST"],
  ];
  const idempotencyKey = "synthetic-preflight-1";
  for (const [input, code] of targets) {
    await assert.rejects(fixture.request("previewCitation", { selections, ...input }), { code });
  }
  for (const [input, code] of [...targets, ...formatting]) {
    await assert.rejects(fixture.request("insertCitation", { idempotencyKey, selections, ...input }), { code });
  }
  assert.equal(lookups, 0);
  assert.deepEqual(fixture.messages, []);
  assert.deepEqual(fixture.store, {});
  const inserted = await fixture.request("insertCitation", { selections, idempotencyKey, documentId });
  assert.equal(inserted.idempotentReplay, false);
  assert.equal(lookups, 1);
  await assert.rejects(fixture.request("insertCitation", { selections, idempotencyKey, documentId, citationNumber: null }),
    { code: "INVALID_REQUEST" });
});

test("citation previews distinguish new insertions from replacements with existing items", async t => {
  const b = await bridge(t);
  const replacement = { ...preview, replacement: true, existingItemKeys: ["BBBB2222"] };
  const field = { replaceFieldId: inserted.activeFieldId };
  for (const [target, result] of [
    [field, preview], [{}, replacement], [field, { ...replacement, existingItemKeys: [] }],
    [{}, { ...preview, existingItemKeys: replacement.existingItemKeys }],
  ]) {
    b.receive((m, c) => c.send({ id: m.id, ok: true, result }));
    await assert.rejects(b.request("previewCitation", { selections, ...target }), { code: "INVALID_EXTENSION_RESULT" });
  }
  b.receive((m, c) => c.send({ id: m.id, ok: true, result: replacement }));
  assert.deepEqual((await b.request("previewCitation", { selections, ...field })).existingItemKeys, ["BBBB2222"]);
  assert.deepEqual(b.store, {});
});

test("inconsistent citation targets and numbering cannot produce completed receipts or trigger another write", async t => {
  const b = await bridge(t);
  const field = { replaceFieldId: inserted.activeFieldId };
  const replaced = { ...inserted, anchor: { source: "existingActiveField", shortLived: false } };
  const conflicts = [
    [{ anchorText: "[Fixture]" }, inserted], [field, inserted], [{}, replaced],
    [field, { ...replaced, activeFieldId: "Other2" }], [{ citationNumber: 7 }, inserted],
  ];
  for (const [index, [target, result]] of conflicts.entries()) {
    const key = { idempotencyKey: "target-disagreement-" + index };
    const args = { selections, ...target, ...key };
    b.receive((m, c) => c.send({ id: m.id, ok: true, result }));
    await assert.rejects(b.request("insertCitation", args), { code: "INVALID_EXTENSION_RESULT" });
    assert.deepEqual(await b.request("requestStatus", key), { state: "indeterminate" });
    await assert.rejects(b.request("insertCitation", args), { code: "IDEMPOTENCY_INDETERMINATE" });
  }
  const args = { selections, ...field, citationNumber: 7, idempotencyKey: "target-confirmed-07" };
  b.receive((m, c) => c.send({ id: m.id, ok: true, result: { ...replaced, renderedCitation: "7" } }));
  for (const replay of [false, true]) {
    const result = await b.request("insertCitation", args);
    assert.equal(result.activeFieldId, field.replaceFieldId);
    assert.equal(result.renderedCitation, "7");
    assert.equal(result.idempotentReplay, replay);
  }
  assert.equal(b.messages.filter(m => m.method === "extension.insertCitation").length, conflicts.length + 1);
});

test("text-anchor insertion is forwarded, idempotent, and stores no marker prose", async (t) => {
  const b = await bridge(t);
  b.receive((message, channel) => {
    if (message.method === "extension.insertCitation") {
      channel.send({ id: message.id, ok: true, result: {
        ...inserted, anchor: { source: "existingDocumentText", shortLived: false },
      } });
    }
  });
  const marker = "[Zotero: Fixture 2006, key HVG8QRU8]";
  const params = { selections, documentId, anchorText: marker, idempotencyKey: "text-anchor-commit-001" };
  const first = await b.request("insertCitation", params);
  assert.equal(first.anchor.source, "existingDocumentText");
  assert.equal(b.messages.find((message) => message.method === "extension.insertCitation").params.anchorText, marker);
  assert.equal((await b.request("insertCitation", params)).idempotentReplay, true);
  await assert.rejects(b.request("insertCitation", { ...params, anchorText: `${marker} other` }), { code: "IDEMPOTENCY_CONFLICT" });
  assert.doesNotMatch(JSON.stringify(b.store), /Zotero: Fixture|http|libraryUri/);
  assert.deepEqual((await b.request("requestStatus", { idempotencyKey: params.idempotencyKey })).result.reusedItems, reusedItems);
  assert.equal(b.messages.filter((message) => message.method === "extension.insertCitation").length, 1);
});

test("text-anchor insertion rejects unsafe combinations and older extensions before dispatch", async (t) => {
  const b = await bridge(t, {}, BRIDGE_CAPABILITIES.filter((entry) => entry !== ANCHOR_TEXT_CAPABILITY));
  const params = { selections, documentId, anchorText: "[Zotero: Fixture]", idempotencyKey: "text-anchor-legacy-001" };
  await assert.rejects(b.request("insertCitation", params), { code: "EXTENSION_UPDATE_REQUIRED" });
  await assert.rejects(b.request("insertCitation", { ...params, replaceFieldId: "Ab3xY9" }), { code: "INVALID_REQUEST" });
  await assert.rejects(b.request("insertCitation", { ...params, anchorText: "line\nbreak" }), { code: "INVALID_ANCHOR_TEXT" });
  assert.equal(b.messages.some((message) => message.method === "extension.insertCitation"), false);
});

test("a normal operation can exceed the former 30-second timeout within the shared budget", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const b = await bridge(t);
  const dispatched = Promise.withResolvers();
  let complete;
  b.receive((message, channel) => {
    if (message.method === "extension.insertCitation") {
      assert.ok(message.deadlineAt - Date.now() > 120_000);
      complete = () => channel.send({ id: message.id, ok: true, result: inserted });
      dispatched.resolve();
    }
  });
  const params = { selections, idempotencyKey: "long-operation-0001" };
  const request = b.request("insertCitation", params, { timeoutMs: 150_000 });
  let settled = false;
  request.then(() => { settled = true; }, () => { settled = true; });
  await dispatched.promise;
  t.mock.timers.tick(31_000);
  await turn();
  assert.equal(settled, false);
  complete();
  assert.equal((await request).activeFieldId, inserted.activeFieldId);
  assert.equal((await b.request("requestStatus", { idempotencyKey: params.idempotencyKey })).state, "completed");
});

test("a disconnected status client aborts its probe and lets the next check run", async (t) => {
  let clientSocket, probes = 0;
  const started = Promise.withResolvers();
  const b = await bridge(t, { zoteroStatus(signal) {
    probes++;
    if (probes > 1) return "ready";
    started.resolve(signal);
    return new Promise(resolve => signal.addEventListener("abort", () => resolve("unavailable"), { once: true }));
  } });
  const request = b.request("status", {}, {
    connectImpl(path) { clientSocket = connect(path); return clientSocket; },
  });
  const failed = assert.rejects(request, { code: "BRIDGE_DISCONNECTED" });
  const signal = await started.promise;
  clientSocket.destroy();
  await failed;
  assert.equal((await b.request("status")).zotero, "ready");
  assert.equal(signal.aborted, true);
  assert.equal(probes, 2);
});

test("receipt lookup bypasses a stalled Zotero probe and status reflects intervening disconnects", async (t) => {
  const started = Promise.withResolvers();
  const probe = Promise.withResolvers();
  const b = await bridge(t, { zoteroStatus() {
    started.resolve();
    return probe.promise;
  } });
  const key = { idempotencyKey: "check-during-zotero-probe" };
  await b.request("insertCitation", { selections, ...key });
  const status = b.request("status", {}, { timeoutMs: 10_000 });
  try {
    await started.promise;
    b.receive(() => b.extension.destroy());
    await assert.rejects(b.request("previewCitation", { selections }), { code: "EXTENSION_DISCONNECTED" });
    assert.equal((await b.request("requestStatus", key)).state, "completed");
  } finally {
    probe.resolve("unavailable");
    const result = await status;
    assert.equal(result.extension, "disconnected");
    assert.equal(result.zotero, "unavailable");
  }
});

test("a disconnected queued write never reaches the extension and status bypasses the queue", async (t) => {
  const b = await bridge(t);
  let unblock;
  const reached = Promise.withResolvers();
  b.receive((message, channel) => {
    if (message.method === "extension.preview") {
      unblock = () => channel.send({ id: message.id, ok: true, result: preview });
      reached.resolve();
    }
  });
  const first = b.request("previewCitation", { selections });
  await reached.promise;
  const params = { selections, idempotencyKey: "queued-expired-0001" };
  await assert.rejects(b.request("insertCitation", params, { timeoutMs: 30 }), { code: "OPERATION_OUTCOME_UNKNOWN" });
  assert.equal((await b.request("status")).bridge, "ready");
  assert.equal((await b.request("requestStatus", { idempotencyKey: params.idempotencyKey })).state, "notStarted");
  unblock();
  await first;
  await turn();
  assert.equal(b.messages.some((m) => m.method === "extension.insertCitation"), false);
  assert.equal(Object.keys(b.store).length, 0);
});

for (const runTimers of [false, true]) test(`deadline expiry blocks a late mutation result (${runTimers ? "timeout first" : "response first"})`, async (t) => {
  // Advance the wall clock without running timer callbacks: a readable socket
  // can deliver a late result before the event loop dispatches its timeout.
  t.mock.timers.enable({ apis: runTimers ? ["Date", "setTimeout"] : ["Date"], now: Date.now() });
  const b = await bridge(t);
  let complete;
  const dispatched = Promise.withResolvers();
  b.receive((message, channel) => {
    if (message.method === "extension.insertCitation") {
      complete = () => channel.send({ id: message.id, ok: true, result: inserted });
      dispatched.resolve();
    }
  });
  const params = { selections, idempotencyKey: "response-lost-000001" };
  const request = b.request("insertCitation", params, { timeoutMs: 150_000 });
  const rejected = assert.rejects(request, { code: "OPERATION_OUTCOME_UNKNOWN" });
  await dispatched.promise;
  assert.equal((await b.request("requestStatus", { idempotencyKey: params.idempotencyKey })).state, "running");
  // A late result cannot overwrite the durable indeterminate state, even
  // when it arrives before the timeout callback runs.
  t.mock.timers.tick(150_001);
  if (runTimers) { await rejected; await turn(); }
  complete();
  await rejected;
  const state = await b.request("requestStatus", { idempotencyKey: params.idempotencyKey });
  assert.equal(state.state, "indeterminate");
  await assert.rejects(b.request("insertCitation", params), { code: "IDEMPOTENCY_INDETERMINATE" });
  assert.equal(b.messages.filter((m) => m.method === "extension.insertCitation").length, 1);
  // A following command on the same socket fences any cancellation messages.
  b.receive((message, channel) => {
    if (message.method === "extension.preview") channel.send({ id: message.id, ok: true, result: preview });
  });
  await b.request("previewCitation", { selections });
  assert.deepEqual(b.messages.filter(m => m.type === "kosaji.cancelRequest").map(m => m.requestId),
    [b.messages.find(m => m.method === "extension.insertCitation").id]);
});

test("a disconnected client can recover an operation that completed before its deadline", async (t) => {
  const b = await bridge(t);
  let clientSocket;
  let complete;
  const dispatched = Promise.withResolvers();
  b.receive((message, channel) => {
    if (message.method === "extension.insertCitation") {
      complete = () => channel.send({ id: message.id, ok: true, result: inserted });
      dispatched.resolve();
    }
  });
  const params = { selections, idempotencyKey: "completed-after-close" };
  const request = b.request("insertCitation", params, {
    connectImpl(path) { clientSocket = connect(path); return clientSocket; },
  });
  const rejection = assert.rejects(request, { code: "OPERATION_OUTCOME_UNKNOWN" });
  await dispatched.promise;
  clientSocket.destroy();
  await rejection;
  complete();
  await turn();
  assert.equal((await b.request("requestStatus", { idempotencyKey: params.idempotencyKey })).state, "completed");
  assert.equal((await b.request("insertCitation", params)).idempotentReplay, true);
  assert.equal(b.messages.filter((m) => m.method === "extension.insertCitation").length, 1);
});

test("one missing Zotero item stops sibling reads without replacing the original error", async (t) => {
  const signals = [];
  const b = await bridge(t, { fetchExactItem: (item, options) => fetchExactItem(item, {
    ...options,
    fetch: async (url, { signal }) => {
      if (url.pathname.endsWith("/ABCD2345")) return new Response(null, { status: 404 });
      signals.push(signal);
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    },
  }) });
  const items = [...selections, { ...selections[0], itemKey: "ABCD2345" }];
  const key = { idempotencyKey: "failed-multiple-item-lookup" };
  for (const method of ["previewCitation", "insertCitation"]) {
    const params = { selections: items, ...(method === "insertCitation" ? key : {}) };
    await assert.rejects(b.request(method, params), { code: "ITEM_NOT_FOUND" });
    assert.equal(signals.at(-1).aborted, true);
  }
  assert.equal(signals.length, 2);
  assert.deepEqual(await b.request("requestStatus", key), { state: "notStarted" });
  assert.deepEqual(b.messages.map(message => message.method), ["extension.capabilities"]);
});

test("a trashed Local API item cannot reach preview or create a write intent before restoration", async t => {
  let deleted = 1;
  const b = await bridge(t, { fetchExactItem: (item, options) => fetchExactItem(item, {
    ...options, fetch: async () => Response.json({
      key: item.itemKey, data: { key: item.itemKey, deleted }, library: { id: 123456 },
      csljson: [{ id: 1, type: "book", title: "Private fixture" }],
    }, { headers: { "x-zotero-version": "9.0.6" } }),
  }) });
  const key = { idempotencyKey: "restorable-citation-item" };
  await assert.rejects(b.request("previewCitation", { selections }), { code: "ITEM_NOT_FOUND" });
  await assert.rejects(b.request("insertCitation", { selections, ...key }), { code: "ITEM_NOT_FOUND" });
  assert.deepEqual(await b.request("requestStatus", key), { state: "notStarted" });
  assert.deepEqual(b.messages.map(m => m.method), ["extension.capabilities"]);
  deleted = 0;
  assert.equal((await b.request("insertCitation", { selections, ...key })).idempotentReplay, false);
  assert.equal(b.messages.filter(m => m.method === "extension.insertCitation").length, 1);
});

test("an oversized prepared citation leaves the key available for a corrected local item", async (t) => {
  let title = "文".repeat(350_000);
  const writes = [];
  const b = await bridge(t, {
    fetchExactItem: async ({ itemKey }) => ({ itemKey, itemData: { id: 1, title } }),
    writeIdempotency(store) { writes.push(Object.values(store)[0]?.state); },
  });
  const key = { idempotencyKey: "oversized-citation-item" };
  const params = { selections, ...key };
  await assert.rejects(b.request("insertCitation", params), { code: "MESSAGE_TOO_LARGE" });
  assert.deepEqual(writes, []);
  assert.deepEqual(await b.request("requestStatus", key), { state: "notStarted" });
  assert.equal(b.messages.some(m => m.method === "extension.insertCitation"), false);
  title = "Short title";
  assert.equal((await b.request("insertCitation", params)).idempotentReplay, false);
  assert.deepEqual(writes, ["pending", "completed"]);
  assert.equal(b.messages.filter(m => m.method === "extension.insertCitation").length, 1);
});

test("a replacement extension cannot receive items prepared for another connection", async (t) => {
  for (const method of ["previewCitation", "insertCitation"]) {
    const fetching = Promise.withResolvers(), release = Promise.withResolvers();
    const b = await bridge(t, { fetchExactItem: async () => {
      fetching.resolve();
      await release.promise;
      return { itemKey: selections[0].itemKey };
    } });
    const key = { idempotencyKey: "extension-replaced-before-write" };
    const params = method === "insertCitation" ? { selections, ...key } : { selections };
    const request = b.request(method, params);
    await fetching.promise;
    const replacement = [];
    await b.attachExtension(replacement);
    release.resolve();
    await assert.rejects(request, { code: method === "insertCitation" ? "OPERATION_OUTCOME_UNKNOWN" : "EXTENSION_DISCONNECTED" });
    assert.deepEqual(replacement, []);
    assert.deepEqual(await b.request("requestStatus", key), { state: "notStarted" });
    await b.request(method, params);
    assert.equal(replacement[0].method, "extension.capabilities");
    assert.equal(replacement.length, 2);
  }
});

test("a Zotero session cannot send commands, final reads or cleanup to a replacement extension", async (t) => {
  for (const issueCommand of [true, false]) {
    const replacement = [];
    const b = await bridge(t, { async runZoteroCitingCommand(_command, _id, adapter) {
      await b.attachExtension(replacement);
      if (issueCommand) await adapter("Application.getActiveDocument", []);
      return { completed: true };
    } });
    const key = { idempotencyKey: "zotero-extension-replacement" };
    await assert.rejects(b.request("refreshCitations", { ...key, documentId }), { code: "OPERATION_OUTCOME_UNKNOWN" });
    assert.deepEqual(replacement, []);
    assert.deepEqual(await b.request("requestStatus", key), { state: "indeterminate" });
  }
});

test("an extension disconnect preserves indeterminate state and blocks a duplicate retry", async (t) => {
  const b = await bridge(t);
  b.receive((message) => { if (message.method === "extension.insertCitation") b.extension.destroy(); });
  const params = { selections, idempotencyKey: "extension-lost-0001" };
  await assert.rejects(b.request("insertCitation", params), { code: "OPERATION_OUTCOME_UNKNOWN" });
  assert.equal((await b.request("requestStatus", { idempotencyKey: params.idempotencyKey })).state, "indeterminate");
  await assert.rejects(b.request("insertCitation", params), { code: "IDEMPOTENCY_INDETERMINATE" });
});

test("a malformed extension acknowledgement cannot commit a receipt or permit a duplicate write", async (t) => {
  for (const response of [
    { ok: "false", result: inserted },
    { ok: true, result: inserted, error: { code: "IGNORED", message: "private" } },
    { ok: false, error: { code: "INVALID", message: { toString: null } } },
    { ok: true }
  ]) {
    const b = await bridge(t);
    const key = { idempotencyKey: "invalid-insert-acknowledgement" };
    const params = { ...key, documentId, selections };
    b.receive((m, c) => c.send({ id: m.id, ...response }));
    await assert.rejects(b.request("insertCitation", params), { code: "OPERATION_OUTCOME_UNKNOWN" });
    assert.equal((await b.request("status")).extension, "disconnected");
    assert.deepEqual(await b.request("requestStatus", key), { state: "indeterminate" });
    await assert.rejects(b.request("insertCitation", params), { code: "IDEMPOTENCY_INDETERMINATE" });
    assert.equal(b.messages.filter(m => m.method === "extension.insertCitation").length, 1);
  }
});

test("bad session acknowledgements release only a successfully opened integration before any write", async (t) => {
  const b = await bridge(t, { runZoteroCitingCommand: async () => assert.fail("unexpected command") });
  const key = { idempotencyKey: "invalid-integration-reply" };
  for (const [response, expected] of [
    [{ ok: true, result: { documentId: "OtherDocumentId" } }, "DOCUMENT_MISMATCH"],
    [{ ok: true, result: { documentId: "bad" } }, "INVALID_DOCUMENT_ID"],
    [{ ok: true, result: { documentId, unexpected: true } }, "UNEXPECTED_PROPERTY"],
    [{ ok: false, error: { code: "INTEGRATION_BUSY", message: "Busy" } }, "INTEGRATION_BUSY"],
  ]) {
    const start = b.messages.length;
    b.receive((m, c) => c.send({ id: m.id, ...(m.method === "extension.beginIntegration"
      ? response : { ok: true, result: { ended: true } }) }));
    await assert.rejects(b.request("refreshCitations", { ...key, documentId }), { code: expected });
    assert.deepEqual(b.messages.slice(start).map(m => m.method), response.ok
      ? ["extension.beginIntegration", "extension.endIntegration"] : ["extension.beginIntegration"]);
    assert.deepEqual(await b.request("requestStatus", key), { state: "notStarted" });
  }
});

test("document mismatches cannot return another document's fields or confirm a mutation", async (t) => {
  const b = await bridge(t, { runZoteroCitingCommand: async () => ({ completed: true }) });
  const wrong = { ...document, idHash: stableHash("OtherDocumentId") };
  const results = {
    "extension.beginIntegration": { documentId },
    "extension.listCitations": { document: wrong, citations: [], bibliographies: [] },
    "extension.auditDuplicateItems": { document: wrong, duplicateGroups: [] },
    "extension.insertCitation": { ...inserted, document: wrong },
    "extension.endIntegration": { ended: true },
  };
  b.receive((m, c) => c.send({ id: m.id, ok: true, result: results[m.method] }));
  for (const method of ["listCitations", "auditDuplicateItems"]) {
    await assert.rejects(b.request(method, { documentId }), { code: "DOCUMENT_MISMATCH" });
  }
  for (const method of ["insertCitation", "refreshCitations"]) {
    const key = { idempotencyKey: "wrong-document-" + method };
    const params = method === "insertCitation" ? { ...key, documentId, selections } : key;
    await assert.rejects(b.request(method, params), { code: "DOCUMENT_MISMATCH" });
    assert.deepEqual(await b.request("requestStatus", key), { state: "indeterminate" });
    await assert.rejects(b.request(method, params), { code: "IDEMPOTENCY_INDETERMINATE" });
  }
});

test("Zotero integration shares the client deadline and final listing stays bound to its document", async (t) => {
  const b = await bridge(t, {
    async runZoteroCitingCommand(_command, activeId, adapter, options) {
      assert.equal(activeId, documentId);
      assert.ok(options.timeoutMs <= 300_000 && options.timeoutMs > 0);
      assert.ok(options.signal instanceof AbortSignal);
      await adapter("Application.getActiveDocument", []);
      await adapter("Document.complete", []);
      return { completed: true };
    },
  });
  const result = await b.request("refreshCitations", { documentId, idempotencyKey: "refresh-transport-01" });
  assert.equal(result.officialZoteroCompleted, true);
  const commands = b.messages.filter((m) => m.method !== "extension.endIntegration");
  assert.equal(new Set(commands.map((m) => m.deadlineAt)).size, 1);
  assert.equal(b.messages.find((m) => m.method === "extension.listCitations").params.documentId, documentId);
});

test("preference reapplication is explicit, document-bound and idempotency-distinct", async (t) => {
  const calls = [];
  const b = await bridge(t, {
    async runZoteroCitingCommand(command, activeId, adapter, options) {
      calls.push(command);
      assert.equal(activeId, documentId);
      assert.ok(options.timeoutMs <= 300_000 && options.timeoutMs > 0);
      await adapter("Application.getActiveDocument", []);
      await adapter("Document.complete", [activeId]);
      return { completed: true };
    },
  });
  const ordinary = { documentId, idempotencyKey: "ordinary-refresh-prefs-01" };
  await b.request("refreshCitations", ordinary);
  assert.equal((await b.request("refreshCitations", { ...ordinary, reapplyPreferences: false })).idempotentReplay, true);
  await assert.rejects(b.request("refreshCitations", { ...ordinary, reapplyPreferences: true }), { code: "IDEMPOTENCY_CONFLICT" });

  const repair = { documentId, idempotencyKey: "reapply-preferences-0001", reapplyPreferences: true };
  assert.equal((await b.request("refreshCitations", repair)).officialZoteroCompleted, true);
  assert.equal((await b.request("refreshCitations", repair)).idempotentReplay, true);
  await assert.rejects(b.request("refreshCitations", { ...repair, reapplyPreferences: false }), { code: "IDEMPOTENCY_CONFLICT" });
  assert.deepEqual(calls, ["refresh", "setDocPrefs"]);
  for (const message of b.messages.filter(message => message.method === "extension.beginIntegration" || message.method === "extension.listCitations")) {
    assert.equal(message.params.documentId, documentId);
  }
  assert.equal(b.messages.filter(message => message.method === "extension.endIntegration").length, 2);

  const dispatched = b.messages.length;
  for (const reapplyPreferences of [null, 0, "true", {}, []]) {
    await assert.rejects(b.request("refreshCitations", { ...repair, reapplyPreferences }), { code: "INVALID_REQUEST" });
  }
  await assert.rejects(b.request("insertBibliography", repair), { code: "UNEXPECTED_PROPERTY" });
  assert.equal(b.messages.length, dispatched);
});

test("a long Zotero request gives citing commands 300 seconds and reserves result time", async (t) => {
  const b = await bridge(t, {
    async runZoteroCitingCommand(_command, _id, adapter, options) {
      assert.ok(options.timeoutMs > 299_000 && options.timeoutMs <= 300_000);
      await adapter("Application.getActiveDocument", []);
      return { completed: true };
    },
  });
  await b.request("refreshCitations", { documentId, idempotencyKey: "refresh-long-deadline-01" },
    { timeoutMs: 330_000 });
  const beginning = b.messages.find((message) => message.method === "extension.beginIntegration");
  const command = b.messages.find((message) => message.method === "extension.integrationCommand");
  const listing = b.messages.find((message) => message.method === "extension.listCitations");
  assert.ok(beginning.deadlineAt - command.deadlineAt >= 29_000);
  assert.equal(beginning.deadlineAt, listing.deadlineAt);
});

test("request status distinguishes Zotero processing from a pending user confirmation", async (t) => {
  let releaseProcessing;
  const processing = new Promise((resolve) => { releaseProcessing = resolve; });
  let signalProcessing;
  const processingStarted = new Promise((resolve) => { signalProcessing = resolve; });
  let releaseConfirmation;
  const confirmation = new Promise((resolve) => { releaseConfirmation = resolve; });
  let signalAlert;
  const alertSent = new Promise((resolve) => { signalAlert = resolve; });
  const b = await bridge(t, {
    async runZoteroCitingCommand(_command, _id, adapter) {
      await adapter("Application.getActiveDocument", []);
      signalProcessing();
      await processing;
      await adapter("Document.displayAlert", ["Synthetic confirmation", 0, 1]);
      return { completed: true };
    },
  });
  b.receive((message, channel) => {
    if (message.method === "extension.integrationCommand" && message.params.command === "Document.displayAlert") {
      signalAlert();
      void confirmation.then(() => channel.send({ id: message.id, ok: true, result: 1 }));
      return;
    }
    const result = message.method === "extension.beginIntegration" ? { documentId }
      : message.method === "extension.listCitations" ? { document, citations: [], bibliographies: [] } : null;
    channel.send({ id: message.id, ok: true, result });
  });
  const key = "refresh-alert-phase-0001";
  const pending = b.request("refreshCitations", { documentId, idempotencyKey: key });
  await processingStarted;
  assert.deepEqual(await b.request("requestStatus", { idempotencyKey: key }),
    { state: "running", phase: "zoteroProcessing" });
  releaseProcessing();
  await alertSent;
  const waiting = await b.request("requestStatus", { idempotencyKey: key });
  assert.deepEqual(waiting, { state: "running", phase: "awaitingUserConfirmation" });
  assert.equal(JSON.stringify(waiting).includes("Synthetic confirmation"), false);
  releaseConfirmation();
  assert.equal((await pending).officialZoteroCompleted, true);
  const completed = await b.request("requestStatus", { idempotencyKey: key });
  assert.equal(completed.state, "completed");
  assert.equal("phase" in completed, false);
});

test("review MCP methods cross the authenticated channel, require explicit documents and disclose only requested fields", async t => {
  const calls = [], audits = [];
  const b = await bridge(t, {
    appendAudit: event => audits.push(event),
    readCitedItem: async (uri, options) => {
      calls.push(uri);
      assert.equal(options.abstractOnly, true);
      return { abstract: "A local abstract", notes: ["Private note"] };
    },
  });
  const documentIds = [documentId];
  const base = { documentId, tabId: "t.0", paragraph: 1, from: 3, to: 10 };
  const itemUri = selections[0].libraryUri + "/items/" + selections[0].itemKey;
  const rows = {
    "extension.findReferences": { ...base, reference: "Fig. 2", caption: false, linked: true },
    "extension.checkReferences": { ...base, issue: "uncited", reference: "Table 3" },
    "extension.citationEvidence": { ...base, fieldId: "ABCD23", itemUri, label: "Alpha 2019", title: "Example", doi: "" },
  };
  b.receive((message, channel) => channel.send({ id: message.id, ok: true, result: { rows: [rows[message.method]], total: 1 } }));
  for (const method of ["findReferences", "checkReferences", "citationEvidence"]) {
    const params = method === "findReferences" ? { documentIds, query: "Fig. 2" } : { documentIds };
    assert.deepEqual((await b.request(method, params)).rows[0], rows["extension." + method]);
    await assert.rejects(b.request(method, {}), { code: "INVALID_REQUEST" });
  }
  assert.deepEqual(calls, []);
  const page = await b.request("citationEvidence", { documentIds, includeAbstracts: true });
  assert.equal(page.rows[0].abstract, "A local abstract");
  assert.doesNotMatch(JSON.stringify(page), /Private note/);
  assert.deepEqual(calls, [itemUri]);
  rows["extension.citationEvidence"].context = "unrequested";
  await assert.rejects(b.request("citationEvidence", { documentIds }), { code: "UNEXPECTED_PROPERTY" });
  assert.deepEqual(b.store, {});
  assert.deepEqual(audits, []);
  const old = await bridge(t, {}, BRIDGE_CAPABILITIES.filter(c => c !== "reference-panel-v1"));
  await assert.rejects(old.request("checkReferences", { documentIds }), { code: "EXTENSION_UPDATE_REQUIRED" });
  let code = "UNKNOWN_METHOD";
  b.receive((m, c) => c.send({ id: m.id, ok: false, error: { code, message: "Refused." } }));
  await assert.rejects(b.request("checkReferences", { documentIds }), { code: "EXTENSION_UPDATE_REQUIRED" });
  code = "DOCUMENT_ACCESS_DENIED";
  await assert.rejects(b.request("checkReferences", { documentIds }), { code });
});

test("an old extension cannot take part in a ticket exchange", async t => {
  const old = await bridge(t, {}, BRIDGE_CAPABILITIES.filter(c => c !== "ai-panel-v1"));
  await assert.rejects(old.request("aiRequest", { ticket: "private", client: "codex" }), { code: "EXTENSION_UPDATE_REQUIRED" });
});

test("a peer supporting AI without notices can still collect an MCP reply by polling", async t => {
  const old = await bridge(t, {}, BRIDGE_CAPABILITIES.filter(c => c !== "ai-notice-v1"));
  const input = { mode: "chat", language: "en", instruction: "Example question",
    sources: [{ id: "P1", kind: "paragraph", title: "Synthetic", text: "Example text" }] };
  async function panel(method, params) {
    const response = once(old.extension, "message");
    old.extension.send({ type: "kosaji.panelRequest", request: { id: method, method, params, deadlineAt: Date.now() + 2000 } });
    const [message] = await response;
    assert.equal(message.type, "kosaji.panelResult");
    return message.response.result;
  }
  const client = "codex";
  const started = await panel("aiStart", { input, client, transport: "mcp" });
  assert.equal(Object.hasOwn(started, "notice"), false);
  const { id, ticket } = started;
  const result = { answer: "Example answer", rows: [] };
  assert.deepEqual((await old.request("aiRequest", { ticket, client })).input, input);
  await old.request("aiReply", { ticket, client, result });
  assert.deepEqual(await panel("aiPoll", { id }), { state: "ready", result });
  assert.deepEqual(old.messages.map(m => m.type), ["kosaji.panelResult", "kosaji.panelResult"]);
});

test("panel calls share the bridge queue while note access and edit tickets are not MCP actions", async t => {
  let id = 0, failRefresh = false;
  const audits = [];
  const b = await bridge(t, {
    appendAudit: event => audits.push(event),
    searchLibrary: async () => ({ items: [] }),
    readCitedItem: async uri => ({ itemUri: uri, notes: ["Private note"] }),
    runZoteroCitingCommand: async command => {
      assert.equal(command, "refresh");
      if (failRefresh) throw new Error("No refresh");
      return { completed: true };
    },
  });
  b.receive((message, channel) => {
    if (!message.id) return;
    const result = message.method === "extension.applyReference" ? { documentId, changed: 2 }
      : message.method === "extension.beginIntegration" ? { documentId }
      : message.method === "extension.listCitations" ? { document, citations: [], bibliographies: [] }
      : { ended: true };
    channel.send({ id: message.id, ok: true, result });
  });
  function panel(method, params = {}) {
    const request = { id: "panel-" + (++id), method, params, deadlineAt: Date.now() + 2000 };
    return new Promise(resolve => {
      const onReply = m => {
        if (m.type !== "kosaji.panelResult" || m.response.id !== request.id) return;
        b.extension.off("message", onReply);
        resolve(m.response);
      };
      b.extension.on("message", onReply);
      b.extension.send({ type: "kosaji.panelRequest", request });
    });
  }
  const itemUri = selections[0].libraryUri + "/items/" + selections[0].itemKey;
  assert.equal((await panel("status")).error.code, "UNKNOWN_METHOD");
  assert.deepEqual((await panel("library", { query: "example" })).result, { items: [] });
  assert.deepEqual((await panel("reading", { itemUri })).result.notes, ["Private note"]);
  assert.equal((await panel("resolve", selections[0])).result.itemKey, selections[0].itemKey);
  await assert.rejects(b.request("reading", { itemUri }), { code: "UNKNOWN_METHOD" });
  await assert.rejects(b.request("apply", { documentId, ticket: "old-apply-123456" }), { code: "UNKNOWN_METHOD" });
  assert.equal((await panel("apply", { documentId, ticket: "bad" })).error.code, "INVALID_IDEMPOTENCY_KEY");
  assert.deepEqual((await panel("apply", { documentId, ticket: "preview-1234567890" })).result, { changed: 2, refreshed: true });
  assert.equal((await panel("refresh", { documentId, ticket: "refresh-1234567890" })).result.refreshed, true);
  failRefresh = true;
  assert.deepEqual((await panel("apply", { documentId, ticket: "preview-1234567891" })).result, { changed: 2, refreshed: false });
  assert.equal((await panel("refresh", { documentId, ticket: "refresh-1234567891" })).ok, false);
  b.receive((m, c) => { if (m.id) c.send({ id: m.id, ok: true, result: { documentId, changed: 0 } }); });
  assert.equal((await panel("apply", { documentId, ticket: "preview-1234567892" })).error.code, "INVALID_EXTENSION_RESULT");
  assert.ok(audits.some(row => row.operation === "applyReference" && row.status === "success"));
  assert.doesNotMatch(JSON.stringify([audits, b.store]), /Private note|preview-|1Abcdef/);
});
