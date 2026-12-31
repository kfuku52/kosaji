import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { assertSafeOutputDirectory } from "./build-output.js";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { PRODUCT_VERSION } from "../packages/core/src/version.js";

const root = resolve(import.meta.dirname, "..");
const source = join(root, "packages", "extension");
const output = process.env.KOSAJI_DOCS_EXTENSION_OUTPUT_DIR
  ? resolve(process.env.KOSAJI_DOCS_EXTENSION_OUTPUT_DIR)
  : join(root, "dist", "extension");
assertSafeOutputDirectory(output);
const oauthClientId = process.env.KOSAJI_DOCS_OAUTH_CLIENT_ID
  ?? "000000000000-development-only.apps.googleusercontent.com";
const requireProductionConfiguration = process.env.KOSAJI_DOCS_REQUIRE_PRODUCTION_CONFIG === "1";

if (
  requireProductionConfiguration
  && (
    !process.env.KOSAJI_DOCS_OAUTH_CLIENT_ID
    || oauthClientId.includes("development-only")
  )
) {
  throw new Error("Production extension configuration is required for this build.");
}

if (
  oauthClientId !== "000000000000-development-only.apps.googleusercontent.com"
  && !/^[0-9]{6,30}-[a-z0-9]{16,128}\.apps\.googleusercontent\.com$/.test(oauthClientId)
) {
  throw new Error("KOSAJI_DOCS_OAUTH_CLIENT_ID is invalid.");
}
const manifest = readFileSync(join(source, "manifest.template.json"), "utf8")
  .replace("__OAUTH_CLIENT_ID__", oauthClientId);
const manifestValue = JSON.parse(manifest);
const extensionKey = process.env.KOSAJI_DOCS_EXTENSION_KEY || "";
if (process.env.KOSAJI_DOCS_REQUIRE_STABLE_ID === "1" && !extensionKey) {
  throw new Error("A stable extension public key is required for ZIP distribution.");
}
if (extensionKey) {
  if (!/^[A-Za-z0-9+/]{128,2048}={0,2}$/.test(extensionKey)) {
    throw new Error("The extension public key is invalid.");
  }
  const extensionId = createHash("sha256").update(Buffer.from(extensionKey, "base64"))
    .digest("hex").slice(0, 32).replace(/[0-9a-f]/g, digit =>
      String.fromCharCode(97 + Number.parseInt(digit, 16)));
  if (extensionId !== process.env.KOSAJI_DOCS_EXTENSION_ID) {
    throw new Error("The public key does not match the configured Docs extension ID.");
  }
  manifestValue.key = extensionKey;
}
if (manifestValue.version !== PRODUCT_VERSION) {
  throw new Error("Manifest and product versions do not match.");
}

// An OAuth token is handed to this origin. Only the builder can set it.
const picker = process.env.KOSAJI_DOCS_PICKER_URL || "https://picker.example.invalid/picker/";
const url = new URL(picker);
if (url.protocol !== "https:" || picker !== url.origin + "/picker/" ||
    (oauthClientId !== "000000000000-development-only.apps.googleusercontent.com" &&
     (!process.env.KOSAJI_DOCS_PICKER_URL || url.hostname.endsWith(".invalid")))) {
  throw new Error("Set KOSAJI_DOCS_PICKER_URL to your own HTTPS origin followed by /picker/.");
}
rmSync(output, { recursive: true, force: true });
mkdirSync(join(output, "lib"), { recursive: true });

for (const file of [
  "background.js",
  "content-script.css",
  "content-script.js",
  "find-spaces.js",
  "reference-navigation.js",
  "reference-index.js",
  "reference-changes.js",
  "ai-rewrite.js",
  "ai-model.js",
  "ai-panel.js",
  "ai-results.js",
  "reference-report.js",
  "reference-service.js",
  "figure-references.js",
  "panel-model.js",
  "sidepanel.css",
  "sidepanel.html",
  "sidepanel.js",
  "google-docs-integration.js",
  "document-session.js",
  "anchor-transaction.js",
  "i18n.js",
  "options.css",
  "options.html",
  "options.js",
  "popup.html",
  "popup.css",
  "popup.js",
  "setup-actions.js",
]) {
  cpSync(join(source, "src", file), join(output, file));
}
const background = join(output, "background.js");
const code = readFileSync(background, "utf8");
const placeholder = '"https://picker.example.invalid/picker/"';
if (code.split(placeholder).length !== 2) throw new Error("Expected one Picker endpoint.");
writeFileSync(background, code.replace(placeholder, () => JSON.stringify(picker)));
for (const file of ["LICENSE", "PRIVACY.md"]) cpSync(join(root, file), join(output, file));
for (const directory of ["assets", "_locales"]) {
  cpSync(join(source, directory), join(output, directory), { recursive: true });
}
for (const file of ["active-fields.js", "ai-review.js", "citation-field.js", "docs-request.js", "document-metadata.js", "errors.js", "validate.js", "version.js", "request-deadline.js", "reference-review.js"]) {
  cpSync(join(root, "packages", "core", "src", file), join(output, "lib", file));
}
writeFileSync(
  join(output, "lib", "core.js"),
  [
    'export * from "./active-fields.js";',
    'export * from "./ai-review.js";',
    'export * from "./citation-field.js";',
    'export * from "./docs-request.js";',
    'export * from "./document-metadata.js";',
    'export * from "./errors.js";',
    'export * from "./validate.js";',
    'export * from "./version.js";',
    'export * from "./request-deadline.js";',
    'export * from "./reference-review.js";',
    "",
  ].join("\n"),
);

writeFileSync(join(output, "manifest.json"), `${JSON.stringify(manifestValue, null, 2)}\n`);
process.stdout.write(
  `Built extension with ${process.env.KOSAJI_DOCS_OAUTH_CLIENT_ID ? "configured" : "development-placeholder"} OAuth and hosted Picker.\n`,
);
