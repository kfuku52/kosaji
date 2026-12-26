"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

function registerReleasePackageTests(root, { packageExtension, releaseEpochSeconds }) {
  test("release timestamps accept only integer seconds from the ZIP era", () => {
    assert.equal(releaseEpochSeconds(root, { SOURCE_DATE_EPOCH: "315532800" }), 315532800);
    for (const value of ["315532799", "1800000000.5", "invalid"]) {
      assert.throws(() => releaseEpochSeconds(root, { SOURCE_DATE_EPOCH: value }), /SOURCE_DATE_EPOCH/);
    }
  });

  test("release package is byte-for-byte reproducible for the same source and timestamp", (t) => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-zip-"));
    t.after(() => fs.rmSync(dist, { recursive: true, force: true }));
    // A commit in another product can advance HEAD between the two builds.
    const previous = process.env.SOURCE_DATE_EPOCH;
    process.env.SOURCE_DATE_EPOCH = String(releaseEpochSeconds(root));
    t.after(() => {
      if (previous === undefined) delete process.env.SOURCE_DATE_EPOCH;
      else process.env.SOURCE_DATE_EPOCH = previous;
    });
    const first = fs.readFileSync(packageExtension(dist));
    const second = fs.readFileSync(packageExtension(dist));
    // Avoid formatting a diff of hundreds of thousands of bytes on failure.
    assert.ok(first.equals(second), "Release ZIPs differ for identical inputs");
  });
}

module.exports = { registerReleasePackageTests };
