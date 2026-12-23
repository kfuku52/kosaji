#!/usr/bin/env node
import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { runtimePaths } from "./runtime.js";

const SERVICE_LABEL = "com.kosaji.docs.bridge";

export function uninstall(options = {}) {
  const homeDirectory = options.homeDirectory ?? homedir();
  const paths = options.paths ?? runtimePaths();
  const platform = options.platform ?? process.platform;
  const getUid = options.getUid ?? (() => process.getuid());
  const exists = options.existsSync ?? existsSync;
  const remove = options.rmSync ?? rmSync;
  const spawn = options.spawnSync ?? spawnSync;
  const expectedDirectory = resolve(
    homeDirectory,
    "Library",
    "Application Support",
    "Kosaji Cite",
  );
  if (resolve(paths.directory) !== expectedDirectory) {
    throw new Error("Refusing to remove an unexpected runtime directory.");
  }

  if (platform === "darwin") stopLaunchAgent(paths, exists, spawn, getUid());

  const nativeHostManifest = join(
    homeDirectory,
    "Library",
    "Application Support",
    "Google",
    "Chrome",
    "NativeMessagingHosts",
    `${SERVICE_LABEL}.json`,
  );

  if (exists(nativeHostManifest)) remove(nativeHostManifest);
  if (exists(paths.launchAgent)) remove(paths.launchAgent);
  if (exists(paths.directory)) remove(paths.directory, { recursive: true });

  const keychain = spawn("/usr/bin/security", [
    "delete-generic-password",
    "-s",
    SERVICE_LABEL,
    "-a",
    "capability",
  ], { encoding: "utf8" });
  if (!validCommandResult(keychain) || ![0, 44].includes(keychain.status)) {
    throw new Error("Local files were removed, but the Keychain credential could not be removed.");
  }
}

function stopLaunchAgent(paths, exists, spawn, uid) {
  const domain = `gui/${uid}`;
  const serviceTarget = `${domain}/${SERVICE_LABEL}`;
  const status = launchctlPrint(spawn, serviceTarget);
  if (status !== 0) return;
  const bootout = spawn(
    "/bin/launchctl",
    exists(paths.launchAgent)
      ? ["bootout", domain, paths.launchAgent]
      : ["bootout", serviceTarget],
    { stdio: "ignore" },
  );
  if (!validCommandResult(bootout) || bootout.status !== 0) {
    throw new Error("Could not stop the Kosaji LaunchAgent; no local files were removed.");
  }
  verifyServiceStopped(spawn, serviceTarget);
}

function verifyServiceStopped(spawn, serviceTarget) {
  const status = launchctlPrint(spawn, serviceTarget);
  if (status === 0) {
    throw new Error("The Kosaji LaunchAgent is still running; no local files were removed.");
  }
}

function launchctlPrint(spawn, serviceTarget) {
  const result = spawn(
    "/bin/launchctl",
    ["print", serviceTarget],
    { stdio: "ignore" },
  );
  if (!validCommandResult(result)) {
    throw new Error("Could not inspect the Kosaji LaunchAgent; no local files were removed.");
  }
  if (![0, 113].includes(result.status)) {
    throw new Error("Could not determine the Kosaji LaunchAgent state; no local files were removed.");
  }
  return result.status;
}

function validCommandResult(result) {
  return result && !result.error && Number.isInteger(result.status);
}

if (
  process.argv[1]
  && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    uninstall();
    process.stdout.write("Kosaji Cite local bridge data and registration removed.\n");
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
