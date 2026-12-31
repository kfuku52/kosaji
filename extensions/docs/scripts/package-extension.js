import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import {
  listArchiveFiles,
  normalizeTreeTimestamps,
  reproducibleTimestamp,
} from "./reproducible-archive.js";

const root = resolve(import.meta.dirname, "..");
const extensionBuild = process.env.KOSAJI_DOCS_EXTENSION_BUILD_DIR
  ? resolve(process.env.KOSAJI_DOCS_EXTENSION_BUILD_DIR)
  : resolve(root, "dist", "extension");
const archive = process.env.KOSAJI_DOCS_EXTENSION_ARCHIVE
  ? resolve(process.env.KOSAJI_DOCS_EXTENSION_ARCHIVE)
  : resolve(root, "artifacts", "kosaji-cite-extension.zip");
const outputDirectory = dirname(archive);
const expectedFiles = [
  "LICENSE",
  "PRIVACY.md",
  "_locales/en/messages.json",
  "_locales/ja/messages.json",
  "assets/kosaji-mark.svg",
  "assets/icon-128.png",
  "assets/icon-16.png",
  "assets/icon-32.png",
  "assets/icon-48.png",
  "background.js",
  "anchor-transaction.js",
  "ai-model.js",
  "ai-panel.js",
  "ai-results.js",
  "ai-rewrite.js",
  "document-session.js",
  "content-script.css",
  "content-script.js",
  "find-spaces.js",
  "reference-navigation.js",
  "reference-index.js",
  "reference-changes.js",
  "reference-report.js",
  "reference-service.js",
  "figure-references.js",
  "panel-model.js",
  "sidepanel.css",
  "sidepanel.html",
  "sidepanel.js",
  "google-docs-integration.js",
  "i18n.js",
  "lib/active-fields.js",
  "lib/ai-review.js",
  "lib/citation-field.js",
  "lib/core.js",
  "lib/docs-request.js",
  "lib/document-metadata.js",
  "lib/errors.js",
  "lib/validate.js",
  "lib/version.js",
  "lib/request-deadline.js",
  "lib/reference-review.js",
  "manifest.json",
  "options.css",
  "options.html",
  "options.js",
  "popup.css",
  "popup.html",
  "popup.js",
  "setup-actions.js",
].sort();
mkdirSync(outputDirectory, { recursive: true });
rmSync(archive, { force: true });
let manifest;
try {
  manifest = JSON.parse(readFileSync(resolve(extensionBuild, "manifest.json"), "utf8"));
} catch {
  fail("Extension build is missing a valid manifest.json.");
}
const oauthClientId = manifest?.oauth2?.client_id;
const developmentConfiguration = typeof oauthClientId === "string"
  && oauthClientId.includes("development-only");
if (developmentConfiguration) {
  if (process.env.KOSAJI_DOCS_ALLOW_DEVELOPMENT_PACKAGE !== "1") {
    fail("Refusing to package an extension with development OAuth configuration.");
  }
} else if (
  typeof oauthClientId !== "string"
  || !/^[0-9]{6,30}-[a-z0-9]{16,128}\.apps\.googleusercontent\.com$/.test(oauthClientId)
) {
  fail("Refusing to package an extension with invalid OAuth configuration.");
}

let buildFiles;
try {
  buildFiles = listArchiveFiles(extensionBuild);
} catch (error) {
  fail(error.message);
}
if (
  buildFiles.length !== expectedFiles.length
  || buildFiles.some((entry, index) => entry !== expectedFiles[index])
) {
  fail(`Unexpected extension build contents: ${buildFiles.join(", ")}`);
}
try {
  normalizeTreeTimestamps(extensionBuild, reproducibleTimestamp(root));
} catch (error) {
  fail(error.message);
}
const result = spawnSync("/usr/bin/zip", ["-X", "-q", archive, ...expectedFiles], {
  cwd: extensionBuild,
  encoding: "utf8",
  env: { ...process.env, TZ: "UTC" },
});
if (result.status !== 0) {
  rmSync(archive, { force: true });
  fail(result.stderr || "Could not create extension archive.", result.status ?? 1);
}
const listing = spawnSync("/usr/bin/unzip", ["-Z1", archive], { encoding: "utf8" });
if (listing.status !== 0) {
  rmSync(archive, { force: true });
  fail(listing.stderr || "Could not inspect extension archive.", listing.status ?? 1);
}
const actualFiles = listing.stdout
  .split("\n")
  .filter((entry) => entry && !entry.endsWith("/"))
  .sort();
if (
  actualFiles.length !== expectedFiles.length
  || actualFiles.some((entry, index) => entry !== expectedFiles[index])
) {
  rmSync(archive, { force: true });
  fail(`Unexpected extension archive contents: ${actualFiles.join(", ")}`);
}
process.stdout.write(`${archive}\n`);

function fail(message, status = 1) {
  process.stderr.write(`${String(message).trim()}\n`);
  process.exit(status);
}
