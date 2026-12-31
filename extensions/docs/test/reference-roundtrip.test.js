import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { connect } from "node:net";
import { PassThrough } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startBridge } from "../packages/bridge/src/daemon.js";
import { startNativeHost } from "../packages/bridge/src/native-host.js";
import { bridgeRequest } from "../packages/bridge/src/client.js";
import { applyBatch, documentFixture, exampleLines, exampleUri, otherUri, supplement } from "./fixtures/reference-documents.js";

// Exercise both directions on a real temporary companion socket, including
// Chrome's native message framing. No host registration, real Docs or Zotero.
test("sidebar preview, one-shot write, refresh and agent review share a native connection", { timeout: 12000 }, async t => {
  const main = documentFixture(exampleLines), extra = supplement();
  const { documentId } = main;
  const documentIds = [documentId, extra.documentId];
  const id = "abcdefghijklmnopabcdefghijklmnop";
  const origin = "chrome-extension://" + id + "/";
  const config = { allowedOrigins: [origin] }, capability = "synthetic-capability";
  const dir = mkdtempSync(join(tmpdir(), "cite-"));
  const socketPath = join(dir, "b.sock");
  const audit = [], writes = [], refreshes = [], receipts = {};
  const server = startBridge({
    paths: { socket: socketPath }, config, capability, idempotency: receipts,
    writeIdempotency() {}, appendAudit(event) { audit.push(event); },
    runZoteroCitingCommand: async (cmd, target) => {
      refreshes.push([cmd, target]);
      return { completed: true };
    },
  });
  const old = { chrome: globalThis.chrome, fetch: globalThis.fetch };
  t.after(async () => {
    Object.assign(globalThis, old);
    const closed = once(server.server, "close");
    server.shutdown();
    await closed;
    rmSync(dir, { recursive: true, force: true });
  });
  await once(server.server, "listening");
  const input = new PassThrough(), output = new PassThrough();
  let listener, receive;
  const noEvents = { addListener() {} };
  const port = {
    onDisconnect: noEvents, onMessage: { addListener(fn) { receive = fn; } },
    postMessage(msg) {
      const body = Buffer.from(JSON.stringify(msg)), head = Buffer.alloc(4);
      head.writeUInt32LE(body.length);
      input.write(head);
      input.write(body);
    },
  };
  globalThis.chrome = {
    runtime: {
      id, getURL: value => origin + value, getManifest: () => ({ side_panel: { default_path: "sidepanel.html" } }),
      onInstalled: noEvents, onStartup: noEvents, onMessage: { addListener(fn) { listener = fn; } }, connectNative: () => port,
    },
    tabs: {
      async query() { return [{ id: 7, active: true, windowId: 1 }]; },
      async sendMessage(tab, msg) {
        assert.equal(tab, 7);
        assert.equal(msg.type, "kosaji.documentContext");
        return { ok: true, documentId };
      },
    },
    identity: { getAuthToken: async () => ({ token: "fixture" }) },
  };
  globalThis.fetch = async (url, init) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === "127.0.0.1") {
      const library = pathname.includes("/groups/") ? { type: "group", id: 34 } : { type: "user", id: 12 };
      const key = pathname.split("/").at(-1);
      const record = key === "children"
        ? [{ key: "CDEF2345", library, data: { key: "CDEF2345", parentItem: "ABCD2345", itemType: "note", note: "Private note" } }]
        : { key, library, data: { key, abstractNote: "Local abstract" }, csljson: [{ id: 873, type: "book", title: "Replacement" }] };
      return Response.json(record, { headers: { "X-Zotero-Version": "7.0.1" } });
    }
    assert.equal(hostname, "docs.googleapis.com");
    url = String(url);
    if (init.method === "POST") {
      assert.ok(url.endsWith("/documents/" + documentId + ":batchUpdate"));
      const batch = JSON.parse(init.body);
      writes.push(batch);
      applyBatch(main, batch);
      return Response.json({ documentId, replies: batch.requests.map(() => ({})) });
    }
    const selected = [main, extra].find(doc => url.includes("/documents/" + doc.documentId + "?"));
    assert.ok(selected, "Expected a Docs read for a selected document");
    return Response.json(selected);
  };
  await import("../packages/extension/src/background.js");
  const ready = Promise.withResolvers();
  output.on("data", async bytes => {
    assert.equal(bytes.readUInt32LE(), bytes.length - 4);
    const msg = JSON.parse(bytes.subarray(4));
    await receive(msg);
    if (msg.type === "kosaji.bridgeReady") ready.resolve();
  });
  startNativeHost({ config, origin, input, output, capability, socket: connect(socketPath), exit: () => {} });
  await ready.promise;
  const panel = (action, params) => new Promise(done => {
    listener({ type: "kosaji.referencePanel", action, params }, { id, url: origin + "sidepanel.html" }, done);
  });
  const review = (method, params) => bridgeRequest(method, params, { socketPath, capability, timeoutMs: 4000 });
  assert.equal((await panel("current", { windowId: 1 })).result.companion, true);
  const result = await review("findReferences", { documentIds, query: "Supplementary Fig. 1", includeCaptions: true });
  assert.deepEqual(result.rows.map(row => row.documentId), documentIds);
  assert.deepEqual((await panel("reading", { itemUri: exampleUri })).result.notes, ["Private note"]);
  const page = await review("citationEvidence", { documentIds: [documentId], sameParagraphAs: "BBBBBB", includeAbstracts: true });
  assert.deepEqual(page.rows.map(r => r.abstractSource), ["document", "zotero"]);
  assert.doesNotMatch(JSON.stringify(page), /Private note/);
  const itemUri = "http://zotero.org/users/12/items/BCDEA234";
  const plan = await panel("prepare", { documentId, revisionId: main.revisionId, mode: "all", fromUri: exampleUri, itemUri });
  assert.equal(plan.ok, true, plan.code);
  assert.equal(plan.result.count, 2);
  assert.equal(writes.length, 0);
  assert.equal(refreshes.length, 0);
  const ticket = { documentId, ticket: plan.result.ticket };
  const changed = await panel("confirm", ticket);
  assert.deepEqual(changed, { ok: true, result: { changed: 2, refreshed: true } });
  assert.deepEqual(refreshes, [["refresh", documentId]]);
  assert.equal((await panel("confirm", ticket)).code, "STALE_PREVIEW");
  assert.equal(writes.length, 1);
  const after = await review("citationEvidence", { documentIds });
  assert.deepEqual(after.rows.map(r => r.itemUri), [itemUri, itemUri, otherUri]);
  assert.doesNotMatch(JSON.stringify([receipts, audit]), /Private note|Replacement|test-document|BCDEA234|Example abstract/);
});
