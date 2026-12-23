"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const scripts = ["test-settings.js", "test-account-context.js", "test-content.js", "test-options.js"];

for (const script of scripts) {
  test(`copy rules: ${script.replace(/^test-|\.js$/g, "")}`, () => {
    const result = spawnSync(process.execPath, [path.join(root, "test", "copy-rules", script)], {
      cwd: root,
      encoding: "utf8"
    });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  });
}
