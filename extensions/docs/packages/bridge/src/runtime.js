import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { KosajiError, invariant } from "../../core/src/errors.js";
import { PRODUCT_VERSION, BRIDGE_PROTOCOL_VERSION, BRIDGE_CAPABILITIES, compatibleBridgePeer } from "../../core/src/version.js";

const SERVICE = "com.kosaji.docs.bridge";
const ACCOUNT = "capability";

export function runtimePaths() {
  const directory = join(homedir(), "Library", "Application Support", "Kosaji Cite");
  return {
    directory,
    socket: join(directory, "bridge.sock"),
    config: join(directory, "config.json"),
    audit: join(directory, "audit.jsonl"),
    auditPrevious: join(directory, "audit.previous.jsonl"),
    idempotency: join(directory, "idempotency.json"),
    companion: join(directory, "companion", PRODUCT_VERSION),
    node: join(directory, "bin", "node"),
    nativeHostLauncher: join(directory, "bin", "native-host"),
    launchAgent: join(homedir(), "Library", "LaunchAgents", `${SERVICE}.plist`),
  };
}

export function ensureRuntimeDirectory() {
  const paths = runtimePaths();
  mkdirSync(paths.directory, { recursive: true, mode: 0o700 });
  chmodSync(paths.directory, 0o700);
  return paths;
}

export function readConfig() {
  const paths = runtimePaths();
  try {
    const value = JSON.parse(readFileSync(paths.config, "utf8"));
    chmodSync(paths.config, 0o600);
    invariant(
      Array.isArray(value.allowedOrigins) && value.allowedOrigins.every((entry) => /^chrome-extension:\/\/[a-p]{32}\/$/.test(entry)),
      "INVALID_CONFIG",
      "Bridge allowedOrigins are invalid.",
    );
    invariant(
      compatibleBridgePeer({ productVersion: value.installedVersion, protocolVersion: value.protocolVersion, capabilities: value.capabilities }),
      "VERSION_MISMATCH",
      "The installed Kosaji companion version is incompatible.",
    );
    return value;
  } catch (error) {
    if (error instanceof KosajiError) throw error;
    throw new KosajiError("CONFIG_MISSING", "Install the Native Messaging host before starting the bridge.");
  }
}

export function writeConfig(extensionId, extra = {}) {
  invariant(/^[a-p]{32}$/.test(extensionId), "INVALID_EXTENSION_ID", "A valid Chrome extension ID is required.");
  const paths = ensureRuntimeDirectory();
  writeFileSync(
    paths.config,
    `${JSON.stringify({
      allowedOrigins: [`chrome-extension://${extensionId}/`],
      installedVersion: PRODUCT_VERSION,
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      capabilities: BRIDGE_CAPABILITIES,
      ...extra,
    }, null, 2)}\n`,
    { mode: 0o600 },
  );
  chmodSync(paths.config, 0o600);
}

export function getCapability() {
  const result = spawnSync("/usr/bin/security", [
    "find-generic-password",
    "-s",
    SERVICE,
    "-a",
    ACCOUNT,
    "-w",
  ], { encoding: "utf8" });
  if (result.status !== 0) throw new KosajiError("CAPABILITY_MISSING", "The bridge capability is not installed.");
  return result.stdout.trim();
}

export function ensureCapability() {
  try {
    return getCapability();
  } catch {
    const value = randomBytes(32).toString("base64url");
    const result = spawnSync("/usr/bin/security", [
      "add-generic-password",
      "-U",
      "-s",
      SERVICE,
      "-a",
      ACCOUNT,
      "-w",
      value,
    ], { encoding: "utf8" });
    invariant(result.status === 0, "KEYCHAIN_ERROR", "Could not store the bridge capability.");
    return value;
  }
}
