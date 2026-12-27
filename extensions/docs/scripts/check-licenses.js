import { readFileSync, readdirSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dependencyGroups = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const excluded = new Set([".git", ".next", ".vinext", ".wrangler", "artifacts", "coverage", "dist", "node_modules"]);
const reviewedVersion = "7.1.2";
const reviewedPlatforms = new Set([
  "aix-ppc64", "android-arm64", "darwin-arm64", "darwin-x64", "freebsd-arm64", "freebsd-x64",
  "linux-arm", "linux-arm64", "linux-loong64", "linux-mips64el", "linux-ppc64",
  "linux-riscv64", "linux-s390x", "linux-x64", "netbsd-arm64", "netbsd-x64",
  "openbsd-arm64", "openbsd-x64", "sunos-x64", "win32-arm64", "win32-x64",
]);
const metadataFiles = [];

collect(root);
for (const path of metadataFiles.filter((entry) => basename(entry) === "package.json")) {
  const packageJson = JSON.parse(readFileSync(path, "utf8"));
  const dependencies = dependencyGroups.flatMap((group) => Object.entries(packageJson[group] ?? {}).filter(([name, version]) => !(
    path === join(root, "package.json") && group === "devDependencies" && name === "typescript" && version === reviewedVersion
  )).map(([name]) => name));
  if (dependencies.length !== 0) {
    process.stderr.write(
      `Dependencies in ${relative(root, path)} require an explicit license review and PROVENANCE entry.\n`,
    );
    process.exit(1);
  }
}

for (const path of metadataFiles.filter((entry) => basename(entry) === "package-lock.json")) {
  const lock = JSON.parse(readFileSync(path, "utf8"));
  for (const [packagePath, value] of Object.entries(lock.packages ?? {})) {
    if (isForbiddenLicense(value?.license)) {
      process.stderr.write(
        `Forbidden GPL-family license ${value.license} found in ${relative(root, path)}:${packagePath || "<root>"}.\n`,
      );
      process.exit(1);
    }
    if (packagePath) {
      const isTypeScript = packagePath === "node_modules/typescript";
      const platform = packagePath.replace(/^node_modules\/@typescript\/typescript-/, "");
      const reviewed = path === join(root, "package-lock.json")
        && (isTypeScript || reviewedPlatforms.has(platform))
        && value.version === reviewedVersion && value.license === "Apache-2.0"
        && value.dev === true && (isTypeScript || value.optional === true)
        && typeof value.resolved === "string" && value.resolved.startsWith("https://registry.npmjs.org/")
        && typeof value.integrity === "string" && value.integrity.startsWith("sha512-");
      if (!reviewed) {
        process.stderr.write(`Unreviewed dependency in ${relative(root, path)}:${packagePath}. Update the explicit allowlist and PROVENANCE after license review.\n`);
        process.exit(1);
      }
    }
  }
}
process.stdout.write(`License allowlist passed for ${metadataFiles.length} package metadata files.\n`);

function collect(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (excluded.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) collect(path);
    else if (new Set(["package.json", "package-lock.json"]).has(entry.name)) metadataFiles.push(path);
  }
}

function isForbiddenLicense(value) {
  return typeof value === "string" && /(?:^|[^A-Z])(?:AGPL|GPL|LGPL)(?:-|\s|$)/i.test(value);
}
