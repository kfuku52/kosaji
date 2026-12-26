#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.resolve(__dirname, "..");
const placeholderClientId = "000000000000-development-only.apps.googleusercontent.com";

function resolveExtensionKey(environment = process.env) {
  const extensionKey = environment.KOSAJI_CALENDAR_EXTENSION_KEY || "";
  const requireProduction = environment.KOSAJI_CALENDAR_REQUIRE_PRODUCTION_CONFIG === "1";
  if (requireProduction && !extensionKey) {
    throw new Error("The production Kosaji Calendar extension key is required.");
  }
  if (extensionKey && !/^[A-Za-z0-9+/]{128,2048}={0,2}$/.test(extensionKey)) {
    throw new Error("KOSAJI_CALENDAR_EXTENSION_KEY is invalid.");
  }
  return extensionKey;
}

function deriveExtensionId(extensionKey) {
  const hex = crypto
    .createHash("sha256")
    .update(Buffer.from(extensionKey, "base64"))
    .digest("hex")
    .slice(0, 32);
  return hex.replace(/[0-9a-f]/g, (value) => (
    String.fromCharCode("a".charCodeAt(0) + Number.parseInt(value, 16))
  ));
}

function resolveExtensionId(environment = process.env) {
  const extensionId = environment.KOSAJI_CALENDAR_EXTENSION_ID || "";
  const requireProduction = environment.KOSAJI_CALENDAR_REQUIRE_PRODUCTION_CONFIG === "1";
  if (requireProduction && !extensionId) {
    throw new Error("The production Kosaji Calendar extension ID is required.");
  }
  if (extensionId && !/^[a-p]{32}$/.test(extensionId)) {
    throw new Error("KOSAJI_CALENDAR_EXTENSION_ID is invalid.");
  }
  return extensionId;
}

function isConfigured(clientId) {
  return typeof clientId === "string" && clientId.length > 0 && !clientId.includes("development-only");
}

function resolveOAuthClientId(environment = process.env) {
  const clientId = environment.KOSAJI_CALENDAR_OAUTH_CLIENT_ID || placeholderClientId;
  const requireProduction = environment.KOSAJI_CALENDAR_REQUIRE_PRODUCTION_CONFIG === "1";
  if (requireProduction && !isConfigured(clientId)) {
    throw new Error("A production Kosaji Calendar OAuth client ID is required.");
  }
  if (!/^[A-Za-z0-9._-]{16,256}\.apps\.googleusercontent\.com$/.test(clientId)) {
    throw new Error("KOSAJI_CALENDAR_OAUTH_CLIENT_ID is invalid.");
  }
  return clientId;
}

function defaultDestination(projectRoot, clientId, extensionKey) {
  const output = path.join(projectRoot, "dist", "extension");
  const file = path.join(output, "manifest.json");
  if ((isConfigured(clientId) && extensionKey) || !fs.existsSync(file)) return output;

  // Root validation also runs the build. Never downgrade a configured
  // unpacked extension to a preview or silently drop its stable identity.
  const previous = JSON.parse(fs.readFileSync(file, "utf8"));
  const droppingKey = previous.key && !extensionKey;
  if (!isConfigured(clientId) && (droppingKey || isConfigured(previous.oauth2?.client_id))) {
    return path.join(projectRoot, "dist", "preview");
  }
  if (droppingKey) {
    throw new Error("Set KOSAJI_CALENDAR_EXTENSION_KEY to keep the existing extension ID.");
  }
  return output;
}

function buildExtension(options = {}) {
  const projectRoot = options.projectRoot || root;
  const environment = options.environment || process.env;
  const clientId = resolveOAuthClientId(environment);
  const extensionKey = resolveExtensionKey(environment);
  const extensionId = resolveExtensionId(environment);
  if (extensionKey && extensionId && deriveExtensionId(extensionKey) !== extensionId) {
    throw new Error("The extension public key does not match KOSAJI_CALENDAR_EXTENSION_ID.");
  }
  const destination = options.destination || defaultDestination(projectRoot, clientId, extensionKey);
  const manifestTemplate = fs.readFileSync(
    path.join(projectRoot, "manifest.template.json"),
    "utf8"
  );
  const manifest = JSON.parse(manifestTemplate.replace("__OAUTH_CLIENT_ID__", clientId));
  if (extensionKey) {
    manifest.key = extensionKey;
  }
  const packageValue = JSON.parse(
    fs.readFileSync(path.join(projectRoot, "package.json"), "utf8")
  );

  if (manifest.version !== packageValue.version) {
    throw new Error("Manifest and package versions do not match.");
  }

  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  for (const directory of ["_locales", "assets", "src"]) {
    fs.cpSync(path.join(projectRoot, directory), path.join(destination, directory), {
      recursive: true
    });
  }
  for (const file of ["LICENSE", "PRIVACY.md"]) {
    fs.copyFileSync(path.join(projectRoot, file), path.join(destination, file));
  }
  fs.copyFileSync(path.join(projectRoot, "INSTALL.md"), path.join(destination, "README.md"));
  fs.writeFileSync(
    path.join(destination, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`
  );

  return {
    clientConfigured: isConfigured(clientId),
    destination,
    extensionId,
    extensionKeyConfigured: Boolean(extensionKey),
    manifest
  };
}

function main() {
  const result = buildExtension();
  const output = path.relative(root, result.destination);
  process.stdout.write(
    `Built ${output} with ${result.clientConfigured ? "configured" : "development-placeholder"} OAuth and ${result.extensionKeyConfigured ? "stable" : "temporary"} extension identity.\n`
  );
  if (output === path.join("dist", "preview")) {
    process.stdout.write("Kept the configured dist/extension unchanged. Supply its build settings to update it.\n");
  }
  if (!result.clientConfigured) {
    process.stdout.write("Sign-in is unavailable in this build. Set KOSAJI_CALENDAR_OAUTH_CLIENT_ID and rebuild to connect.\n");
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  buildExtension,
  deriveExtensionId,
  placeholderClientId,
  resolveExtensionId,
  resolveExtensionKey,
  resolveOAuthClientId
};
