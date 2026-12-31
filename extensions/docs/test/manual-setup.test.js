import test from "node:test";
import assert from "node:assert/strict";
import { manualSetup, verifyManualRuntime } from "../packages/bridge/src/manual-setup.js";

const identity = "abcdefghijklmnopabcdefghijklmnop";
function officialRuntime(overrides = {}) {
  return { platform: "darwin", architecture: "arm64", version: "22.13.0", runtime: "/synthetic/node",
    spawnSync: (command) => command.endsWith("codesign")
      ? { status: 0 }
      : { status: 0, stdout: "node:\n\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0)\n" },
    ...overrides };
}

test("manual setup accepts supported official runtime without signing or modifying it", () => {
  const calls = [];
  const fixture = officialRuntime();
  assert.deepEqual(verifyManualRuntime({ ...fixture, spawnSync: (...args) => {
    calls.push(args); return fixture.spawnSync(...args);
  } }), { version: "22.13.0", architecture: "arm64" });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0][1].slice(0, 3), ["--verify", "--strict", "-R"]);
  assert.match(calls[0][1][3], /^=anchor apple generic/);
  assert.match(calls[0][1][3], /HX7739G8FX/);
  assert.equal(calls[0][1].includes("--sign"), false);
  assert.deepEqual(verifyManualRuntime(officialRuntime({ architecture: "x64", version: "24.0.0" })), { version: "24.0.0", architecture: "x64" });
});

test("manual runtime fails closed for unsupported or modified binaries", () => {
  for (const overrides of [
    { platform: "linux" }, { architecture: "ia32" },
    { version: "20.19.0" }, { version: "22.12.9" }, { version: "invalid" },
    { spawnSync: () => ({ status: 1, stderr: "private path details" }) },
    { spawnSync: command => command.endsWith("codesign") ? { status: 0 } : { status: 0, stdout: "node:\n\t/non-system/library.dylib (compatibility version 1.0.0)" } },
    { spawnSync: command => command.endsWith("codesign") ? { status: 0 } : { status: null, stdout: "" } },
  ]) assert.throws(() => verifyManualRuntime(officialRuntime(overrides)), error => !error.message.includes("private path"));
});

test("invalid setup arguments and failed preflight never install or access credentials", () => {
  const forbidden = () => { assert.fail("No installation side effect is allowed"); };
  for (const args of [null, [], ["unknown"], ["install"], ["install", "invalid"], ["install", identity, "extra"], ["uninstall", "extra"]]) {
    assert.throws(() => manualSetup(args, { verifyRuntime: forbidden, install: forbidden, uninstall: forbidden, readConfig: forbidden }));
  }
  assert.throws(() => manualSetup(["install", identity], {
    verifyRuntime: () => { throw new Error("Rejected runtime"); }, install: forbidden,
  }), /Rejected runtime/);
});

test("manual setup delegates only explicit commands and prints a private stdio configuration", () => {
  const calls = [];
  const options = {
    verifyRuntime: () => ({ version: "22.13.0", architecture: "arm64" }),
    install: id => { calls.push(["install", id]); return { installedVersion: "0.2.11" }; },
    uninstall: () => calls.push(["uninstall"]),
    readConfig: () => ({ nodePath: "/synthetic/bin/node", companionPath: "/synthetic/companion", capabilities: ["ai-panel-v1"] }),
  };
  assert.match(manualSetup(["check"], options), /No installation changes/);
  assert.deepEqual(calls, []);
  assert.match(manualSetup(["install", identity], options), /0.2.11 installed/);
  const config = JSON.parse(manualSetup(["mcp-config"], options));
  assert.equal(config.mcpServers["kosaji-docs"].command, "/synthetic/bin/node");
  assert.deepEqual(config.mcpServers["kosaji-docs"].args, ["/synthetic/companion/packages/mcp/src/server.js"]);
  const ai = client => manualSetup(["ai-config", client], options);
  assert.throws(() => ai("other"), /Usage/);
  assert.throws(() => manualSetup(["ai-config", "codex"], { ...options, readConfig: () =>
    ({ ...options.readConfig(), capabilities: ["reference-panel-v1"] }) }), /updated companion/);
  assert.equal(ai("codex"), '[mcp_servers.kosaji-cite-ai]\ncommand = "/synthetic/bin/node"\nargs = ["/synthetic/companion/packages/mcp/src/server.js","--ai-only"]');
  const connection = JSON.parse(ai("claude")).mcpServers["kosaji-cite-ai"];
  assert.deepEqual(connection.args, [...config.mcpServers["kosaji-docs"].args, "--ai-only"]);
  assert.deepEqual(JSON.parse(ai("vscode")).servers["kosaji-cite-ai"], { type: "stdio", ...connection });
  assert.deepEqual(JSON.parse(ai("copilot")).mcpServers["kosaji-cite-ai"], { ...connection,
    type: "local", tools: ["kosaji_docs_ai_request", "kosaji_docs_ai_reply"] });
  assert.match(manualSetup(["uninstall"], options), /were not removed/);
  assert.deepEqual(calls, [["install", identity], ["uninstall"]]);
});
