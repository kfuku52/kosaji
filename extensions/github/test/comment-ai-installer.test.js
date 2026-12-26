"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { frame } = require("../prototype/ai-reply/github-host.cjs");
const { install, verify } = require("../prototype/ai-reply/install-github-host.cjs");

const extensionId = "b".repeat(32);

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-repo-setup-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const registration = install({ extensionId, home, platform: "darwin", executables: { codex: "/nonexistent/cli" } });
  const directory = path.dirname(JSON.parse(fs.readFileSync(registration, "utf8")).path);
  return { home, registration, directory };
}

test("installation verification requires a complete, unambiguous Comment AI status frame", async t => {
  const { registration, directory } = fixture(t);
  // A missing CLI is a valid response from a working helper.
  await verify(registration, extensionId);
  const probe = bytes => {
    fs.writeFileSync(path.join(directory, "github-host.cjs"),
      `process.stdin.once("data", () => process.stdout.write(Buffer.from("${bytes.toString("base64")}", "base64")));\n`);
    return verify(registration, extensionId);
  };
  const success = { version: 1, ok: true };
  await probe(frame(success));
  const short = frame(success);
  short.writeUInt32LE(short.length - 5);
  const oversized = frame(success);
  oversized.writeUInt32LE(0xffffffff);
  const badEncoding = frame({ ...success, value: "marker" });
  badEncoding[badEncoding.indexOf("marker")] = 0xff;
  for (const bytes of [
    short, oversized, badEncoding, Buffer.concat([frame(success), Buffer.from(" ")]),
    frame({ version: 1, ok: "true" }), frame({ version: 1, error: "cli_missing" }),
    frame({ ...success, error: "timeout" }), frame({ ...success, body: "not a status" })
  ]) {
    await assert.rejects(probe(bytes), /installed GitHub helper did not respond/);
  }
});
