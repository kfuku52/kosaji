import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { PRODUCT_VERSION } from "../packages/core/src/version.js";
import {
  listArchiveFiles,
  normalizeTreeTimestamps,
  reproducibleTimestamp,
} from "./reproducible-archive.js";

if (process.platform !== "darwin") {
  process.stderr.write("The first Kosaji Cite companion release supports macOS only.\n");
  process.exit(1);
}

const root = resolve(import.meta.dirname, "..");
const output = join(root, "dist", "companion");
const bundle = join(output, "Kosaji Cite Companion");
const resources = join(bundle, "Resources");
const notices = join(resources, "THIRD_PARTY_NOTICES");
const artifacts = join(root, "artifacts");
const nodeRuntime = resolve(process.env.KOSAJI_DOCS_NODE_RUNTIME || process.execPath);
const nodeLicense = locateNodeLicense(nodeRuntime);
const nodeArchitecture = validatePortableNodeRuntime(nodeRuntime);
const archive = join(
  artifacts,
  `kosaji-cite-companion-macos-${nodeArchitecture}-${PRODUCT_VERSION}.zip`,
);
const legacyArchive = join(artifacts, `kosaji-cite-companion-macos-${PRODUCT_VERSION}.zip`);
rmSync(output, { recursive: true, force: true });
rmSync(archive, { force: true });
rmSync(legacyArchive, { force: true });
mkdirSync(resources, { recursive: true });
mkdirSync(notices, { recursive: true });
mkdirSync(artifacts, { recursive: true });

for (const name of ["bridge", "core", "mcp"]) {
  cpSync(join(root, "packages", name), join(resources, "packages", name), { recursive: true });
}
for (const name of ["LICENSE", "PRIVACY.md", "package.json"]) {
  cpSync(join(root, name), join(resources, name));
}
copyFileSync(join(root, "docs", "COMPANION.md"), join(bundle, "README.md"));
copyFileSync(nodeRuntime, join(resources, "node"));
copyFileSync(nodeLicense, join(notices, "Node.js-LICENSE"));
chmodSync(join(resources, "node"), 0o755);
chmodSync(join(notices, "Node.js-LICENSE"), 0o644);

writeFileSync(
  join(bundle, "Install.command"),
  commandScript("install"),
  { mode: 0o755 },
);
writeFileSync(
  join(bundle, "Uninstall.command"),
  commandScript("uninstall"),
  { mode: 0o755 },
);

const signingIdentity = process.env.KOSAJI_DOCS_CODESIGN_IDENTITY;
const sign = spawnSync(
  "/usr/bin/codesign",
  [
    "--force",
    ...(signingIdentity ? ["--timestamp", "--options", "runtime"] : []),
    "--sign",
    signingIdentity || "-",
    join(resources, "node"),
  ],
  { encoding: "utf8" },
);
if (sign.status !== 0) {
  process.stderr.write(sign.stderr || "Could not sign the companion runtime.\n");
  process.exit(1);
}

normalizeTreeTimestamps(output, reproducibleTimestamp(root));
const archiveFiles = listArchiveFiles(output);
const zip = spawnSync(
  "/usr/bin/zip",
  ["-X", "-q", archive, ...archiveFiles],
  { cwd: output, encoding: "utf8", env: { ...process.env, TZ: "UTC" } },
);
if (zip.status !== 0) {
  process.stderr.write(zip.stderr || "Could not package the companion.\n");
  process.exit(1);
}
const listing = spawnSync("/usr/bin/unzip", ["-Z1", archive], { encoding: "utf8" });
if (listing.status !== 0) {
  rmSync(archive, { force: true });
  process.stderr.write(listing.stderr || "Could not inspect the companion archive.\n");
  process.exit(1);
}
const archiveRoot = `${basename(bundle)}/`;
const archiveEntries = listing.stdout.split("\n").filter(Boolean);
if (
  archiveEntries.length === 0
  || archiveEntries.some((entry) => (
    !entry.startsWith(archiveRoot)
    || entry.includes("../")
    || entry.includes("__MACOSX")
    || entry.split("/").some((part) => part.startsWith("._"))
  ))
) {
  rmSync(archive, { force: true });
  process.stderr.write("Companion archive contains unexpected metadata or paths.\n");
  process.exit(1);
}

if (process.env.KOSAJI_DOCS_NOTARY_PROFILE) {
  const notaryKeychain = process.env.KOSAJI_DOCS_NOTARY_KEYCHAIN;
  const notarize = spawnSync("/usr/bin/xcrun", [
    "notarytool",
    "submit",
    archive,
    "--keychain-profile",
    process.env.KOSAJI_DOCS_NOTARY_PROFILE,
    ...(notaryKeychain ? ["--keychain", notaryKeychain] : []),
    "--wait",
  ], { encoding: "utf8" });
  if (notarize.status !== 0) {
    process.stderr.write(notarize.stderr || "Companion notarization failed.\n");
    process.exit(1);
  }
}

const packageVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
if (packageVersion !== PRODUCT_VERSION) {
  process.stderr.write("Package and companion versions do not match.\n");
  process.exit(1);
}
process.stdout.write(`${archive}\n`);

function commandScript(action) {
  if (action === "uninstall") {
    return `#!/bin/sh
set -eu
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
exec "$ROOT/Resources/node" "$ROOT/Resources/packages/bridge/src/uninstall.js"
`;
  }
  return `#!/bin/sh
set -eu
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
EXTENSION_ID="\${1:-}"
if [ -z "$EXTENSION_ID" ]; then
  printf "Chrome extension ID: "
  IFS= read -r EXTENSION_ID
fi
exec "$ROOT/Resources/node" "$ROOT/Resources/packages/bridge/src/install.js" "$EXTENSION_ID"
`;
}

function locateNodeLicense(runtime) {
  const candidates = [
    process.env.KOSAJI_DOCS_NODE_LICENSE,
    join(dirname(runtime), "..", "LICENSE"),
    join(dirname(runtime), "..", "..", "LICENSE"),
  ].filter(Boolean).map((candidate) => resolve(candidate));
  const license = candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
  if (!license) {
    throw new Error(
      "A matching Node.js LICENSE file is required. Set KOSAJI_DOCS_NODE_LICENSE to the license distributed with the selected runtime.",
    );
  }
  return license;
}

function validatePortableNodeRuntime(runtime) {
  const metadata = statSync(runtime);
  if (!metadata.isFile() || metadata.size < 10 * 1024 * 1024) {
    throw new Error(
      "The selected Node.js runtime is not self-contained. Set KOSAJI_DOCS_NODE_RUNTIME to a portable official macOS Node.js executable.",
    );
  }
  const probe = spawnSync(runtime, ["--version"], { encoding: "utf8" });
  if (probe.status !== 0 || !/^v[0-9]+\./.test(probe.stdout.trim())) {
    throw new Error("The selected Node.js runtime could not execute on this Mac.");
  }
  const linked = spawnSync("/usr/bin/otool", ["-L", runtime], { encoding: "utf8" });
  if (linked.status !== 0) {
    throw new Error(linked.stderr || "Could not inspect the selected Node.js runtime.");
  }
  const nonSystemDependencies = linked.stdout
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(" (compatibility version")[0])
    .filter(Boolean)
    .filter((dependency) => (
      !dependency.startsWith("/System/Library/")
      && !dependency.startsWith("/usr/lib/")
    ));
  if (nonSystemDependencies.length > 0) {
    throw new Error(
      `The selected Node.js runtime has non-system dynamic dependencies: ${nonSystemDependencies.join(", ")}`,
    );
  }
  const architectureProbe = spawnSync(runtime, ["-p", "process.arch"], { encoding: "utf8" });
  const architecture = architectureProbe.stdout.trim();
  if (architectureProbe.status !== 0 || !["arm64", "x64"].includes(architecture)) {
    throw new Error("The selected Node.js runtime architecture is not a supported macOS target.");
  }
  return architecture;
}
