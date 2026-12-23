#!/usr/bin/env node
import { chmodSync, cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { ensureCapability, ensureRuntimeDirectory, writeConfig } from "./runtime.js";
import { PRODUCT_VERSION } from "../../core/src/version.js";

export function install(extensionId, options = {}) {
  if (typeof extensionId !== "string" || !/^[a-p]{32}$/.test(extensionId)) {
    throw new Error("A valid Chrome extension ID is required before installation.");
  }
  const paths = options.paths ?? ensureRuntimeDirectory();
  const homeDirectory = options.homeDirectory ?? homedir();
  const spawn = options.spawnSync ?? spawnSync;
  (options.ensureCapability ?? ensureCapability)();

  const sourceDirectory = dirname(fileURLToPath(import.meta.url));
  const repositoryRoot = resolve(sourceDirectory, "../../..");
  const installedRoot = paths.companion;
  const temporaryRoot = `${installedRoot}.${process.pid}.tmp`;
  const backupRoot = `${installedRoot}.${process.pid}.backup`;
  rmSync(temporaryRoot, { recursive: true, force: true });
  rmSync(backupRoot, { recursive: true, force: true });
  mkdirSync(join(temporaryRoot, "packages"), { recursive: true, mode: 0o700 });
  for (const name of ["bridge", "core", "mcp"]) {
    cpSync(
      join(repositoryRoot, "packages", name),
      join(temporaryRoot, "packages", name),
      { recursive: true },
    );
  }
  mkdirSync(dirname(installedRoot), { recursive: true, mode: 0o700 });
  if (existsSync(installedRoot)) renameSync(installedRoot, backupRoot);
  try {
    renameSync(temporaryRoot, installedRoot);
    rmSync(backupRoot, { recursive: true, force: true });
  } catch (error) {
    if (!existsSync(installedRoot) && existsSync(backupRoot)) renameSync(backupRoot, installedRoot);
    rmSync(temporaryRoot, { recursive: true, force: true });
    throw error;
  }

  mkdirSync(dirname(paths.node), { recursive: true, mode: 0o700 });
  cpSync(options.nodePath ?? process.execPath, paths.node);
  chmodSync(paths.node, 0o700);
  const nativeHostScript = join(installedRoot, "packages", "bridge", "src", "native-host.js");
  writeFileSync(
    paths.nativeHostLauncher,
    `#!/bin/sh\nexec ${shellQuote(paths.node)} ${shellQuote(nativeHostScript)} "$@"\n`,
    { mode: 0o700 },
  );
  chmodSync(paths.nativeHostLauncher, 0o700);

  const manifestDirectory = join(homeDirectory, "Library", "Application Support", "Google", "Chrome", "NativeMessagingHosts");
  const manifestPath = join(manifestDirectory, "com.kosaji.docs.bridge.json");
  mkdirSync(manifestDirectory, { recursive: true, mode: 0o700 });
  writeFileSync(
    manifestPath,
    `${JSON.stringify({
      name: "com.kosaji.docs.bridge",
      description: "Kosaji Cite local bridge",
      path: paths.nativeHostLauncher,
      type: "stdio",
      allowed_origins: [`chrome-extension://${extensionId}/`],
    }, null, 2)}\n`,
    { mode: 0o600 },
  );

  mkdirSync(dirname(paths.launchAgent), { recursive: true, mode: 0o700 });
  writeFileSync(
    paths.launchAgent,
    launchAgentPlist(paths.node, join(installedRoot, "packages", "bridge", "src", "daemon.js")),
    { mode: 0o600 },
  );
  (options.writeConfig ?? writeConfig)(extensionId, {
    nodePath: paths.node,
    companionPath: installedRoot,
  });

  if ((options.platform ?? process.platform) === "darwin" && process.env.KOSAJI_DOCS_SKIP_LAUNCHD !== "1") {
    const domain = `gui/${process.getuid()}`;
    spawn("/bin/launchctl", ["bootout", domain, paths.launchAgent], { stdio: "ignore" });
    const started = spawn("/bin/launchctl", ["bootstrap", domain, paths.launchAgent], { encoding: "utf8" });
    if (started.status !== 0) {
      throw new Error("Could not start the Kosaji Cite companion.");
    }
  }
  return { installedVersion: PRODUCT_VERSION };
}

function launchAgentPlist(nodePath, daemonPath) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.kosaji.docs.bridge</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(nodePath)}</string>
    <string>${escapeXml(daemonPath)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
</dict>
</plist>
`;
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    install(process.argv[2]);
    process.stdout.write(`Kosaji Cite companion ${PRODUCT_VERSION} installed and registered.\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
