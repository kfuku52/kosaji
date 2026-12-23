import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PRODUCT_VERSION } from "../packages/core/src/version.js";

const CHECKSUM_FILE = "SHA256SUMS";

function releaseFiles(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid release version.");
  return [
    `kosaji-cite-companion-macos-arm64-${version}.zip`,
    `kosaji-cite-companion-macos-x64-${version}.zip`,
    "kosaji-cite-extension.zip",
  ];
}

function checkFiles(directory, version) {
  const files = releaseFiles(version);
  const allowed = new Set([...files, CHECKSUM_FILE]);
  const entries = readdirSync(directory);
  if (entries.some((name) => !allowed.has(name))) {
    throw new Error("Release artifact directory contains unexpected files.");
  }
  for (const name of new Set([...files, ...entries])) {
    if (!lstatSync(join(directory, name)).isFile()) {
      throw new Error("Release artifacts must be regular files, not links or directories.");
    }
  }
  return files;
}

async function checksums(directory, version) {
  const lines = [];
  for (const name of checkFiles(directory, version)) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(join(directory, name))) hash.update(chunk);
    lines.push(`${hash.digest("hex")}  ${name}\n`);
  }
  return lines.join("");
}

function manifestDigest(value) {
  return createHash("sha256").update(value).digest("hex");
}

export async function createReleaseChecksums(directory, version) {
  const content = await checksums(directory, version);
  writeFileSync(join(directory, CHECKSUM_FILE), content, { flag: "w" });
  return manifestDigest(content);
}

export async function verifyReviewedArtifacts(directory, version, reviewedDigest) {
  if (typeof reviewedDigest !== "string" || !/^[0-9a-f]{64}$/.test(reviewedDigest)) {
    throw new Error("A reviewed SHA256SUMS digest is required for publication.");
  }
  const manifestPath = join(directory, CHECKSUM_FILE);
  const stat = lstatSync(manifestPath);
  if (!stat.isFile() || stat.size > 1024) throw new Error("Invalid release checksum manifest.");
  const manifest = readFileSync(manifestPath, "utf8");
  if (manifestDigest(manifest) !== reviewedDigest) {
    throw new Error("Release checksum manifest differs from the manually reviewed artifact set.");
  }
  if (await checksums(directory, version) !== manifest) {
    throw new Error("Release artifacts differ from the manually reviewed checksums.");
  }
  return reviewedDigest;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [mode, directory, reviewedDigest] = process.argv.slice(2);
    if (!directory || !["create", "verify"].includes(mode)) {
      throw new Error("Usage: node scripts/release-artifacts.js create|verify DIRECTORY [REVIEWED_SHA256SUMS_DIGEST]");
    }
    const digest = mode === "create"
      ? await createReleaseChecksums(directory, PRODUCT_VERSION)
      : await verifyReviewedArtifacts(directory, PRODUCT_VERSION, reviewedDigest);
    process.stdout.write(`${digest}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
