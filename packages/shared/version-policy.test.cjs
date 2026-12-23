"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { execFileSync } = require("node:child_process");
const { checkVersion } = require("./version-policy.cjs");

test("ordinary validation accepts post-release development; release validation still rejects reused versions", () => {
  const root = mkdtempSync(join(tmpdir(), "kosaji-version-policy-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  const metadata = (version, manifestVersion = version) => {
    writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
    writeFileSync(join(root, "manifest.json"), JSON.stringify({ version: manifestVersion }));
  };
  try {
    git("init", "--initial-branch=main");
    git("config", "user.name", "Kosaji"); git("config", "user.email", "test@example.invalid");
    git("config", "commit.gpgSign", "false"); mkdirSync(join(root, "empty-hooks"));
    git("config", "core.hooksPath", join(root, "empty-hooks"));
    metadata("1.0.0"); git("add", "."); git("commit", "-m", "Initial synthetic release"); git("tag", "v1.0.0");
    assert.equal(checkVersion(root, { release: true }), "1.0.0");
    writeFileSync(join(root, "development.txt"), "synthetic change"); git("add", "."); git("commit", "-m", "Develop after release");
    assert.equal(checkVersion(root), "1.0.0");
    assert.throws(() => checkVersion(root, { release: true }), /must be newer/);
    metadata("1.0.1"); assert.equal(checkVersion(root, { release: true }), "1.0.1");
    assert.throws(() => checkVersion(root, { productVersion: "1.0.0" }), /mismatch/);
    metadata("1.0.1", "1.0.0"); assert.throws(() => checkVersion(root), /mismatch/);
    metadata("invalid"); assert.throws(() => checkVersion(root), /Invalid/);
    metadata("0.9.9"); assert.throws(() => checkVersion(root, { release: true }), /must be newer/);
    metadata("1.0.2");
    const shallow = join(root, "shallow");
    git("clone", "--depth=1", `file://${root}`, shallow);
    assert.throws(() => checkVersion(shallow, { release: true }), /complete Git history/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
