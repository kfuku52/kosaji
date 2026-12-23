import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT_VERSION } from "../packages/core/src/version.js";
import policy from "../../../packages/shared/version-policy.cjs";
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
try {
  if (process.argv.slice(2).some((arg) => arg !== "--release")) throw new Error("Unknown version-check option.");
  const release = process.argv.includes("--release");
  const version = policy.checkVersion(root, { manifest: "packages/extension/manifest.template.json", productVersion: PRODUCT_VERSION, release });
  process.stdout.write(`Version ${version} is consistent${release ? " and release-safe" : ""}.\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
