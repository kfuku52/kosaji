import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import test from "node:test";
import { createRequestDispatcher } from "../packages/bridge/src/request-dispatcher.js";
import { createBoundedQueue, createBoundedSerialQueue } from "../packages/bridge/src/request-queue.js";

test("serializes tasks and rejects work above the pending limit", async () => {
  const queue = createBoundedSerialQueue(2);
  const events = [];
  let releaseFirst;
  const first = queue.enqueue(async () => {
    events.push("first-start");
    await new Promise((resolve) => { releaseFirst = resolve; });
    events.push("first-end");
  });
  const second = queue.enqueue(async () => events.push("second"));

  assert.equal(queue.pending, 2);
  assert.throws(() => queue.enqueue(async () => undefined), (error) => error?.code === "BRIDGE_BUSY");
  await new Promise((resolve) => setImmediate(resolve));
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(events, ["first-start", "first-end", "second"]);
  assert.equal(queue.pending, 0);
});

test("cancellation releases only waiting slots and preserves FIFO order through cleanup", async () => {
  const queue = createBoundedSerialQueue(3);
  const gate = Promise.withResolvers();
  const events = [];
  const active = new AbortController();
  const waiting = new AbortController();
  const first = queue.enqueue(async () => {
    events.push("first");
    await gate.promise;
    events.push("cleanup");
    throw new Error("failed task");
  }, active.signal);
  const cancelled = queue.enqueue(() => events.push("cancelled"), waiting.signal);
  const second = queue.enqueue(() => events.push("second"));
  await Promise.resolve();
  assert.deepEqual(events, ["first"]);
  assert.equal(getEventListeners(active.signal, "abort").length, 0);
  active.abort();
  assert.equal(queue.pending, 3);
  waiting.abort();
  assert.equal(queue.pending, 2);
  const third = queue.enqueue(() => events.push("third"));
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.deepEqual(events, ["first"]);
  gate.resolve();
  await Promise.all([first, second, third]);
  assert.deepEqual(events, ["first", "cleanup", "second", "third"]);
  assert.equal(queue.pending, 0);
  await assert.rejects(queue.enqueue(() => events.push("late"), waiting.signal), { name: "AbortError" });
  assert.equal(queue.pending, 0);
  assert.throws(() => queue.enqueue(null), TypeError);
  assert.throws(() => createBoundedSerialQueue(0), TypeError);
  for (const n of [0, 1.5, 5]) assert.throws(() => createBoundedQueue(4, n), TypeError);
});

function client() {
  return Object.assign(new EventEmitter(), {
    responses: [],
    send(message) { this.responses.push(message); },
    destroy() { this.closed = true; this.emit("close"); },
  });
}

test("only independent evidence reads overlap, without blocking job control or document writes", async () => {
  const calls = [], gates = Array.from({ length: 4 }, () => Promise.withResolvers());
  const dispatch = createRequestDispatcher(async (method, { index }) => {
    calls.push([method, index]);
    if (method === "aiEvidence") await gates[index].promise;
    return { index };
  });
  const panel = client();
  const send = (method, index) => dispatch(panel, {
    id: String(index), method, params: { index }, deadlineAt: Date.now() + 5000,
  }, panel);
  const reads = gates.map((_, i) => send("aiEvidence", i));
  await Promise.resolve();
  assert.deepEqual(calls, [0, 1, 2].map(i => ["aiEvidence", i]));
  await Promise.all([send("aiCancel", 4), send("aiSearch", 5), send("apply", 6)]);
  assert.equal(calls.length, 6);
  gates[1].resolve();
  await reads[1];
  assert.deepEqual(calls.at(-1), ["aiEvidence", 3]);
  for (const gate of gates) gate.resolve();
  await Promise.all(reads);
  assert.equal(panel.listenerCount("close"), 0);
  assert.equal(panel.responses.length, 7);
  assert.ok(panel.responses.every(msg => msg.response.ok));
});

test("disconnect before the first turn and failed responses leave the dispatcher usable", async () => {
  const queue = createBoundedSerialQueue(1);
  const calls = [];
  const dispatch = createRequestDispatcher((method) => calls.push(method), { queue });
  const request = { id: "one", method: "previewCitation", deadlineAt: Date.now() + 5000 };
  const gone = client();
  const early = dispatch(gone, request);
  gone.destroy();
  assert.equal(queue.pending, 0);
  await early;
  await dispatch(gone, request);
  assert.deepEqual(calls, []);
  const broken = client();
  broken.send = () => { throw new Error("disconnected"); };
  await dispatch(broken, request);
  assert.equal(broken.closed, true);
  const live = client();
  await dispatch(live, request);
  assert.equal(live.responses[0].ok, true);
  assert.deepEqual(calls, ["previewCitation", "previewCitation"]);
  assert.equal(queue.pending, 0);
});

test("closed and expired clients free bridge capacity during an interactive write", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100 });
  const queue = createBoundedSerialQueue(2);
  const gate = Promise.withResolvers();
  const calls = [];
  const dispatch = createRequestDispatcher(async (method) => {
    calls.push(method);
    await gate.promise;
    return { done: true };
  }, { queue });
  const send = (channel, method, deadlineAt = 1000) => dispatch(channel, { method, id: method, deadlineAt });
  const first = send(client(), "insertCitation");
  await Promise.resolve();
  const closed = client();
  const abandoned = send(closed, "refreshCitations");
  const overflow = client();
  await send(overflow, "previewCitation");
  assert.equal(overflow.responses[0].error.code, "BRIDGE_BUSY");
  assert.equal(overflow.listenerCount("close"), 0);
  closed.destroy();
  assert.equal(queue.pending, 1);
  await abandoned;
  assert.deepEqual(closed.responses, []);
  const expired = client();
  const timedOut = send(expired, "insertBibliography", 130);
  t.mock.timers.tick(30);
  assert.equal(queue.pending, 1);
  await timedOut;
  assert.equal(expired.responses[0].error.code, "REQUEST_EXPIRED");
  assert.equal(expired.listenerCount("close"), 0);
  const next = client();
  const live = send(next, "previewCitation");
  assert.deepEqual(calls, ["insertCitation"]);
  gate.resolve();
  await Promise.all([first, live]);
  assert.deepEqual(calls, ["insertCitation", "previewCitation"]);
  assert.deepEqual(next.responses, [{ id: "previewCitation", ok: true, result: { done: true } }]);
  assert.equal(next.listenerCount("close"), 0);
  assert.equal(queue.pending, 0);
});
