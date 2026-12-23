"use strict";
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { spawnSync } = require("node:child_process");
const api = require("./extension/shared.js");
const quote = value => `'${value.replace(/'/g, "'\\''")}'`;
function install({ extensionId, home = os.homedir(), node = process.execPath, executables = {}, browser = "chrome", platform = process.platform }) {
  if (platform !== "darwin") throw new Error("The Kosaji Reply Draft helper supports macOS only.");
  if (!/^[a-p]{32}$/.test(extensionId || "")) throw new Error("Provide the 32-character extension ID shown in Kosaji's Reply Draft settings.");
  for (const file of Object.values(executables)) if (!path.isAbsolute(file)) throw new Error("CLI paths must be absolute.");
  const browserRoot = { chrome: "Google/Chrome", "chrome-for-testing": "Google/ChromeForTesting" }[browser];
  if (!browserRoot) throw new Error("Supported browsers: chrome, chrome-for-testing.");
  const directory = path.join(home, "Library/Application Support/Kosaji/ReplyDraft"), hostDirectory = path.join(home, "Library/Application Support", browserRoot, "NativeMessagingHosts");
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.mkdirSync(hostDirectory, { recursive: true });
  const configPath = path.join(directory, "config.json");
  let previous = {};
  if (fs.existsSync(configPath)) previous = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const ids = [...new Set([...(previous.extensionIds || []), extensionId])];
  fs.mkdirSync(path.join(directory, "native"), { recursive: true });
  fs.cpSync(path.join(__dirname, "native/text-cli.cjs"), path.join(directory, "native/text-cli.cjs"));
  fs.cpSync(path.join(__dirname, "gmail-attachments.cjs"), path.join(directory, "gmail-attachments.cjs"));
  fs.cpSync(path.join(__dirname, "github-reactions.cjs"), path.join(directory, "github-reactions.cjs"));
  fs.cpSync(path.join(__dirname, "zoom.cjs"), path.join(directory, "zoom.cjs"));
  fs.cpSync(path.join(__dirname, "calendar"), path.join(directory, "calendar"), { recursive: true });
  fs.mkdirSync(path.join(directory, "extension"), { recursive: true });
  fs.cpSync(path.join(__dirname, "../../src/reply-draft/shared.js"), path.join(directory, "extension/shared.js"));
  fs.cpSync(path.join(__dirname, "../../src/reply-draft/attachments.js"), path.join(directory, "extension/attachments.js"));
  fs.cpSync(path.join(__dirname, "../../src/calendar-registration/shared.js"), path.join(directory, "extension/calendar-shared.js"));
  fs.cpSync(path.join(__dirname, "../../src/github-reactions/shared.js"), path.join(directory, "extension/github-shared.js"));
  // Chrome's launcher may not inherit the installer's PATH.
  const gh = require("./github-reactions.cjs").findGh();
  fs.writeFileSync(configPath, `${JSON.stringify({ extensionIds: ids, executables: { ...(gh ? { gh } : {}), ...previous.executables, ...executables } }, null, 2)}\n`, { mode: 0o600 });
  fs.cpSync(path.join(__dirname, "native-host.cjs"), path.join(directory, "native-host.cjs"));
  const launcher = path.join(directory, "launch.sh");
  fs.writeFileSync(launcher, `#!/bin/sh\nexec ${quote(node)} ${quote(path.join(directory, "native-host.cjs"))} "$@"\n`, { mode: 0o700 });
  fs.chmodSync(launcher, 0o700);
  const manifestPath = path.join(hostDirectory, `${api.HOST}.json`);
  fs.writeFileSync(manifestPath, `${JSON.stringify({ name: api.HOST, description: "Kosaji local reply drafting helper", path: launcher, type: "stdio", allowed_origins: ids.map(id => `chrome-extension://${id}/`) }, null, 2)}\n`);
  return manifestPath;
}
function verifyHost(manifestPath, extensionId) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")), origin = `chrome-extension://${extensionId}/`;
  if (!/^[a-p]{32}$/.test(extensionId || "") || manifest.name !== api.HOST || !path.isAbsolute(manifest.path || "") || !manifest.allowed_origins?.includes(origin)) throw new Error("The Mac helper is not registered for this extension ID.");
  const request = Buffer.from(JSON.stringify({ version: 1, type: "status", id: "installation-check" })), header = Buffer.alloc(4);
  header.writeUInt32LE(request.length);
  // Exercise the installed launcher and copied modules, rather than merely
  // checking that files exist. Never display native stderr or local CLI paths.
  const result = spawnSync(manifest.path, [origin], { cwd: path.dirname(manifest.path), input: Buffer.concat([header, request]), timeout: 10000, maxBuffer: api.MAX_NATIVE_BYTES + 4 });
  try {
    if (result.error || result.status !== 0 || !result.stdout || result.stdout.length < 4 || result.stdout.readUInt32LE(0) !== result.stdout.length - 4) throw new Error();
    const response = JSON.parse(result.stdout.subarray(4).toString("utf8"));
    if (response.id !== "installation-check" || response.ok !== true || !Object.keys(api.PROVIDERS).every(provider => typeof response.providers?.[provider] === "boolean")) throw new Error();
    return response.providers;
  } catch { throw new Error("The installed Mac helper could not respond. Check that its Node.js runtime can run on this Mac, then reinstall the helper."); }
}
module.exports = { install, verifyHost };
if (require.main === module) {
  try {
    const extensionId = process.argv[2] || require("./build.cjs").pathExtensionId(), executables = {};
    for (const argument of process.argv.slice(3)) {
      const index = argument.indexOf("="), provider = argument.slice(0, index), file = argument.slice(index + 1);
      if (index < 0 || !Object.hasOwn(api.PROVIDERS, provider) && !["gws", "gh"].includes(provider)) throw new Error("CLI overrides use codex=/absolute/path, claude=/absolute/path, copilot=/absolute/path, gws=/absolute/path, or gh=/absolute/path.");
      executables[provider] = file;
    }
    const manifest = install({ extensionId, executables });
    verifyHost(manifest, extensionId);
    require("./calendar/install.cjs").installService();
    process.stdout.write(`Installed and verified Kosaji Mac host: ${manifest}\nCalendar service installed. Reload Kosaji and every open Gmail tab, then open its connection settings.\n`);
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
