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
  return { api: context.KosajiGithubDownloadPermission, calls, permissions: context.chrome.permissions };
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
