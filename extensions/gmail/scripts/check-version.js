"use strict";
const { resolve } = require("node:path");
const policy = require("../../../packages/shared/version-policy.cjs");
const root = resolve(__dirname, "..");
try {
  if (process.argv.slice(2).some((arg) => arg !== "--release")) throw new Error("Unknown version-check option.");
  const release = process.argv.includes("--release");
  const version = policy.checkVersion(root, { release });
  process.stdout.write(`Version ${version} is consistent${release ? " and release-safe" : ""}.\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
