"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const api = require("./github-protocol.cjs");
const extensionIdPattern = /^[a-p]{32}$/;
const quote = value => "'" + value.replace(/'/g, "'\\''") + "'";

function install({ extensionId, home = os.homedir(), node = process.execPath, executables = {}, platform = process.platform }) {
  if (platform !== "darwin") throw new Error("The GitHub comment helper requires macOS.");
  if (!extensionIdPattern.test(extensionId)) throw new Error("Use the extension ID shown in Kosaji’s Comment AI settings.");
  if (!path.isAbsolute(node) || Object.entries(executables).some(([provider, binary]) =>
    !api.PROVIDERS.includes(provider) || typeof binary !== "string" || !path.isAbsolute(binary))) {
    throw new Error("Use an absolute path for each CLI override.");
  }

  const root = path.join(home, "Library/Application Support");
  const directory = path.join(root, "Kosaji/GitHubCommentAi");
  const hosts = path.join(root, "Google/Chrome/NativeMessagingHosts");
  fs.mkdirSync(path.join(directory, "native"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(hosts, { recursive: true });
  const config = path.join(directory, "config.json");
  const previous = fs.existsSync(config) ? JSON.parse(fs.readFileSync(config, "utf8")) : {};
  const extensionIds = [...new Set([...(previous.extensionIds || []).filter(id => extensionIdPattern.test(id)), extensionId])];

  fs.copyFileSync(path.join(__dirname, "github-host.cjs"), path.join(directory, "github-host.cjs"));
  fs.copyFileSync(path.join(__dirname, "native/text-cli.cjs"), path.join(directory, "native/text-cli.cjs"));
  fs.copyFileSync(path.join(__dirname, "../../src/comment-ai/shared.js"), path.join(directory, "github-protocol.cjs"));
  fs.writeFileSync(config, JSON.stringify({ extensionIds, executables: { ...previous.executables, ...executables } }), { mode: 0o600 });
  const launcher = path.join(directory, "launch.sh");
  fs.writeFileSync(launcher, `#!/bin/sh\nexec ${quote(node)} ${quote(path.join(directory, "github-host.cjs"))} "$@"\n`, { mode: 0o700 });
  fs.chmodSync(launcher, 0o700);
  const registration = path.join(hosts, `${api.HOST}.json`);
  fs.writeFileSync(registration, JSON.stringify({
    name: api.HOST, description: "Kosaji GitHub Issue comment helper", path: launcher, type: "stdio",
    allowed_origins: extensionIds.map(id => `chrome-extension://${id}/`)
  }));
  return registration;
}

function verify(registration, extensionId) {
  const { frame, decodeFrame } = require("./github-host.cjs");
  const manifest = JSON.parse(fs.readFileSync(registration, "utf8"));
  const origin = `chrome-extension://${extensionId}/`;
  if (manifest.name !== api.HOST || !Array.isArray(manifest.allowed_origins) || !manifest.allowed_origins.includes(origin)) {
    throw new Error("Extension ID is missing from the helper registration.");
  }
  // Like Chrome, keep stdin open until the helper returns its status frame.
  return new Promise((resolve, reject) => {
    const { spawn } = require("node:child_process");
    const child = spawn(manifest.path, [origin], { stdio: ["pipe", "pipe", "ignore"] });
    const failure = new Error("The installed GitHub helper did not respond. Check the Node.js runtime and extension ID.");
    let data = Buffer.alloc(0);
    function fail() {
      clearTimeout(timer);
      child.stdin.destroy();
      child.stdout.destroy();
      child.kill("SIGKILL");
      reject(failure);
    }
    const timer = setTimeout(fail, 8000);
    child.once("error", fail);
    child.stdin.on("error", () => {});
    child.stdout.once("error", fail);
    child.stdout.on("data", chunk => {
      if (data.length + chunk.length > api.MAX_BYTES + 4) { fail(); return; }
      data = Buffer.concat([data, chunk]);
      if (data.length < 4) return;
      const length = data.readUInt32LE();
      if (!length || length > api.MAX_BYTES || data.length > length + 4) { fail(); return; }
      if (data.length === length + 4) child.stdin.end();
    });
    child.once("close", code => {
      clearTimeout(timer);
      try {
        const result = decodeFrame(data);
        const valid = result.ok === true && !Object.hasOwn(result, "error") ||
          result.ok === false && result.error === "cli_missing";
        if (code === 0 && result.version === 1 && !Object.hasOwn(result, "body") && valid) { resolve(); return; }
      } catch { /* Return a fixed installation error. */ }
      reject(failure);
    });
    child.stdin.write(frame({ version: 1, type: "status", provider: "codex" }));
  });
}

module.exports = { install, verify };
if (require.main === module) {
  (async () => {
    const [, , extensionId, ...overrides] = process.argv;
    const executables = Object.fromEntries(overrides.map(override => {
      const separator = override.indexOf("=");
      return [override.slice(0, separator), override.slice(separator + 1)];
    }));
    const registration = install({ extensionId, executables });
    await verify(registration, extensionId);
    process.stdout.write("Installed and verified the Kosaji GitHub comment helper. Open the extension’s Comment AI settings to connect your CLI.\n");
  })().catch(error => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
