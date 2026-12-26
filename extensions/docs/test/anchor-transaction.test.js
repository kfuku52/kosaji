import test from "node:test";
import assert from "node:assert/strict";
import { commitAnchor, markAnchorWriteStarted, rollbackAnchor } from "../packages/extension/src/anchor-transaction.js";

const context = { documentId: "1Abcdefghijklmnop", chromeTabId: 7 };
const anchor = "⟦FD-Ab3xY9Cd7kLm9Pq2Rs4T⟧";
const snapshot = (text) => ({ revisionId: "revision", body: { content: [{ paragraph: { elements: [
  { startIndex: 1, textRun: { content: text.slice(0, 8) } },
  { startIndex: 9, textRun: { content: text.slice(8) } },
] } }] } });

test("an anchor write uses the caller's deadline in the tab as well as the worker", async () => {
  const deadlineAt = Date.now() + 5000;
  const chromeApi = { tabs: { async sendMessage(_id, message) {
    assert.equal(message.deadlineAt, deadlineAt);
    return { ok: false, code: "REQUEST_EXPIRED" };
  } } };
  await assert.rejects(markAnchorWriteStarted(chromeApi, context, anchor, { deadlineAt }), { code: "REQUEST_EXPIRED" });
});

test("reconciles a committed deletion after response loss without local Undo", async () => {
  const messages = [];
  let read = 0;
  const success = await rollbackAnchor({
    context, token: "synthetic", anchor, remoteWriteAttempted: true,
    chromeApi: { tabs: { async sendMessage(_id, message) { messages.push(message); return { ok: true, removed: true }; } } },
    getDocument: async () => snapshot(read++ === 0 ? anchor : ""),
    batchUpdate: async () => { throw new Error("response lost"); },
  });
  assert.equal(success, true);
  assert.equal(read, 2);
  assert.deepEqual(messages.map((message) => message.type), ["kosaji.anchorWriteStarted", "kosaji.commitAnchor"]);
  assert.ok(messages.every((message) => message.documentId === context.documentId));
});

test("a child tab without an identity cannot authorize removing the same offsets from the first tab", async () => {
  for (const remoteWriteAttempted of [false, true]) {
    const actions = [];
    const document = { revisionId: "snapshot", tabs: [
      { tabProperties: { tabId: "first" }, documentTab: snapshot("unrelated text"),
        childTabs: [{ documentTab: snapshot(anchor) }] },
    ] };
    const removed = await rollbackAnchor({
      context, token: "synthetic", anchor, remoteWriteAttempted,
      chromeApi: { tabs: { async sendMessage(_id, message) {
        actions.push(message.type);
        return { ok: true, removed: true };
      } } },
      getDocument: async () => document,
      batchUpdate: async () => actions.push("delete"),
    });
    assert.deepEqual(actions, remoteWriteAttempted ? [] : ["kosaji.rollbackAnchor"]);
    assert.equal(removed, !remoteWriteAttempted);
  }
});

test("a damaged anchor read after a lost deletion response cannot confirm cleanup", async () => {
  const messages = [];
  let reads = 0;
  const success = await rollbackAnchor({
    context, token: "synthetic", anchor, remoteWriteAttempted: true,
    chromeApi: { tabs: { async sendMessage(_id, message) { messages.push(message.type); return { ok: true }; } } },
    getDocument: async () => {
      const document = snapshot(anchor);
      if (reads++) delete document.body.content[0].paragraph.elements[0].startIndex;
      return document;
    },
    batchUpdate: async () => { throw new Error("response lost"); },
  });
  assert.equal(success, false);
  assert.equal(reads, 2);
  assert.deepEqual(messages, ["kosaji.anchorWriteStarted"]);
});

test("failed or unreadable remote cleanup remains incomplete and never calls Undo", async () => {
  for (const readFailure of [false, true]) {
    const messages = [];
    const success = await rollbackAnchor({
      context, token: "synthetic", anchor, remoteWriteAttempted: true,
      chromeApi: { tabs: { async sendMessage(_id, message) { messages.push(message); return { ok: true, removed: true }; } } },
      getDocument: async () => { if (readFailure) throw new Error("read unavailable"); return snapshot(anchor); },
      batchUpdate: async () => { throw new Error("revision conflict or lost response"); },
    });
    assert.equal(success, false);
    assert.equal(messages.some((message) => message.type === "kosaji.rollbackAnchor"), false);
  }
});

test("rollback never deletes a marker carrying a field or document preferences via the API", async () => {
  for (const name of ["Z_FAb3xY9000", 'Z_D000{"dataVersion":4}']) {
    for (const remoteWriteAttempted of [false, true]) {
      const document = snapshot(anchor);
      document.namedRanges = { [name]: { namedRanges: [{ name, namedRangeId: "fixture", ranges: [{ startIndex: 1, endIndex: 3 }] }] } };
      const messages = [];
      let writes = 0;
      const success = await rollbackAnchor({
        context, token: "synthetic", anchor, remoteWriteAttempted,
        chromeApi: { tabs: { async sendMessage(_id, message) { messages.push(message.type); return { ok: true, removed: true }; } } },
        getDocument: async () => document,
        batchUpdate: async () => { writes++; },
      });
      assert.equal(writes, 0);
      assert.equal(success, !remoteWriteAttempted);
      assert.deepEqual(messages, remoteWriteAttempted ? [] : ["kosaji.rollbackAnchor"]);
    }
  }
});

test("local Undo is allowed only before any remote write was attempted", async () => {
  const messages = [];
  const success = await rollbackAnchor({
    context, token: "synthetic", anchor, remoteWriteAttempted: false,
    chromeApi: { tabs: { async sendMessage(_id, message) { messages.push(message); return { ok: true, removed: true }; } } },
    getDocument: async () => { throw new Error("first read unavailable"); },
    batchUpdate: async () => assert.fail("no remote mutation expected"),
  });
  assert.equal(success, true);
  assert.deepEqual(messages.map((message) => message.type), ["kosaji.rollbackAnchor"]);
});

test("missing revisions never permit an unguarded anchor deletion or Undo after a remote write", async () => {
  for (const remoteWriteAttempted of [false, true]) {
    const document = snapshot(anchor);
    delete document.revisionId;
    const messages = [];
    const success = await rollbackAnchor({
      context, token: "synthetic", anchor, remoteWriteAttempted,
      chromeApi: { tabs: { async sendMessage(_id, message) { messages.push(message); return { ok: true, removed: true }; } } },
      getDocument: async () => document,
      batchUpdate: async () => assert.fail("missing revision must prevent deletion"),
    });
    assert.equal(success, !remoteWriteAttempted);
    assert.deepEqual(messages.map(message => message.type), remoteWriteAttempted ? [] : ["kosaji.rollbackAnchor"]);
  }
});

test("local cleanup without a revision still expires instead of reporting an unconfirmed Undo", async () => {
  const document = snapshot(anchor);
  delete document.revisionId;
  const success = await rollbackAnchor({
    context, token: "synthetic", anchor, remoteWriteAttempted: false, deadlineAt: Date.now() + 15,
    chromeApi: { tabs: { sendMessage: () => new Promise(() => {}) } },
    getDocument: async () => document,
    batchUpdate: async () => assert.fail("no revision means no remote cleanup"),
  });
  assert.equal(success, false);
});

test("cleanup has one total deadline and a late read cannot start another mutation", async () => {
  let finishRead;
  const messages = [];
  const success = await rollbackAnchor({
    context, token: "synthetic", anchor, remoteWriteAttempted: true, deadlineAt: Date.now() + 15,
    chromeApi: { tabs: { async sendMessage(_id, message) { messages.push(message); return { ok: true }; } } },
    getDocument: () => new Promise((resolve) => { finishRead = resolve; }),
    batchUpdate: () => assert.fail("expired cleanup must not write"),
  });
  assert.equal(success, false);
  finishRead(snapshot(anchor));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(messages.length, 0);
});

test("suspended cleanup cannot accept a late read, deletion or Undo before the timeout callback runs", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const phase of ["read", "delete", "reconcile", "undo"]) {
    let reads = 0, writes = 0;
    const messages = [];
    const success = await rollbackAnchor({
      context, token: "synthetic", anchor, remoteWriteAttempted: phase !== "undo", deadlineAt: Date.now() + 1000,
      chromeApi: { tabs: { async sendMessage(_id, message) {
        messages.push(message.type);
        if (phase === "undo") t.mock.timers.tick(1000);
        return { ok: true, removed: true };
      } } },
      getDocument: async () => {
        reads++;
        if (phase === "undo") return snapshot("");
        if (phase === "read" || reads > 1) {
          t.mock.timers.tick(1000);
          return snapshot("");
        }
        return snapshot(anchor);
      },
      batchUpdate: async () => {
        writes++;
        if (phase === "reconcile") throw new Error("response lost");
        t.mock.timers.tick(1000);
      },
    });
    assert.equal(success, false, phase);
    assert.equal(reads, phase === "reconcile" ? 2 : 1);
    assert.equal(writes, ["delete", "reconcile"].includes(phase) ? 1 : 0);
    assert.deepEqual(messages, phase === "read" ? [] : [phase === "undo" ? "kosaji.rollbackAnchor" : "kosaji.anchorWriteStarted"]);
  }
});

test("contradictory editor replies neither authorize writes nor confirm local Undo", async () => {
  for (const response of [{ ok: true, code: "ANCHOR_EXPIRED" }, { ok: true, error: "failed" }, { ok: "true" }]) {
    const chromeApi = { tabs: { sendMessage: async () => ({ ...response, removed: true }) } };
    await assert.rejects(markAnchorWriteStarted(chromeApi, context, anchor), { code: "ANCHOR_EXPIRED" });
    const removed = await rollbackAnchor({
      context, chromeApi, token: "synthetic", anchor, remoteWriteAttempted: false,
      getDocument: async () => snapshot(""),
      batchUpdate: async () => assert.fail("no delete is needed"),
    });
    assert.equal(removed, false);
  }
});

test("anchor handshakes stop waiting on cancellation and an unavailable commit acknowledgement", async () => {
  const chromeApi = { tabs: { sendMessage: () => new Promise(() => {}) } };
  const controller = new AbortController();
  const pending = markAnchorWriteStarted(chromeApi, context, anchor, { deadlineAt: Date.now() + 1000, signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { code: "CANCELLED" });
  await commitAnchor(chromeApi, context, anchor, { deadlineAt: Date.now() + 15 });
  await assert.rejects(markAnchorWriteStarted({ tabs: { sendMessage: async () => ({ ok: false }) } }, context, anchor), { code: "ANCHOR_EXPIRED" });
});
