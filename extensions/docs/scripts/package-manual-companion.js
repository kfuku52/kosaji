import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { PRODUCT_VERSION } from "../packages/core/src/version.js";
import { listArchiveFiles, normalizeTreeTimestamps, reproducibleTimestamp } from "./reproducible-archive.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const archiveRoot = "Kosaji Cite Manual Companion";

export function packageManualCompanion(destination = join(root, "artifacts")) {
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  if (version !== PRODUCT_VERSION) throw new Error("Package and companion versions do not match.");
  mkdirSync(destination, { recursive: true });
  const archive = join(resolve(destination), `kosaji-cite-companion-macos-manual-${version}.zip`);
  if (existsSync(archive)) throw new Error("Manual companion archive already exists. Do not replace reviewed bytes; use a fresh output directory or bump the version.");
  const staging = mkdtempSync(join(destination, ".manual-companion-"));
  const temporaryArchive = `${archive}.${process.pid}.tmp.zip`;
  try {
    const bundle = join(staging, archiveRoot);
    const resources = join(bundle, "Resources");
    mkdirSync(resources, { recursive: true });
    for (const name of ["bridge", "core", "mcp"]) {
      // Validate sources before cpSync can follow an unintended symbolic link.
      listArchiveFiles(join(root, "packages", name));
      cpSync(join(root, "packages", name), join(resources, "packages", name), { recursive: true });
    }
    for (const name of ["LICENSE", "PRIVACY.md"]) copyFileSync(join(root, name), join(resources, name));
    writeFileSync(join(resources, "package.json"), JSON.stringify({
      name: "kosaji-cite-manual-companion", version, type: "module", private: true,
      license: "MIT", engines: { node: ">=22.13.0" },
    }, null, 2) + "\n");
    copyFileSync(join(root, "docs", "MANUAL_INSTALL.md"), join(bundle, "README.md"));
    copyFileSync(join(root, "docs", "AI_PANEL.ja.md"), join(bundle, "AI_PANEL.ja.md"));
    writeFileSync(join(bundle, "Setup.mjs"), [
      'import { manualSetup } from "./Resources/packages/bridge/src/manual-setup.js";',
      'try { process.stdout.write(manualSetup(process.argv.slice(2)) + "\\n"); }',
      'catch (error) { process.stderr.write(error.message + "\\n"); process.exitCode = 1; }',
      "",
    ].join("\n"));
    const files = listArchiveFiles(staging);
    if (files.some(file => !file.startsWith(archiveRoot + "/") || /(?:^|\/)(?:node|node_modules|\.DS_Store)$|\.(?:command|dylib|node|log|pem|p12)$/i.test(file))) {
      throw new Error("Manual companion must contain only reviewed source and documentation, never a bundled executable or credential.");
    }
    normalizeTreeTimestamps(staging, reproducibleTimestamp(root));
    const zipped = spawnSync("zip", ["-X", "-q", temporaryArchive, ...files], {
      cwd: staging, env: { ...process.env, TZ: "UTC" }, encoding: "utf8",
    });
    if (zipped.status !== 0) throw new Error("Manual companion ZIP creation failed.");
    const verified = spawnSync("unzip", ["-tqq", temporaryArchive], { encoding: "utf8" });
    if (verified.status !== 0) throw new Error("Manual companion ZIP integrity check failed.");
    renameSync(temporaryArchive, archive);
    return archive;
  } finally {
    rmSync(staging, { recursive: true, force: true });
    rmSync(temporaryArchive, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.stdout.write(packageManualCompanion() + "\n"); }
  catch (error) { process.stderr.write(error.message + "\n"); process.exitCode = 1; }
}
