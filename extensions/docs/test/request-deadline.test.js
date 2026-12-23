import test from "node:test";
import assert from "node:assert/strict";
import { OPERATION_TIMEOUT_MS, ZOTERO_CITING_TIMEOUT_MS, validateDeadline, withinDeadline } from "../packages/core/src/request-deadline.js";

test("long Zotero sessions fit within a bounded overall request deadline", () => {
  const now = Date.now();
  assert.equal(ZOTERO_CITING_TIMEOUT_MS, 300_000);
  assert.equal(OPERATION_TIMEOUT_MS, 330_000);
  assert.equal(validateDeadline(now + OPERATION_TIMEOUT_MS, now), now + OPERATION_TIMEOUT_MS);
  assert.throws(() => validateDeadline(now + OPERATION_TIMEOUT_MS + 1, now), { code: "INVALID_DEADLINE" });
});

test("deadline wrapper stops waiting for unresponsive browser callbacks", async () => {
  await assert.rejects(withinDeadline(() => new Promise(() => {}), { deadlineAt: Date.now() + 15 }), { code: "REQUEST_EXPIRED" });
  const controller = new AbortController();
  const pending = withinDeadline(() => new Promise(() => {}), { deadlineAt: Date.now() + 1000, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { code: "CANCELLED" });
  await assert.rejects(withinDeadline(() => assert.fail("aborted action must not start"), { deadlineAt: Date.now() + 1000, signal: controller.signal }), { code: "CANCELLED" });
  assert.equal(await withinDeadline(async () => "ready", { deadlineAt: Date.now() + 1000 }), "ready");
});
