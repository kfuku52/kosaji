import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { install } from "../packages/bridge/src/install.js";
import { PRODUCT_VERSION } from "../packages/core/src/version.js";

test("installs into an isolated home, preserves launcher quoting, and replaces an earlier install", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "fdd-install-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const homeDirectory = join(directory, "fixture's home & test");
  const paths = { companion: join(homeDirectory, "companion", PRODUCT_VERSION), node: join(homeDirectory, "bin/node"),
    nativeHostLauncher: join(homeDirectory, "bin/native-host"), launchAgent: join(homeDirectory, "LaunchAgents/bridge.plist") };
  mkdirSync(homeDirectory, { recursive: true });
  const nodePath = join(homeDirectory, "synthetic-node"); writeFileSync(nodePath, "synthetic fixture, never executed");
  const launches = [], configurations = [];
  let capabilities = 0;
  const options = { homeDirectory, paths, nodePath, platform: "darwin", ensureCapability: () => { capabilities += 1; },
    writeConfig: (...args) => configurations.push(args), spawnSync: (...args) => { launches.push(args); return { status: 0 }; } };
  assert.equal(install("abcdefghijklmnopabcdefghijklmnop", options).installedVersion, PRODUCT_VERSION);
  install("abcdefghijklmnopabcdefghijklmnop", options);
  assert.equal(capabilities, 2);
  assert.equal(launches.filter(([, args]) => args[0] === "bootstrap").length, 2);
  assert.equal(configurations[0][1].companionPath, paths.companion);
  assert.equal(statSync(paths.node).mode & 0o777, 0o700);
  const launcher = readFileSync(paths.nativeHostLauncher, "utf8");
  assert.ok(launcher.includes("'\\''"));
  assert.ok(readFileSync(paths.launchAgent, "utf8").includes("&amp;"));
  assert.ok(readFileSync(join(paths.companion, "packages/bridge/src/daemon.js"), "utf8").includes("startBridge"));
  assert.throws(() => install("invalid", options), /valid Chrome extension ID/);
  assert.equal(capabilities, 2);
  assert.throws(() => install("abcdefghijklmnopabcdefghijklmnop", { ...options, spawnSync: () => ({ status: 1 }) }), /Could not start/);
});
