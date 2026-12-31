import { readFileSync, readdirSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const excluded = new Set([
  ".kosaji",
  ".git",
  ".next",
  ".vinext",
  ".wrangler",
  "artifacts",
  "coverage",
  "dist",
  "node_modules",
]);
const extensions = new Set([
  ".cjs",
  ".css",
  ".html",
  ".js",
  ".json",
  ".md",
  ".mjs",
  ".sh",
  ".ts",
  ".tsx",
  ".xml",
  ".yaml",
  ".yml",
]);
const forbidden = [
  { label: "local user path", pattern: /\/Users\/[A-Za-z0-9._-]+/ },
  { label: "Google document URL", pattern: /docs\.google\.com\/document\/d\/[A-Za-z0-9_-]+/ },
  { label: "OAuth access token", pattern: /\bya29\.[A-Za-z0-9_-]+/ },
  { label: "Google API key", pattern: /\bAIza[A-Za-z0-9_-]{35}\b/ },
  { label: "private key", pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { label: "AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
];
const files = [];

function collect(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (excluded.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) collect(path);
    else if (extensions.has(extname(path)) || entry.name === "LICENSE") files.push(path);
  }
}

collect(root);
for (const file of files) {
  const value = readFileSync(file, "utf8");
  const repositoryPath = relative(root, file);
  for (const check of forbidden) {
    if (check.allowedFiles?.has(repositoryPath)) continue;
    if (check.pattern.test(value)) {
      process.stderr.write(`${check.label} found in ${repositoryPath}\n`);
      process.exit(1);
    }
  }
}

const manifest = JSON.parse(readFileSync(join(root, "packages", "extension", "manifest.template.json"), "utf8"));
const expectedPermissions = new Set(["identity", "nativeMessaging", "sidePanel"]);
const actualPermissions = new Set(manifest.permissions ?? []);
if (
  actualPermissions.size !== expectedPermissions.size
  || [...actualPermissions].some((entry) => !expectedPermissions.has(entry))
) {
  process.stderr.write("Extension permissions differ from the approved minimal set.\n");
  process.exit(1);
}
const allowedHosts = new Set(["https://docs.googleapis.com/*", "https://www.googleapis.com/drive/v3/files"]);
if (
  (manifest.host_permissions ?? []).length !== allowedHosts.size
  || (manifest.host_permissions ?? []).some((entry) => !allowedHosts.has(entry))
) {
  process.stderr.write("Extension has an unapproved host permission.\n");
  process.exit(1);
}
if (manifest.content_scripts?.some((script) => script.matches?.some((entry) => entry !== "https://docs.google.com/document/d/*"))) {
  process.stderr.write("Content script has an unapproved match pattern.\n");
  process.exit(1);
}
if (
  manifest.oauth2?.scopes?.length !== 1
  || manifest.oauth2.scopes[0] !== "https://www.googleapis.com/auth/drive.file"
) {
  process.stderr.write("Extension must use the drive.file scope.\n");
  process.exit(1);
}
process.stdout.write(`Package safety checked ${files.length} source files.\n`);
