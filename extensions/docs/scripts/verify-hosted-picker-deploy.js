#!/usr/bin/env node
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const deploymentRoot = process.env.KOSAJI_DOCS_PICKER_DEPLOY_DIR
  ? resolve(process.env.KOSAJI_DOCS_PICKER_DEPLOY_DIR)
  : join(root, "dist", "picker-site");
const expectedFiles = new Set([
  "picker/config.js",
  "picker/kosaji-mark.svg",
  "picker/index.html",
  "picker/picker.js",
  "picker/styles.css",
]);

let files;
try {
  files = listFiles(deploymentRoot).sort();
} catch {
  fail("Hosted Picker deployment files are missing. Run npm run build:picker-site:hosted.");
}
if (
  files.length !== expectedFiles.size
  || files.some((name) => !expectedFiles.has(name))
) {
  fail(`Hosted Picker deployment contains unexpected files: ${files.join(", ")}`);
}
const picker = join(deploymentRoot, "picker");
const configuration = readFileSync(join(picker, "config.js"), "utf8");
if (
  configuration.includes("development-only-picker-api-key")
  || !/\bAIza[A-Za-z0-9_-]{35}\b/.test(configuration)
) {
  fail("Hosted Picker deployment does not contain production API configuration.");
}
for (const file of ["index.html", "picker.js", "styles.css"]) {
  assertSame(join(root, "picker-site", file), join(picker, file));
}
assertSame(
  join(root, "packages", "extension", "assets", "kosaji-mark.svg"),
  join(picker, "kosaji-mark.svg"),
);
process.stdout.write(`Hosted Picker deployment verified at ${relative(root, deploymentRoot)}.\n`);

function assertSame(source, built) {
  if (readFileSync(source).compare(readFileSync(built)) !== 0) {
    fail(`Hosted Picker deployment is stale: ${relative(root, built)}`);
  }
}

function listFiles(directory, prefix = "") {
  const result = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) fail(`Hosted Picker deployment contains a symbolic link: ${name}`);
    if (entry.isDirectory()) {
      result.push(...listFiles(join(directory, entry.name), name));
    } else if (entry.isFile()) {
      result.push(name);
    } else {
      fail(`Hosted Picker deployment contains an unsupported entry: ${name}`);
    }
  }
  return result;
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
