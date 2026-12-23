"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), os = require("node:os"), { spawnSync } = require("node:child_process");
const { packageHelper } = require("../scripts/package-mac-helper.cjs"), { assertSafeReleaseFiles } = require("../scripts/check-package-safety.js");
test("Mac helper archive installs from its own sources and excludes all runtime configuration/state/credentials", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kosaji-helper-test-")); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // Package a disposable source checkout; never replace a reviewed dist ZIP.
  for (const name of ["src", "prototype", "package.json", "LICENSE", "PRIVACY.md"]) fs.cpSync(path.resolve(__dirname, "..", name), path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, "prototype/ai-reply/config.json"), '{"secret":"DO_NOT_PACKAGE"}');
  fs.writeFileSync(path.join(root, "prototype/ai-reply/calendar/local-notes.cjs"), "// private local notes");
  const file = packageHelper(root), listed = spawnSync("unzip", ["-Z1", file], { encoding: "utf8" }); assert.equal(listed.status, 0);
  assert.match(listed.stdout, /prototype\/ai-reply\/calendar\/service.cjs/); assert.match(listed.stdout, /prototype\/ai-reply\/extension\/calendar-shared.js/); assert.doesNotMatch(listed.stdout, /config.json|local-notes|state.db|encrypted|node_modules|test\//);
  const original = fs.readFileSync(file);
  const oldPath = process.env.PATH;
  try {
    process.env.PATH = root;
    assert.throws(() => packageHelper(root), { code: "ENOENT" });
  } finally {
    process.env.PATH = oldPath;
  }
  assert.deepEqual(fs.readFileSync(file), original);
  const unpack = path.join(root, "unpacked"); fs.mkdirSync(unpack); assert.equal(spawnSync("unzip", ["-q", file, "-d", unpack]).status, 0);
  const result = spawnSync(process.execPath, ["-e", "require('./prototype/ai-reply/install-host.cjs').install({extensionId:'a'.repeat(32),home:process.argv[1],platform:'darwin'})", path.join(root, "home")], { cwd: unpack, encoding: "utf8" }); assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.existsSync(path.join(root, "home/Library/Application Support/Kosaji/ReplyDraft/calendar/service.cjs")));
  fs.writeFileSync(path.join(root, "leak.cjs"), "const key='-----BEGIN PRIVATE KEY-----';"); assert.throws(() => assertSafeReleaseFiles(root, ["leak.cjs"]), /private key/);
});
