import assert from "node:assert/strict";
import test from "node:test";
import { createBoundedSerialQueue } from "../packages/bridge/src/request-queue.js";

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
