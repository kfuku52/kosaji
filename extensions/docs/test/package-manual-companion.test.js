import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { spawnSync } from "node:child_process";
import { packageManualCompanion } from "../scripts/package-manual-companion.js";
import { PRODUCT_VERSION } from "../packages/core/src/version.js";


test("manual companion ZIP is reproducible, source-only, self-describing and independently runnable", t => {
  const directory = mkdtempSync(join(tmpdir(), "fdd-manual-package-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const archive = packageManualCompanion(join(directory, "one"));
  assert.equal(basename(archive), `kosaji-cite-companion-macos-manual-${PRODUCT_VERSION}.zip`);
  assert.equal(spawnSync("unzip", ["-tq", archive]).status, 0);
  assert.throws(() => packageManualCompanion(join(directory, "one")), /already exists/);
  const second = packageManualCompanion(join(directory, "two"));
  const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");
  assert.equal(hash(archive), hash(second));
  const listing = spawnSync("unzip", ["-Z1", archive], { encoding: "utf8" });
  assert.equal(listing.status, 0);
  const entries = listing.stdout.trim().split("\n");
  assert.ok(entries.every(path => path.startsWith("Kosaji Cite Manual Companion/")));
  assert.ok(entries.every(path => /\.(?:js|mjs|json|md)$|\/LICENSE$/.test(path)));
  assert.ok(entries.some(path => path.endsWith("/Setup.mjs")));
  assert.ok(entries.some(path => path.endsWith("/AI_PANEL.ja.md")));
  for (const name of ["ai-jobs", "ai-cli", "ai-review", "ai-search"]) {
    assert.ok(entries.some(path => path.endsWith("/" + name + ".js")));
  }
  assert.doesNotMatch(listing.stdout, /node_modules|\.command|Resources\/node\n|\.p12|\.pem|\.DS_Store/);
  const extracted = spawnSync("unzip", ["-q", archive, "-d", join(directory, "unpacked")], { encoding: "utf8" });
  assert.equal(extracted.status, 0);
  const bundle = join(directory, "unpacked", "Kosaji Cite Manual Companion");
  const README = readFileSync(join(bundle, "README.md"), "utf8");
  assert.match(README, /Kosaji Cite/);
  assert.match(README, /手順/);
  for (const phrase of ["node Setup.mjs check", "node Setup.mjs install EXTENSION_ID", "node Setup.mjs mcp-config", "node Setup.mjs uninstall", "nodejs.org", "do not", "日本語"]) {
    assert.ok(README.toLowerCase().includes(phrase.toLowerCase()));
  }
  assert.doesNotMatch(README, /xattr\s+-|spctl\s+--(?:master|global)-disable|curl[^\n]+\|\s*(?:sh|bash)/);
  const invalid = spawnSync(process.execPath, [join(bundle, "Setup.mjs"), "install", "invalid"], { cwd: directory, encoding: "utf8" });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /Usage:/);
  const metadata = JSON.parse(readFileSync(join(bundle, "Resources", "package.json"), "utf8"));
  assert.equal(metadata.version, PRODUCT_VERSION);
  assert.equal(metadata.dependencies, undefined);
});
