import test from "node:test";
import assert from "node:assert/strict";
import { CitationTransaction } from "../packages/core/src/index.js";

test("releases after execution failure", async () => {
  const calls = [];
  const transaction = new CitationTransaction("failure");
  await assert.rejects(transaction.run({
    prepare: async () => "prepared",
    execute: async () => { throw new Error("forced"); },
    release: async () => calls.push("release"),
  }), /forced/);
  assert.equal(transaction.state, "failed");
  assert.deepEqual(calls, ["release"]);
});

test("cancellation releases and reaches a terminal state", async () => {
  const calls = [];
  const transaction = new CitationTransaction("cancel");
  await assert.rejects(transaction.run({
    prepare: async () => "prepared",
    execute: async () => "unused",
    release: async () => calls.push("release"),
  }, { aborted: true }), { code: "CANCELLED" });
  assert.equal(transaction.state, "cancelled");
  assert.deepEqual(calls, ["release"]);
});

test("persists a pre-execution intent before invoking the extension", async () => {
  const calls = [];
  const transaction = new CitationTransaction("intent");
  const result = await transaction.run({
    prepare: async () => (calls.push("prepare"), "prepared"),
    beforeExecute: async (value) => calls.push(`intent:${value}`),
    execute: async (value) => (calls.push(`execute:${value}`), "result"),
    commit: async () => calls.push("commit"),
    release: async () => calls.push("release"),
  });
  assert.equal(result, "result");
  assert.equal(transaction.state, "completed");
  assert.deepEqual(calls, ["prepare", "intent:prepared", "execute:prepared", "commit"]);
});

test("never executes if persisting the pre-execution intent fails", async () => {
  const calls = [];
  const transaction = new CitationTransaction("intent-failure");
  await assert.rejects(transaction.run({
    prepare: async () => "prepared",
    beforeExecute: async () => { throw new Error("disk full"); },
    execute: async () => calls.push("execute"),
  }), /disk full/);
  assert.deepEqual(calls, []);
  assert.equal(transaction.state, "failed");
});

test("preserves the original operation error when release also fails", async () => {
  const transaction = new CitationTransaction("release-failure");
  await assert.rejects(transaction.run({
    prepare: async () => "prepared",
    execute: async () => { throw new Error("original failure"); },
    release: async () => { throw new Error("cleanup failure"); },
  }), /original failure/);
  assert.equal(transaction.state, "failed");
});
