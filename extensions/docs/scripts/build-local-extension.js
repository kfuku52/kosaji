#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const ACCOUNT = "kosaji-cite";
const SERVICES = {
  oauthClientId: "Kosaji Cite Local E2E OAuth Client ID",
};

if (process.platform !== "darwin") {
  fail("The local E2E build reads credentials from macOS Keychain.");
}

const oauthClientId = readCredential(SERVICES.oauthClientId);

if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(oauthClientId)) {
  fail("The local E2E OAuth client ID in Keychain is invalid.");
}

const build = spawnSync(
  process.execPath,
  [resolve("scripts", "build-extension.js")],
  {
    env: {
      ...process.env,
      KOSAJI_DOCS_OAUTH_CLIENT_ID: oauthClientId,
    },
    stdio: "inherit",
  },
);

if (build.error) fail("The local E2E extension build could not start.");
if (build.status !== 0) process.exit(build.status ?? 1);

function readCredential(service) {
  const result = spawnSync(
    "/usr/bin/security",
    ["find-generic-password", "-s", service, "-a", ACCOUNT, "-w"],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    fail(`Missing Keychain item: service "${service}", account "${ACCOUNT}".`);
  }
  return result.stdout.trim();
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
