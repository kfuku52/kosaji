"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const workflow = fs.readFileSync(
  path.resolve(__dirname, "../../../.github/workflows/validate.yml"),
  "utf8"
);

test("full validation retains Calendar source and development build checks", () => {
  assert.match(workflow, /push:\n\s+branches:\n\s+- main/u);
  assert.match(workflow, /run: npm run validate/u);
  assert.match(workflow, /run: npm run build/u);
  assert.match(workflow, /node-version-file: \.node-version/u);
});

test("every third-party validation action is pinned to a full commit SHA", () => {
  const actions = [...workflow.matchAll(/^\s+(?:-\s+)?uses:\s+([^\s#]+)/gmu)]
    .map((match) => match[1]);
  assert.ok(actions.length > 0);
  for (const action of actions) {
    assert.match(action, /^[^@\s]+@[0-9a-f]{40}$/u);
  }
});
