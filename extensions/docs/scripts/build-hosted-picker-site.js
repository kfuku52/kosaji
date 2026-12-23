#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const ACCOUNT = "kosaji-cite";
const SERVICE = "Kosaji Cite Hosted Picker API Key";

if (process.platform !== "darwin") {
  fail("The hosted Picker build reads its API key from macOS Keychain.");
}

const apiKey = readCredential();
if (!/^AIza[A-Za-z0-9_-]{35}$/.test(apiKey)) {
  fail("The hosted Picker API key in Keychain is invalid.");
}

const build = spawnSync(
  process.execPath,
  [resolve("scripts", "build-picker-site.js")],
  {
    env: {
      ...process.env,
      KOSAJI_DOCS_HOSTED_PICKER_API_KEY: apiKey,
      KOSAJI_DOCS_REQUIRE_HOSTED_PICKER_CONFIG: "1",
    },
    stdio: "inherit",
  },
);

if (build.error) fail("The hosted Picker build could not start.");
if (build.status !== 0) process.exit(build.status ?? 1);

function readCredential() {
  const result = spawnSync(
    "/usr/bin/security",
    ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    fail(`Missing Keychain item: service "${SERVICE}", account "${ACCOUNT}".`);
  }
  return result.stdout.trim();
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
