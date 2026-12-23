"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const guard = require("../src/storage-change-guard.js");

test("storage change guard routes clean and conflicting external changes", () => {
  let listener;
  let dirty = false;
  const events = [];
  assert.equal(guard.install({
    storage: { onChanged: { addListener(value) { listener = value; } } },
    isRelevant(changes, area) { return area === "sync" && Boolean(changes.settings); },
    hasLocalChanges() { return dirty; },
    onExternalChange() { events.push("external"); },
    onConflict() { events.push("conflict"); }
  }), true);

  listener({ settings: { newValue: {} } }, "sync");
  dirty = true;
  listener({ settings: { newValue: {} } }, "sync");
  listener({ other: { newValue: {} } }, "sync");
  assert.deepEqual(events, ["external", "conflict"]);
});
