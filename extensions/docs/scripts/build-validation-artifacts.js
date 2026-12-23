#!/usr/bin/env node
import { mkdirSync } from "node:fs";
import { assertSafeOutputDirectory } from "./build-output.js";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dirname, "..");
const validation = process.env.KOSAJI_DOCS_VALIDATION_OUTPUT_DIR
  ? resolve(process.env.KOSAJI_DOCS_VALIDATION_OUTPUT_DIR)
  : join(root, "dist", "validation");
assertSafeOutputDirectory(validation);
const extension = join(validation, "extension");
const picker = join(validation, "picker-site");
const archive = join(validation, "kosaji-cite-extension-validation.zip");

mkdirSync(validation, { recursive: true });
run("scripts/build-extension.js", {
  KOSAJI_DOCS_EXTENSION_OUTPUT_DIR: extension,
}, [
  "KOSAJI_DOCS_OAUTH_CLIENT_ID",
  "KOSAJI_DOCS_REQUIRE_PRODUCTION_CONFIG",
  "KOSAJI_DOCS_EXTENSION_KEY",
  "KOSAJI_DOCS_REQUIRE_STABLE_ID",
  "KOSAJI_DOCS_PICKER_URL",
  "KOSAJI_DOCS_EXTENSION_ID",
]);
run("scripts/build-picker-site.js", {
  KOSAJI_DOCS_PICKER_OUTPUT_DIR: picker,
}, [
  "KOSAJI_DOCS_HOSTED_PICKER_API_KEY",
  "KOSAJI_DOCS_REQUIRE_HOSTED_PICKER_CONFIG",
  "KOSAJI_DOCS_EXTENSION_ID",
  "KOSAJI_DOCS_PROJECT_NUMBER",
]);
run("scripts/package-extension.js", {
  KOSAJI_DOCS_EXTENSION_BUILD_DIR: extension,
  KOSAJI_DOCS_EXTENSION_ARCHIVE: archive,
  KOSAJI_DOCS_ALLOW_DEVELOPMENT_PACKAGE: "1",
}, []);
process.stdout.write("Built isolated validation artifacts.\n");

function run(script, extraEnvironment, unsetVariables) {
  const environment = { ...process.env, ...extraEnvironment };
  for (const name of unsetVariables) delete environment[name];
  const result = spawnSync(process.execPath, [resolve(root, script)], {
    cwd: root,
    env: environment,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
