const { runSource } = require("../../../packages/shared/vm-source.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.resolve(__dirname, "../src/download-permission.js"),
  "utf8"
);

function loadApi(results = {}) {
  const calls = [];
  let granted = results.contains === true;
  const context = {
    setTimeout, clearTimeout,
    chrome: {
      permissions: {
        contains(details, callback) {
          calls.push(["contains", details]);
          callback(granted);
        },
        request(details, callback) {
          calls.push(["request", details]);
          granted = results.request === true;
          callback(granted);
        },
        remove(details, callback) {
          calls.push(["remove", details]);
          if (results.remove === true) {
            granted = false;
          }
          callback(results.remove === true);
        }
      },
      runtime: { lastError: results.runtimeError || null }
    }
  };
  vm.createContext(context);
  runSource("src/download-permission.js", context);
  return { api: context.KosajiGithubDownloadPermission, calls, permissions: context.chrome.permissions, chrome: context.chrome };
}

test("download permission is requested only through the declared optional capability", () => {
  const runtime = loadApi({ contains: true, request: true, remove: true });
  const outcomes = [];

  runtime.api.contains((value) => outcomes.push(value));
  runtime.api.request((value) => outcomes.push(value));
  runtime.api.remove((value) => outcomes.push(value));

  assert.deepEqual(outcomes, [true, true, true]);
  assert.deepEqual(
    runtime.calls.map(([method]) => method),
    ["contains", "request", "remove", "contains"]
  );
  for (const [, details] of runtime.calls) {
    assert.deepEqual(Array.from(details.permissions), ["downloads"]);
  }
});

test("permission API failures are reported without throwing", () => {
  const runtime = loadApi({ request: true, runtimeError: { message: "blocked" } });
  let granted = true;

  runtime.api.request((value) => {
    granted = value;
  });

  assert.equal(granted, false);
});

test("removal succeeds only when Chrome confirms downloads are no longer permitted", () => {
  for (const result of [undefined, null, 0, "false", true, false]) {
    const runtime = loadApi({ remove: true, contains: true });
    runtime.permissions.contains = (_, callback) => callback(result);
    let removed;
    runtime.api.remove(value => { removed = value; });
    assert.equal(removed, result === false);
  }
});

test("the attachment setting and optional permission must both be readable", () => {
  const { api, chrome } = loadApi();
  const key = "attachment";
  const read = () => {
    const results = [];
    api.readState(key, value => results.push(value));
    assert.equal(results.length, 1);
    return results[0];
  };
  for (const result of [null, [], "bad", undefined, { attachment: 1 }]) {
    chrome.storage = { local: { get(_key, done) { done(result); } } };
    assert.equal(read(), null);
  }
  chrome.storage.local.get = () => { throw new Error("unavailable"); };
  assert.equal(read(), null);
  chrome.storage.local.get = (_key, done) => done({});
  assert.equal(read().granted, false);
  chrome.storage.local.get = (_key, done) => done({ attachment: true });
  chrome.permissions.contains = (_details, done) => done(true);
  assert.equal(read().local.attachment, true);
  assert.equal(read().granted, true);
  for (const result of [null, undefined, 0, "true"]) {
    chrome.permissions.contains = (_details, done) => done(result);
    assert.equal(read(), null);
  }
  chrome.permissions.contains = () => { throw new Error("unavailable"); };
  assert.equal(read(), null);
  chrome.runtime.lastError = { message: "read failed" };
  assert.equal(read(), null);
});

test("a permission callback followed by an API error cannot trigger duplicate writes", () => {
  const { api, permissions } = loadApi();
  for (const method of ["request", "remove", "contains"]) {
    const original = permissions[method];
    permissions[method] = (_details, callback) => { callback(true); throw new Error("late failure"); };
    const outcomes = [];
    api[method](result => outcomes.push(result));
    assert.deepEqual(outcomes, [true]);
    permissions[method] = original;
  }
});
