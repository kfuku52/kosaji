import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { install } from "./install.js";
import { uninstall } from "./uninstall.js";
import { readConfig } from "./runtime.js";
import { AI_CAPABILITY } from "../../core/src/version.js";

// The runtime is supplied separately by the user, not redistributed or re-signed
// by this manual companion. Fail before touching Keychain or installation files.
export function verifyManualRuntime(options = {}) {
  const platform = options.platform ?? process.platform;
  const architecture = options.architecture ?? process.arch;
  const version = options.version ?? process.versions.node;
  const runtime = options.runtime ?? process.execPath;
  const spawn = options.spawnSync ?? spawnSync;
  if (platform !== "darwin" || !["arm64", "x64"].includes(architecture)) {
    throw new Error("The manual companion requires macOS on Apple silicon or Intel.");
  }
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);
  if (!parts || parts[0] < 22 || (parts[0] === 22 && parts[1] < 13)) {
    throw new Error("Install a current official Node.js LTS release (at least 22.13.0).");
  }
  const signature = spawn("/usr/bin/codesign", [
    "--verify", "--strict", "-R",
    '=anchor apple generic and certificate leaf[subject.OU] = "HX7739G8FX"',
    runtime,
  ], { encoding: "utf8" });
  if (signature.status !== 0) {
    throw new Error("Use the unmodified official macOS Node.js runtime from nodejs.org. Its publisher signature could not be verified.");
  }
  const linked = spawn("/usr/bin/otool", ["-L", runtime], { encoding: "utf8" });
  const dependencies = (linked.stdout ?? "").split("\n").slice(1)
    .map(line => line.trim().split(" (compatibility version")[0]).filter(Boolean);
  if (linked.status !== 0 || dependencies.length === 0 || dependencies.some(value =>
    !value.startsWith("/System/Library/") && !value.startsWith("/usr/lib/"))) {
    throw new Error("Use the standalone official Node.js runtime; package-manager dynamic dependencies are not supported by this installer.");
  }
  return { version, architecture };
}

export function manualSetup(args, options = {}) {
  if (!Array.isArray(args)) throw new Error("Setup arguments must be an array.");
  const [command, target] = args;
  if (args.length < 1 || args.length > 2
    || !["check", "install", "mcp-config", "ai-config", "uninstall"].includes(command)
    || (!["install", "ai-config"].includes(command) && args.length !== 1)
    || (command === "ai-config" && !["codex", "claude", "copilot", "vscode"].includes(target))
    || (command === "install" && !/^[a-p]{32}$/.test(target ?? ""))) {
    throw new Error("Usage: node Setup.mjs check|install EXTENSION_ID|mcp-config|ai-config CLIENT|uninstall");
  }
  const verify = options.verifyRuntime ?? verifyManualRuntime;
  const runtime = verify();
  if (command === "check") return `Official Node.js ${runtime.version} (${runtime.architecture}) verified. No installation changes made.`;
  if (command === "install") {
    const result = (options.install ?? install)(target);
    return `Kosaji Cite manual companion ${result.installedVersion} installed. Reload the Chrome extension.`;
  }
  if (command === "uninstall") {
    (options.uninstall ?? uninstall)();
    return "Kosaji Cite companion uninstalled. Google Docs and Zotero items were not removed.";
  }
  const config = (options.readConfig ?? readConfig)();
  const server = {
    command: config.nodePath,
    args: [join(config.companionPath, "packages", "mcp", "src", "server.js")],
  };
  if (command === "mcp-config") return JSON.stringify({ mcpServers: { "kosaji-docs": server } }, null, 2);
  // Generate a dedicated, ticket-only connection. Do not alter client settings.
  if (!config.capabilities?.includes(AI_CAPABILITY)) {
    throw new Error("Install the updated companion before generating a ticket-only AI configuration.");
  }
  server.args.push("--ai-only");
  if (target === "codex") {
    return "[mcp_servers.kosaji-cite-ai]\ncommand = " + JSON.stringify(server.command) + "\nargs = " + JSON.stringify(server.args);
  }
  if (target === "vscode") return JSON.stringify({ servers: { "kosaji-cite-ai": { type: "stdio", ...server } } }, null, 2);
  if (target === "copilot") Object.assign(server, { type: "local", tools: ["kosaji_docs_ai_request", "kosaji_docs_ai_reply"] });
  return JSON.stringify({ mcpServers: { "kosaji-cite-ai": server } }, null, 2);
}
