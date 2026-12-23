#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { assertSafeReleaseFiles } = require("./check-package-safety.js");

const root = path.resolve(__dirname, "..");
const MINIMUM_ZIP_EPOCH_SECONDS = 315532800;
const IGNORED_RELEASE_NAMES = new Set([".DS_Store"]);
const RELEASE_ENTRIES = Object.freeze([
  "LICENSE",
  "PRIVACY.md",
  "_locales",
  "manifest.json",
  "assets/icon-16.png",
  "assets/icon-32.png",
  "assets/icon-48.png",
  "assets/icon-128.png",
  "src"
]);

function archiveName(version) {
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(String(version))) {
    throw new Error("Manifest version is not a valid Chrome extension version.");
  }
  return `kosaji-repo-${version}.zip`;
}

function releaseEntryStat(fullPath, relativePath) {
  const stat = fs.lstatSync(fullPath);
  if (stat.isSymbolicLink()) {
    throw new Error(`${relativePath}: symbolic links are not allowed`);
  }
  return stat;
}

function collectFiles(fullPath, relativePath, files) {
  const stat = releaseEntryStat(fullPath, relativePath);
  if (!stat.isDirectory()) {
    files.push(relativePath);
    return;
  }
  for (const name of fs.readdirSync(fullPath).sort()) {
    if (IGNORED_RELEASE_NAMES.has(name)) {
      continue;
    }
    collectFiles(path.join(fullPath, name), path.join(relativePath, name), files);
  }
}

function collectReleaseFiles(projectRoot = root) {
  const files = [];
  for (const entry of RELEASE_ENTRIES) {
    let parent = "";
    for (const part of entry.split("/").slice(0, -1)) {
      parent = path.join(parent, part);
      releaseEntryStat(path.join(projectRoot, parent), parent);
    }
    const fullPath = path.join(projectRoot, entry);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Required release entry is missing: ${entry}`);
    }
    collectFiles(fullPath, entry, files);
  }
  return files.sort();
}

function releaseEpochSeconds(projectRoot = root, environment = process.env) {
  const configured = Number(environment.SOURCE_DATE_EPOCH);
  if (environment.SOURCE_DATE_EPOCH !== undefined) {
    if (!Number.isInteger(configured) || configured < MINIMUM_ZIP_EPOCH_SECONDS) {
      throw new Error("SOURCE_DATE_EPOCH must be an integer at or after 1980-01-01.");
    }
    return configured;
  }
  const result = spawnSync("git", ["log", "-1", "--format=%ct"], {
    cwd: projectRoot,
    encoding: "utf8"
  });
  const committed = Number(String(result.stdout || "").trim());
  return result.status === 0 && Number.isInteger(committed) && committed >= MINIMUM_ZIP_EPOCH_SECONDS
    ? committed
    : MINIMUM_ZIP_EPOCH_SECONDS;
}

function copyReleaseFiles(projectRoot, stagingRoot, files, epochSeconds) {
  const timestamp = new Date(epochSeconds * 1000);
  for (const relativePath of files) {
    const destination = path.join(stagingRoot, relativePath);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(projectRoot, relativePath), destination);
    fs.utimesSync(destination, timestamp, timestamp);
  }
}

function packageExtension(dist = path.join(root, "dist")) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const archive = path.join(dist, archiveName(manifest.version));
  const files = collectReleaseFiles(root);
  const epochSeconds = releaseEpochSeconds(root);

  assertSafeReleaseFiles(root, files);

  fs.mkdirSync(dist, { recursive: true });
  const staging = fs.mkdtempSync(path.join(dist, ".kosaji-package-"));
  const temporaryArchive = `${archive}.${process.pid}.tmp.zip`;
  fs.rmSync(temporaryArchive, { force: true });

  try {
    copyReleaseFiles(root, staging, files, epochSeconds);
    const result = spawnSync("zip", ["-X", "-q", temporaryArchive, ...files], {
      cwd: staging,
      encoding: "utf8",
      env: { ...process.env, TZ: "UTC" }
    });
    if (result.error) {
      throw result.error;
    }
    if (result.status !== 0) {
      throw new Error(result.stderr.trim() || "zip failed without an error message.");
    }

    const verification = spawnSync("unzip", ["-tqq", temporaryArchive], { encoding: "utf8" });
    if (verification.error) throw verification.error;
    if (verification.status !== 0) {
      throw new Error(verification.stderr.trim() || "ZIP integrity verification failed.");
    }
    fs.renameSync(temporaryArchive, archive);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
    fs.rmSync(temporaryArchive, { force: true });
  }

  return archive;
}

if (require.main === module) {
  process.stdout.write(`${path.relative(root, packageExtension())}\n`);
}

module.exports = {
  RELEASE_ENTRIES,
  archiveName,
  packageExtension,
  collectReleaseFiles,
  copyReleaseFiles,
  releaseEpochSeconds
};
